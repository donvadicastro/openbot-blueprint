import { SQL } from 'bun';
import { Hono } from '/app/server/node_modules/hono/dist/index.js';
import { contentDigest, productDatabaseFromNative } from '/app/server/src/product/store.ts';
import { createProductModule } from '/app/server/src/product/module.ts';
import { projectOperations } from '/app/server/src/product/projects.ts';
import { readinessOperations } from '/app/server/src/product/readiness.ts';
import { createPhaseExecutor } from '/app/server/src/product/phase-executor.ts';
import { createWorkflowActivityRoutes } from '/app/server/src/product/workflow-activity-routes.ts';
import { acceptTeamLeadMessage, readTeamLeadThread } from '/app/server/src/product/team-lead-threads.ts';
import { dispatchCoordinationResume } from '/app/server/src/product/shared-coordination.ts';
import { authorizeOutcomeRetirement } from '/app/server/src/product/outcome-retirements.ts';
import { readWorkItem } from '/app/server/src/product/work-query.ts';
import { readChatProjection } from '/app/server/src/product/chat-events.ts';
import { answerWorkflowDecision } from '/app/server/src/product/workflow-decision.ts';
import { leadAuthorship, legacyRequest } from './lead-fixture.ts';
import { requireReleaseInputs } from '/app/server/src/product/release-preflight.ts';
import { reviseWorkStrategy, saveWorkflowSelection } from '/app/server/src/product/workflow-routing.ts';
import { linkStrategyAttempt, readCurrentStrategy, requireReleaseRoute, requireStrategyAdmission, reviewStrategy, strategyForEvidence } from '/app/server/src/product/work-strategy.ts';

/*
 * Disposable SWE project that reaches an approved deploy phase for two workflow
 * kinds (published and temporary), then lets a real Temporal worker dispatch the
 * staging effect. The staging service commits the effect before its first
 * response is lost, so this fixture can verify worker interruption and
 * reconciliation without repeating the deployment.
 */

const client = new SQL({ hostname: 'project-postgres', port: 5432, username: 'postgres', password: 'fixture', database: 'postgres' });
const database = productDatabaseFromNative({ $client: client });
for (let attempt = 0; ; attempt++) {
  try { await database.unsafe('select 1'); break; }
  catch (error) { if (attempt >= 60) throw error; await new Promise(resolve => setTimeout(resolve, 1000)); }
}
await database.unsafe('create table users (id text primary key, name text)');
await database.unsafe('create table agents (id text primary key, name text)');
await database.unsafe('create table channels (id text primary key, deleted_at timestamptz)');
await database.unsafe('create table channel_memberships (channel_id text, user_id text)');
await database.unsafe('create table channel_agents (channel_id text, agent_id text)');
await database.unsafe('create table group_messages (id text primary key, channel_id text, owner_user_id text, agent_id text, status text)');
await database.unsafe("insert into users values ('owner')");

process.env.COMPOSE_PROJECT_NAME = 'release-recovery-fixture';
const actor = { id: 'owner', role: 'admin' } as const;
const module = await createProductModule(database, '/swe-fixture');
if (!module?.definition.business) throw Error('SWE blueprint did not load');

const defer = (error: unknown) => { console.error('Release recovery fixture held', error instanceof Error ? error.message : error); };

/* The activity listener never runs a specialist turn for deployment. */
const executor = createPhaseExecutor(module, async () => { throw Error('A deployment phase must not call a specialist turn.'); });

const coordinated = process.env.OPENBOT_COORDINATED_RELEASE_TEST === '1';
const baseline = coordinated ? 'e'.repeat(40) : 'source-1';
let guestRevision = baseline;
const workspaceProvider = Bun.serve({
  port: 4321,
  async fetch(request) {
    const input = await request.json() as { projectId: string; candidate?: string };
    const path = new URL(request.url).pathname;
    if (path === '/check') return Response.json({ id: `vm-${input.projectId}`, ready: true, isolated: true, qaSandbox: 'git-readonly-v1' });
    if (path === '/git-stage') return Response.json({ commit:baseline,resourceIdentity:'fixture-git',preserves:input.candidate !== 'c'.repeat(40) });
    if (path === '/source') return Response.json({ revision: guestRevision, hasProject: true });
    if (path === '/run' || path === '/reconcile') return Response.json({ status: 'completed', exitCode: 0, stdout: 'fixture passes\nsecond fixture passes', stderr: '' });
    if (path === '/import') return Response.json({ revision: guestRevision });
    return Response.json({ id: `vm-${input.projectId}`, ready: true, isolated: true });
  },
});
process.env.WORKSPACE_PROVIDER_URL = `http://127.0.0.1:${workspaceProvider.port}`;
process.env.WORKSPACE_PROVIDER_TOKEN = 'fixture-token';

