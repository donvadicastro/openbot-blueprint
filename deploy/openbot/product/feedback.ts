import { createHash, randomUUID } from "node:crypto";
import { ProductError, requireProject, type ProductActor, type ProductQuery } from "./access.js";
import type { ProductModule } from "./module.js";
import { contentDigest } from "./store.js";
import { changeBotMemory, loadBotMemory, migrateBotMemory, validateMemoryText } from "./bot-memory.js";

type Source = { conversationId: string; messageId: string };
type Memory = { id: string; revision: number; guidance: string; source?: Source; authorId?: string; createdAt?: string;
  applicability?: string | null; kind?: string; conflicted?: boolean };
export type ProposalInput = { targetKind: "rule" | "skill"; targetKey: string; change: string; baseRevision?: number };
type GuidanceInput = {
  guidance: string; source: Source; entryId?: string; expectedRevision?: number;
  conflict?: boolean; resolveConflictId?: string; applicability?: string; proposal?: ProposalInput;
};
export type FeedbackTranscript = (threadId: string, userId: string, messageId: string) => Promise<boolean>;

const pendingConflict = new ProductError(409, "guidance_conflict_pending",
  "This feedback needs a clarification from a new message before it can change.");

/** Equivalent feedback differs only in case, spacing and trailing punctuation. */
export function normalizeGuidance(text: string) {
  return text.trim().replace(/\s+/g, " ").toLowerCase().replace(/[.!;\s]+$/, "");
}
const normalizedColumn = `rtrim(lower(regexp_replace(btrim(r.guidance),'\\s+',' ','g')),'.!; ')`;

/** Read the current guidance of one assignment for a person, limited to origins that person can read. A bot never reads
 * its own memory here: it uses loadBotMemory. An unresolved conflict does not remove the previously valid guidance; it is flagged instead. */
export async function readGuidance(tx: ProductQuery, actor: ProductActor, projectId: string, assignmentId: string): Promise<Memory[]> {
  return tx.unsafe<Memory>(`select r.entry_id as id,r.revision,r.guidance,r.feedback_source as source,
    r.author_id as "authorId",r.created_at as "createdAt",r.applicability,r.kind,
    exists (select 1 from bp_memory_conflicts x where x.project_id=e.project_id
      and x.assignment_id=e.assignment_id and x.entry_id=e.id and x.state='Pending') as conflicted from bp_memory_entries e
    join bp_memory_revisions r on (r.project_id,r.assignment_id,r.entry_id,r.revision) = (e.project_id,e.assignment_id,e.id,e.current_revision)
    join bp_conversations c on c.project_id=e.project_id and c.native_channel_id=r.feedback_source->>'conversationId'
    join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=$3
    join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
    where e.project_id=$1 and e.assignment_id=$2 and r.change_kind<>'removed'
    order by r.created_at,r.entry_id`, [projectId, assignmentId, actor.id]);
}

/** Read the ambiguous feedback an assignment is waiting on. */
export async function readGuidanceConflicts(tx: ProductQuery, actor: ProductActor, projectId: string, assignmentId: string) {
  return tx.unsafe<{ id: string; entryId: string; baseRevision: number; current: string; proposed: string; createdAt: string }>(`
    select x.id,x.entry_id as "entryId",x.base_revision as "baseRevision",r.guidance as current,
      x.proposed_guidance as proposed,x.created_at as "createdAt"
    from bp_memory_conflicts x
    join bp_memory_revisions r on (r.project_id,r.assignment_id,r.entry_id,r.revision)
      = (x.project_id,x.assignment_id,x.entry_id,x.base_revision)
    join bp_conversations c on c.project_id=x.project_id and c.native_channel_id=x.feedback_source->>'conversationId'
    join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=$3
    join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
    where x.project_id=$1 and x.assignment_id=$2 and x.state='Pending'
    order by x.created_at,x.id for share of x`, [projectId, assignmentId, actor.id]);
}

function validProposal(value: unknown): value is ProposalInput {
  if (!value || typeof value !== "object" || Array.isArray(value)) return false;
  const item = value as Record<string, unknown>;
  return Object.keys(item).every(key => ["targetKind", "targetKey", "change", "baseRevision"].includes(key)) &&
    (item.targetKind === "rule" || item.targetKind === "skill") &&
    typeof item.targetKey === "string" && /^[a-z0-9][a-z0-9._-]{0,99}$/.test(item.targetKey) &&
    typeof item.change === "string" && !!item.change.trim() && item.change.length <= 4000 && !item.change.includes("\0") &&
    (item.baseRevision === undefined || (Number.isInteger(item.baseRevision) && (item.baseRevision as number) >= 0));
}

