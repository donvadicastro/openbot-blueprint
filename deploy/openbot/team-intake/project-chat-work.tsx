import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { IconSettings, IconX } from '@tabler/icons-react';
import { Streamdown, defaultRehypePlugins } from 'streamdown';
import { tryClient } from '@/lib/client';
import { markdownComponents } from '@/lib/markdown';
import { BusinessProjects, OutcomeRetirementForm, QaProgressView, type WorkDetail } from './business-projects';
import { DomainRecordCard, projectReportHref } from './domain-record-card';
import { workflowStatusMessage } from './workflow-status-message';

type WorkSummary = { id: string; request: string; conversationId: string; runState?: string | null; runPhase?: string | null };
type RoleView = { id: string; role: string; label: string; recordTypes: string[] };
type QaState = { projectId: string; conversationId: string; workItemId: string; runId: string; viewId: string;
  records: { type: string; revisionId: string; stale: boolean; fields: Record<string, unknown> }[];
  qaProgress: WorkDetail['runs'][number]['qaProgress'] };

function useChatWorkDetail(projectId: string, workItemId: string, enabled: boolean) {
  return useQuery({ queryKey: ['chat-work-detail', projectId, workItemId], enabled, refetchInterval: 5000,
    queryFn: async ({ signal }): Promise<WorkDetail> => {
      const response = await tryClient(`/api/products/${encodeURIComponent(projectId)}/work-items/${encodeURIComponent(workItemId)}`, { signal });
      if (!response.ok) throw new Error('Work details are unavailable.');
      return ((await response.json()) as { workItem: WorkDetail }).workItem;
    } });
}

/** Show only work originating in this conversation and use the blueprint's QA view. */
export function ProjectChatWork({ projectId, conversationId, workItemId, threadId }: {
  projectId: string; conversationId: string; workItemId?: string; threadId?: string;
}) {
  const [picked, setSelected] = useState('');
  const [selectedView, setSelectedView] = useState('');
  // Work records and evidence stay behind this on-demand control until opened
  const [open, setOpen] = useState(false);
  const items = useQuery({ queryKey: ['chat-work', projectId, conversationId, workItemId], refetchInterval: 10000,
    queryFn: async ({ signal }): Promise<WorkSummary[]> => {
      const filter = workItemId ? `?workItemId=${encodeURIComponent(workItemId)}` : '';
      const response = await tryClient(`/api/products/${encodeURIComponent(projectId)}/work-items${filter}`, { signal });
      if (!response.ok) throw new Error('Project work is unavailable.');
      return ((await response.json()) as { workItems: WorkSummary[] }).workItems.filter(item =>
        item.conversationId === conversationId && (!workItemId || item.id === workItemId));
    } });
  const blueprint = useQuery({ queryKey: ['chat-blueprint', projectId],
    queryFn: async ({ signal }): Promise<RoleView[]> => {
      const response = await tryClient(`/api/products/${encodeURIComponent(projectId)}/blueprint`, { signal });
      if (!response.ok) throw new Error('Project views are unavailable.');
      const data = await response.json() as { agents?: { id: string; name: string }[]; business?: {
        roles?: { id: string; agentId: string }[]; views?: { id: string; role: string; recordTypes: string[] }[] } };
      return (data.business?.views ?? []).map(view => {
        const role = data.business?.roles?.find(item => item.id === view.role);
        return { ...view, label: data.agents?.find(agent => agent.id === role?.agentId)?.name ?? view.role };
      });
    } });
  // Select the newest work item so its outcome is shown without a click
  const selected = items.data?.find(item => item.id === picked)?.id ?? items.data?.[0]?.id ?? '';
  const visible = !items.isError && items.data?.some(item => item.id === selected);
  const detail = useChatWorkDetail(projectId,selected,Boolean(visible));
  const work = !detail.isError && detail.data?.conversationId === conversationId && detail.data.id === selected ? detail.data : undefined;
  const runs = work?.runs ?? [];
  const preferredRole = runs.some(run => run.qaProgress.length > 0) ? 'qa' : 'team-lead';
  const activeView = blueprint.data?.find(view => view.id === selectedView) ?? blueprint.data?.find(view => view.role === preferredRole) ?? blueprint.data?.[0];
  const approvalView = blueprint.data?.find(view => view.recordTypes.includes('release-target') && view.recordTypes.includes('qa-evidence'));
  if (!workItemId && (items.isError || !items.data?.length)) return null;
  const workItems = items.isError ? [] : items.data ?? [];
  // Finished runs are announced outside the collapsible panel so nobody has to open it to learn the outcome
  const finished = workItems.filter(item => item.runState === 'Completed' || item.runState === 'Blocked').slice(0, 3);
  return <>
  {runs.filter(run => run.canRecover).map(run =>
    <WorkflowStatus key={run.id} projectId={projectId} workItemId={selected} runId={run.id} phase={run.currentPhase}
      request={work?.request ?? ''} attempt={run.attempts.at(-1)} />)}
  {!threadId && finished.length > 0 && <div className="max-h-24 space-y-1 overflow-y-auto border-b px-3 py-2 text-sm" role="status" aria-label="Finished work">
    {finished.map(item => <p key={item.id}>
      <span className="font-medium">{item.runState === 'Completed' ? `Run finished (${item.runPhase ?? 'complete'})` : 'Run blocked'}</span>{': '}{item.request}{' '}
      <button type="button" className="underline" onClick={() => { setSelected(item.id); setOpen(true); }}>Show outcome</button>
    </p>)}
  </div>}
  {threadId && runs.flatMap(run =>
    run.decisions.filter(decision => decision.state === 'Pending').map(decision =>
      <ChatDecision key={`${run.id}:${decision.id}`} projectId={projectId} workItemId={selected} runId={run.id}
        decision={decision} threadId={threadId} onSaved={() => { void detail.refetch(); }} />))}
  <details className="border-b px-3 py-2 text-sm" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">{threadId ? 'Work details' : 'Project work in this conversation'}</summary>
    <div className="max-h-[35vh] space-y-2 overflow-y-auto py-2">
      {workItems.length === 1 && <p className="whitespace-pre-wrap break-words">{workItems[0].request}</p>}
      {workItems.length > 1 && <ul>{workItems.map(item => <li key={item.id}>
        <button type="button" className="text-left underline" aria-pressed={selected === item.id} onClick={() => setSelected(item.id)}>{item.request}</button>
      </li>)}</ul>}
      {(items.isPending || (visible && detail.isPending)) && <p role="status">Loading work details…</p>}
      {(items.isError || (visible && (detail.isError || (detail.isSuccess && !work)))) &&
        <p role="status">Work details are unavailable.{' '}
          <button type="button" className="underline" onClick={() => { void (items.isError ? items.refetch() : detail.refetch()); }}>Retry</button>
        </p>}
      {items.isSuccess && !workItems.length && <p role="status">This work item is unavailable.</p>}
      {work && !runs.length && <p role="status">No workflow runs yet.</p>}
      {runs.length > 0 && blueprint.isError && <p role="status">Specialist views are unavailable.{' '}
        <button type="button" className="underline" onClick={() => { void blueprint.refetch(); }}>Retry</button>
      </p>}
      {runs.length > 0 && (blueprint.data?.length ?? 0) > 1 && <label className="block">Specialist view{' '}
        <select className="rounded border bg-background px-2 py-1" value={activeView?.id ?? ''} onChange={event => setSelectedView(event.target.value)}>
          {blueprint.data?.map(view => <option key={view.id} value={view.id}>{view.label}</option>)}
        </select>
      </label>}
      {runs.map(run => <div key={run.id} className="space-y-2 rounded border p-2">
        {!blueprint.isError && activeView && <LiveDomainView key={activeView.id} projectId={projectId} conversationId={conversationId} workItemId={selected} runId={run.id} view={activeView} releaseSummary={activeView.id === approvalView?.id} />}
        <p>Phase {run.currentPhase}{run.canRecover ? null : ` · ${run.state}`}</p>
        {run.attempts.at(-1) && !run.canRecover && <p>Attempt {run.attempts.at(-1)?.retryNumber ?? 1} · {run.attempts.at(-1)?.state}</p>}
        {run.attempts.at(-1)?.reason && <p>{run.attempts.at(-1)?.reason}</p>}
        {run.coordination && <div role="status"><p>{run.coordination.reason}</p><p>{run.coordination.nextAction}</p></div>}
        {run.state === 'Running' && run.attempts.at(-1)?.feedbackClarification && <p role="status">Waiting for feedback clarification. Clarify the conflicting feedback with the specialist to continue.</p>}
        {run.state === 'Running' && run.attempts.at(-1)?.state === 'Running' && !!run.attempts.at(-1)?.rejections?.length && <p role="status">The specialist result was rejected and needs attention.</p>}
        {!blueprint.isError && approvalView && approvalView.id !== activeView?.id && (run.decisions.some(decision => decision.state === 'Pending' && decision.approval) || (run.state === 'Completed' && run.currentPhase === 'released')) && <div className="space-y-1">
          <p className="font-medium">Release evidence</p>
          <LiveDomainView key={approvalView.id} projectId={projectId} conversationId={conversationId} workItemId={selected} runId={run.id} view={approvalView} releaseSummary showHeading={false} />
        </div>}
        {run.retirement && <OutcomeRetirementForm key={JSON.stringify(run.retirement)} projectId={projectId} runId={run.id} retirement={run.retirement} onSaved={() => { void detail.refetch(); }} />}
        {!threadId && run.decisions.filter(decision => decision.state === 'Pending').map(decision => <ChatDecision key={decision.id} projectId={projectId} workItemId={selected} runId={run.id} decision={decision} onSaved={() => { void detail.refetch(); }} />)}
        <ProcessTree projectId={projectId} workItemId={selected} run={run} />
      </div>)}
    </div>
  </details>
  </>;
}