const projects = projectOperations(module, async input => {
  const channel = `channel-${input.projectId}`;
  await database.begin(async tx => {
    await tx.unsafe('insert into channels(id) values($1)', [channel]);
    await tx.unsafe('insert into channel_memberships(channel_id,user_id) values($1,$2)', [channel, actor.id]);
    await tx.unsafe('insert into channel_agents(channel_id,agent_id) values($1,$2)', [channel, input.nativeBotId]);
    await tx.unsafe('insert into bp_conversations(project_id,native_channel_id,team_lead_assignment_id) values($1,$2,$3)', [input.projectId, channel, input.assignmentId]);
  });
});
const project = await projects.create(actor, { name: 'Release recovery' }, 'release-recovery-project');
await projects.initialize(actor, project.id, { 'source-code': { path: '/projects/source' } });
await projects.initialize(actor, project.id, {
  'release-runbook': { procedure: 'Deploy the verified candidate to the disposable staging target.' },
  'release-target': { url: 'staging-fixture' },
});
await database.unsafe("update bp_projects set state='Operational' where id=$1", [project.id]);
await database.unsafe("update bp_project_vms set provider_id=$2,state='Ready',source_revision=$3 where project_id=$1", [project.id, `vm-${project.id}`,baseline]);
const readiness = readinessOperations(module, async input => ({
  ready: true,
  checks: input.checks.map(check => ({ id: check.id, passed: true, evidence: 'fixture readiness' })),
}));
const report = await readiness.refresh(actor, project.id);
if (report.project.state !== 'Operational' || report.reports.length !== module.definition.business.roles.length) {
  throw Error('The fixture project did not become Operational.');
}

const briefPayload = {
  scope: 'Exercise the release recovery fixture',
  scenarios: [
    { id: 'scenario-one', expected: 'fixture passes' },
    { id: 'scenario-two', expected: 'second fixture passes' },
  ],
};
const candidatePayload = { revision: 'a'.repeat(40), briefRevision: 'brief-record-revision', sourceRevision: baseline };
for (const [id, type, payload] of [
  ['brief-record', 'change-brief', briefPayload],
  ['candidate-record', 'candidate', candidatePayload],
] as const) {
  await database.unsafe("insert into bp_artifacts(project_id,id,type_key,source,status) values($1,$2,$3,'{}'::jsonb,'supplied')", [project.id, id, type]);
  await database.unsafe('insert into bp_artifact_revisions(project_id,artifact_id,id,digest,payload,created_by) values($1,$2,$3,$4,$5::text::jsonb,$6)', [
    project.id, id, `${id}-revision`, contentDigest(payload), JSON.stringify(payload), actor.id,
  ]);
}
const qaPlan = { workflow: module.definition.business.workflows.find(workflow => workflow.id === 'feature-development')!, guidance: [] };
const qaDigest = contentDigest(qaPlan as any);
const planPayload = {
  candidateRevision: 'candidate-record-revision',
  briefRevision: 'brief-record-revision',
  environment: 'test',
  prerequisites: [],
  scenarios: [
    { id: 'scenario-one', steps: ['Run fixture'], expected: 'fixture passes' },
    { id: 'scenario-two', steps: ['Run second fixture'], expected: 'second fixture passes' },
  ],
};
const qaInputs = [
  { type: 'candidate', revisionId: 'candidate-record-revision' },
  { type: 'change-brief', revisionId: 'brief-record-revision' },
];
const [qaAssignment] = await database.unsafe<{ id: string }>("select id from bp_assignments where project_id=$1 and role_key='qa'", [project.id]);

function temporaryPlan() {
  return { ...structuredClone(qaPlan), rationale: 'Exercise a temporary release recovery plan', guidance: ['Fixture release guidance'] };
}

