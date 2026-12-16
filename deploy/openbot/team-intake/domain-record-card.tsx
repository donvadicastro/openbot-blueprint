import type { ReactNode } from 'react';
import { useQuery } from '@tanstack/react-query';
import { tryClient } from '@/lib/client';

type Fields = Record<string, unknown>;
type RecordProps = { type: string; payload: Fields | null; revisionId?: string; stale?: boolean; reportHref?: string; receiptLinks?: ReadonlyMap<string,string> };
type CardProps = RecordProps & { title: string; status?: string; tone?: 'green' | 'yellow' | 'red';
  summary?: ReactNode; children?: ReactNode };

const text = (value: unknown) => typeof value === 'string' ? value : '';
const rows = (value: unknown): Fields[] => Array.isArray(value)
  ? value.filter((row): row is Fields => !!row && typeof row === 'object' && !Array.isArray(row)) : [];

function Card({ title, status, tone, summary, payload, revisionId, stale, reportHref, children }: CardProps) {
  const caption = <>
    <strong>{title}</strong>
      {status && <span className="bp-domain-status">{status}</span>}
      {stale && <span> · Out of date</span>}
  </>;
  if (reportHref) return <article className="bp-domain-card bp-domain-compact" data-tone={tone}>
    <div className="bp-domain-caption">{caption}</div>
    {summary && <div className="bp-domain-summary">{summary}</div>}
    <a className="bp-domain-link" href={reportHref} target="_blank" rel="noreferrer" aria-label={`Open ${title.toLowerCase()} report`}>Open report</a>
  </article>;
  return <article className="bp-domain-card" data-tone={tone}>
    <header className="bp-domain-report-header">
      {caption}
      {summary && <div className="bp-domain-summary">{summary}</div>}
    </header>
    <div className="bp-domain-body">
      {children}
      {revisionId && <p className="text-xs">Artifact revision <code>{revisionId}</code></p>}
      {payload ? children ? <details>
        <summary>View JSON</summary>
        <pre>{JSON.stringify(payload,null,2)}</pre>
      </details> : <pre>{JSON.stringify(payload,null,2)}</pre> : <p>Only the revision reference is available here.</p>}
    </div>
  </article>;
}

type ReportReference = ['thread',string,string,string,'request'|'reply','record'|'artifact',number] |
  ['work',string,string,string,string];

export function projectReportHref(projectId: string, reference: ReportReference) {
  return '/projects?' + new URLSearchParams({ businessProject:projectId,report:JSON.stringify(reference) });
}

type ProjectReport = {
  type: string; payload: Fields; revisionId: string | null; workItemId: string | null; runId: string | null; receiptIds: string[];
};

export function ProjectDomainReport({ projectId, reference }: { projectId: string; reference: string }) {
  const report = useQuery({
    queryKey:['project-domain-report',projectId,reference], retry:false, gcTime:0,
    queryFn:async ({ signal }): Promise<ProjectReport> => {
      const response = await tryClient(`/api/products/${encodeURIComponent(projectId)}/report?${new URLSearchParams({ ref:reference })}`,{ signal });
      if (!response.ok) throw new Error('Project report is unavailable.');
      return response.json();
    },
  });
  const value = report.data;
  const receiptLinks = new Map<string,string>();
  if (value?.workItemId && value.runId) {
    for (const id of value.receiptIds) receiptLinks.set(id,qaReceiptHref(projectId,value.workItemId,value.runId,id));
  }
  return <main className="bp-domain-report" data-bp-surface="project-report">
    <a className="underline" href={'/projects?' + new URLSearchParams({ businessProject: projectId })}>Back to project</a>
    <h1>Project report</h1>
    {report.isPending && <p role="status">Loading report…</p>}
    {report.isError && <p role="alert">Project report is unavailable.</p>}
    {!report.isError && value && <DomainRecordCard type={value.type} payload={value.payload}
      revisionId={value.revisionId ?? undefined} receiptLinks={receiptLinks} />}
  </main>;
}

