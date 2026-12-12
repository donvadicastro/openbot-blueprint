import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';
const directory = await mkdtemp(join(tmpdir(), 'openbot-native-context-'));
execFileSync(resolve('node_modules/.bin/tsc'), ['--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node', '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext', '--rootDir', resolve('deploy/openbot/product'), '--outDir', directory, resolve('deploy/openbot/product/native-context.ts')]);
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const { requireNativeBotContext, selectRawLeadContext, recordTurnCutoff, recordMessageTime, assertExplicitProviderInput, rawContextWindowMs } = await import(pathToFileURL(join(directory, 'native-context.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

test('native run resolves a project only from its authenticated thread and bot', async () => {
  const actor = { id: 'person', role: 'user' };
  const run = { actorId: 'person', botId: 'bot', threadId: 'thread' };
  const project = { id: 'project', permissions: ['read', 'work'] };
  let direct = [{ channelId: 'channel' }], group = [];
  const database = { async unsafe(sql, args) {
    if (sql.includes('from intelligence_channel_mappings')) { assert.deepEqual(args, ['thread', 'person', 'bot', false]); return direct; }
    if (sql.includes('from group_bot_threads')) return group;
    if (sql.includes('from bp_conversations')) return [{ projectId: 'project', assignmentId: 'assignment' }];
    if (sql.includes('from bp_projects')) return [project];
    throw Error('Unexpected query');
  } };
  assert.deepEqual(await requireNativeBotContext(database, actor, run, 'work'), { project, assignmentId: 'assignment', channelId: 'channel' });
  await assert.rejects(requireNativeBotContext(database, actor, { ...run, actorId: 'other' }), error => error.code === 'project_not_found');
  direct = []; group = [{ channelId: 'channel' }];
  assert.equal((await requireNativeBotContext(database, actor, run)).channelId, 'channel');
  direct = [{ channelId: 'another-channel' }];
  await assert.rejects(requireNativeBotContext(database, actor, run), error => error.code === 'project_not_found');
  direct = []; group = [];
  await assert.rejects(requireNativeBotContext(database, actor, run), error => error.code === 'project_not_found');
});

// ---- Raw Team Lead context window ----
const turn = Date.parse('2026-12-12T12:00:00.000Z');
const day = rawContextWindowMs;
const at = delta => new Date(turn + delta).toISOString();

/** Stand-in for the product tables behind the verified native run and the project's chat sources. */
function leadDatabase({ sources = ['canonical'], indexed = {}, lead = true, clock = { now: turn } } = {}) {
  const state = { sources: new Set(sources), cutoffs: new Map(), indexed, lead, clock, queries: [] };
  const tx = { async unsafe(sql, args = []) {
    state.queries.push(sql);
    if (sql.includes('from intelligence_channel_mappings')) return [{ channelId: 'canonical' }];
    if (sql.includes('from group_bot_threads')) return [];
    if (sql.includes('from bp_conversations')) return [{ projectId: 'project', assignmentId: 'lead-assignment' }];
    if (sql.includes('from bp_projects')) return [{ id: 'project', permissions: ['read'] }];
    if (sql.includes('a.role_key=b.definition#>>')) return state.lead ? [{ id: 'lead-assignment' }] : [];
    if (sql.includes('insert into bp_turn_cutoffs')) {
      const key = JSON.stringify(args.slice(0, 4));
      if (!state.cutoffs.has(key)) state.cutoffs.set(key, { projectId: args[4], at: state.clock.now });
      return [];
    }
    if (sql.includes('from bp_turn_cutoffs')) { const row = state.cutoffs.get(JSON.stringify(args)); return row ? [{ projectId: row.projectId, ms: String(row.at) }] : []; }
    if (sql.includes('from bp_chat_sources s')) return [...state.sources].map(channelId => ({ channelId }));
    if (sql.includes('from bp_message_times')) {
      const channels = new Set(JSON.parse(args[0])), ids = new Set(JSON.parse(args[1]));
      return Object.entries(state.indexed).map(([id, ms]) => ({ channelId: 'canonical', messageId: id, ms: String(ms) })).filter(row => channels.has(row.channelId) && ids.has(row.messageId));
    }
    if (sql.includes('insert into bp_message_times')) { state.recorded = args; return []; }
    throw Error(`Unexpected query ${sql.slice(0, 50)}`);
  } };
  return { state, tx };
}
const leadRun = { actorId: 'person', botId: 'bot', threadId: 'thread', runId: 'run-1' };
const person = { id: 'person', role: 'user' };
const raw = (id, delta, extra = {}) => ({ id, channelId: 'canonical', authorId: 'person', role: 'user', text: id, nativeCreatedAt: delta === null ? null : at(delta), ...extra });

test('raw context at the final provider input includes exactly the inclusive 24-hour window and the authorized current input', async () => {
  const { tx, state } = leadDatabase({ indexed: { 'index-only': turn - day + 5 } });
  const messages = [
    raw('older-by-1ms', -day - 1), raw('on-lower-bound', -day), raw('inside', -3600000), raw('on-upper-bound', 0), raw('after-turn', 1),
    raw('unknown-time', null), { id: 'index-only', channelId: 'canonical', authorId: 'person', role: 'user', text: 'x' },
    raw('current', null), raw('inside', -3600000),
  ];
  const result = await selectRawLeadContext(tx, person, leadRun, { messages, currentMessageId: 'current', turnKey: 'turn-a' });
  assert.deepEqual(result.messages.map(item => item.messageId), ['on-lower-bound', 'index-only', 'inside', 'on-upper-bound', 'current']);
  assert.deepEqual(result.cutoff, { from: turn - day, to: turn });
  assert.equal(result.implicitReplay, false);
  assert.ok(result.messages.every(item => item.createdAt === new Date(Date.parse(item.createdAt)).toISOString()));
  // The window never leaks messages from the stored chat that were not supplied as candidates.
  assert.equal(result.messages.length, 5);
  assert.ok(state.queries.some(sql => sql.includes('from bp_chat_sources s')));
});

test('every raw item is authorized: origin membership, message access and agreeing timestamps', async () => {
  const { tx } = leadDatabase({ sources: ['canonical'], indexed: { disagree: turn - 1000, 'only-index': turn - 1000 } });
  const messages = [
    raw('visible', -1000), raw('restricted', -1000, { visibleTo: ['someone-else'] }), raw('mine', -1000, { visibleTo: ['person'] }),
    { ...raw('elsewhere', -1000), channelId: 'legacy-not-readable' }, { ...raw('hidden-origin-current', null), channelId: 'legacy-not-readable' },
    raw('disagree', -2000), { id: 'only-index', channelId: 'canonical', authorId: null, role: 'assistant', text: 'bot reply' },
    raw('bad-time', -1000, { nativeCreatedAt: 'yesterday-ish' }),
  ];
  const result = await selectRawLeadContext(tx, person, leadRun, { messages, currentMessageId: 'hidden-origin-current', turnKey: 'turn-b' });
  assert.deepEqual(result.messages.map(item => item.messageId).sort(), ['mine', 'only-index', 'visible']);
  // A source the viewer lost between turns is excluded on the next read, even for the current input.
  const revoked = leadDatabase({ sources: [] });
  const none = await selectRawLeadContext(revoked.tx, person, leadRun, { messages: [raw('visible', -1000), raw('current', null)], currentMessageId: 'current', turnKey: 'turn-c' });
  assert.deepEqual(none.messages, []);
  for (const bad of [null, { messages: 'x' }, { messages: Array(5001).fill(raw('a', 0)) }, { messages: [], currentMessageId: '' }]) {
    await assert.rejects(selectRawLeadContext(tx, person, leadRun, bad), error => error.code === 'project_not_found');
  }
});

test('retries and continuations reuse the originating turn time while a new turn gets its own', async () => {
  const clock = { now: turn };
  const { tx, state } = leadDatabase({ clock });
  const edge = [raw('edge', -day)];
  const first = await selectRawLeadContext(tx, person, leadRun, { messages: edge, turnKey: 'origin' });
  assert.equal(first.messages.length, 1);
  clock.now = turn + 3600000;
  const retry = await selectRawLeadContext(tx, person, { ...leadRun, runId: 'run-retry' }, { messages: edge, turnKey: 'origin' });
  assert.deepEqual(retry.cutoff, first.cutoff);
  assert.equal(retry.messages.length, 1, 'the window does not slide on a retry');
  const next = await selectRawLeadContext(tx, person, { ...leadRun, runId: 'run-2' }, { messages: edge });
  assert.equal(next.cutoff.to, turn + 3600000);
  assert.equal(next.messages.length, 0, 'a new turn uses its own time');
  assert.equal(state.cutoffs.size, 2);
  // The turn time is server-owned: no input can set it.
  assert.ok(state.queries.filter(sql => sql.includes('insert into bp_turn_cutoffs')).every(sql => !sql.includes('$6') && !sql.includes('turn_time')));
});

test('only the project Team Lead has a raw window and the key stays in its project', async () => {
  const { tx } = leadDatabase({ lead: false });
  await assert.rejects(recordTurnCutoff(tx, person, leadRun), error => error.code === 'project_not_found');
  const ok = leadDatabase();
  await assert.rejects(recordTurnCutoff(ok.tx, person, { ...leadRun, runId: undefined }), error => error.code === 'project_not_found');
  await assert.rejects(recordTurnCutoff(ok.tx, person, leadRun, 'x'.repeat(201)), error => error.code === 'project_not_found');
  ok.state.cutoffs.set(JSON.stringify(['person', 'bot', 'thread', 'moved']), { projectId: 'another-project', at: turn });
  await assert.rejects(recordTurnCutoff(ok.tx, person, leadRun, 'moved'), error => error.code === 'project_binding_changed');
});

test('message times are server facts and implicit provider replay is refused', async () => {
  const { tx, state } = leadDatabase();
  await recordMessageTime(tx, 'canonical', 'm1', at(-1000), turn);
  assert.deepEqual(state.recorded.slice(0, 2), ['canonical', 'm1']);
  assert.ok(state.queries.some(sql => sql.includes('on conflict do nothing')));
  for (const bad of [['canonical', 'm1', at(600000)], ['canonical', 'm1', 'not-a-time'], ['', 'm1', at(0)], ['canonical', '', at(0)]]) {
    await assert.rejects(recordMessageTime(tx, ...bad, turn), error => error.code === 'project_not_found');
  }
  assertExplicitProviderInput({ replay: 'none' });
  for (const call of [{}, { replay: 'thread' }, { replay: 'none', threadId: 't' }, { replay: 'none', previousResponseId: 'r' }, { replay: 'none', conversationId: 'c' }, { replay: 'none', resume: true }]) {
    assert.throws(() => assertExplicitProviderInput(call), error => error.code === 'implicit_replay_blocked');
  }
});
