import { useEffect, useState } from "react";
import { useQuery } from "@tanstack/react-query";
import { tryClient } from "@/lib/client";
import { WORKER_STATE_PRESENTATION, type WorkerReadinessState } from "@/lib/team-setup/readiness";

type Action = { id: string; label: string };
export type WorkerSummary = {
  roleKey: string; assignmentId: string | null; name: string; responsibility?: string;
  status: string; state: WorkerReadinessState; label: string; reason: string | null;
  checks: { id: string; passed: boolean; evidence: string }[];
  capabilities: { provider: string; actions: string[] }[];
  issues: { message: string }[];
  detailsRestricted: boolean; checkedAt: string | null; actions: Action[];
};
type WorkerReadinessData = { workers?: WorkerSummary[]; sharedBlocker?: { kind: string; reason: string; actions: Action[] } | null };

const REFRESH_MS = 3000;
const MAX_PENDING_REFRESHES = 100;

// Rings differ by line style as well as color, so state never depends on color alone
const RING: Record<WorkerReadinessState, string> = {
  pending: "border-2 border-dashed border-muted-foreground text-muted-foreground",
  green: "border-4 border-solid border-green-600",
  yellow: "border-4 border-double border-yellow-500",
  red: "border-4 border-solid border-red-600",
};

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]!.toUpperCase()).join("") || "?";
}

/** Worker icon list for one project. Details stay collapsed until a worker is activated. */
export function WorkerReadiness({ projectId }: { projectId: string }) {
  const [open, setOpen] = useState<string | null>(null);
  const readiness = useQuery({
    queryKey: ["business-readiness", projectId],
    queryFn: async ({ signal }): Promise<WorkerReadinessData> => {
      const response = await tryClient(`/api/products/${encodeURIComponent(projectId)}/readiness`, { signal });
      if (!response.ok) throw new Error("Could not load project readiness.");
      return await response.json() as WorkerReadinessData;
    },
    // Refresh while any check is pending; stop after a bounded number of updates
    refetchInterval: query => query.state.data?.workers?.some(worker => worker.state === "pending")
      && query.state.dataUpdateCount < MAX_PENDING_REFRESHES ? REFRESH_MS : false,
  });
  const workers = readiness.data?.workers ?? [];
  const pendingCount = workers.filter(worker => worker.state === "pending").length;
  const sharedBlocker = readiness.data?.sharedBlocker;

  // Close details of a worker that left the roster
  useEffect(() => {
    if (open && !workers.some(worker => worker.roleKey === open)) setOpen(null);
  }, [open, workers]);

  if (readiness.isPending) return <p role="status">Loading team…</p>;
  if (readiness.isError) return <p role="alert">{readiness.error.message}</p>;

  return <section className="space-y-3" aria-label="Team readiness">
    <p role="status" className="text-sm">
      {workers.filter(worker => worker.state === "green" || worker.state === "yellow").length} of {workers.length} workers ready
      {pendingCount > 0 ? ` · ${pendingCount} still checking` : ""}
    </p>
    {sharedBlocker && <div role="alert" className="rounded-lg border border-red-600 p-3 text-sm" aria-label="Shared project blocker">
      <p className="font-medium">✕ Project blocker: {sharedBlocker.reason}</p>
      {sharedBlocker.actions.map(action => <p key={action.id}>Next step: {action.label}</p>)}
    </div>}
    <ul className="flex flex-wrap gap-4" aria-label="Workers">{workers.map(worker => {
      const expanded = open === worker.roleKey;
      const detailsId = `worker-details-${worker.roleKey}`;
      const presentation = WORKER_STATE_PRESENTATION[worker.state];
      return <li key={worker.roleKey} className="w-28 text-center">
        <button type="button" aria-expanded={expanded} aria-controls={detailsId}
          aria-label={`${worker.name}, ${presentation.label}`} data-state={worker.state}
          className="relative mx-auto flex flex-col items-center gap-1 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2"
          onClick={() => setOpen(expanded ? null : worker.roleKey)}>
          <span aria-hidden="true" className={`relative flex h-14 w-14 items-center justify-center rounded-full text-base font-semibold ${RING[worker.state]}`}>
            {initials(worker.name)}
            <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border bg-background text-xs">{presentation.cue}</span>
          </span>
          <span aria-hidden="true" className="text-xs font-medium">{worker.name}</span>
          <span aria-hidden="true" className="text-xs text-muted-foreground">{presentation.label}</span>
        </button>
        {expanded && <div id={detailsId} role="region" aria-label={`${worker.name} readiness details`} className="mt-2 space-y-1 rounded-lg border p-3 text-left text-sm">
          <p><span className="font-medium">Status:</span> {presentation.label}</p>
          {worker.responsibility && <p className="text-muted-foreground">{worker.responsibility}</p>}
          {worker.reason && <p>{worker.reason}</p>}
          {worker.detailsRestricted && !worker.reason && <p>Some readiness details are restricted.</p>}
          {worker.issues.map(issue => <p key={issue.message}>! Warning: {issue.message}</p>)}
          {worker.checks.map(check => <p key={check.id}>{check.passed ? "✓" : "✕"} {check.id} · {check.passed ? "Passed" : "Blocked"} · {check.evidence}</p>)}
          {worker.capabilities.map(capability => <p key={capability.provider}>Verified access: {capability.provider} ({capability.actions.join(", ") || "no actions"})</p>)}
          {worker.actions.map(action => <p key={action.id}>Next step: {action.label}</p>)}
        </div>}
      </li>;
    })}</ul>
  </section>;
}
