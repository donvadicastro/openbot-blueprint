import { createHash } from "node:crypto";
import { ProductError, requireProject, type ProductActor, type ProductQuery } from "./access.js";
import type { ProductModule } from "./module.js";
import { contentDigest, type JsonValue } from "./store.js";
import { validateSchema, type Schema } from "./contract/schema.js";
import { validateInterest } from "./contract/business.js";
import type { EntryConfig } from "./thread-entries.js";
import type { BusinessContract, BusinessInterest } from "./contract/types.js";

/** The fields interests match on. Payloads and private evidence never enter a receipt. */
export type Observation =
  | { kind: "file"; path: string; change: "created" | "modified" | "deleted"; revision?: string }
  | { kind: "metric"; metric: string; value: number; previousValue: number; window: string }
  | { kind: "queue"; queue: string; event: string };

type Declaration = {
  assignmentId: string; interestId: string; version: number; kind: Observation["kind"];
  scope: Record<string, unknown>; condition: Record<string, unknown>; digest: string; registeredBy: string;
};

export type ChangeEvaluation = { projectId: string; changeId: string; leadAssignmentId: string; leadBotId: string; principalId: string; summary: JsonValue };
export type InterestAccessIssue = "project-not-operational" | "principal-access-lost" | "source-unavailable" | "source-restricted";

const invalidInterests = (message = "The declared interests are not valid.") => new ProductError(422, "invalid_interests", message);
const changeUnavailable = () => new ProductError(409, "change_unavailable", "This change is not waiting for a Team Lead decision.");
const leadRequired = () => new ProductError(403, "project_permission_denied", "Only the project's Team Lead can decide on a change.");

function bounded(value: unknown, max: number) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) throw invalidInterests();
  return value.trim();
}

function inPath(path: string, scope: string) {
  if (scope === ".") return true;
  const base = scope.endsWith("/") ? scope.slice(0, -1) : scope;
  return path === base || path.startsWith(`${base}/`);
}

function crosses(operator: unknown, threshold: unknown, value: number) {
  if (typeof threshold !== "number" || !Number.isFinite(threshold) || !Number.isFinite(value)) return false;
  return operator === ">" ? value > threshold : operator === ">=" ? value >= threshold : operator === "<" ? value < threshold : operator === "<=" ? value <= threshold : false;
}

/** Whether one declared interest qualifies an observation. A metric qualifies only on a transition into its condition. */
export function interestMatches(declaration: Pick<Declaration, "kind" | "scope" | "condition">, observation: Observation): boolean {
  if (declaration.kind !== observation.kind) return false;
  const { scope, condition } = declaration;
  if (observation.kind === "file") {
    const paths = Array.isArray(scope.paths) ? scope.paths : [];
    return paths.some(path => typeof path === "string" && inPath(observation.path, path)) && (condition.change === "any" || condition.change === observation.change);
  }
  if (observation.kind === "metric") {
    return scope.metric === observation.metric && crosses(condition.operator, condition.threshold, observation.value) &&
      !crosses(condition.operator, condition.threshold, observation.previousValue);
  }
  return scope.queue === observation.queue && condition.event === observation.event;
}

/**
 * Active declarations that are watching this source right now. Each row is checked against current
 * permissions: the project is Operational, the registering principal still reads and works in the
 * project, the source artifact is supplied and readable by that principal, and the declaration
 * belongs to its assignment's latest set. Anything uncertain is excluded.
 */
