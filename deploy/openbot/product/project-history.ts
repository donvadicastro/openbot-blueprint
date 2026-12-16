import { createHash } from "node:crypto";
import { ProductError, requireProject, type ProductActor, type ProductQuery } from "./access.js";

/** A stored message from one origin, as read by trusted server code. */
export type NativeHistoryMessage = {
  id: string; channelId: string; authorId: string | null; role: "user" | "assistant" | "system";
  text: string;
  /** Authoritative native timestamp; absent or invalid means the time is unknown. */
  createdAt?: string | null;
  /** Message-level access. Absent means every member of the origin channel may read it. */
  visibleTo?: string[] | null;
  /** A quoted or referenced message. Its text and identity are shown only when the viewer may read it. */
  reference?: { channelId: string; messageId: string; text?: string; visibleTo?: string[] | null } | null;
};
export type HistoryKey = { t: number; s: string; m: string };
/** Return up to `limit` messages of one channel strictly older than `before`, newest first. */
export type HistoryReader = (input: { channelId: string; before?: HistoryKey; limit: number; actorId: string }) => Promise<NativeHistoryMessage[]>;
export type HistoryItem = {
  conversationId: string; messageId: string; authorId: string | null; role: "user" | "assistant" | "system";
  kind: "message" | "notice"; text: string; createdAt: string | null;
  reference?: { conversationId: string; messageId: string; text?: string };
};
export type HistoryPage = { items: HistoryItem[]; cursor: string | null };

const maxRounds = 10;
const invalidCursor = () => new ProductError(422, "invalid_history_cursor", "The history position is not valid. Reload the chat.");

/** Order newest first by time, then origin, then message; the key is total so pagination never skips or repeats. */
export function compareHistoryKeys(a: HistoryKey, b: HistoryKey) {
  return a.t !== b.t ? b.t - a.t : a.s !== b.s ? (a.s < b.s ? 1 : -1) : a.m !== b.m ? (a.m < b.m ? 1 : -1) : 0;
}

/** Milliseconds since the epoch, or undefined when the timestamp is missing or unreadable. */
export function messageTime(value: unknown) {
  if (typeof value !== "string" || !value || value.length > 64) return undefined;
  const parsed = Date.parse(value);
  return Number.isFinite(parsed) ? parsed : undefined;
}

/** Message-level access check shared by scrollback and model context. */
export function messageVisibleTo(message: { visibleTo?: string[] | null }, actorId: string) {
  if (message.visibleTo === undefined || message.visibleTo === null) return true;
  return Array.isArray(message.visibleTo) && message.visibleTo.includes(actorId);
}

/**
 * Origins the actor may read right now: verified project chat sources whose channel is live and
 * of which the actor is currently a member. Callers must have checked project read access.
 */
export async function authorizedHistorySources(tx: ProductQuery, actor: ProductActor, projectId: string) {
  const rows = await tx.unsafe<{ channelId: string }>(`select s.source_channel_id as "channelId" from bp_chat_sources s
    join channel_memberships cm on cm.channel_id=s.source_channel_id and cm.user_id=$2
    join channels ch on ch.id=s.source_channel_id and ch.deleted_at is null
    where s.project_id=$1 order by s.source_channel_id for share of s,cm,ch`, [projectId, actor.id]);
  return new Set(rows.map(row => row.channelId));
}

type Cursor = { v: 1; b: string; s: number; k: HistoryKey };

function binding(projectId: string, canonical: string | null) {
  return createHash("sha256").update(JSON.stringify([projectId, canonical])).digest("hex").slice(0, 24);
}

function decodeCursor(value: string, expected: string): Cursor {
  let parsed: Cursor;
  try { parsed = JSON.parse(Buffer.from(value, "base64url").toString("utf8")); } catch { throw invalidCursor(); }
  const key = parsed?.k;
  if (value.length > 1000 || !parsed || parsed.v !== 1 || typeof parsed.b !== "string" || !Number.isSafeInteger(parsed.s) ||
      !key || !Number.isSafeInteger(key.t) || typeof key.s !== "string" || typeof key.m !== "string" || key.s.length > 200 || key.m.length > 200) throw invalidCursor();
  // A moved canonical binding ends the old scroll; the member reloads from the newest page.
  if (parsed.b !== expected) throw new ProductError(409, "history_cursor_stale", "The chat changed. Reload to continue.");
  return parsed;
}

