import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'blueprint-thread-deliveries-'));
const source = join(directory, 'source');
await mkdir(join(source, 'contract'), { recursive: true });
await writeFile(join(source, 'package.json'), '{"type":"module"}');
for (const name of ['thread-deliveries.ts', 'access.ts']) await copyFile(resolve('deploy/openbot/product', name), join(source, name));
await copyFile(resolve('src/types.ts'), join(source, 'contract/types.ts'));
await copyFile(resolve('src/readiness.ts'), join(source, 'contract/readiness.ts'));
execFileSync(resolve('node_modules/.bin/tsc'), [
  '--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node',
  '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
  '--rootDir', source, '--outDir', directory, join(source, 'thread-deliveries.ts'),
], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const { claimDelivery, expireLeases, recordReply, recordFailure, requireClaimedDelivery, readOpenRequests, readReminderTarget, ERROR_CLASSES } = await import(pathToFileURL(join(directory, 'thread-deliveries.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

// A stand-in for the delivery table. Statements are routed by the tag comment that starts each one.
function fakeDatabase(deliveries, { now = () => Date.parse('2026-12-16T12:00:00Z'), authors = {} } = {}) {
  const state = { deliveries: deliveries.map(item => ({ attempts: 0, state: 'Pending', claimId: null, leaseUntil: null, errorClass: null, reminderOf: null, answeredBy: null, thread: 't1', ...item })) };
  const view = d => ({ projectId: 'p1', id: d.id, threadId: d.thread, entryId: d.entryId, assignmentId: d.assignmentId, claimId: d.claimId, attempts: d.attempts, reminderOf: d.reminderOf, errorClass: d.errorClass });
  const tx = {
    async unsafe(sql, args = []) {
      const tag = /^\s*\/\*(\S+)\*\//.exec(sql)?.[1];
      switch (tag) {
        case 'delivery:skip-answered': {
          const skipped = [];
          for (const d of state.deliveries.filter(item => item.state === 'Pending' && item.reminderOf)) {
            const original = state.deliveries.find(o => o.entryId === d.reminderOf && o.assignmentId === d.assignmentId && o.state === 'Answered');
            if (original) { d.state = 'Answered'; d.answeredBy = original.answeredBy; skipped.push({ id: d.id }); }
          }
          return skipped;
        }
        case 'delivery:expire': {
          const expired = state.deliveries.filter(d => d.state === 'Running' && d.leaseUntil <= now());
          for (const d of expired) Object.assign(d, { state: 'Failed', errorClass: 'lease-expired', claimId: null, leaseUntil: null });
          return expired.map(view);
        }
        case 'delivery:claim': {
          const [claimId, minutes] = args;
          const ready = state.deliveries.filter(d => d.state === 'Pending' && !state.deliveries.some(o => o.assignmentId === d.assignmentId && o.thread === d.thread && (o.state === 'Running' || (o.state === 'Pending' && o.order < d.order))))
            .sort((a, b) => a.order - b.order)[0];
          if (!ready) return [];
          Object.assign(ready, { state: 'Running', attempts: ready.attempts + 1, claimId, leaseUntil: now() + minutes * 60_000 });
          return [view(ready)];
        }
        case 'delivery:answer': {
          const [, id, claimId, entryId] = args;
          const d = state.deliveries.find(item => item.id === id);
          if (!d || d.claimId !== claimId || d.state !== 'Running' || d.leaseUntil <= now() || authors[entryId] !== d.assignmentId) return [];
          Object.assign(d, { state: 'Answered', answeredBy: entryId, claimId: null, leaseUntil: null });
          return [{ id }];
        }
        case 'delivery:fail': {
          const [, id, claimId, errorClass] = args;
          const d = state.deliveries.find(item => item.id === id);
          if (!d || d.claimId !== claimId || d.state !== 'Running') return [];
          Object.assign(d, { state: 'Failed', errorClass, claimId: null, leaseUntil: null });
          return [view(d)];
        }
        case 'delivery:require': {
          const [, id, claimId, assignmentId] = args;
          const d = state.deliveries.find(item => item.id === id);
          return d && d.claimId === claimId && d.assignmentId === assignmentId && d.state === 'Running' && d.leaseUntil > now() ? [{ id, threadId: d.thread, entryId: d.entryId }] : [];
        }
        case 'delivery:open-requests': {
          const [, thread, author, limit] = args;
          return state.deliveries.filter(d => d.thread === thread && d.author === author && d.state !== 'Answered' && !d.reminderOf)
            .sort((a, b) => a.order - b.order).slice(0, limit).map(d => ({ entryId: d.entryId, recipient: d.role, ageMinutes: Math.max(0, Math.floor((now() - d.createdAt) / 60_000)) }));
        }
        case 'delivery:reminder-target': {
          const [, thread, entryId, recipient, author] = args;
          const d = state.deliveries.find(item => item.thread === thread && item.entryId === entryId && item.assignmentId === recipient && item.author === author && !item.reminderOf && !item.isAssignment);
          return d ? [{ entryId, reminders: String(state.deliveries.filter(o => o.reminderOf === entryId && o.assignmentId === recipient).length) }] : [];
        }
        default: throw new Error(`unexpected statement ${sql.slice(0, 80)}`);
      }
    },
  };
  return { state, tx, advance(minutes) { const base = now; now = () => base() + minutes * 60_000; } };
}
const delivery = (id, assignmentId, order, extra = {}) => ({ id, assignmentId, entryId: `e-${id}`, order, ...extra });

test('a delivery is claimed with a lease and each claim runs once', async () => {
  const { state, tx } = fakeDatabase([delivery('d1', 'pm', 1)]);
  const claimed = await claimDelivery(tx, { leaseMinutes: 40 });
  assert.equal(claimed.id, 'd1');
  assert.equal(claimed.attempts, 1);
  assert.ok(claimed.claimId);
  assert.equal(state.deliveries[0].leaseUntil - Date.parse('2026-12-16T12:00:00Z'), 40 * 60_000);
  assert.equal(await claimDelivery(tx, { leaseMinutes: 40 }), undefined, 'a running delivery cannot be claimed again');
});

test('one delivery per bot runs at a time and deliveries keep their order', async () => {
  const { tx } = fakeDatabase([delivery('d1', 'pm', 1), delivery('d2', 'pm', 2), delivery('d3', 'qa', 3)]);
  assert.equal((await claimDelivery(tx, { leaseMinutes: 40 })).id, 'd1');
  assert.equal((await claimDelivery(tx, { leaseMinutes: 40 })).id, 'd3', 'qa is free while pm is busy');
  assert.equal(await claimDelivery(tx, { leaseMinutes: 40 }), undefined, 'the second pm delivery waits for the first');
});

test('a reply answers the delivery only for the claim and only from the named bot', async () => {
  const { state, tx } = fakeDatabase([delivery('d1', 'pm', 1)], { authors: { 'reply-1': 'pm', 'other-1': 'qa' } });
  const claimed = await claimDelivery(tx, { leaseMinutes: 40 });
  await assert.rejects(recordReply(tx, { projectId: 'p1', deliveryId: 'd1', claimId: 'wrong', replyEntryId: 'reply-1' }), error => error.code === 'delivery_not_claimed');
  await assert.rejects(recordReply(tx, { projectId: 'p1', deliveryId: 'd1', claimId: claimed.claimId, replyEntryId: 'other-1' }), error => error.code === 'delivery_not_claimed');
  await recordReply(tx, { projectId: 'p1', deliveryId: 'd1', claimId: claimed.claimId, replyEntryId: 'reply-1' });
  assert.equal(state.deliveries[0].state, 'Answered');
  assert.equal(state.deliveries[0].answeredBy, 'reply-1');
  await assert.rejects(recordReply(tx, { projectId: 'p1', deliveryId: 'd1', claimId: claimed.claimId, replyEntryId: 'reply-1' }), error => error.code === 'delivery_not_claimed');
});

test('a failure records only an error class and a stack trace or identifier is refused', async () => {
  const { state, tx } = fakeDatabase([delivery('d1', 'pm', 1)]);
  const claimed = await claimDelivery(tx, { leaseMinutes: 40 });
  assert.deepEqual([...ERROR_CLASSES].sort(), ['invalid-reply', 'lease-expired', 'memory-unavailable', 'turn-failed']);
  await assert.rejects(recordFailure(tx, { projectId: 'p1', deliveryId: 'd1', claimId: claimed.claimId, errorClass: 'Error: boom at x.ts:10' }), error => error.code === 'invalid_error_class');
  assert.equal(state.deliveries[0].state, 'Running');
  const failed = await recordFailure(tx, { projectId: 'p1', deliveryId: 'd1', claimId: claimed.claimId, errorClass: 'invalid-reply' });
  assert.equal(failed.errorClass, 'invalid-reply');
  assert.equal(state.deliveries[0].state, 'Failed');
  assert.equal(await claimDelivery(tx, { leaseMinutes: 40 }), undefined, 'a failed delivery is never retried by a background process');
});

test('an expired lease fails that delivery with the lease-expired class and nothing else', async () => {
  const database = fakeDatabase([delivery('d1', 'pm', 1), delivery('d2', 'qa', 2)]);
  await claimDelivery(database.tx, { leaseMinutes: 40 });
  assert.deepEqual(await expireLeases(database.tx), []);
  database.advance(41);
  const expired = await expireLeases(database.tx);
  assert.deepEqual(expired.map(item => [item.id, item.errorClass]), [['d1', 'lease-expired']]);
  assert.equal(database.state.deliveries[1].state, 'Pending');
  assert.equal(database.state.deliveries[0].claimId, null);
});

test('a reminder is skipped once the original request has been answered', async () => {
  const { state, tx } = fakeDatabase([
    delivery('d1', 'pm', 1, { state: 'Answered', answeredBy: 'reply-1' }),
    delivery('d2', 'pm', 2, { reminderOf: 'e-d1' }),
  ]);
  assert.equal(await claimDelivery(tx, { leaseMinutes: 40 }), undefined);
  assert.equal(state.deliveries[1].state, 'Answered');
  assert.equal(state.deliveries[1].answeredBy, 'reply-1');
  assert.equal(state.deliveries[1].attempts, 0, 'the bot never ran for the reminder');
});

test('a reminder runs when the original request is still open', async () => {
  const { tx } = fakeDatabase([
    delivery('d1', 'pm', 1, { state: 'Failed', errorClass: 'turn-failed' }),
    delivery('d2', 'pm', 2, { reminderOf: 'e-d1' }),
  ]);
  const claimed = await claimDelivery(tx, { leaseMinutes: 40 });
  assert.equal(claimed.id, 'd2');
  assert.equal(claimed.reminderOf, 'e-d1');
});

test('a bot invocation is refused unless it carries its own claimed, unexpired delivery', async () => {
  const database = fakeDatabase([delivery('d1', 'pm', 1)]);
  const input = claimId => ({ projectId: 'p1', deliveryId: 'd1', claimId, assignmentId: 'pm' });
  await assert.rejects(requireClaimedDelivery(database.tx, input('none')), error => error.code === 'delivery_required' && error.status === 403);
  const claimed = await claimDelivery(database.tx, { leaseMinutes: 40 });
  assert.equal((await requireClaimedDelivery(database.tx, input(claimed.claimId))).entryId, 'e-d1');
  await assert.rejects(requireClaimedDelivery(database.tx, { ...input(claimed.claimId), assignmentId: 'qa' }), error => error.code === 'delivery_required');
  database.advance(41);
  await assert.rejects(requireClaimedDelivery(database.tx, input(claimed.claimId)), error => error.code === 'delivery_required');
});

test('the lease length must be a positive whole number of minutes', async () => {
  const { tx } = fakeDatabase([delivery('d1', 'pm', 1)]);
  for (const leaseMinutes of [0, -1, 1.5, Number.NaN, 10_000]) {
    await assert.rejects(claimDelivery(tx, { leaseMinutes }), error => error.code === 'invalid_delivery_settings');
  }
});

test('open requests are the lead requests without an answer, with their age, and never include reminders', async () => {
  const start = Date.parse('2026-12-16T11:30:00Z');
  const { tx } = fakeDatabase([
    delivery('d1', 'a-dev', 1, { author: 'lead', role: 'developer', createdAt: start }),
    delivery('d2', 'a-qa', 2, { author: 'lead', role: 'qa', createdAt: start, state: 'Answered', answeredBy: 'r1' }),
    delivery('d3', 'a-pm', 3, { author: 'lead', role: 'product-manager', createdAt: start, state: 'Failed', errorClass: 'turn-failed' }),
    delivery('d4', 'a-dev', 4, { author: 'lead', role: 'developer', createdAt: start, reminderOf: 'e-d1' }),
    delivery('d5', 'a-dev', 5, { author: 'someone-else', role: 'developer', createdAt: start }),
  ]);
  const open = await readOpenRequests(tx, { projectId: 'p1', threadId: 't1', authorAssignmentId: 'lead' });
  assert.deepEqual(open, [
    { entryId: 'e-d1', recipient: 'developer', ageMinutes: 30 },
    { entryId: 'e-d3', recipient: 'product-manager', ageMinutes: 30 },
  ]);
});

test('a reminder target counts earlier reminders and excludes phase assignments and other authors', async () => {
  const { tx } = fakeDatabase([
    delivery('d1', 'a-dev', 1, { author: 'lead' }),
    delivery('d2', 'a-dev', 2, { author: 'lead', reminderOf: 'e-d1' }),
    delivery('d3', 'a-dev', 3, { author: 'lead', isAssignment: true }),
    delivery('d4', 'a-dev', 4, { author: 'other' }),
  ]);
  const base = { projectId: 'p1', threadId: 't1', recipientAssignmentId: 'a-dev', authorAssignmentId: 'lead' };
  assert.deepEqual(await readReminderTarget(tx, { ...base, entryId: 'e-d1' }), { entryId: 'e-d1', reminders: 1 });
  assert.equal(await readReminderTarget(tx, { ...base, entryId: 'e-d3' }), undefined);
  assert.equal(await readReminderTarget(tx, { ...base, entryId: 'e-d4' }), undefined);
  assert.equal(await readReminderTarget(tx, { ...base, entryId: 'e-d2' }), undefined);
});
