import { randomUUID } from "node:crypto";
import { ProductError, type ProductQuery } from "./access.js";

/**
 * Deliveries carry the mutable state of a message to one bot. A bot runs only from a delivery it has claimed, a failed
 * delivery is never retried by a background process, and a failure records an error class and nothing else.
 */

/** The only reasons a delivery can fail. A class is a short code and never holds a stack trace, identifier, or credential. */
export const ERROR_CLASSES = ["lease-expired", "invalid-reply", "turn-failed", "memory-unavailable"] as const;
export type ErrorClass = typeof ERROR_CLASSES[number];

export interface ClaimedDelivery {
  projectId: string;
  id: string;
  threadId: string;
  entryId: string;
  assignmentId: string;
  claimId: string;
  attempts: number;
  /** Set on a reminder: the request entry it repeats. */
  reminderOf: string | null;
}

export interface DeliveryFailure { projectId: string; id: string; threadId: string; entryId: string; assignmentId: string; errorClass: ErrorClass }

const notClaimed = () => new ProductError(409, "delivery_not_claimed", "This delivery is not claimed by the caller.");

function requireLease(minutes: number) {
  if (!Number.isInteger(minutes) || minutes < 1 || minutes > 240) throw new ProductError(422, "invalid_delivery_settings", "Use a lease of 1 to 240 minutes.");
}

/**
 * Claims the next pending delivery with a lease. A bot has one delivery running per thread, and its deliveries keep their
 * order. A reminder whose original request already has an answer is closed without running the bot.
 */
export async function claimDelivery(tx: ProductQuery, options: { leaseMinutes: number; excludeLeadIngress?: boolean }): Promise<ClaimedDelivery | undefined> {
  requireLease(options.leaseMinutes);
  await tx.unsafe(`/*delivery:skip-answered*/ update bp_thread_deliveries d
    set state='Answered',answered_by_entry_id=a.answered_by_entry_id,updated_at=clock_timestamp()
    from bp_thread_deliveries a
    where d.state='Pending' and d.reminder_of_entry_id is not null
      and (a.project_id,a.thread_id,a.entry_id,a.recipient_assignment_id)=(d.project_id,d.thread_id,d.reminder_of_entry_id,d.recipient_assignment_id)
      and a.state='Answered'
    returning d.id`);
  const [claimed] = await tx.unsafe<ClaimedDelivery>(`/*delivery:claim*/ with picked as (
      select d.project_id,d.id,
        coalesce((b.definition#>>'{business,messageLimits,leaseMinutes}')::integer,$2::integer) as lease_minutes
      from bp_thread_deliveries d
      join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
      join bp_projects p on p.id=d.project_id
      join bp_blueprint_versions b on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version)
      where d.state='Pending' and (not $3::boolean or e.legacy_source is distinct from 'lead-message' or not exists (
        select 1 from bp_project_chats c join bp_team_lead_threads h on (h.project_id,h.channel_id)=(c.project_id,c.native_channel_id)
        where (h.project_id,h.id,c.team_lead_assignment_id)=(d.project_id,d.thread_id,d.recipient_assignment_id)))
        and (not $3::boolean or not e.records @> '[{"type":"phase-assignment"}]'::jsonb)
        and not exists (
        select 1 from bp_thread_deliveries o
        where (o.project_id,o.thread_id,o.recipient_assignment_id)=(d.project_id,d.thread_id,d.recipient_assignment_id)
          and (o.state='Running' or (o.state='Pending' and (o.created_at,o.id)<(d.created_at,d.id))))
      order by d.created_at,d.id limit 1 for update of d skip locked
    )
    update bp_thread_deliveries d set state='Running',attempts=d.attempts+1,claim_id=$1,
      lease_until=now()+make_interval(mins=>p.lease_minutes),updated_at=clock_timestamp()
    from picked p where (d.project_id,d.id)=(p.project_id,p.id)
    returning d.project_id as "projectId",d.id,d.thread_id as "threadId",d.entry_id as "entryId",
      d.recipient_assignment_id as "assignmentId",d.claim_id as "claimId",d.attempts,d.reminder_of_entry_id as "reminderOf"`,
  [randomUUID(), options.leaseMinutes, options.excludeLeadIngress ?? false]);
  return claimed;
}

/** Fails every running delivery whose lease has ended. The turn fails and nothing else changes: no score, gate, or participant state. */
export async function expireLeases(tx: ProductQuery): Promise<DeliveryFailure[]> {
  return tx.unsafe<DeliveryFailure>(`/*delivery:expire*/ update bp_thread_deliveries
    set state='Failed',error_class='lease-expired',claim_id=null,lease_until=null,updated_at=clock_timestamp()
    where state='Running' and lease_until<=now()
    returning project_id as "projectId",id,thread_id as "threadId",entry_id as "entryId",
      recipient_assignment_id as "assignmentId",error_class as "errorClass"`);
}

