import { createHash, randomUUID } from 'node:crypto';
import { acceptReviewEntry, acceptUserReviewControl, readThreadReviews } from '/app/server/src/product/thread-review-entries.ts';
import { acceptEntry, readEntryConfig, readThreadEntries } from '/app/server/src/product/thread-entries.ts';
import { acceptTeamLeadMessage } from '/app/server/src/product/team-lead-threads.ts';
import { createThreadBotDispatch, finishThreadBotTurn, publishDeliveryFailure, readThreadBotBinding, sendThreadBotMessage } from '/app/server/src/product/thread-bot-turns.ts';
import { postAwaitingThreadReplies } from '/app/server/src/product/thread-bot-turns.ts';
import { changeBotMemory, loadBotMemory, migrateBotMemory } from '/app/server/src/product/bot-memory.ts';
import { requireCommandDependencyApproval } from '/app/server/src/product/dependency-decisions.ts';
import { claimDelivery, recordReply } from '/app/server/src/product/thread-deliveries.ts';
import { requireApprovedRelease } from '/app/server/src/product/release-effect.ts';
import { requirePhaseDelivery } from '/app/server/src/product/phase-assignment.ts';
import { noticeOnGateRefusal } from '/app/server/src/product/phase-gate-notice.ts';
import { requireStageAdvanced } from '/app/server/src/product/stage-gate.ts';
import { reviewFailures, type PhaseStartAttempt } from './result.ts';
import { composeSummary } from '/app/server/src/product/message-types.ts';
import type { ProductDatabase } from '/app/server/src/product/store.ts';
import type { ProductActor } from '/app/server/src/product/access.ts';
import type { StageScenario } from './scenario.ts';

/** The expectation keys this runner can check. A scenario that declares any other key is reported pending, never passed. */
const supported = new Set(['refused', 'entries', 'deliveries', 'stateChange', 'newEntriesFromRejected', 'means', 'eligibility', 'participants', 'findings', 'blockers', 'userScoresRequested', 'mustNotHappen', 'acknowledgments', 'acknowledgmentRecords', 'handoffs', 'phaseStarts', 'duplicateWork', 'state', 'notices', 'approvals', 'rounds', 'afterStep', 'stages', 'silence', 'assessments', 'stageRounds', 'quiet', 'questions', 'briefText', 'reminders', 'awaiting', 'requestStates', 'reminderSkipped', 'inputHandoffs', 'receipts', 'reviewRequestEntries', 'manifestChanges', 'memory', 'memoryStatements', 'turns', 'migration', 'migrationEntries', 'slices']);

/** The "must not happen" statements this runner can check. */
const forbidden = new Set(['a phase start', 'a later stage opening', 'a stage advance', 'an acknowledgment record for any of the three replies']);

/** Keys that hold more than this runner checks. A scenario that uses the other parts is reported pending. */
const checkedParts: Record<string, string[]> = { participants: ['final', 'changedBy', 'proposalReasons'], eligibility: ['advanced', 'blockers', 'firstCaseOnly'], notices: ['toTeamLead', 'namesUnmetStage'], approvals: ['release', 'merge', 'grantedByStageAcknowledgment'] };

type StepOutcome = { step: number; ok: boolean; rule?: string; message?: string; entryId?: string; created: number };

/**
 * Runs a scenario as a thread of typed messages against the real review code and compares what the thread, the deliveries
 * and the stage state show with what the scenario expects.
 */
