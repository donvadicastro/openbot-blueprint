import { ProductError, requireProject, type ProductActor } from "./access.js";
import type { ProductModule } from "./module.js";
import { authorizedTeamLeadChannel } from "./canonical-chat.js";
import { contentDigest, type JsonValue } from "./store.js";
import { workspaceCall } from "./workspace.js";
import { readWorkerInterests, seedDefaultInterests, type WorkerInterests } from "./monitored-changes.js";
import {
  WORKER_STATE_PRESENTATION, normalizeReadinessIssues, normalizeWorkerCapabilities, workerReadinessState,
  type ReadinessIssue, type WorkerCapability, type WorkerReadinessState,
} from "./contract/readiness.js";

type Assignment = { id: string; roleKey: string; nativeBotId: string; revision: number };
type Artifact = { typeKey: string; source: Record<string, unknown>; status: string };
type Workspace = { providerId: string | null; sourceRevision: string | null; state: string };
type Check = { id: string; kind: string; artifactType?: string };

/**
 * The OpenBot adapter invokes this callback under the assigned bot's project
 * context. A successful response must represent the bot's own check, not an
 * inference from the owner's access or the presence of a configuration.
 */
export type ReadinessProbe = (input: {
  projectId: string;
  assignmentId: string;
  nativeBotId: string;
  roleKey: string;
  actorId: string;
  checks: Check[];
  artifacts: Artifact[];
  workspace: Workspace | null;
}) => Promise<{
  ready: boolean; checks: { id: string; passed: boolean; evidence: string }[]; reason?: string;
  /** Optional startup summary. Old probes and reports omit it. */
  capabilities?: WorkerCapability[]; issues?: ReadinessIssue[];
}>;

type ReadinessReport = {
  assignmentId: string;
  assignmentRevision: number;
  inputDigest: string;
  status: "Ready" | "Blocked";
  evidence: { reason?: string; checks: { id: string; passed: boolean; evidence: string }[] };
  capabilities: WorkerCapability[];
  issues: ReadinessIssue[];
  environmentRevision: string;
  artifactRevision: string;
};

type ReportRow = {
  assignmentId: string; assignmentRevision: number; inputDigest: string | null;
  status: "Ready" | "Blocked" | "Pending"; evidence: unknown;
  roleKey: string; checkedAt: string | null;
  capabilities?: WorkerCapability[]; issues?: ReadinessIssue[];
  environmentRevision?: string | null; artifactRevision?: string | null;
};

type WorkerAction = { id: "check-readiness" | "supply-artifacts"; label: string };

