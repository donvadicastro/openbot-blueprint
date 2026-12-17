import { randomUUID } from 'node:crypto';
import { acceptReviewEntry, acceptUserReviewControl, readThreadReviews } from '/app/server/src/product/thread-review-entries.ts';
import { requireStageAdvanced } from '/app/server/src/product/stage-gate.ts';
import { readEntryConfig, readThreadEntries } from '/app/server/src/product/thread-entries.ts';
import { composeSummary } from '/app/server/src/product/message-types.ts';
import type { ProductDatabase } from '/app/server/src/product/store.ts';
import type { EscalationScenario } from './scenario.ts';
import type { ProductActor } from '/app/server/src/product/access.ts';

export async function runEscalation(database: ProductDatabase, actor: ProductActor, thread: { projectId: string; threadId: string }, scenario: EscalationScenario) {
  const { projectId, threadId } = thread;
  const config = await database.begin(tx => readEntryConfig(tx, projectId));
  if (!config) throw new Error('Review fixture has no blueprint configuration.');
  const rows = await database.unsafe<{ id: string; role: string }>('select id,role_key as role from bp_assignments where project_id=$1', [projectId]);
  const assignment = (role: string) => {
    const id = rows.find(row => row.role === role)?.id;
    if (!id) throw new Error(`Missing fixture role: ${role}`);
    return id;
  };
  const stage = String(scenario.steps[0].payload.stage);
  const post = async (role: string, to: string[], type: string, payload: Record<string, unknown>) => {
    const record = { type, payload };
    const entry = await database.begin(tx => acceptReviewEntry(tx, actor, {
      ...thread, author: { kind: 'bot', assignmentId: assignment(role), role }, idempotencyKey: randomUUID(),
      recipients: to.map(role => role === 'user' ? { kind: 'user', userId: actor.id } : { kind: 'bot', assignmentId: assignment(role) }),
      records: [record], summary: composeSummary(config.types, [record], 'Fixture review message'),
    }));
    if (!entry.ok) throw new Error(entry.rejection.rule);
    return entry.entryId;
  };
  const sent: (string | undefined)[] = [];
  const expand = (payload: Record<string, unknown>) => Object.fromEntries(Object.entries(payload).map(([key, value]) => {
    const match = typeof value === 'string' && /^\$step(\d+)$/.exec(value);
    if (!match) return [key, value];
    const entryId = sent[Number(match[1]) - 1];
    if (!entryId) throw new Error(`Missing reference in ${scenario.id}: ${value}`);
    return [key, entryId];
  }));
  let refusedBotResolution = false;
  const userStep = scenario.steps.at(-1);
  if (!userStep || userStep.actor !== 'user') throw new Error('The final escalation step needs the authorized user.');
  for (const step of scenario.steps.slice(0, -1)) {
    try {
      sent.push(await post(step.actor.replace('bot:', ''), step.to, step.type, expand(step.payload)));
    } catch (error) {
      if (step.type !== 'finding-answer' || !(error instanceof Error && 'code' in error && error.code === 'user_decision_required')) throw error;
      refusedBotResolution = true;
      sent.push(undefined);
    }
  }
  const lowScore = { stage, round: 1, score: 7, explanation: 'QA needs the expected result for an empty export.',
    items: ['empty-export'], inputDigest: 'a'.repeat(64) };
  const initialAssessment = await post('qa', ['team-lead'], 'confidence-assessment', lowScore);
  let unchangedInputRefused = false;
  try {
    await post('qa', ['team-lead'], 'confidence-assessment', { ...lowScore, score: 9,
      inputDigest: 'b'.repeat(64), basis: 'user-decision' });
  } catch (error) {
    if (!(error instanceof Error && 'code' in error && error.code === 'unchanged-input')) throw error;
    unchangedInputRefused = true;
  }
  let held = false;
  try {
    await database.begin(tx => requireStageAdvanced(tx, thread, stage));
  } catch (error) {
    held = error instanceof Error && 'code' in error && error.code === 'stage_not_advanced';
  }
  const before = (await database.begin(tx => readThreadReviews(tx, thread))).find(review => review.stage === stage);
  const result = await database.begin(tx => acceptUserReviewControl(tx, actor, thread,
    { key: randomUUID(), type: userStep.type, payload: expand(userStep.payload) },
    assignment('team-lead')));
  const after = (await database.begin(tx => readThreadReviews(tx, thread))).find(review => review.stage === stage);
  await post('qa', ['team-lead'], 'confidence-assessment', { ...lowScore, score: 8,
    explanation: 'The user defined an observable result for an empty export.', inputDigest: 'c'.repeat(64), basis: 'user-decision' });
  const scores = await database.unsafe<{ score: number; replaces: string | null }>(`
    select score,replaces_entry_id as replaces from bp_confidence_assessments
    where project_id=$1 and thread_id=$2 and role='qa' and stage=$3 order by created_at,entry_id`, [projectId, threadId, stage]);
  const reassessmentPassed = unchangedInputRefused && scores.length === 2 && scores[0].score === 7 && scores[0].replaces === null
    && scores[1].score === 8 && scores[1].replaces === initialAssessment;
  const entries = await database.begin(tx => readThreadEntries(tx, projectId, threadId));
  const decision = result.ok ? entries.find(entry => entry.id === result.entryId) : undefined;
  const deliveryRoles = decision?.recipients.map(recipient => recipient.role);
  const passed = reassessmentPassed && refusedBotResolution === scenario.expect.botResolutionRefused
    && (held && before?.questions?.length === 1 && !after?.questions?.length) === scenario.expect.blockingUntilUserDecision
    && (after?.state !== 'acknowledged') === scenario.expect.reviewStillRequired && userStep.to.every(role => deliveryRoles?.includes(role));
  return { status: passed ? 'pass' : 'fail', refusedBotResolution, unchangedInputRefused, scores, held, before, after, decision, entries };
}
