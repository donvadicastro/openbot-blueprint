import { createHash } from "node:crypto";
import { ProductError, requireProject, type ProductActor, type ProductQuery } from "./access.js";
import type { ProductModule } from "./module.js";
import { recordQualifyingChange, type Observation } from "./monitored-changes.js";
import type { JsonValue } from "./store.js";

/** What an authorized adapter reports. Only identifying fields travel; payloads stay at the source. */
export type SourceSignal = { projectId: string; artifactId: string; occurredAt: string; eventId?: string } & (
  | { kind: "file"; revision: string; path: string; change: "created" | "modified" | "deleted" }
  | { kind: "metric"; metric: string; value: number; previousValue: number; windowSeconds?: number }
  // A queue message is observed without consuming it; internal notices and replies are never inputs.
  | { kind: "queue"; queue: string; messageId: string; event: string; origin?: "external" | "internal-notice" | "bot-reply" | "assignment-projection" }
);

export type NormalizedSignal = { occurrenceKey: string; occurredAt: string; observation: Observation; summary: Record<string, JsonValue> } | { skipped: "internal" };

const invalidSignal = () => new ProductError(422, "invalid_signal", "The monitored change report is not valid.");
const digest = (parts: unknown[]) => createHash("sha256").update(JSON.stringify(parts)).digest("hex");

function text(value: unknown, max = 500) {
  if (typeof value !== "string" || !value.trim() || value.length > max || value.includes("\0")) throw invalidSignal();
  return value.trim();
}

function safePath(value: unknown) {
  const path = text(value, 1000);
  // A path outside the source root or in another syntax is rejected, never rewritten.
  if (path.startsWith("/") || path.includes("\\") || path.split("/").some(part => part === ".." || part === "")) throw invalidSignal();
  return path;
}

function instant(value: unknown) {
  const raw = text(value, 40), time = Date.parse(raw);
  if (!Number.isFinite(time) || !/^\d{4}-\d{2}-\d{2}T/.test(raw)) throw invalidSignal();
  return new Date(time);
}

/**
 * Normalize one authorized observation to a stable occurrence key and the minimal fields interests
 * match on. Provider event IDs are used when present. Otherwise a file key comes from the file
 * revision and change, a metric key from the threshold transition's evaluation window, and a queue
 * key from the message ID. Invalid input is rejected; internal chat records are skipped.
 */
export function normalizeSignal(signal: SourceSignal): NormalizedSignal {
  if (!signal || typeof signal !== "object" || Array.isArray(signal)) throw invalidSignal();
  const happened = instant(signal.occurredAt), occurredAt = happened.toISOString();
  const eventId = signal.eventId === undefined ? undefined : text(signal.eventId, 200);
  if (signal.kind === "file") {
    if (!["created", "modified", "deleted"].includes(signal.change)) throw invalidSignal();
    const path = safePath(signal.path), revision = text(signal.revision, 200);
    return { occurrenceKey: eventId ? `event:${digest([eventId])}` : `file:${digest([revision, path, signal.change])}`, occurredAt,
      observation: { kind: "file", path, change: signal.change, revision }, summary: { kind: "file", path, change: signal.change, occurredAt } };
  }
  if (signal.kind === "metric") {
    // A transition needs the sample before it; without one no crossing can be established.
    if (typeof signal.value !== "number" || typeof signal.previousValue !== "number" || !Number.isFinite(signal.value) || !Number.isFinite(signal.previousValue)) throw invalidSignal();
    const windowSeconds = signal.windowSeconds ?? 300;
    if (!Number.isInteger(windowSeconds) || windowSeconds < 60 || windowSeconds > 86400) throw invalidSignal();
    const metric = text(signal.metric, 200);
    const window = new Date(Math.floor(happened.getTime() / (windowSeconds * 1000)) * windowSeconds * 1000).toISOString();
    return { occurrenceKey: eventId ? `event:${digest([eventId])}` : `metric:${digest([metric, window])}`, occurredAt,
      observation: { kind: "metric", metric, value: signal.value, previousValue: signal.previousValue, window },
      summary: { kind: "metric", metric, window, occurredAt } };
  }
  if (signal.kind === "queue") {
    const messageId = text(signal.messageId, 200), queue = text(signal.queue, 200), event = text(signal.event, 200);
    const origin = signal.origin ?? "external";
    if (!["external", "internal-notice", "bot-reply", "assignment-projection"].includes(origin)) throw invalidSignal();
    // Internal chat notices, bot replies and assignment projections never feed event matching.
    if (origin !== "external" || messageId.startsWith("lead-request:")) return { skipped: "internal" };
    return { occurrenceKey: eventId ? `event:${digest([eventId])}` : `queue:${digest([queue, messageId])}`, occurredAt,
      observation: { kind: "queue", queue, event }, summary: { kind: "queue", queue, event, occurredAt } };
  }
  throw invalidSignal();
}

export type SignalOutcome =
  | { accepted: true; changeId: string; created: boolean; state: string }
  | { accepted: false; reason: "internal" | "project-not-operational" | "source-unavailable" | "no-authorized-interest" };

/**
 * Admit one observation from an authorized source. The reporting principal must be a project member
 * with work access who can read the source artifact, and the project must be Operational. Input from
 * an archived, initializing, unsupplied or unreadable source, or matching no current authorized
 * declaration, records nothing and starts nothing. Repeated reports of one occurrence merge.
 */
export async function ingestSignal(module: ProductModule, actor: ProductActor, signal: SourceSignal): Promise<SignalOutcome> {
  const normalized = normalizeSignal(signal);
  if ("skipped" in normalized) return { accepted: false, reason: "internal" };
  const projectId = text(signal.projectId, 200), artifactId = text(signal.artifactId, 200);
  return module.database.begin(async (tx: ProductQuery): Promise<SignalOutcome> => {
    const project = await requireProject(tx, actor, projectId, "work");
    if (project.state !== "Operational") return { accepted: false, reason: "project-not-operational" };
    const [source] = await tx.unsafe<{ typeKey: string }>(`select type_key as "typeKey" from bp_artifacts
      where project_id=$1 and id=$2 and status='supplied' and (allowed_user_ids is null or $3=any(allowed_user_ids)) for share`, [projectId, artifactId, actor.id]);
    if (!source) return { accepted: false, reason: "source-unavailable" };
    const result = await recordQualifyingChange(tx, { projectId, artifactId, occurrenceKey: normalized.occurrenceKey, occurredAt: normalized.occurredAt,
      observation: normalized.observation, summary: { ...normalized.summary, artifactType: source.typeKey } });
    return result.recorded ? { accepted: true, changeId: result.id, created: result.created, state: result.state } : { accepted: false, reason: result.reason };
  });
}