function encodeCursor(cursor: Cursor) {
  return Buffer.from(JSON.stringify(cursor), "utf8").toString("base64url");
}

type Candidate = { key: HistoryKey; item: HistoryItem };

function candidate(message: NativeHistoryMessage, channelId: string, authorized: Set<string>, actorId: string): Candidate | undefined {
  // Never trust the reader for the origin or access of an item; recheck both on every read.
  if (!message || message.channelId !== channelId || typeof message.id !== "string" || !message.id || message.id.length > 200 ||
      !authorized.has(channelId) || !messageVisibleTo(message, actorId)) return undefined;
  const time = messageTime(message.createdAt);
  const item: HistoryItem = { conversationId: channelId, messageId: message.id, authorId: message.authorId ?? null, role: message.role,
    kind: "message", text: String(message.text ?? ""), createdAt: time === undefined ? null : new Date(time).toISOString() };
  const reference = message.reference;
  // A quote or reference that points at an unreadable origin or message is dropped, not redacted in place.
  if (reference && authorized.has(reference.channelId) && messageVisibleTo(reference, actorId)) {
    item.reference = { conversationId: reference.channelId, messageId: reference.messageId, ...(typeof reference.text === "string" ? { text: reference.text } : {}) };
  }
  // A message with an unknown time sorts as the oldest history so it stays readable and ordering stays total.
  return { key: { t: time ?? 0, s: channelId, m: message.id }, item };
}

type Batch = { entries: Candidate[]; /** The oldest key this origin returned, set only when its batch was full. */ bound?: HistoryKey };

async function readNotices(tx: ProductQuery, projectId: string, actorId: string, authorized: Set<string>, before: HistoryKey | undefined, snapshot: number, limit: number): Promise<Batch> {
  if (!authorized.size) return { entries: [] };
  const rows = await tx.unsafe<{ noticeKey: string; channelId: string; body: { text?: unknown }; t: string }>(`
    select n.notice_key as "noticeKey",n.channel_id as "channelId",n.body,floor(extract(epoch from n.published_at)*1000)::bigint::text as t
    from bp_chat_notices n
    where n.project_id=$1 and n.state='Published' and n.channel_id in (select jsonb_array_elements_text($2::text::jsonb))
      and exists (select 1 from bp_lead_requests request
        join bp_work_items work on (work.project_id,work.id)=(request.project_id,request.work_item_id)
        join channels origin on origin.id=work.native_channel_id and origin.deleted_at is null
        join channel_memberships member on member.channel_id=origin.id and member.user_id=$8
        where (request.project_id,request.id)=(n.project_id,n.request_id)
          and not exists (select 1 from bp_team_lead_thread_work thread
            where (thread.project_id,thread.work_item_id)=(work.project_id,work.id)))
      and floor(extract(epoch from n.published_at)*1000)::bigint<=$3::bigint
      and ($4::bigint is null or (floor(extract(epoch from n.published_at)*1000)::bigint,n.channel_id collate "C",('notice:'||n.notice_key) collate "C")
        < ($4::bigint,$5::text collate "C",$6::text collate "C"))
    order by floor(extract(epoch from n.published_at)*1000)::bigint desc,n.channel_id collate "C" desc,('notice:'||n.notice_key) collate "C" desc limit $7::integer`,
  [projectId, JSON.stringify([...authorized]), snapshot, before?.t ?? null, before?.s ?? null, before?.m ?? null, limit, actorId]);
  const entries = rows.map<Candidate>(row => {
    const t = Number(row.t);
    return { key: { t, s: row.channelId, m: `notice:${row.noticeKey}` }, item: { conversationId: row.channelId, messageId: `notice:${row.noticeKey}`,
      authorId: null, role: "system", kind: "notice", text: typeof row.body?.text === "string" ? row.body.text : "", createdAt: new Date(t).toISOString() } };
  });
  return { entries, ...(rows.length >= limit && entries.length ? { bound: entries[entries.length - 1].key } : {}) };
}

