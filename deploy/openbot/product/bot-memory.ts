import { randomUUID } from 'node:crypto';
import { ProductError, type ProductQuery } from './access.js';
import { acceptEntry, readEntryConfig } from './thread-entries.js';
import type { Blueprint } from './contract/types.js';

type MemoryScope = { projectId: string; threadId: string; assignmentId: string; channelId: string };
type MemoryChange =
  | { action: 'remember'; sourceEntryId: string; problem: string; resolution: string; appliesWhen: string; replace?: string; reason?: string; consolidate?: string[] }
  | { action: 'remove'; sourceEntryId: string; entryId: string };
type MemoryRow = { id: string; revision: number; guidance: string; applicability: string | null; changeKind: string };

const invalid = (message: string) => new ProductError(422, 'invalid_memory', message);
const sensitive = /\b[\w.+-]+@[\w.-]+\.[A-Za-z]{2,}\b|\b(?:\+?\d[\s().-]*){10,15}\b|-----BEGIN [A-Z ]*PRIVATE KEY-----|\b(?:gh[pousr]_|github_pat_|sk-(?:proj-)?|AKIA|ASIA)[A-Za-z0-9_-]{12,}|\b(?:password|secret|api[_ -]?key|access[_ -]?token|credential)\s*[:=]\s*\S+/i;

export function validateMemoryText(input: { problem: string; resolution: string; appliesWhen: string; reason?: string }, maxChars: number) {
  const problem = input.problem.trim(), resolution = input.resolution.trim(), appliesWhen = input.appliesWhen.trim(), reason = input.reason?.trim();
  if (!problem || !resolution || !appliesWhen) throw invalid('Describe the recurring problem, its resolution, and when it applies.');
  const guidance = `${problem} → ${resolution}`;
  const text = [guidance, appliesWhen, reason].filter(Boolean).join(' ');
  if ([...text].length > maxChars) throw invalid(`Keep the memory at or below ${maxChars} characters.`);
  if (sensitive.test(text) || text.includes('\0')) throw invalid('Rewrite the memory without personal details or credentials.');
  return { problem, resolution, appliesWhen, reason, guidance };
}

/** The caller has authenticated the bot's assignment. Load all of its current entries for this project. */
export async function loadBotMemory(tx: ProductQuery, projectId: string, assignmentId: string): Promise<MemoryRow[]> {
  try {
    return await tx.unsafe<MemoryRow>(`
      select e.id,r.revision,r.guidance,r.applicability,r.change_kind as "changeKind"
      from bp_memory_entries e join bp_memory_revisions r
        on (r.project_id,r.assignment_id,r.entry_id,r.revision)=(e.project_id,e.assignment_id,e.id,e.current_revision)
      where e.project_id=$1 and e.assignment_id=$2 and r.change_kind<>'removed'
      order by r.created_at,e.id`, [projectId, assignmentId]);
  } catch {
    throw new ProductError(409, 'memory_unavailable', 'The assistant’s project memory could not be loaded.');
  }
}

async function sourceUser(tx: ProductQuery, scope: MemoryScope, change: MemoryChange) {
  const [origin] = await tx.unsafe<{ userId: string; role: string }>(`
    select coalesce(original.author_user_id,e.author_user_id) as "userId",a.role_key as role
    from bp_thread_entries e join bp_assignments a on a.project_id=e.project_id and a.id=$4
    left join bp_input_handoffs h on (h.project_id,h.thread_id,h.source_entry_id,h.recipient_role)=(e.project_id,e.thread_id,e.entry_id,a.role_key)
      and h.source_type in ('user-instruction','confirmed-decision')
    left join bp_thread_entries original on (original.project_id,original.thread_id,original.entry_id)=(h.project_id,h.thread_id,h.source_reference)
      and original.author_kind='user'
    where (e.project_id,e.thread_id,e.entry_id)=($1,$2,$3)
      and (original.entry_id is not null or e.author_kind='user')
      and (exists (select 1 from bp_thread_entry_recipients recipient
        where (recipient.project_id,recipient.thread_id,recipient.entry_id,recipient.recipient_ref)=(e.project_id,e.thread_id,e.entry_id,a.id)
          and recipient.recipient_kind='bot')
        or exists (select 1 from bp_settled_decisions s where (s.project_id,s.thread_id,s.entry_id)=(e.project_id,e.thread_id,e.entry_id)
          and s.affected_roles ? a.role_key))
      and ($5::text is null or (e.author_kind='user' and exists (select 1 from jsonb_array_elements(e.records) record
        where record->>'type'='memory-removal-request' and record->'payload'->>'entryId'=$5)))`,
  [scope.projectId, scope.threadId, change.sourceEntryId, scope.assignmentId, change.action === 'remove' ? change.entryId : null]);
  if (!origin) throw new ProductError(403, 'memory_source_refused', 'Use user feedback or a settled decision addressed to your role.');
  return origin;
}

