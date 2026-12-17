import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, copyFile, writeFile, readFile, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join, resolve } from 'node:path';
import { execFileSync } from 'node:child_process';
import { pathToFileURL } from 'node:url';

const directory = await mkdtemp(join(tmpdir(), 'blueprint-thread-entries-'));
const source = join(directory, 'source');
await mkdir(join(source, 'contract'), { recursive: true });
await writeFile(join(source, 'package.json'), '{"type":"module"}');
for (const name of ['thread-entries.ts', 'message-types.ts', 'access.ts', 'store.ts', 'canonical-chat.ts']) await copyFile(resolve('deploy/openbot/product', name), join(source, name));
for (const name of ['types.ts', 'schema.ts', 'readiness.ts']) await copyFile(resolve('src', name), join(source, 'contract', name));
execFileSync(resolve('node_modules/.bin/tsc'), [
  '--ignoreConfig', '--strict', '--skipLibCheck', '--types', 'node',
  '--target', 'ES2022', '--module', 'NodeNext', '--moduleResolution', 'NodeNext',
  '--rootDir', source, '--outDir', directory, join(source, 'thread-entries.ts'),
], { stdio: 'pipe' });
await writeFile(join(directory, 'package.json'), '{"type":"module"}');
const { acceptEntry, mirrorUserMessage, readEntryConfig } = await import(pathToFileURL(join(directory, 'thread-entries.js')).href);
test.after(() => rm(directory, { recursive: true, force: true }));

const business = JSON.parse(await readFile('blueprints/software-development/blueprint.json', 'utf8')).business;
const config = { types: business.messageTypes, roles: business.roles.map(role => role.id), leadRole: 'team-lead', limits: business.messageLimits };
const assignments = { lead: 'team-lead', pm: 'pm', qa: 'qa', engineer: 'engineer', release: 'release' };
const bot = id => ({ kind: 'bot', assignmentId: id, role: assignments[id] });
const botTo = id => ({ kind: 'bot', assignmentId: id });
const user = { kind: 'user', userId: 'u1' };

// A stand-in for the product tables. Statements are routed by the tag comment that starts each one.
function fakeDatabase({ roundParticipants = [] } = {}) {
  const state = { entries: [], recipients: [], deliveries: [], locks: [], roundParticipants };
  const rowOf = entry => ({ entryId: entry.entryId, digest: entry.digest });
  const tx = {
    async unsafe(sql, args = []) {
      const tag = /^\s*\/\*(\S+)\*\//.exec(sql)?.[1];
      switch (tag) {
        case 'lock': state.locks.push(args[0]); return [];
        case 'thread:read': return args[1] === 't1' ? [{ id: 't1' }] : [];
        case 'entry:replay': {
          const [, , kind, who, key] = args;
          const found = state.entries.find(entry => entry.authorKind === kind && entry.authorRef === who && entry.idempotencyKey === key);
          return found ? [rowOf(found)] : [];
        }
        case 'entry:legacy': {
          const found = state.entries.find(entry => entry.legacySource === args[1] && entry.legacyId === args[2]);
          return found ? [rowOf(found)] : [];
        }
        case 'roster:read': {
          const wanted = JSON.parse(args[1]);
          return wanted.filter(id => assignments[id]).map(id => ({ id, role: assignments[id] }));
        }
        case 'lead:read': return [{ id: 'lead' }];
        case 'round:participants': return state.roundParticipants.map(role => ({ role }));
        case 'caps:delivery': return [{ count: String(state.entries.filter(e => e.authorRef === args[2] && (e.answersEntryId ?? null) === (args[3] ?? null)).length) }];
        case 'caps:round': return [{ count: String(state.entries.filter(e => e.authorKind === 'bot' && e.botToBot).length) }];
        case 'entry:insert': {
          const [projectId, threadId, entryId, kind, userId, assignmentId, role, summary, records, artifacts, answers, original, digest, key, legacySource, legacyId] = args;
          state.entries.push({ projectId, threadId, entryId, authorKind: kind, authorRef: userId ?? assignmentId ?? '', role, summary, records: JSON.parse(records), artifacts: JSON.parse(artifacts),
            answersEntryId: answers, originalEntryId: original, digest, idempotencyKey: key, legacySource, legacyId, botToBot: false });
          return [];
        }
        case 'recipient:insert': {
          const [, , entryId, kind, ref, role] = args;
          state.recipients.push({ entryId, kind, ref, role });
          const entry = state.entries.find(item => item.entryId === entryId);
          if (entry.authorKind === 'bot' && kind === 'bot' && role !== 'team-lead') entry.botToBot = true;
          return [];
        }
        case 'delivery:insert': {
          const [, id, , entryId, assignmentId, reminderOf] = args;
          state.deliveries.push({ id, entryId, assignmentId, reminderOf, state: 'Pending' });
          return [];
        }
        default: throw new Error(`unexpected statement ${sql.slice(0, 80)}`);
      }
    },
  };
  return { state, tx };
}

