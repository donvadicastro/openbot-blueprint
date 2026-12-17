import React from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import { IconRobot } from '@tabler/icons-react';
import '/src/components/channels/project-theme.css';
import { ProjectChatHeader, ProjectChatWork, ProjectLeadThreads, ProjectScrollback } from '/src/components/channels/project-chat-work';
import { BotsMenu, ProjectsMenu, type MenuNavigation } from '/src/components/channels/project-navigation';
import { WorkerReadiness } from '/src/components/channels/worker-readiness';
import { ProjectDomainReport } from '/src/components/channels/domain-record-card';
import { parseSearchText } from '/src/lib/search-text';
import { validateProjectsSearch } from '/src/routes/_authed/_app/projects';
let answered = false;
let approved = false;
let recoveryRequested = false;
let runningStatusReadAt: number | undefined;
let qaConnections = 0;
let readinessCalls = 0;
let finishReadinessCheck: (() => void) | undefined;
let threadAccess = true;
const requestTime = '2026-01-02T14:00:00.000Z';
const replyTime = '2026-01-02T14:02:00.000Z';
const threadAuthor = { authorName:'Morgan Lee', createdAt:requestTime, responderName:'Avery' };
const threadMessages = new Map([
  ['a', [{ ...threadAuthor, id: 'a1', text: 'Waiting request', state: 'Running', answer: null as string | null, answeredAt: null as string | null }]],
  ['b', [{ ...threadAuthor, id: 'b1', text: 'First independent request', state: 'Answered', answeredAt: replyTime, answer: [
    '### First result', '', '- **Verified** the candidate', '- Read the [release notes](https://example.com/release).', '',
    '```text', 'candidate ready', '```', '', '<div id="raw-thread-html">Raw markup</div>',
  ].join('\n') }]],
  ['c', [{ ...threadAuthor, id: 'c1', text: 'Second independent request', state: 'Answered', answeredAt: null, answer: 'Second result' }]],
  ['d', [{ ...threadAuthor, id: 'd1', text: 'Queued request', state: 'Pending', answer: null as string | null, answeredAt: null as string | null }]],
  ['e', [{ ...threadAuthor, id: 'e1', text: 'Long answer request', state: 'Answered', answeredAt: replyTime,
    answer: 'The brief is ready: two decisions need you.\n\n' + Array.from({ length: 30 }, (_, index) => `Scenario S-${index + 1}: the script prints one value and exits.`).join('\n') }]],
]);
// Distinct names keep these fixtures from satisfying the work-view assertions below.
const worker = (roleKey:string,name:string,state:string,label:string,extra:Record<string,unknown>={}) => ({roleKey,assignmentId:`assignment-${roleKey}`,name,status:state==='red'?'Blocked':'Ready',state,label,reason:null,checks:[],capabilities:[],issues:[],detailsRestricted:false,checkedAt:null,actions:[],...extra});
const readinessBody = () => ({workers:[
  worker('lead','Lead Fixture',readinessCalls>1?'green':'pending',readinessCalls>1?'Ready':'Checking',{status:readinessCalls>1?'Ready':'Pending'}),
  worker('planner','Planner Fixture','green','Ready'),
  worker('builder','Builder Fixture','yellow','Ready with a warning',{issues:[{message:'Test runner is slow'}],capabilities:[{provider:'git',actions:['read']}]}),
  worker('verifier','Verifier Fixture','red','Blocked',{reason:'Cannot reach the workspace.',checks:[{id:'workspace-ready',passed:false,evidence:'No route'}],actions:[{id:'check-readiness',label:'Check readiness.'}]}),
],sharedBlocker:{kind:'workspace',reason:'The project workspace is unavailable.',actions:[]},
  project:{id:'project',name:'Fixture Project',state:'Operational',blueprintVersion:'1',permissions:['read','work','manage']},missingArtifacts:[],reports:[],workspace:null});
