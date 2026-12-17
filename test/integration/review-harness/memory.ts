import { changeBotMemory, loadBotMemory } from '/app/server/src/product/bot-memory.ts';
import { readEntryConfig, readThreadEntries } from '/app/server/src/product/thread-entries.ts';
import { acceptUserReviewControl } from '/app/server/src/product/thread-review-entries.ts';
import type { ProductActor } from '/app/server/src/product/access.ts';
import type { ProductDatabase } from '/app/server/src/product/store.ts';
import type { MemoryScenario } from './scenario.ts';

export async function runMemory(database: ProductDatabase, actor: ProductActor, thread: { projectId: string; threadId: string; channelId: string },
  roles: ReadonlyMap<string, string>, scenario: MemoryScenario) {
  const timeline = () => database.begin(tx => readThreadEntries(tx, thread.projectId, thread.threadId));
  const initial = await timeline();
  const [feedback, oneOff] = scenario.steps;
  const source = initial.find(entry => entry.summary === feedback.text);
  const assignmentId = roles.get(feedback.to[0]);
  const otherRole = roles.get('pm');
  if (!source || !assignmentId || !otherRole) throw new Error('The memory scenario has no addressed feedback or comparison role.');
  const scope = { ...thread, assignmentId };
  const change = { action: 'remember' as const, sourceEntryId: source.id, ...scenario.memory };
  const remembered = await database.begin(tx => changeBotMemory(tx, scope, change));
  const replay = await database.begin(tx => changeBotMemory(tx, scope, change));
  let removalConfirmed = false;
  if (scenario.expect.removal) {
    const config = await database.begin(tx => readEntryConfig(tx, thread.projectId));
    const lead = config && roles.get(config.leadRole);
    if (!lead) throw new Error('The memory removal scenario needs a Team Lead assignment.');
    const removal = await database.begin(tx => acceptUserReviewControl(tx, actor, thread, {
      key: crypto.randomUUID(), type: 'memory-removal-request', payload: { entryId: remembered.entryId },
    }, lead));
    if (!removal.ok) throw new Error(removal.rejection.rule);
    const removed = await database.begin(tx => changeBotMemory(tx, scope,
      { action: 'remove', entryId: remembered.entryId, sourceEntryId: removal.entryId }));
    const confirmation = (await timeline()).find(entry => entry.id === removed.statementEntryId);
    removalConfirmed = removed.entryId === remembered.entryId && removed.revision === remembered.revision + 1
      && Boolean(confirmation?.records.some(record => record.type === 'memory-removal-confirmation'));
  }
  const entries = await timeline();
  const active = await database.begin(tx => loadBotMemory(tx, thread.projectId, assignmentId));
  const other = await database.begin(tx => loadBotMemory(tx, thread.projectId, otherRole));
  const statements = entries.filter(entry => entry.records.some(record => record.type === 'memory-statement'));
  const oneOffEntry = oneOff && entries.find(entry => entry.summary === oneOff.text);
  const statement = statements[0];
  const passed = active.length === scenario.expect.active && !other.length && (scenario.expect.removal ? removalConfirmed : remembered.entryId === active[0]?.id)
    && replay.existing && replay.statementEntryId === remembered.statementEntryId && statements.length === 1
    && statement.answersEntryId === source.id && statement.recipients.some(recipient => recipient.kind === 'user') && (!oneOff || !!oneOffEntry);
  return { status: passed ? 'pass' : 'fail', active: active.length, other: other.length, statement, replayed: replay.existing, removalConfirmed };
}
