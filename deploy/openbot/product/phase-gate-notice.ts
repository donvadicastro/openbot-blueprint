import { createHash } from 'node:crypto';
import { ProductError, type ProductQuery } from './access.js';
import type { ProductDatabase } from './store.js';
import { acceptEntry, readEntryConfig } from './thread-entries.js';

const GATE_REFUSALS = new Set(['stage_not_open', 'stage_not_advanced', 'assignment_required', 'assignment_stale']);

/** Posts the refusal of a phase start to TEAM_LEAD as a system notice in the work's thread. A repeated refusal posts one notice. */
async function postGateRefusal(tx: ProductQuery, request: { projectId: string; runId: string; phase: string }, reason: string) {
  const [link] = await tx.unsafe<{ threadId: string; leadAssignmentId: string }>(`
    select link.thread_id as "threadId",c.team_lead_assignment_id as "leadAssignmentId"
    from bp_workflow_runs r
    join bp_team_lead_thread_work link on (link.project_id,link.work_item_id)=(r.project_id,r.work_item_id)
    join bp_team_lead_threads h on (h.project_id,h.id)=(link.project_id,link.thread_id)
    join bp_project_chats c on (c.project_id,c.native_channel_id)=(h.project_id,h.channel_id)
    where r.project_id=$1 and r.id=$2`, [request.projectId, request.runId]);
  const config = link ? await readEntryConfig(tx, request.projectId) : null;
  if (!link || !config) return;
  await acceptEntry(tx, config, {
    projectId: request.projectId, threadId: link.threadId, author: { kind: 'system' }, recipients: [{ kind: 'bot', assignmentId: link.leadAssignmentId }],
    idempotencyKey: createHash('sha256').update(JSON.stringify([request.runId, request.phase, reason])).digest('hex').slice(0, 60),
    summary: `The ${request.phase} phase could not start. ${reason}`,
  });
}

/** Runs a phase start and, when the review gate refuses it, tells TEAM_LEAD which condition is unmet before the refusal propagates. */
export async function noticeOnGateRefusal<T>(database: ProductDatabase, request: { projectId: string; runId: string; phase: string }, start: () => Promise<T>): Promise<T> {
  try {
    return await start();
  } catch (error) {
    if (error instanceof ProductError && GATE_REFUSALS.has(error.code)) {
      await database.begin(tx => postGateRefusal(tx, request, error.message))
        .catch(failure => console.error('The gate refusal notice was not recorded.', failure instanceof ProductError ? failure.code : 'unknown'));
    }
    throw error;
  }
}