async function appendRevision(tx: ProductQuery, v: { projectId: string; assignmentId: string; entryId: string; revision: number; guidance: string;
  source: Source; authorId: string; applicability?: string | null; kind?: "feedback" | "decision"; decisionId?: string | null; supersedes?: number | null }) {
  await tx.unsafe(`insert into bp_memory_revisions(project_id,assignment_id,entry_id,revision,guidance,feedback_source,author_id,applicability,kind,decision_id,supersedes_revision)
    values ($1,$2,$3,$4,$5,$6::text::jsonb,$7,$8,$9,$10,$11)`, [v.projectId, v.assignmentId, v.entryId, v.revision, v.guidance.trim(), JSON.stringify(v.source),
    v.authorId, v.applicability ?? null, v.kind ?? "feedback", v.decisionId ?? null, v.supersedes ?? null]);
}

/** Find a current entry with equivalent text and condition among origins the actor can still read. */
async function findEquivalent(tx: ProductQuery, actorId: string, projectId: string, assignmentId: string, guidance: string, applicability: string | null) {
  const [row] = await tx.unsafe<{ id: string; revision: number }>(`select e.id,e.current_revision as revision from bp_memory_entries e
    join bp_memory_revisions r on (r.project_id,r.assignment_id,r.entry_id,r.revision) = (e.project_id,e.assignment_id,e.id,e.current_revision)
    join bp_conversations c on c.project_id=e.project_id and c.native_channel_id=r.feedback_source->>'conversationId'
    join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=$3
    join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
    where e.project_id=$1 and e.assignment_id=$2 and ${normalizedColumn}=$4 and coalesce(lower(btrim(r.applicability)),'')=$5
    order by e.id limit 1 for share of e`, [projectId, assignmentId, actorId, normalizeGuidance(guidance), (applicability ?? "").trim().toLowerCase()]);
  return row;
}

async function overlayRevision(tx: ProductQuery, projectId: string, assignmentId: string, kind: string, key: string) {
  await tx.unsafe("select pg_advisory_xact_lock(hashtextextended($1,0))", [JSON.stringify([projectId, assignmentId, kind, key])]);
  const [row] = await tx.unsafe<{ revision: number }>(`select coalesce(max(revision),0)::integer as revision from bp_guidance_overlays
    where project_id=$1 and assignment_id=$2 and target_kind=$3 and target_key=$4`, [projectId, assignmentId, kind, key]);
  return row.revision;
}

type ProposalRow = { id: string; entryId: string; entryRevision: number; targetKind: string; targetKey: string; change: string; baseRevision: number };

/** Apply a pending proposal only while its knowledge entry is still current, unconflicted, and the
 * target overlay is still at the base revision the proposer saw. Caller holds the proposal row lock. */
async function applyProposal(tx: ProductQuery, actorId: string, projectId: string, assignmentId: string, proposal: ProposalRow) {
  const [entry] = await tx.unsafe<{ revision: number }>(`select current_revision as revision from bp_memory_entries
    where project_id=$1 and assignment_id=$2 and id=$3 for share`, [projectId, assignmentId, proposal.entryId]);
  if (!entry || entry.revision !== proposal.entryRevision) {
    await tx.unsafe(`update bp_guidance_proposals set state='Superseded',decided_at=now() where project_id=$1 and assignment_id=$2 and id=$3 and state='Pending'`, [projectId, assignmentId, proposal.id]);
    return "superseded" as const;
  }
  const [pending] = await tx.unsafe(`select 1 from bp_memory_conflicts where project_id=$1 and assignment_id=$2 and entry_id=$3 and state='Pending' for share`, [projectId, assignmentId, proposal.entryId]);
  if (pending) return "blocked" as const;
  const current = await overlayRevision(tx, projectId, assignmentId, proposal.targetKind, proposal.targetKey);
  if (current !== proposal.baseRevision) return "conflict" as const;
  await tx.unsafe(`insert into bp_guidance_overlays(project_id,assignment_id,target_kind,target_key,revision,content,proposal_id,applied_by)
    values($1,$2,$3,$4,$5,$6,$7,$8)`, [projectId, assignmentId, proposal.targetKind, proposal.targetKey, current + 1, proposal.change, proposal.id, actorId]);
  await tx.unsafe(`update bp_guidance_proposals set state='Applied',decided_by=$4,decided_at=now() where project_id=$1 and assignment_id=$2 and id=$3`, [projectId, assignmentId, proposal.id, actorId]);
  // Older pending changes to the same target were written against a revision that no longer exists.
  await tx.unsafe(`update bp_guidance_proposals set state='Superseded',decided_at=now()
    where project_id=$1 and assignment_id=$2 and target_kind=$3 and target_key=$4 and state='Pending' and id<>$5`, [projectId, assignmentId, proposal.targetKind, proposal.targetKey, proposal.id]);
  return "applied" as const;
}

