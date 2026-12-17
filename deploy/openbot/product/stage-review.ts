import { ProductError, type ProductQuery } from "./access.js";
import { proposeParticipants } from "./stage-participants.js";
import { acceptScoreFrom } from "./user-decisions.js";

/**
 * Stage review projections and relayed-input authority, as pure functions. A projection plan lists the rows an entry
 * causes. The writer applies a plan in the transaction that stores the entry, so each row links back to its source entry,
 * and the same planner rebuilds every projection from the entry log.
 */

export type Stage = "brief" | "design" | "implementation" | "verification" | "release";

export interface ReviewEntry {
  entryId: string;
  type: string;
  author: { kind: "user"; userId: string } | { kind: "bot"; role: string; assignmentId: string } | { kind: "system" };
  payload: Record<string, unknown>;
}

/** A row to write. `item` names the table-level effect. Every row carries the entry it came from. */
export type ProjectionWrite =
  | { item: "participants-proposed"; stage: Stage; round: number; participants: unknown[]; sourceEntryId: string }
  | { item: "participants-changed"; stage: Stage; round: number; add: string[]; remove: string[]; reason: string; userId: string; sourceEntryId: string }
  | { item: "participant-unavailable"; stage: Stage; role: string; reason: string; sourceEntryId: string }
  | { item: "assessment"; stage: Stage; round: number; role: string; assignmentId: string; score: number; explanation: string; itemIds: string[];
      inputDigest: string; replacesEntryId: string | null; basis: string | null; sourceEntryId: string }
  | { item: "finding"; stage: Stage; round: number; reporterRole: string; itemId: string; reason: string; requestedChange: string; ownerRole: string;
      blocking: boolean; againstStage: Stage | null; sourceEntryId: string }
  | { item: "finding-event"; kind: "answered" | "resolved"; findingEntryId: string; actor: { kind: "user" | "bot"; ref: string };
      evidence: unknown[] | null; revisionId: string | null; revisionArtifactId?: string | null; decisionEntryId: string | null; sourceEntryId: string }
  | { item: "settled-decision"; stage: Stage | null; scope: string; decision: string; affectedRoles: string[]; userId: string; sourceEntryId: string;
      questionEntryId?: string; subjectEntryId?: string }
  | { item: "risk-note"; decisionEntryId: string; role: string; note: string; sourceEntryId: string }
  | { item: "outcome"; action: "acknowledge" | "reject"; stage: Stage; round: number; userId: string; direction: string | null; sourceEntryId: string }
  | { item: "round-opened"; stage: Stage; round: number; direction: string | null; sourceEntryId: string }
  | { item: "round-closed"; stage: Stage; round: number; sourceEntryId: string }
  | { item: "withdrawal"; userId: string; sourceEntryId: string }
  | { item: "phase-assignment"; stage: Stage; phase: string; responsibleRole: string; assigningRole: string; sourceEntryId: string };

export type PlanRefusal = { error: "user-only" | "bot-only" | "payload-invalid" };
export type Plan = { writes: ProjectionWrite[] } | PlanRefusal;

/** The latest assessment entry for each stage, round and role, so a replacing assessment names the one it replaces. */
export interface ProjectionContext { latestAssessment: Map<string, string> }
export const emptyContext = (): ProjectionContext => ({ latestAssessment: new Map() });

const text = (value: unknown) => (typeof value === "string" ? value : "");
const strings = (value: unknown) => (Array.isArray(value) ? value.filter((item): item is string => typeof item === "string") : []);
const integer = (value: unknown) => (typeof value === "number" && Number.isInteger(value) ? value : 0);
const assessmentKey = (stage: string, round: number, role: string) => `${stage}:${round}:${role}`;