export async function changeBotMemory(tx: ProductQuery, scope: MemoryScope, change: MemoryChange) {
  const config = await readEntryConfig(tx, scope.projectId);
  const [settings] = await tx.unsafe<{ limits: NonNullable<Blueprint['business']>['memoryLimits'] }>(`
    select b.definition#>'{business,memoryLimits}' as limits from bp_projects p join bp_blueprint_versions b
      on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where p.id=$1`, [scope.projectId]);
  if (!config || !settings?.limits) throw invalid('This project does not declare bot memory limits.');
  const origin = await sourceUser(tx, scope, change);
  const key = [scope.projectId, scope.assignmentId];
  // Follow the same lock order as the delivery write path so a bot cannot race a memory or thread update.
  await tx.unsafe('select pg_advisory_xact_lock(hashtextextended($1,0))', [`thread-entries:${scope.projectId}:${scope.threadId}`]);
  await tx.unsafe('select pg_advisory_xact_lock(hashtextextended($1,0))', [JSON.stringify([...key, 'guidance'])]);
  const [prior] = await tx.unsafe<{ entryId: string; revision: number; statementEntryId: string }>(`
    select entry_id as "entryId",revision,statement_entry_id as "statementEntryId" from bp_memory_statements
    where project_id=$1 and assignment_id=$2 and thread_id=$3 and source_entry_id=$4 limit 1`,
  [...key, scope.threadId, change.sourceEntryId]);
  if (prior) return { ...prior, existing: true };

  const active = await loadBotMemory(tx, scope.projectId, scope.assignmentId);
  const byId = new Map(active.map(entry => [entry.id, entry]));
  const remove = change.action === 'remove' ? [change.entryId] : [...new Set(change.consolidate ?? [])];
  const replacing = change.action === 'remember' && change.replace ? byId.get(change.replace) : undefined;
  if (remove.some(id => !byId.has(id)) || (change.action === 'remember' && change.replace && !replacing)
      || (replacing && remove.includes(replacing.id))) throw invalid('Choose a current memory entry belonging to this assistant.');
  const text = change.action === 'remember' ? validateMemoryText(change, settings.limits.maxChars) : undefined;
  if (text && (replacing || remove.length) && !text.reason) throw invalid('Explain why the existing guidance should change.');
  if (text && active.length - remove.length + Number(!replacing) > settings.limits.maxEntries) {
    throw invalid('Consolidate redundant entries before adding another memory.');
  }
  const next = text ? { id: replacing?.id ?? randomUUID(), revision: (replacing?.revision ?? 0) + 1,
    guidance: text.guidance, applicability: text.appliesWhen } : undefined;
  const revisions = remove.map(id => {
    const entry = byId.get(id)!;
    return { ...entry, revision: entry.revision + 1, changeKind: 'removed' };
  });
  if (next) revisions.push({ ...next, changeKind: remove.length ? 'consolidated' : replacing ? 'replaced' : 'added' });

  const announced = next ?? revisions[0];
  const statement = await acceptEntry(tx, config, {
    projectId: scope.projectId, threadId: scope.threadId, answersEntryId: change.sourceEntryId,
    author: { kind: 'bot', assignmentId: scope.assignmentId, role: origin.role },
    recipients: [{ kind: 'user', userId: origin.userId }],
    summary: text ? `Remembered: ${text.guidance}. Applies when ${text.appliesWhen}.${text.reason ? ` ${text.reason}` : ''}`
      : 'Removed this guidance from my project memory.',
    records: text ? [{ type: 'memory-statement', payload: {
      entryId: announced.id, problem: text.problem, resolution: text.resolution, appliesWhen: text.appliesWhen,
      sourceEntryId: change.sourceEntryId, ...(replacing ? { replacedEntryId: replacing.id } : {}),
    } }] : [{ type: 'memory-removal-confirmation', payload: { entryId: announced.id } }],
  });
  if (!statement.ok) throw invalid('The memory statement could not be posted in this thread.');
  for (const revision of revisions) {
    if (revision.revision === 1) await tx.unsafe(`insert into bp_memory_entries(project_id,assignment_id,id,current_revision) values($1,$2,$3,1)`,
      [...key, revision.id]);
    await tx.unsafe(`insert into bp_memory_revisions(project_id,assignment_id,entry_id,revision,guidance,feedback_source,author_id,
      applicability,authored_by_assignment_id,change_kind,supersedes_revision) values($1,$2,$3,$4,$5,$6::text::jsonb,$7,$8,$2,$9,$10)`,
    [...key, revision.id, revision.revision, revision.guidance,
      JSON.stringify({ conversationId: scope.channelId, messageId: change.sourceEntryId }), origin.userId, revision.applicability,
      revision.changeKind, revision.revision > 1 ? revision.revision - 1 : null]);
    await tx.unsafe('update bp_memory_entries set current_revision=$4 where project_id=$1 and assignment_id=$2 and id=$3',
      [...key, revision.id, revision.revision]);
    await tx.unsafe(`insert into bp_memory_statements(project_id,assignment_id,entry_id,revision,thread_id,statement_entry_id,source_entry_id)
      values($1,$2,$3,$4,$5,$6,$7)`,
    [...key, revision.id, revision.revision, scope.threadId, statement.entryId, revision.id === announced.id ? change.sourceEntryId : null]);
  }
  return { entryId: announced.id, revision: announced.revision, statementEntryId: statement.entryId, existing: false };
}

