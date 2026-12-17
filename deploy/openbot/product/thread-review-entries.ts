import { disputesDecision } from './user-decisions.js';
import { ProductError, type ProductActor, type ProductQuery } from './access.js';
import { canReassess, validateAssessment } from './confidence.js';
import { evaluateStage, readStageFacts } from './stage-gate.js';
import { applyProjection, checkHandoff, emptyContext, planProjection, type Stage } from './stage-review.js';
import { contentDigest } from './store.js';
import { acceptEntry, readEntryConfig, type EntryInput } from './thread-entries.js';
import { readThreadRevisions } from './thread-specialist-data.js';
import { composeSummary } from './message-types.js';
import { readReviewSlice, recordReviewSlices, returnStagesToReview, type ReviewSlice } from './brief-structure.js';
import { recordPatternDecision, requirePatternDecisions } from './pattern-decisions.js';
import { requireMethodEvidence } from './method-evidence.js';
import { readUpgradeRequest, recordDependencyApproval, recordReuseDecision, recordUpgradeDecision } from './dependency-decisions.js';
import type { Blueprint } from './contract/types.js';

type Thread = Pick<EntryInput, 'projectId' | 'threadId'>;
type ReviewRecord = NonNullable<EntryInput['records']>[number];
const refused = (code: string, message: string) => new ProductError(409, code, message);

async function readBusiness(tx: ProductQuery, projectId: string) {
  const [row] = await tx.unsafe<{ definition: Blueprint }>(`
    select b.definition from bp_projects p join bp_blueprint_versions b
      on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where p.id=$1`, [projectId]);
  return row?.definition.business;
}