async function authorizedDeclarations(tx: ProductQuery, projectId: string, artifactId: string, kind: Observation["kind"]) {
  return tx.unsafe<Declaration>(`select d.assignment_id as "assignmentId", d.interest_id as "interestId", d.version, d.source_kind as kind,
      d.scope, d.condition, d.declaration_digest as digest, d.registered_by as "registeredBy"
    from bp_monitor_declarations d
    join bp_monitor_sets s on s.project_id=d.project_id and s.assignment_id=d.assignment_id and s.version=d.version
    join bp_assignments asg on asg.project_id=d.project_id and asg.id=d.assignment_id
    join bp_projects p on p.id=d.project_id and p.state='Operational'
    join bp_artifacts a on a.project_id=d.project_id and a.type_key=d.artifact_type and a.id=$2 and a.status='supplied'
    join bp_memberships m on m.project_id=d.project_id and m.user_id=d.registered_by
    where d.project_id=$1 and d.status='Active' and d.source_kind=$3
      and 'read'=any(m.permissions) and 'work'=any(m.permissions)
      and (a.allowed_user_ids is null or d.registered_by=any(a.allowed_user_ids))
      and s.version=(select max(latest.version) from bp_monitor_sets latest where latest.project_id=d.project_id and latest.assignment_id=d.assignment_id)
    order by d.assignment_id, d.interest_id
    for share of d, s, asg, p, a, m`, [projectId, artifactId, kind]);
}

/** The current, authorized declarations an observation qualifies for. Empty means nothing may start. */
export async function matchingDeclarations(tx: ProductQuery, projectId: string, artifactId: string, observation: Observation) {
  const declarations = await authorizedDeclarations(tx, projectId, artifactId, observation.kind);
  return declarations.filter(declaration => interestMatches(declaration, observation));
}

/**
 * Persist a durable qualifying receipt for an authorized observation. The id derives from project,
 * source and occurrence, so a repeated or concurrent delivery meets the same row and changes nothing,
 * except that a held or suspended receipt returns to evaluation with its authority recomputed.
 * An observation that matches no current, authorized declaration records nothing.
 */
export async function recordQualifyingChange(tx: ProductQuery, input: {
  projectId: string; artifactId: string; occurrenceKey: string; occurredAt: string; observation: Observation; summary: Record<string, JsonValue>;
}) {
  const occurrenceKey = bounded(input.occurrenceKey, 200), artifactId = bounded(input.artifactId, 200);
  const matches = await matchingDeclarations(tx, input.projectId, artifactId, input.observation);
  if (!matches.length) return { recorded: false as const, reason: "no-authorized-interest" as const };
  const id = createHash("sha256").update(JSON.stringify([input.projectId, artifactId, occurrenceKey])).digest("hex");
  const matched = matches.map(item => ({ assignmentId: item.assignmentId, interestId: item.interestId, version: item.version, digest: item.digest }));
  const [row] = await tx.unsafe<{ id: string; state: string; inserted: boolean }>(`insert into bp_monitor_changes(project_id,id,source_artifact_id,source_kind,occurrence_key,
      occurred_at,observation,summary,matched,principal_id)
    values($1,$2,$3,$4,$5,$6::timestamptz,$7::text::jsonb,$8::text::jsonb,$9::text::jsonb,$10)
    on conflict (project_id,id) do update set state='Pending',reason=null,matched=excluded.matched,principal_id=excluded.principal_id,
      evaluation_attempts=0,evaluation_next_attempt_at=now(),evaluation_lease_until=null,updated_at=now()
      where bp_monitor_changes.state in ('Held','Suspended')
    returning id,state,(xmax=0) as inserted`,
  [input.projectId, id, artifactId, input.observation.kind, occurrenceKey, input.occurredAt, JSON.stringify(input.observation),
    JSON.stringify(input.summary), JSON.stringify(matched), matches[0].registeredBy]);
  if (row) return { recorded: true as const, id, created: row.inserted, state: row.state };
  const [existing] = await tx.unsafe<{ state: string }>("select state from bp_monitor_changes where project_id=$1 and id=$2", [input.projectId, id]);
  return { recorded: true as const, id, created: false, state: existing?.state ?? "Pending" };
}

/** Event evaluation is enabled only once Team Lead requests, their notices and phase coverage exist. */
async function admissionReady(tx: ProductQuery) {
  const [row] = await tx.unsafe<{ ready: boolean }>(`select to_regclass('bp_lead_requests') is not null and to_regclass('bp_lead_request_phases') is not null
    and to_regclass('bp_chat_notices') is not null as ready`);
  return row?.ready === true;
}