const receiptId = 'a'.repeat(64), unlinkedReceiptId = 'b'.repeat(64);
const work = { id:'work', request:'Verify the checkout', conversationId:'channel', runs:[{id:'run',state:'Running',canRecover:true,currentPhase:'verify',process:{start:'verify',edges:[{from:'verify',to:'verify',label:'retry-qa'},{from:'verify',to:'released',label:'ship'}]},attempts:[{retryNumber:2,state:'Running',feedbackClarification:true,rejections:[{code:'invalid_action_result'}]}],qaProgress:[{scenarioId:'s1',evidenceId:receiptId,evidenceAvailable:true}], decisions:[{id:'d1',state:'Pending',question:'Continue?',kind:'choice',choices:['verify-only'],deliveryState:null}]}] };
const event = {type:'STATE_SNAPSHOT',snapshot:{projectId:'project',conversationId:'channel',workItemId:'work',runId:'run',viewId:'qa-view',records:[],qaProgress:['s1','s2','s3','s4'].map(scenarioId=>({scenarioId,status:'passed',phase:'verify',occurrenceId:'occ',attempt:1,total:4,stale:false,updatedAt:'2026-01-01',steps:['Open fixture'],expected:'Fixture passes',observed:'Fixture passes',reason:null,evidenceId:receiptId,evidenceAvailable:true,reportVerdict:'passed'}))}};
const pendingEvent = {...event,snapshot:{...event.snapshot,qaProgress:event.snapshot.qaProgress.map(item=>({...item,reportVerdict:null}))}};
const pmEvent = {type:'STATE_SNAPSHOT',snapshot:{projectId:'project',conversationId:'channel',workItemId:'work',runId:'run',viewId:'pm-view',records:[{type:'change-brief',revisionId:'brief-1',stale:false,fields:{scope:'Deliver a useful feature',scenarios:[{id:'scenario-one',expected:'It works'}]}}],qaProgress:[]}};
const leadEvent = {...pmEvent,snapshot:{...pmEvent.snapshot,viewId:'lead-view',records:[]}};
const releaseEvent = {type:'STATE_SNAPSHOT',snapshot:{projectId:'project',conversationId:'channel',workItemId:'work',runId:'run',viewId:'release-view',records:[{type:'candidate',revisionId:'candidate-1',stale:false,fields:{revision:'candidate-sha'}},{type:'qa-evidence',revisionId:'qa-1',stale:false,fields:{verdict:'passed'}},{type:'release-target',revisionId:'target-1',stale:false,fields:{url:'staging-fixture'}}],qaProgress:[]}};
const finalReleaseEvent = {...releaseEvent,snapshot:{...releaseEvent.snapshot,records:[...releaseEvent.snapshot.records,{type:'deployment-evidence',revisionId:'deploy-1',stale:false,fields:{target:'staging-fixture',receipt:'verified-receipt',verified:true}}]}};
// Projects menu, creation, and earlier-message fixtures
const projectList=()=>[
  {id:'alpha',name:'Alpha Project',state:'Operational',teamLeadChannelId:'chan-alpha'},
  {id:'archived',name:'Archived Project',state:'Archived',teamLeadChannelId:'chan-archived'},
  ...[...created.values()],
];
const created=new Map<string,{id:string;name:string;state:string;teamLeadChannelId:string}>();
let createPosts=0;
const historyPages:Record<string,unknown>={
  first:{items:[
    {conversationId:'legacy-1',messageId:'m3',authorId:'Ada Lovelace',role:'user',kind:'message',createdAt:'2026-01-03T10:00:00Z',text:'Use the nightly build for QA.'},
    {conversationId:'channel',messageId:'m4',authorId:'Current Chat',role:'user',kind:'message',createdAt:'2026-01-04T10:00:00Z',text:'Shown by the live chat itself.'}],cursor:'older-1'},
  'older-1':{items:[
    {conversationId:'legacy-2',messageId:'m1',authorId:'Grace Hopper',role:'user',kind:'message',createdAt:'2026-01-01T09:00:00Z',text:'Keep the release notes short.'},
    {conversationId:'legacy-1',messageId:'m2',authorId:'Ada Lovelace',role:'user',kind:'message',createdAt:'2026-01-02T09:00:00Z',text:'Staging is the only target.'},
    {conversationId:'legacy-1',messageId:'m3',authorId:'Ada Lovelace',role:'user',kind:'message',createdAt:'2026-01-03T10:00:00Z',text:'Use the nightly build for QA.'}],cursor:null},
};
window.fetch = async (input, init) => {
  const path=String(input);
  const url=new URL(path,window.location.href);
  if (url.pathname.endsWith('/report')) {
    const ref = JSON.parse(url.searchParams.get('ref') ?? 'null');
    if (JSON.stringify(ref) === JSON.stringify(['thread','channel','b','specialist-1','reply','artifact',1])) {
      return Response.json({type:'qa-evidence', revisionId:'fixture-qa-1', workItemId:'work', runId:'run', receiptIds:[receiptId],
        payload:{verdict:'passed',results:[{id:'save',status:'passed',observed:'Save completed',evidence:[receiptId,unlinkedReceiptId]}]}});
    }
    return new Response('Not found',{status:404});
  }
  if (url.pathname.includes('/team-lead/channel/')) {
    if (!threadAccess) return Response.json({error: 'Unavailable'}, {status:404});
    if (url.pathname.endsWith('/threads')) return Response.json({ archived:false, cursor:null,
      threads:[...threadMessages].map(([id,messages])=>({id,text:messages[0].text,state:messages[0].state,
        authorName:messages[0].authorName,createdAt:messages[0].createdAt})) });
    if (url.pathname.endsWith('/messages') && init?.method==='POST') {
      const message = JSON.parse(String(init.body));
      const messages = threadMessages.get(message.threadId);
      if (!messages) return Response.json({error:'Unknown thread'}, {status:404});
      const pending = messages.find(item => item.state === 'Running');
      if (pending) {
        pending.state = 'Answered';
        pending.answer = 'The Team Lead is ready to continue.';
        pending.answeredAt = replyTime;
      }
      messages.push({id:message.messageId,text:message.text,state:'Answered',answer:'Clarification received',authorName:'Riley Chen',
        createdAt:'2026-01-02T14:01:00.000Z',responderName:'Avery',answeredAt:'2026-01-02T14:03:00.000Z'});
      return Response.json({threadId:message.threadId,messageId:message.messageId}, {status:202});
    }
    const id = url.pathname.split('/').at(-1)!;
    return Response.json({id,archived:false,workItemId:id==='b'?'work':null,messages:threadMessages.get(id) ?? [],references:[],
      ...(id === 'c' ? {
        entries: [
          { id: 'scored', authorKind: 'bot', authorName: 'QA', summary: 'The empty result needs a decision.', createdAt: replyTime,
            recipients: [{ kind: 'bot', role: 'team-lead' }], records: [{ type: 'response-confidence', payload: { score: 7, explanation: 'The brief omits empty export behavior.' } }] },
          { id: 'rejection', authorKind: 'system', authorName: 'System', summary: 'The assessment was refused. Explain the missing input.', createdAt: replyTime, recipients: [], records: [] },
          { id: 'failure', authorKind: 'system', authorName: 'System', summary: 'The PM assistant could not answer the request.', createdAt: replyTime,
            recipients: [{ kind: 'bot', role: 'team-lead' }], records: [{ type: 'failure-notice', payload: { errorClass: 'turn-failed' } }] },
        ],
        canReview: true, reviews: [{ stage: 'brief', state: 'in-review', round: 1, evaluation: { mean: 7, scores: { qa: 7 }, missing: ['pm'] },
          brief: { revision: 1, outcome: 'Give project members a usable export', scope: 'Project records', decisions: ['Use the current columns'],
            constraints: ['Respect project access'], assumptions: ['The current filters apply'],
            cases: [{ id: 'filtered-export', conditions: 'Some records match the filters', action: 'Select Export', expected: 'Only matching records appear' }],
            items: [{ id: 'r1', kind: 'requirement', text: 'Export respects filters', areas: ['export'] }],
            slices: [{ role: 'qa', areas: ['export'], items: ['r1'] }] },
          methods: [{ role: 'qa', step: 'derive-cases', tool: 'case-derivation', version: '2.1.0', exitCode: 0, evidence: 'abc123def456' }],
          upgrades: [{ id: 'upgrade-1', dependency: 'csv-writer', toVersion: '2.0.0', audit: 'No known advisories', userDecision: null }],
          openRequests: [{ role: 'pm', summary: 'Supply the empty-export requirements.' }],
          questions: [{ id: 'question', question: 'What should an empty export show?', why: 'QA needs an observable result.', dependentWork: 'Export acceptance case' }] }],
      } : {}),
      notices:[{id:'internal',text:'Workflow saved pending execution'}],
      specialistMessages:id==='b'?[{id:'specialist-1',authorName:'Avery',recipientName:'QA',responderName:'QA',
        text:'Click Save in the test browser.',answer:'I clicked Save and saw a confirmation.',state:'Answered',
        replyData:{records:[{type:'qa-verification',payload:{scope:'Save flow',gaps:['Retry after timeout'],checks:[
          {id:'save',name:'Save a valid form',method:'manual',status:'passed',observed:'Confirmation appeared'},
          {id:'timeout',name:'Save after timeout',method:'manual',status:'not-run',observed:''},
        ],coverage:{planned:2,executed:1,passed:1,failed:0,blocked:0,notRun:1}}},
        {type:'qa-verification',payload:{scope:'Required save',verdict:'passed',checks:[
          {id:'required-save',method:'automated',status:'passed',observed:'Saved'},
        ]}},
        {type:'qa-verification',payload:{scope:'Optional decoration',verdict:'warning',checks:[
          {id:'animation',method:'manual',status:'failed',criticality:'non-critical',observed:'No animation'},
        ]}},
        {type:'qa-verification',payload:{scope:'Persistence',verdict:'failed',checks:[
          {id:'persistence',method:'manual',status:'failed',criticality:'critical',observed:'Changes were lost'},
        ]}}],
        artifacts:[{artifactId:'candidate',revisionId:'fixture-candidate-1',type:'candidate',payload:{revision:'abc'}},
          {artifactId:'qa-report',revisionId:'fixture-qa-1',type:'qa-evidence',payload:{verdict:'passed',results:[
            {id:'save',status:'passed',observed:'Save completed',evidence:[receiptId,unlinkedReceiptId]},
          ]}}]},
        createdAt:'2026-01-02T14:00:30.000Z',answeredAt:'2026-01-02T14:01:30.000Z'}]:[]});
  }
  if (url.pathname==='/api/products' && init?.method==='POST') {
    createPosts++;
    const key=(init.headers as Record<string,string>)['idempotency-key'];
    if (!created.has(key)) created.set(key,{id:`created-${created.size+1}`,name:JSON.parse(String(init.body)).name,state:'Operational',teamLeadChannelId:`chan-created-${created.size+1}`});
    // The first response is lost after the project was created
    if (createPosts===1) throw new TypeError('Failed to fetch');
    return Response.json({project:created.get(key)},{status:201});
  }
  if (url.pathname==='/api/products') return Response.json({projects:projectList()});
  if (url.pathname.includes('/chat-notices/')) return Response.json({items:[{conversationId:'channel',messageId:'notice:1',authorId:null,role:'system',kind:'notice',createdAt:'2026-01-04T10:00:01Z',text:'The Team Lead asked QA to verify the build.'}],cursor:null});
  if (url.pathname.endsWith('/history')) return Response.json(historyPages[url.searchParams.get('cursor') ?? 'first'] ?? {items:[],cursor:null});
  if (path.endsWith('/readiness')) {
    if (init?.method==='POST') await new Promise<void>(resolve=>{ finishReadinessCheck=resolve; });
    readinessCalls++;
    return Response.json(readinessBody());
  }
  if (path.endsWith('/blueprint')) return Response.json({agents:[{id:'qa-bot',name:'QA Specialist'},{id:'pm-bot',name:'Product Manager'},{id:'release-bot',name:'Release Engineer'},{id:'lead-bot',name:'Team Lead'}],business:{artifactTypes:[],initialization:{requiredArtifacts:[],recommendedArtifacts:[]},roles:[{id:'qa',agentId:'qa-bot'},{id:'pm',agentId:'pm-bot'},{id:'release',agentId:'release-bot'},{id:'team-lead',agentId:'lead-bot'}],views:[{id:'qa-view',role:'qa',recordTypes:['qa-evidence']},{id:'pm-view',role:'pm',recordTypes:['change-brief']},{id:'release-view',role:'release',recordTypes:['release-target','qa-evidence']},{id:'lead-view',role:'team-lead',recordTypes:['request-brief']} ]}});
  if (url.pathname.endsWith('/work-items')) return Response.json({workItems:[{id:'work',request:'Verify the checkout',conversationId:'channel',...(approved?{runState:'Completed',runPhase:'released'}:{runState:'Running',runPhase:'verify'})}]});
  if (path.endsWith('/work-items/work')) return Response.json({workItem:{...work,runs:work.runs.map(r=>({...r,...(approved?{state:'Completed',currentPhase:'released',canRecover:false}:{}),decisions:answered?(approved?[]:[{id:'approval',state:'Pending',question:'Approve candidate-sha to staging-fixture?',kind:'choice',choices:['approve','reject'],approval:true,canAnswer:true}]):r.decisions}))}});
  if (path.endsWith('/events') && path.includes('/pm-view/')) return new Response(`data: ${JSON.stringify(pmEvent)}\n\n`,{headers:{'content-type':'text/event-stream'}});
  if (path.endsWith('/events') && path.includes('/lead-view/')) return new Response(`data: ${JSON.stringify(leadEvent)}\n\n`,{headers:{'content-type':'text/event-stream'}});
  if (path.endsWith('/events') && path.includes('/release-view/')) return new Response(`data: ${JSON.stringify(approved ? finalReleaseEvent : releaseEvent)}\n\n`,{headers:{'content-type':'text/event-stream'}});
  if (path.endsWith('/events')) {
    qaConnections++;
    if (qaConnections === 1) {
      let timer: ReturnType<typeof setTimeout>;
      return new Response(new ReadableStream({start(controller) {
        const initial = {...pendingEvent, snapshot: {...pendingEvent.snapshot, qaProgress: pendingEvent.snapshot.qaProgress.map(item=>item.scenarioId==='s4' ? {...item,status:'running',observed:null,evidenceId:null} : item)}};
        const progress = {type:'STATE_DELTA',delta:[{op:'replace',path:'',value:pendingEvent.snapshot}]};
        const encoder=new TextEncoder();
        controller.enqueue(encoder.encode(`data: ${JSON.stringify(initial)}\n\n`));
        timer=setTimeout(()=>{
          controller.enqueue(encoder.encode(`data: ${JSON.stringify(progress)}\n\n`));
          timer=setTimeout(()=>controller.error(new Error('Fixture connection interrupted')),500);
        },500);
      },cancel(){clearTimeout(timer);}}),{headers:{'content-type':'text/event-stream'}});
    }
    return new Response(`data: ${JSON.stringify(event)}\n\n`,{headers:{'content-type':'text/event-stream'}});
  }
  if (path.endsWith('/status')) {
    runningStatusReadAt ??= Date.now();
    return Response.json({state: Date.now() - runningStatusReadAt < 1000 ? 'running' : 'uncertain'});
  }
  if (path.endsWith('/reconcile') && init?.method==='POST') { recoveryRequested=true; return Response.json({accepted:true}); }
  if (path.endsWith('/decisions/d1') && init?.method==='POST') { const body=JSON.parse(String(init.body)); answered=body.value==='verify-only'; return Response.json({ok:true}); }
  if (path.endsWith('/decisions/approval') && init?.method==='POST') { const body=JSON.parse(String(init.body)); approved=body.value==='approve'; return Response.json({ok:true}); }
  return new Response('Not found',{status:404});
};
const root=createRoot(document.getElementById('root')!);
root.render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><WorkerReadiness projectId="project" /><ProjectChatWork projectId="project" conversationId="channel" /></QueryClientProvider>);
const deadline=Date.now()+18000;
let verifiedQa=false;
let sawAwaiting=false;
let sawRunningScenario=false;
let sawReleaseEvidence=false;
let sawRecovery=false;
let sawHeld=false;
let sawInterrupted=false;
let sawRunningWithoutRecovery=false;
let sawRejection=false;
let sawFeedback=false;
let sawCollapsed=false;
let sawRefreshed=false;
const activated=new Set<string>();
const interval=setInterval(()=>{
  const panel=[...document.querySelectorAll('summary')].find(el=>el.textContent?.includes('Project work in this conversation')) as HTMLElement | undefined;
  if(panel && !panel.parentElement?.hasAttribute('open')) panel.click();
  const scenario=[...document.querySelectorAll('summary')].find(el=>el.textContent?.includes('s1')) as HTMLElement | undefined;
  if(scenario && !scenario.parentElement?.hasAttribute('open')) scenario.click();
  const recovery=[...document.querySelectorAll('button')].find(b=>b.textContent==='Check for a recoverable result') as HTMLButtonElement | undefined;
  const currentWorkflow=document.querySelector('[aria-label="Current workflow"]');
  if(!recovery && currentWorkflow?.textContent?.includes('In progress · Verify') && !currentWorkflow.closest('details')) sawRunningWithoutRecovery=true;
  if(recovery && !recoveryRequested) recovery.click();
  const decision=[...document.querySelectorAll('button')].find(b=>b.textContent==='verify-only') as HTMLButtonElement | undefined;
  if(decision && !answered) decision.click();
  const text=document.body.textContent ?? '';
  // Worker status icons: names and states are exposed accessibly, details start collapsed and open by activation
  const workerButtons=[...document.querySelectorAll('button[aria-controls^="worker-details-"]')] as HTMLButtonElement[];
  const expectedLabels:Record<string,string>={'Planner Fixture, Ready':'planner','Builder Fixture, Ready with a warning':'builder','Verifier Fixture, Blocked':'verifier'};
  if(workerButtons.length===4 && !document.querySelector('[id^="worker-details-"]') && activated.size===0) sawCollapsed=true;
  if(document.querySelector('button[aria-label="Lead Fixture, Ready"]')) sawRefreshed=true;
  for(const button of workerButtons){
    const label=button.getAttribute('aria-label') ?? '';
    const key=expectedLabels[label];
    const region=document.getElementById(button.getAttribute('aria-controls') ?? '');
    if(key && !activated.has(key) && button.getAttribute('aria-expanded')==='false' && sawCollapsed){
      // A native button is focusable and Enter or Space dispatch the same click as a pointer.
      button.focus();
      if(document.activeElement===button && button.tagName==='BUTTON' && button.tabIndex>=0) { button.click(); break; }
    } else if(key && region && button.getAttribute('aria-expanded')==='true') {
      const content=region.textContent ?? '';
      const ok=key==='planner' ? content.includes('Status: Ready')
        : key==='builder' ? content.includes('Warning: Test runner is slow') && content.includes('Verified access: git (read)')
        : content.includes('Cannot reach the workspace.') && content.includes('workspace-ready') && content.includes('Next step: Check readiness.');
      if(ok){ activated.add(key); button.click(); break; }
    }
  }
  const sharedBlocker=document.querySelector('[aria-label="Shared project blocker"]');
  const sawSharedBlocker=Boolean(sharedBlocker?.textContent?.includes('The project workspace is unavailable.'));
  if(text.includes('In progress · 3 of 4 scenarios passed (75%)')) sawRunningScenario=true;
  if(text.includes('Awaiting report')) sawAwaiting=true;
  const blocked = document.querySelector('[aria-label="Blocked workflow"]');
  const tree=document.querySelector('[aria-label="Workflow process"]');
  if(tree?.textContent?.includes('VerifyBlocked') && tree.textContent.includes('↪ Verify') && blocked && !blocked.closest('details') && blocked.textContent?.includes('Blocked ·') && blocked.textContent.includes('The workflow is waiting for its previous action to be checked.')) sawHeld=true;
  if(text.includes('Recovery requested.')) sawRecovery=true;
  if(text.includes('specialist result was rejected')) sawRejection=true;
  if(text.includes('Waiting for feedback clarification.')) sawFeedback=true;
  if(answered && text.includes('QA Specialist') && text.includes('Passed · 4 of 4 scenarios passed (100%)') && text.includes('Open fixture') && text.includes('View test-run receipt')) {
    verifiedQa=true;
    const selector=document.querySelector('select') as HTMLSelectElement | null;
    if(selector && selector.value!=='pm-view') { selector.value='pm-view'; selector.dispatchEvent(new Event('change',{bubbles:true})); }
  }
  if(text.includes('Live updates were interrupted')) sawInterrupted=true;
  const summaries=[...document.querySelectorAll('.bp-domain-caption')].map(item=>item.textContent?.trim());
  if(text.includes('Release evidence') && summaries.some(summary=>summary?.startsWith('Implementation candidate')) &&
    summaries.some(summary=>summary?.startsWith('QA evidence')) && summaries.some(summary=>summary?.startsWith('Release target')) &&
    text.includes('candidate-sha') && text.includes('staging-fixture')) sawReleaseEvidence=true;
  const approve=[...document.querySelectorAll('button')].find(b=>b.textContent==='approve') as HTMLButtonElement | undefined;
  if(approve && sawReleaseEvidence && sawRecovery && !approved) approve.click();
  const workersOk=sawCollapsed && sawRefreshed && sawSharedBlocker && activated.size===3 && readinessCalls>=2;
  if(workersOk && qaConnections >= 2 && sawInterrupted && sawRunningScenario && sawAwaiting && verifiedQa && sawReleaseEvidence && approved && recoveryRequested && sawRecovery && sawHeld && sawRunningWithoutRecovery && sawRejection && sawFeedback && !text.includes('specialist result was rejected') && !text.includes('Waiting for feedback clarification.') && text.includes('Attempt 2') && text.includes('Verified release to staging-fixture.') && text.includes('Run finished (released)') && text.includes('Product Manager') && text.includes('Deliver a useful feature') && document.querySelector('[aria-label="Open change brief report"]')) {
    // Work and readiness fixtures passed; continue with menus, details, history and theme on a fresh tree
    clearInterval(interval); root.unmount(); void runNavigation();
  } else if(Date.now()>deadline) {
    document.body.dataset.testResult='FAIL';
    document.body.dataset.testFailure=Object.entries({workersOk,sawInterrupted,sawRunningScenario,sawAwaiting,verifiedQa,sawReleaseEvidence,
      approved,recoveryRequested,sawRecovery,sawHeld,sawRunningWithoutRecovery,sawRejection,sawFeedback}).filter(([,observed])=>!observed).map(([name])=>name).join(',');
    clearInterval(interval);
  }
},100);