/** Typed review entries and their projections commit together under the thread's delivery lock. */
export async function acceptReviewEntry(tx: ProductQuery, actor: ProductActor, input: EntryInput) {
  const config = await readEntryConfig(tx, input.projectId);
  if (!config) throw refused('review_unavailable', 'This project has no thread review configuration.');
  const business = await readBusiness(tx, input.projectId);
  if (!business?.reviewStages?.length || !input.records?.length) return acceptEntry(tx, config, input);

  await tx.unsafe('select pg_advisory_xact_lock(hashtextextended($1,0))', [`thread-entries:${input.projectId}:${input.threadId}`]);
  if (input.idempotencyKey) {
    const authorRef = input.author.kind === 'bot' ? input.author.assignmentId : input.author.kind === 'user' ? input.author.userId : '';
    const [repeat] = await tx.unsafe(`select 1 from bp_thread_entries
      where project_id=$1 and thread_id=$2 and author_kind=$3 and coalesce(author_user_id,author_assignment_id,'')=$4 and idempotency_key=$5`,
    [input.projectId, input.threadId, input.author.kind, authorRef, input.idempotencyKey]);
    if (repeat) return acceptEntry(tx, config, input);
  }
  const stageIds = new Set<string>();
  const roundIds = new Set<number>();
  for (const record of input.records) {
    if (typeof record.payload.stage === 'string') stageIds.add(record.payload.stage);
    if (typeof record.payload.round === 'number') roundIds.add(record.payload.round);
  }
  if (stageIds.size > 1 || roundIds.size > 1) throw refused('review_scope_conflict', 'Send records for each review round separately.');
  const stage = business.reviewStages.find(stage => stageIds.has(stage.id));
  if (stageIds.size && !stage) throw refused('review_stage_unavailable', 'This project does not have that review stage.');
  const [roundId] = roundIds;
  const state = stage ? await readStageFacts(tx, input, stage.id) : undefined;
  const wantsProposal = input.records.some(record => record.type === 'participant-proposal');
  // Phase-assignment gets its gate and occurrence binding from the caller.
  const managed = input.records.filter(record => record.type !== 'phase-assignment' && record.type !== 'response-confidence');
  if (stage && managed.length && !wantsProposal && (!state || roundId !== undefined && state.round.round !== roundId)) {
    throw refused('stale_review_round', 'That review round is no longer current.');
  }
  if (wantsProposal && (!stage || roundId !== (state?.round.round ?? 1)
      || input.author.kind !== 'bot' || input.author.role !== config.leadRole)) {
    throw refused('proposal_invalid', 'TEAM_LEAD must propose participants for the current review round.');
  }
  const owner = stage && business.workflows.flatMap(workflow => workflow.phases)
    .map(phase => phase.id === stage.sourcePhase ? business.actions.find(action => action.id === phase.action)?.role : undefined).find(Boolean);
  const work = await checkReviewRecords(tx, actor, input, managed, stage?.reviewedRecord, owner, config.leadRole, state);
  if (stage && state && managed.some(record => ['review-request', 'stage-result'].includes(record.type))) {
    for (const method of business.methods?.filter(method => method.stage === stage.id) ?? []) {
      await requireMethodEvidence(tx, input, method, state.round.round);
    }
  }
  // A brief review request carries only the items that match the areas it names, and no item may be untagged
  let slice: ReviewSlice | undefined;
  const sliceRequests = stage?.id === 'brief' ? managed.filter(record => record.type === 'review-request') : [];
  if (sliceRequests.length > 1) throw refused('review_request_single', 'Send one review request per entry so each carries its own slice.');
  const [sliceRequest] = sliceRequests;
  const sliceWork = sliceRequest?.payload.work as { revisionId?: string } | undefined;
  if (sliceRequest && typeof sliceWork?.revisionId === 'string') {
    const names = (value: unknown) => {
      if (value === undefined) return [];
      if (!Array.isArray(value) || value.some(item => typeof item !== 'string')) throw refused('review_slice_invalid', 'Name areas and items as lists of text.');
      return value as string[];
    };
    slice = await readReviewSlice(tx, input, sliceWork.revisionId, names(sliceRequest.payload.areas), names(sliceRequest.payload.items));
  }
  const recipients = await tx.unsafe<{ id: string; role: string }>(`
    select id,role_key as role from bp_assignments where project_id=$1 and native_bot_id is not null`, [input.projectId]);
  const addressedRoles = input.recipients.flatMap(recipient => recipient.kind === 'bot'
    ? recipients.filter(assignment => assignment.id === recipient.assignmentId).map(assignment => assignment.role) : []);
  const handoff = managed.find(record => record.type === 'input-handoff');
  if (handoff) await verifyInputHandoff(tx, actor, input, handoff, addressedRoles, business);
  const context = emptyContext();
  let assessmentBasisDigest: string | undefined;
  if (state && input.author.kind === 'bot' && input.records.some(record => record.type === 'confidence-assessment')) {
    const [latest] = await tx.unsafe<{ entryId: string; author: string; inputDigest: string }>(`
      select entry_id as "entryId",author_assignment_id as author,input_digest as "inputDigest"
      from bp_confidence_assessments where project_id=$1 and thread_id=$2 and stage=$3 and round=$4 and role=$5
      order by created_at desc,entry_id desc limit 1`, [input.projectId, input.threadId, stage!.id, state.round.round, input.author.role]);
    const assessments = input.records.filter(record => record.type === 'confidence-assessment');
    if (assessments.length !== 1) throw refused('assessment_invalid', 'Provide one confidence assessment for the review round.');
    const score = assessments[0].payload;
    const next = { author: input.author.assignmentId, role: input.author.role, score: score.score,
      explanation: typeof score.explanation === 'string' ? score.explanation : undefined,
      items: Array.isArray(score.items) ? score.items : undefined, inputDigest: String(score.inputDigest ?? ''),
      basis: typeof score.basis === 'string' ? score.basis : undefined };
    const validation = validateAssessment(next);
    if (!validation.ok) throw refused(validation.error, validation.correction);
    assessmentBasisDigest = await assessmentInputDigest(tx, input, stage!.id, next.role, work?.revisionId ?? state.round.artifactRevisionId);
    if (latest) {
      const reassessment = canReassess({ role: next.role, ...latest }, { ...next, inputDigest: assessmentBasisDigest });
      if (!reassessment.ok) throw refused(reassessment.error, 'Only the reporting bot can reassess on a materially changed basis.');
      context.latestAssessment.set(`${stage!.id}:${state.round.round}:${next.role}`, latest.entryId);
    }
  }

  const accepted = await acceptEntry(tx, config, {
    ...input,
    context: {
      ...input.context, owner, previousOwner: input.context?.previousOwner ?? owner,
      ...(wantsProposal && stage ? { participants: [...new Set([...stage.minimumRoles, ...proposedRoles(managed)])] } : {}),
      affectedRoles: handoff ? addressedRoles : managed.find(record => record.type === 'user-decision')?.payload.affectedRoles as string[] | undefined,
    },
  });
  if (!accepted.ok || !accepted.created) return accepted;
  const roster = recipients.map(recipient => recipient.role);
  for (const record of managed) {
    const plan = planProjection({ entryId: accepted.entryId, author: input.author, ...record }, context);
    if ('error' in plan) throw refused(plan.error, 'The review record did not meet its role and payload requirements.');
    await applyProjection(tx, input, plan.writes, {
      minimumRoles: (id: Stage) => business.reviewStages?.find(stage => stage.id === id)?.minimumRoles ?? [], roster, assessmentBasisDigest,
      assessedWork: state?.round.artifactId && state.round.artifactRevisionId
        ? { artifactId: state.round.artifactId, revisionId: state.round.artifactRevisionId } : undefined,
    });
    if (record.type === 'blocking-question') await recordBlockingQuestion(tx, input, accepted.entryId, record.payload);
    if (record.type === 'pattern-decision') await recordPatternDecision(tx, input, accepted.entryId,
      input.author.kind === 'bot' ? input.author.role : '', record.payload);
    if (record.type === 'review-request' && slice) await recordReviewSlices(tx, input, accepted.entryId, slice, addressedRoles);
    if (record.type === 'reuse-decision') await recordReuseDecision(tx, input, accepted.entryId,
      input.author.kind === 'bot' ? input.author.role : '', record.payload);
    if (record.type === 'dependency-approval') await recordDependencyApproval(tx, input, accepted.entryId,
      input.author.kind === 'bot' ? input.author.role : '', record.payload);
    if (record.type === 'user-decision' && record.payload.questionEntryId) {
      await settleBlockingQuestion(tx, input, accepted.entryId, record.payload.questionEntryId, actor.id);
    }
    if (record.type === 'input-handoff') for (const role of addressedRoles) {
      await tx.unsafe(`insert into bp_input_handoffs(project_id,thread_id,source_entry_id,recipient_role,source_type,source_reference,digest)
        values($1,$2,$3,$4,$5,$6,$7)`, [input.projectId, input.threadId, accepted.entryId, role, record.payload.sourceType,
        record.payload.sourceRef, contentDigest([String(record.payload.sourceType),String(record.payload.sourceRef),String(record.payload.guidance ?? '')])]);
    }
    if (record.type === 'review-finding' && record.payload.blocking === true && typeof record.payload.againstStage === 'string'
        && record.payload.againstStage !== record.payload.stage) {
      await returnStagesToReview(tx, input, record.payload.againstStage, accepted.entryId);
    }
  }
  if (work && stage && state) {
    await tx.unsafe(`
      update bp_stage_rounds set artifact_id=$5,artifact_revision_id=$6
      where project_id=$1 and thread_id=$2 and stage=$3 and round=$4`,
    [input.projectId, input.threadId, stage.id, state.round.round, work.artifactId, work.revisionId]);
  }
  return accepted;
}

