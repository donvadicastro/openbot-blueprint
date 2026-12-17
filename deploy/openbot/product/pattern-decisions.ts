import { ProductError, type ProductQuery } from './access.js';

type Thread = { projectId: string; threadId: string };
const invalid = (message: string) => new ProductError(422, 'invalid_pattern_decision', message);

export async function recordPatternDecision(tx: ProductQuery, thread: Thread, entryId: string, authorRole: string, payload: Record<string, unknown>) {
  if (authorRole !== 'architect') throw new ProductError(403, 'pattern_role_required', 'The Architect must record the design pattern decision.');
  const concern = typeof payload.concern === 'string' ? payload.concern.trim() : '';
  const reason = typeof payload.reason === 'string' ? payload.reason.trim() : '';
  const kind = String(payload.kind);
  const references = Array.isArray(payload.references) ? payload.references : [];
  const sources = Array.isArray(payload.comparableSources) ? payload.comparableSources : [];
  if (!concern || concern.length > 400 || !reason || reason.length > 4000 || !['existing','new','deviation','none-found'].includes(kind)
      || (['existing', 'deviation'].includes(kind) && !references.length) || (kind === 'new' && !sources.length)) {
    throw invalid('Name the concern, your pattern decision, the concrete reason, and the required references.');
  }
  const saved = await tx.unsafe(`
    insert into bp_pattern_decisions(project_id,thread_id,entry_id,stage,round,concern,kind,pattern_references,comparable_sources,reason)
    select $1,$2,$3,r.stage,r.round,$4,$5,$6::text::jsonb,$7::text::jsonb,$8
    from bp_stage_rounds r where r.project_id=$1 and r.thread_id=$2 and r.stage='design' and r.closed_at is null
    returning entry_id`, [thread.projectId, thread.threadId, entryId, concern, kind, JSON.stringify(references), JSON.stringify(sources), reason]);
  if (!saved.length) throw invalid('Open the current design stage before recording its pattern decision.');
}

export async function requirePatternDecisions(tx: ProductQuery, thread: Thread, round: number) {
  const decisions = await tx.unsafe<{ kind: string; accepted: boolean }>(`
    select distinct on (p.concern) p.kind,coalesce((
      select d.decision='accept' from bp_settled_decisions d
      where (d.project_id,d.thread_id,d.subject_entry_id)=(p.project_id,p.thread_id,p.entry_id)
      order by d.created_at desc,d.entry_id desc limit 1),false) as accepted
    from bp_pattern_decisions p join bp_thread_entries e on (p.project_id,p.thread_id,p.entry_id)=(e.project_id,e.thread_id,e.entry_id)
    where p.project_id=$1 and p.thread_id=$2 and p.stage='design' and p.round=$3
    order by p.concern,e.created_at desc,e.entry_id desc`, [thread.projectId, thread.threadId, round]);
  if (!decisions.length || decisions.some(decision => ['new', 'deviation'].includes(decision.kind) && !decision.accepted)) {
    throw new ProductError(409, 'design_pattern_pending', 'The design needs a recorded pattern decision and user acceptance for each new pattern or deviation.');
  }
}