// Menus, creation recovery, project details, earlier messages and theme behavior
const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function until<T>(label:string,probe:()=>T|null|undefined|false,ms=4000):Promise<T>{
  const end=Date.now()+ms;
  for(;;){ const value=probe(); if(value) return value; if(Date.now()>end) throw new Error(`Timed out: ${label}`); await sleep(50); }
}
function expect(condition:unknown,label:string){ if(!condition) throw new Error(`Expected: ${label}`); }
function type(input:HTMLInputElement,value:string){
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);
  input.dispatchEvent(new Event('input',{bubbles:true}));
}
const byLabel=(label:string)=>document.querySelector(`[aria-label="${label}"]`) as HTMLElement|null;
const buttonText=(text:string)=>[...document.querySelectorAll('button')].find(b=>b.textContent?.trim()===text) as HTMLButtonElement|undefined;
const listText=(label:string)=>byLabel(label)?.textContent ?? '';

const navigated:string[]=[];
let botRefreshes=0;
let setLocation:(pathname:string)=>void=()=>{};
function Navigation(){
  const [pathname,setPathname]=React.useState('/projects');
  setLocation=setPathname;
  const navigation:MenuNavigation={pathname,createBotHref:'/bots/new',go:href=>{navigated.push(href); setPathname(new URL(href,window.location.origin).pathname);}};
  const bots=[{id:'builder',name:'Builder Bot'},{id:'reviewer',name:'Reviewer Bot'},{id:'secret',name:'Hidden Bot',hidden:true}];
  return <>
    <nav aria-label="Sidebar fixture" style={{width:window.innerWidth<=640?'100%':'16rem'}}>
      <ProjectsMenu navigation={navigation} />
      <BotsMenu navigation={navigation} bots={bots} status="success" onRetry={()=>{}} onRefresh={()=>{botRefreshes++;}} icon={IconRobot} />
    </nav>
    <section aria-label="Chat stand-in">
      <ProjectChatHeader projectId="project" name="Fixture Project" />
      <ProjectScrollback projectId="project" conversationId="channel" />
      <div id="chat-scroll" style={{height:'160px',overflow:'auto'}}>{Array.from({length:40},(_,index)=><p key={index}>Chat line {index}</p>)}</div>
      <textarea id="composer" aria-label="Message composer" />
    </section>
  </>;
}

