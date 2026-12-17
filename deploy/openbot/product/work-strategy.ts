import { createHash } from "node:crypto";
import { ProductError, type ProductQuery } from "./access.js";
import type { ProductModule } from "./module.js";
import { contentDigest, roleMayReadArtifact, type JsonValue } from "./store.js";
import type { BusinessContract, BusinessWorkflow } from "./contract/types.js";
import { publishStrategyNotice } from "./chat-events.js";
import { unreconciledEffects } from "./workflow-reconcile.js";

export type StrategyRoute = "sandbox" | "development-target" | "none";
export type PhaseEnvironment = "sandbox" | "development-target" | "test-environment" | "none";
export type StrategyReason = { code: string; message: string };
export type StrategyEntry = {
  runId: string; phase: string; assignmentId: string | null; role: string; action: string; environment: PhaseEnvironment;
  state: "Eligible" | "Held"; reasons: StrategyReason[];
  /** The release target the entry was validated against. Release dispatch must still match it. */
  target?: string;
};
export type StrategyVerification = {
  measures: string[]; metrics?: boolean; load?: { concurrency: number; durationSeconds: number }; reviewNeeded?: string[];
};
export type StrategyProposal = {
  /** The revision the author read; 0 for the first strategy of a work item. */
  baseRevision: number; route: StrategyRoute; rationale: string; blockers?: string[]; verification?: StrategyVerification;
};

/** Where each software-development action may run. Actions not listed need no environment. */
const ACTION_ENVIRONMENT: Record<string, PhaseEnvironment> = {
  implement: "sandbox", verify: "sandbox", integrate: "sandbox",
  "prepare-release": "development-target", deploy: "development-target", "load-verify": "test-environment",
};
export const environmentOf = (actionId: string): PhaseEnvironment => ACTION_ENVIRONMENT[actionId] ?? "none";
const hasTestPhase = (workflow: BusinessWorkflow) => workflow.phases.some(phase => phase.action && environmentOf(phase.action) === "test-environment");

const invalid = (message: string) => new ProductError(422, "invalid_strategy", message);
const notViable = (message: string) => new ProductError(422, "strategy_not_viable", message);
const conflict = (message: string) => new ProductError(409, "strategy_conflict", message);

function boundedText(value: unknown, max: number, message: string) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) throw invalid(message);
  return value.trim();
}

function boundedList(value: unknown, max: number, itemMax: number, message: string, allowEmpty = true) {
  if (!Array.isArray(value) || value.length > max || (!allowEmpty && !value.length)) throw invalid(message);
  return value.map(item => boundedText(item, itemMax, message));
}

function positive(value: unknown) {
  return typeof value === "number" && Number.isSafeInteger(value) && value >= 1 && value <= 1_000_000 ? value : undefined;
}

/** Reject unknown fields and unreadable values; never repair a proposal silently. */
export function normalizeProposal(value: unknown): Required<Pick<StrategyProposal, "baseRevision" | "route" | "rationale">> &
  { blockers: string[]; verification: StrategyVerification } {
  const proposal = value as Record<string, unknown> | null;
  if (!proposal || typeof proposal !== "object" || Array.isArray(proposal) ||
      Object.keys(proposal).some(key => !["baseRevision", "route", "rationale", "blockers", "verification"].includes(key))) {
    throw invalid("A strategy needs a base revision, route, rationale, blockers and verification.");
  }
  if (!Number.isSafeInteger(proposal.baseRevision) || (proposal.baseRevision as number) < 0) throw invalid("The base revision must be 0 or a published revision number.");
  if (!["sandbox", "development-target", "none"].includes(proposal.route as string)) throw invalid("The route must be sandbox, development-target or none.");
  const rationale = boundedText(proposal.rationale, 4000, "A strategy needs a rationale.");
  const blockers = proposal.blockers === undefined ? [] : boundedList(proposal.blockers, 20, 500, "Blockers must be short readable sentences.");
  const raw = (proposal.verification ?? {}) as Record<string, unknown>;
  if (!raw || typeof raw !== "object" || Array.isArray(raw) || Object.keys(raw).some(key => !["measures", "metrics", "load"].includes(key))) {
    throw invalid("Verification may contain only measures, metrics and load.");
  }
  const measures = raw.measures === undefined ? [] : boundedList(raw.measures, 20, 500, "Verification measures must be short readable sentences.");
  if (raw.metrics !== undefined && typeof raw.metrics !== "boolean") throw invalid("Metrics monitoring must be true or false.");
  const verification: StrategyVerification = { measures };
  if (raw.metrics === true) verification.metrics = true;
  if (raw.load !== undefined) {
    const load = raw.load as Record<string, unknown>;
    const concurrency = positive(load?.concurrency), durationSeconds = positive(load?.durationSeconds);
    if (!load || typeof load !== "object" || Array.isArray(load) || Object.keys(load).some(key => !["concurrency", "durationSeconds"].includes(key)) || !concurrency || !durationSeconds) {
      throw invalid("A load test needs a concurrency and a duration in seconds.");
    }
    verification.load = { concurrency, durationSeconds };
  }
  if (proposal.route === "none" && (!blockers.length || verification.metrics || verification.load)) {
    throw invalid("Without a viable route, name the blockers and plan no environment-bound verification.");
  }
  if (proposal.route !== "none" && !measures.length) throw invalid("Describe at least one verification measure.");
  return { baseRevision: proposal.baseRevision as number, route: proposal.route as StrategyRoute, rationale, blockers, verification };
}

