import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, writeFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'blueprint-project-history-'));
execFileSync(resolve('node_modules/.bin/tsc'), [
  '--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node',
  '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
  '--rootDir', resolve('deploy/openbot/product'), '--outDir', directory,
  resolve('deploy/openbot/product/project-history.ts'),
], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const { readProjectHistory, readConversationNotices, messageVisibleTo, messageTime, compareHistoryKeys } = await import(pathToFileURL(join(directory, 'project-history.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const base = Date.parse('2026-12-01T00:00:00Z');
const at = seconds => new Date(base + seconds * 1000).toISOString();
const actor = { id: 'viewer', role: 'user' };

// In-memory stand-in for the product tables. `sources` is what the viewer may read at this moment.
function fakeDatabase({ members = ['viewer'], sources = ['canonical', 'legacy'], canonical = 'canonical', notices = [] } = {}) {
  const state = { members: new Set(members), sources: new Set(sources), canonical, notices, queries: [] };
  return { state, async begin(callback) {
    return callback({ async unsafe(sql, args = []) {
      state.queries.push(sql);
      if (sql.includes('from bp_projects p join bp_memberships m')) {
        return state.members.has(args[1]) && args[0] === 'project' ? [{ id: 'project', permissions: ['read'] }] : [];
      }
      if (sql.includes('from bp_project_chats')) return state.canonical ? [{ channelId: state.canonical }] : [];
      if (sql.includes('from bp_chat_sources s')) {
        assert.match(sql, /join channel_memberships cm on cm.channel_id=s.source_channel_id and cm.user_id=\$2/);
        assert.match(sql, /ch.deleted_at is null/);
        return [...state.sources].sort().map(channelId => ({ channelId }));
      }
      if (sql.includes('from bp_chat_notices n')) {
        const allowed = new Set(JSON.parse(args[1]));
        return state.notices.filter(row => allowed.has(row.channelId)).map(row => ({ noticeKey: row.key, channelId: row.channelId, body: { text: row.text }, t: String(row.t) }));
      }
      if (sql.includes('from bp_strategy_notices n')) return [];
      throw new Error(`unexpected statement ${sql.slice(0, 60)}`);
    } });
  } };
}

function makeReader(store) {
  const calls = [];
  const reader = async ({ channelId, before, limit, actorId }) => {
    calls.push({ channelId, before, limit, actorId });
    return (store[channelId] ?? []).map(message => ({ ...message, t: messageTime(message.createdAt) ?? 0 }))
      .filter(message => !before || message.t < before.t || (message.t === before.t && message.id < before.m))
      .sort((a, b) => b.t - a.t || (a.id < b.id ? 1 : -1)).slice(0, limit).map(({ t, ...message }) => message);
  };
  reader.calls = calls;
  return reader;
}

async function readAll(database, reader, pageSize, between) {
  const items = []; let cursor; let pages = 0;
  do {
    const page = await readProjectHistory(database, actor, 'project', { ...(cursor ? { cursor } : {}), pageSize }, reader, base + 3600 * 1000);
    assert.ok(page.items.length <= pageSize);
    items.unshift(...page.items); cursor = page.cursor; pages++;
    if (between) await between(pages);
    assert.ok(pages < 200, 'paging must terminate');
  } while (cursor);
  return items;
}

const message = (channelId, id, seconds, extra = {}) => ({ id, channelId, authorId: 'author', role: 'user', text: `${channelId} ${id}`, createdAt: seconds === null ? null : at(seconds), ...extra });

test('scrollback merges verified origins by time and identity across page boundaries without duplicates', async () => {
  const store = { canonical: [], legacy: [] };
  for (let i = 0; i < 25; i++) store.canonical.push(message('canonical', `c${String(i).padStart(2, '0')}`, i * 10));
  for (let i = 0; i < 25; i++) store.legacy.push(message('legacy', `l${String(i).padStart(2, '0')}`, i * 10 + 5));
  // Same instant in both origins: origin, then message identity break the tie deterministically.
  store.canonical.push(message('canonical', 'tie', 1000)); store.legacy.push(message('legacy', 'tie', 1000));
  store.legacy.push(message('legacy', 'unknown', null));
  const items = await readAll(fakeDatabase(), makeReader(store), 4);
  const keys = items.map(item => `${item.conversationId}/${item.messageId}`);
  assert.equal(new Set(keys).size, keys.length);
  assert.equal(items.length, 53);
  assert.equal(items[0].messageId, 'unknown');
  assert.equal(items[0].createdAt, null);
  const stamped = items.slice(1).map(item => Date.parse(item.createdAt));
  assert.deepEqual(stamped, [...stamped].sort((a, b) => a - b));
  assert.deepEqual(items.slice(-2).map(item => `${item.conversationId}/${item.messageId}`), ['canonical/tie', 'legacy/tie']);
  assert.ok(items.every(item => typeof item.authorId === 'string' || item.authorId === null));
  assert.equal(items.find(item => item.messageId === 'c03').text, 'canonical c03');
});

test('every item is authorized on every read and hidden material leaves no trace', async () => {
  const store = {
    canonical: [
      message('canonical', 'open', 10), message('canonical', 'private', 20, { visibleTo: ['someone'] }), message('canonical', 'mine', 30, { visibleTo: ['viewer', 'someone'] }),
      message('canonical', 'quotes-hidden-origin', 40, { reference: { channelId: 'legacy', messageId: 'l1', text: 'secret legacy quote' } }),
      message('canonical', 'quotes-restricted', 50, { reference: { channelId: 'canonical', messageId: 'private', text: 'private quote', visibleTo: ['someone'] } }),
      message('canonical', 'quotes-open', 60, { reference: { channelId: 'canonical', messageId: 'open', text: 'open quote' } }),
      // A reader that returns another origin's message under this origin is not trusted.
      { ...message('legacy', 'smuggled', 70), channelId: 'legacy' },
    ],
    legacy: [message('legacy', 'l1', 5), message('legacy', 'l2', 6)],
  };
  const database = fakeDatabase({ sources: ['canonical'] });
  const reader = makeReader(store);
  const items = await readAll(database, reader, 3);
  const text = JSON.stringify(items);
  assert.deepEqual(items.map(item => item.messageId), ['open', 'mine', 'quotes-hidden-origin', 'quotes-restricted', 'quotes-open']);
  assert.ok(!text.includes('legacy') && !text.includes('secret') && !text.includes('private'), 'no hidden identifiers or text');
  assert.equal(items.find(item => item.messageId === 'quotes-hidden-origin').reference, undefined);
  assert.equal(items.find(item => item.messageId === 'quotes-restricted').reference, undefined);
  assert.equal(items.find(item => item.messageId === 'quotes-open').reference.text, 'open quote');
  // An unreadable origin is never even read.
  assert.ok(reader.calls.every(call => call.channelId === 'canonical' && call.actorId === 'viewer'));
  assert.equal(messageVisibleTo({}, 'x'), true);
  assert.equal(messageVisibleTo({ visibleTo: [] }, 'x'), false);
  assert.equal(messageVisibleTo({ visibleTo: 'viewer' }, 'viewer'), false);
});

test('resumed pagination rechecks access and project membership', async () => {
  const store = { canonical: [], legacy: [] };
  for (let i = 0; i < 20; i++) store.canonical.push(message('canonical', `c${i}`, 100 + i));
  for (let i = 0; i < 20; i++) store.legacy.push(message('legacy', `l${i}`, i));
  const database = fakeDatabase();
  const first = await readProjectHistory(database, actor, 'project', { pageSize: 6 }, makeReader(store), base + 3600 * 1000);
  assert.ok(first.cursor);
  database.state.sources.delete('legacy');
  const rest = await readAll(database, makeReader(store), 6, async () => {}).then(all => all);
  assert.ok(rest.every(item => item.conversationId === 'canonical'), 'revoked origin disappears');
  // Resume with the old cursor after the membership moved: still no legacy item.
  const resumed = await readProjectHistory(database, actor, 'project', { cursor: first.cursor, pageSize: 50 }, makeReader(store));
  assert.ok(resumed.items.every(item => item.conversationId === 'canonical'));
  database.state.members.delete('viewer');
  await assert.rejects(readProjectHistory(database, actor, 'project', { cursor: first.cursor }, makeReader(store)), error => error.code === 'project_not_found');
  await assert.rejects(readProjectHistory(fakeDatabase(), { id: 'stranger', role: 'admin' }, 'project', {}, makeReader(store)), error => error.code === 'project_not_found');
});

test('hidden items count toward completeness so paging moves past them', async () => {
  const store = { canonical: [], legacy: [] };
  for (let i = 0; i < 30; i++) store.canonical.push(message('canonical', `h${String(i).padStart(2, '0')}`, 1000 + i, { visibleTo: ['someone'] }));
  for (let i = 0; i < 6; i++) store.canonical.push(message('canonical', `v${i}`, i));
  const items = await readAll(fakeDatabase({ sources: ['canonical'] }), makeReader(store), 2);
  assert.deepEqual(items.map(item => item.messageId), ['v0', 'v1', 'v2', 'v3', 'v4', 'v5']);
});

test('a snapshot boundary keeps new messages out of an in-progress scroll', async () => {
  const store = { canonical: [message('canonical', 'old-1', 1), message('canonical', 'old-2', 2), message('canonical', 'old-3', 3)] };
  const database = fakeDatabase({ sources: ['canonical'] });
  const reader = makeReader(store);
  const first = await readProjectHistory(database, actor, 'project', { pageSize: 2 }, reader, base + 10 * 1000);
  assert.deepEqual(first.items.map(item => item.messageId), ['old-2', 'old-3']);
  store.canonical.push(message('canonical', 'arrived-later', 20));
  const second = await readProjectHistory(database, actor, 'project', { cursor: first.cursor, pageSize: 5 }, reader, base + 99 * 1000);
  assert.deepEqual(second.items.map(item => item.messageId), ['old-1']);
  assert.equal(second.cursor, null);
  // A fresh read from the newest page sees it.
  const fresh = await readProjectHistory(database, actor, 'project', { pageSize: 5 }, reader, base + 99 * 1000);
  assert.ok(fresh.items.some(item => item.messageId === 'arrived-later'));
});

test('a reader that ignores the cursor cannot repeat or reorder history', async () => {
  const messages = Array.from({ length: 8 }, (_, i) => message('canonical', `m${i}`, i));
  const sloppy = async ({ limit }) => [...messages].reverse().slice(0, limit);
  // Paging stops early rather than repeating items when the reader does not honor the cursor.
  const items = await readAll(fakeDatabase({ sources: ['canonical'] }), sloppy, 3);
  assert.deepEqual(items.map(item => item.messageId), ['m5', 'm6', 'm7']);
});

test('published notices are chat items only from authorized channels', async () => {
  const notices = [{ key: 'lead-request:a', channelId: 'canonical', text: 'Team Lead asked pm', t: base + 5000 }, { key: 'lead-request:b', channelId: 'legacy', text: 'Hidden notice', t: base + 6000 }];
  const database = fakeDatabase({ sources: ['canonical'], notices });
  const items = await readAll(database, makeReader({ canonical: [message('canonical', 'm', 1)] }), 5);
  assert.deepEqual(items.map(item => item.messageId), ['m', 'notice:lead-request:a']);
  assert.equal(items[1].kind, 'notice'); assert.equal(items[1].role, 'system'); assert.equal(items[1].authorId, null);
  assert.ok(!JSON.stringify(items).includes('Hidden'));
  assert.ok(database.state.queries.some(sql => sql.includes('n.state=\'Published\'')));
  assert.deepEqual((await readConversationNotices(database, actor, 'project', 'canonical')).items, [items[1]]);
  await assert.rejects(readConversationNotices(database, actor, 'project', 'legacy'), error => error.code === 'project_not_found');
  database.state.sources.delete('canonical');
  await assert.rejects(readConversationNotices(database, actor, 'project', 'canonical'), error => error.code === 'project_not_found');
});

test('invalid requests and cursors fail closed', async () => {
  const database = fakeDatabase();
  const reader = makeReader({});
  for (const pageSize of [0, 101, 1.5, -1, '5']) {
    await assert.rejects(readProjectHistory(database, actor, 'project', { pageSize }, reader), error => error.code === 'invalid_history_request');
  }
  await assert.rejects(readProjectHistory(database, actor, 'project', {}, undefined), error => error.code === 'history_unavailable');
  for (const cursor of ['garbage', Buffer.from('{}').toString('base64url'), Buffer.from(JSON.stringify({ v: 1, b: 'x', s: 1.5, k: { t: 1, s: 'a', m: 'b' } })).toString('base64url'), 'x'.repeat(2000)]) {
    await assert.rejects(readProjectHistory(database, actor, 'project', { cursor }, reader), error => error.code === 'invalid_history_cursor', cursor.slice(0, 20));
  }
  const first = await readProjectHistory(fakeDatabase(), actor, 'project', { pageSize: 1 }, makeReader({ canonical: [message('canonical', 'a', 1), message('canonical', 'b', 2)] }));
  // The cursor is bound to the canonical project chat; a moved binding ends the old scroll.
  await assert.rejects(readProjectHistory(fakeDatabase({ canonical: 'moved' }), actor, 'project', { cursor: first.cursor }, reader), error => error.code === 'history_cursor_stale');
  assert.equal(compareHistoryKeys({ t: 2, s: 'a', m: 'a' }, { t: 1, s: 'a', m: 'a' }) < 0, true);
  assert.equal(messageTime('not a date'), undefined);
});