/** Record a proposed rule or skill change. A manager's proposal is applied now; anyone else's waits for approval. */
async function stageProposal(tx: ProductQuery, actor: ProductActor, project: { permissions: string[] }, projectId: string, assignmentId: string,
  entry: { id: string; revision: number }, proposal: ProposalInput) {
  const id = createHash("sha256").update(JSON.stringify([entry.id, entry.revision, proposal.targetKind, proposal.targetKey, normalizeGuidance(proposal.change)])).digest("hex");
  const [existing] = await tx.unsafe<{ state: string }>("select state from bp_guidance_proposals where project_id=$1 and assignment_id=$2 and id=$3 for share", [projectId, assignmentId, id]);
  if (existing) return { id, state: existing.state };
  const base = proposal.baseRevision ?? await overlayRevision(tx, projectId, assignmentId, proposal.targetKind, proposal.targetKey);
  await tx.unsafe(`insert into bp_guidance_proposals(project_id,assignment_id,id,entry_id,entry_revision,target_kind,target_key,proposed_change,base_revision,proposed_by)
    values($1,$2,$3,$4,$5,$6,$7,$8,$9,$10)`, [projectId, assignmentId, id, entry.id, entry.revision, proposal.targetKind, proposal.targetKey, proposal.change.trim(), base, actor.id]);
  if (!project.permissions.includes("manage")) return { id, state: "Pending" };
  const outcome = await applyProposal(tx, actor.id, projectId, assignmentId, { id, entryId: entry.id, entryRevision: entry.revision,
    targetKind: proposal.targetKind, targetKey: proposal.targetKey, change: proposal.change.trim(), baseRevision: base });
  return { id, state: outcome === "applied" ? "Applied" : outcome === "superseded" ? "Superseded" : "Pending" };
}

/** Corrections must identify the exact version they replace; ambiguous conflicts stay unresolved
 * until a later message clarifies them. Equivalent feedback consolidates into the current entry. */
