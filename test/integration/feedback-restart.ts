import { SQL } from 'bun';
import { productDatabaseFromNative } from '/app/server/src/product/store.ts';
import { createProductModule } from '/app/server/src/product/module.ts';
import { currentGuidance } from '/app/server/src/product/feedback.ts';

// A separate process reads the same database after the writing process exits.
const client = new SQL({ hostname: 'postgres', port: 5432, username: 'postgres', password: 'probe', database: 'postgres' });
const database = productDatabaseFromNative({ $client: client });
const module = await createProductModule(database, '/fixture');
if (!module) throw Error('project module did not restart');
const [entry] = await database.unsafe<{ projectId: string; assignmentId: string; id: string }>(`
  select e.project_id as "projectId",e.assignment_id as "assignmentId",e.id
  from bp_memory_entries e join bp_memory_revisions r on (r.project_id,r.assignment_id,r.entry_id,r.revision)=(e.project_id,e.assignment_id,e.id,e.current_revision)
  where e.current_revision=3 and r.guidance='Include reproduction steps only for intermittent failures.'`);
if (!entry) throw Error('corrected memory was not persisted');
const guidance = await currentGuidance(module, { id: 'owner', role: 'admin' }, entry.projectId, entry.assignmentId);
if (!guidance.some(item => item.id === entry.id && item.revision === 3)) throw Error('restarted module did not reload corrected memory');
// Superseded and duplicate guidance survive a restart as one current revision
const [dedupe] = await database.unsafe<{ current: number; total: number }>(`select max(e.current_revision)::int as current,count(*)::int as total
  from bp_memory_entries e join bp_memory_revisions r on (r.project_id,r.assignment_id,r.entry_id,r.revision)=(e.project_id,e.assignment_id,e.id,e.current_revision)
  where e.project_id=$1 and e.assignment_id=$2 and r.guidance='Answer in plain language with one example.'`, [entry.projectId, entry.assignmentId]);
if (dedupe?.current !== 2 || dedupe.total !== 1) throw Error('superseded guidance was not persisted as a single current revision');
const dedupeCurrent = await currentGuidance(module, { id: 'owner', role: 'admin' }, entry.projectId, entry.assignmentId);
if (dedupeCurrent.some(item => item.guidance === 'Answer in plain language.')) throw Error('superseded guidance was reloaded as current');
if (process.env.LIVE_SWE_QA && process.env.LIVE_WORKFLOW_MODEL) {
  const swe = await createProductModule(database, '/swe-fixture');
  if (!swe) throw Error('SWE project module did not restart');
  const [qa] = await database.unsafe<{ projectId: string; assignmentId: string }>(`
    select o.project_id as "projectId",o.assignment_id as "assignmentId" from bp_phase_occurrences o
    join bp_assignments a on a.project_id=o.project_id and a.id=o.assignment_id
    where o.run_id='live-qa' and o.phase_key='verify' and a.role_key='qa'`);
  if (!qa) throw Error('Live QA assignment was not restored');
  const current = await currentGuidance(swe, { id: 'owner', role: 'admin' }, qa.projectId, qa.assignmentId);
  const correction = current.find(item => item.source?.messageId === 'qa-plan-correction');
  if (correction?.revision !== 2 || !correction.guidance.includes('Reproduce: ') ||
      current.some(item => item.source?.messageId === 'qa-plan-style')) throw Error('Restarted QA assignment lost its corrected guidance');
  console.log('Verified the live QA assignment reloads only its current plan-format preference.');
}
await client.close();
console.log('Verified project feedback is reloaded by a new server process.');
