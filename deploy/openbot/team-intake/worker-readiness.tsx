import { useCallback, useEffect, useId, useState } from "react";
import { Popover } from "@base-ui/react/popover";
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
  pending: "",
  green: "border-4 border-solid border-green-600",
  yellow: "border-4 border-double border-yellow-500",
  red: "border-4 border-solid border-red-600",
};

function initials(name: string) {
  return name.split(/\s+/).filter(Boolean).slice(0, 2).map(word => word[0]!.toUpperCase()).join("") || "?";
}

/** Worker icon list for one project. Details stay collapsed until a worker is activated. */
export function WorkerReadiness({ projectId, checking = false }: { projectId: string; checking?: boolean }) {
  const [open, setOpen] = useState<string | null>(null);
  const [dialog, setDialog] = useState<HTMLDialogElement | undefined>();
  const roster = useCallback((element: HTMLUListElement | null) => {
    setDialog(element?.closest("dialog") ?? undefined);
  }, []);
  const instance = useId();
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

  return <section className="space-y-3" data-bp-surface="worker-readiness" aria-label="Team readiness">
    <p role="status" className="text-sm">
      {checking ? "Checking team readiness…" : `${workers.filter(worker => worker.state === "green" || worker.state === "yellow").length} of ${workers.length} workers ready${pendingCount > 0 ? ` · ${pendingCount} still checking` : ""}`}
    </p>
    {sharedBlocker && <div role="alert" className="rounded-lg border border-red-600 p-3 text-sm" aria-label="Shared project blocker">
      <p className="font-medium">✕ Project blocker: {sharedBlocker.reason}</p>
      {sharedBlocker.actions.map(action => <p key={action.id}>Next step: {action.label}</p>)}
    </div>}
    <ul ref={roster} className="flex flex-wrap gap-4" aria-label="Workers">{workers.map(worker => {
      const expanded = open === worker.roleKey;
      const detailsId = `worker-details-${worker.roleKey}-${instance}`;
      const state = checking && worker.state !== "green" ? "pending" : worker.state;
      const presentation = WORKER_STATE_PRESENTATION[state];
      return <li key={worker.roleKey} className="w-28 text-center">
        <Popover.Root open={expanded} onOpenChange={next => setOpen(current => next ? worker.roleKey : current === worker.roleKey ? null : current)}>
          <Popover.Trigger aria-controls={detailsId}
            aria-label={`${worker.name}, ${presentation.label}`} data-state={state}
            className="relative mx-auto flex flex-col items-center gap-1 rounded-md focus-visible:outline focus-visible:outline-2 focus-visible:outline-offset-2">
            <span aria-hidden="true" className={`bp-worker-circle text-base font-semibold ${RING[state]}`}>
              {initials(worker.name)}
              {state !== "pending" && <span className="absolute -bottom-1 -right-1 flex h-5 w-5 items-center justify-center rounded-full border bg-background text-xs">{presentation.cue}</span>}
            </span>
            <span aria-hidden="true" className="text-xs font-medium">{worker.name}</span>
            <span aria-hidden="true" className="text-xs text-muted-foreground">{presentation.label}</span>
          </Popover.Trigger>
          <Popover.Portal container={dialog}>
            <Popover.Positioner side="top" sideOffset={8} collisionBoundary={dialog} className="bp-worker-positioner">
              <Popover.Popup id={detailsId} aria-label={`${worker.name} readiness details`} className="bp-worker-popover" data-bp-surface="worker-details">
                <p><span className="font-medium">Status:</span> {presentation.label}</p>
                {worker.responsibility && <p className="text-muted-foreground">{worker.responsibility}</p>}
                {state !== "pending" && <>
                  {worker.reason && <p>{worker.reason}</p>}
                  {worker.detailsRestricted && !worker.reason && <p>Some readiness details are restricted.</p>}
                  {worker.issues.map(issue => <p key={issue.message}>! Warning: {issue.message}</p>)}
                  {worker.checks.map(check => <p key={check.id}>{check.passed ? "✓" : "✕"} {check.id} · {check.passed ? "Passed" : "Blocked"} · {check.evidence}</p>)}
                  {worker.capabilities.map(capability => <p key={capability.provider}>Verified access: {capability.provider} ({capability.actions.join(", ") || "no actions"})</p>)}
                  {worker.actions.map(action => <p key={action.id}>Next step: {action.label}</p>)}
                </>}
              </Popover.Popup>
            </Popover.Positioner>
          </Popover.Portal>
        </Popover.Root>
      </li>;
    })}</ul>
  </section>;
}
