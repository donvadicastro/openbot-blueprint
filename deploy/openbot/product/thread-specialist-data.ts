import { ProductError, type ProductActor, type ProductQuery } from './access.js';
import { validateSchema, type Schema } from './contract/schema.js';
import { roleMayReadArtifact, type ArtifactRoleGrant, type JsonValue } from './store.js';

type Payload = Record<string, JsonValue>;
type RevisionRef = { artifactId: string; revisionId: string };
export type ThreadData = { records?: { type: string; payload: Payload }[]; artifacts?: RevisionRef[] };
type ThreadModel = ArtifactRoleGrant & { schema: Schema };
type VisibleRevision = RevisionRef & { type: string; payload: Payload | null };

const invalid = (message: string) => new ProductError(422, 'invalid_thread_data', message);
export const qaThreadModel = {
  type: 'object', additionalProperties: false, required: ['scope', 'checks'], properties: {
    scope: { type: 'string', minLength: 1, maxLength: 400 },
    checks: { type: 'array', minItems: 1, maxItems: 40, items: {
      type: 'object', additionalProperties: false,
      required: ['id','name','method','status','observed'], properties: {
        id: { type:'string', minLength:1, maxLength:100 }, name: { type:'string', minLength:1, maxLength:200 },
        method: { enum:['manual','automated'] }, status: { enum:['passed','failed','blocked','not-run'] },
        criticality: { enum:['critical','non-critical'] },
        expected: { type:'string', maxLength:1000 }, observed: { type:'string', maxLength:1000 },
      },
    } },
    gaps: { type:'array', maxItems:20, items:{ type:'string', minLength:1, maxLength:300 } },
  },
} as const;

export function qaThreadRecord(payload: Payload): Payload {
  if (validateSchema(payload,qaThreadModel as unknown as Schema).length) throw invalid('Provide a QA scope and scenario results with their method, status, and observations.');
  const checks = payload.checks as { id:string; name:string; status:string; observed:string; expected?:string; criticality?:string }[];
  const gaps = payload.gaps as string[] | undefined;
  if (checks.length>40 || String(payload.scope).length>400 || (gaps && (gaps.length>20 || gaps.some(gap=>gap.length>300))) ||
      checks.some(check=>check.id.length>100 || check.name.length>200 || check.observed.length>1000 || (check.expected?.length ?? 0)>1000)) {
    throw invalid('Keep QA coverage to forty scenarios and twenty gaps with concise descriptions.');
  }
  if (new Set(checks.map(check=>check.id)).size !== checks.length || checks.some(check=>check.status!=='not-run' && !check.observed.trim())) {
    throw invalid('QA scenario IDs must be distinct and executed or blocked scenarios need observations.');
  }
  const passed = checks.filter(check=>check.status==='passed').length;
  const failed = checks.filter(check=>check.status==='failed').length;
  const blocked = checks.filter(check=>check.status==='blocked').length;
  const verdict = checks.some(check=>check.status==='failed' && check.criticality!=='non-critical') ? 'failed'
    : passed!==checks.length || gaps?.length ? 'warning' : 'passed';
  return { ...payload, verdict, coverage:{ planned:checks.length, executed:passed+failed, passed,failed,blocked,notRun:checks.length-passed-failed-blocked } };
}

export async function readSpecialistModels(tx:ProductQuery, projectId:string) {
  const [row] = await tx.unsafe<{ leadRole:string; models:ThreadModel[] }>(`
    select b.definition#>>'{business,teamLeadRole}' as "leadRole",b.definition#>'{business,artifactTypes}' as models
    from bp_projects p join bp_blueprint_versions b on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version)
    where p.id=$1`,[projectId]);
  return row ?? { leadRole:'',models:[] };
}

export function threadModelsFor(models:ThreadModel[], sender:string, recipient:string) {
  return models.filter(model=>model.producers.includes(sender) && roleMayReadArtifact(model,recipient));
}