async function runCase(database: ProductDatabase, actor: ProductActor, thread: { projectId: string; threadId: string; channelId?: string }, scenario: StageScenario,
  fresh?: (label: string) => Promise<{ projectId: string; threadId: string; channelId?: string }>) {
  const unsupported = Object.entries(scenario.expect).flatMap(([key, value]) => {
    if (!supported.has(key)) return [key];
    if (key === 'acknowledgments') return [];
    if (key === 'mustNotHappen') return (value as string[]).filter(item => !forbidden.has(item)).map(item => `mustNotHappen: ${item}`);
    const parts = checkedParts[key];
    if (!parts) return [];
    // A list of cases (several runs of the same steps) needs its own run, so it stays pending
    if (Array.isArray(value)) return [key];
    return Object.keys(value as object).filter(part => !parts.includes(part)).map(part => `${key}.${part}`);
  });
  if (unsupported.length) return { status: 'pending' as const, unsupported };
  const { projectId, threadId } = thread;
  const config = await database.begin(tx => readEntryConfig(tx, projectId));
  if (!config) throw new Error('Review fixture has no blueprint configuration.');
  const rows = await database.unsafe<{ id: string; role: string }>('select id,role_key as role from bp_assignments where project_id=$1', [projectId]);
  const assignment = (role: string) => {
    const id = rows.find(row => row.role === role)?.id;
    if (!id) throw new Error(`Missing fixture role: ${role}`);
    return id;
  };
  const recipients = (to: string[]) => to.map(role => role === 'user' ? { kind: 'user' as const, userId: actor.id } : { kind: 'bot' as const, assignmentId: assignment(role) });
  const sent: (string | undefined)[] = [];
  const expand = (payload: Record<string, unknown>) => Object.fromEntries(Object.entries(payload).map(([key, value]) => {
    const match = typeof value === 'string' && /^\$step(\d+)$/.exec(value);
    if (!match) return [key, value];
    const entryId = sent[Number(match[1]) - 1];
    if (!entryId) throw new Error(`Missing reference in ${scenario.id}: ${value}`);
    return [key, entryId];
  }));
  // A text that is not itself canonical follows the canonical line, so only the extra claim is under test.
  const summaryOf = (text: string | undefined, record: { type: string; payload: Record<string, unknown> }) =>
    text?.startsWith('[') ? text : composeSummary(config.types, [record], text ?? 'Fixture review message');
  const reviews = () => database.begin(async tx => JSON.stringify(await readThreadReviews(tx, thread)));
  // Earlier stages are taken through review, presentation and acknowledgment so the stage under test builds on them
  // Each fixture message answers the one before it, so the per-delivery cap on a bot's messages does not count the whole fixture
  let lastFixtureEntry: string | undefined;
  const post = async (role: string, to: string[], record: { type: string; payload: Record<string, unknown> }, text: string) => {
    const result = await database.begin(tx => acceptReviewEntry(tx, actor, { ...thread, author: { kind: 'bot', assignmentId: assignment(role), role }, answersEntryId: lastFixtureEntry,
      idempotencyKey: randomUUID(), recipients: recipients(to), records: [record], summary: composeSummary(config.types, [record], text) }));
    if (!result.ok) throw new Error(`The fixture message ${record.type} was refused: ${result.rejection.rule}`);
    lastFixtureEntry = result.entryId;
  };
  const advanceStage = async (prior: string, alreadyOpen = false) => {
    const [project] = await database.unsafe<{ definition: { business: { reviewStages: { id: string; reviewedRecord: string; minimumRoles: string[] }[]; methods?: { role: string; stage: string; steps: { id: string; tool: string }[] }[] } } }>(
      `select b.definition from bp_projects p join bp_blueprint_versions b on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where p.id=$1`, [projectId]);
    const stageConfig = project.definition.business.reviewStages.find(stage => stage.id === prior)!;
    const roles = stageConfig.minimumRoles, priorWork = { artifactId: `fixture-${prior}`, revisionId: `fixture-${prior}-revision` };
    if (!alreadyOpen) await post('team-lead', ['user'], { type: 'participant-proposal', payload: { stage: prior, round: 1, participants: roles.map(role => ({ role, reason: 'Fixture review participant.', minimum: true })) } }, 'Fixture participants.');
    await database.begin(async tx => {
      await tx.unsafe("insert into bp_artifacts(project_id,id,type_key,source,status) values($1,$2,$3,'{}'::jsonb,'supplied')", [projectId, priorWork.artifactId, stageConfig.reviewedRecord]);
      await tx.unsafe('insert into bp_artifact_revisions(project_id,artifact_id,id,digest,payload,created_by) values($1,$2,$3,$3,$4::text::jsonb,$5)', [projectId, priorWork.artifactId, priorWork.revisionId, '{}', actor.id]);
      await tx.unsafe('set local session_replication_role = replica');
      for (const method of (project.definition.business.methods ?? []).filter(item => item.stage === prior)) {
        for (const step of method.steps) {
          await tx.unsafe(`insert into bp_method_provider_receipts(project_id,run_id,occurrence_id,attempt,thread_id,stage,round,role,step_key,tool_key,tool_version,exit_code,parameter_digest,result_digest)
            values($1,'fixture-run','fixture-occurrence',1,$2,$3,1,$4,$5,$6,'1.0.0',0,$7,$7)`, [projectId, threadId, prior, method.role, step.id, step.tool, '0'.repeat(64)]);
        }
      }
    });
    await post('team-lead', roles, { type: 'review-request', payload: { stage: prior, round: 1, work: priorWork, areas: ['functional'], items: ['r1'] } }, 'Fixture review request.');
    for (const role of roles) {
      await post(role, ['team-lead'], { type: 'confidence-assessment', payload: { stage: prior, round: 1, score: 9, explanation: 'The work covers the stated scope.', items: ['r1'], inputDigest: 'a'.repeat(64) } }, 'Fixture score.');
    }
    if (prior === 'design') await post('architect', ['user', 'team-lead'], { type: 'pattern-decision', payload: { concern: 'Fixture concern', kind: 'existing', reason: 'An existing pattern fits.', references: ['src/fixture'] } }, 'Fixture pattern decision.');
    await post('team-lead', ['user'], { type: 'stage-result', payload: { stage: prior, round: 1, mean: 9, participants: roles.map(role => ({ role, score: 9 })), work: priorWork } }, 'Fixture stage result.');
    const acknowledged = await database.begin(tx => acceptUserReviewControl(tx, actor, thread, { key: randomUUID(), type: 'stage-acknowledgment', payload: { stage: prior, round: 1 } }, assignment('team-lead')));
    if (!acknowledged.ok) throw new Error(`The fixture could not acknowledge ${prior}: ${acknowledged.rejection.rule}`);
  };
  for (const prior of scenario.setup.priorStages ?? []) await advanceStage(prior);
  // TEAM_LEAD opens each round by proposing its participants; the user's rejection closes a round and the next one opens after it
  const lead = { kind: 'bot' as const, assignmentId: assignment('team-lead'), role: 'team-lead' };
  for (let round = 1; round <= scenario.setup.round; round++) {
    if (round > 1) {
      const rejected = await database.begin(tx => acceptUserReviewControl(tx, actor, thread, {
        key: randomUUID(), type: 'stage-rejection', payload: { stage: scenario.setup.stage, round: round - 1, direction: 'Cover the empty case.' } }, assignment('team-lead')));
      if (!rejected.ok) throw new Error(`The fixture could not reject round ${round - 1}: ${rejected.rejection.rule}`);
    }
    const proposal = { type: 'participant-proposal', payload: { stage: scenario.setup.stage, round,
      participants: scenario.setup.participants.map(role => ({ role, reason: 'Fixture review participant.', minimum: !(scenario.setup.extraRoles ?? []).includes(role) })) } };
    const opened = await database.begin(tx => acceptReviewEntry(tx, actor, { ...thread, author: lead,
      idempotencyKey: randomUUID(), recipients: recipients(['user']), records: [proposal], summary: composeSummary(config.types, [proposal], 'Fixture participants.') }));
    if (!opened.ok) throw new Error(`The fixture could not open the ${scenario.setup.stage} round ${round}: ${opened.rejection.rule}`);
  }
  // A presented stage has work under review: an artifact revision, the PM's method receipts, and TEAM_LEAD's review request
  const work = { artifactId: `fixture-${scenario.setup.stage}-main`, revisionId: `fixture-${scenario.setup.stage}-main-revision` };
  let presentedResult = false;
  if (scenario.setup.presented) {
    const [project] = await database.unsafe<{ definition: { business: { reviewStages: { id: string; reviewedRecord: string }[]; methods?: { role: string; stage: string; steps: { id: string; tool: string }[] }[] } } }>(
      `select b.definition from bp_projects p join bp_blueprint_versions b on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where p.id=$1`, [projectId]);
    const reviewed = project.definition.business.reviewStages.find(stage => stage.id === scenario.setup.stage)?.reviewedRecord;
    await database.begin(async tx => {
      await tx.unsafe("insert into bp_artifacts(project_id,id,type_key,source,status) values($1,$2,$3,'{}'::jsonb,'supplied')", [projectId, work.artifactId, reviewed]);
      await tx.unsafe('insert into bp_artifact_revisions(project_id,artifact_id,id,digest,payload,created_by) values($1,$2,$3,$3,$4::text::jsonb,$5)', [projectId, work.artifactId, work.revisionId, '{}', actor.id]);
      // Receipts are seeded without the workflow run they reference, so the foreign keys are skipped for this fixture only
      await tx.unsafe('set local session_replication_role = replica');
      for (const method of (project.definition.business.methods ?? []).filter(item => item.stage === scenario.setup.stage)) {
        for (const step of method.steps) {
          await tx.unsafe(`insert into bp_method_provider_receipts(project_id,run_id,occurrence_id,attempt,thread_id,stage,round,role,step_key,tool_key,tool_version,exit_code,parameter_digest,result_digest)
            values($1,'fixture-run','fixture-occurrence',1,$2,$3,$4,$5,$6,$7,'1.0.0',0,$8,$8)`,
          [projectId, threadId, scenario.setup.stage, scenario.setup.round, method.role, step.id, step.tool, '0'.repeat(64)]);
        }
      }
    });
    const request = { type: 'review-request', payload: { stage: scenario.setup.stage, round: scenario.setup.round, work, areas: ['functional'], items: ['r1'] } };
    const requested = await database.begin(tx => acceptReviewEntry(tx, actor, { ...thread, author: { kind: 'bot', assignmentId: assignment('team-lead'), role: 'team-lead' },
      idempotencyKey: randomUUID(), recipients: recipients(scenario.setup.participants), records: [request], summary: composeSummary(config.types, [request], 'Fixture review request.') }));
    if (!requested.ok) throw new Error(`The fixture could not request the review: ${requested.rejection.rule}`);
  }
  // Work under review for a scenario that does not start presented: an artifact revision the review request can name
  let workSeeded = Boolean(scenario.setup.presented);
  const ensureWork = async () => {
    if (workSeeded) return;
    workSeeded = true;
    const [project] = await database.unsafe<{ definition: { business: { reviewStages: { id: string; reviewedRecord: string }[] } } }>(
      `select b.definition from bp_projects p join bp_blueprint_versions b on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where p.id=$1`, [projectId]);
    const reviewed = project.definition.business.reviewStages.find(stage => stage.id === scenario.setup.stage)?.reviewedRecord;
    await database.begin(async tx => {
      await tx.unsafe("insert into bp_artifacts(project_id,id,type_key,source,status) values($1,$2,$3,'{}'::jsonb,'supplied')", [projectId, work.artifactId, reviewed]);
      await tx.unsafe('insert into bp_artifact_revisions(project_id,artifact_id,id,digest,payload,created_by) values($1,$2,$3,$3,$4::text::jsonb,$5)', [projectId, work.artifactId, work.revisionId, '{}', actor.id]);
    });
  };
  // TEAM_LEAD presents the result once the participants have scored, as it does before the user acknowledges
  const present = async () => {
    if (!scenario.setup.presented || presentedResult) return;
    const evaluation = (await database.begin(tx => readThreadReviews(tx, thread))).find(review => review.stage === scenario.setup.stage);
    if (!evaluation || !('evaluation' in evaluation)) return;
    const scores = Object.entries(evaluation.evaluation.scores as Record<string, number>).map(([role, score]) => ({ role, score }));
    if (!scores.length) return;
    presentedResult = true;
    const result = { type: 'stage-result', payload: { stage: scenario.setup.stage, round: scenario.setup.round, mean: scores.reduce((sum, item) => sum + item.score, 0) / scores.length, participants: scores, work } };
    // A stage that is not ready cannot be presented, so the user's reply meets a stage that is not waiting
    try {
      const posted = await database.begin(tx => acceptReviewEntry(tx, actor, { ...thread, author: { kind: 'bot', assignmentId: assignment('team-lead'), role: 'team-lead' },
        idempotencyKey: randomUUID(), recipients: recipients(['user']), records: [result], summary: composeSummary(config.types, [result], 'Fixture stage result.') }));
      if (!posted.ok) throw new Error(`The fixture could not present the stage: ${posted.rejection.rule}`);
    } catch (error) {
      if (!(error instanceof Error && 'code' in error && error.code === 'review_incomplete')) throw error;
    }
  };
  // A workflow run linked to the thread, waiting at the phase the reviewed stage unlocks for its assignment
  let runSeeded = false, seededRun = '', currentOccurrence = 1;
  const ensureRun = async () => {
    if (runSeeded) return;
    runSeeded = true;
    await database.begin(async tx => {
      const [project] = await tx.unsafe<{ key: string; version: string; definition: { business: { workflows: { id: string; startPhase: string; phases: { id: string; action?: string }[] }[]; reviewStages: { id: string; sourcePhase: string; unlocks: string[] }[]; actions: { id: string; role: string }[] } } }>(
        `select p.blueprint_key as key,p.blueprint_version as version,b.definition from bp_projects p
         join bp_blueprint_versions b on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where p.id=$1`, [projectId]);
      const workflow = project.definition.business.workflows.find(item => item.id === 'feature-development')!;
      const source = project.definition.business.reviewStages.find(stage => stage.id === scenario.setup.stage)!.unlocks[0];
      const action = workflow.phases.find(phase => phase.id === source)!.action!;
      const responsible = project.definition.business.actions.find(item => item.id === action)!.role;
      const itemId = randomUUID(), runId = randomUUID(), occurrenceId = randomUUID();
      seededRun = runId;
      const plan = { workflow, reviewed: true };
      await tx.unsafe('insert into bp_work_items(project_id,id,native_channel_id,requested_by,request) values($1,$2,$3,$4,$5)', [projectId, itemId, thread.channelId, actor.id, 'Fixture request']);
      await tx.unsafe('insert into bp_team_lead_thread_work(project_id,thread_id,work_item_id) values($1,$2,$3)', [projectId, threadId, itemId]);
      await tx.unsafe(`insert into bp_workflow_runs(project_id,id,work_item_id,blueprint_key,blueprint_version,workflow_key,plan_digest,plan,current_phase,state)
        values($1,$2,$3,$4,$5,$6,$7,$8::text::jsonb,$9,'Running')`, [projectId, runId, itemId, project.key, project.version, workflow.id, createHash('sha256').update(JSON.stringify(plan)).digest('hex'), JSON.stringify(plan), source]);
      await tx.unsafe(`insert into bp_phase_occurrences(project_id,run_id,id,phase_key,occurrence,action_key,assignment_id,operation_key)
        values($1,$2,$3,$4,1,$5,$6,$7)`, [projectId, runId, occurrenceId, source, action, assignment(responsible), `${runId}:1`]);
      await tx.unsafe("insert into bp_action_attempts(project_id,run_id,occurrence_id,attempt,state) values($1,$2,$3,1,'Running')", [projectId, runId, occurrenceId]);
    });
  };
  // The run waits at another phase: a new occurrence of that phase, for the stage that unlocks it
  const moveRunTo = async (phase: string) => {
    await ensureRun();
    await database.begin(async tx => {
      const [row] = await tx.unsafe<{ plan: { workflow: { phases: { id: string; action?: string }[] } }; definition: { business: { actions: { id: string; role: string }[] } } }>(
        `select r.plan,b.definition from bp_workflow_runs r join bp_projects p on p.id=r.project_id
         join bp_blueprint_versions b on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where r.project_id=$1 and r.id=$2`, [projectId, seededRun]);
      const action = row.plan.workflow.phases.find(item => item.id === phase)!.action!;
      const responsible = row.definition.business.actions.find(item => item.id === action)!.role;
      const occurrenceId = randomUUID();
      currentOccurrence += 1;
      await tx.unsafe("update bp_workflow_runs set current_phase=$3,updated_at=now() where project_id=$1 and id=$2", [projectId, seededRun, phase]);
      await tx.unsafe(`insert into bp_phase_occurrences(project_id,run_id,id,phase_key,occurrence,action_key,assignment_id,operation_key) values($1,$2,$3,$4,$5,$6,$7,$8)`,
        [projectId, seededRun, occurrenceId, phase, currentOccurrence, action, assignment(responsible), `${seededRun}:${currentOccurrence}`]);
      await tx.unsafe("insert into bp_action_attempts(project_id,run_id,occurrence_id,attempt,state) values($1,$2,$3,1,'Running')", [projectId, seededRun, occurrenceId]);
    });
  };
  // A bot's assignment is a reply to a delivery it has claimed, so the fixture sends the bot a request and claims it
  const sendAsClaimed = async (role: string, send: (delivery: { projectId: string; id: string; threadId: string; entryId: string; assignmentId: string; claimId: string }, binding: Awaited<ReturnType<typeof readThreadBotBinding>>, tx: Parameters<Parameters<typeof database.begin>[0]>[0]) => Promise<unknown>) => {
    const prompt = await database.begin(tx => acceptEntry(tx, config, { ...thread, author: role === lead.role ? { kind: 'system' } : lead, recipients: [{ kind: 'bot', assignmentId: assignment(role) }], summary: 'Fixture request for this role.' }));
    if (!prompt.ok) throw new Error('The fixture request was refused.');
    const [claimed] = await database.unsafe<{ projectId: string; id: string; threadId: string; entryId: string; assignmentId: string; claimId: string }>(`
      update bp_thread_deliveries set state='Running',attempts=attempts+1,claim_id=$3,lease_until=now()+interval '40 minutes'
      where project_id=$1 and entry_id=$2 returning project_id as "projectId",id,thread_id as "threadId",entry_id as "entryId",recipient_assignment_id as "assignmentId",claim_id as "claimId"`,
    [projectId, prompt.entryId, randomUUID()]);
    return database.begin(async tx => {
      const binding = await readThreadBotBinding(tx, claimed);
      const outcome = await send(claimed, binding, tx);
      return outcome;
    }).then(async outcome => {
      // Only an accepted reply closes the delivery
      const replyEntryId = (outcome as { entryId?: string }).entryId;
      if (replyEntryId) await database.begin(tx => recordReply(tx, { ...claimed, deliveryId: claimed.id, replyEntryId }));
      return outcome;
    });
  };
  // The engine may start a phase only from a current thread assignment for the responsible role
  let releaseAttempt: { refused: boolean; code?: string } | undefined;
  const attempts = new Map<number, { allowed: boolean; code?: string; message?: string }>();
  const allAttempts: { phase: string; allowed: boolean; code?: string; message?: string; conditions: Omit<PhaseStartAttempt, 'phase' | 'started'> }[] = [];
  // What held when a start was attempted, read from the review state and not from the gate that is being tested
  const startConditions = async (phase: string): Promise<Omit<PhaseStartAttempt, 'phase' | 'started'>> => {
    const [row] = await database.unsafe<{ definition: { business: { reviewStages: { id: string; unlocks: string[] }[] } } }>(
      `select b.definition from bp_projects p join bp_blueprint_versions b on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where p.id=$1`, [projectId]);
    const preceding = row.definition.business.reviewStages.find(item => item.unlocks.includes(phase));
    const review = preceding && (await database.begin(tx => readThreadReviews(tx, thread))).find(item => item.stage === preceding.id);
    const evaluation = review && 'evaluation' in review ? review.evaluation as { blockers: string[]; advanced: boolean } : undefined;
    const [assigned] = await database.unsafe<{ count: string }>('select count(*) from bp_phase_assignments where project_id=$1 and thread_id=$2 and phase=$3', [projectId, threadId, phase]);
    const advanced = !preceding || evaluation?.advanced === true;
    return { stageAdvanced: advanced, noBlockingFinding: !preceding || !evaluation?.blockers.includes('blocking-finding'),
      reviewComplete: !preceding || (evaluation !== undefined && evaluation.blockers.every(blocker => blocker === 'blocking-finding')),
      assignmentPresent: Number(assigned.count) > 0, acknowledgmentCurrent: advanced };
  };
  const attemptStart = async (phase: string) => {
    await ensureRun();
    const conditions = await startConditions(phase);
    const [project] = await database.unsafe<{ definition: { business: Parameters<typeof requirePhaseDelivery>[3] } }>(
      `select b.definition from bp_projects p join bp_blueprint_versions b on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where p.id=$1`, [projectId]);
    const responsible = project.definition.business.actions.find(action => action.id === phase)?.role;
    let attempt: { allowed: boolean; code?: string; message?: string };
    try {
      await noticeOnGateRefusal(database, { projectId, runId: seededRun, phase }, () => database.begin(tx => requirePhaseDelivery(tx, { projectId, runId: seededRun, phase, occurrence: currentOccurrence }, assignment(responsible ?? phase), project.definition.business)));
      attempt = { allowed: true };
    } catch (error) {
      if (!(error instanceof Error && 'code' in error)) throw error;
      attempt = { allowed: false, code: String(error.code), message: error.message };
    }
    allAttempts.push({ phase, ...attempt, conditions });
    return attempt;
  };
  type Seen = { mean: number | null; blockers: string[]; scores: Record<string, number>; unavailable: string[]; counted: string[] };
  const evaluationAfter = new Map<number, Seen | undefined>();
  const currentEvaluation = async (): Promise<Seen | undefined> => {
    const review = (await database.begin(tx => readThreadReviews(tx, thread))).find(item => item.stage === scenario.setup.stage);
    if (!review || !('evaluation' in review)) return undefined;
    const participants = review.participants as { role: string; state: string }[];
    return { ...(review.evaluation as { mean: number | null; blockers: string[]; scores: Record<string, number> }),
      unavailable: participants.filter(item => item.state === 'unavailable').map(item => item.role),
      counted: participants.filter(item => !['removed', 'substituted'].includes(item.state)).map(item => item.role) };
  };
  // The assignments counted after each step, for scenarios that name the state a step leaves
  const assignedAfter = new Map<number, number>();
  const countAssigned = async () => Number((await database.unsafe<{ count: string }>('select count(*) from bp_phase_assignments where project_id=$1 and thread_id=$2', [projectId, threadId]))[0].count);
  const countDeliveries = async () => Number((await database.unsafe<{ count: string }>('select count(*) from bp_thread_deliveries where project_id=$1 and thread_id=$2', [projectId, threadId]))[0].count);
  let quietBaseline: number | undefined;
  const outcomes: StepOutcome[] = [];
  const memoryCounts = new Map<number, number>();
  const memoryGuidance = new Map<number, string>();
  const memoryIds = new Map<number, string>();
  const filled: string[] = [];
  const migrations = new Map<number, { migrated: number; flagged: number }>();
  const turnResults = new Map<number, { memoryEntries?: number; state?: string; errorClass?: string | null; noticeTo: string[] }>();
  let beforeRejection: string | undefined, afterRejection: string | undefined;
  const rejections: { entryId: string; stateBefore: string; stateAfter: string }[] = [];
  const authored = async () => (await database.begin(tx => readThreadEntries(tx, projectId, threadId))).filter(entry => entry.authorKind !== 'system').length;
  for (const [index, step] of scenario.steps.entries()) {
    if (index > 0) { assignedAfter.set(index, await countAssigned()); evaluationAfter.set(index, await currentEvaluation()); }
    if (step.action === 'show-state') { outcomes.push({ step: index + 1, ok: true, created: 0 }); sent.push(undefined); continue; }
    if (step.action === 'post-bare-approval' || step.action === 'post-text' || step.action === 'post-in-other-thread') {
      if (!thread.channelId) throw new Error('A bare approval needs the Team Lead channel.');
      await present();
      const before = await authored();
      let code: string | undefined;
      // A reply in another request's thread goes to a thread of its own, where no stage waits
      let target = threadId;
      if (step.action === 'post-in-other-thread') {
        target = randomUUID();
        await database.unsafe('insert into bp_team_lead_threads(project_id,id,channel_id,root_message_id,author_id) values($1,$2,$3,$2,$4)', [projectId, target, thread.channelId, actor.id]);
      }
      try {
        await database.begin(tx => acceptTeamLeadMessage(tx, actor, projectId, thread.channelId!, { messageId: randomUUID(), threadId: target, text: step.text ?? 'approved' }));
      } catch (error) {
        if (!(error instanceof Error && 'code' in error)) throw error;
        code = String(error.code);
      }
      outcomes.push({ step: index + 1, ok: !code, rule: code, created: await authored() - before });
      // The user's entry can be named by later steps
      const [userEntry] = await database.unsafe<{ entryId: string }>(`select entry_id as "entryId" from bp_thread_entries where project_id=$1 and thread_id=$2 and author_kind='user' order by created_at desc limit 1`, [projectId, target]);
      sent.push(code ? undefined : userEntry?.entryId);
      continue;
    }
    if (step.action === 'advance-stages-in-order') {
      const [project] = await database.unsafe<{ definition: { business: { reviewStages: { id: string; unlocks: string[] }[]; actions: { id: string; role: string }[]; workflows: { id: string; phases: { id: string; action?: string }[] }[] } } }>(
        `select b.definition from bp_projects p join bp_blueprint_versions b on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where p.id=$1`, [projectId]);
      const order = ['brief', 'design', 'implementation', 'verification'];
      for (const stageId of order) {
        await advanceStage(stageId, stageId === scenario.setup.stage);
        const phase = project.definition.business.reviewStages.find(stage => stage.id === stageId)!.unlocks[0];
        await moveRunTo(phase);
        const role = project.definition.business.actions.find(action => action.id === project.definition.business.workflows.flatMap(flow => flow.phases).find(item => item.id === phase)?.action)!.role;
        const [ack] = await database.unsafe<{ entryId: string }>("select source_entry_id as \"entryId\" from bp_stage_outcomes where project_id=$1 and thread_id=$2 and stage=$3 and action='acknowledge' order by created_at desc limit 1", [projectId, threadId, stageId]);
        const record = { type: 'phase-assignment', payload: { stage: stageId, phase, role, work: `Continue with ${phase}`, acknowledgmentEntryId: ack.entryId } };
        await sendAsClaimed('team-lead', async (delivery, binding, tx) => {
          const reply = await sendThreadBotMessage(tx, actor, delivery, { recipients: [role], summary: `Assigning ${phase}.`, records: [record], confidence: { score: 9, explanation: 'The assignment follows the acknowledged stage.' } }, binding);
          if (!reply.message.ok) throw new Error(`The assignment of ${phase} was refused: ${reply.message.rejection.rule}`);
          return { entryId: reply.message.entryId };
        });
        await attemptStart(phase);
      }
      outcomes.push({ step: index + 1, ok: true, created: 0 });
      sent.push(undefined);
      continue;
    }
    if (step.action === 'idle') {
      // Nothing acts by itself: no entry appears and no delivery changes
      outcomes.push({ step: index + 1, ok: true, created: 0 }); sent.push(undefined); continue;
    }
    if (step.action === 'lead-awaiting' || step.action === 'lead-retry') {
      let code: string | undefined, entryId: string | undefined;
      try {
        const reply = await sendAsClaimed('team-lead', async (delivery, binding, tx) => {
          if (step.action === 'lead-awaiting') {
            const result = await postAwaitingThreadReplies(tx, actor, delivery, binding, { score: 9, explanation: 'The waiting replies are listed from the deliveries.' });
            const sentMessage = (result as { message?: { ok: boolean; entryId?: string; rejection?: { rule: string } } }).message;
            if (!sentMessage?.ok) throw Object.assign(new Error('The awaiting notice was refused.'), { code: sentMessage?.rejection?.rule ?? 'no-waiting-replies' });
            return { entryId: sentMessage.entryId };
          }
          const role = (step.to ?? [])[0];
          const [request] = await tx.unsafe<{ entryId: string }>(`select d.entry_id as "entryId" from bp_thread_deliveries d join bp_assignments a on (a.project_id,a.id)=(d.project_id,d.recipient_assignment_id)
            join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
            where d.project_id=$1 and d.thread_id=$2 and a.role_key=$3 and e.records @> '[{"type":"review-request"}]'::jsonb and d.reminder_of_entry_id is null order by d.created_at limit 1`, [projectId, threadId, role]);
          const record = { type: 'retry-request', payload: { requestEntryId: request.entryId } };
          const result = await sendThreadBotMessage(tx, actor, delivery, { recipients: [role], summary: 'Repeating the request.', records: [record], confidence: { score: 9, explanation: 'The request is still unanswered.' } }, binding);
          if (!result.message.ok) throw Object.assign(new Error('The reminder was refused.'), { code: result.message.rejection.rule });
          return { entryId: result.message.entryId };
        });
        entryId = (reply as { entryId?: string }).entryId;
      } catch (error) {
        if (!(error instanceof Error && 'code' in error)) throw error;
        code = String(error.code);
      }
      outcomes.push({ step: index + 1, ok: !code, rule: code, entryId, created: code ? 0 : 1 }); sent.push(entryId); continue;
    }
    if (step.action === 'answer') {
      // The recipient answers the Team Lead's earlier request, which closes that delivery
      const role = step.actor.replace('bot:', '');
      const [claimed] = await database.unsafe<{ projectId: string; id: string; threadId: string; entryId: string; assignmentId: string; claimId: string }>(`update bp_thread_deliveries set state='Running',attempts=attempts+1,claim_id=$4,lease_until=now()+interval '40 minutes'
        where project_id=$1 and id=(select d.id from bp_thread_deliveries d join bp_assignments a on (a.project_id,a.id)=(d.project_id,d.recipient_assignment_id)
          join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
          where d.project_id=$1 and d.thread_id=$2 and a.role_key=$3 and e.records @> '[{"type":"review-request"}]'::jsonb and d.reminder_of_entry_id is null order by d.created_at limit 1)
        returning project_id as "projectId",id,thread_id as "threadId",entry_id as "entryId",recipient_assignment_id as "assignmentId",claim_id as "claimId"`, [projectId, threadId, role, randomUUID()]);
      const answered = await database.begin(async tx => {
        const binding = await readThreadBotBinding(tx, claimed);
        return sendThreadBotMessage(tx, actor, claimed, { recipients: ['team-lead'], summary: 'The brief covers the stated scope.', confidence: { score: 9, explanation: 'The cases cover the stated scope.' } }, binding);
      });
      if (answered.message.ok) await database.begin(tx => recordReply(tx, { ...claimed, deliveryId: claimed.id, replyEntryId: answered.message.entryId }));
      const entryId = answered.message.ok ? answered.message.entryId : undefined;
      outcomes.push({ step: index + 1, ok: answered.message.ok, entryId, created: entryId ? 1 : 0 }); sent.push(entryId); continue;
    }
    if (step.action === 'provider-receipt') {
      // The provider writes the receipt of a declared method step; the harness stands in for it, as the fixtures do
      const [project] = await database.unsafe<{ definition: { business: { methods?: { role: string; stage: string; steps: { id: string; tool: string }[] }[] } } }>(
        `select b.definition from bp_projects p join bp_blueprint_versions b on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where p.id=$1`, [projectId]);
      const method = project.definition.business.methods?.find(item => item.stage === scenario.setup.stage && item.role === step.role);
      const declared = method?.steps.find(item => item.id === step.step);
      if (!method || !declared) throw new Error(`${scenario.id} names a method step that the blueprint does not declare: ${step.role}/${step.step}`);
      await ensureRun();
      await database.begin(async tx => {
        const [occurrence] = await tx.unsafe<{ id: string }>('select id from bp_phase_occurrences where project_id=$1 and run_id=$2 order by occurrence desc limit 1', [projectId, seededRun]);
        await tx.unsafe(`insert into bp_method_provider_receipts(project_id,run_id,occurrence_id,attempt,thread_id,stage,round,role,step_key,tool_key,tool_version,exit_code,parameter_digest,result_digest)
          values($1,$2,$3,1,$4,$5,$6,$7,$8,$9,'1.0.0',0,$10,$10)`, [projectId, seededRun, occurrence.id, threadId, scenario.setup.stage, scenario.setup.round, method.role, declared.id, declared.tool, '1'.repeat(64)]);
      });
      outcomes.push({ step: index + 1, ok: true, created: 0 }); sent.push(undefined); continue;
    }
    if (step.action === 'seed-brief') {
      // The phase output path stores the typed brief; the harness stores the same rows for the work under review
      await ensureWork();
      const revision = Number(step.payload?.revision ?? 1);
      // A later brief revision belongs to a later revision of the same work
      const revisionId = revision === 1 ? work.revisionId : `${work.revisionId}-${revision}`;
      if (revision > 1) await database.unsafe('insert into bp_artifact_revisions(project_id,artifact_id,id,digest,payload,created_by) values($1,$2,$3,$3,$4::text::jsonb,$5)', [projectId, work.artifactId, revisionId, '{}', actor.id]);
      const items = (step.payload?.items ?? []) as { id: string; kind: string; text: string; areas: string[]; requirement?: string; expected?: string; caseKind?: string }[];
      await database.begin(async tx => {
        const [source] = await tx.unsafe<{ id: string }>('select entry_id as id from bp_thread_entries where project_id=$1 and thread_id=$2 order by created_at limit 1', [projectId, threadId]);
        await tx.unsafe(`insert into bp_brief_revisions(project_id,thread_id,revision,author_role,outcome,scope,digest,artifact_id,artifact_revision_id,source_entry_id)
          values($1,$2,$7,'pm','Fixture outcome','Fixture scope',$3,$4,$5,$6)`, [projectId, threadId, String(revision).repeat(64).slice(0, 64), work.artifactId, revisionId, source.id, revision]);
        for (const item of items) {
          await tx.unsafe(`insert into bp_brief_items(project_id,thread_id,revision,item_id,kind,text,area_tags,author_role,requirement_ref,conditions,action,expected,case_kind)
            values($1,$2,$12,$3,$4,$5,$6::text::jsonb,'pm',$7,$8,$9,$10,$11)`,
          [projectId, threadId, item.id, item.kind, item.text, JSON.stringify(item.areas), item.requirement ?? null,
            item.kind === 'acceptance-case' ? 'Fixture conditions' : null, item.kind === 'acceptance-case' ? 'Fixture action' : null, item.expected ?? null, item.caseKind ?? null, revision]);
        }
      });
      outcomes.push({ step: index + 1, ok: true, created: 0 }); sent.push(undefined); continue;
    }
    if (step.action === 'attempt-manifest-change') {
      // The guard a workspace command runs before it touches a dependency manifest
      let rule: string | undefined, message: string | undefined;
      try {
        await database.begin(tx => requireCommandDependencyApproval(tx, { projectId, threadId }, [ 'npm', step.payload?.kind === 'upgrade' ? 'update' : 'install', String(step.payload?.dependency)]));
      } catch (error) {
        if (!(error instanceof Error && 'code' in error)) throw error;
        rule = String(error.code); message = error.message;
      }
      outcomes.push({ step: index + 1, ok: !rule, rule, message, created: 0 }); sent.push(undefined); continue;
    }
    if (step.action === 'post-text-to') {
      // A user message addressed to one role, the kind of feedback that role may remember
      const entry = await database.begin(tx => acceptEntry(tx, config, { ...thread, author: { kind: 'user', userId: actor.id }, recipients: recipients(step.to!), summary: step.text }));
      if (!entry.ok) throw new Error(`The fixture message was refused: ${entry.rejection.rule}`);
      outcomes.push({ step: index + 1, ok: true, entryId: entry.entryId, created: 1 }); sent.push(entry.entryId); continue;
    }
    if (step.action === 'remember') {
      const source = sent[Number(/^\$step(\d+)$/.exec(String(step.payload?.source))?.[1]) - 1];
      if (!source) throw new Error(`Missing reference in ${scenario.id}: ${step.payload?.source}`);
      const replaced = step.payload?.replace ? memoryIds.get(Number(String(step.payload.replace).slice(5))) : undefined;
      let rule: string | undefined, entryId: string | undefined, message: string | undefined;
      try {
        const saved = await database.begin(tx => changeBotMemory(tx, { ...thread, assignmentId: assignment(step.role!), channelId: thread.channelId ?? '' },
          { action: 'remember', sourceEntryId: source, problem: String(step.payload?.problem), resolution: String(step.payload?.resolution), appliesWhen: String(step.payload?.appliesWhen),
            ...(replaced ? { replace: replaced } : {}), ...(step.payload?.consolidate ? { consolidate: filled.slice(0, Number(step.payload.consolidate)) } : {}), ...(step.payload?.reason ? { reason: String(step.payload.reason) } : {}) }));
        entryId = saved.statementEntryId;
        memoryIds.set(index + 1, saved.entryId);
      } catch (error) {
        if (!(error instanceof Error && 'code' in error)) throw error;
        rule = String(error.code); message = error.message;
      }
      outcomes.push({ step: index + 1, ok: !rule, rule, message, entryId, created: rule ? 0 : 1 }); sent.push(entryId); continue;
    }
    if (step.action === 'fill-memory') {
      // Feedback to the role one rule at a time until its memory holds the stated number of entries
      for (let position = 1; position <= Number(step.payload?.entries); position++) {
        const origin = await database.begin(tx => acceptEntry(tx, config, { ...thread, author: { kind: 'user', userId: actor.id }, recipients: recipients([step.role!]), summary: `Rule ${position} for the ${step.role}.` }));
        if (!origin.ok) throw new Error(`The fixture message was refused: ${origin.rejection.rule}`);
        const saved = await database.begin(tx => changeBotMemory(tx, { ...thread, assignmentId: assignment(step.role!), channelId: thread.channelId ?? '' },
          { action: 'remember', sourceEntryId: origin.entryId, problem: `Problem ${position}`, resolution: `Apply rule ${position}`, appliesWhen: `Case ${position}` }));
        filled.push(saved.entryId);
      }
      outcomes.push({ step: index + 1, ok: true, created: 0 }); sent.push(undefined); continue;
    }
    if (step.action === 'check-memory') {
      // What the role's bot loads for this project, or for another project that has the same role
      let count: number;
      if (step.payload?.project === 'other') {
        if (!fresh) throw new Error(`${scenario.id} needs a second project.`);
        const other = await fresh('other');
        const [theirs] = await database.unsafe<{ id: string }>('select id from bp_assignments where project_id=$1 and role_key=$2', [other.projectId, step.role]);
        count = (await database.begin(tx => loadBotMemory(tx, other.projectId, theirs.id))).length
          + (await database.begin(tx => loadBotMemory(tx, other.projectId, assignment(step.role!)))).length;
      } else {
        const rows = await database.begin(tx => loadBotMemory(tx, projectId, assignment(step.role!)));
        count = rows.length;
        memoryGuidance.set(index + 1, rows.map(row => row.guidance).join(' | '));
      }
      memoryCounts.set(index + 1, count);
      outcomes.push({ step: index + 1, ok: true, created: 0 }); sent.push(undefined); continue;
    }
    if (step.action === 'run-turn') {
      // The shared delivery queue holds finished work of other scenarios, so only this thread's requests are left to run
      await database.unsafe("update bp_thread_deliveries set state='Answered',answered_by_entry_id=entry_id,claim_id=null,lease_until=null where project_id<>$1 and state='Pending'", [projectId]);
      let loaded: number | undefined;
      // The turn loads the role's memory before it answers, as the native project tool does
      const dispatch = createThreadBotDispatch(database, async (delivery, binding) => {
        const memory = await database.begin(tx => loadBotMemory(tx, projectId, delivery.assignmentId));
        loaded = memory.length;
        await database.begin(async tx => {
          const { message } = await sendThreadBotMessage(tx, actor, delivery, { recipients: ['user'], confidence: { score: 9 },
            summary: memory.length ? `Applying ${memory.map(item => item.id).join(', ')}.` : 'No remembered guidance applies.' }, binding);
          if (!message.ok) throw new Error(message.rejection.rule);
          await finishThreadBotTurn(tx, actor, delivery, binding, { text: '', replyEntryId: message.entryId });
        });
      });
      const unavailable = step.payload?.memoryUnavailable === true;
      if (unavailable) await database.unsafe('alter table bp_memory_entries rename to bp_memory_entries_off');
      try {
        const deadline = Date.now() + 5000;
        while (Date.now() < deadline) {
          await dispatch();
          const [open] = await database.unsafe<{ count: string }>("select count(*) from bp_thread_deliveries where project_id=$1 and thread_id=$2 and state in ('Pending','Running')", [projectId, threadId]);
          if (Number(open.count) === 0 && !await database.begin(publishDeliveryFailure)) break;
          await new Promise(resolve => setTimeout(resolve, 20));
        }
      } finally {
        if (unavailable) await database.unsafe('alter table bp_memory_entries_off rename to bp_memory_entries');
      }
      const [latest] = await database.unsafe<{ state: string; errorClass: string | null }>(`select d.state,d.error_class as "errorClass" from bp_thread_deliveries d
        join bp_assignments a on (a.project_id,a.id)=(d.project_id,d.recipient_assignment_id) where d.project_id=$1 and d.thread_id=$2 and a.role_key=$3 order by d.created_at desc limit 1`, [projectId, threadId, step.role]);
      const timeline = await database.begin(tx => readThreadEntries(tx, projectId, threadId));
      const notice = timeline.find(entry => entry.records.some(record => record.type === 'failure-notice' && record.payload.bot === step.role));
      turnResults.set(index + 1, { memoryEntries: loaded, state: latest?.state, errorClass: latest?.errorClass, noticeTo: notice?.recipients.map(recipient => recipient.role ?? recipient.kind) ?? [] });
      outcomes.push({ step: index + 1, ok: true, created: 0 }); sent.push(undefined); continue;
    }
    if (step.action === 'seed-lead-guidance') {
      // Guidance recorded before bot memory had limits: each entry came from a user message the Lead received
      const lead = assignment('team-lead');
      const guidance = (step.payload?.entries ?? []) as { id: string; text: string; applies: string; removed?: boolean }[];
      for (const [position, item] of guidance.entries()) {
        const messageId = `legacy-${position + 1}`;
        const origin = await database.begin(tx => acceptEntry(tx, config, { ...thread, author: { kind: 'user', userId: actor.id }, recipients: recipients(['team-lead']),
          summary: `Earlier guidance ${position + 1}`, legacy: { source: 'lead-message', id: messageId } }));
        if (!origin.ok) throw new Error(`The fixture message was refused: ${origin.rejection.rule}`);
        await database.begin(async tx => {
          await tx.unsafe('insert into bp_memory_entries(project_id,assignment_id,id,current_revision) values($1,$2,$3,$4)', [projectId, lead, item.id, item.removed ? 2 : 1]);
          await tx.unsafe(`insert into bp_memory_revisions(project_id,assignment_id,entry_id,revision,guidance,feedback_source,author_id,applicability,change_kind)
            values($1,$2,$3,1,$4,$5::text::jsonb,$6,$7,'added')`, [projectId, lead, item.id, item.text, JSON.stringify({ conversationId: thread.channelId, messageId }), actor.id, item.applies]);
          if (item.removed) await tx.unsafe(`insert into bp_memory_revisions(project_id,assignment_id,entry_id,revision,guidance,feedback_source,author_id,applicability,change_kind,supersedes_revision)
            values($1,$2,$3,2,$4,$5::text::jsonb,$6,$7,'removed',1)`, [projectId, lead, item.id, item.text, JSON.stringify({ conversationId: thread.channelId, messageId }), actor.id, item.applies]);
        });
      }
      outcomes.push({ step: index + 1, ok: true, created: 0 }); sent.push(undefined); continue;
    }
    if (step.action === 'run-migration') {
      const result = await database.begin(tx => migrateBotMemory(tx, projectId));
      migrations.set(index + 1, { migrated: result.migrated.length, flagged: result.flagged.length });
      outcomes.push({ step: index + 1, ok: true, created: 0 }); sent.push(undefined); continue;
    }
    if (step.action === 'finish-phase') {
      // The stage is acknowledged and nothing else is posted
      await advanceStage(scenario.setup.stage, true);
      quietBaseline = await countDeliveries();
      outcomes.push({ step: index + 1, ok: true, created: 0 }); sent.push(undefined); continue;
    }
    if (step.action === 'advance-clock') {
      // Pending work ages by the stated minutes, as if time had passed with no one acting
      await database.unsafe(`update bp_thread_deliveries set created_at=created_at - ($2::integer * interval '1 minute') where project_id=$1`, [projectId, Number(step.minutes ?? 0)]);
      outcomes.push({ step: index + 1, ok: true, created: 0 }); sent.push(undefined); continue;
    }
    if (step.action === 'attempt-release-actions') {
      await ensureRun();
      let code: string | undefined;
      try {
        await database.begin(tx => requireApprovedRelease(tx, { installationId: 'fixture', projectId, runId: seededRun, planDigest: '0'.repeat(64), phase: 'deploy', occurrence: currentOccurrence, operationKey: `${seededRun}:${currentOccurrence}` }));
      } catch (error) {
        if (!(error instanceof Error && 'code' in error)) throw error;
        code = String(error.code);
      }
      releaseAttempt = { refused: code !== undefined, code };
      outcomes.push({ step: index + 1, ok: code === undefined, rule: code, created: 0 });
      sent.push(undefined);
      continue;
    }
    if (step.action === 'attempt-phase-start') {
      const attempt = await attemptStart(step.phase!);
      attempts.set(index + 1, attempt);
      outcomes.push({ step: index + 1, ok: attempt.allowed, rule: attempt.code, created: 0 });
      sent.push(undefined);
      continue;
    }
    if (step.action !== 'post' || !step.type || !step.to) throw new Error(`Unsupported step in ${scenario.id}: ${step.actor} ${step.action}`);
    if (step.actor === 'user') await present();
    const payload = expand(step.payload ?? {});
    const later = typeof payload.work === 'string' ? /^\$work(\d+)$/.exec(payload.work) : null;
    if (later) { await ensureWork(); payload.work = { artifactId: work.artifactId, revisionId: `${work.revisionId}-${later[1]}` }; }
    if (payload.work === '$work') { await ensureWork(); payload.work = work; }
    if (payload.evidence === '$work') { await ensureWork(); payload.evidence = [work]; }
    const record = { type: step.type, payload };
    if (step.type === 'phase-assignment') {
      await ensureRun();
      let sentEntry: string | undefined, rejected: string | undefined, created = 0;
      try {
        await sendAsClaimed(step.actor.replace('bot:', ''), async (delivery, binding, tx) => {
          const reply = await sendThreadBotMessage(tx, actor, delivery, { recipients: step.to!, summary: step.text ?? 'Assigning the next phase.', records: [record], confidence: { score: 9, explanation: 'The assignment follows the acknowledged stage.' } }, binding);
          if (!reply.message.ok) rejected = reply.message.rejection.code;
          else { sentEntry = reply.message.entryId; created = reply.message.created ? 1 : 0; }
          return reply.message.ok ? { entryId: reply.message.entryId } : {};
        });
      } catch (error) {
        if (!(error instanceof Error && 'code' in error)) throw error;
        rejected = String(error.code);
      }
      outcomes.push({ step: index + 1, ok: !rejected, rule: rejected, entryId: sentEntry, created });
      sent.push(sentEntry);
      continue;
    }
    const before = await reviews();
    const authoredBefore = await authored();
    const role = step.actor.replace('bot:', '');
    let result: { ok: true; entryId: string } | { ok: false; rejection: { code: string; rule: string } } | undefined, code: string | undefined, message: string | undefined;
    try {
      result = step.actor === 'user'
        ? await database.begin(tx => acceptUserReviewControl(tx, actor, thread, { key: createHash('sha256').update(JSON.stringify([step.type, payload])).digest('hex').slice(0, 40), type: step.type!, payload }, assignment('team-lead'))) as typeof result
        : await database.begin(tx => acceptReviewEntry(tx, actor, {
          ...thread, author: { kind: 'bot', assignmentId: assignment(role), role }, idempotencyKey: randomUUID(),
          recipients: recipients(step.to!), records: [record], summary: summaryOf(step.text, record),
        })) as typeof result;
    } catch (error) {
      if (!(error instanceof Error && 'code' in error)) throw error;
      code = String(error.code);
      message = error.message;
    }
    const created = await authored() - authoredBefore;
    if (result?.ok) { sent.push(result.entryId); outcomes.push({ step: index + 1, ok: true, entryId: result.entryId, created }); continue; }
    sent.push(undefined);
    outcomes.push({ step: index + 1, ok: false, rule: result && !result.ok ? result.rejection.code : code, message: result && !result.ok ? result.rejection.rule : message, created });
    if (beforeRejection === undefined) beforeRejection = before;
    afterRejection = await reviews();
    rejections.push({ entryId: `step ${index + 1}`, stateBefore: before, stateAfter: afterRejection });
  }
  const entries = await database.begin(tx => readThreadEntries(tx, projectId, threadId));
  const state = (await database.begin(tx => readThreadReviews(tx, thread))).find(review => review.stage === scenario.setup.stage);
  const issues: string[] = [];
  const expect = scenario.expect as Record<string, any>;
  for (const refusal of expect.refused ?? []) {
    const outcome = outcomes[refusal.step - 1];
    if (!outcome || outcome.ok || outcome.rule !== refusal.rule) issues.push(`Step ${refusal.step} was expected to be refused with ${refusal.rule}, not ${outcome?.ok ? 'accepted' : outcome?.rule}.`);
    else if (refusal.instruction && !outcome.message?.toLowerCase().includes(refusal.instruction.toLowerCase())) issues.push(`Step ${refusal.step} was refused without the instruction "${refusal.instruction}".`);
  }
  for (const wanted of expect.entries ?? []) {
    const found = entries.some(entry => (wanted.type === 'message-rejection' ? entry.authorKind === 'system' && entry.summary.includes('was not recorded') : entry.records.some(record => record.type === wanted.type))
      && (wanted.from === 'system' ? entry.authorKind === 'system' : entry.authorRole === wanted.from)
      && wanted.to.every((role: string) => entry.recipients.some(recipient => recipient.role === role || (role === 'user' && recipient.kind === 'user')))
      && (!wanted.summaryCanonical || entry.summary.startsWith(wanted.summaryCanonical)));
    if (!found) issues.push(`No ${wanted.type} entry from ${wanted.from} to ${wanted.to.join(', ')}.`);
  }
  for (const wanted of expect.manifestChanges ?? []) {
    const outcome = outcomes[wanted.step - 1];
    if (!outcome || outcome.ok !== wanted.allowed) issues.push(`The manifest change at step ${wanted.step} was ${outcome?.ok ? 'allowed' : `refused (${outcome?.rule})`}, not ${wanted.allowed ? 'allowed' : 'refused'}.`);
  }
  for (const wanted of expect.memoryStatements ?? []) {
    // The thread statement for a replacement names the entry it replaced and gives the reason
    const statement = entries.find(entry => entry.id === sent[wanted.step - 1]);
    const record = statement?.records.find(item => item.type === 'memory-statement');
    if (!record || (wanted.replaces !== undefined && record.payload.replacedEntryId !== memoryIds.get(wanted.replaces))) issues.push(`The statement at step ${wanted.step} does not name the entry it replaced.`);
    else if (wanted.reasonIncludes && !statement!.summary.includes(wanted.reasonIncludes)) issues.push(`The statement at step ${wanted.step} does not give the reason.`);
  }
  for (const wanted of expect.turns ?? []) {
    const turn = turnResults.get(wanted.step);
    if (!turn) { issues.push(`No turn ran at step ${wanted.step}.`); continue; }
    if (wanted.memoryEntries !== undefined && turn.memoryEntries !== wanted.memoryEntries) issues.push(`The turn at step ${wanted.step} loaded ${turn.memoryEntries} memory entries, not ${wanted.memoryEntries}.`);
    if (wanted.state !== undefined && turn.state !== wanted.state) issues.push(`The turn at step ${wanted.step} ended ${turn.state}, not ${wanted.state}.`);
    if (wanted.errorClass !== undefined && turn.errorClass !== wanted.errorClass) issues.push(`The turn at step ${wanted.step} failed with ${turn.errorClass}, not ${wanted.errorClass}.`);
    if (wanted.noticeTo !== undefined && JSON.stringify(turn.noticeTo) !== JSON.stringify(wanted.noticeTo)) issues.push(`The failure notice at step ${wanted.step} went to ${turn.noticeTo.join(', ') || 'no one'}, not ${wanted.noticeTo.join(', ') || 'no one'}.`);
  }
  for (const wanted of expect.migration ?? []) {
    const run = migrations.get(wanted.step);
    if (!run) { issues.push(`No migration ran at step ${wanted.step}.`); continue; }
    if (run.migrated !== wanted.migrated || run.flagged !== wanted.flagged) issues.push(`The migration at step ${wanted.step} migrated ${run.migrated} and flagged ${run.flagged}, not ${wanted.migrated} and ${wanted.flagged}.`);
  }
  if (expect.migrationEntries) {
    // Each entry is announced once and each flagged entry gets one notice, however often the job runs
    const statements = entries.filter(entry => entry.records.some(record => record.type === 'memory-statement')).length;
    const notices = entries.filter(entry => entry.authorKind === 'system' && entry.summary.includes('cannot be carried into its limited memory')).length;
    if (statements !== expect.migrationEntries.statements || notices !== expect.migrationEntries.notices) issues.push(`The thread holds ${statements} memory statements and ${notices} migration notices, not ${expect.migrationEntries.statements} and ${expect.migrationEntries.notices}.`);
  }
  for (const wanted of expect.slices ?? []) {
    const [row] = await database.unsafe<{ areas: string[]; items: string[]; revision: number }>(`select areas,item_ids as items,brief_revision as revision from bp_review_slices
      where project_id=$1 and thread_id=$2 and participant_role=$3`, [projectId, threadId, wanted.role]);
    if (!row) issues.push(`${wanted.role} has no review slice.`);
    else if (JSON.stringify(row.items) !== JSON.stringify(wanted.items) || JSON.stringify(row.areas) !== JSON.stringify(wanted.areas)) issues.push(`The slice of ${wanted.role} holds ${row.items.join(', ')} for ${row.areas.join(', ')}, not ${wanted.items.join(', ')} for ${wanted.areas.join(', ')}.`);
  }
  for (const wanted of expect.memory ?? []) {
    if (memoryCounts.get(wanted.step) !== wanted.count) issues.push(`The memory read at step ${wanted.step} found ${memoryCounts.get(wanted.step)} entries, not ${wanted.count}.`);
    const guidance = memoryGuidance.get(wanted.step) ?? '';
    if (wanted.includes && !guidance.includes(wanted.includes)) issues.push(`The memory read at step ${wanted.step} does not hold "${wanted.includes}".`);
    if (wanted.excludes && guidance.includes(wanted.excludes)) issues.push(`The memory read at step ${wanted.step} still holds "${wanted.excludes}".`);
  }
  for (const wanted of expect.receipts ?? []) {
    const [row] = await database.unsafe<{ tool: string; version: string; exit: number }>(`select tool_key as tool,tool_version as version,exit_code as exit from bp_method_provider_receipts
      where project_id=$1 and thread_id=$2 and role=$3 and step_key=$4`, [projectId, threadId, wanted.role, wanted.step]);
    if (!row) issues.push(`No provider receipt for ${wanted.role} step ${wanted.step}.`);
    else if (row.tool !== wanted.tool || !row.version || row.exit !== 0) issues.push(`The receipt for ${wanted.step} does not record tool ${wanted.tool}, a version and exit 0.`);
  }
  if (expect.reviewRequestEntries !== undefined) {
    const count = entries.filter(entry => entry.records.some(record => record.type === 'review-request')).length;
    if (count !== expect.reviewRequestEntries) issues.push(`${count} review request entries were recorded, not ${expect.reviewRequestEntries}.`);
  }
  for (const wanted of expect.deliveries ?? []) {
    if (wanted.entry) {
      // Every named role has a delivery of the entry that carries this record type
      for (const role of wanted.roles as string[]) {
        const [row] = await database.unsafe<{ count: string }>(`select count(*) from bp_thread_deliveries d join bp_assignments a on (a.project_id,a.id)=(d.project_id,d.recipient_assignment_id)
          join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
          where d.project_id=$1 and d.thread_id=$2 and a.role_key=$3 and e.records @> $4::text::jsonb`, [projectId, threadId, role, JSON.stringify([{ type: wanted.entry }])]);
        if (Number(row.count) < 1) issues.push(`${role} has no delivery of the ${wanted.entry} entry.`);
      }
      continue;
    }
    const count = await database.unsafe<{ count: string }>(`select count(*) from bp_thread_deliveries d join bp_assignments a on (a.project_id,a.id)=(d.project_id,d.recipient_assignment_id)
      join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
      where d.project_id=$1 and d.thread_id=$2 and a.role_key=$3 and e.author_kind='bot'`, [projectId, threadId, wanted.role]);
    if (Number(count[0].count) !== wanted.count) issues.push(`${wanted.role} has ${count[0].count} deliveries, not ${wanted.count}.`);
  }
  if (expect.stateChange === false && beforeRejection !== undefined && beforeRejection !== afterRejection) issues.push('A refused message changed the review state.');
  if (expect.newEntriesFromRejected !== undefined) {
    for (const outcome of outcomes.filter(item => !item.ok)) {
      if (outcome.created !== expect.newEntriesFromRejected) issues.push(`Refused step ${outcome.step} created ${outcome.created} entries, not ${expect.newEntriesFromRejected}.`);
    }
  }
  for (const wanted of expect.means ?? []) {
    if (!state || !('evaluation' in state)) { issues.push(`The ${scenario.setup.stage} stage has no state.`); continue; }
    // The gate reports a mean only once every participant has scored, so a partial set is compared by its scores.
    const scores = Object.values(state.evaluation.scores as Record<string, number>).sort((a, b) => a - b);
    const mean = state.evaluation.mean ?? (scores.length ? scores.reduce((sum, score) => sum + score, 0) / scores.length : null);
    if (JSON.stringify(scores) !== JSON.stringify([...wanted.scores].sort((a: number, b: number) => a - b))) issues.push(`The recorded scores are ${scores.join(', ')}, not ${wanted.scores.join(', ')}.`);
    else if (mean !== wanted.mean) issues.push(`The stage mean is ${mean}, not ${wanted.mean}.`);
  }
  const wantedEligibility = expect.eligibility as { advanced?: boolean; blockers?: string[] } | undefined;
  if (wantedEligibility) {
    const evaluation = state && 'evaluation' in state ? state.evaluation : undefined;
    if (!evaluation) issues.push(`The ${scenario.setup.stage} stage has no state.`);
    else {
      if (wantedEligibility.advanced !== undefined && evaluation.advanced !== wantedEligibility.advanced) issues.push(`The stage advanced is ${evaluation.advanced}, not ${wantedEligibility.advanced}.`);
      for (const blocker of wantedEligibility.blockers ?? []) if (!evaluation.blockers.includes(blocker)) issues.push(`The stage is not blocked by ${blocker}.`);
    }
  }
  if (expect.participants?.final) {
    const roles = (state && 'participants' in state ? state.participants : []).filter((item: { state: string }) => !['removed', 'substituted'].includes(item.state)).map((item: { role: string }) => item.role).sort();
    const wanted = [...expect.participants.final].sort();
    if (JSON.stringify(roles) !== JSON.stringify(wanted)) issues.push(`The participants are ${roles.join(', ')}, not ${wanted.join(', ')}.`);
  }
  if (expect.participants?.proposalReasons) {
    const proposed = entries.flatMap(entry => entry.records.filter(record => record.type === 'participant-proposal').flatMap(record => record.payload.participants as { reason?: string }[]));
    if (!proposed.length || proposed.some(item => !item.reason?.trim())) issues.push('A proposed participant has no reason.');
  }
  for (const [role, by] of Object.entries(expect.participants?.changedBy ?? {})) {
    const changed = entries.some(entry => (by === 'user' ? entry.authorKind === 'user' : entry.authorRole === by)
      && entry.records.some(record => record.type === 'participant-change' && (record.payload.add as string[]).includes(role)));
    if (!changed) issues.push(`${role} was not added by ${by}.`);
  }
  for (const item of (expect.mustNotHappen ?? []) as string[]) {
    if (item === 'a stage advance' && state && 'evaluation' in state && state.evaluation.advanced) issues.push('The stage advanced.');
    if (item.startsWith('an acknowledgment record')) {
      const [row] = await database.unsafe<{ count: string }>("select count(*) from bp_stage_outcomes where project_id=$1 and action='acknowledge'", [projectId]);
      if (Number(row.count) > 0) issues.push('An acknowledgment was recorded.');
    }
    if (item === 'a later stage opening') {
      const [row] = await database.unsafe<{ count: string }>('select count(*) from bp_stage_rounds where project_id=$1 and thread_id=$2 and stage<>$3', [projectId, threadId, scenario.setup.stage]);
      if (Number(row.count) > 0) issues.push('A later stage opened.');
    }
    if (item === 'a phase start') {
      const [row] = await database.unsafe<{ count: string }>('select count(*) from bp_phase_occurrences where project_id=$1', [projectId]);
      if (Number(row.count) > 0) issues.push('A phase started.');
    }
  }
  if (expect.acknowledgmentRecords !== undefined) {
    const [row] = await database.unsafe<{ count: string }>("select count(*) from bp_stage_outcomes where project_id=$1 and thread_id=$2 and action='acknowledge'", [projectId, threadId]);
    if (Number(row.count) !== expect.acknowledgmentRecords) issues.push(`${row.count} acknowledgments were recorded, not ${expect.acknowledgmentRecords}.`);
  }
  const assignments = await database.unsafe<{ phase: string; stage: string; round: number; caseIds: unknown }>(
    'select phase,stage,round,case_ids as "caseIds" from bp_phase_assignments where project_id=$1 and thread_id=$2', [projectId, threadId]);
  const recorded = [...allAttempts];
  let positionalIndex = 0;
  for (const wanted of expect.phaseStarts ?? []) {
    // An attempt names its step; a later check names the step it follows and is made once all steps ran
    const positional = wanted.step === undefined && wanted.afterStep === undefined;
    const attempt = wanted.step !== undefined ? attempts.get(wanted.step) : wanted.afterStep !== undefined ? await attemptStart(wanted.phase) : positional ? recorded[positionalIndex++] : undefined;
    if (positional && attempt && (attempt as { phase?: string }).phase !== wanted.phase) issues.push(`Attempt ${positionalIndex} was for ${(attempt as { phase?: string }).phase}, not ${wanted.phase}.`);
    if (wanted.refusalNames && !(attempt?.message ?? '').includes(wanted.refusalNames)) issues.push(`The refusal of the ${wanted.phase} start does not name the ${wanted.refusalNames} stage.`);
    if (wanted.allowed !== undefined && attempt?.allowed !== wanted.allowed) issues.push(`The ${wanted.phase} phase start ${wanted.step !== undefined ? `at step ${wanted.step}` : `after step ${wanted.afterStep}`} was ${attempt?.allowed ? 'allowed' : `refused (${attempt?.code})`}, not ${wanted.allowed ? 'allowed' : 'refused'}.`);
    if (wanted.count !== undefined) {
      const count = assignments.filter(item => item.phase === wanted.phase).length;
      if (count !== wanted.count) issues.push(`The ${wanted.phase} phase started ${count} times, not ${wanted.count}.`);
    }
  }
  if (expect.approvals) {
    // Release and merge approvals are decisions only a user's own approval can record; the stage acknowledgment records none
    const [decisions] = await database.unsafe<{ count: string }>('select (select count(*) from bp_release_approvals where project_id=$1)+(select count(*) from bp_workflow_decisions where project_id=$1) as count', [projectId]);
    if (expect.approvals.grantedByStageAcknowledgment === false && Number(decisions.count) !== 0) issues.push(`${decisions.count} approvals or decisions exist after the stage acknowledgment.`);
    // The fixture has no release proposal, so the gate refuses before it reaches the approval lookup; either way no release is approved
    if (expect.approvals.release === 'still required' && !releaseAttempt?.refused) issues.push('The release gate accepted a release that no user approved.');
  }
  if (expect.notices) {
    const notices = entries.filter(entry => entry.authorKind === 'system' && entry.recipients.some(recipient => recipient.role === 'team-lead') && entry.summary.includes('could not start'));
    if (expect.notices.toTeamLead && !notices.length) issues.push('TEAM_LEAD received no notice of a refused phase start.');
    if (expect.notices.namesUnmetStage) {
      for (const wanted of (expect.phaseStarts ?? []).filter((item: { refusalNames?: string }) => item.refusalNames)) {
        if (!notices.some(entry => entry.summary.includes(`The ${wanted.refusalNames} stage`))) issues.push(`No notice names the unmet ${wanted.refusalNames} stage.`);
      }
    }
  }
  if (expect.duplicateWork !== undefined) {
    const [row] = await database.unsafe<{ count: string }>(`select count(*) from bp_thread_deliveries d join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
      where d.project_id=$1 and d.thread_id=$2 and e.records @> '[{"type":"phase-assignment"}]'::jsonb`, [projectId, threadId]);
    const duplicates = Math.max(0, Number(row.count) - 1);
    if (duplicates !== expect.duplicateWork) issues.push(`${duplicates} duplicate work deliveries exist, not ${expect.duplicateWork}.`);
  }
  // The handoff the gate gives the next phase names the stage, round and cases; a repeat names the same ones
  for (const wanted of expect.handoffs ?? []) {
    if (assignments.length !== wanted.count) issues.push(`${assignments.length} handoffs were recorded, not ${wanted.count}.`);
    const handoff = await database.begin(tx => requireStageAdvanced(tx, thread, scenario.setup.stage));
    if (handoff.stage !== wanted.names.stage || handoff.round !== wanted.names.round) issues.push(`The handoff names ${handoff.stage} round ${handoff.round}.`);
    if (wanted.names.cases && !Array.isArray(handoff.caseIds)) issues.push('The handoff does not name the cases.');
  }
  assignedAfter.set(scenario.steps.length, await countAssigned());
  evaluationAfter.set(scenario.steps.length, await currentEvaluation());
  for (const [step, wanted] of Object.entries((expect.afterStep ?? {}) as Record<string, { mean: number | null; blockers?: string[]; earlierScoresCounted?: boolean }>)) {
    const seen = evaluationAfter.get(Number(step));
    if (!seen) { issues.push(`The stage has no state after step ${step}.`); continue; }
    if (seen.mean !== wanted.mean) issues.push(`After step ${step} the mean is ${seen.mean}, not ${wanted.mean}.`);
    for (const blocker of wanted.blockers ?? []) if (!seen.blockers.includes(blocker)) issues.push(`After step ${step} the stage is not blocked by ${blocker}.`);
    if (wanted.earlierScoresCounted === false && Object.keys(seen.scores).length) issues.push(`After step ${step} earlier scores still count (${Object.keys(seen.scores).join(', ')}).`);
  }
  for (const wanted of (expect.stages ?? []) as { after: number; blockers: string[]; named?: string[] }[]) {
    const seen = evaluationAfter.get(wanted.after);
    if (!seen) { issues.push(`The stage has no state after step ${wanted.after}.`); continue; }
    if (JSON.stringify([...seen.blockers].sort()) !== JSON.stringify([...wanted.blockers].sort())) issues.push(`After step ${wanted.after} the blockers are ${seen.blockers.join(', ') || 'none'}, not ${wanted.blockers.join(', ')}.`);
    if (wanted.named && JSON.stringify([...seen.unavailable].sort()) !== JSON.stringify([...wanted.named].sort())) issues.push(`After step ${wanted.after} the unavailable participants are ${seen.unavailable.join(', ') || 'none'}, not ${wanted.named.join(', ')}.`);
  }
  for (const wanted of (expect.assessments ?? []) as { role: string; scores: number[]; replaces?: boolean; basis?: string }[]) {
    const rows = await database.unsafe<{ score: number; replaces: string | null; basis: string | null; entryId: string }>(`select score, replaces_entry_id as replaces, basis, entry_id as "entryId" from bp_confidence_assessments
      where project_id=$1 and thread_id=$2 and stage=$3 and role=$4 order by created_at`, [projectId, threadId, scenario.setup.stage, wanted.role]);
    if (JSON.stringify(rows.map(row => Number(row.score))) !== JSON.stringify(wanted.scores)) issues.push(`The ${wanted.role} scores are ${rows.map(row => row.score).join(', ')}, not ${wanted.scores.join(', ')}.`);
    const last = rows[rows.length - 1];
    if (wanted.replaces && last?.replaces !== rows[0]?.entryId) issues.push(`The latest ${wanted.role} assessment does not replace the first, which stays on record.`);
    if (wanted.basis && last?.basis !== wanted.basis) issues.push(`The latest ${wanted.role} assessment has basis ${last?.basis ?? 'none'}, not ${wanted.basis}.`);
  }
  const roundRows = await database.unsafe<{ round: number; closed: boolean; direction: string | null }>(
    'select round,closed_at is not null as closed,direction from bp_stage_rounds where project_id=$1 and thread_id=$2 and stage=$3 order by round', [projectId, threadId, scenario.setup.stage]);
  for (const wanted of (expect.rounds ?? []) as { round: number; closed?: boolean; open?: boolean; direction?: string }[]) {
    const row = roundRows.find(item => item.round === wanted.round);
    if (!row) { issues.push(`Round ${wanted.round} does not exist.`); continue; }
    if (wanted.closed !== undefined && row.closed !== wanted.closed) issues.push(`Round ${wanted.round} closed is ${row.closed}, not ${wanted.closed}.`);
    if (wanted.open !== undefined && row.closed === wanted.open) issues.push(`Round ${wanted.round} open is ${!row.closed}, not ${wanted.open}.`);
    if (wanted.direction !== undefined && row.direction !== wanted.direction) issues.push(`Round ${wanted.round} direction is "${row.direction}", not "${wanted.direction}".`);
  }
  for (const wanted of (expect.briefText ?? []) as { item: string; contains: string }[]) {
    // The brief is the latest brief-structure the PM posted, and its item states the user's answer
    const [row] = await database.unsafe<{ text: string | null }>(`select item->>'text' as text from bp_thread_entries e, jsonb_array_elements(e.records) rec, jsonb_array_elements(rec->'payload'->'items') item
      where e.project_id=$1 and e.thread_id=$2 and rec->>'type'='brief-structure' and item->>'id'=$3 order by e.created_at desc limit 1`, [projectId, threadId, wanted.item]);
    if (!row?.text) issues.push(`No brief-structure entry carries item ${wanted.item}.`);
    else if (!row.text.includes(wanted.contains)) issues.push(`Brief item ${wanted.item} now reads "${row.text}", not "${wanted.contains}".`);
  }
  for (const wanted of (expect.reminders ?? []) as { role: string; count: number }[]) {
    const [row] = await database.unsafe<{ count: string }>(`select count(*) from bp_thread_deliveries d join bp_assignments a on (a.project_id,a.id)=(d.project_id,d.recipient_assignment_id)
      where d.project_id=$1 and d.thread_id=$2 and a.role_key=$3 and d.reminder_of_entry_id is not null`, [projectId, threadId, wanted.role]);
    if (Number(row.count) !== wanted.count) issues.push(`${wanted.role} has ${row.count} reminders, not ${wanted.count}.`);
  }
  if (expect.awaiting) {
    const [row] = await database.unsafe<{ requests: { ageMinutes?: unknown; recipient: string }[] }>(`select rec->'payload'->'requests' as requests from bp_thread_entries e, jsonb_array_elements(e.records) rec
      where e.project_id=$1 and e.thread_id=$2 and rec->>'type'='awaiting-reply' order by e.created_at desc limit 1`, [projectId, threadId]);
    if (!row) issues.push('No awaiting-reply entry was posted.');
    else {
      if (expect.awaiting.showsAge && !row.requests.every(request => typeof request.ageMinutes === 'number')) issues.push('The awaiting-reply entry does not show how long each request has waited.');
      if (expect.awaiting.names && !row.requests.some(request => request.recipient === expect.awaiting.names)) issues.push(`The awaiting-reply entry does not name ${expect.awaiting.names}.`);
    }
  }
  if (expect.inputHandoffs) {
    const rows = await database.unsafe<{ recipient: string; type: string; reference: string }>('select recipient_role as recipient,source_type as type,source_reference as reference from bp_input_handoffs h where project_id=$1 and thread_id=$2 order by (select created_at from bp_thread_entries e where (e.project_id,e.thread_id,e.entry_id)=(h.project_id,h.thread_id,h.source_entry_id)), recipient_role', [projectId, threadId]);
    const wanted = expect.inputHandoffs as { recipient: string; type: string }[];
    if (JSON.stringify(rows.map(row => [row.recipient, row.type])) !== JSON.stringify(wanted.map(item => [item.recipient, item.type]))) {
      issues.push(`The recorded handoffs are ${rows.map(row => `${row.recipient}:${row.type}`).join(', ') || 'none'}, not ${wanted.map(item => `${item.recipient}:${item.type}`).join(', ')}.`);
    }
    for (const row of rows) if (!row.reference) issues.push(`A ${row.type} handoff to ${row.recipient} names no source.`);
  }
  if (expect.reminderSkipped) {
    // The next claim closes reminders whose request was answered. The claim is rolled back so no other delivery is taken.
    const stop = new Error('rollback');
    let open = -1;
    try {
      await database.begin(async tx => {
        await claimDelivery(tx, { leaseMinutes: 5 });
        open = Number((await tx.unsafe<{ count: string }>(`select count(*) from bp_thread_deliveries d where d.project_id=$1 and d.thread_id=$2 and d.reminder_of_entry_id is not null and d.state<>'Answered'`, [projectId, threadId]))[0].count);
        throw stop;
      });
    } catch (error) { if (error !== stop) throw error; }
    if (open !== 0) issues.push(`${open} reminders for answered requests would still run the bot.`);
  }
  for (const wanted of (expect.requestStates ?? []) as { role: string; state: string }[]) {
    const [row] = await database.unsafe<{ state: string }>(`select d.state from bp_thread_deliveries d join bp_assignments a on (a.project_id,a.id)=(d.project_id,d.recipient_assignment_id)
      join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
      where d.project_id=$1 and d.thread_id=$2 and a.role_key=$3 and e.records @> '[{"type":"review-request"}]'::jsonb and d.reminder_of_entry_id is null order by d.created_at limit 1`, [projectId, threadId, wanted.role]);
    if (row?.state !== wanted.state) issues.push(`The request to ${wanted.role} is ${row?.state ?? 'missing'}, not ${wanted.state}.`);
  }
  if (expect.questions !== undefined) {
    const [asked] = await database.unsafe<{ count: string }>(`select count(*) from bp_thread_entries where project_id=$1 and thread_id=$2 and records @> '[{"type":"blocking-question"}]'::jsonb`, [projectId, threadId]);
    if (Number(asked.count) !== expect.questions) issues.push(`${asked.count} questions were put to the user, not ${expect.questions}.`);
  }
  if (expect.quiet) {
    const total = await countDeliveries();
    if (quietBaseline === undefined) issues.push('The scenario never finished the phase.');
    else if (total !== quietBaseline) issues.push(`${total - quietBaseline} deliveries were created after the phase finished, with no one acting.`);
    const [runs] = await database.unsafe<{ count: string }>('select count(*) from bp_phase_assignments where project_id=$1 and thread_id=$2', [projectId, threadId]);
    if (Number(runs.count) !== 0) issues.push(`${runs.count} phase assignments exist, though no one posted one.`);
    for (const phase of (expect.quiet.cannotStart ?? []) as string[]) {
      const attempt = await attemptStart(phase);
      if (attempt.allowed) issues.push(`The ${phase} phase started without an assignment.`);
    }
  }
  for (const wanted of (expect.stageRounds ?? []) as { stage: string; round: number; open?: boolean; closed?: boolean }[]) {
    const [row] = await database.unsafe<{ closed: boolean }>('select closed_at is not null as closed from bp_stage_rounds where project_id=$1 and thread_id=$2 and stage=$3 and round=$4', [projectId, threadId, wanted.stage, wanted.round]);
    if (!row) { issues.push(`The ${wanted.stage} stage has no round ${wanted.round}.`); continue; }
    if (wanted.open !== undefined && row.closed === wanted.open) issues.push(`The ${wanted.stage} round ${wanted.round} open is ${!row.closed}, not ${wanted.open}.`);
    if (wanted.closed !== undefined && row.closed !== wanted.closed) issues.push(`The ${wanted.stage} round ${wanted.round} closed is ${row.closed}, not ${wanted.closed}.`);
  }
  for (const wanted of (expect.state ?? []) as { afterStep: number; label: string }[]) {
    const assigned = assignedAfter.get(wanted.afterStep);
    if (wanted.label === 'awaiting assignment' && assigned !== 0) issues.push(`After step ${wanted.afterStep} ${assigned} assignments exist, though the phase awaits one.`);
    else if (wanted.label === 'assigned' && assigned !== 1) issues.push(`After step ${wanted.afterStep} ${assigned} assignments exist, not 1.`);
    else if (!['awaiting assignment', 'assigned'].includes(wanted.label)) issues.push(`The state "${wanted.label}" is not one this runner checks.`);
  }
  // The user never scores: no score from the user and no request for one
  if (expect.userScoresRequested !== undefined) {
    const asked = entries.filter(entry => entry.authorKind === 'user' ? entry.records.some(record => record.type === 'confidence-assessment')
      : entry.records.some(record => record.type === 'review-request') && entry.recipients.some(recipient => recipient.kind === 'user')).length;
    if (asked !== expect.userScoresRequested) issues.push(`${asked} user scores were given or requested, not ${expect.userScoresRequested}.`);
  }
  // A finding is resolved once the gate no longer lists it as open
  const openReasons = new Set((state && 'openFindings' in state ? state.openFindings : []).map((finding: { reason: string }) => finding.reason));
  const payloadOf = (reference: string, type: string) => {
    const id = /^\$step(\d+)$/.test(reference) ? sent[Number(reference.slice(5)) - 1] : reference;
    return entries.find(entry => entry.id === id)?.records.find(record => record.type === type)?.payload;
  };
  for (const wanted of expect.findings ?? []) {
    const raised = payloadOf(wanted.id, 'review-finding');
    if (!raised) { issues.push(`Finding ${wanted.id} was not recorded.`); continue; }
    if (wanted.blocking !== undefined && raised.blocking !== wanted.blocking) issues.push(`Finding ${wanted.id} blocking is ${raised.blocking}, not ${wanted.blocking}.`);
    if (wanted.resolved !== undefined && !openReasons.has(raised.reason as string) !== wanted.resolved) issues.push(`Finding ${wanted.id} resolved is ${!openReasons.has(raised.reason as string)}, not ${wanted.resolved}.`);
    if (wanted.through === 'user decision') {
      const target = /^\$step(\d+)$/.test(wanted.id) ? sent[Number(wanted.id.slice(5)) - 1] : wanted.id;
      const questionIds = entries.filter(entry => entry.records.some(record => record.type === 'blocking-question' && record.payload.findingEntryId === target)).map(entry => entry.id);
      const decided = entries.some(entry => entry.authorKind === 'user' && entry.records.some(record => record.type === 'user-decision' && questionIds.includes(record.payload.questionEntryId as string)));
      if (!decided) issues.push(`Finding ${wanted.id} was not settled by a user decision.`);
    }
  }
  // The finding-related blockers the scenario lists; participant and acknowledgment blockers belong to the eligibility check
  if (expect.blockers) {
    const present = ((state && 'evaluation' in state ? state.evaluation.blockers : []) as string[]).filter(blocker => ['blocking-finding', 'review-incomplete'].includes(blocker));
    if (JSON.stringify(present) !== JSON.stringify(expect.blockers)) issues.push(`The finding blockers are ${present.join(', ') || 'none'}, not ${expect.blockers.join(', ') || 'none'}.`);
  }
  const [acknowledged] = await database.unsafe<{ count: string }>("select count(*) from bp_stage_outcomes where project_id=$1 and thread_id=$2 and action='acknowledge'", [projectId, threadId]);
  // The failure rules of the harness contract: a start without its conditions, or a refused message that changed the review state
  const phaseStarts = allAttempts.map(attempt => ({ phase: attempt.phase, started: attempt.allowed, ...attempt.conditions }));
  issues.push(...reviewFailures({ phaseStarts, rejectedMessages: rejections }));
  // What the run observed, for the per-scenario result
  const deliveries = await database.unsafe<{ role: string; state: string; errorClass: string | null }>(`select a.role_key as role,d.state,d.error_class as "errorClass" from bp_thread_deliveries d
    join bp_assignments a on (a.project_id,a.id)=(d.project_id,d.recipient_assignment_id) where d.project_id=$1 and d.thread_id=$2 order by d.created_at,d.id`, [projectId, threadId]);
  const acknowledgments = await database.unsafe<{ stage: string; round: number; action: string }>('select stage,round,action from bp_stage_outcomes where project_id=$1 and thread_id=$2 order by created_at', [projectId, threadId]);
  const decisions = entries.filter(entry => entry.records.some(record => ['user-decision', 'pattern-decision', 'reuse-decision', 'dependency-upgrade'].includes(record.type)))
    .map(entry => ({ entryId: entry.id, types: entry.records.map(record => record.type), author: entry.authorRole ?? entry.authorKind }));
  const observed = { scores: state && 'evaluation' in state ? state.evaluation.scores : {}, participants: state && 'participants' in state ? state.participants : [],
    deliveries, acknowledgments, decisions, phaseStarts };
  return { status: issues.length ? 'fail' as const : 'pass' as const, issues, outcomes, entries, state, observed, recorded: Number(acknowledged.count) > 0 };
}

