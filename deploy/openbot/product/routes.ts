import { Hono, type MiddlewareHandler } from "hono";
import { sql } from "drizzle-orm";
import type { ChannelStore } from "../channels/routes";
import { readinessOperations } from "./readiness.js";
import type { AppVariables } from "../auth/guards";
import { ProductError, requireProject } from "./access.js";
import { authorizedTeamLeadChannel } from "./canonical-chat.js";
import { projectOperations } from "./projects.js";
import { archiveProject } from "./archive.js";
import { decideGuidanceProposal, recordGuidance } from "./feedback.js";
import { readConversationNotices, readProjectHistory, type HistoryReader } from "./project-history.js";
import type { ProductModule } from "./module.js";
import { migrateLegacyProjects } from "./legacy-projects.js";
import { listWorkItems, readQaReceipt, readWorkItem } from "./work-query.js";
import { reconcileWorkflow, readWorkflowEngineState } from "./workflow-reconcile.js";
import { answerWorkflowDecision } from "./workflow-decision.js";
import { streamSSE } from "hono/streaming";
import { chatStateEvent, readChatProjection } from "./chat-events.js";
import { declareInterests } from "./monitored-changes.js";
import { ingestSignal, type SourceSignal } from "./monitor-sources.js";
import { acceptTeamLeadMessage, acceptTeamLeadReviewControl, listTeamLeadThreads, readTeamLeadThread, readThreadReport, referenceTeamLeadDecision } from "./team-lead-threads.js";
import { cancelWorkDependency, declareWorkDependency } from "./work-dependencies.js";
import { authorizeOutcomeRetirement } from "./outcome-retirements.js";

function disableRequestTimeout(env: unknown, request: Request) {
  if (!env || typeof env !== "object" || !("server" in env)) return;
  const server = env.server;
  if (server && typeof server === "object" && "timeout" in server && typeof server.timeout === "function") server.timeout(request, 0);
}