async function assessmentInputDigest(tx: ProductQuery, thread: Thread, stage: string, role: string, revisionId?: string | null) {
  const inputs = await tx.unsafe<{ kind: string; value: string }>(`
    select 'handoff:' || source_type as kind, case when source_type='direct-report-guidance' then digest else source_reference end as value
    from bp_input_handoffs where project_id=$1 and thread_id=$2 and recipient_role=$3
    union
    select 'decision', jsonb_build_array(scope, decision)::text from bp_settled_decisions
    where project_id=$1 and thread_id=$2 and affected_roles ? $3 and (stage=$4 or stage is null)
    order by kind, value`, [thread.projectId, thread.threadId, role, stage]);
  return contentDigest([stage, revisionId ?? null, inputs.map(input => [input.kind, input.value])]);
}

async function verifyInputHandoff(tx: ProductQuery, actor: ProductActor, input: EntryInput, record: ReviewRecord,
  roles: string[], business: NonNullable<Blueprint['business']>) {
  const { sourceType, sourceRef, guidance } = record.payload;
  if (input.author.kind !== 'bot' || !roles.length || typeof sourceType !== 'string' || typeof sourceRef !== 'string'
      || sourceRef.length > 400 || (guidance !== undefined && (sourceType !== 'direct-report-guidance'
        || typeof guidance !== 'string' || !guidance.trim() || guidance.length > 2000))) {
    throw refused('input_handoff_invalid', 'Relay a verified source or give guidance to a direct report.');
  }
  const [user] = await tx.unsafe(`select 1 from bp_thread_entries where project_id=$1 and thread_id=$2
    and entry_id=$3 and author_kind='user'`, [input.projectId, input.threadId, sourceRef]);
  const [decision] = await tx.unsafe(`select 1 from bp_settled_decisions where project_id=$1 and thread_id=$2 and entry_id=$3`,
    [input.projectId, input.threadId, sourceRef]);
  const visible = await readThreadRevisions(tx, actor, input.projectId, (input.artifacts ?? []).filter(artifact => artifact.revisionId === sourceRef));
  const sender = input.author.role;
  const directReports = business.reportingLines?.filter(line => line.role === sender).flatMap(line => line.directReports) ?? [];
  for (const recipient of roles) {
    const result = checkHandoff({
      sender, recipient, sourceType, sourceReference: sourceRef, teamLeadRole: business.teamLeadRole,
      directReports, threadEntryIds: new Set(user ? [sourceRef] : []), settledDecisionIds: new Set(decision ? [sourceRef] : []),
      authorizedEvidenceIds: new Set(visible.size ? [sourceRef] : []),
    });
    if (!result.ok) throw refused(result.error, 'The source or requested guidance is outside this role’s authority.');
  }
}

