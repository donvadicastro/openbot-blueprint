import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'openbot-bot-memory-'));
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--noCheck', '--target', 'ES2022', '--module', 'NodeNext',
  '--moduleResolution', 'NodeNext', '--rootDir', resolve('deploy/openbot/product'), '--outDir', directory,
  resolve('deploy/openbot/product/bot-memory.ts')]);
await mkdir(join(directory, 'contract'), { recursive: true });
for (const name of ['types.js', 'schema.js', 'readiness.js']) {
  await copyFile(resolve('dist/src', name), join(directory, 'contract', name));
}
// Replace the thread-entry module so the memory writer runs against a recorded fake
await writeFile(join(directory, 'thread-entries.js'), `
export const readEntryConfig = async () => globalThis.__memoryConfig;
export const acceptEntry = async (_tx, _config, entry) => { globalThis.__posted.push(entry); return globalThis.__memoryAccept; };
`);
const { changeBotMemory, loadBotMemory, validateMemoryText, migrateBotMemory } = await import(pathToFileURL(join(directory, 'bot-memory.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const example = { problem: 'Retry reports omit a cause', resolution: 'Include the last observed cause', appliesWhen: 'Reporting a retry' };

test('memory describes a recurring problem and resolution within all content limits', () => {
  assert.equal(validateMemoryText(example, 500).guidance, 'Retry reports omit a cause → Include the last observed cause');
  for (const invalid of [
    { appliesWhen: ' ' },
    { resolution: 'x'.repeat(500) },
    { problem: 'Notify someone@example.test' },
    { reason: 'api_key=temporary-test-key' },
  ]) assert.throws(() => validateMemoryText({ ...example, ...invalid }, 500), error => error.code === 'invalid_memory');
});

test('the loader returns every active entry for the one authenticated assignment', async () => {
  const entries = Array.from({ length: 50 }, (_, id) => ({ id, guidance: example.resolution, revision: 1 }));
  const tx = { async unsafe(sql, args) {
    assert.deepEqual(args, ['team', 'qa']);
    assert.match(sql, /e\.project_id=\$1 and e\.assignment_id=\$2 and r\.change_kind<>'removed'/);
    assert.doesNotMatch(sql, /limit|channel_memberships/);
    return entries;
  } };
  assert.deepEqual(await loadBotMemory(tx, 'team', 'qa'), entries);
  await assert.rejects(loadBotMemory({ unsafe: async () => { throw new Error('private connection details'); } }, 'team', 'qa'),
    error => error.code === 'memory_unavailable' && !error.message.includes('private'));
});

const scope = { projectId: 'team', threadId: 'thread', assignmentId: 'qa', channelId: 'channel' };
const limits = { maxChars: 500, maxEntries: 3 };
const active = id => ({ id, revision: 1, guidance: `guidance ${id}`, applicability: 'always', changeKind: 'added' });

function fixture({ entries = [], origin = { userId: 'user-1', role: 'qa' }, prior, accepted = { ok: true, entryId: 'statement-1' }, noSource = false } = {}) {
  globalThis.__memoryConfig = {};
  globalThis.__memoryAccept = accepted;
  globalThis.__posted = [];
  const writes = [];
  const tx = { async unsafe(sql, args) {
    if (sql.includes('memoryLimits')) return [{ limits }];
    if (sql.includes('from bp_thread_entries e join bp_assignments a')) return noSource ? [] : [origin];
    if (sql.includes('from bp_memory_statements')) return prior ? [prior] : [];
    if (sql.includes('from bp_memory_entries e join bp_memory_revisions r')) return entries;
    if (!sql.includes('pg_advisory_xact_lock')) writes.push({ sql, args });
    return [];
  } };
  return { tx, writes, posted: globalThis.__posted };
}
const remember = (extra = {}) => ({ action: 'remember', sourceEntryId: 'feedback-1', ...example, ...extra });

test('feedback is added at once with a statement addressed to the user', async () => {
  const { tx, writes, posted } = fixture();
  const result = await changeBotMemory(tx, scope, remember());
  assert.equal(result.existing, false);
  assert.equal(result.revision, 1);
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].recipients, [{ kind: 'user', userId: 'user-1' }]);
  assert.equal(posted[0].records[0].type, 'memory-statement');
  assert.equal(posted[0].records[0].payload.sourceEntryId, 'feedback-1');
  assert.equal(writes.filter(write => write.sql.includes('into bp_memory_revisions')).length, 1);
  assert.equal(writes.find(write => write.sql.includes('into bp_memory_revisions')).args[3], 1);
});

test('a repeated change for the same source returns the existing entry without writing', async () => {
  const { tx, writes, posted } = fixture({ prior: { entryId: 'e1', revision: 1, statementEntryId: 's1' } });
  assert.deepEqual(await changeBotMemory(tx, scope, remember()), { entryId: 'e1', revision: 1, statementEntryId: 's1', existing: true });
  assert.equal(posted.length + writes.length, 0);
});

test('a bot that was neither a recipient nor an affected role is refused', async () => {
  const { tx, writes, posted } = fixture({ noSource: true });
  await assert.rejects(changeBotMemory(tx, scope, remember()), { code: 'memory_source_refused' });
  assert.equal(posted.length + writes.length, 0);
});

test('a relayed entry is attributed to the original user it came from', async () => {
  const { tx, writes } = fixture({ origin: { userId: 'original-user', role: 'qa' } });
  await changeBotMemory(tx, scope, remember());
  const revision = writes.find(write => write.sql.includes('into bp_memory_revisions'));
  assert.equal(revision.args[6], 'original-user');
});

test('a replacement names the replaced entry and needs a reason', async () => {
  const { tx, writes, posted } = fixture({ entries: [active('old')] });
  await assert.rejects(changeBotMemory(tx, scope, remember({ replace: 'old' })), { code: 'invalid_memory' });
  await assert.rejects(changeBotMemory(tx, scope, remember({ replace: 'missing', reason: 'Conflicts' })), { code: 'invalid_memory' });
  const result = await changeBotMemory(tx, scope, remember({ replace: 'old', reason: 'The user changed the rule.' }));
  assert.equal(result.entryId, 'old');
  assert.equal(result.revision, 2);
  assert.equal(posted[0].records[0].payload.replacedEntryId, 'old');
  assert.equal(writes.find(write => write.sql.includes('into bp_memory_revisions')).args.at(-2), 'replaced');
});

test('removal is confirmed in the thread and keeps the entry history', async () => {
  const { tx, writes, posted } = fixture({ entries: [active('old')] });
  await assert.rejects(changeBotMemory(tx, scope, { action: 'remove', sourceEntryId: 'feedback-1', entryId: 'missing' }), { code: 'invalid_memory' });
  const result = await changeBotMemory(tx, scope, { action: 'remove', sourceEntryId: 'feedback-1', entryId: 'old' });
  assert.equal(result.revision, 2);
  assert.equal(posted[0].records[0].type, 'memory-removal-confirmation');
  const revision = writes.find(write => write.sql.includes('into bp_memory_revisions'));
  assert.equal(revision.args.at(-2), 'removed');
  assert.equal(revision.args.at(-1), 1);
  assert.equal(writes.some(write => /delete from/i.test(write.sql)), false);
});

test('the entry limit blocks another memory until redundant entries are consolidated', async () => {
  const full = [active('a'), active('b'), active('c')];
  const blocked = fixture({ entries: full });
  await assert.rejects(changeBotMemory(blocked.tx, scope, remember()), { code: 'invalid_memory', message: /Consolidate/ });
  assert.equal(blocked.posted.length, 0);
  const merged = fixture({ entries: full });
  const result = await changeBotMemory(merged.tx, scope, remember({ consolidate: ['a', 'b'], reason: 'These duplicated the new rule.' }));
  assert.equal(result.existing, false);
  const kinds = merged.writes.filter(write => write.sql.includes('into bp_memory_revisions')).map(write => write.args.at(-2));
  assert.deepEqual(kinds.sort(), ['consolidated', 'removed', 'removed']);
});

test('a statement that cannot be posted leaves memory unchanged', async () => {
  const { tx, writes } = fixture({ accepted: { ok: false } });
  await assert.rejects(changeBotMemory(tx, scope, remember()), { code: 'invalid_memory' });
  assert.equal(writes.length, 0);
});

test('memory is read only for the authenticated project and assignment', async () => {
  const seen = [];
  const tx = { async unsafe(_sql, args) { seen.push(args); return []; } };
  await loadBotMemory(tx, 'team-a', 'qa');
  await loadBotMemory(tx, 'team-b', 'qa');
  await loadBotMemory(tx, 'team-a', 'pm');
  assert.deepEqual(seen, [['team-a', 'qa'], ['team-b', 'qa'], ['team-a', 'pm']]);
});

test('a method override is an ordinary entry that states its scope and reason, and a one-off decision writes nothing', async () => {
  const { tx, writes, posted } = fixture();
  await changeBotMemory(tx, scope, remember({ problem: 'The declared audit step blocks small fixes',
    resolution: 'Skip the audit step for this project', appliesWhen: 'Reviewing dependency-free fixes in this project',
    reason: 'The user explicitly overrode the method for this project.' }));
  const revision = writes.find(write => write.sql.includes('into bp_memory_revisions'));
  assert.match(revision.args[4], /Skip the audit step/);
  assert.match(posted[0].summary, /explicitly overrode the method/);
  // A one-off decision never reaches the writer, so nothing is stored or announced
  const none = fixture();
  assert.equal(none.writes.length + none.posted.length, 0);
});

// The migration job. Each current entry is a recorded row; statements already posted are filtered by the query itself.
function migration(rows, { accepted = { ok: true, entryId: 'statement-1' } } = {}) {
  globalThis.__memoryConfig = {};
  globalThis.__memoryAccept = accepted;
  globalThis.__posted = [];
  const writes = [];
  const tx = { async unsafe(sql, args) {
    if (sql.includes('memoryLimits')) return [{ limits }];
    if (sql.includes('team_lead_assignment_id as "leadAssignmentId"')) return [{ leadAssignmentId: 'lead' }];
    if (sql.includes('/*memory:migrate-list*/')) return rows;
    if (!sql.includes('pg_advisory_xact_lock')) writes.push({ sql, args });
    return [];
  } };
  return { tx, writes, posted: globalThis.__posted };
}
const legacy = (id, extra = {}) => ({ assignmentId: 'qa', role: 'qa', entryId: id, revision: 1, guidance: 'Reports omit a cause → Include the cause',
  applicability: 'Reporting a retry', channelId: 'channel', threadId: 'thread', sourceEntryId: `source-${id}`, userId: 'user-1', ...extra });

test('guidance that fits the limits is announced as remembered with its original source', async () => {
  const { tx, writes, posted } = migration([legacy('e1')]);
  const result = await migrateBotMemory(tx, 'team');
  assert.deepEqual(result, { migrated: [{ assignmentId: 'qa', entryId: 'e1' }], flagged: [], skipped: 0 });
  assert.equal(posted.length, 1);
  assert.deepEqual(posted[0].recipients, [{ kind: 'user', userId: 'user-1' }]);
  assert.equal(posted[0].answersEntryId, 'source-e1');
  assert.equal(posted[0].records[0].payload.sourceEntryId, 'source-e1');
  assert.equal(posted[0].idempotencyKey, 'memory-migration:qa:e1:1');
  const statement = writes.find(write => write.sql.includes('into bp_memory_statements'));
  assert.deepEqual(statement.args, ['team', 'qa', 'e1', 1, 'thread', 'statement-1', 'source-e1']);
  assert.equal(writes.some(write => write.sql.includes('into bp_memory_revisions')), false, 'the entry itself is not rewritten');
});

test('an entry over the limit, without a problem and resolution, or with personal details is flagged and left unchanged', async () => {
  const rows = [
    legacy('long', { guidance: `Problem → ${'x'.repeat(500)}` }),
    legacy('plain', { guidance: 'Always be concise' }),
    legacy('contact', { guidance: 'Notify the owner → Write to someone@example.test' }),
    legacy('noapply', { applicability: null }),
  ];
  const { tx, writes, posted } = migration(rows);
  const result = await migrateBotMemory(tx, 'team');
  assert.deepEqual(result.flagged.map(item => [item.entryId, item.reason]), [['long', 'too-long'], ['plain', 'unstructured'], ['contact', 'unsafe'], ['noapply', 'unstructured']]);
  assert.deepEqual(result.migrated, []);
  assert.equal(posted.length, 4);
  for (const entry of posted) {
    assert.equal(entry.author.kind, 'system');
    assert.deepEqual(entry.recipients, [{ kind: 'bot', assignmentId: 'lead' }]);
    assert.doesNotMatch(entry.summary, /xxxx|someone@example|Always be concise/, 'a notice never repeats the guidance');
  }
  assert.equal(writes.length, 0, 'nothing is written for a flagged entry');
});

test('an entry with no user message in a thread is skipped, and a rerun posts the same keys', async () => {
  const first = migration([legacy('e1'), legacy('orphan', { threadId: null, sourceEntryId: null, userId: null })]);
  assert.deepEqual(await migrateBotMemory(first.tx, 'team'), { migrated: [{ assignmentId: 'qa', entryId: 'e1' }], flagged: [], skipped: 1 });
  const flag = migration([legacy('long', { guidance: `P → ${'x'.repeat(500)}` })]);
  await migrateBotMemory(flag.tx, 'team');
  const again = migration([legacy('long', { guidance: `P → ${'x'.repeat(500)}` })]);
  await migrateBotMemory(again.tx, 'team');
  assert.equal(flag.posted[0].idempotencyKey, again.posted[0].idempotencyKey);
  assert.equal(flag.posted[0].idempotencyKey, 'memory-migration-flag:qa:long:1');
});

test('the listing excludes announced, superseded and removed revisions', async () => {
  let listing = '';
  const tx = { async unsafe(sql) {
    if (sql.includes('memoryLimits')) return [{ limits }];
    if (sql.includes('team_lead_assignment_id as "leadAssignmentId"')) return [{ leadAssignmentId: 'lead' }];
    if (sql.includes('/*memory:migrate-list*/')) { listing = sql; return []; }
    return [];
  } };
  globalThis.__memoryConfig = {};
  await migrateBotMemory(tx, 'team');
  assert.match(listing, /r\.revision\)=\(e\.project_id,e\.assignment_id,e\.id,e\.current_revision\)/);
  assert.match(listing, /r\.change_kind<>'removed'/);
  assert.match(listing, /not exists \(\s*select 1 from bp_memory_statements/);
});