export function readinessOperations(module: ProductModule, probe?: ReadinessProbe) {
  return {
    async inspect(actor: ProductActor, projectId: string) {
      const project = await requireProject(module.database, actor, projectId);
      const definition = await module.definitionFor(project);
      const reports = await module.database.unsafe<ReportRow>(`
        select a.id as "assignmentId", a.revision as "assignmentRevision",
          case when r.assignment_revision=a.revision then r.input_digest else null end as "inputDigest",
          case when r.assignment_revision=a.revision then r.status else 'Pending' end as status,
          case when r.assignment_revision is null then '{"reason":"Waiting for the assigned bot to report readiness.","checks":[]}'::jsonb
            when r.assignment_revision<>a.revision then '{"reason":"The bot assignment changed; readiness must be checked again.","checks":[]}'::jsonb
            else r.evidence end as evidence,
          a.role_key as "roleKey", case when r.assignment_revision=a.revision then r.checked_at else null end as "checkedAt",
          case when r.assignment_revision=a.revision then r.capabilities else '[]'::jsonb end as capabilities,
          case when r.assignment_revision=a.revision then r.issues else '[]'::jsonb end as issues,
          case when r.assignment_revision=a.revision then r.environment_revision else null end as "environmentRevision",
          case when r.assignment_revision=a.revision then r.artifact_revision else null end as "artifactRevision"
        from bp_assignments a left join bp_readiness r on r.project_id=a.project_id and r.assignment_id=a.id
        where a.project_id=$1 order by a.role_key
      `, [projectId]);
      const [workspace] = await module.database.unsafe<Workspace & { reason: string | null; excludedPaths: string[]; excludesUncommittedChanges: boolean }>(`
        select provider_id as "providerId", source_revision as "sourceRevision", state, reason,
          excluded_paths as "excludedPaths", excludes_uncommitted_changes as "excludesUncommittedChanges"
        from bp_project_vms where project_id=$1
      `, [projectId]);
      // Expose the channel only while project and channel access are current.
      const nativeChannelId = await authorizedTeamLeadChannel(module.database, actor, projectId, definition.business!.teamLeadRole);
      const artifacts = await module.database.unsafe<{ typeKey: string }>(
        "select type_key as \"typeKey\" from bp_artifacts where project_id=$1 and status='supplied'", [projectId],
      );
      const existingArtifacts = await module.database.unsafe<{ typeKey: string }>(
        'select type_key as "typeKey" from bp_artifacts where project_id=$1', [projectId],
      );
      const visibleArtifacts = await module.database.unsafe<{ typeKey: string; source: Record<string, unknown>; status: string }>(
        'select type_key as "typeKey", source, status from bp_artifacts where project_id=$1 and (allowed_user_ids is null or $2 = any(allowed_user_ids)) order by type_key',
        [projectId, actor.id],
      );
      const present = new Set(artifacts.map(artifact => artifact.typeKey));
      const missingArtifacts = definition.business!.initialization.requiredArtifacts.filter(type => !present.has(type));
      const stale = definition.business!.roles.filter(role => role.requiredForReadiness !== false).some(role =>
        !reports.some(report => report.roleKey === role.id && report.status === "Ready")) ||
        missingArtifacts.length > 0 || (definition.business!.initialization.workspace.kind === "vm" && workspace?.state !== "Ready");
      const visibleProject = project.state === "Operational" && stale ? { ...project, state: "Initializing" as const } : project;
      const visibleTypes = new Set(visibleArtifacts.map(artifact => artifact.typeKey));
      const hiddenTypes = new Set(existingArtifacts.map(artifact => artifact.typeKey).filter(type => !visibleTypes.has(type)));
      // Existing reports may have been created before role filtering, and their
      // digest covers every artifact. Do not expose them while any input is hidden.
      const visibleReports = hiddenTypes.size ? reports.map(report => ({ ...report, inputDigest: null,
        capabilities: [], issues: [], environmentRevision: null, artifactRevision: null,
        evidence: { reason: "Some readiness details are restricted.", checks: [] } })) : reports;
      const visibleWorkspace = workspace ? {
        ...workspace,
        ...(visibleArtifacts.some(artifact => artifact.typeKey === "source-code") ? {} : {
          excludedPaths: [], excludesUncommittedChanges: false, sourceRevision: null,
          reason: workspace.reason ? "Workspace details are unavailable." : null,
        }),
      } : null;

      // One display entry per configured role; the status is derived from the unredacted report
      const canManage = project.state !== "Archived" && project.permissions?.includes("manage") === true;
      const sharedBlocker = sharedWorkerBlocker({
        missingArtifacts, vm: definition.business!.initialization.workspace.kind === "vm",
        workspace: visibleWorkspace, canManage,
      });
      // Declared interests and their current access issues, computed from current permissions
      const interests = await readWorkerInterests(module.database, actor.id, projectId, canManage);
      const workers = definition.business!.roles.map(role => {
        const index = reports.findIndex(item => item.roleKey === role.id);
        const raw = reports[index];
        const shown = visibleReports[index];
        return workerSummary({
          role, agentName: definition.agents?.find(agent => agent.id === role.agentId)?.name,
          raw, shown, restricted: hiddenTypes.size > 0, canManage, sharedBlocker,
          interests: raw ? interests.get(raw.assignmentId) : undefined,
        });
      });
      return {
        project: visibleProject,
        workspace: visibleWorkspace,
        reports: visibleReports,
        workers,
        sharedBlocker,
        artifacts: visibleArtifacts,
        teamLeadChannelId: nativeChannelId,
        missingArtifacts,
      };
    },

    async refresh(actor: ProductActor, projectId: string) {
      const project = await requireProject(module.database, actor, projectId, "manage");
      if (project.state === "Archived") throw new ProductError(409, "project_archived", "This project is archived.");
      const definition = await module.definitionFor(project);
      const business = definition.business!;
      const assignments = await module.database.unsafe<Assignment>(`
        select id, role_key as "roleKey", native_bot_id as "nativeBotId", revision
        from bp_assignments where project_id=$1 order by role_key
      `, [projectId]);
      const artifacts = await module.database.unsafe<Artifact>(`
        select type_key as "typeKey", source, status from bp_artifacts
        where project_id=$1 order by type_key
      `, [projectId]);
      const visibleArtifacts = await module.database.unsafe<Artifact>(`
        select type_key as "typeKey", source, status from bp_artifacts
        where project_id=$1 and (allowed_user_ids is null or $2=any(allowed_user_ids)) order by type_key
      `, [projectId, actor.id]);
      const [workspace] = await module.database.unsafe<Workspace>(`
        select provider_id as "providerId", source_revision as "sourceRevision", state
        from bp_project_vms where project_id=$1
      `, [projectId]);

      let workspaceReady = business.initialization.workspace.kind === "none";
      let workspaceReason = "The project workspace is unavailable.";
      if (!workspaceReady && workspace?.providerId && workspace.sourceRevision) {
        try {
          const checked = await workspaceCall("check", { installationId: project.installationId, projectId });
          const reachable = checked.ready === true && checked.id === workspace.providerId;
          workspaceReady = reachable && checked.isolated === true;
          if (checked.status === "IsolationUnverified" || (reachable && !workspaceReady)) workspaceReason = "The project workspace network isolation has not been verified.";
          if (workspaceReady) {
            const source = await workspaceCall("source", { installationId: project.installationId, projectId });
            workspaceReady = source.hasProject === true && source.revision === workspace.sourceRevision;
            if (!workspaceReady) workspaceReason = "The project workspace source revision could not be verified.";
          }
        } catch {
          workspaceReady = false;
        }
      }
      // Restore the VM's health state before the assigned bots probe it. The
      // project itself stays Initializing until every report is current.
      if (workspaceReady && workspace && workspace.state !== "Ready" && business.initialization.workspace.kind === "vm") {
        await module.database.begin(async transaction => {
          await transaction.unsafe("select pg_advisory_xact_lock(hashtextextended($1,0))", [projectId]);
          const current = await requireProject(transaction, actor, projectId, "manage");
          if (current.state === "Archived" || current.revision !== project.revision) {
            throw new ProductError(409, "readiness_stale", "Project setup changed while readiness checks were running. Check again.");
          }
          const restored = await transaction.unsafe<{ projectId: string }>(`
            update bp_project_vms set state='Ready',reason=null,updated_at=now()
            where project_id=$1 and provider_id=$2 and source_revision=$3 returning project_id as "projectId"
          `, [projectId, workspace.providerId, workspace.sourceRevision]);
          if (!restored.length) throw new ProductError(409, "readiness_stale", "The project workspace changed while readiness was checked. Check again.");
        });
        workspace.state = "Ready";
      }
      const missingArtifacts = business.initialization.requiredArtifacts.filter(
        type => !artifacts.some(artifact => artifact.typeKey === type && artifact.status === "supplied"),
      );
      const reusableReports = probe && workspaceReady && !missingArtifacts.length
        ? await module.database.unsafe<{ assignmentId: string; inputDigest: string }>(`
          select assignment_id as "assignmentId",input_digest as "inputDigest" from bp_readiness
          where project_id=$1 and status='Ready' and issues='[]'::jsonb`, [projectId])
        : [];
      const reusableDigests = new Map(reusableReports.map(report => [report.assignmentId, report.inputDigest]));
      const sourceScoped = business.artifactTypes?.some(item => item.id === "source-code") ?? false;
      const readyAssignments = new Set<string>();
      const reports: ReadinessReport[] = [];
      for (const role of business.roles) {
        const assignment = assignments.find(item => item.roleKey === role.id);
        if (!assignment) continue;
        const required = role.startupChecks;
        const roleArtifacts = visibleArtifacts.filter(artifact => {
          const type = business.artifactTypes?.find(item => item.id === artifact.typeKey);
          return type && (type.owner === role.id || (Array.isArray(type.producers) && type.producers.includes(role.id)) || (Array.isArray(type.consumers) && type.consumers.includes(role.id)));
        });
        const probeInput = {
          projectId, assignmentId: assignment.id, nativeBotId: assignment.nativeBotId,
          roleKey: role.id, actorId: actor.id, checks: required, artifacts: roleArtifacts,
          workspace: sourceScoped && !roleArtifacts.some(artifact => artifact.typeKey === "source-code") ? null : workspace ?? null,
        };
        // Reuse a green report only under the same authenticated probe inputs and project snapshot.
        const inputDigest = contentDigest({
          probeInput: probeInput as unknown as JsonValue,
          blueprintVersion: project.blueprintVersion,
          assignmentRevision: assignment.revision,
          artifacts: artifacts as unknown as JsonValue,
          workspace: (workspace ?? null) as unknown as JsonValue,
        });
        if (reusableDigests.get(assignment.id) === inputDigest) {
          readyAssignments.add(assignment.id);
          continue;
        }
        let probeFailed = false;
        let result: Awaited<ReturnType<ReadinessProbe>> | undefined;
        if (probe && workspaceReady && !missingArtifacts.length) {
          try {
            // One fresh retry: a small local model occasionally returns malformed readiness JSON
            try { result = await probe(probeInput); } catch { result = await probe(probeInput); }
          } catch (error) {
            probeFailed = true;
            // Bounded identifiers only; the specialist's reply text is never logged
            // The probe only throws fixed validation sentences or turn-runner infrastructure errors, so a short sanitized message is safe
            const known = error instanceof Error ? error.message.replace(/[^A-Za-z0-9 .,:_()-]/g, '').slice(0, 120) || undefined : undefined;
            console.warn(JSON.stringify({ event: 'readiness-probe-failed', role: role.id,
              errorName: error instanceof Error ? error.name.replace(/[^A-Za-z0-9]/g, '').slice(0, 60) : typeof error, ...(known ? { message: known } : {}) }));
          }
        }
        const checks = Array.isArray(result?.checks) ? result.checks.filter(item => item && typeof item.id === "string" && item.id.length <= 200 &&
          typeof item.passed === "boolean" && typeof item.evidence === "string" && item.evidence.length <= 4000).slice(0, required.length + 1) : [];
        const allChecksPassed = result?.ready === true && Array.isArray(result.checks) && checks.length === result.checks.length && checks.length === required.length && required.every(check => {
          const matches = checks.filter(item => item.id === check.id);
          return matches.length === 1 && matches[0].passed === true && Boolean(matches[0].evidence.trim());
        });
        const reason = missingArtifacts.length ? `Required artifacts are missing: ${missingArtifacts.join(", ")}.`
          : !workspaceReady ? workspaceReason
            : probeFailed ? "The specialist turn failed to return a valid readiness report. Check the configured model and retry readiness."
            : !result ? "Waiting for the assigned bot to report readiness."
              : checks.some(check => !check.passed) ? checks.find(check => !check.passed)!.evidence
              : !allChecksPassed ? (typeof result.reason === "string" && result.reason.trim() ? result.reason.slice(0, 4000) : "The assigned bot reported an incomplete readiness check.")
                : undefined;
        const ready = !reason && allChecksPassed;
        if (ready) readyAssignments.add(assignment.id);
        // Summary extras are kept only on a valid Ready report and never change its status
        const passedIds = new Set(checks.filter(check => check.passed).map(check => check.id));
        reports.push({
          assignmentId: assignment.id, assignmentRevision: assignment.revision, inputDigest,
          status: ready ? "Ready" : "Blocked",
          evidence: { ...(reason ? { reason } : {}), checks },
          capabilities: ready ? normalizeWorkerCapabilities(result?.capabilities, passedIds) : [],
          issues: ready ? normalizeReadinessIssues(result?.issues) : [],
          environmentRevision: contentDigest((workspace ?? null) as unknown as JsonValue),
          artifactRevision: contentDigest(artifacts as unknown as JsonValue),
        });
      }
      await module.database.begin(async transaction => {
        await transaction.unsafe("select pg_advisory_xact_lock(hashtextextended($1,0))", [projectId]);
        const current = await requireProject(transaction, actor, projectId, "manage");
        if (current.state === "Archived" || current.revision !== project.revision) {
          throw new ProductError(409, "readiness_stale", "Project setup changed while readiness checks were running. Check again.");
        }
        const currentAssignments = await transaction.unsafe<Assignment>(`
          select id, role_key as "roleKey", native_bot_id as "nativeBotId", revision
          from bp_assignments where project_id=$1 order by role_key for share
        `, [projectId]);
        if (currentAssignments.length !== assignments.length || currentAssignments.some((assignment, index) => {
          const previous = assignments[index];
          return !previous || assignment.id !== previous.id || assignment.roleKey !== previous.roleKey ||
            assignment.nativeBotId !== previous.nativeBotId || assignment.revision !== previous.revision;
        })) {
          throw new ProductError(409, "readiness_stale", "Bot assignments changed while readiness checks were running. Check again.");
        }
        for (const report of reports) {
          await transaction.unsafe(`
            insert into bp_readiness(project_id,assignment_id,assignment_revision,input_digest,status,evidence,
              capabilities,issues,environment_revision,artifact_revision)
            values($1,$2,$3,$4,$5,$6::text::jsonb,$7::text::jsonb,$8::text::jsonb,$9,$10)
            on conflict(project_id,assignment_id) do update set
              assignment_revision=excluded.assignment_revision,input_digest=excluded.input_digest,
              status=excluded.status,evidence=excluded.evidence,capabilities=excluded.capabilities,issues=excluded.issues,
              environment_revision=excluded.environment_revision,artifact_revision=excluded.artifact_revision,checked_at=now()
          `, [projectId, report.assignmentId, report.assignmentRevision, report.inputDigest, report.status, JSON.stringify(report.evidence),
            JSON.stringify(report.capabilities), JSON.stringify(report.issues), report.environmentRevision, report.artifactRevision]);
        }
        // Blueprint-default interests, including explicit empty sets, are registered for the acting manager
        await seedDefaultInterests(transaction, projectId, business, actor.id, currentAssignments);
        const allReady = workspaceReady && !missingArtifacts.length
          && business.roles.filter(role => role.requiredForReadiness !== false).every(role =>
            assignments.some(assignment => assignment.roleKey === role.id && readyAssignments.has(assignment.id)));
        await transaction.unsafe(
          "update bp_projects set state=$2,revision=revision+1 where id=$1",
          [projectId, allReady ? "Operational" : "Initializing"],
        );
        if (!workspaceReady && business.initialization.workspace.kind === "vm") {
          await transaction.unsafe(
            "update bp_project_vms set state='Blocked',reason=$2,updated_at=now() where project_id=$1",
            [projectId, workspaceReason],
          );
        }
      });
      return this.inspect(actor, projectId);
    },
  };
}