/** Plans the rows one entry causes. Types that have no projection yet produce an empty plan. */
export function planProjection(entry: ReviewEntry, context: ProjectionContext): Plan {
  const { payload, entryId: sourceEntryId, author } = entry;
  const stage = payload.stage as Stage;
  const round = integer(payload.round);
  const user = author.kind === "user" ? author.userId : null;
  const bot = author.kind === "bot" ? author : null;
  const writes = (...items: ProjectionWrite[]): Plan => ({ writes: items });

  switch (entry.type) {
    case "participant-proposal":
      return bot ? writes({ item: "round-opened", stage, round, direction: null, sourceEntryId },
        { item: "participants-proposed", stage, round, participants: Array.isArray(payload.participants) ? payload.participants : [], sourceEntryId }) : { error: "bot-only" };
    case "participant-change":
      return user ? writes({ item: "participants-changed", stage, round, add: strings(payload.add), remove: strings(payload.remove), reason: text(payload.reason), userId: user, sourceEntryId }) : { error: "user-only" };
    case "unavailable-declaration":
      return bot ? writes({ item: "participant-unavailable", stage, role: bot.role, reason: text(payload.reason), sourceEntryId }) : { error: "bot-only" };
    case "confidence-assessment": {
      // The user and the system never score
      if (!bot || !acceptScoreFrom(author).ok) return { error: "bot-only" };
      const key = assessmentKey(stage, round, bot.role);
      const replaces = context.latestAssessment.get(key) ?? null;
      const basis = text(payload.basis) || null;
      if (replaces && !basis) return { error: "payload-invalid" };
      context.latestAssessment.set(key, sourceEntryId);
      return writes({ item: "assessment", stage, round, role: bot.role, assignmentId: bot.assignmentId, score: integer(payload.score), explanation: text(payload.explanation),
        itemIds: strings(payload.items), inputDigest: text(payload.inputDigest), replacesEntryId: replaces, basis: replaces ? basis : null, sourceEntryId });
    }
    case "review-finding":
      return bot ? writes({ item: "finding", stage, round, reporterRole: bot.role, itemId: text(payload.item), reason: text(payload.reason), requestedChange: text(payload.requestedChange),
        ownerRole: text(payload.owner), blocking: payload.blocking === true, againstStage: (text(payload.againstStage) || null) as Stage | null, sourceEntryId }) : { error: "bot-only" };
    case "finding-answer": {
      const actor = bot ? { kind: "bot" as const, ref: bot.assignmentId } : user ? { kind: "user" as const, ref: user } : null;
      if (!actor) return { error: "payload-invalid" };
      const evidence = Array.isArray(payload.evidence) ? payload.evidence : null;
      const revision = payload.revision && typeof payload.revision === "object" ? payload.revision as Record<string, unknown> : null;
      const revisionId = text(revision?.revisionId ?? payload.revision) || null;
      const decisionEntryId = text(payload.decisionEntryId) || null;
      // Only evidence, a revision, or a user decision resolves a finding. An answer alone leaves it open.
      const resolves = Boolean(evidence?.length || revisionId || decisionEntryId);
      return writes({ item: "finding-event", kind: resolves ? "resolved" : "answered", findingEntryId: text(payload.findingEntryId), actor, evidence, revisionId,
        ...(revision ? { revisionArtifactId: text(revision.artifactId) || null } : {}), decisionEntryId, sourceEntryId });
    }
    case "user-decision":
      return user ? writes({ item: "settled-decision", stage: (text(payload.stage) || null) as Stage | null, scope: text(payload.scope), decision: text(payload.decision),
        affectedRoles: strings(payload.affectedRoles), userId: user, sourceEntryId,
        ...(text(payload.questionEntryId) ? { questionEntryId: text(payload.questionEntryId) } : {}),
        ...(text(payload.subjectEntryId) ? { subjectEntryId: text(payload.subjectEntryId) } : {}) }) : { error: "user-only" };
    case "risk-note":
      return bot ? writes({ item: "risk-note", decisionEntryId: text(payload.decisionEntryId), role: bot.role, note: text(payload.note), sourceEntryId }) : { error: "bot-only" };
    case "stage-acknowledgment":
      return user ? writes({ item: "outcome", action: "acknowledge", stage, round, userId: user, direction: null, sourceEntryId }) : { error: "user-only" };
    case "stage-rejection": {
      if (!user) return { error: "user-only" };
      const direction = text(payload.direction);
      if (!direction.trim()) return { error: "payload-invalid" };
      // A rejection closes the round and opens the next. Earlier scores stop counting.
      return writes({ item: "outcome", action: "reject", stage, round, userId: user, direction, sourceEntryId },
        { item: "round-closed", stage, round, sourceEntryId }, { item: "round-opened", stage, round: round + 1, direction, sourceEntryId });
    }
    case "withdrawal":
      return user ? writes({ item: "withdrawal", userId: user, sourceEntryId }) : { error: "user-only" };
    case "phase-assignment":
      return author.kind === "system" ? { error: "bot-only" } : writes({ item: "phase-assignment", stage, phase: text(payload.phase), responsibleRole: text(payload.role),
        assigningRole: bot ? bot.role : "user", sourceEntryId });
    default:
      return { writes: [] };
  }
}