export function createProductRoutes(module: ProductModule, requireUser: MiddlewareHandler<{ Variables: AppVariables }>, channels: ChannelStore) {
  const projects = projectOperations(module, async ({ actor, projectId, assignmentId, nativeBotId }) => {
    await channels.create(actor, [nativeBotId], async (transaction, channel) => {
      await transaction.execute(sql`insert into bp_conversations (project_id,native_channel_id,team_lead_assignment_id) values (${projectId},${channel.id},${assignmentId})`);
    });
  });
  const readiness = readinessOperations(module, channels.productReadiness);
  const routes = new Hono<{ Variables: AppVariables }>();
  routes.use("*", requireUser);
  routes.onError((error, context) => {
    if (error instanceof ProductError) return context.json({ error: error.message, code: error.code }, error.status);
    console.error("Product request failed", error instanceof Error ? error.name : "unknown");
    return context.json({ error: "The project operation could not complete." }, 500);
  });
  routes.get("/blueprint", async context => {
    await module.ensure(context.var.actor);
    return context.json({ id: module.definition.id, version: module.definition.version, business: module.definition.business,
      agents: module.definition.agents.map(({ id, name }) => ({ id, name })) });
  });
  routes.post("/blueprints", async context => {
    const result = await module.publish(context.var.actor, await context.req.json().catch(() => null));
    return context.json({ key: result.key, version: result.version, digest: result.digest }, 201);
  });
  routes.post("/legacy/:legacyId/import", async context => {
    const body = await context.req.json().catch(() => null);
    if (!body || !Array.isArray(body.channelIds) || body.channelIds.length > 200 ||
        body.channelIds.some((id: unknown) => typeof id !== 'string' || !id || id.length > 200) ||
        new Set(body.channelIds).size !== body.channelIds.length) {
      throw new ProductError(422, 'invalid_legacy_selection', 'Select the previous conversations to import.');
    }
    if (!channels.teamSetup) throw new ProductError(404, 'legacy_project_not_found', 'Previous project not found.');
    const actor = context.var.actor;
    const groups = await channels.teamSetup.listProjects(actor.id);
    const group = groups.find(item => item.id === context.req.param('legacyId'));
    if (!group || body.channelIds.some((id: string) => !group.conversations.some(item => item.channelId === id))) {
      throw new ProductError(404, 'legacy_project_not_found', 'Previous project or conversation not found.');
    }
    const selected = { ...group, conversations: group.conversations.filter(item => body.channelIds.includes(item.channelId)) };
    await migrateLegacyProjects(module, actor, [selected], (input, key) => projects.create(actor, input, key), { manual: true });
    const installationId = await module.ensure(actor);
    const [mapping] = await module.database.unsafe<{ projectId: string }>(`select project_id as "projectId" from bp_legacy_project_groups
      where installation_id=$1 and owner_id=$2 and legacy_key=$3`, [installationId, actor.id, group.id]);
    if (!mapping) throw new ProductError(409, 'legacy_project_unavailable', 'The previous project could not be imported.');
    const imported = await requireProject(module.database, actor, mapping.projectId);
    const teamLeadChannelId = await authorizedTeamLeadChannel(module.database, actor, imported.id, (await module.definitionFor(imported)).business!.teamLeadRole);
    return context.json({ projectId: mapping.projectId, teamLeadChannelId, imported: selected.conversations.map(item => item.channelId) });
  });
  routes.get("/", async context => {
    await module.ensure(context.var.actor);
    let legacyPending = 0;
    if (channels.teamSetup) {
      const actor = context.var.actor;
      const groups = await channels.teamSetup.listProjects(actor.id);
      for (const group of groups) {
        try { await migrateLegacyProjects(module, actor, [group], (input, key) => projects.create(actor, input, key)); }
        catch (error) {
          if (!(error instanceof ProductError)) throw error;
          legacyPending++;
        }
      }
    }
    return context.json({ projects: await module.store.listProjects(context.var.actor), legacyPending });
  });
  routes.post("/", async context => {
    const body = await context.req.json().catch(() => null);
    if (!body || typeof body.name !== "string") throw new ProductError(422, "invalid_project", "Enter a project name.");
    const project = await projects.create(context.var.actor, body, context.req.header("idempotency-key") ?? "");
    return context.json({ project }, 201);
  });
  routes.post("/:id/initialization", async context => {
    const body = await context.req.json().catch(() => null);
    if (!body || !body.artifacts || typeof body.artifacts !== "object" || Array.isArray(body.artifacts)) {
      throw new ProductError(422, "invalid_artifacts", "Supply the project artifacts.");
    }
    try {
      // VM startup and five sequential specialist turns can exceed the HTTP idle timeout.
      disableRequestTimeout(context.env, context.req.raw);
      const project = await projects.initialize(context.var.actor, context.req.param("id"), body.artifacts);
      return context.json({ project, readiness: await readiness.refresh(context.var.actor, context.req.param("id")) });
    } catch (error) {
      const blockers = ["artifact_required", "source_required", "workspace_unavailable", "workspace_binding_changed", "workspace_path_too_long", "readiness_stale"];
      if (!(error instanceof ProductError) || error.status !== 409 || !blockers.includes(error.code)) throw error;
      return context.json({ error: error.message, code: error.code, retryable: error.code !== "workspace_binding_changed",
        readiness: await readiness.inspect(context.var.actor, context.req.param("id")) }, 409);
    }
  });
  routes.get("/:id/blueprint", async context => {
    const project = await requireProject(module.database, context.var.actor, context.req.param("id"));
    const definition = await module.definitionFor(project);
    return context.json({ id: definition.id, version: definition.version, business: definition.business,
      agents: definition.agents.map(({ id, name }) => ({ id, name })) });
  });
  routes.get("/:id/history", async context => {
    const limit = context.req.query("limit"), cursor = context.req.query("cursor");
    if (limit !== undefined && !/^\d{1,3}$/.test(limit)) throw new ProductError(422, "invalid_history_request", "Request a page of 1 to 100 messages.");
    // The reader is installed by the native app; without it history fails closed instead of guessing origins.
    const reader = (channels as ChannelStore & { productHistory?: HistoryReader }).productHistory;
    context.header("Cache-Control", "no-store");
    return context.json(await readProjectHistory(module.database, context.var.actor, context.req.param("id"),
      { ...(cursor ? { cursor } : {}), ...(limit !== undefined ? { pageSize: Number(limit) } : {}) }, reader));
  });
  routes.get("/:id/report", async context => {
    const projectId = context.req.param("id"), actor = context.var.actor;
    const unavailable = () => new ProductError(404,"project_report_not_found","Project report is unavailable.");
    const ref = context.req.query("ref");
    if (!ref || ref.length>1800) throw unavailable();
    let location: unknown;
    try { location = JSON.parse(ref); } catch { throw unavailable(); }
    const validId = (id: unknown): id is string => typeof id==="string" && id.length>0 && id.length<=200 && !id.includes("\0");
    if (!Array.isArray(location)) throw unavailable();
    const [kind,...parts] = location;
    let report;
    if (kind==="thread" && parts.length===6) {
      const [channelId,threadId,messageId,direction,format,index] = parts;
      if (!validId(channelId) || !validId(threadId) || !validId(messageId) ||
        (direction!=="request" && direction!=="reply") || (format!=="record" && format!=="artifact") ||
        !Number.isInteger(index) || index<0 || index>5) throw unavailable();
      report = await module.database.begin(tx=>readThreadReport(tx,actor,projectId,channelId,threadId,messageId,direction,format,index));
    } else if (kind==="work" && parts.length===4) {
      const [workItemId,runId,viewId,revisionId] = parts;
      if (!validId(workItemId) || !validId(runId) || !validId(viewId) || !validId(revisionId)) throw unavailable();
      const projection = await readChatProjection(module,actor,projectId,workItemId,runId,viewId,revisionId);
      const record = projection.records.find(item=>item.revisionId===revisionId);
      if (!record) throw unavailable();
      report = { type:record.type,payload:record.fields,revisionId,workItemId,runId };
    } else throw unavailable();
    const qaRun = report.type==="qa-evidence" && report.workItemId && report.runId
      ? (await readWorkItem(module,actor,projectId,report.workItemId)).runs.find(run=>run.id===report.runId) : undefined;
    const receiptIds = [...new Set(qaRun?.qaProgress.flatMap(item=>
      item.evidenceAvailable===true && typeof item.evidenceId==="string" ? [item.evidenceId] : []) ?? [])];
    context.header("Cache-Control","no-store");
    return context.json({ ...report,receiptIds });
  });
  routes.get("/:id/chat-notices/:channelId", async context => {
    context.header("Cache-Control", "no-store");
    return context.json(await readConversationNotices(module.database, context.var.actor, context.req.param("id"), context.req.param("channelId")));
  });
  routes.get("/:id/team-lead/:channelId/threads", async context => {
    const { id, channelId } = context.req.param();
    context.header("Cache-Control", "no-store");
    return context.json(await module.database.begin(tx => listTeamLeadThreads(tx, context.var.actor, id, channelId,
      context.req.query("cursor"))));
  });
  routes.get("/:id/team-lead/:channelId/threads/:threadId", async context => {
    const { id, channelId, threadId } = context.req.param();
    context.header("Cache-Control", "no-store");
    return context.json(await module.database.begin(tx => readTeamLeadThread(tx, context.var.actor, id, channelId, threadId)));
  });
  routes.post("/:id/team-lead/:channelId/messages", async context => {
    const { id, channelId } = context.req.param();
    if (!channels.productLeadThreads) throw new ProductError(409, "thread_runner_unavailable", "The Team Lead thread runner is unavailable.");
    const body: unknown = await context.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body) ||
        Object.keys(body).some(key => !["messageId", "threadId", "text"].includes(key))) {
      throw new ProductError(422, "invalid_thread_message", "Enter a message for the Team Lead.");
    }
    return context.json(await module.database.begin(tx => acceptTeamLeadMessage(tx, context.var.actor, id, channelId,
      body as Parameters<typeof acceptTeamLeadMessage>[4])), 202);
  });
  routes.post("/:id/team-lead/:channelId/threads/:threadId/references", async context => {
    const { id, channelId, threadId } = context.req.param();
    const body: unknown = await context.req.json().catch(() => null);
    return context.json(await module.database.begin(tx => referenceTeamLeadDecision(tx, context.var.actor, id, channelId,
      threadId, body as Parameters<typeof referenceTeamLeadDecision>[5])), 201);
  });
  routes.post("/:id/team-lead/:channelId/threads/:threadId/review", async context => {
    const { id, channelId, threadId } = context.req.param();
    if (!channels.productLeadThreads) throw new ProductError(409, "thread_runner_unavailable", "The Team Lead thread runner is unavailable.");
    const body: unknown = await context.req.json().catch(() => null);
    const result = await module.database.begin(tx => acceptTeamLeadReviewControl(tx, context.var.actor, id, channelId, threadId, body));
    if (!result.ok) return context.json({ error: result.rejection.rule }, 422);
    return context.json(result, 202);
  });
  routes.get("/:id/readiness", async context => context.json(await readiness.inspect(context.var.actor, context.req.param("id"))));
  routes.put("/:id/interests/:assignmentId", async context => {
    const body = await context.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProductError(422, "invalid_interests", "Supply a version and interest set.");
    return context.json(await declareInterests(module, context.var.actor, context.req.param("id"), {
      assignmentId: context.req.param("assignmentId"), expectedVersion: body.expectedVersion, items: body.items,
    }));
  });
  routes.post("/:id/monitor-observations", async context => {
    const actor = context.var.actor, projectId = context.req.param("id");
    await requireProject(module.database, actor, projectId, "manage");
    const raw = await context.req.text().catch(() => "");
    let body: unknown;
    if (raw.length <= 8192) {
      try { body = JSON.parse(raw); } catch { /* Invalid observations are rejected below. */ }
    }
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProductError(422, "invalid_signal", "Supply one monitored change observation.");
    return context.json(await ingestSignal(module, actor, { ...body, projectId } as SourceSignal));
  });
  routes.post("/:id/readiness", async context => {
    disableRequestTimeout(context.env, context.req.raw);
    return context.json(await readiness.refresh(context.var.actor, context.req.param("id")));
  });
  routes.post("/:id/archive", async context => context.json({ project: await archiveProject(module, context.var.actor, context.req.param("id")) }));
  routes.get("/:id/work-items", async context => {
    const workItemId = context.req.query("workItemId");
    if (workItemId !== undefined && !/^[a-zA-Z0-9_-]{1,200}$/.test(workItemId)) {
      throw new ProductError(404, "work_item_not_found", "Work item not found.");
    }
    return context.json({ workItems: await listWorkItems(module, context.var.actor, context.req.param("id"), workItemId) });
  });
  routes.get("/:id/work-items/:workItemId", async context => context.json({ workItem: await readWorkItem(module, context.var.actor, context.req.param("id"), context.req.param("workItemId")) }));
  routes.get("/:id/work-items/:workItemId/runs/:runId/qa-receipts/:evidenceId", async context => {
    const { id,workItemId,runId,evidenceId } = context.req.param();
    const receipt = await readQaReceipt(module,context.var.actor,id,workItemId,runId,evidenceId);
    context.header("Cache-Control","no-store");
    context.header("X-Content-Type-Options","nosniff");
    return context.text(`QA test-run receipt\nExit code ${receipt.exitCode}\n\nStandard output\n${receipt.stdout}\n\nStandard error\n${receipt.stderr}\n`);
  });
  routes.post("/:id/runs/:runId/dependencies", async context => {
    const {id,runId} = context.req.param();
    const body: unknown = await context.req.json().catch(() => null);
    const result = await module.database.begin(tx => declareWorkDependency(tx,context.var.actor,id,runId,
      body as Parameters<typeof declareWorkDependency>[4]));
    return context.json(result,result.recorded ? 201 : 409);
  });
  routes.delete("/:id/runs/:runId/dependencies/:threadId/:resultType", async context => {
    const {id,runId,threadId,resultType} = context.req.param();
    return context.json(await module.database.begin(tx => cancelWorkDependency(tx,context.var.actor,id,runId,threadId,resultType)));
  });
  routes.post("/:id/runs/:runId/outcome-retirements", async context => {
    const {id,runId} = context.req.param();
    const body: unknown = await context.req.json().catch(() => null);
    return context.json(await module.database.begin(tx => authorizeOutcomeRetirement(tx,context.var.actor,id,runId,
      body as Parameters<typeof authorizeOutcomeRetirement>[4])),201);
  });
  routes.get('/:id/work-items/:workItemId/runs/:runId/views/:viewId/events', async context => {
    const actor = context.var.actor;
    const { id, workItemId, runId, viewId } = context.req.param();
    // Resolve before opening the stream so hidden resources produce a 404.
    await readChatProjection(module, actor, id, workItemId, runId, viewId);
    context.header('Cache-Control', 'no-store');
    return streamSSE(context, async stream => {
      let previous: unknown | undefined;
      let stopped = false;
      stream.onAbort(() => { stopped = true; });
      // A bounded stream makes reconnects start from a fresh authorized snapshot.
      for (let iteration = 0; iteration < 40 && !stopped; iteration++) {
        let projection: unknown;
        try {
          // The native guard checks the current session and role with cookie
          // caching disabled; do not retain authority from stream creation.
          let authenticated = false;
          await requireUser(context, async () => { authenticated = true; });
          if (!authenticated || context.var.actor.id !== actor.id) throw new Error('Session unavailable');
          projection = await readChatProjection(module, context.var.actor, id, workItemId, runId, viewId);
        }
        catch {
          // Clear previously displayed data if access or its backing resource disappears.
          if (previous !== undefined) await stream.writeSSE({ data: JSON.stringify({ type: 'STATE_SNAPSHOT', snapshot: null }) });
          return;
        }
        const event = chatStateEvent(previous, projection);
        if (event) await stream.writeSSE({ data: JSON.stringify(event) });
        // A comment frame keeps a quiet stream from hitting the server's idle timeout; clients ignore it
        else if (iteration % 3 === 2) await stream.write(': keepalive\n\n');
        previous = projection;
        await stream.sleep(1500);
      }
    });
  });
  routes.get("/:id/work-items/:workItemId/runs/:runId/status", async context => context.json(await readWorkflowEngineState(module, context.var.actor, context.req.param("id"), context.req.param("workItemId"), context.req.param("runId"))));
  routes.post("/:id/work-items/:workItemId/runs/:runId/reconcile", async context => context.json(await reconcileWorkflow(module, context.var.actor, context.req.param("id"), context.req.param("workItemId"), context.req.param("runId"))));
  routes.post("/:id/work-items/:workItemId/runs/:runId/decisions/:decisionId", async context => {
    const body = await context.req.json().catch(() => null);
    if (!body || typeof body !== 'object' || Array.isArray(body) || Object.keys(body).some(key => !['value','threadId'].includes(key)) ||
        (body.threadId !== undefined && (typeof body.threadId !== 'string' || !/^[a-zA-Z0-9_-]{1,200}$/.test(body.threadId)))) {
      throw new ProductError(422, 'invalid_decision', 'Choose one of the available options.');
    }
    return context.json(await answerWorkflowDecision(module, context.var.actor, context.req.param('id'), context.req.param('workItemId'), context.req.param('runId'), context.req.param('decisionId'), body.value, body.threadId));
  });
  routes.post("/:id/assignments/:assignmentId/feedback", async context => {
    const body = await context.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body)) throw new ProductError(422, "invalid_feedback", "Provide feedback and its source.");
    const result = await recordGuidance(module, context.var.actor, context.req.param("id"), context.req.param("assignmentId"), body,
      context.req.header("idempotency-key") ?? "", channels.productFeedbackTranscript);
    return context.json({ memory: result });
  });
  routes.post("/:id/assignments/:assignmentId/guidance-proposals/:proposalId/decision", async context => {
    const body = await context.req.json().catch(() => null);
    if (!body || typeof body !== "object" || Array.isArray(body) || Object.keys(body).some(key => !["decision", "expectedBaseRevision"].includes(key))) {
      throw new ProductError(422, "invalid_proposal_decision", "Choose to apply or reject the proposal.");
    }
    return context.json({ proposal: await decideGuidanceProposal(module, context.var.actor, context.req.param("id"), context.req.param("assignmentId"),
      context.req.param("proposalId"), body.decision, body.expectedBaseRevision) });
  });
  return routes;
}