async function recordBlockingQuestion(tx: ProductQuery, thread: Thread, entryId: string, payload: Record<string, unknown>) {
  const rows = await tx.unsafe(`
    insert into bp_blocking_questions(project_id,thread_id,finding_entry_id,decision_id,dependent_work,source_entry_id)
    select $1,$2,f.entry_id,$3,$7,$3 from bp_review_findings f
    where f.project_id=$1 and f.thread_id=$2 and f.entry_id=$4 and f.stage=$5 and f.round=$6 and f.blocking
      and not exists (select 1 from bp_finding_events event where (event.project_id,event.thread_id,event.finding_entry_id)=
        (f.project_id,f.thread_id,f.entry_id) and event.kind='resolved')
    on conflict do nothing returning finding_entry_id`,
  [thread.projectId, thread.threadId, entryId, payload.findingEntryId, payload.stage, payload.round, payload.dependentWork]);
  if (!rows.length) throw refused('blocking_question_unavailable', 'Ask about an open blocking finding in the current review round.');
}

async function settleBlockingQuestion(tx: ProductQuery, thread: Thread, entryId: string, questionId: unknown, userId: string) {
  const rows = await tx.unsafe(`
    insert into bp_finding_events(project_id,thread_id,finding_entry_id,entry_id,kind,actor_kind,actor_ref,decision_entry_id)
    select $1,$2,q.finding_entry_id,$3,'resolved','user',$5,$3 from bp_blocking_questions q
    join bp_review_findings f on (f.project_id,f.thread_id,f.entry_id)=(q.project_id,q.thread_id,q.finding_entry_id)
    join bp_stage_rounds r on (r.project_id,r.thread_id,r.stage,r.round)=(f.project_id,f.thread_id,f.stage,f.round)
    where q.project_id=$1 and q.thread_id=$2 and q.source_entry_id=$4 and r.closed_at is null
      and not exists (select 1 from bp_finding_events event where (event.project_id,event.thread_id,event.finding_entry_id)=
        (f.project_id,f.thread_id,f.entry_id) and event.kind='resolved')
    returning entry_id`, [thread.projectId, thread.threadId, entryId, questionId, userId]);
  if (!rows.length) throw refused('blocking_question_unavailable', 'This question is no longer awaiting a decision.');
}

function proposedRoles(records: ReviewRecord[]) {
  const proposal = records.find(record => record.type === 'participant-proposal')?.payload.participants;
  return Array.isArray(proposal) ? proposal.flatMap(item => typeof item?.role === 'string' ? [item.role] : []) : [];
}

