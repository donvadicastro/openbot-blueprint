import { validateSchema, type Schema } from "./contract/schema.js";
import type { MessageType } from "./contract/types.js";

/** Default caps for one message. A blueprint can declare its own in `messageLimits`. */
export const MESSAGE_LIMITS = { maxRecords: 6, maxPayloadBytes: 49152 } as const;
const MAX_SUMMARY_CHARS = 20000;
const MAX_FIELD_CHARS = 120;

export type Principal = { kind: "user" } | { kind: "system" } | { kind: "bot"; role: string };
export type Recipient = { kind: "user" } | { kind: "bot"; role: string };
export type MessageRecord = { type: string; payload: Record<string, unknown> };

/** Who the dynamic consumer and producer tokens of a message type resolve to for this thread and round. */
export interface MessageContext {
  participants?: string[];
  owner?: string;
  reporter?: string;
  affectedRoles?: string[];
  previousOwner?: string;
  assignee?: string;
  unansweredRecipients?: string[];
  entryHolder?: string;
}

export type RejectionCode =
  | "summary-missing" | "summary-not-canonical" | "summary-contradiction"
  | "too-many-records" | "payload-too-large" | "unknown-type" | "payload-invalid"
  | "unknown-role" | "sender-not-producer" | "recipient-not-consumer";
/** A rejection names the failed rule. It never repeats payload values, so the system notice stays free of message content. */
export type Rejection = { ok: false; code: RejectionCode; rule: string };
export type Accepted = { ok: true; records: MessageRecord[]; summary: string };

const reject = (code: RejectionCode, rule: string): Rejection => ({ ok: false, code, rule });
const collapse = (value: string) => value.replace(/\s+/g, " ").trim();

function formatValue(value: unknown): string {
  if (typeof value === "string") {
    const text = collapse(value);
    return text.length > MAX_FIELD_CHARS ? `${text.slice(0, MAX_FIELD_CHARS)}…` : text;
  }
  if (typeof value === "number" || typeof value === "boolean") return String(value);
  return collapse(JSON.stringify(value) ?? "");
}

/** The canonical line for one record: the type and each declared field in declaration order. */
export function renderSummaryLine(type: Pick<MessageType, "id" | "summaryFields">, payload: Record<string, unknown>): string {
  const fields = type.summaryFields.map(field => `${field}=${formatValue(payload[field])}`);
  return fields.length ? `[${type.id}] ${fields.join("; ")}` : `[${type.id}]`;
}

/** Canonical lines of the gate-critical records, in record order. */
export function canonicalLines(types: MessageType[], records: MessageRecord[]): string[] {
  return records.flatMap(record => {
    const type = types.find(item => item.id === record.type);
    return type?.gateCritical ? [renderSummaryLine(type, record.payload)] : [];
  });
}

/** Builds a summary that passes the canonical check: the canonical lines first, then the sender's own text. */
export function composeSummary(types: MessageType[], records: MessageRecord[], text: string): string {
  return [...canonicalLines(types, records), text.trim()].filter(Boolean).join("\n");
}

function producerMatches(type: MessageType, sender: Principal, context: MessageContext) {
  if (sender.kind === "user") return type.producers.includes("user");
  if (sender.kind === "system") return type.producers.includes("system");
  return type.producers.includes(sender.role) || type.producers.includes("any-role") ||
    (type.producers.includes("previous-owner") && context.previousOwner === sender.role);
}

function consumerMatches(type: MessageType, recipient: Recipient, sender: Principal, context: MessageContext) {
  if (recipient.kind === "user") return type.consumers.includes("user");
  const role = recipient.role, has = (token: string) => type.consumers.includes(token);
  return has(role) || has('any-role') ||
    (has("participants") && !!context.participants?.includes(role)) || (has("owner") && context.owner === role) ||
    (has("reporter") && context.reporter === role) || (has("affected-roles") && !!context.affectedRoles?.includes(role)) ||
    (has("previous-owner") && context.previousOwner === role) || (has("assignee") && context.assignee === role) ||
    (has("unanswered-recipient") && !!context.unansweredRecipients?.includes(role)) || (has("entry-holder") && context.entryHolder === role) ||
    (has("sender") && sender.kind === "bot" && sender.role === role);
}

const escape = (value: string) => value.replace(/[.*+?^${}()|[\]\\]/g, "\\$&");