export async function recordGuidance(module: ProductModule, actor: ProductActor, projectId: string, assignmentId: string,
  input: GuidanceInput, idempotencyKey: string, transcript?: FeedbackTranscript,
  recheck?: (tx: ProductQuery) => Promise<void>) {
  if (typeof input.guidance !== "string" || !input.guidance.trim() || input.guidance.length > 4000 ||
      !input.source || typeof input.source.conversationId !== "string" || typeof input.source.messageId !== "string" ||
      !input.source.conversationId || input.source.conversationId.length > 200 || !input.source.messageId || input.source.messageId.length > 200 ||
      Object.keys(input.source).some(key => key !== "conversationId" && key !== "messageId") ||
      (input.entryId !== undefined && (typeof input.entryId !== "string" || !input.entryId || input.entryId.length > 200 || !Number.isInteger(input.expectedRevision) || input.expectedRevision! < 1)) ||
      (input.entryId === undefined && input.expectedRevision !== undefined) ||
      (input.conflict !== undefined && typeof input.conflict !== "boolean") ||
      (input.conflict === true && input.resolveConflictId !== undefined) ||
      (input.resolveConflictId !== undefined && (typeof input.resolveConflictId !== "string" || !input.resolveConflictId || input.resolveConflictId.length > 200)) ||
      (input.applicability !== undefined && (typeof input.applicability !== "string" || !input.applicability.trim() || input.applicability.length > 500 || input.applicability.includes("\0"))) ||
      (input.proposal !== undefined && (!validProposal(input.proposal) || input.conflict === true || input.resolveConflictId !== undefined))) {
    throw new ProductError(422, "invalid_feedback", "Provide guidance and its conversation and message, and identify the current revision for a correction.");
  }
  if (typeof idempotencyKey !== "string" || !idempotencyKey.length || idempotencyKey.length > 200) {
    throw new ProductError(422, "invalid_idempotency_key", "An idempotency key of 1 to 200 characters is required.");
  }
  const applicability = input.applicability?.trim() ?? null;
  const digest = contentDigest({ kind: "assignment-feedback", assignmentId, guidance: input.guidance.trim(), source: input.source,
    entryId: input.entryId ?? null, expectedRevision: input.expectedRevision ?? null,
    conflict: input.conflict ?? false, resolveConflictId: input.resolveConflictId ?? null,
    ...(applicability !== null ? { applicability } : {}), ...(input.proposal ? { proposal: { targetKind: input.proposal.targetKind, targetKey: input.proposal.targetKey, change: input.proposal.change.trim(),
      ...(input.proposal.baseRevision !== undefined ? { baseRevision: input.proposal.baseRevision } : {}) } } : {}) });
  return module.database.begin(async tx => {
    await tx.unsafe("select pg_advisory_xact_lock(hashtextextended($1,0))", [JSON.stringify([projectId, actor.id, idempotencyKey])]);
    const project = await requireProject(tx, actor, projectId, "feedback");
    if (project.state === "Archived") throw new ProductError(409, "project_archived", "Archived projects cannot receive new feedback.");
    if (recheck) await recheck(tx);
    const [binding] = await tx.unsafe<{ id: string }>(`select a.id from bp_assignments a
      join bp_conversations c on c.project_id = a.project_id
      join channel_memberships cm on cm.channel_id = c.native_channel_id and cm.user_id = $4
      join channels ch on ch.id = c.native_channel_id and ch.deleted_at is null
      where a.project_id = $1 and a.id = $2 and c.native_channel_id = $3
      for share of a, c, cm, ch`, [projectId, assignmentId, input.source.conversationId, actor.id]);
    if (!binding) throw new ProductError(404, "feedback_source_not_found", "Assignment or feedback source not found.");
    const [groupMessage] = await tx.unsafe<{ id: string }>(`select id from group_messages where channel_id=$1 and id=$2
      and owner_user_id=$3 and agent_id is null and status='completed' for share`, [input.source.conversationId, input.source.messageId, actor.id]);
    if (!groupMessage) {
      const [mapping] = await tx.unsafe<{ threadId: string }>(`select thread_id as "threadId" from intelligence_channel_mappings
        where channel_id=$1 and user_id=$2 for share`, [input.source.conversationId, actor.id]);
      let verified = false;
      try { verified = !!mapping && !!transcript && await transcript(mapping.threadId, actor.id, input.source.messageId); } catch { /* unavailable fails closed */ }
      if (!verified) throw new ProductError(404, "feedback_source_not_found", "Assignment or feedback source not found.");
    }
    const [previous] = await tx.unsafe<{ digest: string; response: Record<string, unknown> }>(
      "select digest,response from bp_mutations where project_id=$1 and actor_id=$2 and mutation_key=$3", [projectId, actor.id, idempotencyKey]);
    if (previous) {
      if (previous.digest !== digest) throw new ProductError(409, "idempotency_conflict", "The idempotency key was already used with another payload.");
      return previous.response;
    }
    // Finish one request: stage any proposal against the stored revision, then keep the idempotent receipt.
    async function finish(response: Record<string, unknown>, entry?: { id: string; revision: number }) {
      if (input.proposal && entry) response = { ...response, proposal: await stageProposal(tx, actor, project, projectId, assignmentId, entry, input.proposal) };
      await tx.unsafe("insert into bp_mutations(project_id,actor_id,mutation_key,digest,response) values ($1,$2,$3,$4,$5::text::jsonb)",
        [projectId, actor.id, idempotencyKey, digest, JSON.stringify(response)]);
      return response;
    }
    if (input.entryId === undefined) {
      if (input.conflict || input.resolveConflictId !== undefined) {
        throw new ProductError(422, "invalid_feedback", "A conflict or clarification must identify the guidance entry it concerns.");
      }
      // Serialize creation per assignment so concurrent equivalent feedback consolidates into one entry.
      await tx.unsafe("select pg_advisory_xact_lock(hashtextextended($1,0))", [JSON.stringify([projectId, assignmentId, "guidance"])]);
      const equivalent = await findEquivalent(tx, actor.id, projectId, assignmentId, input.guidance, applicability);
      if (equivalent) return finish({ id: equivalent.id, revision: equivalent.revision, status: "duplicate" }, equivalent);
      const id = randomUUID();
      await tx.unsafe("insert into bp_memory_entries(project_id,assignment_id,id,current_revision) values ($1,$2,$3,1)", [projectId, assignmentId, id]);
      await appendRevision(tx, { projectId, assignmentId, entryId: id, revision: 1, guidance: input.guidance, source: input.source, authorId: actor.id, applicability });
      return finish({ id, revision: 1 }, { id, revision: 1 });
    }
    const id = input.entryId;
    const [current] = await tx.unsafe<{ revision: number; guidance: string; applicability: string | null }>(`select e.current_revision as revision,r.guidance,r.applicability from bp_memory_entries e
      join bp_memory_revisions r on (r.project_id,r.assignment_id,r.entry_id,r.revision) = (e.project_id,e.assignment_id,e.id,e.current_revision)
      join bp_conversations c on c.project_id=e.project_id and c.native_channel_id=r.feedback_source->>'conversationId'
      join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=$4
      join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
      where e.project_id=$1 and e.assignment_id=$2 and e.id=$3 for update of e`, [projectId, assignmentId, id, actor.id]);
    if (!current) throw new ProductError(404, "memory_not_found", "Guidance not found.");
    const [pending] = await tx.unsafe<{ id: string; baseRevision: number; messageId: string; conversationId: string }>(`select id,base_revision as "baseRevision",
      feedback_source->>'messageId' as "messageId",feedback_source->>'conversationId' as "conversationId"
      from bp_memory_conflicts where project_id=$1 and assignment_id=$2 and entry_id=$3 and state='Pending' for update`, [projectId, assignmentId, id]);
    if (input.resolveConflictId !== undefined) {
      if (!pending || pending.id !== input.resolveConflictId) {
        throw new ProductError(409, "guidance_conflict_pending", "The feedback conflict to resolve is unavailable.");
      }
      if (pending.messageId === input.source.messageId && pending.conversationId === input.source.conversationId) {
        throw new ProductError(409, "guidance_conflict_pending", "Clarify the feedback in a new message.");
      }
      if (pending.baseRevision !== input.expectedRevision) {
        throw new ProductError(409, "guidance_conflict", "The guidance changed; review the current version before correcting it.");
      }
      const revision = current.revision + 1;
      await tx.unsafe("update bp_memory_entries set current_revision=$4 where project_id=$1 and assignment_id=$2 and id=$3", [projectId, assignmentId, id, revision]);
      await appendRevision(tx, { projectId, assignmentId, entryId: id, revision, guidance: input.guidance, source: input.source, authorId: actor.id,
        applicability: applicability ?? current.applicability, supersedes: current.revision });
      await tx.unsafe(`update bp_memory_conflicts set state='Resolved',resolution_revision=$4,resolved_at=now()
        where project_id=$1 and assignment_id=$2 and id=$3`, [projectId, assignmentId, pending.id, revision]);
      // Wake any run that is waiting for this specialist's clarified feedback.
      await tx.unsafe(`insert into bp_reconciliation_intents(project_id,run_id,occurrence_id,assignment_id,conflict_id)
        select o.project_id,o.run_id,o.id,o.assignment_id,$3::text from bp_phase_occurrences o
        join bp_workflow_runs r on (r.project_id,r.id)=(o.project_id,o.run_id)
        join bp_action_attempts a on (a.project_id,a.run_id,a.occurrence_id)=(o.project_id,o.run_id,o.id)
        where o.project_id=$1 and o.assignment_id=$2 and r.state='Running' and r.current_phase=o.phase_key
          and a.state in ('Pending','Running')
        on conflict do nothing`, [projectId, assignmentId, pending.id]);
      return finish({ id, revision });
    }
    if (pending) throw pendingConflict;
    if (current.revision !== input.expectedRevision) {
      throw new ProductError(409, "guidance_conflict", "The guidance changed; review the current version before correcting it.");
    }
    if (input.conflict) {
      const conflictId = randomUUID();
      await tx.unsafe(`insert into bp_memory_conflicts(project_id,assignment_id,id,entry_id,base_revision,proposed_guidance,feedback_source,author_id)
        values ($1,$2,$3,$4,$5,$6,$7::text::jsonb,$8)`, [projectId, assignmentId, conflictId, id, current.revision,
        input.guidance.trim(), JSON.stringify(input.source), actor.id]);
      return finish({ id, revision: current.revision, status: "needs-clarification", conflictId });
    }
    const nextApplicability = applicability ?? current.applicability;
    // Restating the current guidance is not a correction; keep the current revision.
    if (normalizeGuidance(current.guidance) === normalizeGuidance(input.guidance) && (nextApplicability ?? "").trim().toLowerCase() === (current.applicability ?? "").trim().toLowerCase()) {
      return finish({ id, revision: current.revision, status: "unchanged" }, { id, revision: current.revision });
    }
    const revision = current.revision + 1;
    await tx.unsafe("update bp_memory_entries set current_revision=$4 where project_id=$1 and assignment_id=$2 and id=$3", [projectId, assignmentId, id, revision]);
    await appendRevision(tx, { projectId, assignmentId, entryId: id, revision, guidance: input.guidance, source: input.source, authorId: actor.id,
      applicability: nextApplicability, supersedes: current.revision });
    return finish({ id, revision }, { id, revision });
  });
}