function refKey(ref:RevisionRef) { return JSON.stringify([ref.artifactId,ref.revisionId]); }

export async function readThreadRevisions(tx:ProductQuery, actor:ProductActor, projectId:string, references:RevisionRef[]) {
  if (!references.length) return new Map<string,VisibleRevision>();
  const rows = await tx.unsafe<VisibleRevision>(`
    select r.artifact_id as "artifactId",r.id as "revisionId",a.type_key as type,
      case when octet_length(r.payload::text) <= 16000 then r.payload end as payload
    from jsonb_to_recordset($3::text::jsonb) as link("artifactId" text,"revisionId" text)
    join bp_artifact_revisions r on r.project_id=$1 and (r.artifact_id,r.id)=(link."artifactId",link."revisionId")
    join bp_artifacts a on (a.project_id,a.id)=(r.project_id,r.artifact_id)
    where a.status='supplied' and (a.allowed_user_ids is null or $2=any(a.allowed_user_ids))`,[projectId,actor.id,JSON.stringify(references)]);
  return new Map(rows.map(row=>[refKey(row),row]));
}

export async function readThreadArtifactChunk(tx:ProductQuery, actor:ProductActor, projectId:string, ref:RevisionRef, offset:number) {
  const [row] = await tx.unsafe<{ content:string; length:number }>(`
    select substring(r.payload::text from $5::integer+1 for 12000) as content,length(r.payload::text) as length
    from bp_artifact_revisions r join bp_artifacts a on (a.project_id,a.id)=(r.project_id,r.artifact_id)
    where (r.project_id,r.artifact_id,r.id)=($1,$2,$3) and a.status='supplied'
      and (a.allowed_user_ids is null or $4=any(a.allowed_user_ids))`,[projectId,ref.artifactId,ref.revisionId,actor.id,offset]);
  if (!row) throw new ProductError(404,'thread_artifact_unavailable','The attached revision is unavailable.');
  const end = offset + [...row.content].length;
  return { ...ref,offset,json:row.content,nextOffset:end<row.length ? end : null };
}

export function projectThreadData(data:ThreadData, visible:Map<string,VisibleRevision>) {
  const artifacts = (data.artifacts ?? []).map(ref=>visible.get(refKey(ref)));
  if (artifacts.some(artifact=>!artifact)) return null;
  return { records:data.records ?? [], artifacts:artifacts.filter(artifact=>artifact!==undefined) };
}

export async function validateThreadData(tx:ProductQuery, actor:ProductActor, projectId:string, data:ThreadData,
  models:ThreadModel[], sender:string, recipient:string, qaReply=false) {
  const records = data.records ?? [], artifacts = data.artifacts ?? [];
  if (records.length>6 || artifacts.length>6 || Buffer.byteLength(JSON.stringify(data))>48_000 ||
      new Set(artifacts.map(refKey)).size!==artifacts.length) throw invalid('Share up to six distinct records and six artifact revisions in a message.');
  const allowed = threadModelsFor(models,sender,recipient);
  const normalized = records.map(record=>{
    if (record.type==='qa-verification') {
      if (!qaReply || sender!=='qa') throw invalid('QA verification records are sent by the QA specialist.');
      return { type:record.type,payload:qaThreadRecord(record.payload) };
    }
    const model = allowed.find(model=>model.id===record.type);
    if (!model || validateSchema(record.payload,model.schema).length) throw invalid('Use an allowed record type and its declared data model.');
    return record;
  });
  const visible = await readThreadRevisions(tx,actor,projectId,artifacts);
  const projected = projectThreadData({ records:normalized,artifacts },visible);
  if (!projected || projected.artifacts.some(artifact=>{
    const model = models.find(model=>model.id===artifact.type);
    return !roleMayReadArtifact(model,sender) || !roleMayReadArtifact(model,recipient);
  })) throw new ProductError(404,'thread_artifact_unavailable','An artifact revision is unavailable to one of the participants.');
  return { stored:{ records:normalized,artifacts },projected };
}
