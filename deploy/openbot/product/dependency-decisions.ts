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

type DecisionThread = { projectId: string; threadId: string };

/** Stores the Engineer's reuse decision for the open implementation round, once its candidates and reason are complete. */
export async function recordReuseDecision(tx: ProductQuery, thread: DecisionThread, entryId: string, authorRole: string, payload: Record<string, unknown>) {
  if (authorRole !== "engineer") throw new ProductError(403, "reuse_role_required", "The Engineer must record the reuse decision.");
  const decision = payload as Partial<ReuseDecision>;
  const checked = validateReuseDecision(decision);
  if (!checked.ok) throw new ProductError(422, "reuse_decision_invalid", `The reuse decision is incomplete: ${checked.error}.`);
  const saved = await tx.unsafe(`
    insert into bp_reuse_decisions(project_id,thread_id,entry_id,stage,round,capability,candidates,choice,reason)
    select $1,$2,$3,r.stage,r.round,$4,$5::text::jsonb,$6,$7
    from bp_stage_rounds r where r.project_id=$1 and r.thread_id=$2 and r.stage='implementation' and r.closed_at is null
    returning entry_id`, [thread.projectId, thread.threadId, entryId, decision.capability!.trim(), JSON.stringify(decision.candidates ?? []), decision.choice, decision.reason!.trim()]);
  if (!saved.length) throw new ProductError(409, "review_unavailable", "Open the current implementation stage before recording its reuse decision.");
}

/** Stores an Architect or Security score for a new dependency, tied to the latest reuse decision that surveyed it. */
export async function recordDependencyApproval(tx: ProductQuery, thread: DecisionThread, entryId: string, authorRole: string, payload: Record<string, unknown>) {
  if (!(DEPENDENCY_APPROVERS as readonly string[]).includes(authorRole)) {
    throw new ProductError(403, "dependency_approver_required", "Only the Architect or Security scores a new dependency.");
  }
  const dependency = typeof payload.dependency === "string" ? payload.dependency.trim() : "";
  if (!dependency || !Number.isInteger(payload.score)) throw new ProductError(422, "dependency_approval_invalid", "Name the dependency and give a whole-number score.");
  const [reuse] = await tx.unsafe<{ entryId: string }>(`
    select r.entry_id as "entryId" from bp_reuse_decisions r join bp_thread_entries e using(project_id,thread_id,entry_id)
    where r.project_id=$1 and r.thread_id=$2 and r.candidates @> $3::text::jsonb
    order by e.created_at desc,r.entry_id desc limit 1`, [thread.projectId, thread.threadId, JSON.stringify([{ name: dependency }])]);
  if (!reuse) throw new ProductError(409, "reuse_decision_required", "The Engineer must record a reuse decision that names this dependency first.");
  await tx.unsafe(`
    insert into bp_dependency_approvals(project_id,thread_id,entry_id,reuse_decision_entry_id,dependency,kind,approver_kind,approver_role,score,blocking)
    values($1,$2,$3,$4,$5,'new','role',$6,$7,$8)`, [thread.projectId, thread.threadId, entryId, reuse.entryId, dependency, authorRole, payload.score, payload.blocking === true]);
}

export interface UpgradeRequest { dependency: string; toVersion: string; audit: string }

/** Reads the Engineer's upgrade request that a user decision points at, or nothing when the entry is another kind. */
export async function readUpgradeRequest(tx: ProductQuery, thread: DecisionThread, entryId: string): Promise<UpgradeRequest | undefined> {
  const [row] = await tx.unsafe<UpgradeRequest>(`
    select record->'payload'->>'dependency' as dependency,record->'payload'->>'toVersion' as "toVersion",record->'payload'->>'audit' as audit
    from bp_thread_entries e cross join lateral jsonb_array_elements(e.records) record
    where e.project_id=$1 and e.thread_id=$2 and e.entry_id=$3 and e.author_kind='bot' and record->>'type'='dependency-upgrade'`,
  [thread.projectId, thread.threadId, entryId]);
  return row;
}

/** An accepted upgrade request becomes the user approval, with its audit result, that the manifest guard looks for. */
export async function recordUpgradeDecision(tx: ProductQuery, thread: DecisionThread, entryId: string, request: UpgradeRequest, decision: string) {
  if (decision !== "accept") return;
  await tx.unsafe(`
    insert into bp_dependency_approvals(project_id,thread_id,entry_id,reuse_decision_entry_id,dependency,kind,approver_kind,audit)
    values($1,$2,$3,null,$4,'upgrade','user',$5::text::jsonb)`,
  [thread.projectId, thread.threadId, entryId, request.dependency, JSON.stringify({ toVersion: request.toVersion, result: request.audit })]);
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
  // The latest reuse decision that surveyed this dependency, whether or not an approval exists yet
  const [reuse] = await tx.unsafe<ReuseDecision>(`/*dependency:reuse*/ select r.capability,r.choice,r.reason,r.candidates
    from bp_reuse_decisions r join bp_thread_entries e using(project_id,thread_id,entry_id)
    where r.project_id=$1 and r.thread_id=$2 and r.candidates @> $3::text::jsonb
    order by e.created_at desc,r.entry_id desc limit 1`, [thread.projectId, thread.threadId, JSON.stringify([{ name: change.dependency }])]);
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
