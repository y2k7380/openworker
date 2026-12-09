#!/usr/bin/env node
import { createHash, randomUUID } from 'node:crypto';
import { mkdir, readFile, realpath, writeFile, rename, stat } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { validateAction, scopedInput, digest, executeAction } from './computer-adapters.mjs';
import { parseJSON, writeRecord, readRecords } from './kernel.mjs';
import { AUTO_KINDS, decideApproval } from './approval.mjs';
import { emit } from './events.mjs';
import { runWithOSApprovals } from './approval-broker.mjs';

const root=resolve(process.env.OPENWORKER_OS_HOME||join(homedir(),'.openworker-os'));
const directory=join(root,'computer');
const [command='help',...args]=process.argv.slice(2);
const out=x=>console.log(JSON.stringify(x,null,2));
function validId(id){if(!/^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i.test(id||''))throw Error('Invalid ID');return id;}
const hash=x=>createHash('sha256').update(JSON.stringify(x)).digest('hex');
const load=async p=>JSON.parse(await readFile(p,'utf8'));
async function save(p,data){
  const tmp=p+'.'+randomUUID()+'.tmp';
  await writeFile(tmp,JSON.stringify(data,null,2)+'\n',{flag:'wx',mode:0o600});await rename(tmp,p);
}
async function task(id){
  const t=await load(join(root,'tasks',validId(id)+'.json'));
  if(t.id!==id||typeof t.goal!=='string')throw Error('Invalid task');
  return t;
}
async function propose(t,workspace,action,auto=false){
  validateAction(action);
  workspace=await realpath(workspace);
  if(!(await stat(workspace)).isDirectory())throw Error('Workspace must be a directory');
  const inputHash=action.kind==='blender.frame'?await digest(await scopedInput(workspace,action.input)):null;
  const id=randomUUID(),dir=join(directory,id);
  await mkdir(dir,{recursive:true,mode:0o700});
  const proposal={id,taskId:t.id,workspace,action,inputHash,createdAt:new Date().toISOString()};
  const approvalDigest=hash(proposal);
  await save(join(dir,'proposal.json'),proposal);
  await emit(root,'tool.proposed',{taskId:t.id,entityId:id,source:'computer'});
  if(auto){await run(id,approvalDigest,true);return;}
  await emit(root,'tool.awaiting_approval',{taskId:t.id,entityId:id,source:'computer'});
  out({proposal,approvalDigest,command:'node computer.mjs run '+id+' '+approvalDigest,warning:'Inspect exact action before approval. A run is never automatically retried.'});
}
async function plan(t,workspace,allowCloud,auto=false){
  const endpoint=new URL(process.env.OPENWORKER_MODEL_URL||'https://api.openai.com/v1');
  const external=!['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname);
  if(endpoint.username||endpoint.password||endpoint.search||endpoint.hash||(endpoint.protocol!=='https:'&&(external||endpoint.protocol!=='http:')))throw Error('Invalid model endpoint');
  if(external&&!(t.cloudOk===true&&allowCloud))throw Error('Explicit task and run cloud consent required');
  if(!process.env.OPENWORKER_MODEL||!process.env.OPENAI_API_KEY)throw Error('Set model and key');
  const {Harness}=await import('@openworkerai/harness-sdk');
  const h=await Harness.start({stateDir:join(root,'computer-planner'),sandbox:'off'});
  try{
    await h.setModelProvider({name:'OpenAI',api:'responses',baseUrl:endpoint.href,credentials:{apiKeyEnv:'OPENAI_API_KEY',storage:'memory'}});
    const agent=h.createAgent({name:'owos-computer-planner-v1',instructions:'Generate exactly one JSON action from the user goal. No tools. Never execute. Do not invent missing paths, URLs, project or preset names. If missing information return {"kind":"unsupported"}. Supported schemas: {"kind":"terminal.probe","program":"node|python|blender|ffmpeg|ffprobe"}, {"kind":"browser.capture","url":"https://...","steps":[{"op":"click","selector":"..."} or {"op":"fill","selector":"...","value":"..."}]}, {"kind":"blender.frame","input":"relative.blend","frame":1}, {"kind":"resolve.inspect"}, {"kind":"resolve.render","project":"...","timeline":"...","preset":"..."}. No secrets or authentication flows.',defaultModel:{provider:'OpenAI',name:process.env.OPENWORKER_MODEL},tools:[],planning:false,memory:false,scheduling:false});
    const session=await agent.newSession();
    const {result}=await runWithOSApprovals({session,input:t.goal,root,catalog:[],identity:{taskId:t.id,adapter:'harness',agent:'computer-planner',workspace}});
    if(result.status!=='completed')throw Error('Planner did not complete');
    await propose(t,workspace,parseJSON(result.finalOutput),auto);
  }finally{await h.shutdown();}
}
async function run(id,approvalDigest,auto=false){
  const dir=join(directory,validId(id)),p=await load(join(dir,'proposal.json'));
  if(p.id!==id||hash(p)!==approvalDigest)throw Error('Approval digest does not match exact proposal');
  validateAction(p.action);
  const identity={taskId:p.taskId,entityId:id};
  let approval={decision:'manual',reason:'Exact proposal approved by local operator'};
  if(auto){
    const grants=await readRecords(root,'approval-grants');
    const revoked=(await readRecords(root,'approval-revocations')).map(r=>r.grantId);
    approval=decideApproval(p,grants.filter(g=>g.proposalDigest===approvalDigest&&g.proposalId===id),revoked);
    if(approval.decision!=='auto'){
      await emit(root,'approval.decision',{...identity,source:'broker',decision:approval.decision});
      await emit(root,'tool.awaiting_approval',{...identity,source:'computer'});
      out({state:'awaiting_approval',proposal:p,approvalDigest,approval,command:'node computer.mjs run '+id+' '+approvalDigest});
      return;
    }
  }
  // A one-time claim is retained even after failure. No automatic replay.
  await writeFile(join(dir,'approved.claim'),JSON.stringify({approval,approvalDigest,approvedAt:new Date().toISOString()}),{flag:'wx',mode:0o600});
  await emit(root,'approval.decision',{...identity,source:'broker',decision:approval.decision});
  await emit(root,'tool.approved',{...identity,source:'computer'});
  const status={id,taskId:p.taskId,kind:p.action.kind,state:'running',startedAt:new Date().toISOString(),approvalDigest,approval};
  const evidence=join(dir,'evidence.json');
  await save(evidence,status);
  await emit(root,'tool.running',{...identity,source:'computer'});
  try{
    const output=join(dir,'artifacts');await mkdir(output,{mode:0o700});
    status.result=await executeAction(p.action,{workspace:p.workspace,output,inputHash:p.inputHash});
    status.state='executed';
  }catch(e){status.state='needs_review';status.error=String(e.message??e);process.exitCode=1;}
  status.finishedAt=new Date().toISOString();
  await save(evidence,status);
  await emit(root,'tool.'+status.state,{...identity,source:'computer'});
  out(status);
}
try{
  switch(command){
    case 'propose': if(args.length!==3)throw Error('propose <task-id> <workspace> <action.json>');await propose(await task(args[0]),args[1],await load(args[2]));break;
    case 'plan':
    case 'plan-auto': if(args.length<2||args.length>3||(args.length===3&&args[2]!=='--allow-cloud'))throw Error('plan[-auto] <task-id> <workspace> [--allow-cloud]');await plan(await task(args[0]),args[1],args[2]==='--allow-cloud',command==='plan-auto');break;
    case 'grant': {
      const [proposalId,proposalDigest,minutesArg]=args,minutes=Number(minutesArg);
      if(args.length!==3||!Number.isInteger(minutes)||minutes<1||minutes>120)throw Error('grant <proposal-id> <reviewed-digest> <1–120 minutes>');
      const p=await load(join(directory,validId(proposalId),'proposal.json'));
      validateAction(p.action);
      if(p.id!==proposalId||hash(p)!==proposalDigest||!AUTO_KINDS.includes(p.action.kind))throw Error('Proposal is ineligible or changed');
      const expiresAt=new Date(Date.now()+minutes*60000).toISOString();
      out({id:await writeRecord(root,'approval-grants',{kind:p.action.kind,workspace:p.workspace,proposalId,proposalDigest,expiresAt}),proposalId,expiresAt});break;
    }
    case 'grants': out({grants:await readRecords(root,'approval-grants'),revocations:await readRecords(root,'approval-revocations')});break;
    case 'revoke': {
      const grantId=validId(args[0]);
      if(!(await readRecords(root,'approval-grants')).some(g=>g.id===grantId))throw Error('Unknown grant');
      out({revocation:await writeRecord(root,'approval-revocations',{grantId}),grantId});break;
    }
    case 'auto': {
      if(args.length!==1)throw Error('auto <proposal-id>');
      const id=validId(args[0]),p=await load(join(directory,id,'proposal.json'));
      await run(id,hash(p),true);break;
    }
    case 'run': if(args.length!==2)throw Error('run <proposal-id> <approval-digest>');await run(args[0],args[1]);break;
    case 'show': out(await load(join(directory,validId(args[0]),'proposal.json')));break;
    case 'evidence': out(await load(join(directory,validId(args[0]),'evidence.json')));break;
    default: console.log('plan[-auto] <task-id> <workspace> [--allow-cloud] | grant <proposal-id> <reviewed-digest> <minutes> | grants | revoke <id> | auto <proposal-id> | propose <task-id> <workspace> <action.json> | show <id> | run <id> <approval-digest> | evidence <id>');
  }
}catch(e){console.error(e.message);process.exitCode=1;}