/** Closes a claimed delivery with the entry the bot sent in reply. The reply must come from the named bot. */
export async function recordReply(tx: ProductQuery, input: { projectId: string; deliveryId: string; claimId: string; replyEntryId: string }) {
  const rows = await tx.unsafe<{ id: string }>(`/*delivery:answer*/ update bp_thread_deliveries d
    set state='Answered',answered_by_entry_id=$4,claim_id=null,lease_until=null,updated_at=clock_timestamp()
    where d.project_id=$1 and d.id=$2 and d.claim_id=$3 and d.state='Running' and d.lease_until>now()
      and exists (select 1 from bp_thread_entries e where (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,$4)
        and e.author_assignment_id=d.recipient_assignment_id)
    returning d.id`, [input.projectId, input.deliveryId, input.claimId, input.replyEntryId]);
  if (!rows.length) throw notClaimed();
}

/** Fails a claimed delivery. Only a known error class is accepted. */
export async function recordFailure(tx: ProductQuery, input: { projectId: string; deliveryId: string; claimId: string; errorClass: string }): Promise<DeliveryFailure> {
  if (!(ERROR_CLASSES as readonly string[]).includes(input.errorClass)) throw new ProductError(422, "invalid_error_class", "Use one of the declared error classes.");
  const [failed] = await tx.unsafe<DeliveryFailure>(`/*delivery:fail*/ update bp_thread_deliveries
    set state='Failed',error_class=$4,claim_id=null,lease_until=null,updated_at=clock_timestamp()
    where project_id=$1 and id=$2 and claim_id=$3 and state='Running'
    returning project_id as "projectId",id,thread_id as "threadId",entry_id as "entryId",
      recipient_assignment_id as "assignmentId",error_class as "errorClass"`, [input.projectId, input.deliveryId, input.claimId, input.errorClass]);
  if (!failed) throw notClaimed();
  return failed;
}

/** Every bot invocation passes through here. A bot without its own claimed, unexpired delivery does not run. */
export async function requireClaimedDelivery(tx: ProductQuery, input: { projectId: string; deliveryId: string; claimId: string; assignmentId: string }) {
  const [delivery] = await tx.unsafe<{ id: string; threadId: string; entryId: string }>(`/*delivery:require*/ select d.id,d.thread_id as "threadId",d.entry_id as "entryId"
    from bp_thread_deliveries d
    where d.project_id=$1 and d.id=$2 and d.claim_id=$3 and d.recipient_assignment_id=$4 and d.state='Running' and d.lease_until>now() for share`,
  [input.projectId, input.deliveryId, input.claimId, input.assignmentId]);
  if (!delivery) throw new ProductError(403, "delivery_required", "A bot runs only from a delivery of a message that names it.");
  return delivery;
}

export interface OpenRequest { entryId: string; recipient: string; ageMinutes: number }

/**
 * Derives the requests a bot sent that still have no answering entry: a delivery that is not answered and is not itself a
 * reminder. Nothing is stored for this and nothing is scheduled. The caller decides whether to show or repeat a request.
 */
export async function readOpenRequests(tx: ProductQuery, input: { projectId: string; threadId: string; authorAssignmentId: string; limit?: number }): Promise<OpenRequest[]> {
  return tx.unsafe<OpenRequest>(`/*delivery:open-requests*/ select d.entry_id as "entryId",a.role_key as recipient,
      greatest(0,floor(extract(epoch from now()-d.created_at)/60))::integer as "ageMinutes"
    from bp_thread_deliveries d
    join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
    join bp_assignments a on (a.project_id,a.id)=(d.project_id,d.recipient_assignment_id)
    where d.project_id=$1 and d.thread_id=$2 and e.author_assignment_id=$3 and d.state<>'Answered'
      and d.reminder_of_entry_id is null
    order by d.created_at,d.id limit $4`, [input.projectId, input.threadId, input.authorAssignmentId, input.limit ?? 20]);
}

/**
 * Finds one request the author sent to one recipient that can be repeated, with the number of reminders already sent.
 * A phase assignment is not a request that can be repeated.
 */
export async function readReminderTarget(tx: ProductQuery, input: { projectId: string; threadId: string; entryId: string; recipientAssignmentId: string; authorAssignmentId: string }) {
  const [request] = await tx.unsafe<{ entryId: string; reminders: string }>(`/*delivery:reminder-target*/
    select d.entry_id as "entryId",(select count(*) from bp_thread_deliveries other
      where (other.project_id,other.thread_id,other.recipient_assignment_id,other.reminder_of_entry_id)=
      (d.project_id,d.thread_id,d.recipient_assignment_id,d.entry_id))::text as reminders
    from bp_thread_deliveries d
    join bp_thread_entries e on (e.project_id,e.thread_id,e.entry_id)=(d.project_id,d.thread_id,d.entry_id)
    where d.project_id=$1 and d.thread_id=$2 and d.entry_id=$3 and d.recipient_assignment_id=$4
      and e.author_assignment_id=$5 and d.reminder_of_entry_id is null
      and not e.records @> '[{"type":"phase-assignment"}]'::jsonb`,
  [input.projectId, input.threadId, input.entryId, input.recipientAssignmentId, input.authorAssignmentId]);
  return request ? { entryId: request.entryId, reminders: Number(request.reminders) } : undefined;
}
