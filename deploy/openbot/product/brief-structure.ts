import type { ProductQuery } from './access.js';
import { ProductError } from './access.js';
import { contentDigest, type JsonValue } from './store.js';
import { readReviewedBrief } from './swe-brief.js';

type Thread = { projectId: string; threadId: string };

export async function saveReviewedBrief(tx: ProductQuery, thread: Thread, authorRole: string,
  sourceEntryId: string, artifact: { artifactId: string; revisionId: string }, content: Record<string, JsonValue>, areas: string[]) {
  const brief = readReviewedBrief(content, areas);
  const key = [thread.projectId, thread.threadId];
  await tx.unsafe('select pg_advisory_xact_lock(hashtextextended($1,0))', [`thread-entries:${thread.projectId}:${thread.threadId}`]);
  const [prior] = await tx.unsafe<{ revision: number; digest: string; artifactRevisionId: string }>(`
    select revision,digest,artifact_revision_id as "artifactRevisionId" from bp_brief_revisions
    where project_id=$1 and thread_id=$2 order by revision desc limit 1`, key);
  const ordered = [...brief.items].sort((left, right) => left.id.localeCompare(right.id));
  const digest = contentDigest([brief.outcome, brief.scope, ordered.map(item => ({ ...item, areas: [...new Set(item.areas)].sort() }))] as JsonValue);
  if (prior?.artifactRevisionId === artifact.revisionId) return { revision: prior.revision, changed: false };
  const revision = (prior?.revision ?? 0) + 1;
  const itemTexts = (kind: string) => JSON.stringify(brief.items.filter(item => item.kind === kind).map(item => item.text));
  await tx.unsafe(`
    insert into bp_brief_revisions(project_id,thread_id,revision,author_role,outcome,scope,decisions,constraints,assumptions,
      digest,supersedes_revision,artifact_id,artifact_revision_id,source_entry_id)
    values($1,$2,$3,$4,$5,$6,$7::text::jsonb,$8::text::jsonb,$9::text::jsonb,$10,$11,$12,$13,$14)`,
  [...key, revision, authorRole, brief.outcome, brief.scope, itemTexts('decision'), itemTexts('constraint'), itemTexts('assumption'),
    digest, prior?.revision ?? null, artifact.artifactId, artifact.revisionId, sourceEntryId]);
  await tx.unsafe(`
    insert into bp_brief_items(project_id,thread_id,revision,item_id,kind,text,area_tags,author_role,
      requirement_ref,conditions,action,expected,case_kind)
    select $1,$2,$3,item->>'id',item->>'kind',item->>'text',item->'areas',$4,
      item->>'requirement',item->>'conditions',item->>'action',item->>'expected',item->>'caseKind'
    from jsonb_array_elements($5::text::jsonb) item`, [...key, revision, authorRole, JSON.stringify(ordered)]);
  if (prior && prior.digest !== digest) await returnStagesToReview(tx, thread, 'brief', sourceEntryId);
  return { revision, changed: prior?.digest !== digest };
}

const stageOrder = ['brief', 'design', 'implementation', 'verification', 'release'];

export async function returnStagesToReview(tx: ProductQuery, thread: Thread, stage: string, sourceEntryId: string) {
  const index = stageOrder.indexOf(stage);
  if (index < 0) return;
  await tx.unsafe(`
    with closed as (
      update bp_stage_rounds set closed_at=clock_timestamp(),closed_by_entry_id=$4
      where project_id=$1 and thread_id=$2 and stage in(select jsonb_array_elements_text($3::text::jsonb)) and closed_at is null returning stage,round
    )
    insert into bp_stage_rounds(project_id,thread_id,stage,round,source_entry_id)
    select $1,$2,stage,round+1,$4 from closed`, [thread.projectId, thread.threadId, JSON.stringify(stageOrder.slice(index)), sourceEntryId]);
}

export async function readReviewedCaseIds(tx: ProductQuery, thread: Thread, artifactRevisionId: string) {
  return (await tx.unsafe<{ id: string }>(`
    select item.item_id as id from bp_brief_items item join bp_brief_revisions b
      using(project_id,thread_id,revision)
    where b.project_id=$1 and b.thread_id=$2 and b.artifact_revision_id=$3 and item.kind='acceptance-case'
    order by item.item_id`, [thread.projectId, thread.threadId, artifactRevisionId])).map(item => item.id);
}

export interface ReviewSlice { revision: number; areas: string[]; itemIds: string[] }

/**
 * Checks a brief review request against the stored brief of the work it names. Every item must carry an area tag, which is
 * reported to the sender (TEAM_LEAD) before review starts, and each item the request carries must exist and match one of the
 * areas it names. A request for work with no stored brief has no slice to check.
 */
export async function readReviewSlice(tx: ProductQuery, thread: Thread, revisionId: string, areas: string[], itemIds: string[]): Promise<ReviewSlice | undefined> {
  const [brief] = await tx.unsafe<{ revision: number }>(`
    select revision from bp_brief_revisions where project_id=$1 and thread_id=$2 and artifact_revision_id=$3 order by revision desc limit 1`,
  [thread.projectId, thread.threadId, revisionId]);
  if (!brief) return undefined;
  const items = await tx.unsafe<{ id: string; areas: string[] }>(`
    select item_id as id,area_tags as areas from bp_brief_items where project_id=$1 and thread_id=$2 and revision=$3`,
  [thread.projectId, thread.threadId, brief.revision]);
  const untagged = items.filter(item => !item.areas.length).map(item => item.id).sort();
  if (untagged.length) throw new ProductError(409, 'brief_items_untagged', `The brief is incomplete: tag ${untagged.join(', ')} with an area before review starts.`);
  const outside = itemIds.filter(id => !items.some(item => item.id === id && item.areas.some(area => areas.includes(area))));
  if (outside.length) throw new ProductError(422, 'review_slice_invalid', `Carry only brief items that match the named areas: ${outside.join(', ')} do not.`);
  return { revision: brief.revision, areas, itemIds };
}

/** Stores the slice each reviewer received. The full brief stays readable by everyone through its artifact. */
export async function recordReviewSlices(tx: ProductQuery, thread: Thread, requestEntryId: string, slice: ReviewSlice, roles: string[]) {
  for (const role of roles) {
    await tx.unsafe(`
      insert into bp_review_slices(project_id,thread_id,request_entry_id,participant_role,brief_revision,areas,item_ids)
      values($1,$2,$3,$4,$5,$6::text::jsonb,$7::text::jsonb) on conflict do nothing`,
    [thread.projectId, thread.threadId, requestEntryId, role, slice.revision, JSON.stringify(slice.areas), JSON.stringify(slice.itemIds)]);
  }
}
