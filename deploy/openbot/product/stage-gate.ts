import { ProductError, type ProductQuery } from "./access.js";

/**
 * Stage eligibility. The server recomputes the stage mean from each participant's latest assessment and never trusts a
 * stored or bot-supplied value. The functions here work on plain facts so the rules can be tested without a database.
 */

export const STAGE_THRESHOLD = 8;

export type ParticipantState = "awaiting" | "scored" | "unavailable" | "removed" | "substituted";
export interface GateParticipant { role: string; slot: "minimum" | "added"; state: ParticipantState }
export interface GateAssessment { role: string; score: number; /** Higher is later. */ sequence: number }
export interface GateFinding { id: string; blocking: boolean; open: boolean }
export interface StageFacts {
  stage: string;
  round: number;
  minimumRoles: string[];
  participants: GateParticipant[];
  assessments: GateAssessment[];
  findings: GateFinding[];
  /** True when every required review has been requested and answered or explicitly declared unavailable. */
  reviewsComplete: boolean;
  acknowledgment: { entryId: string; round: number } | null;
  withdrawn: boolean;
}

export type Blocker =
  | "no-participants" | "missing-score" | "participant-unavailable" | "mean-below-threshold" | "blocking-finding"
  | "review-incomplete" | "withdrawn" | "no-acknowledgment" | "stale-acknowledgment";

/** The unrounded mean. A passing mean is sum >= 8 x count, so no rounding can move it across the threshold. */
export function stageMean(scores: number[]): { mean: number | null; passes: boolean } {
  if (!scores.length) return { mean: null, passes: false };
  const sum = scores.reduce((total, score) => total + score, 0);
  return { mean: sum / scores.length, passes: sum >= STAGE_THRESHOLD * scores.length };
}

export interface StageEvaluation {
  mean: number | null;
  meanPasses: boolean;
  scores: Record<string, number>;
  missing: string[];
  blockers: Blocker[];
  /** Everything except the user's acknowledgment holds, so the stage can be presented to the user. */
  readyForUser: boolean;
  advanced: boolean;
}

export function evaluateStage(facts: StageFacts): StageEvaluation {
  // Removed and substituted participants are outside the stage. An unavailable one still holds it until substituted.
  const counted = facts.participants.filter(p => p.state !== "removed" && p.state !== "substituted");
  const latest = new Map<string, GateAssessment>();
  for (const assessment of facts.assessments) {
    const current = latest.get(assessment.role);
    if (!current || assessment.sequence > current.sequence) latest.set(assessment.role, assessment);
  }
  const scored = counted.filter(p => p.state !== "unavailable" && latest.has(p.role));
  const missing = counted.filter(p => !scored.includes(p)).map(p => p.role);
  const blockers: Blocker[] = [];
  if (!counted.length) blockers.push("no-participants");
  if (counted.some(p => p.state === "unavailable")) blockers.push("participant-unavailable");
  if (missing.some(role => counted.find(p => p.role === role)!.state !== "unavailable")) blockers.push("missing-score");

  const complete = counted.length > 0 && missing.length === 0;
  const { mean, passes } = complete ? stageMean(scored.map(p => latest.get(p.role)!.score)) : { mean: null, passes: false };
  if (complete && !passes) blockers.push("mean-below-threshold");
  if (facts.findings.some(f => f.blocking && f.open)) blockers.push("blocking-finding");
  if (!facts.reviewsComplete) blockers.push("review-incomplete");
  if (facts.withdrawn) blockers.push("withdrawn");

  const readyForUser = blockers.length === 0;
  const ack = facts.acknowledgment;
  if (readyForUser && !ack) blockers.push("no-acknowledgment");
  if (readyForUser && ack && ack.round !== facts.round) blockers.push("stale-acknowledgment");
  return {
    mean, meanPasses: passes, scores: Object.fromEntries(scored.map(p => [p.role, latest.get(p.role)!.score])), missing,
    blockers, readyForUser, advanced: blockers.length === 0,
  };
}

export interface StageAdvance {
  stage: string;
  round: number;
  artifactId: string | null;
  artifactRevisionId: string | null;
  caseIds: string[];
  mean: number;
}

/** Messages for the system notice that names the unmet condition. */
const BLOCKER_TEXT: Record<Blocker, string> = {
  "no-participants": "No participants are set for this stage.",
  "missing-score": "A participant has not reported a score.",
  "participant-unavailable": "A participant is unavailable and has not been substituted.",
  "mean-below-threshold": "The mean confidence is below 8.",
  "blocking-finding": "A blocking finding is still open.",
  "review-incomplete": "A review does not cover the current revision.",
  withdrawn: "The request was withdrawn.",
  "no-acknowledgment": "The user has not acknowledged this round.",
  "stale-acknowledgment": "The acknowledgment belongs to an earlier round.",
};