async function prepareRelease(name: string, temporary: boolean, candidateRevision = 'candidate-record-revision') {
  const plan = temporary ? temporaryPlan() : qaPlan;
  const digest = contentDigest(plan as any);
  const runId = `release-${name}`;
  const itemId = `release-${name}-item`;
  const channel = `channel-${project.id}`;
  let threadId: string | undefined;
  await database.unsafe('insert into bp_work_items(project_id,id,native_channel_id,requested_by,request) values($1,$2,$3,$4,$5)', [project.id, itemId, channel, actor.id, 'Prepare a staging release']);
  await database.unsafe("insert into bp_workflow_runs(project_id,id,work_item_id,blueprint_key,blueprint_version,workflow_key,plan_digest,plan,current_phase,state,revision) values($1,$2,$3,$4,$5,$6,$7,$8::text::jsonb,'verify','Running',2)", [
    project.id, runId, itemId, project.blueprintKey, project.blueprintVersion, temporary ? null : 'feature-development', digest, JSON.stringify(plan),
  ]);
  if (coordinated) {
    const root = await database.begin(tx => acceptTeamLeadMessage(tx,actor,project.id,channel,{ messageId:runId,text:'Prepare a staging release' }));
    threadId = root.threadId;
    await database.unsafe('insert into bp_team_lead_thread_work(project_id,thread_id,work_item_id) values($1,$2,$3)',[project.id,root.threadId,itemId]);
    await database.unsafe('insert into bp_work_drafts(project_id,work_item_id,generation,workspace_binding,imported_source_revision,base_commit) values($1,$2,1,$3,$4,$4)',
      [project.id,itemId,contentDigest([runId,'draft']),baseline]);
  }
  const runInputs = qaInputs.map(input => input.type === 'candidate' ? { ...input, revisionId:candidateRevision } : input);
  // The release phase reads the candidate and brief from this run's prior output.
  const prior = { outputs: runInputs };
  await database.unsafe("insert into bp_phase_occurrences(project_id,run_id,id,phase_key,occurrence,action_key,assignment_id,operation_key) values($1,$2,$3,'implement',100,'implement',$4,$5)", [project.id, runId, `${runId}-prior`, qaAssignment.id, `${runId}:100`]);
  await database.unsafe("insert into bp_action_attempts(project_id,run_id,occurrence_id,attempt,state) values($1,$2,$3,1,'Completed')", [project.id, runId, `${runId}-prior`]);
  await database.unsafe("insert into bp_phase_results(project_id,run_id,occurrence_id,attempt,result_digest,result) values($1,$2,$3,1,$4,$5::text::jsonb)", [project.id, runId, `${runId}-prior`, contentDigest(prior), JSON.stringify(prior)]);
  await database.unsafe("insert into bp_phase_occurrences(project_id,run_id,id,phase_key,occurrence,action_key,assignment_id,operation_key) values($1,$2,$3,'verify',1,'verify',$4,$5)", [project.id, runId, `${runId}-verify`, qaAssignment.id, `${runId}:1`]);
  await database.unsafe("insert into bp_action_attempts(project_id,run_id,occurrence_id,attempt,state,input_revisions) values($1,$2,$3,1,'Pending',$4::text::jsonb)", [project.id, runId, `${runId}-verify`, JSON.stringify(runInputs)]);
  await legacyRequest(database, project.id, runId);
  await database.unsafe("insert into bp_dispatch_intents(project_id,run_id,occurrence_id,attempt,operation_key,state) values($1,$2,$3,1,$4,'Dispatched')", [project.id, runId, `${runId}-verify`, `${runId}:1`]);
  const verifyRequest = { installationId: project.installationId, projectId: project.id, runId, planDigest: digest, phase: 'verify', occurrence: 1, operationKey: `${runId}:1` };
  const invoke = async (turn: any, name: string, args: unknown) => {
    const tool = turn.tools.find((item: any) => item.name === name);
    if (!tool) throw Error(`Missing QA tool: ${name}`);
    const result = await tool.execute(args);
    if (result.startsWith('Refused:')) throw Error(result);
    return JSON.parse(result);
  };
  const qaExecutor = createPhaseExecutor(module, async turn => {
    const planOutput = await invoke(turn, 'project_phase_output', { type: 'test-plan', payload: {...planPayload,candidateRevision} });
    for (const scenarioId of ['scenario-one', 'scenario-two']) await invoke(turn, 'project_qa_progress', { planRevision: planOutput.revisionId, scenarioId, status: 'queued' });
    for (const scenarioId of ['scenario-one', 'scenario-two']) await invoke(turn, 'project_qa_progress', { planRevision: planOutput.revisionId, scenarioId, status: 'running' });
    const execution = await invoke(turn, 'project_phase_workspace', { tool: 'test-runner', argv: ['true'] });
    const results = [
      { id: 'scenario-one', status: 'passed', observed: 'fixture passes', evidence: [execution.evidenceId] },
      { id: 'scenario-two', status: 'passed', observed: 'second fixture passes', evidence: [execution.evidenceId] },
    ];
    for (const result of results) await invoke(turn, 'project_qa_progress', { planRevision: planOutput.revisionId, scenarioId: result.id, status: result.status, observed: result.observed, evidenceId: execution.evidenceId });
    const qaOutput = await invoke(turn, 'project_phase_output', { type: 'qa-evidence', payload: {
      candidateRevision, briefRevision: 'brief-record-revision', planRevision: planOutput.revisionId,
      environment: 'test', verdict: 'passed', passPercentage: 100, results,
    } });
    return { replyText: JSON.stringify({ status: 'succeeded', outputs: [{ type: 'test-plan', revisionId: planOutput.revisionId }, { type: 'qa-evidence', revisionId: qaOutput.revisionId }], evidence: { result: qaOutput.revisionId } }) };
  });
  const qaWait = await qaExecutor.execute(verifyRequest);
  if (qaWait.kind !== 'wait') throw Error(`Release QA did not wait for delivery: ${JSON.stringify(qaWait)}`);
  await answerWorkflowDecision(module, actor, project.id, itemId, runId, qaWait.decisionId, 'ship');
  const qaAdvance = await qaExecutor.execute({ ...verifyRequest, decision: { id: qaWait.decisionId, value: 'ship' } });
  if (qaAdvance.kind !== 'advance' || qaAdvance.nextPhase !== 'prepare-release') throw Error(`Release QA did not reach preparation: ${JSON.stringify(qaAdvance)}`);

  const prepareRequest = { ...verifyRequest, phase: 'prepare-release', occurrence: 2, operationKey: `${runId}:2` };
  const binding = await database.begin(tx => requireReleaseInputs(tx, prepareRequest));
  const prepareExecutor = createPhaseExecutor(module, async () => ({ replyText: JSON.stringify({ status: 'succeeded', outputs: [], evidence: { result: binding.qaEvidenceRevision } }) }));
  const prepareWait = await prepareExecutor.execute(prepareRequest);
  if (prepareWait.kind !== 'wait') throw Error(`Release preparation did not request approval: ${JSON.stringify(prepareWait)}`);
  await answerWorkflowDecision(module, actor, project.id, itemId, runId, prepareWait.decisionId, 'approve');
  const deployAdvance = await prepareExecutor.execute({ ...prepareRequest, decision: { id: prepareWait.decisionId, value: 'approve' } });
  if (deployAdvance.kind !== 'advance' || deployAdvance.nextPhase !== 'deploy') throw Error(`Approved release did not reach deployment: ${JSON.stringify(deployAdvance)}`);

  return {
    runId, itemId, digest, threadId, candidateRevision,
    request: { installationId: project.installationId, projectId: project.id, runId, planDigest: digest, initialPhase: 'verify', phaseIds: ['verify', 'prepare-release', 'deploy', 'released'] },
    deployRequest: { ...prepareRequest, phase: 'deploy', occurrence: 3, operationKey: `${runId}:3` },
  };
}