export type StrategyFacts = {
  operational: boolean;
  /** The requester still reads and works in the project and still reads the work item's channel. */
  requesterWorks: boolean;
  roles: Map<string, { assignmentId: string; revision: number; ready: boolean }>;
  workspaceReady: boolean;
  /** The latest supplied revision of each initial artifact. `readable` covers the requester's access and an intact digest. */
  artifacts: Map<string, { revisionId: string; readable: boolean; payload: Record<string, unknown> }>;
  hasApprover: boolean;
  rejectedTargets: Set<string>;
  stagingTargetId?: string;
};

/** Read the current checked state a strategy may rely on. Every call reflects live grants and readiness. */
export async function readStrategyFacts(tx: ProductQuery, input: {
  projectId: string; workItemId: string; requesterId: string; business: BusinessContract; stagingTargetId?: string;
}): Promise<StrategyFacts> {
  const { projectId, workItemId, requesterId, business } = input;
  const [access] = await tx.unsafe<{ state: string }>(`select p.state from bp_work_items w
    join bp_projects p on p.id=w.project_id
    join bp_memberships m on m.project_id=p.id and m.user_id=w.requested_by
    join bp_conversations c on c.project_id=w.project_id and c.native_channel_id=w.native_channel_id
    join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=w.requested_by
    join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
    where w.project_id=$1 and w.id=$2 and w.requested_by=$3 and 'read'=any(m.permissions) and 'work'=any(m.permissions)
    for share of p,m,c,cm,ch`, [projectId, workItemId, requesterId]);
  const reports = await tx.unsafe<{ assignmentId: string; roleKey: string; botId: string; revision: number; status: string;
    evidence: { checks?: { id: string; passed: boolean }[] } | null }>(`
    select a.id as "assignmentId",a.role_key as "roleKey",a.native_bot_id as "botId",a.revision,
      case when r.assignment_revision=a.revision then r.status else 'Pending' end as status,
      case when r.assignment_revision=a.revision then r.evidence else '{}'::jsonb end as evidence
    from bp_assignments a left join bp_readiness r on r.project_id=a.project_id and r.assignment_id=a.id
    where a.project_id=$1 for share of a`, [projectId]);
  const roles = new Map<string, { assignmentId: string; revision: number; ready: boolean }>();
  for (const role of business.roles) {
    const report = reports.find(item => item.roleKey === role.id && item.botId === role.agentId);
    if (!report) continue;
    // Ready needs a Ready report whose mandatory checks all passed; a warning does not block.
    const checks = Array.isArray(report.evidence?.checks) ? report.evidence!.checks! : [];
    const ready = report.status === "Ready" && role.startupChecks.every(check => checks.some(item => item.id === check.id && item.passed === true));
    roles.set(role.id, { assignmentId: report.assignmentId, revision: report.revision, ready });
  }
  let workspaceReady = business.initialization.workspace.kind !== "vm";
  if (!workspaceReady) {
    const [vm] = await tx.unsafe<{ state: string }>("select state from bp_project_vms where project_id=$1 for share", [projectId]);
    workspaceReady = vm?.state === "Ready";
  }
  const rows = await tx.unsafe<{ type: string; revisionId: string; digest: string; payload: Record<string, unknown>; readable: boolean }>(`
    select a.type_key as type,r.id as "revisionId",r.digest,r.payload,(a.allowed_user_ids is null or $2=any(a.allowed_user_ids)) as readable
    from bp_artifacts a join bp_artifact_revisions r on r.project_id=a.project_id and r.artifact_id=a.id
    where a.project_id=$1 and a.id=a.type_key and a.status='supplied'
      and not exists (select 1 from bp_artifact_revisions newer where newer.project_id=r.project_id and newer.artifact_id=r.artifact_id
        and (newer.created_at,newer.id)>(r.created_at,r.id))
    for share of a,r`, [projectId, requesterId]);
  const artifacts = new Map(rows.map(row => [row.type, { revisionId: row.revisionId,
    readable: row.readable === true && !!row.payload && typeof row.payload === "object" && !Array.isArray(row.payload) && contentDigest(row.payload as JsonValue) === row.digest,
    payload: row.payload && typeof row.payload === "object" && !Array.isArray(row.payload) ? row.payload : {} }]));
  const [approver] = await tx.unsafe<{ found: boolean }>(`select exists (select 1 from bp_memberships m
    where m.project_id=$1 and 'read'=any(m.permissions) and 'approve'=any(m.permissions)) as found`, [projectId]);
  const rejected = await tx.unsafe<{ target: string }>(`select distinct p.target from bp_release_proposals p
    join bp_workflow_runs r on r.project_id=p.project_id and r.id=p.run_id
    where r.project_id=$1 and r.work_item_id=$2 and p.state='Rejected'`, [projectId, workItemId]);
  return { operational: access?.state === "Operational", requesterWorks: !!access, roles, workspaceReady, artifacts,
    hasApprover: approver?.found === true, rejectedTargets: new Set(rejected.map(row => row.target)),
    ...(input.stagingTargetId ? { stagingTargetId: input.stagingTargetId } : {}) };
}