/**
 * Hand one pending receipt to the project's Team Lead for a decision. Authority is recomputed every
 * time: with no current authorized interest the receipt is suspended and nothing is requested. The
 * Lead's decision comes back through the signed Lead path, which rechecks authority again. A delivery
 * that fails backs the receipt off and returns it to Pending. Without a configured delivery nothing runs.
 */
export async function dispatchPendingChange(module: ProductModule, deliver?: (input: ChangeEvaluation) => Promise<void>) {
  if (!deliver) return false;
  let attempted: { projectId: string; id: string } | undefined;
  try {
    const outcome = await module.database.begin(async (tx): Promise<ChangeEvaluation | "settled" | null> => {
      if (!await admissionReady(tx)) return null;
      const [row] = await tx.unsafe<{ projectId: string; id: string; artifactId: string; observation: Observation; summary: JsonValue; principalId: string; attempts: number }>(
        `select project_id as "projectId",id,source_artifact_id as "artifactId",observation,summary,principal_id as "principalId",evaluation_attempts as attempts
        from bp_monitor_changes
        where (state='Pending' or (state='Evaluating' and evaluation_lease_until<now())) and evaluation_next_attempt_at<=now()
        order by received_at,project_id,id limit 1 for update skip locked`);
      if (!row) return null;
      attempted = row;
      const settle = (state: "Held" | "Suspended", reason: string) => tx.unsafe(`update bp_monitor_changes set state=$3,reason=$4,evaluation_lease_until=null,updated_at=now()
        where project_id=$1 and id=$2`, [row.projectId, row.id, state, reason]).then(() => "settled" as const);
      const matches = await matchingDeclarations(tx, row.projectId, row.artifactId, row.observation);
      if (!matches.length) return settle("Suspended", "No current, authorized interest matches this change.");
      if (row.attempts >= 10) return settle("Held", "The Team Lead evaluation could not be delivered.");
      const principalId = matches.some(item => item.registeredBy === row.principalId) ? row.principalId : matches[0].registeredBy;
      const [lead] = await tx.unsafe<{ id: string; botId: string }>(`select a.id,a.native_bot_id as "botId" from bp_assignments a
        join bp_projects p on p.id=a.project_id
        join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
        where a.project_id=$1 and a.role_key=b.definition#>>'{business,teamLeadRole}' order by a.id limit 1 for share of a,p,b`, [row.projectId]);
      if (!lead) return settle("Held", "The project has no Team Lead assignment.");
      await tx.unsafe(`update bp_monitor_changes set state='Evaluating',principal_id=$3,evaluation_attempts=evaluation_attempts+1,
        evaluation_lease_until=now()+interval '5 minutes',updated_at=now() where project_id=$1 and id=$2`, [row.projectId, row.id, principalId]);
      // A reviewed blueprint receives the change as a system entry; the Lead runs only from the claimed delivery of that entry
      const { readEntryConfig } = await import("./thread-entries.js");
      const config = await readEntryConfig(tx, row.projectId);
      if (config?.types.some(type => type.id === "monitored-change")) {
        const posted = await postChangeEntry(tx, config, { projectId: row.projectId, changeId: row.id, leadAssignmentId: lead.id, principalId });
        return posted ? "settled" : settle("Held", "The registering principal cannot access the Team Lead chat.");
      }
      return { projectId: row.projectId, changeId: row.id, leadAssignmentId: lead.id, leadBotId: lead.botId, principalId, summary: row.summary };
    });
    if (!outcome) return false;
    if (outcome !== "settled") await deliver(outcome);
    return true;
  } catch (error) {
    if (attempted) await module.database.unsafe(`update bp_monitor_changes set state=case when state='Evaluating' then 'Pending' else state end,
      evaluation_next_attempt_at=now()+interval '30 seconds',evaluation_lease_until=null,updated_at=now()
      where project_id=$1 and id=$2 and state in ('Pending','Evaluating')`, [attempted.projectId, attempted.id]);
    throw error;
  }
}

/**
 * Record the change in the registering principal's Team Lead chat as a system entry addressed to the Lead. The thread keeps
 * the chat channel, so only members of that chat read it. The Lead's decision still comes back through the signed Lead path.
 * Returns false when the principal can no longer reach the chat.
 */
