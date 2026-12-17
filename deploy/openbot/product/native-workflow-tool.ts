import { createHash } from "node:crypto";
import { ProductError, type ProductActor, type ProductQuery } from "./access.js";
import type { ProductModule } from "./module.js";
import { requireNativeBotContext, type VerifiedNativeRun } from "./native-context.js";
import { reviseWorkStrategy, saveWorkflowSelection } from "./workflow-routing.js";
import { inspectStrategy } from "./work-strategy.js";
import { decideChange } from "./monitored-changes.js";
import { requireTeamLeadTurn } from "./team-lead-threads.js";

type Callback = { name: string; args: Record<string, unknown>; botId: string; actorId: string; run: VerifiedNativeRun };
const refusal = "Refused. The Team Lead cannot prepare this workflow in the current conversation.";
const changeRefusal = "Refused. The Team Lead cannot decide on this change in the current conversation.";
const changeIdPattern = /^[a-f0-9]{64}$/;

/** A signed Team Lead turn records its decision on a monitored change: dismiss, or hold with a reason.
 * A request goes through project_prepare_workflow with the same changeId, so one validated path admits work.
 * The turn must belong to the principal whose access authorized the change, and never a delegated one. */
async function decideNativeChange(module: ProductModule, actor: ProductActor, input: Callback) {
  const run = input.run, initiator = run?.initiator, args = input.args;
  if (!run || run.handoff || (initiator !== undefined && initiator?.kind !== "person" && !["responsibility", "routine"].includes(initiator?.kind)) ||
      run.actorId !== actor.id || input.actorId !== actor.id || input.botId !== run.botId ||
      !args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some(key => !["changeId", "decision", "reason"].includes(key)) ||
      typeof args.changeId !== "string" || !changeIdPattern.test(args.changeId) || !["dismiss", "hold"].includes(args.decision as string) || typeof args.reason !== "string") {
    return { text: changeRefusal, isError: true };
  }
  const { changeId, decision, reason } = args as { changeId: string; decision: "dismiss" | "hold"; reason: string };
  try {
    const result = await module.database.begin(async tx => {
      const context = await requireNativeBotContext(tx, actor, run, "work");
      return decideChange(tx, { projectId: context.project.id, changeId, actorId: actor.id, lead: { assignmentId: context.assignmentId, botId: run.botId }, decision, reason });
    });
    return { text: JSON.stringify({ status: "recorded", state: result.state, execution: "none" }), isError: false };
  } catch (error) {
    if (error instanceof ProductError) return { text: error.status === 422 || error.status === 409 ? error.message : changeRefusal, isError: true };
    throw error;
  }
}

/** A signed Team Lead turn reads or revises the strategy of a work item its owner requested. Only a person's
 * turn qualifies: routine, memory, deployment and handoff turns cannot change what work is eligible.
 * Without a strategy the call only reads the current revision and the live eligibility of each phase. */