const confidence = (score = 8) => ({ type: 'confidence-assessment', payload: { stage: 'brief', round: 1, score, explanation: 'Cases cover the scope.', items: ['r1'], inputDigest: 'a'.repeat(64) } });
const canonical = score => `[confidence-assessment] stage=brief; round=1; score=${score}`;
const base = { projectId: 'p1', threadId: 't1' };

test('an accepted entry records its recipients and one delivery for each named bot', async () => {
  const { state, tx } = fakeDatabase({ roundParticipants: ['pm', 'qa'] });
  const result = await acceptEntry(tx, config, { ...base, author: user, recipients: [botTo('pm'), botTo('qa'), user], summary: 'Please review the brief together.' });
  assert.equal(result.ok, true);
  assert.equal(state.entries.length, 1);
  assert.deepEqual(state.recipients.map(item => `${item.kind}:${item.ref}`).sort(), ['bot:pm', 'bot:qa', 'user:u1']);
  assert.deepEqual(state.deliveries.map(item => item.assignmentId).sort(), ['pm', 'qa']);
  assert.ok(state.locks.length >= 1);
});

test('a bot that is not named gets no delivery and stays idle', async () => {
  const { state, tx } = fakeDatabase({ roundParticipants: ['pm', 'qa'] });
  await acceptEntry(tx, config, { ...base, author: user, recipients: [botTo('pm')], summary: 'Only PM is asked.' });
  assert.deepEqual(state.deliveries.map(item => item.assignmentId), ['pm']);
});

test('a bot that is not a participant cannot be addressed by another bot', async () => {
  const { state, tx } = fakeDatabase({ roundParticipants: ['pm', 'qa'] });
  const refused = await acceptEntry(tx, config, { ...base, author: bot('qa'), recipients: [botTo('engineer')], summary: 'Can you take this?' });
  assert.equal(refused.ok, false);
  assert.equal(refused.rejection.code, 'addressing-refused');
  assert.equal(state.deliveries.length, 0);
  // Participants address each other, TEAM_LEAD, and the user. TEAM_LEAD and the user address any assistant of the project.
  assert.equal((await acceptEntry(tx, config, { ...base, author: bot('qa'), recipients: [botTo('pm')], summary: 'The no-results case is missing.' })).ok, true);
  assert.equal((await acceptEntry(tx, config, { ...base, author: bot('qa'), recipients: [botTo('lead'), user], summary: 'Two cases are open.' })).ok, true);
  assert.equal((await acceptEntry(tx, config, { ...base, author: bot('lead'), recipients: [botTo('engineer')], summary: 'Please start.' })).ok, true);
  assert.equal((await acceptEntry(tx, config, { ...base, author: user, recipients: [botTo('release')], summary: 'Question for release.' })).ok, true);
});

test('a recipient outside the project is refused', async () => {
  const { tx } = fakeDatabase();
  const refused = await acceptEntry(tx, config, { ...base, author: user, recipients: [botTo('stranger')], summary: 'Hello' });
  assert.equal(refused.ok, false);
  assert.equal(refused.rejection.code, 'addressing-refused');
});

test('replaying an entry returns the existing record and creates no second delivery', async () => {
  const { state, tx } = fakeDatabase();
  const send = () => acceptEntry(tx, config, { ...base, author: user, recipients: [botTo('pm')], summary: 'Start the brief.', idempotencyKey: 'send-1' });
  const first = await send(), second = await send();
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(second.entryId, first.entryId);
  assert.equal(state.entries.length, 1);
  assert.equal(state.deliveries.length, 1);
  await assert.rejects(acceptEntry(tx, config, { ...base, author: user, recipients: [botTo('pm')], summary: 'A different send.', idempotencyKey: 'send-1' }), error => error.code === 'thread_entry_conflict');
});

test('a rejected message writes no entry for the sender, and the system names the rule in a notice', async () => {
  const { state, tx } = fakeDatabase({ roundParticipants: ['pm', 'qa'] });
  const refused = await acceptEntry(tx, config, { ...base, author: bot('qa'), recipients: [botTo('lead')], summary: `${canonical(9)}\nscore: 8`, records: [confidence(9)] });
  assert.equal(refused.ok, false);
  assert.equal(refused.rejection.code, 'summary-contradiction');
  // Only the system notice exists. It names the rule and carries no payload values.
  assert.equal(state.entries.length, 1);
  const [notice] = state.entries;
  assert.equal(notice.authorKind, 'system');
  assert.match(notice.summary, /different value for the declared field/);
  assert.doesNotMatch(JSON.stringify(notice), /aaaa|Cases cover/);
  assert.deepEqual(state.recipients.map(item => item.ref), ['qa']);
  // A system notice wakes only TEAM_LEAD or the user, so a rejected specialist corrects inside the same turn
  assert.equal(state.deliveries.length, 0);
});