async function postChangeEntry(tx: ProductQuery, config: EntryConfig,
  input: { projectId: string; changeId: string; leadAssignmentId: string; principalId: string }) {
  const [chat] = await tx.unsafe<{ channelId: string }>(`select pc.native_channel_id as "channelId" from bp_project_chats pc
    join bp_assignments a on (a.project_id,a.id)=(pc.project_id,pc.team_lead_assignment_id)
    join channel_agents ca on ca.channel_id=pc.native_channel_id and ca.agent_id=a.native_bot_id
    join channel_memberships cm on cm.channel_id=pc.native_channel_id and cm.user_id=$3
    join channels c on c.id=pc.native_channel_id and c.deleted_at is null
    where pc.project_id=$1 and pc.team_lead_assignment_id=$2 for share of pc,a,ca,cm,c`, [input.projectId, input.leadAssignmentId, input.principalId]);
  if (!chat) return false;
  const { acceptEntry } = await import("./thread-entries.js");
  const threadId = createHash("sha256").update(JSON.stringify([input.projectId, "monitored-change", input.changeId])).digest("hex");
  await tx.unsafe(`insert into bp_team_lead_threads(project_id,id,channel_id,root_message_id,author_id)
    values($1,$2,$3,$4,$5) on conflict do nothing`, [input.projectId, threadId, chat.channelId, threadId, input.principalId]);
  const result = await acceptEntry(tx, config, {
    projectId: input.projectId, threadId, idempotencyKey: input.changeId, author: { kind: "system" },
    recipients: [{ kind: "bot", assignmentId: input.leadAssignmentId }],
    summary: "A monitored project change is ready for Team Lead evaluation.",
    records: [{ type: "monitored-change", payload: { changeId: input.changeId } }],
  });
  if (!result.ok) throw new ProductError(409, "change_delivery_refused", "The monitored change could not be recorded in the thread.");
  await tx.unsafe(`update bp_monitor_changes set evaluation_lease_until=now()+make_interval(mins=>$3::integer),updated_at=now()
    where project_id=$1 and id=$2`, [input.projectId, input.changeId, config.limits.leaseMinutes ?? 40]);
  return true;
}

type LeadIdentity = { assignmentId: string; botId: string };

async function requireLead(tx: ProductQuery, projectId: string, lead: LeadIdentity) {
  const [found] = await tx.unsafe<{ id: string }>(`select a.id from bp_assignments a
    join bp_projects p on p.id=a.project_id
    join bp_blueprint_versions b on b.blueprint_key=p.blueprint_key and b.version=p.blueprint_version
    where a.project_id=$1 and a.id=$2 and a.native_bot_id=$3 and a.role_key=b.definition#>>'{business,teamLeadRole}' and p.state='Operational'
    for share of a,p,b`, [projectId, lead.assignmentId, lead.botId]);
  if (!found) throw leadRequired();
}

async function lockChange(tx: ProductQuery, projectId: string, changeId: string) {
  const [change] = await tx.unsafe<{ state: string; principalId: string; artifactId: string; observation: Observation }>(`select state,principal_id as "principalId",
      source_artifact_id as "artifactId",observation from bp_monitor_changes where project_id=$1 and id=$2 for update`, [projectId, changeId]);
  return change;
}

/**
 * Record the Team Lead's dismiss or hold decision. Only the signed project Lead, acting for the
 * receipt's principal, can decide a receipt waiting for evaluation. Repeating the same decision
 * returns it; a different one after it settled is refused.
 */