type AttemptLine = { retryNumber?: number; state: string } | undefined;

function useRunStatus(projectId: string, workItemId: string, runId: string, enabled: boolean) {
  return useQuery({ queryKey: ['workflow-status', projectId, workItemId, runId], enabled, refetchInterval: 5000, retry: false,
    queryFn: async ({ signal }): Promise<{ state: string; reasonCode?: string }> => {
      const response = await tryClient(`/api/products/${encodeURIComponent(projectId)}/work-items/${encodeURIComponent(workItemId)}/runs/${encodeURIComponent(runId)}/status`, { signal });
      if (!response.ok) throw new Error('Workflow status unavailable');
      return response.json();
    } });
}

function ProcessTree({ projectId, workItemId, run }: { projectId: string; workItemId: string; run: WorkDetail['runs'][number] }) {
  const status = useRunStatus(projectId, workItemId, run.id, !!run.canRecover);
  const plan = run.process;
  if (!plan?.start) return null;
  const seen = new Set<string>();
  const title = (id: string) => id.replaceAll('-', ' ').replace(/^./, ch => ch.toUpperCase());
  const current = run.state === 'Running' && run.canRecover ? status.isError ? undefined : status.data?.state : run.state.toLowerCase();
  function node(id: string, condition?: string): ReactNode {
    if (seen.has(id)) return <li key={id + condition} className="py-1 text-xs text-muted-foreground">{condition && title(condition) + ' · '}↪ {title(id)}</li>;
    seen.add(id);
    const visited = run.attempts.some(a => a.phase === id && a.state === 'Completed');
    const state = id === run.currentPhase ? (({ uncertain: 'Blocked', blocked: 'Blocked', completed: 'Complete', complete: 'Complete', running: 'In progress', waiting: 'Waiting for decision', pending: 'Queued' } as Record<string, string>)[current ?? ''] ?? 'Checking status')
      : visited ? 'Complete' : run.state === 'Completed' ? 'Skipped' : 'Upcoming';
    const edges = plan!.edges.filter(edge => edge.from === id);
    const branching = edges.length > 1;
    return <li key={id + condition}>
      {condition && <span className="text-xs text-muted-foreground">{title(condition)}</span>}
      <div className="flex items-center gap-2 py-1">
        <span aria-hidden="true" className={state === 'Blocked' ? 'font-bold text-amber-600' : 'text-muted-foreground'}>{state === 'Complete' ? '✓' : state === 'Blocked' ? '!' : '○'}</span>
        <span className="font-medium">{title(id)}</span>
        <span className={state === 'Blocked' ? 'rounded bg-amber-100 px-2 text-xs font-semibold text-amber-950' : 'text-xs text-muted-foreground'}>{state}</span>
      </div>
      {!!edges.length && <ul className={branching ? 'ml-3 border-l pl-4' : 'border-l pl-1'}>{edges.map(edge => node(edge.to, branching || edge.label !== 'succeeded' ? edge.label : undefined))}</ul>}
    </li>;
  }
  return <section aria-label="Workflow process" className="rounded border px-3 py-2"><h3 className="font-semibold">Workflow process</h3>
    <ul>{node(plan.start)}</ul></section>;
}

function WorkflowStatus({ projectId, workItemId, runId, phase, request, attempt }: { phase: string; request: string; projectId: string; workItemId: string; runId: string; attempt?: AttemptLine }) {
  const status = useRunStatus(projectId, workItemId, runId, true);
  const phaseLabel = phase === 'implement' ? 'Engineering implementation' : phase.replaceAll('-', ' ').replace(/^./, letter => letter.toUpperCase());
  // Name the attempt by the workflow's real state, not the stored attempt row
  const attemptState = status.data?.state === 'uncertain' ? 'Held' : status.data?.state === 'blocked' ? 'Blocked'
    : status.data?.state === 'waiting' && attempt?.state === 'Running' ? 'Waiting' : attempt?.state;
  const attemptLine = attempt ? <p>Attempt {attempt.retryNumber ?? 1} · {attemptState}</p> : null;
  if (!status.isError && status.data?.state === 'uncertain') return <section aria-label="Blocked workflow" className="border-l-4 border-amber-500 bg-amber-50 px-3 py-2 text-sm text-amber-950 dark:bg-amber-950 dark:text-amber-50">
    <div role="status">
      <p className="font-semibold">Blocked · {phaseLabel}</p>
      <p className="line-clamp-2 font-medium" title={request}>{request}</p>
      <p>{workflowStatusMessage(status.data.reasonCode)}</p>
    </div>
    <RecoveryButton projectId={projectId} workItemId={workItemId} runId={runId} />
  </section>;
  if (status.data?.state === 'blocked') return <div>{attemptLine}<p role="status">Blocked · {phaseLabel}. Review the work details for available information.</p></div>;
  if (status.isError) return <div>{attemptLine}<p role="status">Last recorded phase · {phaseLabel}. Live status is unavailable.</p><RecoveryButton projectId={projectId} workItemId={workItemId} runId={runId} /></div>;
  const label = status.data?.state === 'running' ? 'In progress' : status.data?.state === 'waiting' ? 'Waiting for a decision'
    : status.data?.state === 'complete' ? 'Finished' : 'Checking status';
  return <div className="border-b px-3 py-2 text-sm" role="status" aria-label="Current workflow">
    <p className="font-medium">{label} · {phaseLabel}</p>
    <p className="line-clamp-2" title={request}>{request}</p>
    {attemptLine}
  </div>;
}

function RecoveryButton({ projectId, workItemId, runId }: { projectId: string; workItemId: string; runId: string }) {
  const [pending, setPending] = useState(false);
  const [message, setMessage] = useState('');
  async function recover() {
    setPending(true); setMessage('');
    try {
      const response = await tryClient(`/api/products/${encodeURIComponent(projectId)}/work-items/${encodeURIComponent(workItemId)}/runs/${encodeURIComponent(runId)}/reconcile`, { method: 'POST' });
      const body = await response.json().catch(() => null) as { error?: string } | null;
      if (!response.ok) throw new Error(body?.error || 'Recovery could not be requested.');
      setMessage('Recovery requested. The workflow will check the previous operation before continuing.');
    } catch (error) { setMessage(error instanceof Error ? error.message : 'Recovery could not be requested.'); }
    finally { setPending(false); }
  }
  return <div><button className="mt-2 rounded border border-current px-3 py-1 font-medium" type="button" disabled={pending} onClick={() => void recover()}>Check for a recoverable result</button>{message && <p role="status">{message}</p>}</div>;
}