async function checkReviewRecords(tx: ProductQuery, actor: ProductActor, input: EntryInput, records: ReviewRecord[],
  reviewedType: string | undefined, owner: string | undefined, lead: string, state: Awaited<ReturnType<typeof readStageFacts>>) {
  let work: { artifactId: string; revisionId: string } | undefined;
  for (const record of records) {
    if (record.type === 'blocking-question' && ['question', 'why', 'dependentWork'].some(field => {
      const value = record.payload[field];
      return typeof value !== 'string' || !value.trim() || value.length > (field === 'question' ? 4000 : 1000);
    })) throw refused('invalid_blocking_question', 'State the question, why it matters, and what work is waiting.');
    // A finding aimed at a settled user decision is refused; the role incorporates it or leaves one risk note
    if (record.type === 'review-finding' && typeof record.payload.item === 'string') {
      const [settled] = await tx.unsafe<{ id: string; scope: string; decision: string; affectedRoles: string[] }>(`
        select entry_id as id,scope,decision,affected_roles as "affectedRoles" from bp_settled_decisions where project_id=$1 and thread_id=$2 and entry_id=$3`,
      [input.projectId, input.threadId, record.payload.item]);
      const dispute = settled ? disputesDecision({ item: record.payload.item, itemKind: 'decision' }, [settled]) : undefined;
      if (dispute?.disputes) throw refused('disputes_settled_decision', dispute.instruction!);
    }
    if (record.type === 'finding-answer') {
      const [blocking] = await tx.unsafe(`select 1 from bp_blocking_questions where project_id=$1 and thread_id=$2 and finding_entry_id=$3`,
      [input.projectId, input.threadId, record.payload.findingEntryId]);
      if (blocking && (record.payload.decisionEntryId || record.payload.revision || record.payload.evidence)) {
        throw refused('user_decision_required', 'This blocking question needs a decision from the user.');
      }
      const refs: { artifactId: string; revisionId: string }[] = [];
      for (const candidate of [...(Array.isArray(record.payload.evidence) ? record.payload.evidence : []),
        ...(record.payload.revision ? [record.payload.revision] : [])]) {
        if (!candidate || typeof candidate.artifactId !== 'string' || typeof candidate.revisionId !== 'string') {
          throw refused('finding_evidence_invalid', 'Supply exact authorized evidence or leave the finding open.');
        }
        refs.push(candidate);
      }
      if (refs.length && !(await readThreadRevisions(tx, actor, input.projectId, refs)).size) {
        throw refused('finding_evidence_unavailable', 'The cited evidence is unavailable.');
      }
      if (record.payload.decisionEntryId) {
        const [decision] = await tx.unsafe(`
          select 1 from bp_settled_decisions where project_id=$1 and thread_id=$2 and entry_id=$3
            and linked_findings ? $4`, [input.projectId, input.threadId, record.payload.decisionEntryId, record.payload.findingEntryId]);
        if (!decision) throw refused('finding_decision_unavailable', 'Cite a settled decision associated with this finding.');
      }
    }
    if (record.type === 'review-request' || record.type === 'stage-result') {
      if (input.author.kind !== 'bot' || ![owner, lead].includes(input.author.role)) {
        throw refused('review_owner_required', 'The stage owner or TEAM_LEAD sends the review request.');
      }
      const reference = record.payload.work as { artifactId?: string; revisionId?: string } | undefined;
      if (!reference?.artifactId || !reference.revisionId) throw refused('review_work_required', 'Name the exact revision under review.');
      work = { artifactId: reference.artifactId, revisionId: reference.revisionId };
      const [visible] = (await readThreadRevisions(tx, actor, input.projectId, [work])).values();
      if (!visible || visible.type !== reviewedType) throw refused('review_work_unavailable', 'The review work is missing or unavailable.');
      if (state?.round.artifactRevisionId && (work.artifactId !== state.round.artifactId || work.revisionId !== state.round.artifactRevisionId)) {
        throw refused('review_work_changed', 'Open a new review round for a changed revision.');
      }
    }
    if (record.type === 'stage-result' || record.type === 'stage-acknowledgment') {
      if (!state?.round.artifactRevisionId || !evaluateStage(state.facts).readyForUser) {
        throw refused('review_incomplete', 'Finish the required reviews before presenting or acknowledging this stage.');
      }
      if (record.type === 'stage-result' && record.payload.mean !== evaluateStage(state.facts).mean) {
        throw refused('mean_mismatch', 'Use the current score calculated from the participants’ assessments.');
      }
      if (state.facts.stage === 'brief') {
        const [gaps] = await tx.unsafe<{ uncovered: boolean }>(`
          select exists(select 1 from bp_brief_items item join bp_brief_revisions b using(project_id,thread_id,revision)
            where b.project_id=$1 and b.thread_id=$2 and b.artifact_revision_id=$3 and (
              item.kind='open-question' or jsonb_array_length(item.area_tags)=0 or (item.kind='requirement' and not exists (
                select 1 from bp_brief_items coverage where (coverage.project_id,coverage.thread_id,coverage.revision)=
                  (item.project_id,item.thread_id,item.revision) and coverage.kind='acceptance-case' and coverage.requirement_ref=item.item_id)))) as uncovered`,
        [input.projectId, input.threadId, state.round.artifactRevisionId]);
        if (gaps?.uncovered) throw refused('brief_coverage_gap', 'The brief has an open question, an untagged item, or a requirement without an observable acceptance case.');
      }
      if (state.facts.stage === 'design') await requirePatternDecisions(tx, input, state.round.round);
      if (record.type === 'stage-acknowledgment') {
        if (!state.round.artifactId || !(await readThreadRevisions(tx, actor, input.projectId,
          [{ artifactId: state.round.artifactId, revisionId: state.round.artifactRevisionId }])).size) {
          throw refused('review_work_unavailable', 'The revision to acknowledge is unavailable.');
        }
        const [proposal] = await tx.unsafe(`select 1 from bp_thread_entries e
          cross join lateral jsonb_array_elements(e.records) record
          where e.project_id=$1 and e.thread_id=$2 and record->>'type'='stage-result'
            and record->'payload'->>'stage'=$3 and record->'payload'->>'round'=$4::text
            and record->'payload'->'work'->>'revisionId'=$5 limit 1`,
        [input.projectId, input.threadId, state.facts.stage, state.round.round, state.round.artifactRevisionId]);
        if (!proposal) throw refused('review_not_presented', 'Wait for TEAM_LEAD to present this reviewed revision.');
      }
    }
  }
  return work;
}