/** Reads the facts of the open round of a stage from the projections. Nothing stored is a mean or an eligibility flag. */
export async function readStageFacts(tx: ProductQuery, thread: { projectId: string; threadId: string }, stage: string) {
  const key = [thread.projectId, thread.threadId, stage];
  const [round] = await tx.unsafe<{ round: number; artifactId: string | null; artifactRevisionId: string | null }>(
    `/*gate:round*/ select round,artifact_id as "artifactId",artifact_revision_id as "artifactRevisionId"
     from bp_stage_rounds where project_id=$1 and thread_id=$2 and stage=$3 and closed_at is null`, key);
  if (!round) return undefined;
  const at = [...key, round.round];
  const [participants, assessments, findings, acknowledgments, withdrawals, cases] = await Promise.all([
    tx.unsafe<{ role: string; slot: "minimum" | "added"; state: ParticipantState }>(
      `/*gate:participants*/ select role,slot_kind as slot,state from bp_stage_participants
       where project_id=$1 and thread_id=$2 and stage=$3 and round=$4`, at),
    tx.unsafe<{ role: string; score: number; sequence: string; revision: string | null }>(
      `/*gate:assessments*/ select a.role,a.score,row_number() over (order by a.created_at,a.entry_id)::text as sequence,
         a.artifact_revision_id as revision
       from bp_confidence_assessments a
       where a.project_id=$1 and a.thread_id=$2 and a.stage=$3 and a.round=$4`, at),
    tx.unsafe<{ id: string; blocking: boolean; open: boolean }>(
      `/*gate:findings*/ select f.entry_id as id,f.blocking,
         not exists (select 1 from bp_finding_events e where (e.project_id,e.thread_id,e.finding_entry_id)=(f.project_id,f.thread_id,f.entry_id)
           and e.kind='resolved'
           and not exists (select 1 from bp_finding_events r where (r.project_id,r.thread_id,r.finding_entry_id)=(f.project_id,f.thread_id,f.entry_id)
             and r.kind='reopened' and (r.created_at,r.entry_id)>(e.created_at,e.entry_id))) as open
       from bp_review_findings f where f.project_id=$1 and f.thread_id=$2 and f.stage=$3 and f.round=$4`, at),
    tx.unsafe<{ entryId: string; round: number }>(
      `/*gate:acknowledgment*/ select source_entry_id as "entryId",round from bp_stage_outcomes
       where project_id=$1 and thread_id=$2 and stage=$3 and round=$4 and action='acknowledge'
       order by created_at desc,source_entry_id desc limit 1`, at),
    tx.unsafe<{ one: number }>(`/*gate:withdrawn*/ select 1 as one from bp_thread_withdrawals where project_id=$1 and thread_id=$2`, key.slice(0, 2)),
    tx.unsafe<{ caseIds: string[] }>(
      `/*gate:cases*/ select coalesce(jsonb_agg(item.item_id order by item.item_id),'[]'::jsonb) as "caseIds"
       from bp_brief_items item join bp_brief_revisions b using(project_id,thread_id,revision)
       join bp_stage_rounds r on (r.project_id,r.thread_id,r.artifact_revision_id)=(b.project_id,b.thread_id,b.artifact_revision_id)
       where b.project_id=$1 and b.thread_id=$2 and r.stage='brief' and r.closed_at is null and item.kind='acceptance-case'`, key.slice(0, 2)),
  ]);
  const counted = new Set(participants.filter(p => p.state !== "removed" && p.state !== "substituted").map(p => p.role));
  // A review is incomplete when a participant's latest assessment covers another revision than the round's
  const latest = new Map<string, (typeof assessments)[number]>();
  for (const a of assessments) {
    const current = latest.get(a.role);
    if (!current || Number(a.sequence) > Number(current.sequence)) latest.set(a.role, a);
  }
  const reviewsComplete = !round.artifactRevisionId ||
    [...counted].every(role => !latest.has(role) || latest.get(role)!.revision === round.artifactRevisionId);
  const facts: StageFacts = {
    stage, round: round.round, minimumRoles: participants.filter(p => p.slot === "minimum").map(p => p.role), participants,
    assessments: assessments.map(a => ({ role: a.role, score: a.score, sequence: Number(a.sequence) })), findings, reviewsComplete,
    acknowledgment: acknowledgments[0] ? { entryId: acknowledgments[0].entryId, round: acknowledgments[0].round } : null,
    withdrawn: withdrawals.length > 0,
  };
  const caseIds = [...new Set(cases.flatMap(c => c.caseIds))];
  return { round, facts, caseIds };
}

/**
 * Requires the stage to have advanced. Returns the round, artifact revision and case IDs the next stage builds on, or
 * refuses with the unmet conditions. The caller posts the refusal as a system notice to TEAM_LEAD.
 */
export async function requireStageAdvanced(tx: ProductQuery, thread: { projectId: string; threadId: string }, stage: string): Promise<StageAdvance> {
  const read = await readStageFacts(tx, thread, stage);
  if (!read) throw new ProductError(409, "stage_not_open", `The ${stage} stage has no open review round.`);
  const evaluation = evaluateStage(read.facts);
  if (!evaluation.advanced) {
    throw new ProductError(409, "stage_not_advanced", `The ${stage} stage cannot advance: ${evaluation.blockers.map(b => BLOCKER_TEXT[b]).join(" ")}`);
  }
  return {
    stage, round: read.round.round, artifactId: read.round.artifactId, artifactRevisionId: read.round.artifactRevisionId,
    caseIds: read.caseIds, mean: evaluation.mean!,
  };
}