const reason = (code: string, message: string): StrategyReason => ({ code, message });

function limitsOf(payload: Record<string, unknown>) {
  const limits = payload.limits as Record<string, unknown> | undefined;
  const concurrency = positive(limits?.maxConcurrency), durationSeconds = positive(limits?.maxDurationSeconds);
  return concurrency && durationSeconds ? { concurrency, durationSeconds } : undefined;
}

/**
 * Derive every phase's entry from the pinned plan, the chosen route and the current facts. An entry is
 * Eligible only when its route wants it and every prerequisite checks out now. `problems` lists the
 * phases the route needs but cannot run; a proposal with problems is refused, a recheck holds them.
 */
export function evaluateStrategy(input: { business: BusinessContract; workflow: BusinessWorkflow; runId: string; facts: StrategyFacts;
  route: StrategyRoute; verification: StrategyVerification }) {
  const { business, workflow, runId, facts, route, verification } = input;
  const initial = new Set([...business.initialization.requiredArtifacts, ...business.initialization.recommendedArtifacts]);
  const wantsLoad = verification.metrics === true || verification.load !== undefined;
  const entries: StrategyEntry[] = [], problems: { phase: string; reason: StrategyReason }[] = [];
  for (const phase of workflow.phases) {
    if (phase.terminal) continue;
    const action = business.actions.find(item => item.id === phase.action);
    const role = business.roles.find(item => item.id === action?.role);
    if (!action || !role) throw invalid(`The plan phase ${phase.id} has no known action or role.`);
    const environment = environmentOf(action.id);
    const assignment = facts.roles.get(role.id);
    const entry: StrategyEntry = { runId, phase: phase.id, assignmentId: assignment?.assignmentId ?? null, role: role.id, action: action.id, environment, state: "Held", reasons: [] };
    const wanted = environment === "none" || (route !== "none" && (environment === "sandbox" || (environment === "development-target" ? route === "development-target" : wantsLoad)));
    if (!wanted) {
      entry.reasons.push(route === "none" ? reason("no-viable-route", "No viable route is available for this work.")
        : environment === "development-target" ? reason("route-excludes-deployment", "This strategy builds and verifies in the project sandbox and does not deploy to a development target.")
          : reason("verification-excludes-load", "This strategy does not include metrics monitoring or load testing."));
      entries.push(entry);
      continue;
    }
    const failures: StrategyReason[] = [];
    if (!facts.operational) failures.push(reason("project-not-operational", "The project is not Operational."));
    if (!facts.requesterWorks) failures.push(reason("requester-access-lost", "The requester no longer has the access this work needs."));
    if (!assignment) failures.push(reason("assignment-missing", `The ${role.id} worker is not assigned.`));
    else if (!assignment.ready) failures.push(reason("role-not-ready", `The ${role.id} worker is not Ready.`));
    if ((environment === "sandbox" || environment === "test-environment") && !facts.workspaceReady) failures.push(reason("workspace-unavailable", "The project sandbox is unavailable."));
    for (const type of action.inputTypes.filter(item => initial.has(item))) {
      const artifact = facts.artifacts.get(type);
      const mayRead = roleMayReadArtifact(business.artifactTypes.find(item => item.id === type), role.id);
      if (!artifact || !artifact.readable || !mayRead) failures.push(reason("input-unavailable", `The ${type} input is not available to the ${role.id} worker.`));
    }
    if (environment === "development-target") {
      const url = facts.artifacts.get("release-target")?.payload.url;
      if (typeof url !== "string" || !url.trim()) failures.push(reason("target-unavailable", "No release target is recorded."));
      else {
        if (!facts.stagingTargetId) failures.push(reason("target-unconfigured", "No disposable development target is configured."));
        else if (url !== facts.stagingTargetId) failures.push(reason("target-ineligible", "The recorded release target is not the configured development target."));
        if (facts.rejectedTargets.has(url)) failures.push(reason("release-rejected", "An approver rejected a release to this target for this work."));
        entry.target = url;
      }
      if (!facts.hasApprover) failures.push(reason("approver-unavailable", "No project member can approve a release."));
    }
    if (environment === "test-environment" && verification.load) {
      const limits = limitsOf(facts.artifacts.get("test-environment")?.payload ?? {});
      if (!limits) failures.push(reason("limits-missing", "The test environment declares no load limits."));
      else if (verification.load.concurrency > limits.concurrency || verification.load.durationSeconds > limits.durationSeconds) {
        failures.push(reason("load-exceeds-limits", "The planned load exceeds the test environment limits."));
      }
    }
    entry.reasons = failures;
    entry.state = failures.length ? "Held" : "Eligible";
    for (const failure of failures) problems.push({ phase: phase.id, reason: failure });
    entries.push(entry);
  }
  return { entries, problems };
}