/** Strategy revision notices are chat items too, read under the same channel authorization as request notices. */
async function readStrategyNotices(tx: ProductQuery, projectId: string, actorId: string, authorized: Set<string>, before: HistoryKey | undefined, snapshot: number, limit: number): Promise<Batch> {
  if (!authorized.size) return { entries: [] };
  const rows = await tx.unsafe<{ noticeKey: string; channelId: string; body: { text?: unknown }; t: string }>(`
    select (n.work_item_id||':'||n.revision::text) as "noticeKey",n.channel_id as "channelId",n.body,floor(extract(epoch from n.published_at)*1000)::bigint::text as t
    from bp_strategy_notices n
    where n.project_id=$1 and n.state='Published' and n.channel_id in (select jsonb_array_elements_text($2::text::jsonb))
      and exists (select 1 from bp_work_items work
        join channels origin on origin.id=work.native_channel_id and origin.deleted_at is null
        join channel_memberships member on member.channel_id=origin.id and member.user_id=$8
        where (work.project_id,work.id)=(n.project_id,n.work_item_id)
          and not exists (select 1 from bp_team_lead_thread_work thread
            where (thread.project_id,thread.work_item_id)=(work.project_id,work.id)))
      and floor(extract(epoch from n.published_at)*1000)::bigint<=$3::bigint
      and ($4::bigint is null or (floor(extract(epoch from n.published_at)*1000)::bigint,n.channel_id collate "C",('strategy:'||n.work_item_id||':'||n.revision::text) collate "C")
        < ($4::bigint,$5::text collate "C",$6::text collate "C"))
    order by floor(extract(epoch from n.published_at)*1000)::bigint desc,n.channel_id collate "C" desc,('strategy:'||n.work_item_id||':'||n.revision::text) collate "C" desc limit $7::integer`,
  [projectId, JSON.stringify([...authorized]), snapshot, before?.t ?? null, before?.s ?? null, before?.m ?? null, limit, actorId]);
  const entries = rows.map<Candidate>(row => {
    const t = Number(row.t);
    return { key: { t, s: row.channelId, m: `strategy:${row.noticeKey}` }, item: { conversationId: row.channelId, messageId: `strategy:${row.noticeKey}`,
      authorId: null, role: "system", kind: "notice", text: typeof row.body?.text === "string" ? row.body.text : "", createdAt: new Date(t).toISOString() } };
  });
  return { entries, ...(rows.length >= limit && entries.length ? { bound: entries[entries.length - 1].key } : {}) };
}

export async function readConversationNotices(database: { begin<T>(callback: (tx: ProductQuery) => Promise<T>): Promise<T> },
  actor: ProductActor, projectId: string, channelId: string) {
  return database.begin(async tx => {
    await requireProject(tx, actor, projectId, "read");
    if (!(await authorizedHistorySources(tx, actor, projectId)).has(channelId)) {
      throw new ProductError(404, "project_not_found", "Project not found.");
    }
    const channel = new Set([channelId]), now = Date.now();
    const batches = await Promise.all([
      readNotices(tx, projectId, actor.id, channel, undefined, now, 5),
      readStrategyNotices(tx, projectId, actor.id, channel, undefined, now, 5),
    ]);
    return { items: batches.flatMap(batch => batch.entries).sort((a, b) => compareHistoryKeys(a.key, b.key))
      .slice(0, 5).reverse().map(entry => entry.item), cursor: null };
  });
}