/** Rebuilds every projection from the entry log, in order. An entry the planner refuses contributes nothing. */
export function rebuildProjections(entries: ReviewEntry[]): ProjectionWrite[] {
  const context = emptyContext();
  return entries.flatMap(entry => {
    const plan = planProjection(entry, context);
    return "writes" in plan ? plan.writes : [];
  });
}

export type SourceType = "user-instruction" | "confirmed-decision" | "authorized-evidence" | "direct-report-guidance";
export const SOURCE_TYPES: readonly SourceType[] = ["user-instruction", "confirmed-decision", "authorized-evidence", "direct-report-guidance"];

export interface HandoffInput {
  sender: string;
  recipient: string;
  sourceType: string;
  sourceReference: string;
  teamLeadRole: string;
  /** The roles the blueprint declares as direct reports of the sender. */
  directReports: string[];
  /** Entry ids in the thread and evidence ids the project authorizes. */
  threadEntryIds: ReadonlySet<string>;
  authorizedEvidenceIds: ReadonlySet<string>;
  settledDecisionIds: ReadonlySet<string>;
}
export type HandoffRefusal = "unknown-source-type" | "reference-unresolved" | "guidance-not-authorized";

/**
 * Relayed input is accepted when it names a known source type and a reference that resolves. Direct-report guidance is
 * accepted only from TEAM_LEAD to a role its reporting line declares. Any other role relays an attributed handoff.
 */
export function checkHandoff(input: HandoffInput): { ok: true } | { ok: false; error: HandoffRefusal } {
  if (!(SOURCE_TYPES as readonly string[]).includes(input.sourceType)) return { ok: false, error: "unknown-source-type" };
  const known = {
    "user-instruction": input.threadEntryIds,
    "direct-report-guidance": input.threadEntryIds,
    "confirmed-decision": input.settledDecisionIds,
    "authorized-evidence": input.authorizedEvidenceIds,
  }[input.sourceType as SourceType];
  if (!known.has(input.sourceReference)) return { ok: false, error: "reference-unresolved" };
  if (input.sourceType === "direct-report-guidance" && !(input.sender === input.teamLeadRole && input.directReports.includes(input.recipient))) {
    return { ok: false, error: "guidance-not-authorized" };
  }
  return { ok: true };
}

export interface ApplyOptions {
  /** Roles every review of a stage needs, from the blueprint. */
  minimumRoles: (stage: Stage) => string[];
  /** Roles the project can assign. */
  roster: string[];
  assessedWork?: { artifactId: string; revisionId: string };
  assessmentBasisDigest?: string;
}

const refuse = (code: string, message: string) => new ProductError(422, code, message);
const json = (value: unknown) => JSON.stringify(value ?? null);
const OPEN_ROUND = `select round from bp_stage_rounds where project_id=$1 and thread_id=$2 and stage=$3 and closed_at is null`;

/**
 * Writes a plan in the caller's transaction, so each row commits with the entry that causes it. Every insert keys on the
 * source entry, so applying the same plan twice changes nothing.
 */