/** A proposal needs every wanted phase eligible and a plan that has the phases its verification needs. */
export function assertViable(input: Parameters<typeof evaluateStrategy>[0], problems: { phase: string; reason: StrategyReason }[]) {
  const { business, workflow, verification } = input;
  const wantsLoad = verification.metrics === true || verification.load !== undefined;
  const hasLoadPhase = workflow.phases.some(phase => !phase.terminal && business.actions.find(item => item.id === phase.action) &&
    environmentOf(phase.action as string) === "test-environment");
  if (wantsLoad && !hasLoadPhase) throw notViable("The selected workflow has no phase for metrics monitoring or load testing. Choose a plan that includes one.");
  if (input.route === "development-target" && !workflow.phases.some(phase => !phase.terminal && environmentOf(phase.action as string) === "development-target")) {
    throw notViable("The selected workflow has no deployment phase for a development target.");
  }
  if (problems.length) {
    const text = [...new Set(problems.map(item => `${item.phase}: ${item.reason.message}`))].slice(0, 8).join(" ");
    throw notViable(`This route cannot run now. ${text}`);
  }
}

/** The semantic inputs a strategy relied on. Equal snapshots mean nothing relevant changed. */
export function checkedSnapshot(business: BusinessContract, workflow: BusinessWorkflow, facts: StrategyFacts) {
  const actions = workflow.phases.filter(phase => !phase.terminal).map(phase => business.actions.find(item => item.id === phase.action)).filter(item => !!item);
  const initial = new Set([...business.initialization.requiredArtifacts, ...business.initialization.recommendedArtifacts]);
  const roles: Record<string, JsonValue> = {}, artifacts: Record<string, JsonValue> = {};
  for (const action of actions) {
    const assignment = facts.roles.get(action!.role);
    roles[action!.role] = { assignmentRevision: assignment?.revision ?? null, ready: assignment?.ready === true };
    const tracked = ["development-target", "test-environment"].includes(environmentOf(action!.id));
    for (const type of action!.inputTypes.filter(item => initial.has(item))) {
      const artifact = facts.artifacts.get(type);
      artifacts[type] = { readable: artifact?.readable === true, ...(tracked && artifact ? { revisionId: artifact.revisionId } : {}) };
    }
  }
  const usesTarget = actions.some(action => environmentOf(action!.id) === "development-target");
  const usesLoad = hasTestPhase(workflow) || business.workflows.some(hasTestPhase);
  for (const type of usesLoad ? ["metrics", "test-environment"] : []) {
    const artifact = facts.artifacts.get(type);
    artifacts[type] = { readable: artifact?.readable === true, ...(artifact ? { revisionId: artifact.revisionId } : {}) };
  }
  return { operational: facts.operational, requesterWorks: facts.requesterWorks, workspaceReady: facts.workspaceReady, roles, artifacts,
    ...(usesTarget ? { approver: facts.hasApprover, target: facts.stagingTargetId ?? null } : {}) } as Record<string, JsonValue>;
}

type RevisionRow = { revision: number; runId: string; successorOfRunId: string | null; planDigest: string; origin: "lead" | "system";
  route: StrategyRoute; rationale: string; blockers: string[]; verification: StrategyVerification; phases: StrategyEntry[]; checked: Record<string, JsonValue>;
  checkedDigest: string; proposalDigest: string };

const revisionColumns = `s.revision,s.run_id as "runId",s.successor_of_run_id as "successorOfRunId",s.plan_digest as "planDigest",s.origin,s.route,s.rationale,
  s.blockers,s.verification,s.phases,s.checked,s.checked_digest as "checkedDigest",s.proposal_digest as "proposalDigest"`;