function Revisions({ payload, includeRevision = false }: { payload: Fields; includeRevision?: boolean }) {
  return <dl className="bp-domain-fields">{[
    ...(includeRevision ? [['Commit','revision']] : []), ['Source baseline','sourceRevision'],
    ['Change brief','briefRevision'], ['Candidate','candidateRevision'], ['Test plan','planRevision'], ['Metrics','metricsRevision'],
  ].map(([label,key])=>text(payload[key]) && <div key={key}><dt>{label}</dt><dd><code>{text(payload[key])}</code></dd></div>)}</dl>;
}

export function qaReceiptHref(projectId: string, workItemId: string, runId: string, evidenceId: string) {
  const [project,work,run,evidence] = [projectId,workItemId,runId,evidenceId].map(encodeURIComponent);
  return `/api/products/${project}/work-items/${work}/runs/${run}/qa-receipts/${evidence}`;
}

function ScenarioReceipts({ ids, links }: { ids: unknown; links?: ReadonlyMap<string,string> }) {
  if (!Array.isArray(ids) || !links) return null;
  const available = [...new Set(ids.map(id=>typeof id==='string' ? links.get(id) : undefined))]
    .filter((href): href is string => !!href);
  return <>{available.map((href,index)=><p key={href}>
    <a className="underline" href={href} target="_blank" rel="noreferrer">
      {available.length===1 ? 'View test-run receipt' : `View test-run receipt ${index+1}`}
    </a>
  </p>)}</>;
}

function Scenarios({ scenarios, receiptLinks }: { scenarios: Fields[]; receiptLinks?: ReadonlyMap<string,string> }) {
  if (!scenarios.length) return null;
  return <ol className="bp-domain-list">{scenarios.map((scenario,index)=><li key={text(scenario.id) || index}>
    <strong>{text(scenario.name) || text(scenario.id) || `Scenario ${index+1}`}</strong>
    {text(scenario.status) && <span> · {text(scenario.status).replaceAll('-',' ')}</span>}
    {text(scenario.method) && <span> · {text(scenario.method)}</span>}
    {text(scenario.criticality) && <span> · {text(scenario.criticality)}</span>}
    <TextList values={scenario.steps} />
    {text(scenario.expected) && <p>Expected {text(scenario.expected)}</p>}
    {text(scenario.observed) && <p>Observed {text(scenario.observed)}</p>}
    {text(scenario.reason) && <p>{text(scenario.reason)}</p>}
    <ScenarioReceipts ids={scenario.evidence} links={receiptLinks} />
  </li>)}</ol>;
}

function TextList({ values, label }: { values: unknown; label?: string }) {
  const items = Array.isArray(values) ? values.filter(item=>typeof item==='string') : [];
  return items.length ? <div>{label && <strong>{label}</strong>}<ul className="bp-domain-list">
    {items.map((item,index)=><li key={index}>{item}</li>)}</ul></div> : null;
}

function QaResultCard({ payload, ...props }: RecordProps & { payload: Fields }) {
  const formal = props.type === 'qa-evidence';
  const checks = rows(formal ? payload.results : payload.checks);
  const passed = checks.filter(check=>check.status==='passed').length;
  const failed = checks.filter(check=>check.status==='failed').length;
  const blocked = checks.filter(check=>check.status==='blocked').length;
  const notRun = checks.filter(check=>check.status==='not-run').length;
  const gaps = Array.isArray(payload.gaps) && payload.gaps.length>0;
  // Older conversational results lack a verdict. Treat an unclassified failure as a failed check.
  const verdict = text(payload.verdict) || (checks.some(check=>check.status==='failed' && check.criticality!=='non-critical') ? 'failed'
    : checks.length ? passed!==checks.length || gaps ? 'warning' : 'passed' : '');
  const tone = verdict==='failed' ? 'red' : verdict==='passed' ? 'green' : verdict ? 'yellow' : undefined;
  const status = verdict==='warning' && failed && !blocked && !notRun && !gaps ? 'Passed with warnings'
    : verdict==='warning' || verdict==='pending' ? 'Incomplete' : verdict==='failed' ? 'Failed' : verdict==='passed' ? 'Passed' : 'Result unavailable';
  return <Card {...props} payload={payload} title={formal ? 'QA evidence' : 'QA verification'} tone={tone} status={status}
    summary={checks.length ? <>{passed} passed · {passed+failed} of {checks.length} run
      {failed>0 && <> · {failed} failed</>}{blocked>0 && <> · {blocked} blocked</>}{notRun>0 && <> · {notRun} not run</>}</> : undefined}>
    {text(payload.scope) && <p>{text(payload.scope)}</p>}
    {text(payload.environment) && <p>Environment {text(payload.environment)}</p>}
    {typeof payload.passPercentage==='number' && <p>{payload.passPercentage}% passed</p>}
    <Scenarios scenarios={checks} receiptLinks={props.receiptLinks} />
    <TextList label="Coverage gaps" values={payload.gaps} />
    <Revisions payload={payload} />
  </Card>;
}

