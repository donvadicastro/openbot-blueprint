import { createServer } from 'node:http';
import { randomUUID, timingSafeEqual } from 'node:crypto';
import { DatabaseSync } from 'node:sqlite';

// Disposable staging fixture; the durable row represents the committed target effect.
// `dropFirstReceipt` accepts true (one loss per process) or 'each' (one loss per operation).
export function stagingFixture(file, token, { dropFirstReceipt = false, dropBeforeFirstApply = false, resourceId } = {}) {
  const database = new DatabaseSync(file);
  database.exec('create table if not exists effects (operation_id text primary key, project_id text not null, candidate_digest text not null, target text not null, receipt_id text not null)');
  database.exec(`
    pragma busy_timeout=5000;
    create table if not exists target_heads (
      resource_id text primary key, generation integer not null, candidate_digest text, pending_operation text
    );
    create table if not exists effect_bindings (
      operation_id text primary key references effects(operation_id), resource_id text not null, expected_generation integer not null
    );
  `);
  if (resourceId) database.prepare('insert or ignore into target_heads values (?,0,null,null)').run(resourceId);
  const head = () => database.prepare('select * from target_heads where resource_id=?').get(resourceId);
  const legacy = () => database.prepare('select 1 from effects e where not exists (select 1 from effect_bindings b where b.operation_id=e.operation_id) limit 1').get();
  function transaction(work) {
    database.exec('begin immediate');
    try {
      const result = work();
      database.exec('commit');
      return result;
    } catch (error) {
      database.exec('rollback');
      throw error;
    }
  }
  let drop = dropFirstReceipt === 'each' ? false : dropFirstReceipt;
  let dropBeforeApply = dropBeforeFirstApply;
  const dropped = new Set();
  const server = createServer(async (request, response) => {
    const received = Buffer.from(request.headers.authorization ?? ''), expected = Buffer.from(`Bearer ${token}`);
    if (received.length !== expected.length || !timingSafeEqual(received, expected)) { response.writeHead(401).end(); return; }
    if (request.method !== 'POST' || !['/internal/staging/deploy', '/internal/staging/lookup', '/internal/staging/verify', '/internal/staging/current'].includes(request.url)) { response.writeHead(404).end(); return; }
    try {
      let body = '';
      for await (const chunk of request) { body += chunk; if (body.length > 4096) throw new Error('oversized'); }
      const operation = JSON.parse(body);
      const send = payload => response.writeHead(200, { 'content-type': 'application/json' }).end(JSON.stringify(payload));
      if (request.url.endsWith('/current')) {
        if (!resourceId || legacy() || typeof operation.target !== 'string') return response.writeHead(409).end();
        const current = head();
        return send({ target:operation.target, resourceId, generation:current.generation,
          candidateDigest:current.candidate_digest, busy:current.pending_operation !== null });
      }
      if (!['operationId', 'projectId', 'candidateDigest', 'target'].every(key => typeof operation[key] === 'string' && operation[key].length > 0 && operation[key].length <= 300)) throw new Error('invalid');
      const result = transaction(() => {
        const row = database.prepare(`select e.*,b.resource_id,b.expected_generation from effects e
          left join effect_bindings b on b.operation_id=e.operation_id where e.operation_id=?`).get(operation.operationId);
        if (row && (row.project_id !== operation.projectId || row.candidate_digest !== operation.candidateDigest ||
            row.target !== operation.target || (row.resource_id ?? undefined) !== operation.resourceId ||
            (row.expected_generation ?? undefined) !== operation.expectedGeneration)) return { http:409 };
        if (request.url.endsWith('/verify')) {
          if (!row || operation.receiptId !== row.receipt_id) return { http:404 };
          if (row.resource_id) database.prepare('update target_heads set pending_operation=null where resource_id=? and pending_operation=?')
            .run(row.resource_id,row.operation_id);
          return { payload:{ status:'verified',verification:{ ...operation,verificationId:`verified-${row.receipt_id}` } } };
        }
        if (row) return { payload:{ status:'confirmed',receipt:{ ...operation,receiptId:row.receipt_id } } };
        if (request.url.endsWith('/lookup')) return { payload:{ status:'not-found',...operation } };
        if (resourceId) {
          if (legacy() || operation.resourceId !== resourceId || !Number.isSafeInteger(operation.expectedGeneration)) return { http:409 };
          const current = head();
          if (current.pending_operation) return { payload:{ status:'busy',...operation } };
          if (current.generation !== operation.expectedGeneration) return { payload:{ status:'stale',...operation } };
        } else if (operation.resourceId !== undefined || operation.expectedGeneration !== undefined) return { http:409 };
        if (dropBeforeApply) {
          dropBeforeApply = false;
          return { disconnect:true };
        }
        const receiptId = randomUUID();
        database.prepare('insert into effects values (?,?,?,?,?)').run(operation.operationId,operation.projectId,operation.candidateDigest,operation.target,receiptId);
        if (resourceId) {
          database.prepare('insert into effect_bindings values (?,?,?)').run(operation.operationId,resourceId,operation.expectedGeneration);
          database.prepare('update target_heads set generation=generation+1,candidate_digest=?,pending_operation=? where resource_id=?')
            .run(operation.candidateDigest,operation.operationId,resourceId);
        }
        return { applied:true,payload:{ status:'confirmed',receipt:{ ...operation,receiptId } } };
      });
      if (result.http) return response.writeHead(result.http).end();
      if (result.disconnect) { request.socket.destroy(); return; }
      if (result.applied) {
        if (dropFirstReceipt === 'each' && !dropped.has(operation.operationId)) {
          dropped.add(operation.operationId);
          request.socket.destroy();
          return;
        }
        if (drop) { drop = false; request.socket.destroy(); return; }
      }
      send(result.payload);
    } catch { response.writeHead(400).end(); }
  });
  return { server, count: () => database.prepare('select count(*) as count from effects').get().count, close: () => database.close() };
}