/** Append a revision by compare-and-set on the head. The notice is created with it and published when a channel is readable. */
export async function publishStrategyRevision(tx: ProductQuery, input: {
  projectId: string; workItemId: string; runId: string; successorOfRunId?: string; planDigest: string; origin: "lead" | "system";
  expectedRevision: number; route: StrategyRoute; rationale: string; blockers: string[]; verification: StrategyVerification;
  entries: StrategyEntry[]; checked: Record<string, JsonValue>; lead?: { assignmentId: string; botId: string; runId: string };
}) {
  if (input.origin === "lead" && !input.lead) throw invalid("A Lead strategy needs the signed Lead turn.");
  const proposalDigest = contentDigest({ workItemId: input.workItemId, runId: input.runId, successorOfRunId: input.successorOfRunId ?? null, baseRevision: input.expectedRevision,
    origin: input.origin, route: input.route, rationale: input.rationale, blockers: input.blockers, verification: input.verification } as unknown as JsonValue);
  // Serialize authors on the work item, then publish only from the revision the author read.
  await tx.unsafe("select 1 from bp_work_items where project_id=$1 and id=$2 for update", [input.projectId, input.workItemId]);
  const [head] = await tx.unsafe<{ current: number }>("select current_revision as current from bp_work_strategies where project_id=$1 and work_item_id=$2 for update", [input.projectId, input.workItemId]);
  const current = head?.current ?? 0;
  if (current !== input.expectedRevision) {
    // The same proposal repeated after it succeeded returns the stored revision.
    const [next] = await tx.unsafe<{ proposalDigest: string }>(`select proposal_digest as "proposalDigest" from bp_work_strategy_revisions
      where project_id=$1 and work_item_id=$2 and revision=$3 and origin=$4`, [input.projectId, input.workItemId, input.expectedRevision + 1, input.origin]);
    if (next && next.proposalDigest === proposalDigest) return { revision: input.expectedRevision + 1, created: false as const, notice: await publishStrategyNotice(tx, input.projectId, input.workItemId, input.expectedRevision + 1) };
    throw conflict("The strategy changed after you read it. Read the current revision and propose again.");
  }
  const revision = current + 1;
  await tx.unsafe(`insert into bp_work_strategy_revisions(project_id,work_item_id,revision,superseded_revision,run_id,successor_of_run_id,plan_digest,origin,route,rationale,
      blockers,verification,phases,checked,checked_digest,proposal_digest,lead_assignment_id,lead_bot_id,lead_run_id)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11::text::jsonb,$12::text::jsonb,$13::text::jsonb,$14::text::jsonb,$15,$16,$17,$18,$19)`,
  [input.projectId, input.workItemId, revision, current ? current : null, input.runId, input.successorOfRunId ?? null, input.planDigest, input.origin, input.route, input.rationale,
    JSON.stringify(input.blockers), JSON.stringify(input.verification), JSON.stringify(input.entries), JSON.stringify(input.checked), contentDigest(input.checked as JsonValue),
    proposalDigest, input.lead?.assignmentId ?? null, input.lead?.botId ?? null, input.lead?.runId ?? null]);
  if (current) {
    const moved = await tx.unsafe("update bp_work_strategies set current_revision=$3,updated_at=now(),reviewed_at=now() where project_id=$1 and work_item_id=$2 and current_revision=$4 returning work_item_id",
      [input.projectId, input.workItemId, revision, current]);
    if (!moved.length) throw conflict("The strategy changed while it was being published.");
  } else {
    const created = await tx.unsafe("insert into bp_work_strategies(project_id,work_item_id,current_revision) values($1,$2,$3) on conflict do nothing returning work_item_id", [input.projectId, input.workItemId, revision]);
    if (!created.length) throw conflict("The strategy changed while it was being published.");
  }
  const notice = await publishStrategyNotice(tx, input.projectId, input.workItemId, revision);
  return { revision, created: true as const, notice };
}

export async function readCurrentStrategy(tx: ProductQuery, projectId: string, workItemId: string): Promise<RevisionRow | undefined> {
  const [row] = await tx.unsafe<RevisionRow>(`select ${revisionColumns} from bp_work_strategies h
    join bp_work_strategy_revisions s on (s.project_id,s.work_item_id,s.revision)=(h.project_id,h.work_item_id,h.current_revision)
    where h.project_id=$1 and h.work_item_id=$2 for share of h,s`, [projectId, workItemId]);
  return row;
}

/** Link a request or attempt to the revision it was admitted under. The link never moves. */
export async function linkStrategyRequest(tx: ProductQuery, projectId: string, workItemId: string, revision: number, requestId: string) {
  await tx.unsafe(`insert into bp_strategy_links(project_id,work_item_id,revision,link_key,kind,request_id)
    values($1,$2,$3,$4,'request',$5) on conflict do nothing`, [projectId, workItemId, revision, `request:${requestId}`, requestId]);
}

export async function linkStrategyAttempt(tx: ProductQuery, input: { projectId: string; workItemId: string; revision: number; runId: string; occurrenceId: string; attempt: number }) {
  await tx.unsafe(`insert into bp_strategy_links(project_id,work_item_id,revision,link_key,kind,run_id,occurrence_id,attempt)
    values($1,$2,$3,$4,'attempt',$5,$6,$7) on conflict do nothing`,
  [input.projectId, input.workItemId, input.revision, `attempt:${input.runId}:${input.occurrenceId}:${input.attempt}`, input.runId, input.occurrenceId, input.attempt]);
}