/** Approve or reject a staged rule or skill proposal. Applying needs current manage authority, a
 * readable origin, the base revision the proposer saw, and a still-current, unconflicted entry. */
export async function decideGuidanceProposal(module: ProductModule, actor: ProductActor, projectId: string, assignmentId: string,
  proposalId: string, decision: unknown, expectedBaseRevision?: unknown) {
  if ((decision !== "apply" && decision !== "reject") || typeof proposalId !== "string" || !proposalId || proposalId.length > 200 ||
      (expectedBaseRevision !== undefined && (!Number.isInteger(expectedBaseRevision) || (expectedBaseRevision as number) < 0))) {
    throw new ProductError(422, "invalid_proposal_decision", "Choose to apply or reject the proposal.");
  }
  return module.database.begin(async tx => {
    const project = await requireProject(tx, actor, projectId, "manage");
    if (project.state === "Archived") throw new ProductError(409, "project_archived", "Archived projects cannot change guidance.");
    const [row] = await tx.unsafe<ProposalRow & { state: string; decidedBy: string | null }>(`select p.id,p.entry_id as "entryId",p.entry_revision as "entryRevision",
      p.target_kind as "targetKind",p.target_key as "targetKey",p.proposed_change as change,p.base_revision as "baseRevision",p.state,p.decided_by as "decidedBy"
      from bp_guidance_proposals p
      join bp_memory_revisions r on (r.project_id,r.assignment_id,r.entry_id,r.revision)=(p.project_id,p.assignment_id,p.entry_id,p.entry_revision)
      join bp_conversations c on c.project_id=p.project_id and c.native_channel_id=r.feedback_source->>'conversationId'
      join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=$4
      join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
      where p.project_id=$1 and p.assignment_id=$2 and p.id=$3 for update of p`, [projectId, assignmentId, proposalId, actor.id]);
    if (!row) throw new ProductError(404, "proposal_not_found", "Proposal not found.");
    const wanted = decision === "apply" ? "Applied" : "Rejected";
    if (row.state !== "Pending") {
      if (row.state === wanted && row.decidedBy === actor.id) return { id: row.id, state: row.state };
      throw new ProductError(409, "proposal_decided", "The proposal has already been decided.");
    }
    if (expectedBaseRevision !== undefined && expectedBaseRevision !== row.baseRevision) {
      throw new ProductError(409, "guidance_target_conflict", "The guidance target changed; review the current version.");
    }
    if (decision === "reject") {
      await tx.unsafe("update bp_guidance_proposals set state='Rejected',decided_by=$4,decided_at=now() where project_id=$1 and assignment_id=$2 and id=$3", [projectId, assignmentId, proposalId, actor.id]);
      return { id: row.id, state: "Rejected" };
    }
    const outcome = await applyProposal(tx, actor.id, projectId, assignmentId, row);
    if (outcome === "conflict") throw new ProductError(409, "guidance_target_conflict", "The guidance target changed; review the current version.");
    if (outcome === "blocked") throw pendingConflict;
    return { id: row.id, state: outcome === "applied" ? "Applied" : "Superseded" };
  });
}

