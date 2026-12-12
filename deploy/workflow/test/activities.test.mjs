import test from 'node:test';
import assert from 'node:assert/strict';
import { createServer } from 'node:http';
import { createActivities } from '../dist/activities.js';

const token = 'x'.repeat(32);
const request = { installationId: 'i', projectId: 'p', runId: 'r', planDigest: 'digest', phase: 'start', occurrence: 1, operationKey: 'r:1' };

async function withServer(handler, run) {
  const calls = [];
  const server = createServer((req, res) => {
    let body = '';
    req.on('data', chunk => { body += chunk; });
    req.on('end', () => { calls.push({ url: req.url, authorization: req.headers.authorization, body }); handler(res, calls.length); });
  });
  await new Promise(resolve => server.listen(0, '127.0.0.1', resolve));
  try { await run(`http://127.0.0.1:${server.address().port}`, calls); } finally { await new Promise(resolve => server.close(resolve)); }
}
const reply = (status, value) => res => { res.writeHead(status, { 'content-type': 'application/json' }); res.end(JSON.stringify(value)); };

test('the activity adapter uses its configured private endpoint and validates outcomes', async () => {
  assert.throws(() => createActivities('http://user:secret@example.invalid', token));
  assert.throws(() => createActivities('http://service', 'short'));
  let next = reply(200, { kind: 'not-started' });
  await withServer((res, n) => next(res, n), async (endpoint, calls) => {
    const activities = createActivities(endpoint, token);
    assert.deepEqual(await activities.reconcilePhase(request), { kind: 'not-started' });
    assert.equal(calls[0].url, '/internal/workflow-activities/reconcile');
    assert.equal(calls[0].authorization, `Bearer ${token}`);
    assert.deepEqual(JSON.parse(calls[0].body), request);
    await assert.rejects(activities.executePhase(request), /Invalid/);
    next = reply(200, { kind: 'advance', nextPhase: 'start', delaySeconds: 2 });
    assert.deepEqual(await activities.executePhase(request), { kind: 'advance', nextPhase: 'start', delaySeconds: 2 });
    next = reply(200, { kind: 'advance', nextPhase: 'start', delaySeconds: -1 });
    await assert.rejects(activities.executePhase(request), /Invalid/);
    next = reply(500, {});
    await assert.rejects(activities.reconcilePhase(request), /not confirmed/);
    next = reply(302, {});
    await assert.rejects(activities.reconcilePhase(request), /not confirmed/);
  });
});

test('the worker call keeps its own deadline and no longer relies on fetch', async () => {
  // The built-in fetch abandons a call after 300 seconds without headers. That wait cannot be unit tested,
  // so this checks the deadline in use and that the source no longer calls fetch.
  const savedTimeout = AbortSignal.timeout;
  const limits = [];
  try {
    AbortSignal.timeout = ms => { limits.push(ms); return savedTimeout.call(AbortSignal, ms); };
    await withServer(reply(200, { kind: 'not-started' }), async endpoint => {
      await createActivities(endpoint, token).reconcilePhase(request);
      await createActivities(endpoint, token, 1200000).reconcilePhase(request);
    });
    assert.deepEqual(limits, [240000, 1230000]);
  } finally { AbortSignal.timeout = savedTimeout; }
  const source = await import('node:fs/promises').then(fs => fs.readFile(new URL('../src/activities.ts', import.meta.url), 'utf8'));
  assert.doesNotMatch(source, /\bfetch\(/);
});

test('the specialist turn timeout is optional and bounded', () => {
  for (const bad of [0, 59999, 1800001, 1.5, Number.NaN]) assert.throws(() => createActivities('http://service', token, bad), /turn timeout/);
});

test('a slow phase call heartbeats while it runs and stops afterwards', async () => {
  const { MockActivityEnvironment } = await import('@temporalio/testing');
  let beats = 0;
  const environment = new MockActivityEnvironment();
  environment.on('heartbeat', () => { beats++; });
  await withServer((res) => setTimeout(() => reply(200, { kind: 'advance', nextPhase: 'next' })(res), 250), async (endpoint) => {
    const activities = createActivities(endpoint, token, undefined, 40);
    const outcome = await environment.run(() => activities.executePhase(request));
    assert.deepEqual(outcome, { kind: 'advance', nextPhase: 'next' });
  });
  assert.ok(beats >= 3, `expected repeated heartbeats, saw ${beats}`);
  const settled = beats;
  await new Promise(resolve => setTimeout(resolve, 150));
  assert.equal(beats, settled);
});