/** The revision a saved output was produced under, found through the attempt that produced it. */
export async function strategyForEvidence(tx: ProductQuery, projectId: string, evidenceRevisionId: string) {
  const [row] = await tx.unsafe<{ workItemId: string; revision: number }>(`select l.work_item_id as "workItemId",l.revision
    from bp_action_attempts a join bp_strategy_links l on l.project_id=a.project_id and l.kind='attempt'
      and (l.run_id,l.occurrence_id,l.attempt)=(a.run_id,a.occurrence_id,a.attempt)
    where a.project_id=$1 and a.output_revisions @> jsonb_build_array(jsonb_build_object('revisionId',$2::text))
    order by l.revision limit 1`, [projectId, evidenceRevisionId]);
  return row;
}

type RunContext = { workItemId: string; requesterId: string; runId: string; runState: string; plan: { workflow: BusinessWorkflow }; planDigest: string;
  definition: { business?: BusinessContract } };

async function readRunContext(tx: ProductQuery, projectId: string, runId: string): Promise<RunContext | undefined> {
  const [row] = await tx.unsafe<RunContext>(`select w.id as "workItemId",w.requested_by as "requesterId",r.id as "runId",r.state as "runState",r.plan,r.plan_digest as "planDigest",b.definition
    from bp_workflow_runs r join bp_work_items w on w.project_id=r.project_id and w.id=r.work_item_id
    join bp_projects p on p.id=r.project_id
    join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
    where r.project_id=$1 and r.id=$2 for share of r,w,p,b`, [projectId, runId]);
  return row;
}

export const configuredStagingTarget = () => process.env.STAGING_TARGET_ID?.trim() || undefined;

/**
 * Admit one phase only under the work item's current, eligible strategy revision. Without a strategy
 * the run has none to follow and the Lead request alone governs it. With one, the revision must govern
 * this run, its notice must be visible, the phase entry must be Eligible and still be eligible against
 * live grants and readiness. Anything else fails closed.
 */
export async function requireStrategyAdmission(tx: ProductQuery, input: { projectId: string; runId: string; phaseKey: string; assignmentId: string; actionKey: string },
  stagingTargetId = configuredStagingTarget()) {
  const [row] = await tx.unsafe<{ workItemId: string; revision: number; strategyRunId: string; route: StrategyRoute; verification: StrategyVerification;
    phases: StrategyEntry[]; noticeState: string | null }>(`select w.id as "workItemId",h.current_revision as revision,s.run_id as "strategyRunId",s.route,s.verification,s.phases,n.state as "noticeState"
    from bp_workflow_runs r join bp_work_items w on w.project_id=r.project_id and w.id=r.work_item_id
    join bp_work_strategies h on h.project_id=w.project_id and h.work_item_id=w.id
    join bp_work_strategy_revisions s on (s.project_id,s.work_item_id,s.revision)=(h.project_id,h.work_item_id,h.current_revision)
    left join bp_strategy_notices n on (n.project_id,n.work_item_id,n.revision)=(s.project_id,s.work_item_id,s.revision)
    where r.project_id=$1 and r.id=$2 for share of h,s`, [input.projectId, input.runId]);
  if (!row) return null;
  if (row.strategyRunId !== input.runId) throw new ProductError(409, "strategy_superseded", "This run's remaining work moved to a newer strategy.");
  if (row.noticeState !== "Published") throw new ProductError(409, "strategy_notice_pending", "The current strategy has not been explained in chat yet.");
  const entry = row.phases.find(item => item.phase === input.phaseKey && item.assignmentId === input.assignmentId && item.action === input.actionKey);
  if (!entry || entry.state !== "Eligible") throw new ProductError(409, "strategy_revision_required", "The current strategy does not make this action eligible.");
  const run = await readRunContext(tx, input.projectId, input.runId);
  const business = run?.definition.business;
  if (!run || !business) throw new ProductError(409, "strategy_ineligible", "The strategy cannot be verified.");
  const facts = await readStrategyFacts(tx, { projectId: input.projectId, workItemId: row.workItemId, requesterId: run.requesterId, business, ...(stagingTargetId ? { stagingTargetId } : {}) });
  const live = evaluateStrategy({ business, workflow: run.plan.workflow, runId: input.runId, facts, route: row.route, verification: row.verification }).entries
    .find(item => item.phase === input.phaseKey && item.action === input.actionKey);
  if (!live || live.state !== "Eligible" || live.assignmentId !== input.assignmentId || (entry.target !== undefined && live.target !== entry.target)) {
    throw new ProductError(409, "strategy_ineligible", "Access, readiness or the target changed. The strategy must be revised before this action starts.");
  }
  return { workItemId: row.workItemId, revision: row.revision };
}

