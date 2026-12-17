import { SQL } from 'bun';
import { randomUUID } from 'node:crypto';
import { createProductModule } from '/app/server/src/product/module.ts';
import { projectOperations } from '/app/server/src/product/projects.ts';
import { productDatabaseFromNative } from '/app/server/src/product/store.ts';
import { acceptEntry, readEntryConfig, readThreadEntries } from '/app/server/src/product/thread-entries.ts';
import { createThreadBotDispatch, finishThreadBotTurn, publishDeliveryFailure, readThreadBotInput, sendThreadBotMessage } from '/app/server/src/product/thread-bot-turns.ts';
import { loadScenarios } from './scenario.ts';
import { scriptedBots } from './scripted-bots.ts';
import { runEscalation } from './escalation.ts';
import { deliveryResult } from './result.ts';
import { runMemory } from './memory.ts';
import { runGate } from './gate.ts';
import { runStage } from './stage.ts';

const live = process.env.LIVE_REVIEW_MODEL === '1';
const liveBots = live ? (await import('./live-bots.ts')).liveBots : undefined;

const client = new SQL({ hostname: 'postgres', port: 5432, username: 'postgres', password: 'probe', database: 'postgres' });
const database = productDatabaseFromNative({ $client: client });
const actor = { id: 'owner', role: 'admin' } as const;
try {
  const module = await createProductModule(database, '/fixture');
  if (!module) throw new Error('The review blueprint is unavailable.');
  const operations = projectOperations(module, async input => {
    const channelId = `review-${input.projectId}`;
    await database.unsafe('insert into channels(id) values($1)', [channelId]);
    await database.unsafe('insert into channel_memberships(channel_id,user_id) values($1,$2)', [channelId, actor.id]);
    await database.unsafe('insert into channel_agents(channel_id,agent_id) values($1,$2)', [channelId, input.nativeBotId]);
    await database.unsafe('insert into bp_conversations(project_id,native_channel_id,team_lead_assignment_id) values($1,$2,$3)',
      [input.projectId, channelId, input.assignmentId]);
  });
  const { implemented, pending, missing, uncovered } = await loadScenarios('/review-harness/scenarios', process.argv.slice(2));
  // A project, its thread and its roster; a scenario may build several when it runs more than one case
  const fixture = async (title: string, key: string, steps: { text?: string; to: string[] }[]) => {
  const project = await operations.create(actor, { name: title }, key);
  const threadId = randomUUID();
  const roster = await database.begin(async tx => {
    await tx.unsafe("update bp_projects set state='Operational' where id=$1", [project.id]);
    await tx.unsafe(`insert into bp_readiness(project_id,assignment_id,assignment_revision,input_digest,status,evidence)
      select project_id,id,revision,'harness-fixture','Ready','{}'::jsonb from bp_assignments where project_id=$1`, [project.id]);
    await tx.unsafe(`insert into bp_team_lead_threads(project_id,id,channel_id,root_message_id,author_id)
      values($1,$2,$3,$4,$5)`, [project.id, threadId, project.teamLeadChannelId, key, actor.id]);
    const config = await readEntryConfig(tx, project.id);
    if (!config) throw new Error('The review blueprint has no entry configuration.');
    const assignments = await tx.unsafe<{ id: string; role: string }>('select id,role_key as role from bp_assignments where project_id=$1', [project.id]);
    const roles = new Map(assignments.map(assignment => [assignment.role, assignment.id]));
    for (const step of steps) {
      const message = await acceptEntry(tx, config, {
        projectId: project.id, threadId, summary: step.text, author: { kind: 'user', userId: actor.id },
        recipients: step.to.map(role => {
          const assignmentId = roles.get(role);
          if (!assignmentId) throw new Error(`Unknown role in scenario: ${role}`);
          return { kind: 'bot' as const, assignmentId };
        }),
      });
      if (!message.ok) throw new Error(message.rejection.rule);
    }
    return roles;
  });
  return { project, threadId, roster };
  };
  let failures = 0;
  // Run the shared queue before direct projection fixtures leave messages waiting in it.
  for (const scenario of [...implemented.filter(scenario => scenario.runner === 'delivery'), ...implemented.filter(scenario => scenario.runner !== 'delivery')]) {
    const generic = scenario.runner === 'delivery' || scenario.runner === 'memory';
    const { project, threadId, roster } = await fixture(scenario.title, scenario.id, generic ? scenario.steps : []);
    if (scenario.runner === 'escalation') {
      const result = await runEscalation(database, actor, { projectId: project.id, threadId }, scenario);
      console.log(JSON.stringify({ id: scenario.id, title: scenario.title, ...result }));
      if (result.status === 'fail') failures++;
      continue;
    }
    if (scenario.runner === 'gate') {
      const result = runGate(scenario);
      console.log(JSON.stringify({ id: scenario.id, title: scenario.title, covers: scenario.covers, ...result }));
      if (result.status !== 'pass') failures++;
      continue;
    }
    if (scenario.runner === 'stage') {
      const result = await runStage(database, actor, { projectId: project.id, threadId, channelId: project.teamLeadChannelId }, scenario, (label: string) => fixture(`${scenario.title} ${label}`, `${scenario.id}-${label}`, []).then(item => ({ projectId: item.project.id, threadId: item.threadId, channelId: item.project.teamLeadChannelId })));
      console.log(JSON.stringify({ id: scenario.id, title: scenario.title, covers: scenario.covers, ...result }));
      if (result.status !== 'pass') failures++;
      continue;
    }
    if (scenario.runner === 'memory') {
      const result = await runMemory(database, actor, { projectId: project.id, threadId, channelId: project.teamLeadChannelId }, roster, scenario);
      console.log(JSON.stringify({ id: scenario.id, title: scenario.title, ...result }));
      if (result.status === 'fail') failures++;
      continue;
    }
    const bots = liveBots ? liveBots() : scriptedBots(scenario);
    const corrections: string[] = [];
    const dispatch = createThreadBotDispatch(database, async (delivery, binding) => {
      const input = await database.begin(tx => readThreadBotInput(tx, actor, delivery));
      const reply = await bots.run({ deliveryId: delivery.id, entryId: delivery.entryId, role: input.role, summary: input.summary });
      for (const invalid of scenario.scripts[input.role]?.rejectedScores ?? []) {
        try {
          await database.begin(tx => sendThreadBotMessage(tx, actor, delivery, {
            recipients: ['user'], summary: 'This uncorrected response may not be accepted.',
            confidence: invalid === 'missing' ? undefined : { score: 7 },
          }, binding));
          corrections.push('accepted-invalid-reply');
        } catch (error) {
          if (!(error instanceof Error && 'code' in error)) throw error;
          corrections.push(String(error.code));
        }
      }
      await database.begin(async tx => {
        const { message } = await sendThreadBotMessage(tx, actor, delivery,
          { recipients: [input.authorRole ?? 'user'], summary: reply.text, confidence: reply.confidence }, binding);
        if (!message.ok) {
          console.error(message.rejection.rule);
          throw new Error(message.rejection.rule);
        }
        await finishThreadBotTurn(tx, actor, delivery, binding, { text: '', replyEntryId: message.entryId });
      });
    });
    const deadline = Date.now() + (live ? 125000 : 5000);
    while (Date.now() < deadline) {
      await dispatch();
      const [open] = await database.unsafe<{ count: string }>(`
        select count(*) from bp_thread_deliveries where project_id=$1 and thread_id=$2 and state in ('Pending','Running')`, [project.id, threadId]);
      if (Number(open.count) === 0 && !await database.begin(publishDeliveryFailure)) break;
      await Bun.sleep(20);
    }
    const entries = await database.begin(tx => readThreadEntries(tx, project.id, threadId));
    const roles = new Map([...roster].map(([role, assignmentId]) => [assignmentId, role]));
    const deliveries = await database.unsafe<{ id: string; entryId: string; assignmentId: string; state: string; answer: string | null }>(`
      select id,entry_id as "entryId",recipient_assignment_id as "assignmentId",state,answered_by_entry_id as answer
      from bp_thread_deliveries where project_id=$1 and thread_id=$2 order by created_at,id`, [project.id, threadId]);
    const result = deliveryResult(scenario, {
      entries, deliveries: deliveries.map(delivery => ({ ...delivery, role: roles.get(delivery.assignmentId) ?? 'unknown' })),
      invocations: bots.invocations, corrections,
    });
    console.log(JSON.stringify(result));
    if (result.status === 'fail') failures++;
  }
  if (pending.length) console.log(JSON.stringify({ status: 'pending', scenarios: pending }));
  if (missing.length) console.log(JSON.stringify({ status: 'missing', scenarios: missing }));
  if (uncovered.length) console.log(JSON.stringify({ status: 'incomplete', uncovered }));
  if (failures || pending.length || missing.length || uncovered.length) process.exitCode = 1;
} finally {
  await client.close();
}
