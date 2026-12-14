import { request as httpRequest } from 'node:http';
import { request as httpsRequest } from 'node:https';
import { Context } from '@temporalio/activity';
import type { PhaseOutcome, PhaseRequest, WorkflowActivities } from './contracts.js';

function parseOutcome(value: unknown, reconcile: boolean): PhaseOutcome | { kind: 'not-started' } {
  if (!value || typeof value !== 'object' || Array.isArray(value)) throw new Error('Invalid workflow activity response.');
  const item = value as Record<string, unknown>;
  const text = (key: string) => typeof item[key] === 'string' && (item[key] as string).trim().length > 0 && (item[key] as string).length <= 4000;
  if (item.kind === 'advance' && text('nextPhase') && (item.delaySeconds === undefined ||
      (Number.isSafeInteger(item.delaySeconds) && (item.delaySeconds as number) >= 0 && (item.delaySeconds as number) <= 31536000))) {
    return { kind: 'advance', nextPhase: item.nextPhase as string, ...(item.delaySeconds !== undefined ? { delaySeconds: item.delaySeconds as number } : {}) };
  }
  if (item.kind === 'wait' && text('decisionId') && text('question')) return { kind: 'wait', decisionId: item.decisionId as string, question: item.question as string };
  if (item.kind === 'coordination-wait' && text('reason') && typeof item.holdId === 'string' && /^[a-f0-9-]{36}$/.test(item.holdId)) {
    return { kind: item.kind, holdId: item.holdId, reason: item.reason as string };
  }
  if (item.kind === 'complete' && text('result')) return { kind: 'complete', result: item.result as string };
  if ((item.kind === 'blocked' || item.kind === 'uncertain') && text('reason')) return { kind: item.kind, reason: item.reason as string };
  if (reconcile && item.kind === 'not-started') return { kind: 'not-started' };
  throw new Error('Invalid workflow activity response.');
}

/**
 * The built-in fetch gives up after five minutes without response headers, which would abandon a
 * specialist turn that is still working. This client waits for the caller's own deadline instead.
 */
function post(url: URL, headers: Record<string, string>, body: string, timeoutMs: number) {
  return new Promise<{ ok: boolean; json: () => unknown }>((resolve, reject) => {
    const send = url.protocol === 'https:' ? httpsRequest : httpRequest;
    const req = send(url, { method: 'POST', headers: { ...headers, 'content-length': String(Buffer.byteLength(body)) }, signal: AbortSignal.timeout(timeoutMs) }, res => {
      const chunks: Buffer[] = [];
      let size = 0;
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > 1_000_000) { req.destroy(new Error('The OpenBot workflow activity response was too large.')); return; }
        chunks.push(chunk);
      });
      res.on('error', reject);
      res.on('end', () => resolve({
        ok: res.statusCode !== undefined && res.statusCode >= 200 && res.statusCode < 300,
        json: () => JSON.parse(Buffer.concat(chunks).toString('utf8')),
      }));
    });
    req.on('error', reject);
    req.end(body);
  });
}

/** The endpoint is a private OpenBot policy adapter, never a model-provided URL. */
export function createActivities(endpoint: string, token: string, turnTimeoutMs?: number, heartbeatMs = 30000): WorkflowActivities {
  const base = new URL(endpoint);
  if (!['http:', 'https:'].includes(base.protocol) || base.username || base.password || token.length < 32) throw new Error('Configure the private workflow activity endpoint and token.');
  if (turnTimeoutMs !== undefined && (!Number.isInteger(turnTimeoutMs) || turnTimeoutMs < 60000 || turnTimeoutMs > 1800000)) throw new Error('The workflow turn timeout must be a whole number of milliseconds from 60000 to 1800000.');
  // Outlast the server's specialist turn limit so a late result is not abandoned by the worker
  const callTimeoutMs = turnTimeoutMs === undefined ? 240000 : turnTimeoutMs + 30000;
  // Report liveness while the long call runs so Temporal notices a lost worker without waiting for the full timeout
  async function withHeartbeat<T>(work: Promise<T>) {
    const beat = () => { try { Context.current().heartbeat(); } catch { /* not running inside an activity */ } };
    beat();
    const timer = setInterval(beat, heartbeatMs);
    try { return await work; } finally { clearInterval(timer); }
  }
  async function call(operation: 'execute' | 'reconcile', request: PhaseRequest) {
    const response = await withHeartbeat(post(new URL(`/internal/workflow-activities/${operation}`, base),
      { 'content-type': 'application/json', authorization: `Bearer ${token}` }, JSON.stringify(request), callTimeoutMs));
    if (!response.ok) throw new Error('The OpenBot workflow activity was not confirmed.');
    return parseOutcome(response.json(), operation === 'reconcile');
  }
  return {
    async executePhase(request) {
      const outcome = await call('execute', request);
      if (outcome.kind === 'not-started') throw new Error('Invalid execution response.');
      return outcome;
    },
    reconcilePhase: request => call('reconcile', request),
  };
}