/** Immediately remember feedback for a bot, with no approval step. The signed user's message is the source, and the
 * bot-memory rules accept it only for a named recipient of that message. A rule or skill change may accompany the
 * entry: it is applied when the signed user may manage the project and otherwise waits for approval. */
export async function rememberFeedback(module: ProductModule, actor: ProductActor, scope: { projectId: string; assignmentId: string; channelId: string },
  input: { messageId: string; problem: string; resolution: string; appliesWhen: string; replace?: string; reason?: string; consolidate?: string[]; proposal?: ProposalInput },
  recheck?: (tx: ProductQuery) => Promise<void>) {
  const text = (value: unknown, max: number) => typeof value === "string" && value.length <= max;
  if (!text(input.messageId, 200) || !input.messageId || !text(input.problem, 500) || !text(input.resolution, 500) || !text(input.appliesWhen, 500) ||
      (input.replace !== undefined && (!text(input.replace, 200) || !input.replace)) || (input.reason !== undefined && !text(input.reason, 500)) ||
      (input.consolidate !== undefined && (!Array.isArray(input.consolidate) || input.consolidate.length > 50 || !input.consolidate.every(id => text(id, 200) && id))) ||
      (input.proposal !== undefined && !validProposal(input.proposal))) {
    throw new ProductError(422, "invalid_feedback", "Describe the recurring problem, its resolution, when it applies, and the message it came from.");
  }
  return module.database.begin(async tx => {
    const project = await requireProject(tx, actor, scope.projectId, "feedback");
    if (project.state === "Archived") throw new ProductError(409, "project_archived", "Archived projects cannot receive new feedback.");
    if (recheck) await recheck(tx);
    // The mirrored thread message that the signed user sent
    const [source] = await tx.unsafe<{ threadId: string; entryId: string }>(`select e.thread_id as "threadId",e.entry_id as "entryId" from bp_thread_entries e
      where e.project_id=$1 and e.legacy_source='lead-message' and e.legacy_id=$2 and e.author_kind='user' and e.author_user_id=$3`,
    [scope.projectId, input.messageId, actor.id]);
    if (!source) throw new ProductError(404, "feedback_source_not_found", "Assignment or feedback source not found.");
    const result = await changeBotMemory(tx, { projectId: scope.projectId, threadId: source.threadId, assignmentId: scope.assignmentId, channelId: scope.channelId }, {
      action: "remember", sourceEntryId: source.entryId, problem: input.problem, resolution: input.resolution, appliesWhen: input.appliesWhen,
      ...(input.replace !== undefined ? { replace: input.replace } : {}), ...(input.reason !== undefined ? { reason: input.reason } : {}),
      ...(input.consolidate !== undefined ? { consolidate: input.consolidate } : {}),
    });
    const response: Record<string, unknown> = { id: result.entryId, revision: result.revision, statementEntryId: result.statementEntryId,
      status: result.existing ? "existing" : "remembered" };
    if (input.proposal) response.proposal = await stageProposal(tx, actor, project, scope.projectId, scope.assignmentId, { id: result.entryId, revision: result.revision }, input.proposal);
    return response;
  });
}