function ChatDecision({ projectId, workItemId, runId, decision, threadId, onSaved }: { projectId: string; workItemId: string; runId: string;
  decision: WorkDetail['runs'][number]['decisions'][number]; threadId?: string; onSaved: () => void }) {
  const [answer, setAnswer] = useState('');
  const [pending, setPending] = useState(false);
  const [error, setError] = useState('');
  async function submit(value: string) {
    if (pending || !value.trim()) return;
    setPending(true); setError('');
    try {
      const response = await tryClient(`/api/products/${encodeURIComponent(projectId)}/work-items/${encodeURIComponent(workItemId)}/runs/${encodeURIComponent(runId)}/decisions/${encodeURIComponent(decision.id)}`,
        { method: 'POST', body: { value, ...(threadId ? { threadId } : {}) } });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error || 'The decision could not be saved.');
      }
      onSaved();
    } catch (cause) { setError(cause instanceof Error ? cause.message : 'The decision could not be saved.'); }
    finally { setPending(false); }
  }
  return <fieldset className="space-y-2" disabled={pending || decision.canAnswer === false}>
    <legend className="font-medium">{decision.question}</legend>
    {decision.kind === 'choice' ? <div className="flex flex-wrap gap-2">{decision.choices?.map(choice =>
      <button className="rounded border px-2 py-1" type="button" key={choice} onClick={() => void submit(choice)}>{choice}</button>)}</div> : <div className="space-y-2">
      <textarea className="min-h-20 w-full rounded border bg-background px-2 py-1" aria-label={`Answer: ${decision.question}`} maxLength={4000} value={answer} onChange={event => setAnswer(event.target.value)} />
      <button className="rounded border px-2 py-1" type="button" disabled={!answer.trim()} onClick={() => void submit(answer)}>Send answer</button>
    </div>}
    {error && <p role="alert">{error}</p>}
  </fieldset>;
}