export async function acceptUserReviewControl(tx: ProductQuery, actor: ProductActor, thread: Thread,
  input: { key: string; type: string; payload: Record<string, unknown>; originalText?: string }, leadAssignmentId: string) {
  const config = await readEntryConfig(tx, thread.projectId);
  const business = await readBusiness(tx, thread.projectId);
  if (!config || !business?.reviewStages?.length) throw refused('review_unavailable', 'This project has no thread review configuration.');
  const type = config.types.find(type => type.id === input.type && type.producers.includes('user'));
  if (!type) throw refused('review_control_unavailable', 'This review action is unavailable.');
  const record = { type: type.id, payload: input.payload };
  const recipients: EntryInput['recipients'] = [{ kind: 'bot', assignmentId: leadAssignmentId }];
  if (type.id === 'user-decision' && input.payload.questionEntryId) {
    const [question] = await tx.unsafe<{ reporter: string; owner: string; stage: string; dependentWork: string }>(`
      select f.reporter_role as reporter,f.owner_role as owner,f.stage,q.dependent_work as "dependentWork"
      from bp_blocking_questions q join bp_review_findings f
        on (f.project_id,f.thread_id,f.entry_id)=(q.project_id,q.thread_id,q.finding_entry_id)
      where q.project_id=$1 and q.thread_id=$2 and q.source_entry_id=$3`, [thread.projectId, thread.threadId, input.payload.questionEntryId]);
    if (!question || typeof input.payload.decision !== 'string' || !input.payload.decision.trim() || input.payload.decision.length > 4000) {
      throw refused('user_decision_required', 'Give a decision that answers this blocking question.');
    }
    const assignments = await tx.unsafe<{ id: string; role: string }>(`select id,role_key as role from bp_assignments
      where project_id=$1 and native_bot_id is not null and role_key in(select jsonb_array_elements_text($2::text::jsonb))`, [thread.projectId, JSON.stringify([question.reporter, question.owner])]);
    const unique = assignments.filter(assignment => assignment.id !== leadAssignmentId);
    recipients.push(...unique.map(assignment => ({ kind: 'bot' as const, assignmentId: assignment.id })));
    record.payload = {
      questionEntryId: input.payload.questionEntryId, stage: question.stage, scope: question.dependentWork,
      decision: input.payload.decision.trim(), affectedRoles: unique.map(assignment => assignment.role),
    };
  }
  if (type.id === 'user-decision' && input.payload.subjectEntryId) {
    const [pattern] = await tx.unsafe<{ concern: string }>(`
      select p.concern from bp_pattern_decisions p
      join bp_stage_rounds r on (r.project_id,r.thread_id,r.stage,r.round)=(p.project_id,p.thread_id,p.stage,p.round)
      where p.project_id=$1 and p.thread_id=$2 and p.entry_id=$3 and r.closed_at is null`,
    [thread.projectId, thread.threadId, input.payload.subjectEntryId]);
    const upgrade = pattern ? undefined : await readUpgradeRequest(tx, thread, String(input.payload.subjectEntryId));
    if (!(pattern || upgrade) || !['accept', 'reject'].includes(String(input.payload.decision))) {
      throw refused('pattern_decision_unavailable', 'Choose whether to accept the current architecture pattern or the dependency upgrade.');
    }
    // The affected role is the one that asked: the Architect for a pattern, the Engineer for an upgrade
    const affected = pattern ? 'architect' : 'engineer';
    const [asker] = await tx.unsafe<{ id: string }>(
      'select id from bp_assignments where project_id=$1 and role_key=$2 and native_bot_id is not null', [thread.projectId, affected]);
    if (asker) recipients.push({ kind: 'bot', assignmentId: asker.id });
    record.payload = { subjectEntryId: input.payload.subjectEntryId, stage: pattern ? 'design' : 'implementation',
      scope: pattern ? pattern.concern : `Upgrade ${upgrade!.dependency} to ${upgrade!.toVersion}`,
      decision: input.payload.decision, affectedRoles: asker ? [affected] : [] };
  }
  if (type.id === 'stage-acknowledgment') {
    const stage = business.reviewStages.find(stage => stage.id === input.payload.stage);
    const owner = stage && business.workflows.flatMap(workflow => workflow.phases)
      .map(phase => phase.id === stage.sourcePhase ? business.actions.find(action => action.id === phase.action)?.role : undefined).find(Boolean);
    if (owner && owner !== business.teamLeadRole) {
      const [assignment] = await tx.unsafe<{ id: string }>(
        'select id from bp_assignments where project_id=$1 and role_key=$2 and native_bot_id is not null', [thread.projectId, owner]);
      if (assignment) recipients.push({ kind: 'bot', assignmentId: assignment.id });
    }
  }
  let entryHolder: string | undefined;
  if (type.id === 'memory-removal-request') {
    const holders = await tx.unsafe<{ id: string; role: string }>(`
      select a.id,a.role_key as role from bp_memory_entries e join bp_assignments a
        on (a.project_id,a.id)=(e.project_id,e.assignment_id)
      join bp_memory_statements s on (s.project_id,s.assignment_id,s.entry_id,s.revision)=(e.project_id,e.assignment_id,e.id,e.current_revision)
      where e.project_id=$1 and e.id=$2 and s.thread_id=$3`, [thread.projectId, input.payload.entryId, thread.threadId]);
    if (holders.length !== 1) throw refused('memory_unavailable', 'The memory entry is unavailable in this thread.');
    recipients.splice(0, recipients.length, { kind: 'bot', assignmentId: holders[0].id });
    entryHolder = holders[0].role;
  }
  const accepted = await acceptReviewEntry(tx, actor, {
    ...thread, idempotencyKey: input.key, author: { kind: 'user', userId: actor.id },
    ...(input.originalText ? { legacy: { source: 'lead-message', id: input.key } } : {}),
    recipients, summary: composeSummary(config.types, [record], input.originalText ?? type.description), records: [record],
    context: { entryHolder },
  });
  // The user's decision on an upgrade request is the approval the manifest guard reads
  if (accepted.ok && accepted.created && type.id === 'user-decision' && input.payload.subjectEntryId) {
    const upgrade = await readUpgradeRequest(tx, thread, String(input.payload.subjectEntryId));
    if (upgrade) await recordUpgradeDecision(tx, thread, accepted.entryId, upgrade, String(input.payload.decision));
  }
  return accepted;
}