type DecisionMemoryStatus = "captured" | "existing" | "duplicate" | "rejected" | "full";

/** Remember an answered workflow decision, once per decision, in the memory of every role it affects: the Team Lead and
 * the role of the phase that asked. The decision record is the source and the caller has verified the answerer's
 * authority. An entry that cannot meet the memory rules is skipped for that role, never truncated into a different meaning. */
export async function captureDecisionGuidance(tx: ProductQuery, input: { projectId: string; actorId: string; channelId: string;
  runId: string; decisionId: string; question: string; answer: string }) {
  const [lead] = await tx.unsafe<{ id: string }>(`select a.id from bp_assignments a join bp_projects p on p.id=a.project_id
    join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
    where a.project_id=$1 and a.role_key=b.definition#>>'{business,teamLeadRole}' order by a.id limit 1 for share of a,p,b`, [input.projectId]);
  const asked = await tx.unsafe<{ id: string }>(`select o.assignment_id as id from bp_workflow_decisions d
    left join bp_phase_decision_bindings pb on (pb.project_id,pb.run_id,pb.decision_id)=(d.project_id,d.run_id,d.id)
    left join bp_phase_clarifications pc on (pc.project_id,pc.run_id,pc.decision_id)=(d.project_id,d.run_id,d.id)
    join bp_phase_occurrences o on (o.project_id,o.run_id,o.id)=(d.project_id,d.run_id,coalesce(pb.occurrence_id,pc.occurrence_id))
    where d.project_id=$1 and d.run_id=$2 and d.id=$3`, [input.projectId, input.runId, input.decisionId]);
  const roles = [...new Set([...(lead ? [lead.id] : []), ...asked.map(row => row.id)])].sort();
  const [settings] = await tx.unsafe<{ limits: { maxChars: number; maxEntries: number } | null }>(`select b.definition#>'{business,memoryLimits}' as limits
    from bp_projects p join bp_blueprint_versions b on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where p.id=$1`, [input.projectId]);
  const limits = settings?.limits ?? { maxChars: 500, maxEntries: 50 };
  const appliesWhen = "The same question comes up in this project";
  const clip = (value: string, max: number) => Array.from(value.trim().replace(/\s+/g, " ")).slice(0, Math.max(0, max)).join("");
  const room = limits.maxChars - Array.from(appliesWhen).length - 4;
  const answer = clip(input.answer, Math.floor(room / 2)), question = clip(input.question, room - Array.from(answer).length);
  if (!question || !answer) return [];
  let memory: ReturnType<typeof validateMemoryText>;
  try { memory = validateMemoryText({ problem: question, resolution: answer, appliesWhen }, limits.maxChars); }
  catch (error) { if (error instanceof ProductError && error.code === "invalid_memory") return []; throw error; }
  const captured: { assignmentId: string; id?: string; status: DecisionMemoryStatus }[] = [];
  for (const assignmentId of roles) {
    await tx.unsafe("select pg_advisory_xact_lock(hashtextextended($1,0))", [JSON.stringify([input.projectId, assignmentId, "guidance"])]);
    const [existing] = await tx.unsafe<{ entryId: string }>(`select entry_id as "entryId" from bp_memory_revisions
      where project_id=$1 and assignment_id=$2 and decision_id=$3 limit 1`, [input.projectId, assignmentId, input.decisionId]);
    if (existing) { captured.push({ assignmentId, id: existing.entryId, status: "existing" }); continue; }
    const active = await loadBotMemory(tx, input.projectId, assignmentId);
    const same = active.find(entry => normalizeGuidance(entry.guidance) === normalizeGuidance(memory.guidance)
      && (entry.applicability ?? "").trim().toLowerCase() === appliesWhen.toLowerCase());
    if (same) { captured.push({ assignmentId, id: same.id, status: "duplicate" }); continue; }
    if (active.length >= limits.maxEntries) { captured.push({ assignmentId, status: "full" }); continue; }
    const id = randomUUID();
    await tx.unsafe("insert into bp_memory_entries(project_id,assignment_id,id,current_revision) values ($1,$2,$3,1)", [input.projectId, assignmentId, id]);
    await appendRevision(tx, { projectId: input.projectId, assignmentId, entryId: id, revision: 1, guidance: memory.guidance, applicability: appliesWhen,
      source: { conversationId: input.channelId, messageId: `decision:${input.decisionId}` }, authorId: input.actorId, kind: "decision", decisionId: input.decisionId });
    captured.push({ assignmentId, id, status: "captured" });
  }
  return captured;
}