function BriefCard({ payload, ...props }: RecordProps & { payload: Fields }) {
  const objective = text(payload.objective);
  const scenarios = rows(payload.scenarios);
  return <Card {...props} payload={payload} title={props.type==='request-brief' ? 'Request brief' : 'Change brief'}
    summary={objective || text(payload.scope)}>
    {scenarios.length>0 && <><strong>Acceptance scenarios</strong><Scenarios scenarios={scenarios} /></>}
  </Card>;
}

function EngineeringCard({ payload, ...props }: RecordProps & { payload: Fields }) {
  return <Card {...props} payload={payload} title={props.type==='candidate' ? 'Implementation candidate' : 'Source baseline'}
    summary={text(payload.revision) ? <>Commit <code>{text(payload.revision).slice(0,12)}</code></> : text(payload.path)}>
    {text(payload.path) && text(payload.revision) && <p>{text(payload.path)}</p>}
    <Revisions payload={payload} includeRevision />
  </Card>;
}

function ReleaseCard({ payload, ...props }: RecordProps & { payload: Fields }) {
  if (props.type==='deployment-evidence') return <Card {...props} payload={payload} title="Deployment evidence"
    status={payload.verified===true ? 'Verified' : payload.verified===false ? 'Unverified' : undefined}
    tone={payload.verified===true ? 'green' : payload.verified===false ? 'yellow' : undefined} summary={text(payload.target)}>
    {text(payload.receipt) && <p>Deployment receipt <code>{text(payload.receipt)}</code></p>}
    <Revisions payload={payload} />
  </Card>;
  return <Card {...props} payload={payload} title={props.type==='release-runbook' ? 'Release runbook' : 'Release target'}
    summary={text(payload.url)}>{text(payload.procedure) && <p className="whitespace-pre-wrap">{text(payload.procedure)}</p>}</Card>;
}

export function DomainRecordCard(props: RecordProps) {
  const { type,payload } = props;
  if (!payload) return <Card {...props} title={type.replaceAll('-',' ')} />;
  switch (type) {
    case 'request-brief': case 'change-brief': return <BriefCard {...props} payload={payload} />;
    case 'source-code': case 'candidate': return <EngineeringCard {...props} payload={payload} />;
    case 'qa-verification': case 'qa-evidence': return <QaResultCard {...props} payload={payload} />;
    case 'test-plan': return <Card {...props} title="QA test plan" summary={text(payload.environment)}>
      <TextList label="Prerequisites" values={payload.prerequisites} />
      <Scenarios scenarios={rows(payload.scenarios)} />
      <Revisions payload={payload} />
    </Card>;
    case 'load-evidence': return <Card {...props} title="Load verification" summary={text(payload.environment)}
      status={payload.verdict==='passed' ? 'Passed' : payload.verdict==='failed' ? 'Failed' : undefined}
      tone={payload.verdict==='passed' ? 'green' : payload.verdict==='failed' ? 'red' : undefined}>
      <p>{text(payload.observed)}</p><Revisions payload={payload} />
    </Card>;
    case 'deployment-evidence': case 'release-runbook': case 'release-target': return <ReleaseCard {...props} payload={payload} />;
    default: return <Card {...props} title={type.replaceAll('-',' ')} />;
  }
}
