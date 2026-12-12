import React, { useState } from 'react';
import { createRoot } from 'react-dom/client';
import { QueryClient, QueryClientProvider } from '@tanstack/react-query';
import '/src/components/channels/project-theme.css';
import { ProjectWorkflowRecovery } from '/src/components/channels/business-projects';
import { CreateProjectDialog } from '/src/components/channels/project-navigation';
let calls=0, requested=false;
// Project creation: record each attempt, create once per idempotency key, and lose the first response.
const created=new Map<string,{id:string;name:string;state:string;teamLeadChannelId:string}>();
let createPosts=0;
const openedProjects:string[]=[];
let cancelled=0;
window.fetch=async (input,init)=>{
  const path=String(input);
  if(new URL(path,window.location.href).pathname==='/api/products' && init?.method==='POST'){
    createPosts++;
    const key=(init.headers as Record<string,string>)['idempotency-key'];
    if(!created.has(key)) created.set(key,{id:`created-${created.size+1}`,name:JSON.parse(String(init.body)).name,state:'Operational',teamLeadChannelId:`chan-${created.size+1}`});
    if(createPosts===1) throw new TypeError('Failed to fetch');
    return Response.json({project:created.get(key)},{status:201});
  }
  if(path.endsWith('/status')) return Response.json({state: ++calls===1?'running':'uncertain',reasonCode:'release-target-unavailable'});
  if(path.endsWith('/reconcile') && init?.method==='POST'){requested=true; return Response.json({accepted:true});}
  return new Response('Not found',{status:404});
};
// The modal dialog makes the rest of the page inert, so it opens only after workflow recovery was exercised.
let startCreation=()=>{};
function Probe(){
  const [enabled,setEnabled]=useState(false);
  startCreation=()=>setEnabled(true);
  const [session,setSession]=useState(1);
  const [done,setDone]=useState(false);
  return <>{enabled && !done && <CreateProjectDialog key={session} onCancel={()=>{cancelled++; setSession(value=>value+1);}} onCreated={project=>{openedProjects.push(project.teamLeadChannelId ?? ''); setDone(true);}} />}</>;
}
createRoot(document.getElementById('root')!).render(<QueryClientProvider client={new QueryClient({defaultOptions:{queries:{retry:false}}})}><ProjectWorkflowRecovery projectId="project" workItemId="work" runId="run" /><Probe /></QueryClientProvider>);

const sleep=(ms:number)=>new Promise(resolve=>setTimeout(resolve,ms));
async function until<T>(label:string,probe:()=>T|null|undefined|false,ms=4000):Promise<T>{
  const end=Date.now()+ms;
  for(;;){ const value=probe(); if(value) return value; if(Date.now()>end) throw new Error(`Timed out: ${label}`); await sleep(50); }
}
function type(input:HTMLInputElement,value:string){
  Object.getOwnPropertyDescriptor(HTMLInputElement.prototype,'value')!.set!.call(input,value);
  input.dispatchEvent(new Event('input',{bubbles:true}));
}
const dialogInput=()=>document.querySelector('dialog[open] input') as HTMLInputElement|null;
let creationRecovered=false;
let creationFailure='';
async function exerciseCreation(){
  // Cancelling before submission creates nothing and shows a fresh form
  const first=await until('first create dialog',dialogInput);
  type(first,'Abandoned project');
  (await until('cancel button',()=>[...document.querySelectorAll('dialog[open] button')].find(b=>b.textContent==='Cancel') as HTMLButtonElement|undefined)).click();
  await until('dialog replaced after cancel',()=>cancelled===1 && dialogInput()?.value==='');
  if(createPosts!==0) throw new Error('Cancel sent a creation request');
  // The first response is lost; the input survives and a retry reuses the same key
  const input=await until('second create dialog',dialogInput);
  type(input,'Recovered project');
  (input.closest('form') as HTMLFormElement).requestSubmit();
  await until('lost-response message',()=>document.querySelector('dialog[open] [role="alert"]')?.textContent?.includes('will not create a second project'));
  if(dialogInput()?.value!=='Recovered project') throw new Error('Input was not preserved after the failed attempt');
  (dialogInput()!.closest('form') as HTMLFormElement).requestSubmit();
  await until('project opened',()=>openedProjects.length===1);
  if(createPosts!==2 || created.size!==1 || openedProjects[0]!=='chan-1') throw new Error(`Unexpected creation state: posts ${createPosts}, projects ${created.size}, opened ${openedProjects.join(',')}`);
  creationRecovered=true;
}
let creationStarted=false;

let sawRunning=false; const deadline=Date.now()+10000;
const interval=setInterval(()=>{
  const button=[...document.querySelectorAll('button')].find(b=>b.textContent==='Check and recover interrupted work') as HTMLButtonElement | undefined;
  if(calls===1 && !button) sawRunning=true;
  if(button && !requested) button.click();
  if(requested && !creationStarted){ creationStarted=true; startCreation(); void exerciseCreation().catch(error=>{ creationFailure=error instanceof Error ? error.message : String(error); }); }
  if(sawRunning && requested && creationRecovered && document.body.textContent?.includes('Recovery requested.') && document.body.textContent?.includes('The staging target is not configured.')) {document.body.dataset.testResult='PASS';clearInterval(interval);}
  else if(Date.now()>deadline || creationFailure){document.body.dataset.testResult='FAIL';document.body.dataset.testMissing=creationFailure;clearInterval(interval);}
},100);