function LiveDomainView({ projectId, conversationId, workItemId, runId, view, releaseSummary = false, showHeading = true }: {
  projectId: string; conversationId: string; workItemId: string; runId: string; view: RoleView;
  releaseSummary?: boolean; showHeading?: boolean;
}) {
  const viewId = view.id;
  const [state, setState] = useState<QaState | null>(null);
  const [connection, setConnection] = useState<'loading' | 'live' | 'interrupted' | 'unavailable'>('loading');
  useEffect(() => {
    const controller = new AbortController();
    setState(null);
    setConnection('loading');
    async function connect() {
      while (!controller.signal.aborted) {
        try {
          const path = `/api/products/${encodeURIComponent(projectId)}/work-items/${encodeURIComponent(workItemId)}/runs/${encodeURIComponent(runId)}/views/${encodeURIComponent(viewId)}/events`;
          const response = await tryClient(path, { signal: controller.signal });
          if (controller.signal.aborted) return;
          if ([401, 403, 404].includes(response.status)) { setState(null); setConnection('unavailable'); return; }
          if (!response.ok || !response.body) throw new Error('Stream unavailable');
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let snapshotReceived = false;
          while (!controller.signal.aborted) {
            const next = await reader.read();
            if (controller.signal.aborted) return;
            if (next.done) break;
            buffer += decoder.decode(next.value, { stream: true });
            buffer = buffer.replace(/\r\n/g, '\n');
            if (buffer.length > 2_000_000) throw new Error('State event too large');
            let boundary: number;
            while ((boundary = buffer.indexOf('\n\n')) >= 0) {
              const frame = buffer.slice(0, boundary); buffer = buffer.slice(boundary + 2);
              const data = frame.split('\n').filter(line => line.startsWith('data:')).map(line => line.slice(5).trimStart()).join('\n');
              if (!data) continue;
              const event = JSON.parse(data) as { type: string; snapshot?: QaState | null; delta?: { op: string; path: string; value: QaState }[] };
              let value: QaState | null | undefined;
              if (event.type === 'STATE_SNAPSHOT') { snapshotReceived = true; value = event.snapshot; }
              else if (event.type === 'STATE_DELTA' && snapshotReceived && event.delta?.length === 1 && event.delta[0].op === 'replace' && event.delta[0].path === '') value = event.delta[0].value;
              else throw new Error('Invalid state sequence');
              if (value === null) { setState(null); setConnection('unavailable'); await reader.cancel(); break; }
              if (!value || value.projectId !== projectId || value.conversationId !== conversationId || value.workItemId !== workItemId || value.runId !== runId || value.viewId !== viewId || !Array.isArray(value.qaProgress) || !Array.isArray(value.records)) throw new Error('Invalid state binding');
              setState(value); setConnection('live');
            }
          }
          if (!snapshotReceived && !controller.signal.aborted) setConnection('interrupted');
        } catch { /* Keep the last snapshot while retrying a transient disconnect. */ if (!controller.signal.aborted) setConnection('interrupted'); }
        if (!controller.signal.aborted) await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
    void connect();
    return () => { controller.abort(); };
  }, [projectId, conversationId, workItemId, runId, viewId]);
  const deployment = releaseSummary ? state?.records.find(record => record.type === 'deployment-evidence' && record.fields.verified === true && typeof record.fields.target === 'string' && !record.stale) : undefined;
  return <section className="space-y-2" aria-label={`${view.label} work records`}>
    {showHeading && <h3 className="font-medium">{view.label} work records</h3>}
    {connection === 'loading' && <p role="status">Loading records…</p>}
    {connection === 'unavailable' && <p role="status">Work records are unavailable for {view.label}.</p>}
    {connection === 'interrupted' && <p role="status">{state ? 'Live updates were interrupted. Showing the last known records.' : 'Couldn’t load records. Retrying…'}</p>}
    {connection === 'live' && !state?.qaProgress.length && !state?.records.length &&
      <p role="status">No work records for {view.label} yet.</p>}
    {deployment && <p role="status" className="font-medium">Verified release to {String(deployment.fields.target)}.</p>}
    {!!state?.qaProgress.length && <QaProgressView scenarios={state.qaProgress} projectId={projectId} workItemId={workItemId} runId={runId} />}
    {state?.records.map(record => <DomainRecordCard key={`${record.type}:${record.revisionId}`}
      type={record.type} payload={record.fields} revisionId={record.revisionId} stale={record.stale}
      reportHref={projectReportHref(projectId,['work',workItemId,runId,viewId,record.revisionId])} />)}
  </section>;
}

/** One history item as rendered. Identity is the original conversation plus its native message ID. */
export type HistoryItem = { id: string; conversationId: string; messageId: string; author: string; createdAt: string | null;
  kind: 'message' | 'notice'; text: string };
export type HistoryPage = { items: HistoryItem[]; cursor: string | null };

/**
 * Adapter for the authorized project history endpoint:
 * GET /api/products/:id/history?cursor=<opaque>&limit=<n>
 * The endpoint returns chronological items and a cursor for the next older page.
 * A stored message remains readable if its timestamp or author ID is unavailable.
 */
export function normalizeHistoryPage(raw: unknown): HistoryPage {
  const body = (raw && typeof raw === 'object' ? raw : {}) as { items?: unknown; cursor?: unknown };
  const items: HistoryItem[] = [];
  for (const entry of Array.isArray(body.items) ? body.items : []) {
    const item = (entry && typeof entry === 'object' ? entry : {}) as Record<string, unknown>;
    if (typeof item.conversationId !== 'string' || typeof item.messageId !== 'string' || typeof item.text !== 'string') continue;
    const kind = item.kind === 'notice' ? 'notice' : 'message';
    const author = typeof item.authorId === 'string' && item.authorId ? item.authorId : kind === 'notice' ? 'Team Lead'
      : item.role === 'assistant' ? 'Assistant' : item.role === 'system' ? 'System' : 'Member';
    const createdAt = typeof item.createdAt === 'string' && Number.isFinite(Date.parse(item.createdAt)) ? item.createdAt : null;
    items.push({ id: `${item.conversationId}:${item.messageId}`, conversationId: item.conversationId, messageId: item.messageId,
      author, createdAt, text: item.text, kind });
  }
  return { items, cursor: typeof body.cursor === 'string' && body.cursor ? body.cursor : null };
}

export async function fetchProjectHistory(projectId: string, cursor: string | undefined, signal?: AbortSignal, limit = 30): Promise<HistoryPage> {
  const query = new URLSearchParams({ limit: String(limit) });
  if (cursor) query.set('cursor', cursor);
  const response = await tryClient(`/api/products/${encodeURIComponent(projectId)}/history?${query}`, { signal });
  if (!response.ok) throw new Error('Earlier project messages are unavailable.');
  return normalizeHistoryPage(await response.json());
}

/** Older project messages, shown chronologically with their original author and time. Reading never starts a model run. */
export function ProjectScrollback({ projectId, conversationId, threaded = false }: {
  projectId: string; conversationId: string; threaded?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const listId = `bp-scrollback-${projectId}`;
  const list = useRef<HTMLUListElement>(null);
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const notices = useQuery({ queryKey: ['project-chat-notices', projectId, conversationId], enabled: !threaded, refetchInterval: 3000, retry: false,
    queryFn: async ({ signal }) => {
      const response = await tryClient(`/api/products/${encodeURIComponent(projectId)}/chat-notices/${encodeURIComponent(conversationId)}`, { signal });
      if (!response.ok) throw new Error('Project notices are unavailable.');
      return normalizeHistoryPage(await response.json()).items;
    },
  });
  const latest = !threaded && notices.isSuccess ? notices.data : [];
  const history = useInfiniteQuery({
    queryKey: ['project-history', projectId], enabled: open, retry: false,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => fetchProjectHistory(projectId, pageParam, signal),
    getNextPageParam: page => page.cursor ?? undefined,
  });
  // Pages arrive newest first; each page is chronological. The current conversation is already shown by the chat itself.
  const seen = new Set(latest.map(item => item.id));
  const items = [...(history.data?.pages ?? [])].reverse().flatMap(page => page.items).filter(item => {
    if ((threaded ? item.kind === 'notice' : item.conversationId === conversationId && item.kind === 'message') || seen.has(item.id)) return false;
    seen.add(item.id);
    return true;
  });
  const first = items[0]?.id;
  const count = items.length;
  // Show the newest messages first, then keep the reading position when an older page is added above
  useLayoutEffect(() => {
    const element = list.current;
    if (!element) return;
    if (anchor.current) element.scrollTop = anchor.current.top + element.scrollHeight - anchor.current.height;
    else element.scrollTop = element.scrollHeight;
    anchor.current = null;
  }, [first, count]);
  function loadOlder() {
    const element = list.current;
    if (element) anchor.current = { height: element.scrollHeight, top: element.scrollTop };
    void history.fetchNextPage();
  }
  return <section className="bp-scrollback" data-bp-surface="scrollback" aria-label="Earlier project messages">
    {latest.length > 0 && <ul className="bp-scrollback-list" aria-label="Team Lead updates" aria-live="polite">
      {latest.map(item => <li key={item.id} className="bp-scrollback-item"><p className="bp-scrollback-text">{item.text}</p></li>)}
    </ul>}
    <button type="button" className="bp-button" aria-expanded={open} aria-controls={listId} onClick={() => setOpen(value => !value)}>
      {open ? 'Hide earlier project messages' : 'Show earlier project messages'}
    </button>
    {open && <div id={listId}>
      {history.isPending && <p role="status">Loading earlier messages…</p>}
      {history.isError && <div><p className="bp-error" role="alert">{history.error.message}</p>
        <button type="button" className="bp-button" onClick={() => void history.refetch()}>Retry</button></div>}
      {history.hasNextPage && <button type="button" className="bp-button" disabled={history.isFetchingNextPage} onClick={loadOlder}>
        {history.isFetchingNextPage ? 'Loading…' : 'Load older messages'}</button>}
      {history.isSuccess && !items.length && !history.hasNextPage && <p role="status">No earlier project messages.</p>}
      {items.length > 0 && <ul ref={list} className="bp-scrollback-list" aria-label="Earlier messages" tabIndex={0}>{items.map(item => <li key={item.id} className="bp-scrollback-item">
        <div className="bp-scrollback-meta"><strong>{item.author}</strong>{item.createdAt && <time dateTime={item.createdAt}>{new Date(item.createdAt).toLocaleString()}</time>}</div>
        <p className="bp-scrollback-text">{item.text}</p>
      </li>)}</ul>}
    </div>}
  </section>;
}

type ReadinessSummaryData = { project?: { state?: string }; missingArtifacts?: string[]; workers?: { state: string }[]; sharedBlocker?: unknown };
export type ProjectStatus = { state: 'ok' | 'warning' | 'blocked' | 'neutral'; cue: string; label: string; setup: boolean };

/** Plain-language setup and readiness status for the chat header. */
export function summarizeProjectStatus(data: ReadinessSummaryData | undefined): ProjectStatus | null {
  if (!data?.project) return null;
  if (data.project.state === 'Archived') return { state: 'neutral', cue: '▣', label: 'Archived · read-only', setup: false };
  const workers = data.workers ?? [];
  if (data.sharedBlocker || data.missingArtifacts?.length) return { state: 'blocked', cue: '✕', label: 'Setup needed', setup: true };
  if (workers.some(worker => worker.state === 'red')) return { state: 'blocked', cue: '✕', label: 'Team blocked', setup: true };
  if (workers.some(worker => worker.state === 'pending')) return { state: 'neutral', cue: '…', label: 'Checking team', setup: false };
  if (workers.some(worker => worker.state === 'yellow')) return { state: 'warning', cue: '!', label: 'Team ready with a warning', setup: false };
  return { state: 'ok', cue: '✓', label: 'Team ready', setup: false };
}

/** Chat header and modal project details drawer. The chat stays mounted beneath the drawer. */
export function ProjectChatHeader({ projectId, name }: { projectId: string; name: string }) {
  const [open, setOpen] = useState(false);
  const trigger = useRef<HTMLButtonElement>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const panelId = `bp-project-details-${projectId}`;
  const readiness = useQuery({ queryKey: ['business-readiness', projectId], retry: false,
    queryFn: async ({ signal }): Promise<ReadinessSummaryData> => {
      const response = await tryClient(`/api/products/${encodeURIComponent(projectId)}/readiness`, { signal });
      if (!response.ok) throw new Error('Project readiness is unavailable.');
      return await response.json() as ReadinessSummaryData;
    } });
  const status = summarizeProjectStatus(readiness.data);
  function show() {
    if (drawer.current && !drawer.current.open) {
      drawer.current.showModal();
      heading.current?.focus({ preventScroll: true });
    }
  }
  useLayoutEffect(() => { if (open) show(); }, [open]);

  function close() {
    const element = drawer.current;
    if (!element?.open) return;
    element.close();
    trigger.current?.focus({ preventScroll: true });
    // Keep the contents mounted until the drawer's exit transition finishes.
    void Promise.allSettled(element.getAnimations().map(animation => animation.finished)).then(() => {
      if (!element.open && drawer.current === element) setOpen(false);
    });
  }
  return <div className="bp-chat-header" data-bp-surface="project-header">
    <span className="bp-chat-title bp-display-title">{name}</span>
    {status && <span className="bp-status" data-state={status.state} role="status"><span aria-hidden="true">{status.cue}</span>{status.label}</span>}
    {readiness.isError && <span className="bp-status" data-state="neutral" role="status">Status unavailable</span>}
    <button type="button" ref={trigger} className="bp-button" aria-haspopup="dialog" aria-expanded={open} aria-controls={panelId}
      onClick={() => open ? show() : setOpen(true)}>
      Project details
    </button>
    {open && createPortal(<dialog ref={drawer} id={panelId} className="bp-details-panel" data-bp-surface="project-details" aria-labelledby={`${panelId}-title`}
      onCancel={event => { event.preventDefault(); close(); }}
      onClick={event => {
        if (event.target === event.currentTarget && event.clientX < event.currentTarget.getBoundingClientRect().left) close();
      }}>
      <div className="bp-details-header">
        <h2 id={`${panelId}-title`} ref={heading} tabIndex={-1}>Project details</h2>
        <button type="button" className="bp-icon-button" aria-label="Close project details" onClick={close}>
          <IconX size={18} aria-hidden="true" />
        </button>
      </div>
      <div className="bp-details-body"><BusinessProjects embedded initialProjectId={projectId} /></div>
    </dialog>, document.body)}
  </div>;
}

type ThreadRow = { id: string; text: string; authorName: string; createdAt: string; state: string };
type ThreadPage = { threads: ThreadRow[]; archived: boolean; cursor: string | null };
type ThreadData = { records: { type:string; payload:Record<string,unknown> }[];
  artifacts: { artifactId:string; revisionId:string; type:string; payload:Record<string,unknown> | null }[] };
type ThreadMessage = { id: string; authorName: string; text: string; createdAt: string; answer: string | null;
  responderName: string; answeredAt: string | null; state: string; recipientName?: string;
  requestData?: ThreadData | null; replyData?: ThreadData | null };
type ReviewThreadEntry = {
  id: string; authorKind: 'user' | 'bot' | 'system'; authorName: string; summary: string; createdAt: string;
  legacyId?: string | null; answersEntryId?: string | null;
  records: { type: string; payload: Record<string, unknown> }[];
  recipients: { kind: 'user' | 'bot'; role: string | null }[];
};
type ThreadReview = {
  stage: string; state: 'pending' | 'in-review' | 'acknowledged'; round?: number; awaitingAcknowledgment?: boolean;
  evaluation?: { mean: number | null; scores: Record<string, number>; missing: string[] };
  openFindings?: { owner: string; reason: string; requestedChange: string; blocking: boolean }[];
  questions?: { id: string; question: string; why: string; dependentWork: string }[];
  participants?: { role: string; state: string }[];
  openRequests?: { role: string; summary: string }[];
  patterns?: { id: string; concern: string; kind: string; reason: string; userDecision: string | null }[];
  brief?: { revision: number; outcome: string; scope: string; decisions: string[]; assumptions: string[]; constraints: string[];
    cases: { id: string; action: string; conditions: string; expected: string }[];
    items?: { id: string; kind: string; text: string; areas: string[] }[]; slices?: { role: string; areas: string[]; items: string[] }[] };
  methods?: { role: string; step: string; tool: string; version: string; exitCode: number; evidence: string }[];
  upgrades?: { id: string; dependency: string; toVersion: string; audit: string; userDecision: string | null }[];
};
type ThreadDetail = { id: string; workItemId: string | null; archived: boolean;
  messages: ThreadMessage[]; specialistMessages?: ThreadMessage[];
  entries?: ReviewThreadEntry[]; reviews?: ThreadReview[]; canReview?: boolean;
  references: { threadId: string; decisionId: string; question: string }[] };
const threadReplyPlugins = Object.entries(defaultRehypePlugins)
  .filter(([name]) => name !== 'raw').map(([, plugin]) => plugin);
const threadDateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function ThreadMessageMeta({ name, sentAt }: { name: string; sentAt?: string | null }) {
  const time = sentAt ? new Date(sentAt) : undefined;
  return <span className="bp-thread-meta"><strong>{name}</strong>
    {time && !Number.isNaN(time.getTime()) && <time dateTime={time.toISOString()}>{threadDateTime.format(time)}</time>}
  </span>;
}

type ThreadLocation = { projectId: string; channelId: string; threadId: string };

function ThreadMessageData({ data,location,messageId,direction }: {
  data?: ThreadData | null; location: ThreadLocation; messageId: string; direction: 'request'|'reply';
}) {
  if (!data) return null;
  const href = (kind: 'record'|'artifact',index: number) => projectReportHref(location.projectId,
    ['thread',location.channelId,location.threadId,messageId,direction,kind,index]);
  return <>
    {data.records.map((record,index)=><DomainRecordCard key={`${record.type}-${index}`} {...record} reportHref={href('record',index)} />)}
    {data.artifacts.map((artifact,index)=><DomainRecordCard key={`${artifact.artifactId}/${artifact.revisionId}`} {...artifact} reportHref={href('artifact',index)} />)}
  </>;
}

function ThreadTimeline({ messages, location, reviewEntries = [], memoryEndpoint, onMemoryRequest }: {
  messages: ThreadMessage[]; location: ThreadLocation; reviewEntries?: ReviewThreadEntry[];
  memoryEndpoint?: string; onMemoryRequest?: () => void;
}) {
  const mirrored = new Map(reviewEntries.filter(entry => entry.legacyId).map(entry => [entry.legacyId, entry.id]));
  const answered = new Set(reviewEntries.filter(entry => entry.authorKind === 'bot').map(entry => entry.answersEntryId));
  const removed = new Set(reviewEntries.flatMap(entry => entry.records
    .filter(record => record.type === 'memory-removal-confirmation').map(record => record.payload.entryId)));
  const legacyEntries = messages.flatMap(message => {
    const request = { message, reply: false, at: message.createdAt };
    const mirror = mirrored.get(message.id);
    const result = mirror ? [] : [request];
    if (message.answer && !answered.has(mirror)) result.push({ message, reply: true, at: message.answeredAt ?? message.createdAt });
    return result;
  });
  const entries = [...legacyEntries, ...reviewEntries.map(review => ({ review, at: review.createdAt }))]
    .sort((left, right) => Date.parse(left.at) - Date.parse(right.at));
  // A claimed message is being worked on; a queued one is only waiting for its turn
  const working = messages.find(message => message.recipientName && message.state === 'Running') ??
    messages.find(message => message.state === 'Running');
  const waiting = working ? undefined : messages.find(message => message.state === 'Pending');
  const timeline = useRef<HTMLOListElement>(null);
  const shown = useRef<number | null>(null);
  // Glide to the newest message when one arrives. The first render only records the count, so opening a thread does not animate.
  useEffect(() => {
    const previous = shown.current;
    shown.current = entries.length;
    if (previous === null || entries.length <= previous) return;
    const reduced = window.matchMedia?.('(prefers-reduced-motion: reduce)').matches ?? false;
    timeline.current?.lastElementChild?.scrollIntoView({ behavior: reduced ? 'auto' : 'smooth', block: 'end' });
  }, [entries.length]);
  return <ol ref={timeline} className="bp-thread-timeline" aria-label="Thread messages">
    {entries.map(entry => {
      if ('review' in entry) return <TypedThreadMessage key={entry.review.id} entry={entry.review}
        removed={removed} memoryEndpoint={memoryEndpoint} onMemoryRequest={onMemoryRequest} />;
      const { message, reply } = entry;
      const name = reply ? message.responderName || 'Team Lead' : message.authorName || 'Project member';
      const direction = reply ? 'reply' : 'request';
      return <li key={`${message.id}-${direction}`} className="bp-thread-entry" data-sender={reply || message.recipientName ? 'bot' : 'member'}>
        <ThreadAvatar name={name} />
        <div className="bp-thread-content">
          <ThreadMessageMeta name={name} sentAt={reply ? message.answeredAt : message.createdAt} />
          <div className="bp-thread-message">
            {reply ? <ThreadText text={message.answer ?? ''} collapse /> : <p className="whitespace-pre-wrap">
              {message.recipientName && <strong className="bp-thread-mention">@{message.recipientName} </strong>}{message.text}
            </p>}
          </div>
          <ThreadMessageData data={reply ? message.replyData : message.requestData} location={location} messageId={message.id} direction={direction} />
          {!reply && message.state === 'Failed' && <p className="bp-thread-status" role="status">The Team Lead could not answer this message.</p>}
          {!reply && message.state === 'Uncertain' && <p className="bp-thread-status" role="status">{message.recipientName} has no confirmed reply.</p>}
        </div>
      </li>;
    })}
    {working && <li className="bp-thread-entry" data-sender="bot" data-bp-activity="working">
      <ThreadAvatar name={working.responderName || 'Team Lead'} />
      <div className="bp-thread-content" role="status" aria-label={`${working.responderName || 'Team Lead'} is working`}>
        <ThreadMessageMeta name={working.responderName || 'Team Lead'} />
        <span className="bp-thread-working" title="Working"><IconSettings size={16} aria-hidden /></span>
      </div>
    </li>}
    {waiting && <li className="bp-thread-entry" data-sender="bot" data-bp-activity="waiting">
      <ThreadAvatar name={waiting.responderName || 'Team Lead'} />
      <div className="bp-thread-content" role="status" aria-label={`${waiting.responderName || 'Team Lead'} is waiting to start`}>
        <ThreadMessageMeta name={waiting.responderName || 'Team Lead'} />
        <span className="bp-thread-typing" aria-hidden="true"><span /><span /><span /></span>
      </div>
    </li>}
  </ol>;
}

// Chat shows the point of a long message; the working detail (briefs, plans, tables) stays one click away
const CHAT_LEAD_LIMIT = 500;
function splitChatLead(text: string) {
  if (text.length <= CHAT_LEAD_LIMIT) return { lead: text, rest: '' };
  const paragraph = text.indexOf('\n\n');
  const sentence = text.lastIndexOf('. ', CHAT_LEAD_LIMIT);
  const cut = paragraph > 0 && paragraph <= CHAT_LEAD_LIMIT ? paragraph : sentence > 120 ? sentence + 1 : CHAT_LEAD_LIMIT;
  return { lead: text.slice(0, cut).trim(), rest: text.slice(cut).trim() };
}

function ThreadText({ text, collapse }: { text: string; collapse: boolean }) {
  const { lead, rest } = collapse ? splitChatLead(text) : { lead: text, rest: '' };
  const render = (value: string) => <Streamdown mode="static" skipHtml components={markdownComponents} rehypePlugins={threadReplyPlugins}>{value}</Streamdown>;
  return <>
    {render(lead)}
    {rest && <details className="bp-thread-details">
      <summary>Details · {rest.length.toLocaleString('en')} more characters</summary>
      {render(rest)}
    </details>}
  </>;
}

const reviewRoleName = (role: string | null) => role === 'team-lead' ? 'Team Lead' : role === 'qa' ? 'QA'
  : role === 'pm' ? 'PM' : role ? role.replaceAll('-', ' ') : 'Project member';

function TypedThreadMessage({ entry, removed, memoryEndpoint, onMemoryRequest }: {
  entry: ReviewThreadEntry; removed: Set<unknown>; memoryEndpoint?: string; onMemoryRequest?: () => void;
}) {
  const records = entry.records.filter(record => record.type !== 'failure-notice');
  const score = records.find(record => record.type === 'confidence-assessment' || record.type === 'response-confidence')?.payload;
  const memoryId = records.find(record => record.type === 'memory-statement')?.payload.entryId;
  return <li className="bp-thread-entry" data-sender={entry.authorKind === 'user' ? 'member' : 'bot'}>
    <ThreadAvatar name={entry.authorName} />
    <div className="bp-thread-content">
      <ThreadMessageMeta name={entry.authorName} sentAt={entry.createdAt} />
      {entry.recipients.length > 0 && <p className="bp-thread-meta">To {entry.recipients.map(recipient => reviewRoleName(recipient.role)).join(', ')}</p>}
      <div className="bp-thread-message">
        <ThreadText text={entry.summary} collapse={entry.authorKind === 'bot'} />
      </div>
      {typeof score?.score === 'number' && (typeof score.explanation === 'string' && score.explanation
        ? <details className="bp-thread-confidence" data-low={score.score < 8 || undefined}>
          <summary>Confidence {score.score}/10</summary>
          <p>{score.explanation}</p>
        </details>
        : <p className="bp-thread-confidence" data-low={score.score < 8 || undefined}>Confidence {score.score}/10</p>)}
      {typeof memoryId === 'string' && (removed.has(memoryId) ? <p className="text-sm">Removed from memory</p>
        : memoryEndpoint && <MemoryRemoval endpoint={memoryEndpoint} entryId={memoryId} onSent={onMemoryRequest} />)}
      {records.length > 0 && <details className="text-sm">
        <summary>Message details</summary>
        {records.map((record, index) => <div key={`${record.type}-${index}`}>
          <strong>{record.type.replaceAll('-', ' ')}</strong>
          <pre className="whitespace-pre-wrap break-all">{JSON.stringify(record.payload, null, 2)}</pre>
        </div>)}
      </details>}
    </div>
  </li>;
}

function MemoryRemoval({ endpoint, entryId, onSent }: { endpoint: string; entryId: string; onSent?: () => void }) {
  const key = useRef<string | null>(null);
  const [state, setState] = useState<'ready' | 'sending' | 'requested'>('ready');
  const [error, setError] = useState('');
  return <div className="text-sm">
    <button type="button" className="bp-button" disabled={state !== 'ready'} onClick={async () => {
      setState('sending');
      setError('');
      key.current ??= crypto.randomUUID();
      try {
        const result = await tryClient(endpoint, { method: 'POST', body: { key: key.current, type: 'memory-removal-request', payload: { entryId } } });
        if (!result.ok) throw new Error('The memory removal request could not be recorded.');
        setState('requested');
        onSent?.();
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : 'The memory removal request could not be recorded.');
        setState('ready');
      }
    }}>{state === 'requested' ? 'Removal requested' : state === 'sending' ? 'Requesting removal…' : 'Remove from memory'}</button>
    {error && <p role="alert">{error}</p>}
  </div>;
}

function ThreadReviewPanel({ reviews, canReview, endpoint, onSaved }: {
  reviews: ThreadReview[]; canReview: boolean; endpoint: string; onSaved: () => void;
}) {
  const [error, setError] = useState('');
  const [busy, setBusy] = useState(false);
  const [direction, setDirection] = useState('');
  const [rejecting, setRejecting] = useState<string>();
  const [answers, setAnswers] = useState<Record<string, string>>({});
  const receipt = useRef<{ key: string; text: string } | null>(null);
  const inFlight = useRef(false);
  async function send(type: string, payload: Record<string, unknown>) {
    if (inFlight.current) return;
    const text = JSON.stringify([type, payload]);
    const pending = receipt.current?.text === text ? receipt.current : { key: crypto.randomUUID(), text };
    receipt.current = pending;
    inFlight.current = true;
    setBusy(true);
    setError('');
    try {
      const response = await tryClient(endpoint, { method: 'POST', body: { key: pending.key, type, payload } });
      if (!response.ok) {
        const body = await response.json().catch(() => null) as { error?: string } | null;
        throw new Error(body?.error ?? 'The review action could not be recorded.');
      }
      receipt.current = null;
      setRejecting(undefined);
      setDirection('');
      onSaved();
    } catch (error) {
      setError(error instanceof Error ? error.message : 'The review action could not be recorded.');
    } finally {
      inFlight.current = false;
      setBusy(false);
    }
  }
  if (!reviews.some(review => review.state !== 'pending')) return null;
  return <section aria-label="Stage reviews" className="space-y-3 border-b p-3 text-sm">
    {reviews.filter(review => review.state !== 'pending').map(review => <article key={review.stage} className="space-y-1">
      <h3 className="font-semibold capitalize">{review.stage} review</h3>
      <p>{review.state === 'acknowledged' ? 'Acknowledged' : review.awaitingAcknowledgment ? 'Awaiting acknowledgment' : 'In review'}
        {typeof review.evaluation?.mean === 'number' && <> · Mean {review.evaluation.mean.toFixed(2)}/10</>}</p>
      {review.brief && <details className="space-y-2" open={review.awaitingAcknowledgment}>
        <summary>Brief revision {review.brief.revision}</summary>
        <p><strong>Outcome</strong> · {review.brief.outcome}</p>
        <p><strong>Scope</strong> · {review.brief.scope}</p>
        {Object.entries({ Decisions: review.brief.decisions, Constraints: review.brief.constraints, Assumptions: review.brief.assumptions })
          .filter(([, items]) => items.length).map(([label, items]) => <div key={label}>
            <h4 className="font-semibold">{label}</h4><ul>{items.map((item, index) => <li key={index}>{item}</li>)}</ul>
          </div>)}
        {review.brief.items?.length ? <div><h4 className="font-semibold">Items by area</h4><ul>
          {review.brief.items.map(item => <li key={item.id}><strong>{item.id}</strong> · {item.kind.replaceAll('-', ' ')} · {item.text}
            {' '}· {item.areas.length ? item.areas.join(', ') : 'No area'}</li>)}
        </ul></div> : null}
        {review.brief.slices?.length ? <div><h4 className="font-semibold">Review slices</h4><ul>
          {review.brief.slices.map(slice => <li key={slice.role}>{reviewRoleName(slice.role)} · {slice.areas.join(', ')} · {slice.items.join(', ')}</li>)}
        </ul></div> : null}
        {review.brief.cases.length > 0 && <div><h4 className="font-semibold">Acceptance cases</h4><ul>
          {review.brief.cases.map(item => <li key={item.id}><strong>{item.id}</strong> · {item.conditions} · {item.action} · {item.expected}</li>)}
        </ul></div>}
      </details>}
      {review.methods?.length ? <details className="space-y-1">
        <summary>Method evidence</summary>
        <ul>{review.methods.map(method => <li key={`${method.role}-${method.step}`}>
          {reviewRoleName(method.role)} · {method.step} · {method.tool} {method.version} · {method.exitCode === 0 ? 'Completed' : `Exit ${method.exitCode}`} · Evidence {method.evidence}
        </li>)}</ul>
      </details> : null}
      {review.evaluation && <ul>
        {Object.entries(review.evaluation.scores).map(([role, score]) => <li key={role}>{reviewRoleName(role)} · {score}/10</li>)}
        {review.evaluation.missing.map(role => <li key={role}>{reviewRoleName(role)} ·
          {review.participants?.some(participant => participant.role === role && participant.state === 'unavailable')
            ? ' Unavailable. TEAM_LEAD needs to arrange a reviewer.' : ' Awaiting score'}</li>)}
      </ul>}
      {review.openRequests?.map((request, index) => <p key={index}><strong>Awaiting {reviewRoleName(request.role)}</strong> · {request.summary}</p>)}
      {review.openFindings?.map((finding, index) => <p key={index}>
        <strong>{finding.blocking ? 'Blocking' : 'Open'} · {reviewRoleName(finding.owner)}</strong> {finding.reason} {finding.requestedChange}
      </p>)}
      {review.questions?.map(question => <form key={question.id} className="space-y-2 rounded border p-2" onSubmit={event => {
        event.preventDefault();
        const decision = answers[question.id]?.trim();
        if (decision) void send('user-decision', { questionEntryId: question.id, decision });
      }}>
        <p><strong>{question.question}</strong></p>
        <p>{question.why}</p>
        <p>Waiting work · {question.dependentWork}</p>
        {canReview && <>
          <label className="block">Your decision<textarea className="block w-full rounded border p-2" maxLength={4000}
            value={answers[question.id] ?? ''} onChange={event => {
              const value = event.target.value;
              setAnswers(previous => ({ ...previous, [question.id]: value }));
            }} /></label>
          <button className="bp-button" type="submit" disabled={busy || !answers[question.id]?.trim()}>Record decision</button>
        </>}
      </form>)}
      {review.patterns?.map(pattern => <div key={pattern.id} className="space-y-1">
        <p><strong>{pattern.concern}</strong> · {pattern.kind.replaceAll('-', ' ')}</p>
        <p>{pattern.reason}</p>
        {pattern.userDecision && <p>Decision · {pattern.userDecision}</p>}
        {canReview && !pattern.userDecision && ['new', 'deviation'].includes(pattern.kind) && <div className="flex gap-2">
          <button type="button" className="bp-button" disabled={busy} onClick={() =>
            void send('user-decision', { subjectEntryId: pattern.id, decision: 'accept' })}>Accept pattern</button>
          <button type="button" className="bp-button" disabled={busy} onClick={() =>
            void send('user-decision', { subjectEntryId: pattern.id, decision: 'reject' })}>Reject pattern</button>
        </div>}
      </div>)}
      {review.upgrades?.map(upgrade => <div key={upgrade.id} className="space-y-1">
        <p><strong>Upgrade {upgrade.dependency}</strong> · to {upgrade.toVersion}</p>
        <p>Audit · {upgrade.audit}</p>
        {upgrade.userDecision && <p>Decision · {upgrade.userDecision}</p>}
        {canReview && !upgrade.userDecision && <div className="flex gap-2">
          <button type="button" className="bp-button" disabled={busy} onClick={() =>
            void send('user-decision', { subjectEntryId: upgrade.id, decision: 'accept' })}>Approve upgrade</button>
          <button type="button" className="bp-button" disabled={busy} onClick={() =>
            void send('user-decision', { subjectEntryId: upgrade.id, decision: 'reject' })}>Reject upgrade</button>
        </div>}
      </div>)}
      {canReview && review.awaitingAcknowledgment && <div className="flex flex-wrap gap-2">
        <button className="bp-button" data-primary type="button" disabled={busy}
          onClick={() => void send('stage-acknowledgment', { stage: review.stage, round: review.round })}>Acknowledge stage</button>
        <button className="bp-button" type="button" disabled={busy} onClick={() => setRejecting(review.stage)}>Request changes</button>
      </div>}
      {rejecting === review.stage && <form className="space-y-2" onSubmit={event => {
        event.preventDefault();
        if (direction.trim()) void send('stage-rejection', { stage: review.stage, round: review.round, direction: direction.trim() });
      }}>
        <label className="block">What should change?<textarea className="block w-full rounded border p-2" maxLength={4000}
          value={direction} onChange={event => setDirection(event.target.value)} /></label>
        <button className="bp-button" type="submit" disabled={busy || !direction.trim()}>Send changes</button>
      </form>}
    </article>)}
    {canReview && <button className="bp-button" type="button" disabled={busy}
      onClick={() => void send('withdrawal', { reason: 'Withdrawn from the review thread.' })}>Withdraw request</button>}
    {error && <p role="alert">{error}</p>}
  </section>;
}

function ThreadAvatar({ name }: { name: string }) {
  const initials = name.trim().split(/\s+/u).slice(0,2).map(word=>Array.from(word)[0]).join('');
  return <span className="bp-thread-avatar" aria-hidden="true">{initials}</span>;
}

function LeadComposer({ endpoint, threadId, onSent }: {
  endpoint: string; threadId?: string; onSent: (threadId: string) => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const receipt = useRef<{ id: string; text: string } | null>(null);
  const inFlight = useRef(false);
  const label = threadId ? 'Reply to thread' : 'Message the Team Lead';
  return <form className="bp-thread-composer space-y-2 border-t p-3" onSubmit={event => {
    event.preventDefault();
    if (!text.trim() || inFlight.current) return;
    const pending = receipt.current?.text === text ? receipt.current : { id: crypto.randomUUID(), text };
    receipt.current = pending;
    inFlight.current = true;
    setSending(true);
    setError('');
    void (async () => {
      try {
        const response = await tryClient(endpoint, {
          method: 'POST', body: { messageId: pending.id, text: pending.text, ...(threadId ? { threadId } : {}) },
        });
        if (!response.ok) {
          const body = await response.json().catch(() => null) as { error?: string } | null;
          throw new Error(body?.error ?? 'The message could not be sent.');
        }
        const result = await response.json() as { threadId: string };
        setText('');
        receipt.current = null;
        onSent(result.threadId);
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : 'The message could not be sent.');
      } finally {
        inFlight.current = false;
        setSending(false);
      }
    })();
  }}>
    <label className="block text-sm font-medium">{label}
      <textarea className="mt-1 block w-full rounded-md border bg-background p-2 font-normal" rows={2} maxLength={20000}
        value={text} disabled={sending} onChange={event => setText(event.target.value)}
        onKeyDown={event => {
          if (event.key === 'Enter' && !event.shiftKey && !event.nativeEvent.isComposing) {
            event.preventDefault();
            event.currentTarget.form?.requestSubmit();
          }
        }} />
    </label>
    {error && <p role="alert" className="text-sm">{error}</p>}
    <div className="flex items-center justify-between gap-2">
      <span className="text-xs text-muted-foreground">Enter sends · Shift+Enter adds a line</span>
      <button className="bp-button" data-primary disabled={sending || !text.trim()} type="submit">
        {sending ? 'Sending…' : threadId ? 'Send reply' : 'Send message'}
      </button>
    </div>
  </form>;
}

export function ProjectLeadThreads({ projectId, conversationId }: { projectId: string; conversationId: string }) {
  const [selected, select] = useState<string>();
  const openedBy = useRef<HTMLButtonElement | null>(null);
  const drawer = useRef<HTMLDialogElement>(null);
  const heading = useRef<HTMLHeadingElement>(null);
  const listHeading = useRef<HTMLHeadingElement>(null);
  const panelId = `bp-team-lead-thread-${conversationId}`;
  const base = `/api/products/${encodeURIComponent(projectId)}/team-lead/${encodeURIComponent(conversationId)}`;
  const list = useInfiniteQuery({
    queryKey: ['lead-threads', projectId, conversationId], initialPageParam: '', refetchInterval: 2500, retry: false,
    getNextPageParam: (last: ThreadPage) => last.cursor ?? undefined,
    queryFn: async ({ signal, pageParam }): Promise<ThreadPage> => {
      const cursor = pageParam ? `?cursor=${encodeURIComponent(pageParam)}` : '';
      const response = await tryClient(`${base}/threads${cursor}`, { signal });
      if (!response.ok) throw new Error('Team Lead threads are unavailable.');
      return response.json();
    },
  });
  const detail = useQuery({
    queryKey: ['lead-thread', projectId, conversationId, selected], enabled: !!selected && !list.isError,
    refetchInterval: 2000, retry: false,
    queryFn: async ({ signal }): Promise<ThreadDetail> => {
      const response = await tryClient(`${base}/threads/${encodeURIComponent(selected ?? '')}`, { signal });
      if (!response.ok) throw new Error('This thread is unavailable.');
      return response.json();
    },
  });
  function showDrawer() {
    if (drawer.current && !drawer.current.open) drawer.current.showModal();
    heading.current?.focus({ preventScroll: true });
  }
  useLayoutEffect(() => { if (selected && !list.isError) showDrawer(); }, [selected, list.isError]);
  function closeDrawer() {
    const element = drawer.current;
    if (!element?.open) return;
    element.close();
    (openedBy.current?.isConnected ? openedBy.current : listHeading.current)?.focus({ preventScroll: true });
    void Promise.allSettled(element.getAnimations().map(animation => animation.finished)).then(() => {
      if (!element.open && drawer.current === element) select(undefined);
    });
  }
  if (list.isError) return <p role="alert" className="p-3 text-sm">Team Lead threads are unavailable.</p>;
  const pages = list.data?.pages ?? [];
  const visible = new Map(pages.flatMap(page => page.threads).map(row => [row.id, row]));
  return <section className="min-h-0 flex-1 overflow-auto" data-bp-surface="team-lead-threads" aria-label="Team Lead threads">
    <div>
      <h2 ref={listHeading} tabIndex={-1} className="px-3 py-2 text-sm font-medium">Threads</h2>
      {list.isPending && <p role="status" className="px-3 text-sm">Loading threads…</p>}
      {pages.length > 0 && !visible.size && <p className="px-3 text-sm">No threads yet.</p>}
      <ul className="divide-y">
        {[...visible.values()].map(thread => <li key={thread.id}>
          <button className="bp-thread-opener w-full cursor-pointer px-3 py-2 text-left text-sm" type="button"
            aria-haspopup="dialog" aria-expanded={selected === thread.id} aria-controls={selected === thread.id ? panelId : undefined}
            onClick={event => {
              openedBy.current = event.currentTarget;
              if (selected === thread.id) showDrawer();
              select(thread.id);
            }}>
            <ThreadMessageMeta name={thread.authorName || 'Project member'} sentAt={thread.createdAt} />
            <span className="min-w-0 break-words">{thread.text.slice(0, 180)}</span>
            <span className="shrink-0 text-primary underline underline-offset-2">Open thread</span>
          </button>
        </li>)}
      </ul>
      {list.hasNextPage && <button className="px-3 py-2 text-sm underline" type="button" disabled={list.isFetchingNextPage}
        onClick={() => { void list.fetchNextPage(); }}>Load earlier threads</button>}
      {pages.length > 0 && !pages[0].archived && <LeadComposer endpoint={`${base}/messages`} onSent={id => {
        openedBy.current = null;
        select(id);
        void list.refetch();
      }} />}
    </div>
    {selected && createPortal(<dialog ref={drawer} id={panelId} className="bp-details-panel" data-bp-surface="team-lead-thread" aria-labelledby={`${panelId}-title`}
      onCancel={event => { event.preventDefault(); closeDrawer(); }}
      onClick={event => {
        if (event.target === event.currentTarget && event.clientX < event.currentTarget.getBoundingClientRect().left) closeDrawer();
      }}>
      <header className="bp-details-header">
        <h2 id={`${panelId}-title`} ref={heading} tabIndex={-1}>Thread</h2>
        <button type="button" className="bp-icon-button" aria-label="Close thread" onClick={closeDrawer}>
          <IconX size={18} aria-hidden />
        </button>
      </header>
      <div key={selected} className="bp-details-body">{detail.isError ? <p role="alert" className="p-3 text-sm">This thread is unavailable.</p> :
        detail.data?.id === selected ? <>
          <ThreadReviewPanel reviews={detail.data.reviews ?? []} canReview={Boolean(detail.data.canReview)}
            endpoint={`${base}/threads/${encodeURIComponent(selected)}/review`} onSaved={() => { void detail.refetch(); }} />
          <ThreadTimeline messages={[...detail.data.messages, ...(detail.data.specialistMessages ?? [])]} reviewEntries={detail.data.entries}
            memoryEndpoint={detail.data.canReview ? `${base}/threads/${encodeURIComponent(selected)}/review` : undefined}
            onMemoryRequest={() => { void detail.refetch(); }}
            location={{ projectId,channelId:conversationId,threadId:selected }} />
          {detail.data.references.length > 0 && <ul className="space-y-1 px-3 text-sm" aria-label="Referenced decisions">
            {detail.data.references.map(reference => <li key={reference.decisionId}>
              <button type="button" className="underline" onClick={() => select(reference.threadId)}>{reference.question}</button>
            </li>)}
          </ul>}
          {detail.data.workItemId && <ProjectChatWork key={detail.data.workItemId} projectId={projectId}
            conversationId={conversationId} workItemId={detail.data.workItemId} threadId={selected} />}
        </> : <p role="status" className="p-3 text-sm">Loading thread…</p>}</div>
      {!detail.isError && detail.data?.id === selected && !detail.data.archived && <LeadComposer key={selected}
        endpoint={`${base}/messages`} threadId={selected} onSent={() => { void detail.refetch(); }} />}
    </dialog>, document.body)}
  </section>;
}