const runs: Record<string, Awaited<ReturnType<typeof prepareRelease>>> = {
  published: await prepareRelease('published', false),
  temporary: await prepareRelease('temporary', true),
};

/*
 * Strategy cases on disposable state: a sandbox-only route and an eligible development target for the
 * same kind of work, metrics access granted and revoked during verification, revoked access before
 * dispatch, exact candidate and target binding, and an uncertain effect that a successor must not repeat.
 * The sandbox and the staging target are the disposable fixtures above; nothing here touches another project.
 */
async function runStrategyCases() {
  const evidence: Record<string, unknown> = {};
  const check = (ok: unknown, message: string) => { if (!ok) throw Error(message); };
  const refused = async (promise: Promise<unknown>, code: string) => {
    try { await promise; } catch (error: any) { check(error?.code === code, `Expected ${code}, got ${error?.code ?? error?.message}`); return; }
    throw Error(`Expected ${code}, but the call succeeded.`);
  };
  const channelId = `channel-${project.id}`;
  const lead = await leadAuthorship(database, project.id, 'strategy-lead-run');
  const stagingTarget = process.env.STAGING_TARGET_ID;
  const proposal = (baseRevision: number, route: string, rationale: string, verification: Record<string, unknown> = {}) =>
    ({ baseRevision, route, rationale, verification: { measures: ['QA runs every scenario against the exact candidate.'], ...verification } });
  const save = (key: string, strategy: unknown) => saveWorkflowSelection(module, actor, project.id, { channelId, request: 'Build and verify the change',
    interpretation: { workflowId: 'feature-development' }, lead, strategy } as any, key, module.schema);
  const revise = (itemId: string, key: string, strategy: unknown, extra: Record<string, unknown> = {}) =>
    reviseWorkStrategy(module, actor, project.id, { workItemId: itemId, strategy, lead: { ...lead, runId: key }, ...extra } as any, key, module.schema);
  const admit = async (runId: string, phase: string) => {
    const head = (await readCurrentStrategy(database, project.id, itemOf(runId)))!;
    const entry = head.phases.find((item: any) => item.phase === phase)!;
    return database.begin(tx => requireStrategyAdmission(tx, { projectId: project.id, runId, phaseKey: phase, assignmentId: entry.assignmentId!, actionKey: entry.action }));
  };
  const items = new Map<string, string>();
  const itemOf = (runId: string) => items.get(runId)!;
  const phaseState = async (itemId: string, phase: string) => (await readCurrentStrategy(database, project.id, itemId))!.phases.find((item: any) => item.phase === phase)!.state;
  const supply = async (type: string, payload: Record<string, unknown>) => {
    const id = contentDigest(payload as any);
    await database.unsafe("insert into bp_artifacts(project_id,id,type_key,source,status) values($1,$2,$2,'{}'::jsonb,'supplied') on conflict(project_id,id) do update set allowed_user_ids=null,status='supplied'", [project.id, type]);
    await database.unsafe('insert into bp_artifact_revisions(project_id,artifact_id,id,digest,payload,created_by) values($1,$2,$3,$3,$4::text::jsonb,$5) on conflict do nothing', [project.id, type, id, JSON.stringify(payload), actor.id]);
  };
  const setReadiness = (role: string, status: 'Ready' | 'Blocked') =>
    database.unsafe("update bp_readiness set status=$3 where project_id=$1 and assignment_id=(select id from bp_assignments where project_id=$1 and role_key=$2)", [project.id, role, status]);

  try {
    // Sandbox only: without an eligible development target the route is refused and the sandbox route holds deployment.
    delete process.env.STAGING_TARGET_ID;
    await refused(save('strategy-dev-refused', proposal(0, 'development-target', 'Deploy to the development target.')), 'strategy_not_viable');
    const sandbox = await save('strategy-sandbox', proposal(0, 'sandbox', 'No eligible development target; build and verify in the sandbox.')) as any;
    check(sandbox.status === 'saved' && sandbox.notice === 'visible', 'The sandbox strategy was not saved and visible.');
    items.set(sandbox.runId, sandbox.itemId);
    const itemId = sandbox.itemId as string, runId = sandbox.runId as string;
    check(await phaseState(itemId, 'implement') === 'Eligible' && await phaseState(itemId, 'verify') === 'Eligible', 'Engineering and QA must be eligible in the sandbox.');
    check(await phaseState(itemId, 'deploy') === 'Held', 'Deployment must be held without a development target.');
    await admit(runId, 'implement');
    await refused(admit(runId, 'deploy'), 'strategy_revision_required');
    evidence.sandbox = { revision: 1, implement: 'Eligible', verify: 'Eligible', deploy: 'Held' };

    // Eligible development target on the same work item: Release Engineering, only for the exact target.
    process.env.STAGING_TARGET_ID = stagingTarget;
    await refused(revise(itemId, 'strategy-conflict', proposal(0, 'development-target', 'A stale proposal.')), 'strategy_conflict');
    const development = await revise(itemId, 'strategy-dev', proposal(1, 'development-target', 'The staging target is eligible; deploy after QA and approval.')) as any;
    check(development.revision === 2 && development.notice === 'visible', 'The development strategy was not published.');
    const deploy = (await readCurrentStrategy(database, project.id, itemId))!.phases.find((entry: any) => entry.phase === 'deploy')!;
    check(deploy.state === 'Eligible' && deploy.target === stagingTarget, 'Deployment must be eligible for exactly the staging target.');
    await database.begin(tx => requireReleaseRoute(tx, { projectId: project.id, runId, phaseKey: 'deploy', target: stagingTarget! }));
    await refused(database.begin(tx => requireReleaseRoute(tx, { projectId: project.id, runId, phaseKey: 'deploy', target: 'another-target' })), 'release_evidence_unavailable');
    evidence.development = { revision: 2, deployTarget: deploy.target };

    // Metrics access granted during verification: a review is due, then a bounded load test runs through its own phase.
    await supply('metrics', { reference: 'fixture-metrics' });
    await supply('test-environment', { reference: 'fixture-test-environment', limits: { maxConcurrency: 20, maxDurationSeconds: 60 } });
    check(await database.begin(tx => reviewStrategy(tx, project.id, itemId)) === 'revised', 'Granting metrics must produce a strategy review.');
    check(((await readCurrentStrategy(database, project.id, itemId))!.verification as any).reviewNeeded?.includes('metrics-available'), 'The review must name the new metrics access.');
    await refused(revise(itemId, 'strategy-load-too-big', proposal(3, 'development-target', 'Load test too large.', { metrics: true, load: { concurrency: 500, durationSeconds: 30 } })), 'strategy_not_viable');
    await revise(itemId, 'strategy-load', proposal(3, 'development-target', 'Metrics are available, so monitor and load test before release.', { metrics: true, load: { concurrency: 10, durationSeconds: 30 } }));
    check(await phaseState(itemId, 'load-verify') === 'Eligible', 'The load phase must be eligible with metrics, a test environment and limits.');
    // Access to the metrics is withdrawn: only the load phase is held and independent work continues.
    await database.unsafe("update bp_artifacts set allowed_user_ids=array['someone-else'] where project_id=$1 and id='metrics'", [project.id]);
    await refused(admit(runId, 'load-verify'), 'strategy_ineligible');
    check(await database.begin(tx => reviewStrategy(tx, project.id, itemId)) === 'revised', 'Revoking metrics must produce a system revision.');
    check(await phaseState(itemId, 'load-verify') === 'Held' && await phaseState(itemId, 'verify') === 'Eligible' && await phaseState(itemId, 'deploy') === 'Eligible', 'Only the load phase may be held.');
    evidence.metrics = { granted: 'metrics-available', revoked: 'load-verify held, verify and deploy eligible' };

    // Access revoked before dispatch: the action does not start, the platform explains why, restoration needs the Lead.
    await setReadiness('release', 'Blocked');
    await refused(admit(runId, 'deploy'), 'strategy_ineligible');
    check(await database.begin(tx => reviewStrategy(tx, project.id, itemId)) === 'revised' && await phaseState(itemId, 'deploy') === 'Held', 'Revoked readiness must hold deployment in chat.');
    await setReadiness('release', 'Ready');
    await database.begin(tx => reviewStrategy(tx, project.id, itemId));
    check(await phaseState(itemId, 'deploy') === 'Held', 'Restored access must not re-enable held work on its own.');
    const current = (await readCurrentStrategy(database, project.id, itemId))!;
    await revise(itemId, 'strategy-restore', proposal(current.revision, 'development-target', 'Release access is restored; resume the deployment path.'));
    check(await phaseState(itemId, 'deploy') === 'Eligible', 'The Lead revision must make deployment eligible again.');
    const notices = await database.unsafe<{ state: string }>("select state from bp_strategy_notices where project_id=$1 and work_item_id=$2", [project.id, itemId]);
    check(notices.length >= 7 && notices.every(row => row.state === 'Published'), 'Every revision must be explained in chat.');

    // An attempt stays addressable under the revision it ran under, and a successor never repeats an uncertain effect.
    const [occurrence] = await database.unsafe<{ id: string }>("select id from bp_phase_occurrences where project_id=$1 and run_id=$2 and occurrence=1", [project.id, runId]);
    await database.unsafe("update bp_action_attempts set output_revisions=$4::text::jsonb where project_id=$1 and run_id=$2 and occurrence_id=$3 and attempt=1", [project.id, runId, occurrence.id, JSON.stringify([{ type: 'request-brief', revisionId: 'strategy-fixture-output' }])]);
    await database.begin(tx => linkStrategyAttempt(tx, { projectId: project.id, workItemId: itemId, revision: 2, runId, occurrenceId: occurrence.id, attempt: 1 }));
    await database.unsafe("insert into bp_phase_activity_receipts(project_id,run_id,occurrence_id,attempt,request_digest,state) values($1,$2,$3,1,$4,'Running')", [project.id, runId, occurrence.id, 'f'.repeat(64)]);
    const latest = (await readCurrentStrategy(database, project.id, itemId))!;
    await refused(revise(itemId, 'strategy-successor-held', proposal(latest.revision, 'sandbox', 'The plan changes; continue remaining work in a successor.'), { successor: { interpretation: { workflowId: 'feature-development' } } }), 'strategy_effect_unreconciled');
    await database.unsafe("update bp_phase_activity_receipts set state='Completed',outcome='{\"kind\":\"complete\",\"result\":\"reconciled\"}'::jsonb,completed_at=now() where project_id=$1 and run_id=$2", [project.id, runId]);
    const successor = await revise(itemId, 'strategy-successor', proposal(latest.revision, 'sandbox', 'The plan changes; continue remaining work in a successor.'), { successor: { interpretation: { workflowId: 'feature-development' } } }) as any;
    check(successor.successorOf === runId && successor.notice === 'visible', 'The successor must continue the same work item.');
    await refused(admit(runId, 'verify'), 'strategy_superseded');
    const provenance = await database.begin(tx => strategyForEvidence(tx, project.id, 'strategy-fixture-output'));
    check(provenance?.revision === 2, 'Earlier evidence must stay addressable under its original revision.');
    evidence.recovery = { successorOf: successor.successorOf, evidenceRevision: provenance.revision };
    return evidence;
  } finally {
    if (stagingTarget === undefined) delete process.env.STAGING_TARGET_ID; else process.env.STAGING_TARGET_ID = stagingTarget;
  }
}