async function runNavigation(){
  const narrow=new URLSearchParams(window.location.search).get('viewport')==='narrow';
  try {
    // Window size must match the requested run, otherwise the layout assertions prove nothing
    expect(narrow ? window.innerWidth<=640 : window.innerWidth>=1024,`viewport ${window.innerWidth}px matches the ${narrow?'narrow':'desktop'} run`);
    createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><Navigation /></QueryClientProvider>);

    // Default list excludes archives; owned theme is loaded and controls keep visible focus and hints
    await until('projects list',()=>listText('Projects').includes('Alpha Project'));
    expect(!listText('Projects').includes('Archived Project'),'default list excludes archived projects');
    const projectMenu = document.querySelector('[data-bp-surface="projects-menu"]')!;
    expect(getComputedStyle(projectMenu).backgroundColor==='rgb(23, 28, 43)' &&
      getComputedStyle(document.documentElement).getPropertyValue('--sidebar').trim()==='#171c2b','navigation uses the navy palette');
    const create=byLabel('Create project') as HTMLButtonElement;
    expect(['flex','inline-flex'].includes(getComputedStyle(create).display),'theme styles apply to owned markup');
    expect(create.getBoundingClientRect().height>=(narrow?43:35),'control meets the target size');
    create.focus();
    expect(document.activeElement===create && getComputedStyle(create).outlineStyle==='solid' && parseFloat(getComputedStyle(create).outlineWidth)>=2,'focused control has a visible ring');
    const hint=document.getElementById(create.getAttribute('aria-describedby') ?? '');
    expect(hint?.textContent?.includes('Team Lead chat') && getComputedStyle(hint).visibility==='visible','hint shows on focus');
    expect(!!byLabel('Show archived projects'),'archive control has an accessible name');

    // Archive-only view toggles twice and opens an archived project's canonical chat
    (byLabel('Show archived projects') as HTMLButtonElement).click();
    await until('archive list',()=>listText('Archived projects').includes('Archived Project'));
    expect(!listText('Archived projects').includes('Alpha Project') && byLabel('Show archived projects')?.getAttribute('aria-pressed')==='true','archive view lists archived projects only');
    buttonText('Back to projects')!.click();
    await until('active list again',()=>listText('Projects').includes('Alpha Project') && !byLabel('Archived projects'));
    (byLabel('Show archived projects') as HTMLButtonElement).click();
    (await until('archived link',()=>[...document.querySelectorAll('a')].find(a=>a.textContent?.includes('Archived Project')) as HTMLAnchorElement|undefined)).click();
    await until('archived chat opened',()=>navigated.at(-1)==='/channel/chan-archived');
    await until('archived link marked current',()=>[...document.querySelectorAll('a[aria-current="page"]')].some(a=>a.textContent?.includes('Archived Project')));
    buttonText('Back to projects')!.click();

    // Cancel creates nothing; a lost response is recovered with the same idempotency key
    create.click();
    const cancelInput=await until('create dialog',()=>document.querySelector('dialog[open] input') as HTMLInputElement|null);
    expect(document.activeElement===cancelInput,'dialog focuses the name field');
    buttonText('Cancel')!.click();
    await until('dialog closed',()=>!document.querySelector('dialog[open]'));
    await until('focus returned to the create control',()=>document.activeElement===create);
    expect(createPosts===0,'cancel creates nothing');
    create.click();
    const nameInput=await until('create dialog again',()=>document.querySelector('dialog[open] input') as HTMLInputElement|null);
    type(nameInput,'Gamma Project');
    (nameInput.closest('form') as HTMLFormElement).requestSubmit();
    await until('lost response message',()=>document.querySelector('dialog[open] [role="alert"]')?.textContent?.includes('will not create a second project'));
    expect((document.querySelector('dialog[open] input') as HTMLInputElement).value==='Gamma Project','input preserved after the failed attempt');
    ((document.querySelector('dialog[open] input') as HTMLInputElement).closest('form') as HTMLFormElement).requestSubmit();
    await until('created project opened',()=>navigated.at(-1)==='/channel/chan-created-1');
    expect(createPosts===2 && created.size===1,'one attempt creates one project');
    await until('created project listed',()=>listText('Projects').includes('Gamma Project'));

    // Bots menu: hidden bots stay out, creation opens the native flow, bots open directly
    expect(listText('Bots').includes('Builder Bot') && listText('Bots').includes('Reviewer Bot') && !listText('Bots').includes('Hidden Bot'),'bots menu lists eligible bots');
    const createBot=byLabel('Create bot') as HTMLAnchorElement;
    expect(createBot.getAttribute('href')==='/bots/new','create bot links to the native flow');
    createBot.click();
    await until('create bot navigated',()=>navigated.at(-1)==='/bots/new' && botRefreshes>=1);
    [...document.querySelectorAll('a')].find(a=>a.textContent==='Builder Bot')!.click();
    await until('bot opened',()=>navigated.at(-1)==='/bots/builder' && !!document.querySelector('a[aria-current="page"][href="/bots/builder"]'));

    await until('visible Team Lead assignment',()=>listText('Team Lead updates').includes('The Team Lead asked QA to verify the build.'));
    // Earlier messages: authorized pages merge chronologically without duplicates or the live conversation
    buttonText('Show earlier project messages')!.click();
    await until('first history page',()=>listText('Earlier messages').includes('Use the nightly build for QA.'));
    buttonText('Load older messages')!.click();
    const history=await until('older history page',()=>{ const text=listText('Earlier messages'); return text.includes('Keep the release notes short.') && text; });
    expect(history.indexOf('Keep the release notes short.')<history.indexOf('Staging is the only target.') && history.indexOf('Staging is the only target.')<history.indexOf('Use the nightly build for QA.'),'older messages are chronological');
    expect(history.split('Use the nightly build for QA.').length===2 && !history.includes('Shown by the live chat itself.'),'no duplicate or live-conversation messages');
    expect(history.includes('Grace Hopper') && history.includes('Ada Lovelace') && !!document.querySelector('time[datetime="2026-01-01T09:00:00Z"]'),'original author and time are shown');
    expect(!buttonText('Load older messages'),'history ends at the last page');

    // One activation opens details; closing keeps chat position and composer state
    const scroller=document.getElementById('chat-scroll')!;
    scroller.dataset.mark='kept';
    scroller.scrollTop=250;
    const composer=document.getElementById('composer') as HTMLTextAreaElement;
    composer.value='Draft in progress';
    const getDrawer=()=>document.querySelector<HTMLDialogElement>('dialog[data-bp-surface="project-details"]');
    async function expectDrawerClosed(drawer: HTMLDialogElement, label: string) {
      await until(label,()=>!drawer.open);
      // Headless virtual time advances timers without consistently advancing CSS transitions.
      for (const animation of drawer.getAnimations()) animation.finish();
      await until('closed drawer unmounts',()=>!drawer.isConnected);
    }
    expect(!getDrawer(),'details are not loaded until requested');
    const header=document.querySelector('[data-bp-surface="project-header"]') as HTMLElement;
    await until('setup status',()=>header.textContent?.includes('Setup needed'));
    const trigger=buttonText('Project details')!;
    expect(trigger.getAttribute('aria-expanded')==='false','details control starts collapsed');
    trigger.click();
    const panel=await until('details drawer',getDrawer);
    await until('details content',()=>panel.textContent?.includes('Fixture Project') && panel.textContent.includes('Team readiness'));
    expect(panel.matches(':modal') && trigger.getAttribute('aria-expanded')==='true' && document.activeElement?.tagName==='H2','details open as a modal and take focus');
    composer.focus();
    expect(panel.contains(document.activeElement),'the chat is inert while the drawer is open');
    const width=panel.getBoundingClientRect().width;
    expect(narrow ? Math.abs(width-window.innerWidth+48)<=1 : width<=520 && width<window.innerWidth,'the drawer leaves room for its backdrop');
    expect(getComputedStyle(panel).transitionProperty.includes('translate') && getComputedStyle(panel,'::backdrop').backgroundColor!=='rgba(0, 0, 0, 0)','the drawer slides in with a dimmed backdrop');

    // Interactive theming: surfaces follow host tokens when they change
    document.documentElement.style.setProperty('--background','rgb(10, 20, 30)');
    document.documentElement.style.setProperty('--foreground','rgb(240, 240, 240)');
    expect(getComputedStyle(panel).backgroundColor==='rgb(10, 20, 30)' && getComputedStyle(panel).color==='rgb(240, 240, 240)','panel follows the host tokens');
    document.documentElement.style.setProperty('--background','rgb(250, 250, 250)');
    expect(getComputedStyle(panel).backgroundColor==='rgb(250, 250, 250)','panel follows a changed host token');
    expect(document.documentElement.scrollWidth<=window.innerWidth+1,'no horizontal overflow');

    const checkReadiness = await until('check readiness action',()=>[...panel.querySelectorAll<HTMLButtonElement>('button')].find(button=>button.textContent==='Check readiness'));
    const panelWorkers = () => [...panel.querySelectorAll<HTMLButtonElement>('button[aria-controls^="worker-details-"]')];
    checkReadiness.click();
    const checking = await until('workers switch to checking',()=>{
      const workers=panelWorkers();
      const pending=workers.filter(button=>button.dataset.state==='pending');
      return finishReadinessCheck && workers.length===4 && workers.filter(button=>button.dataset.state==='green').length===2 && pending.length===2 && pending;
    });
    const checkingCircle = checking[0].querySelector('.bp-worker-circle')!;
    expect(checkReadiness.disabled && getComputedStyle(checkingCircle).borderWidth==='2px','checking shows neutral rings and prevents overlapping checks');
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      expect(getComputedStyle(checkingCircle,'::before').animationName==='bp-worker-check','the pending circle shows a loading animation');
    }
    finishReadinessCheck!();
    await until('worker results return',()=>!checkReadiness.disabled && panelWorkers().some(button=>button.dataset.state==='red'));
    const verifier = panelWorkers().find(button=>button.dataset.state==='red')!;
    for (const animation of panel.getAnimations()) animation.finish();
    verifier.click();
    const workerPopover = await until('floating readiness details positioned on screen',()=>{
      const popup = panel.querySelector<HTMLElement>('.bp-worker-popover');
      const bounds = popup?.getBoundingClientRect();
      return bounds && bounds.width>0 && bounds.left>=0 && bounds.right<=window.innerWidth+1 && popup;
    });
    expect(!panel.querySelector('.bp-details-body')?.contains(workerPopover),'readiness details float outside the scrolling drawer content');
    expect(workerPopover.textContent?.includes('Cannot reach the workspace.'),'the floating details show the worker result');
    verifier.click();
    await until('floating readiness details close',()=>verifier.getAttribute('aria-expanded')==='false' &&
      (!workerPopover.isConnected || getComputedStyle(workerPopover).visibility==='hidden'));

    panel.dispatchEvent(new Event('cancel',{cancelable:true}));
    await expectDrawerClosed(panel,'Escape closes details');
    expect(document.activeElement===trigger,'focus returns to the details control after Escape');
    trigger.click();
    const reopened=await until('details reopen',getDrawer);
    reopened.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:1,clientY:10}));
    await expectDrawerClosed(reopened,'backdrop closes details');
    expect(document.activeElement===trigger,'focus returns to the details control');
    trigger.click();
    const reopenedForButton=await until('details reopen for the close button',getDrawer);
    const closeButton=reopenedForButton.querySelector<HTMLButtonElement>('button[aria-label="Close project details"]');
    expect(closeButton && !closeButton.textContent?.trim() && closeButton.querySelector('svg[aria-hidden="true"]'),'the close icon has an accessible name and no visible text');
    closeButton!.click();
    await expectDrawerClosed(reopenedForButton,'close button closes details');
    expect(document.getElementById('chat-scroll')===scroller && scroller.dataset.mark==='kept' && Math.abs(scroller.scrollTop-250)<=1 && composer.value==='Draft in progress','chat position and composer are preserved');
    const threadHost = document.createElement('div');
    document.body.appendChild(threadHost);
    const threadRoot = createRoot(threadHost);
    threadRoot.render(<QueryClientProvider client={new QueryClient()}>
      <ProjectScrollback projectId="project" conversationId="channel" threaded />
      <ProjectLeadThreads projectId="project" conversationId="channel" />
    </QueryClientProvider>);
    const getThreadDrawer = () => document.querySelector<HTMLDialogElement>('dialog[data-bp-surface="team-lead-thread"]');
    const threadButtons = () => [...threadHost.querySelectorAll<HTMLButtonElement>('button[aria-haspopup="dialog"]')];
    const threadButton = (message: string) => threadButtons().find(button => button.lastElementChild?.previousElementSibling?.textContent === message);
    const waiting = await until('five threads',()=>threadButtons().length === 5 && threadButton('Waiting request'));
    const first = await until('first finished thread',()=>threadButton('First independent request'));
    expect(threadButtons().every(button => {
      const control = button.lastElementChild;
      const preview = control?.previousElementSibling?.getBoundingClientRect();
      const link = control?.getBoundingClientRect();
      return control?.textContent === 'Open thread' && preview && link && link.width > 0 &&
        link.top >= preview.bottom && Math.abs(link.left - preview.left) < 1;
    }),'each thread has a left-aligned open control below its preview');
    expect(first.querySelector('strong')?.textContent==='Morgan Lee' && first.querySelector('time')?.dateTime===requestTime,'the thread preview identifies its sender and send time');
    const rootComposer = threadHost.querySelector<HTMLTextAreaElement>('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(rootComposer,'Unsent top-level message');
    rootComposer.dispatchEvent(new Event('input',{bubbles:true}));
    (first.lastElementChild as HTMLElement).click();
    const firstDrawer = await until('thread drawer',getThreadDrawer);
    expect(getComputedStyle(threadHost.querySelector('[data-bp-surface="team-lead-threads"]')!).backgroundColor==='rgb(246, 245, 242)' &&
      getComputedStyle(firstDrawer).backgroundColor==='rgb(255, 255, 255)' &&
      getComputedStyle(firstDrawer).fontFamily.includes('Geist') &&
      getComputedStyle(firstDrawer.querySelector('h2')!).fontFamily.includes('Instrument Serif'),'the project canvas and thread drawer use the new palette and typography');
    await until('Markdown heading in the reply',()=>firstDrawer.querySelector('h3')?.textContent==='First result');
    expect(firstDrawer.querySelector('ul li [data-streamdown="strong"]')?.textContent==='Verified','Markdown lists and emphasis render in the reply');
    expect([...firstDrawer.querySelectorAll('code')].some(code=>code.textContent?.includes('candidate ready')),
      'Markdown fenced code renders in the reply');
    expect(firstDrawer.querySelector('a[href="https://example.com/release"]')?.textContent==='release notes','Markdown links render in the reply');
    expect(!firstDrawer.querySelector('#raw-thread-html'),'raw HTML does not create elements in the reply');
    const firstMetadata = [...firstDrawer.querySelectorAll('.bp-thread-meta')];
    const localTime = new Intl.DateTimeFormat(undefined,{ dateStyle:'medium',timeStyle:'short' });
    expect(firstMetadata.map(meta=>meta.querySelector('strong')?.textContent).join(',')==='Morgan Lee,Avery,QA,Avery','the thread shows each author and specialist reply in order');
    const firstEntry = firstDrawer.querySelector('.bp-thread-entry')!;
    const firstBody = firstEntry.querySelector('.bp-thread-message')!;
    expect(firstEntry.querySelector('.bp-thread-avatar')?.textContent==='ML' &&
      !firstBody.contains(firstMetadata[0]) &&
      parseFloat(getComputedStyle(firstMetadata[0].querySelector('strong')!).fontSize) >
        parseFloat(getComputedStyle(firstMetadata[0].querySelector('time')!).fontSize) &&
      firstBody.getBoundingClientRect().top >= firstMetadata[0].getBoundingClientRect().bottom,
      'the avatar and sender header sit outside the message bubble with a smaller timestamp');
    expect(firstDrawer.textContent?.includes('@QA Click Save in the test browser.') && firstDrawer.textContent?.includes('I clicked Save and saw a confirmation.'),'the thread shows the addressed assignment and observed result');
    expect(!firstDrawer.textContent?.includes('Workflow saved pending execution') &&
      !threadHost.querySelector('[aria-label="Team Lead updates"]') && !threadHost.textContent?.includes('Click Save in the test browser.'),
      'administrative notices are absent and specialist conversation stays inside the drawer');
    const qaCards = [...firstDrawer.querySelectorAll<HTMLElement>('.bp-domain-card')];
    const qaSummary = qaCards.find(card=>card.textContent?.includes('1 passed · 1 of 2 run'));
    expect(qaSummary?.dataset.tone==='yellow' && qaSummary.getBoundingClientRect().height<64 &&
      !firstDrawer.textContent?.includes('Confirmation appeared') && !firstDrawer.textContent?.includes('Retry after timeout') &&
      !firstDrawer.textContent?.includes('fixture-candidate-1'),'the thread shows coverage in a compact card and keeps report details separate');
    expect(qaCards.some(card=>card.dataset.tone==='green' && card.querySelector('.bp-domain-status')?.textContent==='Passed') &&
      qaCards.some(card=>card.dataset.tone==='yellow' && card.querySelector('.bp-domain-status')?.textContent==='Passed with warnings') &&
      qaCards.some(card=>card.dataset.tone==='red' && card.querySelector('.bp-domain-status')?.textContent==='Failed'),
      'QA cards distinguish passed, non-critical failures, and critical failures');
    expect(firstMetadata[0].querySelector('time')?.dateTime===requestTime && firstMetadata[3].querySelector('time')?.dateTime===replyTime &&
      firstMetadata[3].querySelector('time')?.textContent===localTime.format(new Date(replyTime)),'each message shows its own timestamp in local time');
    expect(firstDrawer.matches(':modal') && first.getAttribute('aria-expanded')==='true' && document.activeElement?.tagName==='H2','the thread opens as a modal drawer and takes focus');
    expect(!threadHost.contains(firstDrawer) && !firstDrawer.textContent?.includes('Second result'),'the thread drawer stays outside the list and shows only its own result');
    const threadMessages = firstDrawer.querySelector('[aria-label="Thread messages"]')!;
    const reportLink = threadMessages.querySelector<HTMLAnchorElement>('a[aria-label="Open qa evidence report"]')!;
    const reportURL = new URL(reportLink.href);
    const reportSearch = validateProjectsSearch(parseSearchText(reportURL.search));
    expect(reportLink.target==='_blank' && reportURL.pathname==='/projects' &&
      reportSearch.businessProject==='project' && reportSearch.report===reportURL.searchParams.get('report') &&
      !threadMessages.querySelector('a[href*="/qa-receipts/"]'),'the thread opens a separate project report');
    const reportHost = document.createElement('div');
    document.body.append(reportHost);
    const reportRoot = createRoot(reportHost);
    reportRoot.render(<QueryClientProvider client={new QueryClient()}>
      <ProjectDomainReport projectId={reportSearch.businessProject!} reference={reportSearch.report!} />
    </QueryClientProvider>);
    const receiptLink = await until('linked QA receipt in the project report',()=>reportHost.querySelector<HTMLAnchorElement>(`a[href$="/qa-receipts/${receiptId}"]`));
    expect(receiptLink.textContent==='View test-run receipt' && reportHost.textContent?.includes('Save completed') &&
      !reportHost.querySelector(`a[href$="/qa-receipts/${unlinkedReceiptId}"]`),'the project report contains the scenario and its available receipt');
    reportRoot.unmount(); reportHost.remove();
    const threadBounds = firstDrawer.getBoundingClientRect();
    const rem = parseFloat(getComputedStyle(document.documentElement).fontSize);
    const expectedThreadWidth = narrow ? window.innerWidth : Math.min(48 * rem, window.innerWidth - 3 * rem);
    expect(Math.abs(threadBounds.width - expectedThreadWidth) < 1 && getComputedStyle(firstDrawer).right==='0px',
      'the thread drawer is wide on desktop and fills narrow viewports');
    const workSummary = await until('thread work details',()=>[...firstDrawer.querySelectorAll('summary')].find(el=>el.textContent==='Work details'));
    workSummary.click();
    const workPanel = workSummary.parentElement!;
    const specialistSelect = await until('thread specialist selector',()=>workPanel.querySelector<HTMLSelectElement>('select'));
    expect([...workPanel.querySelectorAll('p')].some(el=>el.textContent==='Verify the checkout' && getComputedStyle(el).textDecorationLine==='none') &&
      ![...workPanel.querySelectorAll('button,a')].some(el=>el.textContent==='Verify the checkout'),'a sole task is readable text');
    specialistSelect.value='pm-view';
    specialistSelect.dispatchEvent(new Event('change',{bubbles:true}));
    await until('selected PM records',()=>workPanel.querySelector('[aria-label="Product Manager work records"] .bp-domain-caption')?.textContent?.includes('Change brief'));
    specialistSelect.value='lead-view';
    specialistSelect.dispatchEvent(new Event('change',{bubbles:true}));
    await until('selected specialist empty state',()=>workPanel.querySelector('[aria-label="Team Lead work records"]')?.textContent?.includes('No work records for Team Lead yet.'));
    expect(!workPanel.querySelector('[aria-label="Product Manager work records"]'),'changing specialists clears the previous view');
    waiting.focus();
    expect(firstDrawer.contains(document.activeElement),'the thread drawer keeps focus inside');
    firstDrawer.dispatchEvent(new Event('cancel',{cancelable:true}));
    await expectDrawerClosed(firstDrawer,'Escape closes the thread drawer');
    expect(document.activeElement===first && rootComposer.value==='Unsent top-level message','closing restores focus and preserves the top-level draft');
    waiting.click();
    const waitingDrawer = await until('waiting thread drawer',getThreadDrawer);
    const workingSelector = '[role="status"][aria-label="Avery is working"]';
    const indicator = await until('working indicator',()=>waitingDrawer.querySelector(workingSelector));
    const gear = indicator.querySelector('.bp-thread-working');
    const responder = indicator.querySelector('strong');
    expect(responder?.textContent==='Avery' && responder.getBoundingClientRect().width>0,'the working reply names the responder visibly');
    expect(gear && gear.querySelector('svg') && gear.getBoundingClientRect().width>0 && !indicator.querySelector('.bp-thread-typing'),
      'a running message shows a working icon and not the waiting dots');
    if (!window.matchMedia('(prefers-reduced-motion: reduce)').matches) {
      expect(getComputedStyle(gear!.querySelector('svg')!).animationName==='bp-thread-working-turn','the working icon turns');
    }
    const reply = waitingDrawer.querySelector<HTMLTextAreaElement>('textarea')!;
    Object.getOwnPropertyDescriptor(HTMLTextAreaElement.prototype,'value')!.set!.call(reply,'Clarify only this request');
    reply.dispatchEvent(new Event('input',{bubbles:true}));
    expect(waitingDrawer.textContent?.includes('Enter sends · Shift+Enter adds a line'),'the composer explains Enter and Shift+Enter');
    reply.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',shiftKey:true,bubbles:true,cancelable:true}));
    await new Promise(resolve=>setTimeout(resolve,150));
    expect(reply.value==='Clarify only this request' && !waitingDrawer.textContent?.includes('Clarification received'),'Shift+Enter does not send the message');
    const scrolls: ScrollIntoViewOptions[] = [];
    const nativeScroll = Element.prototype.scrollIntoView;
    Element.prototype.scrollIntoView = function(options?: boolean | ScrollIntoViewOptions) {
      if (typeof options === 'object') scrolls.push(options);
      return nativeScroll.call(this, options as ScrollIntoViewOptions);
    };
    reply.dispatchEvent(new KeyboardEvent('keydown',{key:'Enter',bubbles:true,cancelable:true}));
    await until('in-thread reply',()=>waitingDrawer.textContent?.includes('Clarification received'));
    Element.prototype.scrollIntoView = nativeScroll;
    const reducedMotion = window.matchMedia('(prefers-reduced-motion: reduce)').matches;
    expect(scrolls.some(options=>options.block==='end' && options.behavior===(reducedMotion ? 'auto' : 'smooth')),
      'the thread glides to the new reply instead of jumping');
    expect(!waitingDrawer.querySelector(workingSelector),'the indicator disappears when the response arrives');
    expect([...waitingDrawer.querySelectorAll('.bp-thread-meta strong')].map(name=>name.textContent).join(',')==='Morgan Lee,Riley Chen,Avery,Avery','messages and replies appear in send order with their own authors');
    waitingDrawer.dispatchEvent(new MouseEvent('click',{bubbles:true,clientX:1,clientY:10}));
    await expectDrawerClosed(waitingDrawer,'backdrop closes the thread drawer');
    threadButton('Queued request')!.click();
    const queuedDrawer = await until('queued thread drawer',getThreadDrawer);
    const queued = await until('waiting indicator',()=>queuedDrawer.querySelector('[role="status"][aria-label="Avery is waiting to start"]'));
    expect(queued.querySelectorAll('.bp-thread-typing[aria-hidden="true"] > span').length===3 && !queued.querySelector('.bp-thread-working'),
      'a queued message shows the waiting dots and not the working icon');
    queuedDrawer.dispatchEvent(new Event('cancel',{cancelable:true}));
    await expectDrawerClosed(queuedDrawer,'the queued thread drawer closes');
    threadButton('Long answer request')!.click();
    const longDrawer = await until('long answer drawer',getThreadDrawer);
    const folded = await until('folded details',()=>longDrawer.querySelector<HTMLDetailsElement>('.bp-thread-message details.bp-thread-details'));
    const chatText = folded.closest('.bp-thread-message')!.textContent ?? '';
    expect(!folded.open && chatText.includes('two decisions need you') && folded.textContent?.includes('Scenario S-30') && folded.querySelector('summary')?.textContent?.startsWith('Details'),
      'a long bot message shows its lead in the chat and keeps the working detail folded');
    longDrawer.dispatchEvent(new Event('cancel',{cancelable:true}));
    await expectDrawerClosed(longDrawer,'the long answer drawer closes');
    waiting.click();
    const reopenedThread = await until('reopened thread drawer',getThreadDrawer);
    await until('reopened thread',()=>reopenedThread.textContent?.includes('Clarify only this request'));
    reopenedThread.querySelector<HTMLButtonElement>('[aria-label="Close thread"]')!.click();
    await expectDrawerClosed(reopenedThread,'close button closes the thread drawer');
    const reviewThreadButton = await until('reviewed thread',()=>threadButton('Second independent request'));
    reviewThreadButton.click();
    const reviewDrawer = await until('scored thread response',()=>{
      const drawer = getThreadDrawer();
      return drawer?.textContent?.includes('Confidence 7/10') ? drawer : undefined;
    });
    const reviewCard = reviewDrawer.querySelector('[aria-label="Stage reviews"]');
    expect(reviewDrawer.textContent?.includes('To Team Lead') && reviewDrawer.textContent?.includes('The brief omits empty export behavior.') &&
      reviewDrawer.textContent?.includes('The assessment was refused.') && reviewDrawer.textContent?.includes('The PM assistant could not answer the request.') &&
      reviewDrawer.querySelector('details pre')?.textContent?.includes('"score": 7'), 'typed entries show confidence, payloads, recipients and system notices');
    expect(reviewCard?.textContent?.includes('Awaiting PM') && reviewCard.textContent.includes('Export acceptance case') && reviewCard.querySelector('form textarea'),
      'the stage card shows the waiting role, dependent work, and user decision input');
    expect(reviewCard?.querySelector('details summary')?.textContent === 'Brief revision 1' && reviewCard.textContent?.includes('Only matching records appear'),
      'the review card shows the versioned brief and its acceptance cases');
    const confidence = reviewDrawer.querySelector('.bp-thread-confidence');
    expect(confidence && !confidence.closest('.bp-thread-message') && confidence.textContent?.includes('Confidence 7/10') &&
      parseFloat(getComputedStyle(confidence).fontSize) < parseFloat(getComputedStyle(reviewDrawer.querySelector('.bp-thread-message')!).fontSize),
      'confidence is a small system label outside the message bubble');
    expect(reviewCard?.textContent?.includes('case-derivation 2.1.0') && reviewCard.textContent.includes('Evidence abc123def456') &&
      reviewCard.textContent.includes('Export respects filters') && reviewCard.textContent.includes('Review slices') &&
      reviewCard.textContent.includes('Upgrade csv-writer') && reviewCard.textContent.includes('Approve upgrade'),
      'the review card shows method evidence, area-tagged items, slices and the pending upgrade');
    reviewDrawer.querySelector<HTMLButtonElement>('[aria-label="Close thread"]')!.click();
    await expectDrawerClosed(reviewDrawer,'the reviewed thread drawer closes');
    waiting.click();
    await until('thread is open before revoking access',()=>getThreadDrawer()?.open);
    threadAccess=false;
    await until('revoked thread hidden',()=>threadHost.textContent?.includes('Team Lead threads are unavailable.'));
    expect(!getThreadDrawer() && !threadHost.textContent?.includes('Clarification received'),'access loss clears thread content');
    threadRoot.unmount();
    document.body.dataset.testResult='PASS';
  } catch (error) {
    document.body.dataset.testResult='FAIL';
    document.body.dataset.testMissing=error instanceof Error ? error.message : String(error);
  }
}