export async function decideChange(tx: ProductQuery, input: { projectId: string; changeId: string; actorId: string; lead: LeadIdentity;
  decision: "dismiss" | "hold"; reason: string }) {
  const reason = bounded(input.reason, 2000), state = input.decision === "dismiss" ? "Dismissed" : input.decision === "hold" ? "Held" : undefined;
  if (!state) throw invalidInterests("A decision must be dismiss, hold or request.");
  await requireLead(tx, input.projectId, input.lead);
  const change = await lockChange(tx, input.projectId, input.changeId);
  if (!change || change.principalId !== input.actorId) throw changeUnavailable();
  if (change.state === state) return { changeId: input.changeId, state };
  if (change.state !== "Evaluating") throw changeUnavailable();
  await tx.unsafe(`update bp_monitor_changes set state=$3,reason=$4,decided_by_assignment_id=$5,evaluation_lease_until=null,updated_at=now()
    where project_id=$1 and id=$2`, [input.projectId, input.changeId, state, reason, input.lead.assignmentId]);
  return { changeId: input.changeId, state };
}

/**
 * Link a validated Lead request to the change that triggered it, in the request's own transaction.
 * The change must still be waiting for, or already accepted by, this Lead for this principal, and a
 * current authorized interest must still match. One accepted change can carry several distinct requests.
 */
export async function acceptChange(tx: ProductQuery, input: { projectId: string; changeId: string; actorId: string; lead: LeadIdentity; requestId: string }) {
  await requireLead(tx, input.projectId, input.lead);
  const change = await lockChange(tx, input.projectId, bounded(input.changeId, 64));
  if (!change || change.principalId !== input.actorId || !["Evaluating", "Accepted"].includes(change.state)) throw changeUnavailable();
  const current = await matchingDeclarations(tx, input.projectId, change.artifactId, change.observation);
  if (!current.some(item => item.registeredBy === input.actorId)) throw new ProductError(409, "change_unavailable", "The change no longer matches a current, authorized interest.");
  await tx.unsafe(`insert into bp_monitor_change_requests(project_id,change_id,request_id) values($1,$2,$3) on conflict do nothing`, [input.projectId, input.changeId, input.requestId]);
  await tx.unsafe(`update bp_monitor_changes set state='Accepted',reason=null,decided_by_assignment_id=$3,evaluation_lease_until=null,updated_at=now()
    where project_id=$1 and id=$2 and state='Evaluating'`, [input.projectId, input.changeId, input.lead.assignmentId]);
  return { changeId: input.changeId };
}

/** A change's notice-safe trigger line, or null when the request did not come from a change. */
export async function changeTrigger(tx: ProductQuery, projectId: string, changeId: string) {
  const [row] = await tx.unsafe<{ summary: Record<string, JsonValue>; matched: { interestId: string }[]; occurredAt: string }>(`select summary,matched,occurred_at as "occurredAt"
    from bp_monitor_changes where project_id=$1 and id=$2`, [projectId, changeId]);
  return row ?? null;
}

// ---- Declarations -------------------------------------------------------------------------------------------

function declarationDigest(assignmentId: string, interest: BusinessInterest) {
  return contentDigest({ assignmentId, interest } as unknown as JsonValue);
}

async function insertSet(tx: ProductQuery, input: { projectId: string; assignmentId: string; version: number; origin: "blueprint" | "project";
  registeredBy: string; interests: BusinessInterest[] }) {
  await tx.unsafe(`update bp_monitor_declarations set status='Retired' where project_id=$1 and assignment_id=$2 and status='Active'`, [input.projectId, input.assignmentId]);
  await tx.unsafe("insert into bp_monitor_sets(project_id,assignment_id,version,origin,registered_by) values($1,$2,$3,$4,$5)",
    [input.projectId, input.assignmentId, input.version, input.origin, input.registeredBy]);
  for (const interest of input.interests) {
    await tx.unsafe(`insert into bp_monitor_declarations(project_id,assignment_id,interest_id,version,artifact_type,source_kind,scope,condition,declaration_digest,registered_by)
      values($1,$2,$3,$4,$5,$6,$7::text::jsonb,$8::text::jsonb,$9,$10)`,
    [input.projectId, input.assignmentId, interest.id, input.version, interest.source.artifactType, interest.source.kind, JSON.stringify(interest.scope),
      JSON.stringify(interest.condition), declarationDigest(input.assignmentId, interest), input.registeredBy]);
  }
}

/**
 * Register blueprint-default declaration sets for assignments that have none, including the explicit
 * empty set. The caller is an authorized project manager and becomes the registering principal. A
 * default whose source is not supplied yet is stored anyway and reported as an access issue.
 */