/** A release step may continue only against the exact target its approved strategy phase was validated for. */
export async function requireReleaseRoute(tx: ProductQuery, input: { projectId: string; runId: string; phaseKey: string; target: string }) {
  const [row] = await tx.unsafe<{ strategyRunId: string; phases: StrategyEntry[]; noticeState: string | null }>(`select s.run_id as "strategyRunId",s.phases,n.state as "noticeState"
    from bp_workflow_runs r join bp_work_strategies h on h.project_id=r.project_id and h.work_item_id=r.work_item_id
    join bp_work_strategy_revisions s on (s.project_id,s.work_item_id,s.revision)=(h.project_id,h.work_item_id,h.current_revision)
    left join bp_strategy_notices n on (n.project_id,n.work_item_id,n.revision)=(s.project_id,s.work_item_id,s.revision)
    where r.project_id=$1 and r.id=$2 for share of h,s`, [input.projectId, input.runId]);
  if (!row) return;
  const entry = row.phases.find(item => item.phase === input.phaseKey && item.environment === "development-target");
  if (row.strategyRunId !== input.runId || row.noticeState !== "Published" || !entry || entry.state !== "Eligible" || entry.target !== input.target) {
    throw new ProductError(409, "release_evidence_unavailable", "The current strategy does not make this release to this target eligible.");
  }
}

/** Compare the checked inputs with the current revision. Material changes append a system revision that can only narrow. */
export async function reviewStrategy(tx: ProductQuery, projectId: string, workItemId: string, stagingTargetId = configuredStagingTarget()) {
  const head = await readCurrentStrategy(tx, projectId, workItemId);
  if (!head) return "skipped" as const;
  const run = await readRunContext(tx, projectId, head.runId);
  const business = run?.definition.business;
  if (!run || !business || !["Pending", "Running", "Blocked"].includes(run.runState)) return "skipped" as const;
  const facts = await readStrategyFacts(tx, { projectId, workItemId, requesterId: run.requesterId, business, ...(stagingTargetId ? { stagingTargetId } : {}) });
  const checked = checkedSnapshot(business, run.plan.workflow, facts);
  if (contentDigest(checked as JsonValue) === head.checkedDigest) return "unchanged" as const;
  const live = evaluateStrategy({ business, workflow: run.plan.workflow, runId: head.runId, facts, route: head.route, verification: head.verification }).entries;
  const reviewNeeded = new Set<string>();
  // A system revision never grants eligibility: an entry stays Eligible only if it was and still is.
  const entries = live.map<StrategyEntry>(entry => {
    const previous = head.phases.find(item => item.phase === entry.phase && item.action === entry.action);
    if (previous?.state === "Eligible" && entry.state === "Eligible") return { ...entry, ...(previous.target !== undefined ? { target: previous.target } : {}) };
    if (previous?.state === "Held" && entry.state === "Eligible" && !previous.reasons.every(item => ["route-excludes-deployment", "verification-excludes-load", "no-viable-route"].includes(item.code))) reviewNeeded.add("access-restored");
    return { ...entry, state: "Held", reasons: entry.reasons.length ? entry.reasons : previous?.reasons ?? [] };
  });
  const wasLoadReadable = (head.checked.artifacts as Record<string, { readable?: boolean }> | undefined)?.metrics?.readable === true &&
    (head.checked.artifacts as Record<string, { readable?: boolean }>)?.["test-environment"]?.readable === true;
  const loadNow = facts.artifacts.get("metrics")?.readable === true && facts.artifacts.get("test-environment")?.readable === true;
  const supportsLoad = hasTestPhase(run.plan.workflow) || business.workflows.some(hasTestPhase);
  if (supportsLoad && loadNow && !wasLoadReadable && head.verification.metrics !== true && !head.verification.load) reviewNeeded.add("metrics-available");
  const verification: StrategyVerification = { ...head.verification };
  delete verification.reviewNeeded;
  if (reviewNeeded.size) verification.reviewNeeded = [...reviewNeeded].sort();
  const held = entries.filter(entry => entry.state === "Held" && head.phases.find(item => item.phase === entry.phase)?.state === "Eligible");
  const rationale = held.length ? "Access, readiness or the release target changed, so the platform held the affected actions until the Team Lead revises the strategy."
    : reviewNeeded.size ? "Access to checked inputs changed. Planned work continues unchanged while the Team Lead reviews whether to revise the strategy."
      : "Checked inputs changed. No planned action is affected.";
  const blockers = held.flatMap(entry => entry.reasons.map(item => `${entry.phase}: ${item.message}`)).slice(0, 20);
  await publishStrategyRevision(tx, { projectId, workItemId, runId: head.runId, ...(head.successorOfRunId ? { successorOfRunId: head.successorOfRunId } : {}),
    planDigest: head.planDigest, origin: "system", expectedRevision: head.revision, route: head.route, rationale, blockers, verification, entries, checked });
  return "revised" as const;
}

