import { useEffect, useLayoutEffect, useRef, useState, type ReactNode } from 'react';
import { createPortal } from 'react-dom';
import { useInfiniteQuery, useQuery } from '@tanstack/react-query';
import { IconX } from '@tabler/icons-react';
import { Streamdown, defaultRehypePlugins } from 'streamdown';
import { tryClient } from '@/lib/client';
import { markdownComponents } from '@/lib/markdown';
import { BusinessProjects, OutcomeRetirementForm, QaProgressView, type WorkDetail } from './business-projects';
import { workflowStatusMessage } from './workflow-status-message';

type WorkSummary = { id: string; request: string; conversationId: string; runState?: string | null; runPhase?: string | null };
type RoleView = { id: string; role: string; label: string; recordTypes: string[] };
type QaState = { projectId: string; conversationId: string; workItemId: string; runId: string; viewId: string;
  records: { type: string; revisionId: string; stale: boolean; fields: Record<string, unknown> }[];
  qaProgress: WorkDetail['runs'][number]['qaProgress'] };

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
  const detail = useQuery({ queryKey: ['chat-work-detail', projectId, selected], enabled: Boolean(visible), refetchInterval: 5000,
    queryFn: async ({ signal }): Promise<WorkDetail> => {
      const response = await tryClient(`/api/products/${encodeURIComponent(projectId)}/work-items/${encodeURIComponent(selected)}`, { signal });
      if (!response.ok) throw new Error('Work details are unavailable.');
      return ((await response.json()) as { workItem: WorkDetail }).workItem;
    } });
  const preferredRole = detail.data?.runs.some(run => run.qaProgress.length > 0) ? 'qa' : 'team-lead';
  const activeView = blueprint.data?.find(view => view.id === selectedView) ?? blueprint.data?.find(view => view.role === preferredRole) ?? blueprint.data?.[0];
  const approvalView = blueprint.data?.find(view => view.recordTypes.includes('release-target') && view.recordTypes.includes('qa-evidence'));
  if (items.isError || !items.data?.length) return null;
  // Finished runs are announced outside the collapsible panel so nobody has to open it to learn the outcome
  const finished = items.data.filter(item => item.runState === 'Completed' || item.runState === 'Blocked').slice(0, 3);
  return <>
  {visible && !detail.isError && detail.data?.conversationId === conversationId && detail.data.runs.filter(run => run.canRecover).map(run =>
    <WorkflowStatus key={run.id} projectId={projectId} workItemId={selected} runId={run.id} phase={run.currentPhase}
      request={items.data?.find(item => item.id === selected)?.request ?? ''} attempt={run.attempts.at(-1)} />)}
  {finished.length > 0 && <div className="max-h-24 space-y-1 overflow-y-auto border-b px-3 py-2 text-sm" role="status" aria-label="Finished work">
    {finished.map(item => <p key={item.id}>
      <span className="font-medium">{item.runState === 'Completed' ? `Run finished (${item.runPhase ?? 'complete'})` : 'Run blocked'}</span>{': '}{item.request}{' '}
      <button type="button" className="underline" onClick={() => { setSelected(item.id); setOpen(true); }}>Show outcome</button>
    </p>)}
  </div>}
  <details className="border-b px-3 py-2 text-sm" open={open} onToggle={event => setOpen(event.currentTarget.open)}>
    <summary className="cursor-pointer font-medium">Project work in this conversation</summary>
    <div className="max-h-[35vh] space-y-2 overflow-y-auto py-2">
      {visible && !detail.isError && detail.data?.conversationId === conversationId && detail.data.runs.map(run =>
        <ProcessTree key={run.id} projectId={projectId} workItemId={selected} run={run} />)}
      <ul>{items.data.map(item => <li key={item.id}><button type="button" className="text-left underline" aria-pressed={selected === item.id} onClick={() => setSelected(item.id)}>{item.request}</button></li>)}</ul>
      {visible && !!blueprint.data?.length && <label className="block">Specialist view{' '}
        <select className="rounded border bg-background px-2 py-1" value={activeView?.id ?? ''} onChange={event => setSelectedView(event.target.value)}>
          {blueprint.data.map(view => <option key={view.id} value={view.id}>{view.label}</option>)}
        </select>
      </label>}
      {visible && !detail.isError && detail.data?.conversationId === conversationId && detail.data.runs.map(run => <div key={run.id} className="space-y-2 rounded border p-2">
        <p>Phase {run.currentPhase}{run.canRecover ? null : ` · ${run.state}`}</p>
        {run.attempts.at(-1) && !run.canRecover && <p>Attempt {run.attempts.at(-1)?.retryNumber ?? 1} · {run.attempts.at(-1)?.state}</p>}
        {run.attempts.at(-1)?.reason && <p>{run.attempts.at(-1)?.reason}</p>}
        {run.coordination && <div role="status"><p>{run.coordination.reason}</p><p>{run.coordination.nextAction}</p></div>}
        {run.state === 'Running' && run.attempts.at(-1)?.feedbackClarification && <p role="status">Waiting for feedback clarification. Clarify the conflicting feedback with the specialist to continue.</p>}
        {run.state === 'Running' && run.attempts.at(-1)?.state === 'Running' && !!run.attempts.at(-1)?.rejections?.length && <p role="status">The specialist result was rejected and needs attention.</p>}

        {!blueprint.isError && activeView && <LiveDomainView key={activeView.id} projectId={projectId} conversationId={conversationId} workItemId={selected} runId={run.id} viewId={activeView.id} releaseSummary={activeView.id === approvalView?.id} />}
        {!blueprint.isError && approvalView && approvalView.id !== activeView?.id && (run.decisions.some(decision => decision.state === 'Pending' && decision.approval) || (run.state === 'Completed' && run.currentPhase === 'released')) && <div className="space-y-1">
          <p className="font-medium">Release evidence</p>
          <LiveDomainView key={approvalView.id} projectId={projectId} conversationId={conversationId} workItemId={selected} runId={run.id} viewId={approvalView.id} releaseSummary />
        </div>}
        {run.retirement && <OutcomeRetirementForm key={JSON.stringify(run.retirement)} projectId={projectId} runId={run.id} retirement={run.retirement} onSaved={() => { void detail.refetch(); }} />}
        {run.decisions.filter(decision => decision.state === 'Pending').map(decision => <ChatDecision key={decision.id} projectId={projectId} workItemId={selected} runId={run.id} decision={decision} threadId={threadId} onSaved={() => { void detail.refetch(); }} />)}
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

function LiveDomainView({ projectId, conversationId, workItemId, runId, viewId, releaseSummary = false }: { projectId: string; conversationId: string; workItemId: string; runId: string; viewId: string; releaseSummary?: boolean }) {
  const [state, setState] = useState<QaState | null>(null);
  // True while the stream is down, so the shown state is marked as the last known one
  const [interrupted, setInterrupted] = useState(false);
  useEffect(() => {
    const controller = new AbortController();
    setState(null);
    async function connect() {
      while (!controller.signal.aborted) {
        try {
          const path = `/api/products/${encodeURIComponent(projectId)}/work-items/${encodeURIComponent(workItemId)}/runs/${encodeURIComponent(runId)}/views/${encodeURIComponent(viewId)}/events`;
          const response = await tryClient(path, { signal: controller.signal });
          if ([401, 403, 404].includes(response.status)) { setState(null); return; }
          if (!response.ok || !response.body) throw new Error('Stream unavailable');
          const reader = response.body.getReader();
          const decoder = new TextDecoder();
          let buffer = '';
          let snapshotReceived = false;
          while (!controller.signal.aborted) {
            const next = await reader.read();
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
              if (value === null) { setState(null); await reader.cancel(); break; }
              if (!value || value.projectId !== projectId || value.conversationId !== conversationId || value.workItemId !== workItemId || value.runId !== runId || value.viewId !== viewId || !Array.isArray(value.qaProgress) || !Array.isArray(value.records)) throw new Error('Invalid state binding');
              setState(value); setInterrupted(false);
            }
          }
        } catch { /* Retain the last state during a transient disconnect, marked as last known. */ if (!controller.signal.aborted) setInterrupted(true); }
        if (!controller.signal.aborted) await new Promise(resolve => setTimeout(resolve, 1000));
      }
    }
    void connect();
    return () => { controller.abort(); };
  }, [projectId, conversationId, workItemId, runId, viewId]);
  if (!state || (!state.qaProgress.length && !state.records.length)) return null;
  const deployment = releaseSummary ? state.records.find(record => record.type === 'deployment-evidence' && record.fields.verified === true && typeof record.fields.target === 'string' && !record.stale) : undefined;
  return <div className="space-y-2">
    {interrupted && <p role="status">Live updates were interrupted. Showing the last known state; it refreshes when the connection returns.</p>}
    {deployment && <p role="status" className="font-medium">Verified release to {String(deployment.fields.target)}.</p>}
    {!!state.qaProgress.length && <QaProgressView scenarios={state.qaProgress} />}
    {state.records.map(record => <details key={`${record.type}:${record.revisionId}`} className="rounded border p-2">
      <summary>{record.type}{record.stale ? ' · Out of date' : ''}</summary>
      <DomainValue value={record.fields} />
    </details>)}
  </div>;
}

function DomainValue({ value, depth = 0 }: { value: unknown; depth?: number }) {
  if (value === null || value === undefined) return <span>—</span>;
  if (typeof value !== 'object') return <span>{String(value)}</span>;
  if (depth >= 6) return <span>Further details omitted.</span>;
  if (Array.isArray(value)) return <ul className="list-disc space-y-1 pl-5">{value.slice(0, 50).map((item, index) => <li key={index}><DomainValue value={item} depth={depth + 1} /></li>)}{value.length > 50 && <li>Additional items omitted.</li>}</ul>;
  const entries = Object.entries(value);
  return <dl className="space-y-1 pl-2">{entries.slice(0, 50).map(([field, item]) => <div key={field}><dt className="font-medium">{field}</dt><dd><DomainValue value={item} depth={depth + 1} /></dd></div>)}{entries.length > 50 && <div>Additional fields omitted.</div>}</dl>;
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
export function ProjectScrollback({ projectId, conversationId, includeCurrent = false, updates = true }: {
  projectId: string; conversationId: string; includeCurrent?: boolean; updates?: boolean;
}) {
  const [open, setOpen] = useState(false);
  const listId = `bp-scrollback-${projectId}`;
  const list = useRef<HTMLUListElement>(null);
  const anchor = useRef<{ height: number; top: number } | null>(null);
  const notices = useQuery({ queryKey: ['project-chat-notices', projectId, conversationId], enabled: updates,
    refetchInterval: updates ? 3000 : false, retry: false,
    queryFn: async ({ signal }) => {
      const response = await tryClient(`/api/products/${encodeURIComponent(projectId)}/chat-notices/${encodeURIComponent(conversationId)}`, { signal });
      if (!response.ok) throw new Error('Project notices are unavailable.');
      return normalizeHistoryPage(await response.json()).items;
    },
  });
  const latest = updates && notices.isSuccess ? notices.data : [];
  const history = useInfiniteQuery({
    queryKey: ['project-history', projectId], enabled: open, retry: false,
    initialPageParam: undefined as string | undefined,
    queryFn: ({ pageParam, signal }) => fetchProjectHistory(projectId, pageParam, signal),
    getNextPageParam: page => page.cursor ?? undefined,
  });
  // Pages arrive newest first; each page is chronological. The current conversation is already shown by the chat itself.
  const seen = new Set(latest.map(item => item.id));
  const items = [...(history.data?.pages ?? [])].reverse().flatMap(page => page.items).filter(item => {
    if ((!includeCurrent && item.conversationId === conversationId && item.kind === 'message') || seen.has(item.id)) return false;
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
    <span className="bp-chat-title">{name}</span>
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
type ThreadMessage = { id: string; authorName: string; text: string; createdAt: string; answer: string | null;
  responderName: string; answeredAt: string | null; state: string };
type ThreadNotice = { id: string; text: string; publishedAt: string };
type ThreadDetail = { id: string; workItemId: string | null; archived: boolean;
  messages: ThreadMessage[];
  references: { threadId: string; decisionId: string; question: string }[]; notices: ThreadNotice[] };
const threadReplyPlugins = Object.entries(defaultRehypePlugins)
  .filter(([name]) => name !== 'raw').map(([, plugin]) => plugin);
const threadDateTime = new Intl.DateTimeFormat(undefined, { dateStyle: 'medium', timeStyle: 'short' });

function ThreadMessageMeta({ name, sentAt }: { name: string; sentAt?: string | null }) {
  const time = sentAt ? new Date(sentAt) : undefined;
  return <span className="bp-thread-meta"><strong>{name}</strong>
    {time && !Number.isNaN(time.getTime()) && <time dateTime={time.toISOString()}>{threadDateTime.format(time)}</time>}
  </span>;
}

type TimelineEntry =
  | { key: string; at: string; kind: 'request' | 'reply'; message: ThreadMessage }
  | { key: string; at: string; kind: 'notice' | 'sent'; text: string };

/**
 * One familiar chat timeline. Requests, Team Lead replies, published assignments and the reader's
 * just-sent message all share the same order, so delegation reads as a chat message and its answer
 * arrives where the person is already looking.
 */
function ThreadTimeline({ messages, notices, sent }: { messages: ThreadMessage[]; notices: ThreadNotice[]; sent: { id: string; text: string; at: string }[] }) {
  const entries: TimelineEntry[] = messages.flatMap(message => {
    const request = { key: `${message.id}-request`, at: message.createdAt, kind: 'request' as const, message };
    return message.answer ? [request, { key: `${message.id}-reply`, at: message.answeredAt ?? message.createdAt, kind: 'reply' as const, message }] : [request];
  });
  for (const notice of notices) entries.push({ key: `notice:${notice.id}`, at: notice.publishedAt, kind: 'notice', text: notice.text });
  for (const message of sent) entries.push({ key: `sent:${message.id}`, at: message.at, kind: 'sent', text: message.text });
  entries.sort((left, right) => Date.parse(left.at) - Date.parse(right.at) || (left.kind === right.kind ? 0 : left.kind === 'reply' ? -1 : 1));
  const pending = messages.find(message => message.state === 'Running' || message.state === 'Pending');
  if (!entries.length && !pending) return <div className="bp-chat-empty">
    <p className="font-medium">Ask the Team Lead for what you need.</p>
    <p>Describe the outcome in your own words. The Team Lead replies here and keeps you posted while the team works.</p>
  </div>;
  return <ol className="bp-chat-timeline" role="log" aria-live="polite" aria-label="Thread messages">
    {entries.map(entry => <li key={entry.key} className="bp-chat-message" data-kind={entry.kind}>
      {entry.kind === 'request' ? <>
        <ThreadMessageMeta name={entry.message.authorName || 'Project member'} sentAt={entry.message.createdAt} />
        <p className="whitespace-pre-wrap break-words">{entry.message.text}</p>
        {entry.message.state === 'Failed' && <p role="status">The Team Lead could not answer this message.</p>}
      </> : entry.kind === 'reply' ? <>
        <ThreadMessageMeta name={entry.message.responderName || 'Team Lead'} sentAt={entry.message.answeredAt} />
        <Streamdown mode="static" skipHtml components={markdownComponents} rehypePlugins={threadReplyPlugins}>
          {entry.message.answer ?? ''}
        </Streamdown>
      </> : <>
        <ThreadMessageMeta name="Team Lead" sentAt={entry.at} />
        <p className="whitespace-pre-wrap break-words">{entry.text}</p>
      </>}
    </li>)}
    {pending && <li className="bp-chat-message" data-kind="typing"><div className="space-y-1" role="status" aria-label={`${pending.responderName || 'Team Lead'} is typing`}>
      <ThreadMessageMeta name={pending.responderName || 'Team Lead'} />
      <span className="bp-thread-typing" aria-hidden="true"><span /><span /><span /></span>
    </div></li>}
  </ol>;
}

type SentReceipt = { id: string; text: string; at: string };
function LeadComposer({ endpoint, threadId, autoFocus, onSent }: {
  endpoint: string; threadId?: string; autoFocus?: boolean;
  onSent: (threadId: string, message: SentReceipt) => void;
}) {
  const [text, setText] = useState('');
  const [error, setError] = useState('');
  const [sending, setSending] = useState(false);
  const receipt = useRef<{ id: string; text: string } | null>(null);
  const inFlight = useRef(false);
  const input = useRef<HTMLTextAreaElement>(null);
  useLayoutEffect(() => { if (autoFocus) input.current?.focus({ preventScroll: true }); }, [autoFocus]);
  const label = threadId ? 'Message the Team Lead' : 'Start a new request';
  return <form className="bp-chat-composer" aria-label={label} onSubmit={event => {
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
        onSent(result.threadId, { ...pending, at: new Date().toISOString() });
      } catch (failure) {
        setError(failure instanceof Error ? failure.message : 'The message could not be sent.');
      } finally {
        inFlight.current = false;
        setSending(false);
      }
    })();
  }}>
    <label className="block text-sm font-medium" htmlFor={`${endpoint}-message`}>{label}
      <textarea ref={input} id={`${endpoint}-message`} className="bp-chat-input" rows={2} maxLength={20000}
        placeholder={threadId ? 'Reply in this conversation…' : 'What outcome do you need?'}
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
      <button className="rounded-md border px-3 py-1 text-sm" disabled={sending || !text.trim()} type="submit">
        {sending ? 'Sending…' : threadId ? 'Send reply' : 'Send message'}
      </button>
    </div>
  </form>;
}

export function ProjectLeadThreads({ projectId, conversationId }: { projectId: string; conversationId: string }) {
  // Undefined means the reader is starting a new request; a string continues that request's thread.
  const [selected, select] = useState<string>();
  const [fresh, setFresh] = useState(false);
  const [sent, setSent] = useState<{ threadId: string; id: string; text: string; at: string }[]>([]);
  const scroller = useRef<HTMLDivElement>(null);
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
  const pages = list.data?.pages ?? [];
  const threads = [...new Map(pages.flatMap(page => page.threads).map(row => [row.id, row])).values()];
  const archived = pages[0]?.archived === true;
  const newest = threads[0]?.id;
  // Open the latest conversation on arrival so the project reads as one ongoing chat.
  useEffect(() => {
    if (!fresh && !selected && newest) select(newest);
  }, [fresh, newest, selected]);
  // Drop a locally echoed message once the server returns it with the thread.
  useEffect(() => {
    if (!selected || !detail.data) return;
    const known = new Set(detail.data.messages.map(message => message.id));
    setSent(rows => rows.some(row => row.threadId === selected && known.has(row.id))
      ? rows.filter(row => row.threadId !== selected || !known.has(row.id)) : rows);
  }, [detail.data, selected]);
  // Keep the newest message in view, the way a chat window does.
  const last = selected && detail.data?.id === selected ? detail.data.messages.at(-1) : undefined;
  const lastSeen = `${selected ?? 'new'}:${last?.answeredAt ?? last?.createdAt ?? ''}:${detail.data?.notices.length ?? 0}:${sent.length}`;
  useLayoutEffect(() => {
    const element = scroller.current;
    if (element) element.scrollTop = element.scrollHeight;
  }, [lastSeen]);
  if (list.isError) return <div className="p-3 text-sm">
    <p role="alert">Team Lead threads are unavailable.</p>
    <button type="button" className="mt-2 underline" onClick={() => void list.refetch()}>Try again</button>
  </div>;
  const readOnly = selected ? detail.data?.archived === true : archived;
  const optimistic = sent.filter(row => row.threadId === selected).map(row => ({ id: row.id, text: row.text, at: row.at }));
  const ready = selected ? detail.data?.id === selected : true;
  return <section className="bp-lead-chat" data-bp-surface="team-lead-threads" aria-label="Team Lead chat">
    <h2 className="sr-only">Team Lead chat</h2>
    <nav className="bp-request-switcher" aria-label="Requests">
      {!archived && <button type="button" className="bp-request-chip" aria-pressed={!selected}
        onClick={() => { setFresh(true); select(undefined); }}>+ New request</button>}
      {list.isPending && <span role="status" className="text-sm">Loading requests…</span>}
      {threads.map(thread => <button type="button" key={thread.id} className="bp-request-chip" aria-pressed={selected === thread.id}
        title={thread.text} onClick={() => { setFresh(false); select(thread.id); }}>
        <span className="min-w-0 truncate">{thread.text}</span>
        {(thread.state === 'Running' || thread.state === 'Pending') && <span className="bp-request-state">working</span>}
      </button>)}
      {list.hasNextPage && <button type="button" className="bp-request-chip" disabled={list.isFetchingNextPage}
        onClick={() => { void list.fetchNextPage(); }}>{list.isFetchingNextPage ? 'Loading…' : 'Earlier requests'}</button>}
    </nav>
    <div className="bp-chat-scroll" ref={scroller}>
      <div className="bp-chat-column">
        {selected ? detail.isError ? <div className="p-3 text-sm">
          <p role="alert">This conversation is unavailable.</p>
          <button type="button" className="mt-2 underline" onClick={() => void detail.refetch()}>Try again</button>
        </div> : !ready ? <p role="status" className="p-3 text-sm">Loading conversation…</p> : <>
          <ThreadTimeline messages={detail.data!.messages} notices={detail.data!.notices} sent={optimistic} />
          {detail.data!.references.length > 0 && <ul className="bp-chat-references" aria-label="Referenced decisions">
            {detail.data!.references.map(reference => <li key={reference.decisionId}>
              <button type="button" className="underline" onClick={() => { setFresh(false); select(reference.threadId); }}>{reference.question}</button>
            </li>)}
          </ul>}
          {detail.data!.workItemId && <ProjectChatWork key={detail.data!.workItemId} projectId={projectId}
            conversationId={conversationId} workItemId={detail.data!.workItemId} threadId={selected} />}
        </> : <>
          <ThreadTimeline messages={[]} notices={[]} sent={[]} />
        </>}
      </div>
    </div>
    {list.isPending ? null : readOnly ? <p className="bp-chat-archived" role="status">Archived · read-only</p> :
      <LeadComposer endpoint={`${base}/messages`} threadId={selected}
        autoFocus={fresh}
        onSent={(threadId, message) => {
          setFresh(false);
          setSent(rows => [...rows.filter(row => row.id !== message.id), { threadId, ...message }]);
          select(threadId);
          void list.refetch();
        }} />}
  </section>;
}