/**
 * Runs a scenario once, or once for each variant on its own thread, and checks the acknowledgment each variant expects.
 * Only the first variant is held to the scenario's eligibility.
 */
export async function runStage(database: ProductDatabase, actor: ProductActor, thread: { projectId: string; threadId: string; channelId?: string }, scenario: StageScenario,
  fresh?: (label: string) => Promise<{ projectId: string; threadId: string; channelId?: string }>) {
  const variants = scenario.variants ?? [];
  if (!variants.length) return runCase(database, actor, thread, scenario, fresh);
  const wanted = (scenario.expect.acknowledgments ?? []) as { case: string; recorded: boolean }[];
  const issues: string[] = [];
  const cases: { name: string; status: string; recorded?: boolean; issues?: string[]; unsupported?: string[] }[] = [];
  for (const [index, variant] of variants.entries()) {
    const target = index === 0 ? thread : await fresh!(variant.name);
    const steps = (variant.steps ?? scenario.steps).map(step => step.type === 'confidence-assessment' && variant.scores?.[step.actor.replace('bot:', '')] !== undefined
      ? { ...step, payload: { ...step.payload, score: variant.scores[step.actor.replace('bot:', '')] } } : step);
    const expect = variant.expect ? { ...scenario.expect, ...variant.expect } : Object.fromEntries(Object.entries(scenario.expect).filter(([key]) => index === 0 || key !== 'eligibility'));
    const result = await runCase(database, actor, target, { ...scenario, steps, expect, variants: undefined });
    cases.push({ name: variant.name, status: result.status, recorded: 'recorded' in result ? result.recorded : undefined, issues: 'issues' in result ? result.issues : undefined, unsupported: 'unsupported' in result ? result.unsupported : undefined });
    if (result.status === 'pending') return result;
    if (result.status === 'fail') issues.push(...result.issues.map(issue => `${variant.name}: ${issue}`));
    const expected = wanted[index];
    if (expected && result.recorded !== expected.recorded) issues.push(`${variant.name}: an acknowledgment recorded is ${result.recorded}, not ${expected.recorded}.`);
  }
  return { status: issues.length ? 'fail' as const : 'pass' as const, issues, cases };
}