export async function readThreadReviews(tx: ProductQuery, thread: Thread, actor?: ProductActor) {
  const business = await readBusiness(tx, thread.projectId);
  if (!business?.reviewStages?.length) return [];
  return Promise.all(business.reviewStages.map(async stage => {
    const state = await readStageFacts(tx, thread, stage.id);
    if (!state) return { stage: stage.id, state: 'pending' as const };
    const evaluation = evaluateStage(state.facts);
    const canReadWork = !actor || (state.round.artifactId && state.round.artifactRevisionId &&
      (await readThreadRevisions(tx, actor, thread.projectId, [{ artifactId: state.round.artifactId, revisionId: state.round.artifactRevisionId }])).size > 0);
    const [presentation] = await tx.unsafe<{ body: string }>(`
      select e.summary as body from bp_thread_entries e cross join lateral jsonb_array_elements(e.records) record
      where e.project_id=$1 and e.thread_id=$2 and record->>'type'='stage-result'
        and record->'payload'->>'stage'=$3 and record->'payload'->>'round'=$4::text
        and record->'payload'->'work'->>'revisionId'=$5
      order by e.created_at desc limit 1`, [thread.projectId, thread.threadId, stage.id, state.round.round, state.round.artifactRevisionId]);
    const openFindings = await tx.unsafe<{ owner: string; reason: string; requestedChange: string; blocking: boolean }>(`
      select owner_role as owner,reason,requested_change as "requestedChange",blocking
      from bp_review_findings where project_id=$1 and thread_id=$2 and entry_id in(select jsonb_array_elements_text($3::text::jsonb))`,
    [thread.projectId, thread.threadId, JSON.stringify(state.facts.findings.filter(finding => finding.open).map(finding => finding.id))]);
    const questions = await tx.unsafe<{ id: string; question: string; why: string; dependentWork: string }>(`
      select q.source_entry_id as id,record->'payload'->>'question' as question,record->'payload'->>'why' as why,
        q.dependent_work as "dependentWork"
      from bp_blocking_questions q join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(q.project_id,q.thread_id,q.source_entry_id)
      cross join lateral jsonb_array_elements(e.records) record
      where q.project_id=$1 and q.thread_id=$2 and q.finding_entry_id in(select jsonb_array_elements_text($3::text::jsonb)) and record->>'type'='blocking-question'`,
    [thread.projectId, thread.threadId, JSON.stringify(state.facts.findings.filter(finding => finding.open).map(finding => finding.id))]);
    const openRequests = await tx.unsafe<{ role: string; summary: string }>(`
      select a.role_key as role,left(e.summary,2000) as summary from bp_thread_deliveries d
      join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
      join bp_assignments a on (a.project_id,a.id)=(d.project_id,d.recipient_assignment_id)
      cross join lateral jsonb_array_elements(e.records) record
      where d.project_id=$1 and d.thread_id=$2 and d.state<>'Answered' and record->>'type'='review-request'
        and record->'payload'->>'stage'=$3 and record->'payload'->>'round'=$4::text`,
    [thread.projectId, thread.threadId, state.facts.stage, state.round.round]);
    const [brief] = actor && stage.id === 'brief' && state.round.artifactRevisionId ? await tx.unsafe<{
      revision: number; outcome: string; scope: string; assumptions: string[]; decisions: string[]; constraints: string[];
      cases: { id: string; action: string; conditions: string; expected: string }[];
      items: { id: string; kind: string; text: string; areas: string[] }[];
      slices: { role: string; areas: string[]; items: string[] }[];
    }>(`
      select b.revision,b.outcome,b.scope,b.assumptions,b.decisions,b.constraints,
        coalesce((select jsonb_agg(jsonb_build_object('id',item.item_id,'kind',item.kind,'text',item.text,'areas',item.area_tags) order by item.item_id)
          from bp_brief_items item where (item.project_id,item.thread_id,item.revision)=(b.project_id,b.thread_id,b.revision)),'[]'::jsonb) as items,
        coalesce((select jsonb_agg(jsonb_build_object('role',slice.participant_role,'areas',slice.areas,'items',slice.item_ids) order by slice.participant_role)
          from bp_review_slices slice where (slice.project_id,slice.thread_id,slice.brief_revision)=(b.project_id,b.thread_id,b.revision)),'[]'::jsonb) as slices,
        coalesce((select jsonb_agg(jsonb_build_object('id',item.item_id,'action',item.action,'conditions',item.conditions,'expected',item.expected) order by item.item_id)
          from bp_brief_items item where (item.project_id,item.thread_id,item.revision)=(b.project_id,b.thread_id,b.revision)
            and item.kind='acceptance-case'),'[]'::jsonb) as cases
      from bp_brief_revisions b join bp_artifacts a on (a.project_id,a.id)=(b.project_id,b.artifact_id)
      where b.project_id=$1 and b.thread_id=$2 and b.artifact_revision_id=$3 and a.status='supplied'
        and (a.allowed_user_ids is null or $4=any(a.allowed_user_ids))`, [thread.projectId, thread.threadId, state.round.artifactRevisionId, actor.id]) : [];
    const patterns = stage.id === 'design' ? await tx.unsafe<{ id: string; concern: string; kind: string; reason: string; userDecision: string | null }>(`
      select pattern.entry_id as id,pattern.concern,pattern.kind,pattern.reason,
        (select decision.decision from bp_settled_decisions decision
          where (decision.project_id,decision.thread_id,decision.subject_entry_id)=(pattern.project_id,pattern.thread_id,pattern.entry_id)
          order by decision.created_at desc,decision.entry_id desc limit 1) as "userDecision"
      from bp_pattern_decisions pattern where project_id=$1 and thread_id=$2 and stage='design' and round=$3`,
    [thread.projectId, thread.threadId, state.round.round]) : [];
    // The method each role applied, with the tool version and the evidence digest the provider recorded for this round
    const methods = !canReadWork ? [] : await tx.unsafe<{ role: string; step: string; tool: string; version: string; exitCode: number; evidence: string }>(`
      select m.role,m.method_step_id as step,m.tool_key as tool,m.tool_version as version,e.exit_code as "exitCode",left(m.result_digest,12) as evidence
      from bp_method_runs m join bp_phase_workspace_evidence e using(project_id,run_id,occurrence_id,tool_key,step)
      where m.project_id=$1 and m.thread_id=$2 and m.stage=$3 and m.round=$4
      union
      select role,step_key,tool_key,tool_version,exit_code,left(result_digest,12) from bp_method_provider_receipts
      where project_id=$1 and thread_id=$2 and stage=$3 and round=$4
      order by 1,2`, [thread.projectId, thread.threadId, stage.id, state.round.round]);
    const upgrades = stage.id === 'implementation' && canReadWork ? await tx.unsafe<{ id: string; dependency: string; toVersion: string; audit: string; userDecision: string | null }>(`
      select e.entry_id as id,record->'payload'->>'dependency' as dependency,record->'payload'->>'toVersion' as "toVersion",record->'payload'->>'audit' as audit,
        (select decision.decision from bp_settled_decisions decision
          where (decision.project_id,decision.thread_id,decision.subject_entry_id)=(e.project_id,e.thread_id,e.entry_id)
          order by decision.created_at desc,decision.entry_id desc limit 1) as "userDecision"
      from bp_thread_entries e cross join lateral jsonb_array_elements(e.records) record
      where e.project_id=$1 and e.thread_id=$2 and e.author_kind='bot' and record->>'type'='dependency-upgrade' order by e.created_at`,
    [thread.projectId, thread.threadId]) : [];
    return {
      stage: stage.id, round: state.round.round, evaluation, participants: state.facts.participants, openFindings, questions, openRequests, patterns, brief, methods, upgrades,
      awaitingAcknowledgment: Boolean(canReadWork && evaluation.readyForUser && !evaluation.advanced && presentation),
      state: evaluation.advanced ? 'acknowledged' as const : 'in-review' as const,
    };
  }));
}