test('a rejection notice to TEAM_LEAD wakes TEAM_LEAD and one to the user does not wake a bot', async () => {
  const { state, tx } = fakeDatabase();
  await acceptEntry(tx, config, { ...base, author: bot('lead'), recipients: [botTo('qa')], summary: 'No canonical line', records: [confidence(9)] });
  assert.deepEqual(state.deliveries.map(item => item.assignmentId), ['lead']);
  const second = fakeDatabase();
  await acceptEntry(second.tx, config, { ...base, author: user, recipients: [botTo('pm')], summary: 'Decision', records: [{ type: 'user-decision', payload: { scope: 'exports', decision: 'CSV only.' } }] });
  assert.equal(second.state.deliveries.length, 0);
  assert.equal(second.state.entries.at(-1).authorKind, 'system');
});

test('a message over the per-delivery cap is not recorded and TEAM_LEAD is told', async () => {
  const { state, tx } = fakeDatabase({ roundParticipants: ['pm', 'qa'] });
  const limited = { ...config, limits: { ...config.limits, maxPerDelivery: 2 } };
  const send = text => acceptEntry(tx, limited, { ...base, author: bot('pm'), recipients: [botTo('qa')], summary: text, answersEntryId: 'e0' });
  assert.equal((await send('First')).ok, true);
  assert.equal((await send('Second')).ok, true);
  const capped = await send('Third');
  assert.equal(capped.ok, false);
  assert.equal(capped.rejection.code, 'cap-reached');
  const notice = state.entries.at(-1);
  assert.equal(notice.authorKind, 'system');
  assert.deepEqual(state.recipients.filter(item => item.entryId === notice.entryId).map(item => item.ref), ['lead']);
  assert.equal(state.deliveries.at(-1).assignmentId, 'lead');
  assert.equal(state.entries.filter(entry => entry.authorKind === 'bot').length, 2);
});

test('bot-to-bot entries in one round are capped and TEAM_LEAD messages are not counted', async () => {
  const { state, tx } = fakeDatabase({ roundParticipants: ['pm', 'qa'] });
  const limited = { ...config, limits: { ...config.limits, maxBotEntriesPerRound: 1 } };
  assert.equal((await acceptEntry(tx, limited, { ...base, author: bot('pm'), recipients: [botTo('qa')], summary: 'One' })).ok, true);
  assert.equal((await acceptEntry(tx, limited, { ...base, author: bot('qa'), recipients: [botTo('pm')], summary: 'Two' })).rejection.code, 'cap-reached');
  assert.equal((await acceptEntry(tx, limited, { ...base, author: bot('qa'), recipients: [botTo('lead')], summary: 'To lead' })).ok, true);
  assert.ok(state.entries.length >= 3);
});

test('a user message is mirrored once into an entry for the Lead', async () => {
  const { state, tx } = fakeDatabase();
  const mirror = () => mirrorUserMessage(tx, config, { ...base, userId: 'u1', leadAssignmentId: 'lead', messageId: 'm1', text: 'Make it easier to find blocked work.' });
  const first = await mirror(), second = await mirror();
  assert.equal(first.created, true);
  assert.equal(second.created, false);
  assert.equal(state.entries.length, 1);
  assert.equal(state.entries[0].legacySource, 'lead-message');
  assert.deepEqual(state.recipients.map(item => item.ref), ['lead']);
  assert.equal(state.deliveries.length, 1, 'the named Lead receives one delivery even if ingress is repeated');
});

test('a missing thread is a not-found error and nothing is written', async () => {
  const { state, tx } = fakeDatabase();
  await assert.rejects(acceptEntry(tx, config, { projectId: 'p1', threadId: 'missing', author: user, recipients: [botTo('pm')], summary: 'Hello' }), error => error.code === 'thread_not_found');
  assert.equal(state.entries.length, 0);
});

test('the entry configuration is read from the published blueprint of the project', async () => {
  const definition = { business };
  const tx = { async unsafe(sql) { assert.match(sql, /bp_blueprint_versions/); return [{ definition }]; } };
  const loaded = await readEntryConfig(tx, 'p1');
  assert.equal(loaded.leadRole, 'team-lead');
  assert.deepEqual(loaded.types, business.messageTypes);
  assert.equal(loaded.limits.maxPerDelivery, 8);
  const sparse = { async unsafe() { return [{ definition: { business: { ...business, messageLimits: undefined } } }]; } };
  assert.equal((await readEntryConfig(sparse, 'p1')).limits.maxRecords, 6);
});