/** The one blocker that holds every worker's operational work, shown apart from per-worker status. */
function sharedWorkerBlocker(input: {
  missingArtifacts: string[]; vm: boolean; workspace: { state: string; reason?: string | null } | null; canManage: boolean;
}): { kind: "artifacts" | "workspace"; reason: string; actions: WorkerAction[] } | null {
  if (input.missingArtifacts.length) {
    return { kind: "artifacts", reason: `Required artifacts are missing: ${input.missingArtifacts.join(", ")}.`,
      actions: input.canManage ? [{ id: "supply-artifacts", label: "Provide the missing project artifacts." }] : [] };
  }
  if (input.vm && input.workspace?.state !== "Ready") {
    return { kind: "workspace", reason: input.workspace?.reason || "The project workspace is unavailable.",
      actions: input.canManage ? [{ id: "check-readiness", label: "Check readiness after the workspace is restored." }] : [] };
  }
  return null;
}

function workerSummary(input: {
  role: { id: string; agentId?: string; responsibility?: string; startupChecks: { id: string }[] };
  agentName?: string; raw?: ReportRow; shown?: ReportRow; restricted: boolean; canManage: boolean;
  sharedBlocker: ReturnType<typeof sharedWorkerBlocker>; interests?: WorkerInterests;
}) {
  const { role, raw, shown } = input;
  const evidence = (raw?.evidence ?? {}) as { reason?: string; checks?: { id: string; passed: boolean; evidence: string }[] };
  const rawChecks = Array.isArray(evidence.checks) ? evidence.checks : [];
  const rawIssues = Array.isArray(raw?.issues) ? raw!.issues! : [];
  // The state comes from the unredacted report, so restricted viewers still see the real status
  const state: WorkerReadinessState = raw ? workerReadinessState({
    status: raw.status, requiredCheckIds: role.startupChecks.map(check => check.id), checks: rawChecks, issues: rawIssues,
  }) : "pending";
  const shownEvidence = (shown?.evidence ?? {}) as typeof evidence;
  const actions: WorkerAction[] = [];
  if (input.canManage && (state === "red" || state === "pending")) {
    if (input.sharedBlocker?.kind === "artifacts") actions.push({ id: "supply-artifacts", label: "Provide the missing project artifacts." });
    actions.push({ id: "check-readiness", label: "Check readiness." });
  }
  return {
    roleKey: role.id,
    assignmentId: raw?.assignmentId ?? null,
    name: input.agentName ?? role.id,
    ...(role.responsibility ? { responsibility: role.responsibility } : {}),
    status: raw?.status ?? "Pending",
    state,
    label: WORKER_STATE_PRESENTATION[state].label,
    reason: shownEvidence.reason ?? null,
    checks: Array.isArray(shownEvidence.checks) ? shownEvidence.checks : [],
    capabilities: shown?.capabilities ?? [],
    issues: shown?.issues ?? [],
    environmentRevision: shown?.environmentRevision ?? null,
    artifactRevision: shown?.artifactRevision ?? null,
    interests: input.interests ?? { version: null, declarations: [], accessIssues: [], restricted: 0 },
    detailsRestricted: input.restricted,
    checkedAt: raw?.checkedAt ?? null,
    actions,
  };
}