async function readOrigin(reader: HistoryReader, actorId: string, channelId: string, authorized: Set<string>, position: HistoryKey | undefined,
  snapshot: number, limit: number): Promise<Batch> {
  const raw = await reader({ channelId, ...(position ? { before: position } : {}), limit, actorId });
  const messages = (Array.isArray(raw) ? raw : []).filter(message => message && message.channelId === channelId && typeof message.id === "string" && message.id && message.id.length <= 200);
  // Re-apply the position here so a reader that ignores it cannot repeat or reorder items.
  const older = messages.map(message => ({ message, key: { t: messageTime(message.createdAt) ?? 0, s: channelId, m: message.id } }))
    .filter(entry => !position || compareHistoryKeys(entry.key, position) > 0);
  const entries = older.filter(entry => entry.key.t <= snapshot)
    .map(entry => candidate(entry.message, channelId, authorized, actorId)).filter((entry): entry is Candidate => !!entry);
  // Items hidden from the viewer still count toward completeness so paging moves past them.
  const oldest = older.length ? older.reduce((a, b) => compareHistoryKeys(a.key, b.key) >= 0 ? a : b).key : undefined;
  return { entries, ...(Array.isArray(raw) && raw.length >= limit && oldest ? { bound: oldest } : {}) };
}

/**
 * Read one page of the project's chat from every authorized origin, newest page first. Project read
 * access and each origin's membership are checked on every call, including resumed pagination, and
 * every item's own access is checked before it is returned. Hidden origins and messages leave no trace
 * in the response. This never starts a model run.
 */
export async function readProjectHistory(database: { begin<T>(callback: (tx: ProductQuery) => Promise<T>): Promise<T> }, actor: ProductActor,
  projectId: string, options: { cursor?: string; pageSize?: number }, reader: HistoryReader | undefined, now = Date.now()): Promise<HistoryPage> {
  const pageSize = options.pageSize ?? 50;
  if (!Number.isInteger(pageSize) || pageSize < 1 || pageSize > 100 || (options.cursor !== undefined && typeof options.cursor !== "string")) {
    throw new ProductError(422, "invalid_history_request", "Request a page of 1 to 100 messages.");
  }
  if (!reader) throw new ProductError(409, "history_unavailable", "Chat history is unavailable.");
  return database.begin(async tx => {
    await requireProject(tx, actor, projectId, "read");
    const [canonical] = await tx.unsafe<{ channelId: string }>("select native_channel_id as \"channelId\" from bp_project_chats where project_id=$1", [projectId]);
    const expected = binding(projectId, canonical?.channelId ?? null);
    const cursor = options.cursor ? decodeCursor(options.cursor, expected) : undefined;
    const snapshot = cursor?.s ?? now;
    const authorized = await authorizedHistorySources(tx, actor, projectId);
    const sources = [...authorized].sort();
    const collected: Candidate[] = [];
    const seen = new Set<string>();
    let position = cursor?.k;
    let exhausted = false;
    for (let round = 0; round < maxRounds && collected.length < pageSize && !exhausted; round++) {
      const batches = await Promise.all([
        ...sources.map(channelId => readOrigin(reader, actor.id, channelId, authorized, position, snapshot, pageSize)),
        readNotices(tx, projectId, actor.id, authorized, position, snapshot, pageSize),
        readStrategyNotices(tx, projectId, actor.id, authorized, position, snapshot, pageSize),
      ]);
      // An origin that returned a full batch may hold unseen items older than its last one, so a
      // merged item is final only while it is at least as new as every full batch's oldest item.
      let bound: HistoryKey | undefined;
      for (const batch of batches) if (batch.bound && (!bound || compareHistoryKeys(batch.bound, bound) < 0)) bound = batch.bound;
      const merged = batches.flatMap(batch => batch.entries).sort((a, b) => compareHistoryKeys(a.key, b.key));
      let full = false;
      for (const entry of merged) {
        if (bound && compareHistoryKeys(entry.key, bound) > 0) break;
        position = entry.key;
        const identity = `${entry.key.s}\u0000${entry.key.m}`;
        if (seen.has(identity)) continue;
        seen.add(identity);
        collected.push(entry);
        if (collected.length >= pageSize) { full = true; break; }
      }
      if (full) break;
      // Everything down to the bound is consumed, including hidden items; continue strictly below it.
      if (bound) position = bound; else exhausted = true;
    }
    const items = collected.slice(0, pageSize).map(entry => entry.item).reverse();
    return { items, cursor: exhausted || !position ? null : encodeCursor({ v: 1, b: expected, s: snapshot, k: position }) };
  });
}
