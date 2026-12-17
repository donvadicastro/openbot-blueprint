import { ProductError, type ProductActor, type ProductQuery } from './access.js';
import { rememberFeedback, type ProposalInput } from './feedback.js';
import type { ProductModule } from './module.js';
import { requireNativeBotContext, type VerifiedNativeRun } from './native-context.js';

type Callback = { name: string; args: Record<string, unknown>; actorId: string; botId: string; run: VerifiedNativeRun };
const refusal = 'Refused. Project feedback cannot be recorded for this bot turn.';
const keys = ['messageId', 'problem', 'resolution', 'appliesWhen', 'replace', 'reason', 'consolidate', 'proposal'];

/** Called only after OpenBot authenticates the native bot turn and actor. Any assigned role may remember feedback at once. */
export async function callNativeFeedbackTool(module: ProductModule, actor: ProductActor, input: Callback) {
  if (input.name !== 'project_remember_feedback') return null;
  const run = input.run, args = input.args;
  if (!run || input.actorId !== actor.id || run.actorId !== actor.id || input.botId !== run.botId ||
      typeof run.runId !== 'string' || !run.runId || run.runId.length > 200 ||
      !args || typeof args !== 'object' || Array.isArray(args) || Object.keys(args).some(key => !keys.includes(key)) ||
      typeof args.messageId !== 'string' || !args.messageId || args.messageId.length > 200 ||
      typeof args.problem !== 'string' || typeof args.resolution !== 'string' || typeof args.appliesWhen !== 'string') {
    return { text: refusal, isError: true };
  }
  try {
    async function resolve(tx: ProductQuery) {
      const context = await requireNativeBotContext(tx, actor, run, 'feedback');
      const [allowed] = await tx.unsafe<{ id: string }>(`select a.id from bp_assignments a
        join bp_projects p on p.id=a.project_id join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
        where a.project_id=$1 and a.id=$2 and a.native_bot_id=$3 and exists (
          select 1 from jsonb_array_elements(b.definition#>'{business,roles}') role
          where role->>'id'=a.role_key and role->>'agentId'=a.native_bot_id)
        for share of a,p,b`, [context.project.id, context.assignmentId, input.botId]);
      if (!allowed) throw new ProductError(403, 'project_permission_denied', refusal);
      return context;
    }
    const context = await module.database.begin(resolve);
    const result = await rememberFeedback(module, actor, { projectId: context.project.id, assignmentId: context.assignmentId, channelId: context.channelId }, {
      messageId: args.messageId, problem: args.problem, resolution: args.resolution, appliesWhen: args.appliesWhen,
      ...(args.replace !== undefined ? { replace: args.replace as string } : {}),
      ...(args.reason !== undefined ? { reason: args.reason as string } : {}),
      ...(args.consolidate !== undefined ? { consolidate: args.consolidate as string[] } : {}),
      // A rule or skill change is applied only if the signed user may manage the project; otherwise it waits for approval.
      ...(args.proposal !== undefined ? { proposal: args.proposal as ProposalInput } : {}),
    }, async tx => {
      const current = await resolve(tx);
      if (current.project.id !== context.project.id || current.assignmentId !== context.assignmentId || current.channelId !== context.channelId) {
        throw new ProductError(409, 'project_binding_changed', refusal);
      }
    });
    return { text: JSON.stringify(result), isError: false };
  } catch (error) {
    if (error instanceof ProductError) {
      const explained = error.status === 409 || error.status === 422 || error.code === 'memory_source_refused';
      return { text: explained ? error.message : refusal, isError: true };
    }
    throw error;
  }
}
