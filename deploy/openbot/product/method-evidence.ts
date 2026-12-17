import { ProductError, type ProductQuery } from './access.js';
import type { Method } from './contract/types.js';

type MethodRun = { step: string; tool: string; version: string; exitCode: number };

export function missingMethodSteps(method: Method, runs: MethodRun[]) {
  return method.steps.filter(step => step.required && !runs.some(run =>
    run.step === step.id && run.tool === step.tool && Boolean(run.version) && run.exitCode === 0));
}

export async function requireMethodEvidence(tx: ProductQuery, thread: { projectId: string; threadId: string }, method: Method, round: number) {
  const runs = await tx.unsafe<MethodRun>(`
    select m.method_step_id as step,m.tool_key as tool,m.tool_version as version,e.exit_code as "exitCode"
    from bp_method_runs m join bp_phase_workspace_evidence e using(project_id,run_id,occurrence_id,tool_key,step)
    where m.project_id=$1 and m.thread_id=$2 and m.stage=$3 and m.round=$4 and m.role=$5
    union all
    select step_key as step,tool_key as tool,tool_version as version,exit_code as "exitCode"
    from bp_method_provider_receipts
    where project_id=$1 and thread_id=$2 and stage=$3 and round=$4 and role=$5`,
  [thread.projectId, thread.threadId, method.stage, round, method.role]);
  const missing = missingMethodSteps(method, runs);
  if (missing.length) throw new ProductError(409, 'method_evidence_missing',
    `Provider evidence is missing for ${missing.map(step => step.id).join(', ')}. Ask the responsible role to complete the method or identify the blocker.`);
}