async function reviseNativeStrategy(module: ProductModule, actor: ProductActor, input: Callback) {
  const run = input.run, initiator = run?.initiator, args = input.args;
  const revisionRefusal = "Refused. The Team Lead cannot revise this work strategy in the current conversation.";
  if (!run || run.handoff || (initiator !== undefined && initiator?.kind !== "person") || run.actorId !== actor.id || input.actorId !== actor.id || input.botId !== run.botId ||
      typeof run.runId !== "string" || !run.runId || run.runId.length > 200 ||
      !args || typeof args !== "object" || Array.isArray(args) || Object.keys(args).some(key => !["workItemId", "strategy", "successor", "reason"].includes(key)) ||
      typeof args.workItemId !== "string" || !args.workItemId || args.workItemId.length > 200 ||
      (args.reason !== undefined && typeof args.reason !== "string")) {
    return { text: revisionRefusal, isError: true };
  }
  try {
    async function resolve(tx: ProductQuery) {
      const context = await requireNativeBotContext(tx, actor, run, "work");
      const [binding] = await tx.unsafe<{ role: string; leadRole: string }>(`select a.role_key as role,
        b.definition#>>'{business,teamLeadRole}' as "leadRole" from bp_assignments a
        join bp_projects p on p.id=a.project_id
        join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
        where a.project_id=$1 and a.id=$2 and a.native_bot_id=$3 for share of a,p,b`,
      [context.project.id, context.assignmentId, run.botId]);
      if (!binding || binding.role !== binding.leadRole) throw new ProductError(403, "project_permission_denied", revisionRefusal);
      return context;
    }
    const context = await module.database.begin(resolve);
    const workItemId = args.workItemId as string;
    if (args.strategy === undefined) {
      // Read only: the revision in force, why a review is due, and what is eligible right now.
      const view = await module.database.begin(async tx => {
        const current = await resolve(tx);
        const [owned] = await tx.unsafe<{ id: string }>("select id from bp_work_items where project_id=$1 and id=$2 and requested_by=$3 for share", [current.project.id, workItemId, actor.id]);
        if (!owned) throw new ProductError(403, "project_permission_denied", revisionRefusal);
        return inspectStrategy(tx, current.project.id, workItemId);
      });
      return { text: JSON.stringify({ status: "current", strategy: view }), isError: false };
    }
    const key = "native-strategy:" + createHash("sha256").update(JSON.stringify([run.actorId, run.botId, run.runId, workItemId])).digest("hex");
    const result = await reviseWorkStrategy(module, actor, context.project.id, {
      workItemId, strategy: args.strategy, ...(args.successor !== undefined ? { successor: args.successor as Parameters<typeof reviseWorkStrategy>[3]["successor"] } : {}),
      // Identities come from the signed run; the reason is a descriptive reference only.
      lead: { assignmentId: context.assignmentId, botId: run.botId, runId: run.runId, ...(args.reason !== undefined ? { reason: args.reason as string } : {}) },
    }, key, module.schema, async tx => {
      const current = await resolve(tx);
      if (current.project.id !== context.project.id || current.assignmentId !== context.assignmentId) throw new ProductError(409, "project_binding_changed", revisionRefusal);
    });
    return { text: JSON.stringify({ ...result, message: result.notice === "visible"
      ? "The revised strategy is recorded and explained in chat. Affected work waits for it; held actions stay held until a later revision."
      : "The revised strategy is recorded but its chat notice is not visible yet, so affected work will not start." }), isError: false };
  } catch (error) {
    if (error instanceof ProductError) return { text: error.status === 422 || error.status === 409 ? error.message : revisionRefusal, isError: true };
    throw error;
  }
}

/** A signed Team Lead turn can prepare one plan; dispatch remains a separate operation.
 * Only a turn started by a person is an explicit user request; routine, memory, deployment and
 * handoff turns cannot start operational work on their own. The plan is recorded with a signed
 * Lead request and its visible chat notice, and dispatch waits for that notice. */