export async function applyProjection(tx: ProductQuery, thread: { projectId: string; threadId: string }, writes: ProjectionWrite[], options: ApplyOptions): Promise<void> {
  const at = [thread.projectId, thread.threadId];
  for (const write of writes) {
    switch (write.item) {
      case "round-opened":
        await tx.unsafe(`/*review:round-opened*/ insert into bp_stage_rounds(project_id,thread_id,stage,round,direction,source_entry_id)
          values ($1,$2,$3,$4,$5,$6) on conflict (project_id,thread_id,stage,round) do nothing`, [...at, write.stage, write.round, write.direction, write.sourceEntryId]);
        // A revised round is scored by the same participants, so each earlier participant who is still in the stage awaits a new score
        if (write.round > 1) {
          await tx.unsafe(`/*review:participants-carried*/ insert into bp_stage_participants(project_id,thread_id,stage,round,role,slot_kind,reason,proposal_entry_id)
            select project_id,thread_id,stage,$4::integer,role,slot_kind,reason,$5 from bp_stage_participants
            where project_id=$1 and thread_id=$2 and stage=$3 and round=$4::integer-1 and state not in ('removed','substituted')
            on conflict (project_id,thread_id,stage,round,role) do nothing`, [...at, write.stage, write.round, write.sourceEntryId]);
        }
        break;
      case "round-closed":
        await tx.unsafe(`/*review:round-closed*/ update bp_stage_rounds set closed_at=clock_timestamp(),closed_by_entry_id=$5
          where project_id=$1 and thread_id=$2 and stage=$3 and round=$4 and closed_at is null`, [...at, write.stage, write.round, write.sourceEntryId]);
        break;
      case "participants-proposed": {
        const proposal = write.participants.filter((item): item is { role: string; reason: string } =>
          typeof item === "object" && item !== null && typeof (item as { role?: unknown }).role === "string" && typeof (item as { reason?: unknown }).reason === "string");
        const merged = proposeParticipants({ minimumRoles: options.minimumRoles(write.stage), proposal, roster: options.roster });
        if (merged.error) throw refuse("invalid_participants", merged.error === "unknown-role" ? "A proposed role is not on this project." : "Each added participant needs a reason.");
        for (const participant of merged.participants) {
          await tx.unsafe(`/*review:participant-add*/ insert into bp_stage_participants(project_id,thread_id,stage,round,role,slot_kind,reason,proposal_entry_id)
            values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict (project_id,thread_id,stage,round,role) do nothing`,
          [...at, write.stage, write.round, participant.role, participant.slot, participant.reason, write.sourceEntryId]);
        }
        break;
      }
      case "participants-changed": {
        if (!write.reason.trim()) throw refuse("reason_required", "A change to the participants needs a reason.");
        if ([...write.add, ...write.remove].some(role => !options.roster.includes(role))) throw refuse("invalid_participants", "A named role is not on this project.");
        // A role that is added while an unavailable minimum participant is removed takes that participant's slot
        const substitutes: string[] = [], replacedRoles: string[] = [];
        if (write.remove.length && write.add.length) {
          const unavailable = await tx.unsafe<{ role: string }>(`/*review:participant-unavailable-read*/ select role from bp_stage_participants
            where project_id=$1 and thread_id=$2 and stage=$3 and round=$4 and role in(select jsonb_array_elements_text($5::text::jsonb)) and slot_kind='minimum' and state='unavailable' order by role`,
          [...at, write.stage, write.round, json(write.remove)]);
          if (unavailable.length > write.add.length) throw refuse("minimum_participant", "Name a qualified role to take the place of each unavailable fixed participant.");
          for (const [index, { role }] of unavailable.entries()) {
            const substitute = write.add[index];
            // The replaced slot records who took it over, and the substitute takes a fresh minimum slot
            await tx.unsafe(`/*review:participant-substitute*/ update bp_stage_participants
              set state='substituted',substitutes_role=$5,change_reason=$6,changed_by_kind='user',changed_by_ref=$7,change_entry_id=$8,updated_at=clock_timestamp()
              where project_id=$1 and thread_id=$2 and stage=$3 and round=$4 and role=$9`, [...at, write.stage, write.round, substitute, write.reason.trim(), write.userId, write.sourceEntryId, role]);
            await tx.unsafe(`/*review:participant-substitute-add*/ insert into bp_stage_participants(project_id,thread_id,stage,round,role,slot_kind,reason,proposal_entry_id)
              values ($1,$2,$3,$4,$5,'minimum',$6,$7) on conflict (project_id,thread_id,stage,round,role) do nothing`,
            [...at, write.stage, write.round, substitute, write.reason.trim(), write.sourceEntryId]);
            substitutes.push(substitute);
            replacedRoles.push(role);
          }
        }
        const removing = write.remove.filter(role => !replacedRoles.includes(role));
        if (removing.length) {
          const removed = await tx.unsafe<{ role: string }>(`/*review:participant-remove*/ update bp_stage_participants
            set state='removed',change_reason=$6,changed_by_kind='user',changed_by_ref=$7,change_entry_id=$8,updated_at=clock_timestamp()
            where project_id=$1 and thread_id=$2 and stage=$3 and round=$4 and role in(select jsonb_array_elements_text($5::text::jsonb)) and slot_kind='added' and state<>'removed'
            returning role`, [...at, write.stage, write.round, json(removing), write.reason.trim(), write.userId, write.sourceEntryId]);
          // A minimum participant is substituted, never removed
          if (removed.length !== new Set(removing).size) throw refuse("minimum_participant", "A fixed participant cannot be removed. Substitute it instead.");
        }
        for (const role of write.add.filter(role => !substitutes.includes(role))) {
          await tx.unsafe(`/*review:participant-readd*/ insert into bp_stage_participants(project_id,thread_id,stage,round,role,slot_kind,reason,proposal_entry_id,changed_by_kind,changed_by_ref,change_entry_id)
            values ($1,$2,$3,$4,$5,'added',$6,$7,'user',$8,$7)
            on conflict (project_id,thread_id,stage,round,role) do update
              set state='awaiting',change_reason=null,reason=excluded.reason,changed_by_kind='user',changed_by_ref=excluded.changed_by_ref,change_entry_id=excluded.change_entry_id,updated_at=clock_timestamp()
              where bp_stage_participants.state='removed'`, [...at, write.stage, write.round, role, write.reason.trim(), write.sourceEntryId, write.userId]);
        }
        break;
      }
      case "participant-unavailable":
        await tx.unsafe(`/*review:participant-unavailable*/ update bp_stage_participants
          set state='unavailable',change_reason=$5,changed_by_kind='bot',changed_by_ref=$4,change_entry_id=$6,updated_at=clock_timestamp()
          where project_id=$1 and thread_id=$2 and stage=$3 and role=$4 and state in ('awaiting','scored')
            and round=(${OPEN_ROUND})`, [...at, write.stage, write.role, write.reason.trim() || "Declared unavailable.", write.sourceEntryId]);
        break;
      case "assessment":
        await tx.unsafe(`/*review:assessment*/ insert into bp_confidence_assessments(project_id,thread_id,entry_id,stage,round,author_assignment_id,role,score,explanation,item_ids,input_digest,replaces_entry_id,basis,artifact_id,artifact_revision_id)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10::text::jsonb,$11,$12,$13,$14,$15) on conflict (project_id,thread_id,entry_id) do nothing`,
        [...at, write.sourceEntryId, write.stage, write.round, write.assignmentId, write.role, write.score, write.explanation, json(write.itemIds),
          options.assessmentBasisDigest ?? write.inputDigest, write.replacesEntryId, write.basis,
          options.assessedWork?.artifactId ?? null, options.assessedWork?.revisionId ?? null]);
        await tx.unsafe(`/*review:participant-scored*/ update bp_stage_participants set state='scored',updated_at=clock_timestamp()
          where project_id=$1 and thread_id=$2 and stage=$3 and round=$4 and role=$5 and state='awaiting'`, [...at, write.stage, write.round, write.role]);
        break;
      case "finding":
        await tx.unsafe(`/*review:finding*/ insert into bp_review_findings(project_id,thread_id,entry_id,stage,round,reporter_role,item_id,against_stage,reason,requested_change,owner_role,blocking)
          values ($1,$2,$3,$4,$5,$6,$7,$8,$9,$10,$11,$12) on conflict (project_id,thread_id,entry_id) do nothing`,
        [...at, write.sourceEntryId, write.stage, write.round, write.reporterRole, write.itemId, write.againstStage, write.reason, write.requestedChange, write.ownerRole, write.blocking]);
        await tx.unsafe(`/*review:finding-raised*/ insert into bp_finding_events(project_id,thread_id,finding_entry_id,entry_id,kind,actor_kind,actor_ref)
          values ($1,$2,$3,$3,'raised','bot',$4) on conflict do nothing`, [...at, write.sourceEntryId, write.reporterRole]);
        break;
      case "finding-event":
        await tx.unsafe(`/*review:finding-event*/ insert into bp_finding_events(project_id,thread_id,finding_entry_id,entry_id,kind,actor_kind,actor_ref,evidence,revision_id,decision_entry_id,revision_artifact_id)
          values ($1,$2,$3,$4,$5,$6,$7,$8::text::jsonb,$9,$10,$11) on conflict do nothing`,
        [...at, write.findingEntryId, write.sourceEntryId, write.kind, write.actor.kind, write.actor.ref, write.evidence ? json(write.evidence) : null,
          write.revisionId, write.decisionEntryId, write.revisionArtifactId ?? null]);
        break;
      case "settled-decision":
        await tx.unsafe(`/*review:settled-decision*/ insert into bp_settled_decisions(project_id,thread_id,entry_id,stage,scope,decision,affected_roles,decided_by,linked_findings,subject_entry_id)
          values ($1,$2,$3,$4,$5,$6,$7::text::jsonb,$8,coalesce((
            select jsonb_build_array(finding_entry_id) from bp_blocking_questions where project_id=$1 and thread_id=$2 and source_entry_id=$9
          ),'[]'::jsonb),$10) on conflict (project_id,thread_id,entry_id) do nothing`,
        [...at, write.sourceEntryId, write.stage, write.scope, write.decision, json(write.affectedRoles), write.userId,
          write.questionEntryId ?? null, write.subjectEntryId ?? null]);
        break;
      case "risk-note": {
        // One note per role and decision, from an affected role
        const noted = await tx.unsafe<{ role: string }>(`/*review:risk-note*/ insert into bp_risk_notes(project_id,thread_id,decision_entry_id,role,note,source_entry_id)
          select $1,$2,d.entry_id,$4,$5,$6 from bp_settled_decisions d
          where d.project_id=$1 and d.thread_id=$2 and d.entry_id=$3 and d.affected_roles ? $4
          on conflict do nothing returning role`, [...at, write.decisionEntryId, write.role, write.note, write.sourceEntryId]);
        if (!noted.length) throw refuse("risk_note_refused", "A role leaves one risk note on a decision that affects it.");
        break;
      }
      case "outcome":
        await tx.unsafe(`/*review:outcome*/ insert into bp_stage_outcomes(project_id,thread_id,stage,round,user_id,action,direction,source_entry_id)
          values ($1,$2,$3,$4,$5,$6,$7,$8) on conflict do nothing`, [...at, write.stage, write.round, write.userId, write.action, write.direction, write.sourceEntryId]);
        break;
      case "withdrawal":
        await tx.unsafe(`/*review:withdrawal*/ insert into bp_thread_withdrawals(project_id,thread_id,user_id,source_entry_id)
          values ($1,$2,$3,$4) on conflict do nothing`, [...at, write.userId, write.sourceEntryId]);
        break;
      case "phase-assignment":
        await tx.unsafe(`/*review:phase-assignment*/ insert into bp_phase_assignments(project_id,thread_id,assignment_key,stage,round,assigning_role,responsible_role,phase,artifact_id,artifact_revision_id,source_entry_id)
          select $1,$2,$7,$3,r.round,$4,$5,$6,r.artifact_id,r.artifact_revision_id,$7 from bp_stage_rounds r
          where r.project_id=$1 and r.thread_id=$2 and r.stage=$3 and r.closed_at is null on conflict do nothing`,
        [...at, write.stage, write.assigningRole, write.responsibleRole, write.phase, write.sourceEntryId]);
        break;
    }
  }
}