export type MemoryMigrationFlag = { assignmentId: string; entryId: string; reason: 'too-long' | 'unstructured' | 'unsafe' };

/**
 * One-time job that brings guidance recorded before bot memory had limits into the thread. Each current entry that already
 * fits the limits is announced as remembered, with the user message it came from, so the user can see it. An entry that does
 * not fit is never rewritten or shortened: it stays as it was and the Team Lead gets a notice naming the entry and the reason,
 * without its text. Superseded and removed revisions, and entries with no user message in a thread, are skipped. A rerun
 * announces nothing twice, because an announced revision has a statement and a notice has a fixed idempotency key
 * (letters, digits, hyphen and underscore only, as every thread entry key must be).
 */
export async function migrateBotMemory(tx: ProductQuery, projectId: string) {
  const config = await readEntryConfig(tx, projectId);
  const [settings] = await tx.unsafe<{ limits: NonNullable<Blueprint['business']>['memoryLimits'] }>(`
    select b.definition#>'{business,memoryLimits}' as limits from bp_projects p join bp_blueprint_versions b
      on (p.blueprint_key,p.blueprint_version)=(b.blueprint_key,b.version) where p.id=$1`, [projectId]);
  const [chat] = await tx.unsafe<{ leadAssignmentId: string }>(`select team_lead_assignment_id as "leadAssignmentId" from bp_project_chats
    where project_id=$1 and team_lead_assignment_id is not null limit 1`, [projectId]);
  if (!config || !settings?.limits || !chat) throw invalid('This project does not declare bot memory limits.');
  const entries = await tx.unsafe<{ assignmentId: string; role: string; entryId: string; revision: number; guidance: string;
    applicability: string | null; channelId: string | null; threadId: string | null; sourceEntryId: string | null; userId: string | null }>(`/*memory:migrate-list*/
    select e.assignment_id as "assignmentId",a.role_key as role,e.id as "entryId",r.revision,r.guidance,r.applicability,
      r.feedback_source->>'conversationId' as "channelId",src.thread_id as "threadId",src.entry_id as "sourceEntryId",src.author_user_id as "userId"
    from bp_memory_entries e
    join bp_memory_revisions r on (r.project_id,r.assignment_id,r.entry_id,r.revision)=(e.project_id,e.assignment_id,e.id,e.current_revision)
    join bp_assignments a on (a.project_id,a.id)=(e.project_id,e.assignment_id)
    left join bp_thread_entries src on src.project_id=e.project_id and src.legacy_source='lead-message'
      and src.legacy_id=r.feedback_source->>'messageId' and src.author_kind='user'
    where e.project_id=$1 and r.change_kind<>'removed' and not exists (
      select 1 from bp_memory_statements s where (s.project_id,s.assignment_id,s.entry_id,s.revision)=(e.project_id,e.assignment_id,e.id,r.revision))
    order by r.created_at,e.id`, [projectId]);
  const migrated: { assignmentId: string; entryId: string }[] = [], flagged: MemoryMigrationFlag[] = [];
  let skipped = 0;
  for (const entry of entries) {
    if (!entry.threadId || !entry.sourceEntryId || !entry.userId) { skipped++; continue; }
    const [problem, ...rest] = entry.guidance.split(' → ');
    const resolution = rest.join(' → '), appliesWhen = entry.applicability?.trim() ?? '';
    let reason: MemoryMigrationFlag['reason'] | undefined;
    if (!problem.trim() || !resolution.trim() || !appliesWhen) reason = 'unstructured';
    else {
      try { validateMemoryText({ problem, resolution, appliesWhen }, settings.limits.maxChars); }
      catch (error) { reason = error instanceof ProductError && /characters/.test(error.message) ? 'too-long' : 'unsafe'; }
    }
    await tx.unsafe('select pg_advisory_xact_lock(hashtextextended($1,0))', [`thread-entries:${projectId}:${entry.threadId}`]);
    if (reason) {
      const notice = await acceptEntry(tx, config, {
        projectId, threadId: entry.threadId, author: { kind: 'system' }, answersEntryId: entry.sourceEntryId,
        idempotencyKey: `memory-migration-flag-${entry.assignmentId}-${entry.entryId}-${entry.revision}`,
        recipients: [{ kind: 'bot', assignmentId: chat.leadAssignmentId }],
        summary: `The ${entry.role} assistant has remembered guidance (entry ${entry.entryId}) that cannot be carried into its limited memory as written (${reason}). It was left unchanged. Ask the user to shorten or remove it.`,
      });
      if (!notice.ok) throw invalid('The memory migration notice could not be posted in the thread.');
      flagged.push({ assignmentId: entry.assignmentId, entryId: entry.entryId, reason });
      continue;
    }
    const text = validateMemoryText({ problem, resolution, appliesWhen }, settings.limits.maxChars);
    const statement = await acceptEntry(tx, config, {
      projectId, threadId: entry.threadId, answersEntryId: entry.sourceEntryId,
      idempotencyKey: `memory-migration-${entry.assignmentId}-${entry.entryId}-${entry.revision}`,
      author: { kind: 'bot', assignmentId: entry.assignmentId, role: entry.role },
      recipients: [{ kind: 'user', userId: entry.userId }],
      summary: `Remembered: ${text.guidance}. Applies when ${text.appliesWhen}.`,
      records: [{ type: 'memory-statement', payload: { entryId: entry.entryId, problem: text.problem, resolution: text.resolution,
        appliesWhen: text.appliesWhen, sourceEntryId: entry.sourceEntryId } }],
    });
    if (!statement.ok) throw invalid('The memory statement could not be posted in this thread.');
    await tx.unsafe(`insert into bp_memory_statements(project_id,assignment_id,entry_id,revision,thread_id,statement_entry_id,source_entry_id)
      values($1,$2,$3,$4,$5,$6,$7) on conflict do nothing`,
    [projectId, entry.assignmentId, entry.entryId, entry.revision, entry.threadId, statement.entryId, entry.sourceEntryId]);
    migrated.push({ assignmentId: entry.assignmentId, entryId: entry.entryId });
  }
  return { migrated, flagged, skipped };
}