export async function callNativeWorkflowTool(module: ProductModule, actor: ProductActor, input: Callback) {
  if (input.name === "project_decide_change") return decideNativeChange(module, actor, input);
  if (input.name === "project_revise_strategy") return reviseNativeStrategy(module, actor, input);
  if (input.name !== "project_prepare_workflow") return null;
  const run = input.run;
  const initiator = run?.initiator;
  // A change decision is event-driven: the turn may come from a responsibility or routine, but the
  // receipt, not the turn kind, authorizes it. Other non-person turns still cannot start work.
  const changeId = (input.args as Record<string, unknown> | undefined)?.changeId;
  const eventTurn = changeId !== undefined;
  if (!run || run.handoff || (initiator !== undefined && initiator?.kind !== "person" && !(eventTurn && ["responsibility", "routine"].includes(initiator?.kind))) ||
      run.actorId !== actor.id || input.actorId !== actor.id || input.botId !== run.botId ||
      typeof run.runId !== "string" || !run.runId || run.runId.length > 200 ||
      !input.args || typeof input.args !== "object" || Array.isArray(input.args) ||
      Object.keys(input.args).some(key => !["request", "interpretation", "reason", "messageId", "changeId", "strategy"].includes(key)) ||
      (eventTurn && (typeof changeId !== "string" || !changeIdPattern.test(changeId))) ||
      typeof input.args.request !== "string" || !input.args.interpretation || typeof input.args.interpretation !== "object" || Array.isArray(input.args.interpretation) ||
      (input.args.reason !== undefined && typeof input.args.reason !== "string") || (input.args.messageId !== undefined && typeof input.args.messageId !== "string")) {
    return { text: refusal, isError: true };
  }
  try {
    async function resolve(tx: ProductQuery) {
      const context = await requireNativeBotContext(tx, actor, run, "work");
      const [binding] = await tx.unsafe<{ role: string; leadRole: string }>(`select a.role_key as role,
        b.definition#>>'{business,teamLeadRole}' as "leadRole" from bp_assignments a
        join bp_projects p on p.id=a.project_id
        join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
        where a.project_id=$1 and a.id=$2 and a.native_bot_id=$3 for share of a,p,b`,
      [context.project.id, context.assignmentId, run.botId]);
      if (!binding || binding.role !== binding.leadRole) throw new ProductError(403, "project_permission_denied", refusal);
      const thread = !eventTurn && run.leadClaimId && run.runId
        ? await requireTeamLeadTurn(tx, { projectId: context.project.id, channelId: context.channelId,
          authorId: actor.id, botId: run.botId, runId: run.runId, claimId: run.leadClaimId })
        : eventTurn ? (await tx.unsafe<{ threadId: string; rootMessageId: string }>(`
          select h.id as "threadId",h.root_message_id as "rootMessageId"
          from bp_thread_entries e join bp_team_lead_threads h on (h.project_id,h.id)=(e.project_id,e.thread_id)
          join bp_thread_deliveries d on (d.project_id,d.thread_id,d.entry_id)=(e.project_id,e.thread_id,e.entry_id)
          where e.project_id=$1 and e.idempotency_key=$2 and e.author_kind='system' and h.author_id=$3 and h.channel_id=$4
            and d.recipient_assignment_id=$5 and d.state='Running' and d.lease_until>now()
            and e.records @> '[{"type":"monitored-change"}]'::jsonb for share of d`,
        [context.project.id, changeId, actor.id, context.channelId, context.assignmentId]))[0] : undefined;
      return { ...context, thread };
    }
    const context = await module.database.begin(resolve);
    const key = "native-workflow:" + createHash("sha256").update(JSON.stringify(eventTurn ? [run.actorId, run.botId, run.runId, changeId] : [run.actorId, run.botId, run.runId])).digest("hex");
    const result = await saveWorkflowSelection(module, actor, context.project.id, {
      channelId: context.channelId, request: input.args.request, ...(eventTurn ? { change: { id: changeId as string } } : {}),
      ...(context.thread ? { thread: context.thread } : {}),
      ...(input.args.strategy !== undefined ? { strategy: input.args.strategy } : {}),
      interpretation: input.args.interpretation as Parameters<typeof saveWorkflowSelection>[3]["interpretation"],
      // Identities come from the signed run; the message and reason are descriptive references only.
      lead: { assignmentId: context.assignmentId, botId: run.botId, runId: run.runId,
        ...(context.thread ? { messageId: context.thread.rootMessageId } : input.args.messageId !== undefined ? { messageId: input.args.messageId } : {}),
        ...(input.args.reason !== undefined ? { reason: input.args.reason } : {}) },
    }, key, module.schema, async tx => {
      const current = await resolve(tx);
      if (current.project.id !== context.project.id || current.channelId !== context.channelId || current.assignmentId !== context.assignmentId ||
          current.thread?.threadId !== context.thread?.threadId) {
        throw new ProductError(409, "project_binding_changed", refusal);
      }
    });
    return { text: JSON.stringify({ ...result, ...(result.status === "saved" ? { execution: "pending", message: result.notice === "visible"
      ? "The plan is saved and the request is visible in chat; it has not started."
      : "The plan is saved but the request notice is not visible yet, so it will not start." } : {}) }), isError: false };
  } catch (error) {
    if (error instanceof ProductError) return { text: error.status === 422 || error.status === 409 ? error.message : refusal, isError: true };
    throw error;
  }
}