export async function seedDefaultInterests(tx: ProductQuery, projectId: string, business: BusinessContract, actorId: string,
  assignments: { id: string; roleKey: string }[]) {
  const existing = await tx.unsafe<{ assignmentId: string }>("select distinct assignment_id as \"assignmentId\" from bp_monitor_sets where project_id=$1", [projectId]);
  const seeded = new Set((existing ?? []).map(row => row.assignmentId));
  for (const assignment of assignments) {
    if (seeded.has(assignment.id)) continue;
    const role = business.roles.find(item => item.id === assignment.roleKey);
    const interests = role?.interests?.items ?? [];
    if (!role || interests.some(interest => validateInterest(business, role.id, interest).length)) continue;
    await insertSet(tx, { projectId, assignmentId: assignment.id, version: 1, origin: "blueprint", registeredBy: actorId, interests });
  }
}

/**
 * Replace one assignment's declared interests with a new version. The registering principal needs
 * project management access and read access to every source; the set is validated like a blueprint
 * default. The expected version prevents lost updates, and repeating the identical set is a no-op.
 */
export async function declareInterests(module: ProductModule, actor: ProductActor, projectId: string,
  input: { assignmentId: string; expectedVersion: number; items: BusinessInterest[] }) {
  if (!input || typeof input !== "object" || !Number.isInteger(input.expectedVersion) || input.expectedVersion < 0 || !Array.isArray(input.items) || input.items.length > 50) throw invalidInterests();
  const assignmentId = bounded(input.assignmentId, 200);
  return module.database.begin(async tx => {
    await tx.unsafe("select pg_advisory_xact_lock(hashtextextended($1,0))", [JSON.stringify(["monitor", projectId, assignmentId])]);
    const project = await requireProject(tx, actor, projectId, "manage");
    if (project.state === "Archived") throw new ProductError(409, "project_archived", "This project is archived.");
    const business = (await module.definitionFor(project)).business;
    if (!business) throw invalidInterests();
    const [assignment] = await tx.unsafe<{ roleKey: string }>('select role_key as "roleKey" from bp_assignments where project_id=$1 and id=$2 for share', [projectId, assignmentId]);
    if (!assignment) throw new ProductError(404, "assignment_not_found", "Assignment not found.");
    const shape = validateSchema({ version: input.expectedVersion + 1, items: input.items }, { $ref: "#/$defs/businessInterests" } as Schema, module.schema as Schema);
    if (shape.length) throw invalidInterests();
    const ids = new Set(input.items.map(item => item.id));
    if (ids.size !== input.items.length) throw invalidInterests("Each interest needs its own identifier.");
    for (const interest of input.items) {
      if (validateInterest(business, assignment.roleKey, interest).length) throw invalidInterests();
      // A project-level change only watches a source that is supplied and readable by its registrant.
      const [source] = await tx.unsafe<{ id: string }>(`select id from bp_artifacts where project_id=$1 and type_key=$2 and status='supplied'
        and (allowed_user_ids is null or $3=any(allowed_user_ids)) for share`, [projectId, interest.source.artifactType, actor.id]);
      if (!source) throw new ProductError(422, "interest_source_unavailable", "Each source must be supplied and readable by the registering user.");
    }
    const [current] = await tx.unsafe<{ version: number }>("select max(version) as version from bp_monitor_sets where project_id=$1 and assignment_id=$2", [projectId, assignmentId]);
    const version = Number(current?.version ?? 0);
    if (version !== input.expectedVersion) {
      const wanted = input.items.map(item => declarationDigest(assignmentId, item)).sort();
      const stored = await tx.unsafe<{ digest: string }>(`select declaration_digest as digest from bp_monitor_declarations where project_id=$1 and assignment_id=$2 and version=$3 and registered_by=$4`,
        [projectId, assignmentId, version, actor.id]);
      if (version === input.expectedVersion + 1 && stored.map(row => row.digest).sort().join() === wanted.join()) return { assignmentId, version, changed: false };
      throw new ProductError(409, "interests_changed", "The declared interests changed. Review the current set and try again.");
    }
    await insertSet(tx, { projectId, assignmentId, version: version + 1, origin: "project", registeredBy: actor.id, interests: input.items });
    return { assignmentId, version: version + 1, changed: true };
  });
}