const engineUrl = process.env.WORKFLOW_ENGINE_URL!;
const engineToken = process.env.WORKFLOW_ENGINE_TOKEN!;
async function gateway(path: string, body: unknown) {
  const response = await fetch(new URL(path, engineUrl), {
    method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${engineToken}` }, body: JSON.stringify(body),
  });
  const value = await response.json() as any;
  if (!response.ok) throw Error(`${path} returned ${response.status}: ${value?.error ?? 'unknown'}`);
  return value;
}
const binding = (run: { request: { installationId: string; projectId: string; runId: string } }) => ({
  installationId: run.request.installationId, projectId: run.request.projectId, runId: run.request.runId,
});

const started = new Set<string>();
async function status() {
  const out: Record<string, unknown> = {};
  for (const [name, run] of Object.entries(runs)) if (started.has(name)) out[name] = (await gateway('/status', { run: binding(run) })).snapshot;
  return out;
}

const app = new Hono();
app.onError((error, context) => {
  console.error('Release recovery fixture request failed', error);
  return context.json({ error: error instanceof Error ? error.message : 'unknown' }, 500);
});
app.route('/internal/workflow-activities', createWorkflowActivityRoutes(process.env.WORKFLOW_ACTIVITY_TOKEN!, executor));
app.get('/fixture-ready', context => context.json({ ready: true, projectId: project.id, runs: Object.keys(runs) }));
app.post('/fixture-start', async context => {
  const chosen = context.req.query('name');
  for (const [name,run] of Object.entries(runs)) if (!chosen || chosen === name) {
    await gateway('/start',{ run:run.request });
    started.add(name);
  }
  return context.json({ started: true });
});
app.get('/fixture-status', async context => context.json(await status()));
app.post('/fixture-reconcile', async context => {
  const current = await status() as Record<string, { state?: string }>;
  for (const [name, run] of Object.entries(runs)) {
    if ((!context.req.query('name') || context.req.query('name') === name) && current[name]?.state === 'uncertain') await gateway('/reconcile', { run: binding(run) });
  }
  return context.json({ reconciled: true });
});
app.post('/fixture-resume', async context => context.json({sent:await dispatchCoordinationResume(module)}));
app.post('/fixture-combined', async context => {
  if (!coordinated || runs.combined) return context.json({error:'Unavailable'},409);
  const candidate = { ...candidatePayload,revision:'b'.repeat(40) };
  await database.unsafe("insert into bp_artifacts(project_id,id,type_key,source,status) values($1,'combined-candidate','candidate','{}'::jsonb,'supplied')",[project.id]);
  await database.unsafe("insert into bp_artifact_revisions(project_id,artifact_id,id,digest,payload,created_by) values($1,'combined-candidate','combined-revision',$2,$3::text::jsonb,$4)",
    [project.id,contentDigest(candidate),JSON.stringify(candidate),actor.id]);
  runs.combined = await prepareRelease('combined',false,'combined-revision');
  return context.json({approved:true});
});
app.post('/fixture-retirement', async context => {
  if (!coordinated) return context.json({ error:'Unavailable' },409);
  const candidate = { ...candidatePayload,revision:'c'.repeat(40) };
  await database.unsafe("insert into bp_artifacts(project_id,id,type_key,source,status) values($1,'replacement-candidate','candidate','{}'::jsonb,'supplied')",[project.id]);
  await database.unsafe("insert into bp_artifact_revisions(project_id,artifact_id,id,digest,payload,created_by) values($1,'replacement-candidate','replacement-revision',$2,$3::text::jsonb,$4)",
    [project.id,contentDigest(candidate),JSON.stringify(candidate),actor.id]);
  const run = await prepareRelease('replacement',false,'replacement-revision');
  const effect = await executor.execute(run.deployRequest);
  if (effect.kind !== 'uncertain' || !effect.reason?.includes('separate authorization')) throw Error('Ordinary release approval bypassed retirement authorization.');
  const readRetirement = async () => (await readWorkItem(module,actor,project.id,run.itemId)).runs.find(item => item.id === run.runId)?.retirement;
  const retirement = await readRetirement();
  if (!retirement || retirement.recorded || retirement.expectedState !== '2' || retirement.previous !== 'b'.repeat(40) || retirement.candidate !== candidate.revision) {
    throw Error('The current authorized view did not disclose the exact replacement scope.');
  }
  const reason = 'Fixture verifies the explicitly reviewed outcome replacement.';
  await database.begin(tx => authorizeOutcomeRetirement(tx,actor,project.id,run.runId,{ ...retirement,expectedState:'1',reason }))
    .then(() => { throw Error('An outdated retirement scope was accepted.'); }, error => { if (error?.code !== 'work_item_not_found') throw error; });
  await database.begin(tx => authorizeOutcomeRetirement(tx,actor,project.id,run.runId,{ ...retirement,reason }));
  if (!(await readRetirement())?.recorded) throw Error('The exact retirement authorization was not visible.');
  return context.json({ recorded:true });
});
app.post('/fixture-strategy', async context => {
  try { return context.json({ verified: true, evidence: await runStrategyCases() }); }
  catch (error) { return context.json({ error: error instanceof Error ? error.message : 'unknown' }, 409); }
});
app.get('/fixture-verify', async context => {
  const current = await status() as Record<string, { state?: string }>;
  const evidence: Record<string, unknown> = {};
  for (const [name, run] of Object.entries(runs)) {
    if (context.req.query('name') && context.req.query('name') !== name) continue;
    const effects = await database.unsafe<{ state: string; receipt: any; verification: any }>('select state,receipt,verification from bp_release_effects where project_id=$1 and run_id=$2', [project.id, run.runId]);
    if (current[name]?.state !== 'complete') return context.json({ error: `Run ${name} did not complete.`, state: current[name] }, 409);
    if (effects.length !== 1 || effects[0].state !== 'Confirmed' || !effects[0].receipt?.receiptId || !effects[0].verification?.verificationId) {
      return context.json({ error: `Run ${name} did not record exactly one verified effect.`, effects }, 409);
    }
    const operation = { operationId: effects[0].receipt.operationId, projectId: effects[0].receipt.projectId, candidateDigest: effects[0].receipt.candidateDigest, target: effects[0].receipt.target, ...(effects[0].receipt.resourceId ? { resourceId: effects[0].receipt.resourceId, expectedGeneration: effects[0].receipt.expectedGeneration } : {}) };
    const response = await fetch(new URL('/internal/staging/lookup', process.env.STAGING_TARGET_URL!), {
      method: 'POST', headers: { 'content-type': 'application/json', authorization: `Bearer ${process.env.STAGING_TARGET_TOKEN}` }, body: JSON.stringify(operation),
    });
    const lookup = await response.json() as any;
    if (!response.ok || lookup.status !== 'confirmed' || lookup.receipt?.receiptId !== effects[0].receipt.receiptId) {
      return context.json({ error: `Run ${name} could not confirm its staging receipt.`, lookup }, 409);
    }
    if (run.threadId) {
      const threadId = run.threadId;
      const thread = await database.begin(tx => readTeamLeadThread(tx,actor,project.id,`channel-${project.id}`,threadId));
      const view = await readChatProjection(module,actor,project.id,thread.workItemId!,run.runId,'release-view');
      const outcome = view.records.find(record => record.type === 'deployment-evidence');
      if (thread.workItemId !== run.itemId || view.state !== 'Completed' || outcome?.fields.candidateRevision !== run.candidateRevision ||
          outcome.fields.target !== operation.target || outcome.fields.verified !== true) {
        return context.json({ error:`Run ${name} did not project the verified release to its own thread.`, view },409);
      }
    }
    evidence[name] = { state: current[name]?.state, effectState: effects[0].state, receiptId: effects[0].receipt.receiptId };
  }
  return context.json({ verified: true, evidence });
});
Bun.serve({ port: 4320, fetch: app.fetch });

process.on('unhandledRejection', error => defer(error));