/**
 * Finds text that states another value for a declared field. Only declared fields are checked. `field=value` and
 * `field: value` are compared for every field. `field is value` and `field of value` are compared for numbers and
 * booleans, where prose cannot be mistaken for a value.
 */
function contradiction(extra: string, type: MessageType, payload: Record<string, unknown>): string | null {
  for (const field of type.summaryFields) {
    const expected = payload[field];
    const strict = typeof expected === "number" || typeof expected === "boolean";
    const operators = strict ? "=|:|\\bis\\b|\\bof\\b" : "=|:";
    const pattern = new RegExp(`(?<![\\w-])${escape(field)}(?![\\w-])\\s*(?:${operators})\\s*("[^"]*"|[^\\s;,)]+)`, "gi");
    for (const match of extra.matchAll(pattern)) {
      const token = match[1].replace(/^"|"$/g, "").replace(/[.!?]+$/, "").trim().toLowerCase();
      if (typeof expected === "number") {
        if (token !== "" && Number.isFinite(Number(token)) && Number(token) !== expected) return field;
      } else if (typeof expected === "boolean") {
        const stated = ["true", "yes"].includes(token) ? true : ["false", "no"].includes(token) ? false : null;
        if (stated !== null && stated !== expected) return field;
      } else if (token !== formatValue(expected).toLowerCase()) return field;
    }
  }
  return null;
}

/**
 * Checks one message before the server writes an entry: caps, record types and schemas, sender and recipient roles, and
 * the canonical summary for gate-critical records. A rejection writes nothing and names the failed rule.
 */
export function checkMessage(input: {
  types: MessageType[]; roles: string[]; sender: Principal; recipients: Recipient[]; summary: string;
  records: MessageRecord[]; context?: MessageContext; limits?: { maxRecords: number; maxPayloadBytes: number };
}): Accepted | Rejection {
  const { types, sender, recipients, records } = input, context = input.context ?? {};
  const limits = input.limits ?? MESSAGE_LIMITS, summary = input.summary.replace(/\r\n/g, "\n");
  if (!summary.trim() || summary.length > MAX_SUMMARY_CHARS) return reject("summary-missing", "Write a summary of up to 20,000 characters.");
  if (records.length > limits.maxRecords) return reject("too-many-records", `Send at most ${limits.maxRecords} records in one message.`);
  if (Buffer.byteLength(JSON.stringify(records)) > limits.maxPayloadBytes) return reject("payload-too-large", `Keep the records under ${limits.maxPayloadBytes} bytes and reference large content as an artifact revision.`);

  const known = new Set(input.roles);
  if ((sender.kind === "bot" && !known.has(sender.role)) || recipients.some(item => item.kind === "bot" && !known.has(item.role))) {
    return reject("unknown-role", "Name only roles that exist in this project.");
  }
  const declared: MessageType[] = [];
  for (const record of records) {
    const type = types.find(item => item.id === record.type);
    if (!type) return reject("unknown-type", "Use a message type declared by the blueprint.");
    const errors = validateSchema(record.payload, type.schema as Schema);
    if (errors.length) return reject("payload-invalid", `The ${type.id} record does not match its declared data: ${errors[0]}.`);
    if (!producerMatches(type, sender, context)) return reject("sender-not-producer", `This sender may not send a ${type.id} record.`);
    for (const recipient of recipients) {
      if (!consumerMatches(type, recipient, sender, context)) return reject("recipient-not-consumer", `A ${type.id} record cannot be sent to ${recipient.kind === "user" ? "the user" : recipient.role}.`);
    }
    declared.push(type);
  }

  // Gate-critical records are stated once, as canonical lines at the top of the summary
  const critical = records.flatMap((record, index) => declared[index].gateCritical ? [{ type: declared[index], payload: record.payload }] : []);
  const lines = summary.split("\n").map(line => line.trimEnd());
  const expected = critical.map(item => renderSummaryLine(item.type, item.payload));
  if (expected.some((line, index) => lines[index] !== line)) {
    return reject("summary-not-canonical", "Start the summary with the canonical line for each gate-critical record, in record order.");
  }
  const extra = lines.slice(expected.length).join("\n");
  for (const item of critical) {
    const field = contradiction(extra, item.type, item.payload);
    if (field) return reject("summary-contradiction", `The text states a different value for the declared field ${field} of ${item.type.id}.`);
  }
  return { ok: true, records, summary };
}
