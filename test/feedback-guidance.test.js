import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'openbot-guidance-test-'));
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const out = join(directory, 'out');
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--noCheck', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
  '--rootDir', resolve('deploy/openbot/product'), '--outDir', out, resolve('deploy/openbot/product/feedback.ts')], { stdio: 'pipe' });
await writeFile(join(out, 'package.json'), '{"type":"module"}');
await mkdir(join(out, 'contract'), { recursive: true });
for (const name of ['types.js', 'schema.js', 'readiness.js']) await copyFile(resolve('dist/src', name), join(out, 'contract', name));
// Replace the thread-entry module so the memory writer runs against a recorded fake
await writeFile(join(out, 'thread-entries.js'), `
export const readEntryConfig = async () => ({});
export const acceptEntry = async (_tx, _config, entry) => { globalThis.__posted.push(entry); return { ok: true, entryId: 'statement-' + globalThis.__posted.length }; };
`);
const { recordGuidance, readGuidance, normalizeGuidance, captureDecisionGuidance, decideGuidanceProposal, rememberFeedback, botGuidance } = await import(pathToFileURL(join(out, 'feedback.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const owner = { id: 'owner', role: 'user' };
const manager = { id: 'manager', role: 'user' };

/** In-memory stand-in for the guidance tables: entries, immutable revisions, conflicts, receipts and proposals. */
function fakeModule({ permissions = { owner: ['read', 'feedback'], manager: ['read', 'feedback', 'manage'] }, channels = ['chat'] } = {}) {
  const state = { entries: new Map(), revisions: [], conflicts: [], mutations: new Map(), messages: new Set(), proposals: new Map(), overlays: [], readable: new Set(channels), queries: [] };
  const unsafe = async (sql, args = []) => {
    state.queries.push(sql);
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.includes('from bp_projects p join bp_memberships m')) return permissions[args[1]] ? [{ id: 'project', state: 'Operational', permissions: permissions[args[1]] }] : [];
    if (sql.includes('join bp_conversations c on c.project_id = a.project_id')) return state.readable.has(args[2]) ? [{ id: args[1] }] : [];
    if (sql.includes('from intelligence_channel_mappings')) return [];
    if (sql.includes('from group_messages')) return state.messages.has(`${args[0]}/${args[1]}`) ? [{ id: args[1] }] : [];
    if (sql.includes('select digest,response from bp_mutations')) { const row = state.mutations.get(args[2]); return row ? [row] : []; }
    if (sql.includes('insert into bp_mutations')) { state.mutations.set(args[2], { digest: args[3], response: JSON.parse(args[4]) }); return []; }
    if (sql.includes('rtrim(lower(regexp_replace')) {
      const found = state.revisions.find(item => state.entries.get(item.entryId) === item.revision && state.readable.has(item.source.conversationId) &&
        normalizeGuidance(item.guidance) === args[3] && (item.applicability ?? '').trim().toLowerCase() === args[4]);
      return found ? [{ id: found.entryId, revision: found.revision }] : [];
    }
    if (sql.includes('insert into bp_memory_entries')) { state.entries.set(args[2], 1); return []; }
    if (sql.includes('insert into bp_memory_revisions')) {
      state.revisions.push({ entryId: args[2], revision: args[3], guidance: args[4], source: JSON.parse(args[5]), author: args[6], applicability: args[7], kind: args[8], decisionId: args[9], supersedes: args[10] });
      return [];
    }
    if (sql.includes('for update of e')) {
      const revision = state.entries.get(args[2]); const item = state.revisions.find(row => row.entryId === args[2] && row.revision === revision);
      return item && state.readable.has(item.source.conversationId) ? [{ revision, guidance: item.guidance, applicability: item.applicability }] : [];
    }
    if (sql.includes("from bp_memory_conflicts where project_id=$1 and assignment_id=$2 and entry_id=$3 and state='Pending' for update")) {
      const found = state.conflicts.find(item => item.entryId === args[2] && item.state === 'Pending');
      return found ? [{ id: found.id, baseRevision: found.baseRevision, messageId: found.source.messageId, conversationId: found.source.conversationId }] : [];
    }
    if (sql.includes('update bp_memory_entries set current_revision')) { state.entries.set(args[2], args[3]); return []; }
    if (sql.includes('insert into bp_memory_conflicts')) { state.conflicts.push({ id: args[2], entryId: args[3], baseRevision: args[4], source: JSON.parse(args[6]), state: 'Pending' }); return []; }
    if (sql.includes('update bp_memory_conflicts set state')) { state.conflicts.find(item => item.id === args[2]).state = 'Resolved'; return []; }
    if (sql.includes('insert into bp_reconciliation_intents')) return [];
    if (sql.includes('from bp_guidance_proposals where')) return [];
    throw Error(`Unexpected query ${sql.slice(0, 70)}`);
  };
  const tx = { unsafe };
  return { state, module: { database: { unsafe, async begin(callback) { return callback(tx); } } } };
}
const say = (state, channel, id) => { state.messages.add(`${channel}/${id}`); return { conversationId: channel, messageId: id }; };

test('equivalent feedback consolidates into one entry and a different condition is separate', async () => {
  const { module, state } = fakeModule();
  const first = await recordGuidance(module, owner, 'project', 'lead', { guidance: 'Ask before deploying to staging.', source: say(state, 'chat', 'm1') }, 'k1');
  assert.deepEqual(first, { id: first.id, revision: 1 });
  const again = await recordGuidance(module, owner, 'project', 'lead', { guidance: '  ASK before   deploying to staging ', source: say(state, 'chat', 'm2') }, 'k2');
  assert.equal(again.id, first.id); assert.equal(again.status, 'duplicate');
  assert.equal(state.entries.size, 1); assert.equal(state.revisions.length, 1);
  const conditional = await recordGuidance(module, owner, 'project', 'lead', { guidance: 'Ask before deploying to staging.', applicability: 'incidents', source: say(state, 'chat', 'm3') }, 'k3');
  assert.notEqual(conditional.id, first.id);
  // An idempotent replay returns the first response and does not write again.
  const writes = state.revisions.length;
  assert.deepEqual(await recordGuidance(module, owner, 'project', 'lead', { guidance: 'Ask before deploying to staging.', source: { conversationId: 'chat', messageId: 'm1' } }, 'k1'), first);
  assert.equal(state.revisions.length, writes);
  await assert.rejects(recordGuidance(module, owner, 'project', 'lead', { guidance: 'Different', source: { conversationId: 'chat', messageId: 'm1' } }, 'k1'), error => error.code === 'idempotency_conflict');
  assert.equal(normalizeGuidance(' Use  Tabs; '), 'use tabs');
});

test('an authorized correction supersedes the entry, a restatement is a no-op and a stale base is rejected', async () => {
  const { module, state } = fakeModule();
  const entry = await recordGuidance(module, owner, 'project', 'lead', { guidance: 'Prefer small pull requests', source: say(state, 'chat', 'm1') }, 'k1');
  const corrected = await recordGuidance(module, owner, 'project', 'lead', { guidance: 'Prefer pull requests under 300 lines', entryId: entry.id, expectedRevision: 1, source: say(state, 'chat', 'm2') }, 'k2');
  assert.equal(corrected.revision, 2);
  assert.equal(state.revisions.at(-1).supersedes, 1);
  assert.equal(state.revisions.length, 2, 'the superseded revision is retained as history');
  const restated = await recordGuidance(module, owner, 'project', 'lead', { guidance: 'prefer pull requests under 300 lines.', entryId: entry.id, expectedRevision: 2, source: say(state, 'chat', 'm3') }, 'k3');
  assert.deepEqual(restated, { id: entry.id, revision: 2, status: 'unchanged' });
  assert.equal(state.revisions.length, 2);
  await assert.rejects(recordGuidance(module, owner, 'project', 'lead', { guidance: 'Stale', entryId: entry.id, expectedRevision: 1, source: say(state, 'chat', 'm4') }, 'k4'), error => error.code === 'guidance_conflict');
  // Authority: no feedback permission, an unreadable origin, or an unverified message fail closed.
  const none = fakeModule({ permissions: { owner: ['read'] } });
  await assert.rejects(recordGuidance(none.module, owner, 'project', 'lead', { guidance: 'x', source: say(none.state, 'chat', 'm1') }, 'k1'), error => error.code === 'project_permission_denied');
  await assert.rejects(recordGuidance(module, owner, 'project', 'lead', { guidance: 'x', source: { conversationId: 'chat', messageId: 'never-sent' } }, 'k5'), error => error.code === 'feedback_source_not_found');
  await assert.rejects(recordGuidance(module, owner, 'project', 'lead', { guidance: 'x', source: say(state, 'other-chat', 'm5') }, 'k6'), error => error.code === 'feedback_source_not_found');
  state.readable.delete('chat');
  await assert.rejects(recordGuidance(module, owner, 'project', 'lead', { guidance: 'y', entryId: entry.id, expectedRevision: 2, source: say(state, 'chat', 'm6') }, 'k7'), error => error.code === 'feedback_source_not_found');
});

test('an unresolved conflict keeps the current guidance and blocks silent replacement', async () => {
  const { module, state } = fakeModule();
  const entry = await recordGuidance(module, owner, 'project', 'lead', { guidance: 'Always ask first', source: say(state, 'chat', 'm1') }, 'k1');
  const conflict = await recordGuidance(module, owner, 'project', 'lead', { guidance: 'Never ask first', conflict: true, entryId: entry.id, expectedRevision: 1, source: say(state, 'chat', 'm2') }, 'k2');
  assert.equal(conflict.status, 'needs-clarification');
  assert.equal(state.entries.get(entry.id), 1, 'the current revision is unchanged');
  assert.equal(state.revisions.length, 1);
  await assert.rejects(recordGuidance(module, owner, 'project', 'lead', { guidance: 'Another', entryId: entry.id, expectedRevision: 1, source: say(state, 'chat', 'm3') }, 'k3'), error => error.code === 'guidance_conflict_pending');
  // The clarification must come from a new message.
  await assert.rejects(recordGuidance(module, owner, 'project', 'lead', { guidance: 'Ask first on Fridays', entryId: entry.id, expectedRevision: 1, resolveConflictId: conflict.conflictId, source: { conversationId: 'chat', messageId: 'm2' } }, 'k4'), error => error.code === 'guidance_conflict_pending');
  const resolved = await recordGuidance(module, owner, 'project', 'lead', { guidance: 'Ask first on Fridays', entryId: entry.id, expectedRevision: 1, resolveConflictId: conflict.conflictId, source: say(state, 'chat', 'm5') }, 'k5');
  assert.equal(resolved.revision, 2);
  assert.equal(state.conflicts[0].state, 'Resolved');
  // Reading keeps the previous valid guidance, flagged, instead of dropping it.
  const sql = [];
  await readGuidance({ unsafe: async text => { sql.push(text); return []; } }, owner, 'project', 'lead');
  assert.match(sql[0], /as conflicted/);
  assert.doesNotMatch(sql[0], /not exists \(select 1 from bp_memory_conflicts/);
  assert.match(sql[0], /join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=\$3/);
  assert.match(sql[0], /ch.deleted_at is null/);
});

test('invalid feedback and proposals are refused before anything is stored', async () => {
  const { module, state } = fakeModule();
  const source = say(state, 'chat', 'm1');
  const bad = [
    { guidance: 'x', source, applicability: ' ' }, { guidance: 'x', source, applicability: 'a'.repeat(501) }, { guidance: 'x', source, applicability: 'a\0b' },
    { guidance: 'x', source, proposal: { targetKind: 'prompt', targetKey: 'a', change: 'x' } },
    { guidance: 'x', source, proposal: { targetKind: 'rule', targetKey: '../a', change: 'x' } },
    { guidance: 'x', source, proposal: { targetKind: 'rule', targetKey: 'a', change: 'x', extra: 1 } },
    { guidance: 'x', source, proposal: { targetKind: 'rule', targetKey: 'a', change: ' ' } },
    { guidance: 'x', source, proposal: { targetKind: 'rule', targetKey: 'a', change: 'x', baseRevision: -1 } },
    { guidance: 'x', source, entryId: 'e', expectedRevision: 1, conflict: true, proposal: { targetKind: 'rule', targetKey: 'a', change: 'x' } },
  ];
  for (const input of bad) await assert.rejects(recordGuidance(module, owner, 'project', 'lead', input, 'k'), error => error.code === 'invalid_feedback');
  assert.equal(state.queries.length, 0);
  for (const decision of ['maybe', undefined]) await assert.rejects(decideGuidanceProposal(module, manager, 'project', 'lead', 'p', decision), error => error.code === 'invalid_proposal_decision');
  await assert.rejects(decideGuidanceProposal(module, manager, 'project', 'lead', 'p', 'apply', -1), error => error.code === 'invalid_proposal_decision');
});

test('a proposal is applied only with manage authority and is otherwise staged for approval', async () => {
  const { module, state } = fakeModule();
  const queries = [];
  const proposal = { targetKind: 'rule', targetKey: 'release-policy', change: 'Require two approvals.' };
  // Without manage the update waits as Pending and nothing is written to a target overlay.
  const originalUnsafe = module.database.unsafe;
  const wrap = tx => ({ async unsafe(sql, args) {
    queries.push(sql);
    if (sql.includes('select state from bp_guidance_proposals')) return [];
    if (sql.includes('coalesce(max(revision),0)')) return [{ revision: 0 }];
    if (sql.includes('insert into bp_guidance_proposals')) { state.proposals.set(args[2], { state: 'Pending', base: args[8] }); return []; }
    if (sql.includes('insert into bp_guidance_overlays')) { state.overlays.push(args); return []; }
    if (/from bp_memory_entries\s+where project_id=\$1 and assignment_id=\$2 and id=\$3 for share/.test(sql)) return [{ revision: 1 }];
    if (sql.includes("from bp_memory_conflicts where project_id=$1 and assignment_id=$2 and entry_id=$3 and state='Pending' for share")) return [];
    if (sql.includes('update bp_guidance_proposals')) return [];
    return tx.unsafe(sql, args);
  } });
  module.database.begin = async callback => callback(wrap({ unsafe: originalUnsafe }));
  const staged = await recordGuidance(module, owner, 'project', 'lead', { guidance: 'Two approvals for staging', proposal, source: say(state, 'chat', 'm1') }, 'k1');
  assert.equal(staged.proposal.state, 'Pending');
  assert.equal(state.overlays.length, 0);
  assert.equal(state.entries.size, 1, 'the knowledge is retained while the update waits');
  const applied = await recordGuidance(module, manager, 'project', 'lead', { guidance: 'Document rollbacks', proposal: { ...proposal, change: 'Include rollback notes.' }, source: say(state, 'chat', 'm2') }, 'k2');
  assert.equal(applied.proposal.state, 'Applied');
  assert.equal(state.overlays.length, 1);
  assert.equal(state.overlays[0][4], 1, 'the overlay advances from the verified base revision');
});

/** Recorded stand-in for the memory, thread-entry and decision tables read and written by the immediate-add path. */
function memoryTx({ active = {}, limits = { maxChars: 500, maxEntries: 50 }, source = { threadId: 'thread', entryId: 'entry-1' }, recipient = true,
  permissions = ['read', 'feedback'], asked = [], lead = 'lead', failLoad = false } = {}) {
  globalThis.__posted = [];
  const writes = [], entries = new Map(Object.entries(active));
  const tx = { async unsafe(sql, args = []) {
    if (sql.includes('from bp_projects p join bp_memberships m')) return [{ id: args[0], state: 'Operational', permissions }];
    if (sql.includes('from bp_thread_entries e\n      where') || sql.includes("legacy_source='lead-message'")) return source ? [source] : [];
    if (sql.includes('memoryLimits')) return [{ limits }];
    if (sql.includes('from bp_thread_entries e join bp_assignments a')) return recipient ? [{ userId: 'user-1', role: 'qa' }] : [];
    if (sql.includes('from bp_memory_statements')) return [];
    if (sql.includes('from bp_memory_entries e join bp_memory_revisions r')) {
      if (failLoad) throw Error('private connection details');
      return (entries.get(args[1]) ?? []).filter(entry => entry.changeKind !== 'removed');
    }
    if (sql.includes('role_key=b.definition#>>')) return lead ? [{ id: lead }] : [];
    if (sql.includes('from bp_workflow_decisions d')) return asked.map(id => ({ id }));
    if (sql.includes('from bp_memory_revisions\n      where project_id=$1 and assignment_id=$2 and decision_id=$3')) {
      const found = writes.find(write => write.sql.includes('into bp_memory_revisions') && write.args[0] === args[0] && write.args[1] === args[1] && write.args[9] === args[2]);
      return found ? [{ entryId: found.args[2] }] : [];
    }
    if (!sql.includes('pg_advisory_xact_lock')) writes.push({ sql, args });
    return [];
  } };
  return { tx, writes, module: { database: { unsafe: tx.unsafe, async begin(callback) { return callback(tx); } } } };
}
const scope = { projectId: 'project', assignmentId: 'qa', channelId: 'chat' };
const feedback = { messageId: 'm1', problem: 'Retry reports omit a cause', resolution: 'Include the last observed cause', appliesWhen: 'Reporting a retry' };
const revisionWrites = writes => writes.filter(write => write.sql.includes('into bp_memory_revisions'));

test('any role remembers feedback at once from its own addressed message, with no parked conflict', async () => {
  const { module, writes } = memoryTx();
  const result = await rememberFeedback(module, owner, scope, feedback);
  assert.equal(result.status, 'remembered');
  assert.equal(result.revision, 1);
  assert.equal(globalThis.__posted.length, 1);
  assert.equal(globalThis.__posted[0].author.assignmentId, 'qa');
  assert.equal(revisionWrites(writes).length, 1);
  assert.equal(writes.some(write => /bp_memory_conflicts|bp_guidance_proposals/.test(write.sql)), false);
  // The source is the signed user's mirrored message in this project, so an unknown message is refused
  await assert.rejects(rememberFeedback(memoryTx({ source: null }).module, owner, scope, feedback), { code: 'feedback_source_not_found' });
});

test('a bot that was not addressed by the message cannot remember it', async () => {
  const { module, writes } = memoryTx({ recipient: false });
  await assert.rejects(rememberFeedback(module, owner, scope, feedback), { code: 'memory_source_refused' });
  assert.equal(writes.length + globalThis.__posted.length, 0);
});

test('feedback that is invalid, over a limit, or refused by permission writes nothing', async () => {
  const { module, writes } = memoryTx();
  for (const bad of [{ problem: '' }, { appliesWhen: 'a'.repeat(501) }, { messageId: '' }, { consolidate: 'a' }, { proposal: { targetKind: 'prompt', targetKey: 'a', change: 'x' } }]) {
    await assert.rejects(rememberFeedback(module, owner, scope, { ...feedback, ...bad }), error => ['invalid_feedback', 'invalid_memory'].includes(error.code));
  }
  await assert.rejects(rememberFeedback(memoryTx({ permissions: ['read'] }).module, owner, scope, feedback), { code: 'project_permission_denied' });
  assert.equal(writes.length + globalThis.__posted.length, 0);
});

test('newer feedback replaces a contradicted entry and names it', async () => {
  const entry = { id: 'old', revision: 1, guidance: 'x → y', applicability: 'always', changeKind: 'added' };
  const { module, writes } = memoryTx({ active: { qa: [entry] } });
  await assert.rejects(rememberFeedback(module, owner, scope, { ...feedback, replace: 'old' }), { code: 'invalid_memory' });
  const result = await rememberFeedback(module, owner, scope, { ...feedback, replace: 'old', reason: 'The user changed the rule.' });
  assert.equal(result.id, 'old');
  assert.equal(result.revision, 2);
  assert.equal(globalThis.__posted[0].records[0].payload.replacedEntryId, 'old');
  assert.equal(revisionWrites(writes)[0].args.at(-2), 'replaced');
});

test('a rule or skill change keeps its approval rule: staged for a contributor, applied for a manager', async () => {
  const proposal = { targetKind: 'rule', targetKey: 'release-policy', change: 'Require two approvals.' };
  const staged = memoryTx();
  const wrap = (tx, state) => ({ async unsafe(sql, args) {
    if (sql.includes('select state from bp_guidance_proposals')) return [];
    if (sql.includes('coalesce(max(revision),0)')) return [{ revision: 0 }];
    if (sql.includes('insert into bp_guidance_proposals')) { state.proposed = args; return []; }
    if (sql.includes('insert into bp_guidance_overlays')) { state.overlaid = args; return []; }
    if (/from bp_memory_entries\s+where project_id=\$1 and assignment_id=\$2 and id=\$3 for share/.test(sql)) return [{ revision: 1 }];
    if (sql.includes("from bp_memory_conflicts where project_id=$1 and assignment_id=$2 and entry_id=$3 and state='Pending' for share")) return [];
    if (sql.includes('update bp_guidance_proposals')) return [];
    return tx.unsafe(sql, args);
  } });
  const run = async permissions => {
    const base = memoryTx({ permissions }), state = {};
    const tx = wrap(base.tx, state);
    return { state, result: await rememberFeedback({ database: { async begin(callback) { return callback(tx); } } }, owner, scope, { ...feedback, proposal }) };
  };
  const contributor = await run(['read', 'feedback']);
  assert.equal(contributor.result.proposal.state, 'Pending');
  assert.equal(contributor.state.overlaid, undefined);
  const manager = await run(['read', 'feedback', 'manage']);
  assert.equal(manager.result.proposal.state, 'Applied');
  assert.equal(manager.state.overlaid[4], 1);
  assert.equal(staged.writes.length, 0);
});

test('a settled decision is remembered once in every affected role, Lead included', async () => {
  const { tx, writes } = memoryTx({ asked: ['qa', 'lead'], lead: 'lead' });
  const decide = (decisionId, question = 'Which database?', answer = 'Postgres') =>
    captureDecisionGuidance(tx, { projectId: 'project', actorId: 'owner', channelId: 'chat', runId: 'r', decisionId, question, answer });
  const first = await decide('d1');
  assert.deepEqual(first.map(item => [item.assignmentId, item.status]), [['lead', 'captured'], ['qa', 'captured']]);
  const revisions = revisionWrites(writes);
  assert.deepEqual(revisions.map(write => write.args[1]), ['lead', 'qa']);
  assert.equal(revisions[0].args[4], 'Which database? → Postgres');
  assert.equal(revisions[0].args[7], 'The same question comes up in this project');
  assert.equal(revisions[0].args[8], 'decision');
  assert.deepEqual(JSON.parse(revisions[0].args[5]), { conversationId: 'chat', messageId: 'decision:d1' });
  // A second answer to the same decision adds nothing
  assert.deepEqual((await decide('d1')).map(item => item.status), ['existing', 'existing']);
  assert.equal(revisionWrites(writes).length, 2);
  assert.deepEqual(await decide('d2', ' ', 'x'), []);
});

test('a decision entry that breaks the memory rules is skipped for a full or secret case, and a load failure surfaces', async () => {
  const fullEntry = [{ id: 'a', revision: 1, guidance: 'a → b', applicability: 'always', changeKind: 'added' }];
  const full = memoryTx({ active: { lead: fullEntry }, limits: { maxChars: 500, maxEntries: 1 } });
  const decision = { projectId: 'project', actorId: 'owner', channelId: 'chat', runId: 'r', decisionId: 'd1', question: 'Which database?', answer: 'Postgres' };
  assert.deepEqual((await captureDecisionGuidance(full.tx, decision)).map(item => item.status), ['full']);
  assert.equal(revisionWrites(full.writes).length, 0);
  assert.deepEqual(await captureDecisionGuidance(memoryTx().tx, { ...decision, answer: 'password: hunter2hunter2' }), []);
  // A long answer is clipped to the entry limit instead of being refused
  const long = memoryTx({ limits: { maxChars: 120, maxEntries: 50 } });
  await captureDecisionGuidance(long.tx, { ...decision, question: 'q'.repeat(400), answer: 'a'.repeat(400) });
  assert.ok([...revisionWrites(long.writes)[0].args[4]].length + [...revisionWrites(long.writes)[0].args[7]].length <= 120);
  await assert.rejects(captureDecisionGuidance(memoryTx({ failLoad: true }).tx, decision), error => error.code === 'memory_unavailable' && !error.message.includes('private'));
  // A blueprint without a Team Lead or an asking role has no memory to write
  assert.deepEqual(await captureDecisionGuidance(memoryTx({ lead: '' }).tx, decision), []);
});

test('a bot reads its whole memory without a character or entry bound or a channel filter', async () => {
  const sql = [];
  const entries = Array.from({ length: 50 }, (_, id) => ({ id: String(id), revision: 1, guidance: 'x'.repeat(500) }));
  const tx = { async unsafe(text, args) {
    sql.push(text);
    if (text.includes('from bp_conversations c')) return [{ projectId: 'project' }];
    if (text.includes('from bp_projects p join bp_memberships m')) return [{ id: 'project', state: 'Operational', permissions: ['read'] }];
    if (text.includes('from bp_assignments a')) return [{ id: 'qa' }];
    return args[1] === 'qa' ? entries : [];
  } };
  const loaded = await botGuidance({ database: { begin: callback => callback(tx) } }, owner, 'chat', 'bot-1');
  assert.equal(loaded.length, 50);
  const read = sql.find(text => text.includes("r.change_kind<>'removed'") && !text.includes('channel_memberships'));
  assert.ok(read, 'the loader query has neither a channel-visibility join nor a limit');
  assert.doesNotMatch(read, /limit/);
});
