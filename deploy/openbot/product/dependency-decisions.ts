import { ProductError, type ProductQuery } from "./access.js";

/**
 * Dependency decisions. A new dependency needs a reuse decision and the Architect and Security each at 8 or higher with
 * no blocking finding. The stage mean never stands in for either score. An upgrade waits for the user, with the audit
 * result attached. The manifest guard is the check a workspace change runs before it touches a dependency manifest.
 */

export const DEPENDENCY_THRESHOLD = 8;
export const DEPENDENCY_APPROVERS = ["architect", "security"] as const;

export interface Candidate { name: string; license: string; maintenance: string; audit: string }
export interface ReuseDecision { capability: string; choice: "reuse" | "build"; reason: string; candidates: Candidate[] }
export interface DependencyApproval { role: string; score: number; blocking: boolean; sequence: number }
export type ReuseRefusal = "capability-required" | "reason-required" | "invalid-choice" | "candidate-incomplete" | "reuse-needs-candidate";

const present = (value: unknown) => typeof value === "string" && value.trim().length > 0;

/** A reuse decision lists what was surveyed with each license, maintenance status and audit result, and the reason for the choice. */
export function validateReuseDecision(decision: Partial<ReuseDecision>): { ok: true } | { ok: false; error: ReuseRefusal } {
  if (!present(decision.capability)) return { ok: false, error: "capability-required" };
  if (decision.choice !== "reuse" && decision.choice !== "build") return { ok: false, error: "invalid-choice" };
  if (!present(decision.reason)) return { ok: false, error: "reason-required" };
  const candidates = decision.candidates ?? [];
  if (candidates.some(item => !present(item?.name) || !present(item.license) || !present(item.maintenance) || !present(item.audit))) return { ok: false, error: "candidate-incomplete" };
  if (decision.choice === "reuse" && !candidates.length) return { ok: false, error: "reuse-needs-candidate" };
  return { ok: true };
}

export type DependencyBlocker = "reuse-decision-missing" | "approval-missing" | "approval-below-threshold" | "blocking-finding";

/** The latest score per approver decides. Each approver is judged on their own score. */
export function evaluateNewDependency(input: { reuse: ReuseDecision | null; approvals: DependencyApproval[] }): { approved: boolean; blockers: { code: DependencyBlocker; role?: string }[] } {
  const blockers: { code: DependencyBlocker; role?: string }[] = [];
  if (!input.reuse || input.reuse.choice !== "reuse" && input.reuse.choice !== "build") blockers.push({ code: "reuse-decision-missing" });
  for (const role of DEPENDENCY_APPROVERS) {
    const latest = input.approvals.filter(item => item.role === role).sort((a, b) => b.sequence - a.sequence)[0];
    if (!latest) blockers.push({ code: "approval-missing", role });
    else if (latest.score < DEPENDENCY_THRESHOLD) blockers.push({ code: "approval-below-threshold", role });
    else if (latest.blocking) blockers.push({ code: "blocking-finding", role });
  }
  return { approved: blockers.length === 0, blockers };
}

export interface ManifestChange { kind: "add" | "upgrade" | "remove" | "other"; dependency: string }
export interface ManifestFacts {
  reuse: ReuseDecision | null;
  approvals: DependencyApproval[];
  /** The user's decision on an upgrade, with the audit result attached. */
  upgrade: { accepted: boolean; audit: Record<string, unknown> | null } | null;
}
export type ManifestRefusal = "dependency-approval-pending" | "upgrade-awaits-user" | "upgrade-audit-missing";

/** Refuses a manifest change until its approvals exist. A removal and a change that adds no dependency pass. */
export function checkManifestChange(change: ManifestChange, facts: ManifestFacts): { ok: true } | { ok: false; error: ManifestRefusal; blockers?: { code: DependencyBlocker; role?: string }[] } {
  if (change.kind === "remove" || change.kind === "other") return { ok: true };
  if (change.kind === "upgrade") {
    if (!facts.upgrade?.accepted) return { ok: false, error: "upgrade-awaits-user" };
    if (!facts.upgrade.audit || !Object.keys(facts.upgrade.audit).length) return { ok: false, error: "upgrade-audit-missing" };
    return { ok: true };
  }
  const result = evaluateNewDependency({ reuse: facts.reuse, approvals: facts.approvals });
  return result.approved ? { ok: true } : { ok: false, error: "dependency-approval-pending", blockers: result.blockers };
}

