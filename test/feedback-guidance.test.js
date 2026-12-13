import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'openbot-guidance-test-'));
const source = join(directory, 'source');
await mkdir(source, { recursive: true });
await writeFile(join(source, 'package.json'), '{"type":"module"}');
for (const name of ['feedback.ts', 'access.ts', 'store.ts', 'canonical-chat.ts']) await copyFile(resolve('deploy/openbot/product', name), join(source, name));
await copyFile(resolve('src/feedback-context.ts'), join(source, 'feedback-context.ts'));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--noCheck', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--rootDir', source, '--outDir', join(directory, 'out'), join(source, 'feedback.ts')], { stdio: 'pipe' });
await writeFile(join(directory, 'out', 'package.json'), '{"type":"module"}');
const { recordGuidance, readGuidance, normalizeGuidance, captureDecisionGuidance, decideGuidanceProposal } = await import(pathToFileURL(join(directory, 'out', 'feedback.js')).href);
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

test('a confirmed decision is captured once and consolidates with equivalent guidance', async () => {
  const { module, state } = fakeModule();
  const lead = { unsafe: async (sql, args) => {
    if (sql.includes('role_key=b.definition#>>')) return [{ id: 'lead' }];
    if (sql.includes('where project_id=$1 and decision_id=$2')) { const found = state.revisions.find(item => item.decisionId === args[1]); return found ? [{ entryId: found.entryId }] : []; }
    return module.database.unsafe(sql, args);
  } };
  const decide = (decisionId, question, answer) => captureDecisionGuidance(lead, { projectId: 'project', actorId: 'owner', channelId: 'chat', runId: 'r', decisionId, question, answer });
  const first = await decide('d1', 'Which database?', 'Postgres');
  assert.equal(first.status, 'captured');
  assert.equal(state.revisions[0].kind, 'decision');
  assert.deepEqual(state.revisions[0].source, { conversationId: 'chat', messageId: 'decision:d1' });
  assert.equal(state.revisions[0].guidance, 'Decision: Which database? -> Postgres');
  assert.deepEqual(await decide('d1', 'Which database?', 'Postgres'), { id: first.id, status: 'existing' });
  assert.equal((await decide('d2', 'which database?', 'postgres')).status, 'duplicate');
  assert.equal(state.entries.size, 1);
  assert.equal(await decide('d3', ' ', 'x'), undefined);
  // A blueprint without a Team Lead assignment has no guidance target.
  assert.equal(await captureDecisionGuidance({ unsafe: async () => [] }, { projectId: 'project', actorId: 'owner', channelId: 'chat', runId: 'r', decisionId: 'd9', question: 'q', answer: 'a' }), undefined);
});