// ---- Readiness exposure -------------------------------------------------------------------------------------

export type WorkerInterests = {
  version: number | null;
  declarations: { id: string; kind: string; artifactType: string; scope: Record<string, unknown>; condition: Record<string, unknown>; origin: string }[];
  accessIssues: { interestId: string; reason: InterestAccessIssue }[];
  restricted: number;
};

/**
 * Current declarations per assignment for one viewer. A declaration on a source the viewer cannot
 * read is counted, not described. Access issues are computed live from current permissions and are
 * shown only to project managers.
 */
export async function readWorkerInterests(db: ProductQuery, viewerId: string, projectId: string, canManage: boolean) {
  const rows = await db.unsafe<{ assignmentId: string; interestId: string; version: number; kind: string; artifactType: string; scope: Record<string, unknown>;
    condition: Record<string, unknown>; origin: string; viewerCanRead: boolean; operational: boolean; principalAccess: boolean; sourceSupplied: boolean; principalCanRead: boolean }>(
  `select d.assignment_id as "assignmentId", d.interest_id as "interestId", d.version, d.source_kind as kind, d.artifact_type as "artifactType", d.scope, d.condition, s.origin,
      coalesce(bool_or(a.allowed_user_ids is null or $2=any(a.allowed_user_ids)), true) as "viewerCanRead",
      p.state='Operational' as operational,
      exists(select 1 from bp_memberships m where m.project_id=d.project_id and m.user_id=d.registered_by and 'read'=any(m.permissions) and 'work'=any(m.permissions)) as "principalAccess",
      coalesce(bool_or(a.status='supplied'), false) as "sourceSupplied",
      coalesce(bool_or(a.status='supplied' and (a.allowed_user_ids is null or d.registered_by=any(a.allowed_user_ids))), false) as "principalCanRead"
    from bp_monitor_declarations d
    join bp_monitor_sets s on s.project_id=d.project_id and s.assignment_id=d.assignment_id and s.version=d.version
    join bp_projects p on p.id=d.project_id
    left join bp_artifacts a on a.project_id=d.project_id and a.type_key=d.artifact_type
    where d.project_id=$1 and d.status='Active'
      and s.version=(select max(latest.version) from bp_monitor_sets latest where latest.project_id=d.project_id and latest.assignment_id=d.assignment_id)
    group by d.assignment_id, d.interest_id, d.version, d.source_kind, d.artifact_type, d.scope, d.condition, s.origin, p.state, d.project_id, d.registered_by
    order by d.assignment_id, d.interest_id`, [projectId, viewerId]);
  const sets = await db.unsafe<{ assignmentId: string; version: number }>(`select assignment_id as "assignmentId", max(version) as version
    from bp_monitor_sets where project_id=$1 group by assignment_id`, [projectId]);
  const byAssignment = new Map<string, WorkerInterests>();
  for (const set of sets ?? []) byAssignment.set(set.assignmentId, { version: Number(set.version), declarations: [], accessIssues: [], restricted: 0 });
  for (const row of rows ?? []) {
    const entry = byAssignment.get(row.assignmentId);
    if (!entry || typeof row.interestId !== "string") continue;
    if (!row.viewerCanRead) { entry.restricted++; continue; }
    entry.declarations.push({ id: row.interestId, kind: row.kind, artifactType: row.artifactType, scope: row.scope, condition: row.condition, origin: row.origin });
    const reason: InterestAccessIssue | undefined = !row.operational ? "project-not-operational" : !row.principalAccess ? "principal-access-lost"
      : !row.sourceSupplied ? "source-unavailable" : !row.principalCanRead ? "source-restricted" : undefined;
    if (canManage && reason) entry.accessIssues.push({ interestId: row.interestId, reason });
  }
  return byAssignment;
}