/** Reads the decision facts for a dependency and refuses with a ProductError naming what is missing. */
export async function requireDependencyApproval(tx: ProductQuery, thread: { projectId: string; threadId: string }, change: ManifestChange): Promise<void> {
  const key = [thread.projectId, thread.threadId, change.dependency];
  const [reuse] = await tx.unsafe<ReuseDecision>(`/*dependency:reuse*/ select r.capability,r.choice,r.reason,r.candidates
    from bp_reuse_decisions r where r.project_id=$1 and r.thread_id=$2 and exists (
      select 1 from bp_dependency_approvals a where (a.project_id,a.thread_id,a.reuse_decision_entry_id)=(r.project_id,r.thread_id,r.entry_id) and a.dependency=$3)
    order by r.entry_id desc limit 1`, key);
  const approvals = await tx.unsafe<DependencyApproval>(`/*dependency:approvals*/ select a.approver_role as role,a.score,a.blocking,
      row_number() over (order by e.created_at,a.entry_id)::integer as sequence
    from bp_dependency_approvals a join bp_thread_entries e using(project_id,thread_id,entry_id)
    where a.project_id=$1 and a.thread_id=$2 and a.dependency=$3 and a.kind='new' and a.approver_kind='role'`, key);
  const [upgrade] = await tx.unsafe<{ accepted: boolean; audit: Record<string, unknown> | null }>(`/*dependency:upgrade*/ select true as accepted,a.audit
    from bp_dependency_approvals a where a.project_id=$1 and a.thread_id=$2 and a.dependency=$3 and a.kind='upgrade' and a.approver_kind='user'
    order by a.entry_id desc limit 1`, key);
  const verdict = checkManifestChange(change, { reuse: reuse ?? null, approvals, upgrade: upgrade ?? null });
  if (!verdict.ok) {
    const detail = verdict.blockers?.map(item => item.role ? `${item.code} (${item.role})` : item.code).join(", ");
    throw new ProductError(409, verdict.error.replace(/-/g, "_"), `The dependency change is refused: ${verdict.error}${detail ? ` — ${detail}` : ""}.`);
  }
}

const ADD = new Set(["add", "install", "i", "require", "get"]);
const UPGRADE = new Set(["update", "upgrade", "up", "outdated-upgrade"]);
const REMOVE = new Set(["remove", "rm", "uninstall", "un", "del", "delete"]);
const MANAGERS = new Set(["npm", "pnpm", "yarn", "bun", "pip", "pip3", "poetry", "cargo", "go", "gem", "bundle", "composer", "dotnet", "uv"]);
const SHELLS = new Set(["sh", "bash", "zsh", "dash"]);

function packages(rest: string[]): string[] {
  // Flags and their obvious values are not dependencies. A flag with an attached value is a single token.
  return rest.filter(item => !item.startsWith("-") && item !== "package" && item !== "--");
}

/**
 * Finds the dependency changes a workspace command would make. It covers package-manager commands, including one
 * inside `sh -c`. A shell script that edits a manifest by other means is not detected here, so the manifest guard
 * narrows the path and does not seal it. A change it cannot name is returned as the dependency "*", which no approval
 * matches, so the command is refused until it is split into a plain package-manager call.
 */
export function parseManifestChange(argv: string[]): ManifestChange[] {
  const [command, ...rest] = argv;
  if (!command) return [];
  if (SHELLS.has(command)) {
    const script = rest[rest.indexOf("-c") + 1] ?? "";
    const mentions = rest.includes("-c") && script.split(/&&|\|\||;|\n/).some(part => {
      const [manager, verb] = part.trim().split(/\s+/);
      return MANAGERS.has(manager) && (ADD.has(verb) || UPGRADE.has(verb));
    });
    return mentions ? [{ kind: "add", dependency: "*" }] : [];
  }
  if (!MANAGERS.has(command)) return [];
  const [verb, ...args] = rest;
  const names = packages(verb === "package" ? args : args);
  if (REMOVE.has(verb ?? "")) return [{ kind: "remove", dependency: names[0] ?? "*" }];
  if (UPGRADE.has(verb ?? "")) return (names.length ? names : ["*"]).map(dependency => ({ kind: "upgrade" as const, dependency }));
  if (ADD.has(verb ?? "")) return names.map(dependency => ({ kind: "add" as const, dependency }));
  return [];
}

/** Applies the manifest guard to every change a command would make. */
export async function requireCommandDependencyApproval(tx: ProductQuery, thread: { projectId: string; threadId: string }, argv: string[]): Promise<void> {
  for (const change of parseManifestChange(argv)) await requireDependencyApproval(tx, thread, change);
}