/** Scheduler step: compare one active work item's checked inputs with its current revision. */
export async function dispatchStrategyReview(module: ProductModule) {
  return module.database.begin(async tx => {
    const [row] = await tx.unsafe<{ projectId: string; workItemId: string }>(`select h.project_id as "projectId",h.work_item_id as "workItemId"
      from bp_work_strategies h join bp_work_strategy_revisions s on (s.project_id,s.work_item_id,s.revision)=(h.project_id,h.work_item_id,h.current_revision)
      join bp_workflow_runs r on r.project_id=s.project_id and r.id=s.run_id
      join bp_projects p on p.id=h.project_id
      where r.state in ('Pending','Running','Blocked') and p.state='Operational' and h.reviewed_at <= now() - interval '30 seconds'
      order by h.reviewed_at,h.project_id,h.work_item_id limit 1 for update of h skip locked`);
    if (!row) return false;
    const result = await reviewStrategy(tx, row.projectId, row.workItemId);
    if (result !== "revised") await tx.unsafe("update bp_work_strategies set reviewed_at=now() where project_id=$1 and work_item_id=$2", [row.projectId, row.workItemId]);
    // Tell the Team Lead through the thread; the platform has already held what changed
    else await notifyLeadOfReview(tx, row.projectId, row.workItemId);
    return true;
  });
}

/**
 * Post a system entry addressed to TEAM_LEAD when a system revision held work or asks for a review. The entry is a
 * notice only: it grants nothing, and a blueprint without typed thread messages or a work item without a thread gets none.
 */
async function notifyLeadOfReview(tx: ProductQuery, projectId: string, workItemId: string) {
  const { acceptEntry, readEntryConfig } = await import("./thread-entries.js");
  const config = await readEntryConfig(tx, projectId);
  const head = await readCurrentStrategy(tx, projectId, workItemId);
  if (!config?.types.length || !head || !(head.blockers.length || head.verification.reviewNeeded?.length)) return;
  const [thread] = await tx.unsafe<{ threadId: string; leadAssignmentId: string }>(`select w.thread_id as "threadId",c.team_lead_assignment_id as "leadAssignmentId"
    from bp_team_lead_thread_work w
    join bp_team_lead_threads h on (h.project_id,h.id)=(w.project_id,w.thread_id)
    join bp_project_chats c on (c.project_id,c.native_channel_id)=(h.project_id,h.channel_id)
    where w.project_id=$1 and w.work_item_id=$2`, [projectId, workItemId]);
  if (!thread) return;
  const result = await acceptEntry(tx, config, {
    projectId, threadId: thread.threadId, author: { kind: "system" }, recipients: [{ kind: "bot", assignmentId: thread.leadAssignmentId }],
    idempotencyKey: createHash("sha256").update(JSON.stringify(["strategy-review", workItemId, head.revision])).digest("hex"),
    summary: `The platform revised the work strategy (revision ${head.revision}). ${head.rationale} Review whether the strategy needs to change.`,
  });
  if (!result.ok) throw new ProductError(409, "strategy_notice_failed", "The strategy review notice could not be recorded.");
}

/** What the Lead needs to revise: the current revision, live eligibility and why a review is due. */
export async function inspectStrategy(tx: ProductQuery, projectId: string, workItemId: string, stagingTargetId = configuredStagingTarget()) {
  const head = await readCurrentStrategy(tx, projectId, workItemId);
  if (!head) return { revision: 0 as const };
  const run = await readRunContext(tx, projectId, head.runId);
  const business = run?.definition.business;
  if (!run || !business) throw new ProductError(409, "strategy_ineligible", "The strategy cannot be verified.");
  const facts = await readStrategyFacts(tx, { projectId, workItemId, requesterId: run.requesterId, business, ...(stagingTargetId ? { stagingTargetId } : {}) });
  const live = evaluateStrategy({ business, workflow: run.plan.workflow, runId: head.runId, facts, route: head.route, verification: head.verification }).entries;
  return { revision: head.revision, runId: head.runId, route: head.route, origin: head.origin, rationale: head.rationale, blockers: head.blockers,
    verification: head.verification,
    phases: head.phases.map(entry => ({ phase: entry.phase, role: entry.role, environment: entry.environment, state: entry.state, reasons: entry.reasons.map(item => item.message),
      eligibleNow: live.find(item => item.phase === entry.phase)?.state === "Eligible" })) };
}

/** Effects that began for this run and were never confirmed. A successor must not repeat these actions. */
export async function requireNoUnreconciledEffects(tx: ProductQuery, projectId: string, runId: string, actionKeys: string[]) {
  const open = await unreconciledEffects(tx, projectId, runId);
  const repeated = open.filter(item => actionKeys.includes(item.actionKey));
  if (repeated.length) {
    throw new ProductError(409, "strategy_effect_unreconciled", `Reconcile the earlier ${[...new Set(repeated.map(item => item.actionKey))].join(", ")} effect before it can be replaced.`);
  }
}
