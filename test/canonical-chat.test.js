import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, rm, readFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'blueprint-canonical-chat-'));
const source = join(directory,'source');
await mkdir(join(source,'contract'),{ recursive:true });
await writeFile(join(source,'package.json'),'{"type":"module"}');
for (const name of ['canonical-chat.ts','team-lead-threads.ts','thread-specialist-data.ts','access.ts','store.ts','thread-entries.ts','thread-deliveries.ts', 'thread-review-entries.ts', 'brief-structure.ts', 'swe-brief.ts', 'stage-review.ts', 'stage-gate.ts', 'pattern-decisions.ts','dependency-decisions.ts', 'method-evidence.ts', 'stage-participants.ts', 'user-decisions.ts', 'confidence.ts','message-types.ts']) {
  await copyFile(resolve('deploy/openbot/product',name),join(source,name));
}
for (const name of ['schema.ts','types.ts','readiness.ts']) await copyFile(resolve('src',name),join(source,'contract',name));
execFileSync(resolve('node_modules/.bin/tsc'), [
  '--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node',
  '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
  '--rootDir', source, '--outDir', directory,
  join(source,'canonical-chat.ts'), join(source,'team-lead-threads.ts'),
], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const { ensureCanonicalChat, authorizedTeamLeadChannel, linkVerifiedSource } = await import(pathToFileURL(join(directory, 'canonical-chat.js')).href);
const { acceptTeamLeadMessage } = await import(pathToFileURL(join(directory, 'team-lead-threads.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

// In-memory stand-in for the product tables with a per-key advisory lock released at transaction end.
function fakeDatabase({ members = ['u'], conversations = [] } = {}) {
  const state = { conversations, canonical: null, sources: new Map(), members: new Set(members), locks: new Map(), created: 0 };
  const eligible = () => [...state.conversations].sort((a, b) =>
    Number(state.canonical === b.id) - Number(state.canonical === a.id) || a.at - b.at || a.id.localeCompare(b.id))[0];
  function transaction(held) {
    return {
      async unsafe(sql, args = []) {
        if (sql.includes('pg_advisory_xact_lock')) {
          while (state.locks.has(args[0])) await state.locks.get(args[0]);
          let release; state.locks.set(args[0], new Promise(resolve => { release = resolve; }));
          held.push(() => { state.locks.delete(args[0]); release(); });
          return [];
        }
        if (sql.includes('from bp_conversations c') && sql.includes('"channelId"') && sql.includes('"assignmentId"')) {
          const row = eligible(); return row ? [{ channelId: row.id, assignmentId: 'lead' }] : [];
        }
        if (sql.includes('from bp_assignments where')) return [{ id: 'lead', nativeBotId: 'bot' }];
        if (sql.includes('insert into bp_chat_sources')) {
          const owner = state.sources.get(args[1]);
          if (!owner) state.sources.set(args[1], args[0]);
          return [{ projectId: state.sources.get(args[1]) }];
        }
        if (sql.includes('insert into bp_project_chats')) {
          if (state.canonical !== args[1]) state.canonical = args[1];
          return [];
        }
        if (sql.includes('from bp_projects p join bp_memberships')) {
          const member = state.members.has(args[1]) && args[0] === 'project';
          const channel = eligible();
          return member ? [{ channelId: channel && state.members.has(args[1]) ? channel.id : null }] : [];
        }
        throw new Error(`unexpected statement ${sql.slice(0, 60)}`);
      },
    };
  }
  return { state, async begin(callback) {
    const held = [];
    try { return await callback(transaction(held)); } finally { held.forEach(release => release()); }
  } };
}

test('migration keeps one canonical channel per project and one project per channel', async () => {
  const sql = await readFile(resolve('deploy/openbot/product/migrations/032-canonical-project-chat.sql'), 'utf8');
  assert.match(sql, /project_id text primary key references bp_projects/);
  assert.match(sql, /unique \(source_channel_id\)/);
  assert.match(sql, /unique \(native_channel_id\)/);
  assert.match(sql, /references bp_conversations\(project_id, native_channel_id\)/);
  assert.ok(!/\b(drop|delete|alter table bp_conversations)\b/i.test(sql));
});

test('canonical resolution reuses an existing channel without creating another', async () => {
  const database = fakeDatabase({ conversations: [{ id: 'b', at: 2 }, { id: 'a', at: 1 }] });
  let created = 0;
  const create = async () => { created++; };
  const input = { projectId: 'project', archived: false, teamLeadRole: 'lead', create };
  assert.equal(await database.begin(tx => ensureCanonicalChat(tx, input)), 'a');
  assert.equal(await database.begin(tx => ensureCanonicalChat(tx, input)), 'a');
  assert.equal(created, 0);
  assert.equal(database.state.conversations.length, 2);
});

test('concurrent resolution creates the native channel once', async () => {
  const database = fakeDatabase();
  let created = 0;
  const create = async () => {
    created++;
    await new Promise(resolve => setTimeout(resolve, 5));
    database.state.conversations.push({ id: `channel-${created}`, at: created });
  };
  const input = { projectId: 'project', archived: false, teamLeadRole: 'lead', create };
  const results = await Promise.all(Array.from({ length: 6 }, () => database.begin(tx => ensureCanonicalChat(tx, input))));
  assert.equal(created, 1);
  assert.deepEqual(new Set(results), new Set(['channel-1']));
  assert.equal(database.state.canonical, 'channel-1');
});

test('resolution without a creator or with a failed link is retryable', async () => {
  const database = fakeDatabase();
  const base = { projectId: 'project', archived: false, teamLeadRole: 'lead' };
  await assert.rejects(database.begin(tx => ensureCanonicalChat(tx, base)), error => error.code === 'team_lead_unavailable');
  await assert.rejects(database.begin(tx => ensureCanonicalChat(tx, { ...base, create: async () => {} })), error => error.code === 'team_lead_unavailable');
  assert.equal(database.state.locks.size, 0);
});

test('an archived project never provisions a channel but still resolves an existing one', async () => {
  const empty = fakeDatabase();
  let created = 0;
  await assert.rejects(empty.begin(tx => ensureCanonicalChat(tx, { projectId: 'project', archived: true, teamLeadRole: 'lead', create: async () => { created++; } })),
    error => error.code === 'project_archived');
  assert.equal(created, 0);
  const existing = fakeDatabase({ conversations: [{ id: 'a', at: 1 }] });
  assert.equal(await existing.begin(tx => ensureCanonicalChat(tx, { projectId: 'project', archived: true, teamLeadRole: 'lead' })), 'a');
});

test('channel ids are returned only with current project and channel access', async () => {
  const database = fakeDatabase({ members: ['u'], conversations: [{ id: 'a', at: 1 }] });
  await database.begin(async tx => {
    assert.equal(await authorizedTeamLeadChannel(tx, { id: 'u', role: 'user' }, 'project', 'lead'), 'a');
    assert.equal(await authorizedTeamLeadChannel(tx, { id: 'stranger', role: 'admin' }, 'project', 'lead'), null);
    assert.equal(await authorizedTeamLeadChannel(tx, { id: 'u', role: 'user' }, 'other-project', 'lead'), null);
  });
  const queries = [];
  await authorizedTeamLeadChannel({ unsafe: async sql => { queries.push(sql); return []; } }, { id: 'u', role: 'user' }, 'project', 'lead');
  assert.match(queries[0], /join bp_memberships m on m.project_id=p.id and m.user_id=\$2 and 'read'=any\(m.permissions\)/);
  assert.match(queries[0], /join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=\$2/);
  assert.match(queries[0], /ch.deleted_at is null/);
});

test('a source channel cannot be linked to a second project', async () => {
  const database = fakeDatabase();
  await database.begin(async tx => {
    await linkVerifiedSource(tx, 'project', 'channel');
    await linkVerifiedSource(tx, 'project', 'channel');
    await assert.rejects(linkVerifiedSource(tx, 'other', 'channel'), error => error.code === 'legacy_project_conflict');
  });
});

test('thread intake reuses only the same message, never matches separate messages by text', async () => {
  const roots = new Map(), messages = new Map(), turns = new Map(), mirrored = new Map(), deliveries = [];
  let allowed = true;
  const tx = { async unsafe(sql, args = []) {
    const tag = /^\s*\/\*(\S+)\*\//.exec(sql)?.[1];
    if (tag === 'config:read') return [{ definition: { business: { teamLeadRole: 'team-lead', roles: [{ id: 'team-lead' }], messageTypes: [{ id: 'review-request' }] } } }];
    if (tag === 'thread:read') return roots.has(args[1]) ? [{ id: args[1] }] : [];
    if (tag === 'entry:legacy') return mirrored.has(args[2]) ? [{ entryId: mirrored.get(args[2]).entryId, digest: mirrored.get(args[2]).digest }] : [];
    if (tag === 'roster:read') return [{ id: 'lead-assignment', role: 'team-lead' }];
    if (tag === 'entry:insert') { mirrored.set(args[15], { entryId: args[2], digest: args[12] }); return []; }
    if (tag === 'recipient:insert' || tag === 'lock' || tag === 'round:participants') return [];
    if (tag === 'delivery:insert') { deliveries.push({ entryId: args[3], recipient: args[4] }); return []; }
    if (sql.includes('from bp_projects p join bp_memberships')) return allowed ? [{ id: 'project', state: 'Operational', permissions: ['read', 'work'] }] : [];
    if (sql.includes('from bp_project_chats')) return args[1] === 'channel' ? [{ channelId: 'channel', botId: 'lead', leadAssignmentId: 'lead-assignment' }] : [];
    if (sql.includes('pg_advisory_xact_lock')) return [];
    if (sql.includes('join bp_team_lead_turns')) return messages.has(args[2]) ? [messages.get(args[2])] : [];
    if (sql.includes('from bp_team_lead_threads')) return roots.has(args[2]) ? [roots.get(args[2])] : [];
    if (sql.includes('insert into bp_team_lead_threads')) {
      roots.set(args[1], { id: args[1], rootMessageId: args[3] }); return [];
    }
    if (sql.includes('insert into bp_team_lead_thread_messages')) {
      messages.set(args[3], { id: args[2], rootMessageId: roots.get(args[2]).rootMessageId, authorId: args[4], digest: args[5] });
      return [];
    }
    if (sql.includes('insert into bp_team_lead_turns')) { turns.set(args[3], args[4]); return []; }
    if (sql.includes('insert into bp_team_lead_turn_intents')) return [];
    throw new Error(sql);
  } };
  const actor = { id: 'u', role: 'user' };
  const intake = (input, channel = 'channel') => acceptTeamLeadMessage(tx, actor, 'project', channel, input);
  const root = { messageId: 'm1', text: 'Same text' };
  const a = await intake(root);
  assert.deepEqual(await intake(root), a);
  await assert.rejects(intake({ ...root, text: 'Changed' }), error => error.code === 'thread_message_conflict');
  const b = await intake({ ...root, messageId: 'm2' });
  assert.notEqual(a.threadId, b.threadId);
  const reply = { ...root, messageId: 'm3', threadId: a.threadId };
  assert.equal((await intake(reply)).threadId, a.threadId);
  await assert.rejects(intake({ ...reply, threadId: b.threadId }), error => error.code === 'thread_message_conflict');
  await assert.rejects(intake({ messageId: 'm4', text: 'Another reply', threadId: 'unknown' }), error => error.status === 404);
  await assert.rejects(intake(root, 'noncanonical'), error => error.status === 404);
  allowed = false;
  await assert.rejects(intake(root), error => error.status === 404);
  assert.equal(roots.size, 2);
  assert.equal(turns.size, 3);
  // Each accepted message was mirrored once into the entry log, and replays added nothing
  assert.deepEqual([...mirrored.keys()].sort(), ['m1', 'm2', 'm3']);
  assert.deepEqual(deliveries, [...mirrored.values()].map(({ entryId }) => ({ entryId, recipient: 'lead-assignment' })));
});