export async function currentGuidance(module: ProductModule, actor: ProductActor, projectId: string, assignmentId: string): Promise<Memory[]> {
  return module.database.begin(async tx => {
    await requireProject(tx, actor, projectId, "read");
    return readGuidance(tx, actor, projectId, assignmentId);
  });
}

/** Resolve guidance for the bot bound to this conversation. Missing conversation access or an
 * ambiguous shared bot without a trusted assignment returns no guidance or fails closed. */
export async function botGuidance(module: ProductModule, actor: ProductActor, channelId: string, nativeBotId: string,
  assignmentId?: string): Promise<Memory[]> {
  return module.database.begin(async tx => {
    const [conversation] = await tx.unsafe<{ projectId: string }>(`select c.project_id as "projectId" from bp_conversations c
      join channel_memberships cm on cm.channel_id=c.native_channel_id and cm.user_id=$2
      join channels ch on ch.id=c.native_channel_id and ch.deleted_at is null
      where c.native_channel_id=$1 for share of c,cm,ch`, [channelId, actor.id]);
    if (!conversation) return [];
    await requireProject(tx, actor, conversation.projectId, "read");
    const assignments = await tx.unsafe<{ id: string }>(`select a.id from bp_assignments a
      where a.project_id=$1 and a.native_bot_id=$2 and ($3::text is null or a.id=$3)
      order by a.id for share of a`, [conversation.projectId, nativeBotId, assignmentId ?? null]);
    if (!assignments.length) {
      // A bot that is assigned elsewhere must not learn which project this channel belongs to.
      const [known] = assignmentId === undefined
        ? await tx.unsafe("select 1 from bp_assignments where native_bot_id=$1 limit 1", [nativeBotId]) : [];
      if (known) return [];
      throw new ProductError(404, "project_not_found", "Project not found.");
    }
    if (assignments.length !== 1) throw new ProductError(404, "project_not_found", "Project not found.");
    return loadBotMemory(tx, conversation.projectId, assignments[0].id);
  });
}

/** The Lead migration job for one project: announce earlier guidance that fits the memory limits and report what does not.
 * An administrator runs it; it is safe to run again. */
export async function migrateGuidanceToMemory(module: ProductModule, actor: ProductActor, projectId: string) {
  if (actor.role !== "admin") throw new ProductError(403, "admin_required", "Only an administrator can migrate project memory.");
  return module.database.begin(async tx => {
    await requireProject(tx, actor, projectId, "feedback");
    return migrateBotMemory(tx, projectId);
  });
}
