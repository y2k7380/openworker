import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile, spawn } from 'node:child_process';
import { once } from 'node:events';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { createServer } from 'node:http';
import { readEvents } from './events.mjs';
import { randomUUID } from 'node:crypto';
import { runWithOSApprovals, requestKey } from './approval-broker.mjs';
import { writeRecord } from './kernel.mjs';

const exec=promisify(execFile);
async function setup(t) {
  const root=await mkdtemp(join(tmpdir(),'ow-runtime-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4}));
  const env={...process.env,OPENWORKER_OS_HOME:root,OPENWORKER_MODEL:'fixture',OPENAI_API_KEY:'synthetic-test-key'};
  const cli=async(name,...args)=>(await exec(process.execPath,[fileURLToPath(new URL(name+'.mjs',import.meta.url)),...args],{env,timeout:60000})).stdout.trim();
  return {root,env,cli};
}
test('computer proposal, broker decision, real process, evidence and concurrent claim',async t=>{
  const {root,cli}=await setup(t), task=await cli('worker','submit','A private goal');
  const work=join(root,'workspace'), file=join(root,'probe.json');
  await mkdir(work);
  await writeFile(file,JSON.stringify({kind:'terminal.probe',program:'node'}));
  const {proposal,approvalDigest}=JSON.parse(await cli('computer','propose',task,work,file));
  assert.equal(JSON.parse(await cli('computer','auto',proposal.id)).state,'awaiting_approval');
  await assert.rejects(cli('computer','run',proposal.id,'wrong'));
  const attempts=await Promise.allSettled([1,2].map(()=>cli('computer','run',proposal.id,approvalDigest)));
  assert.equal(attempts.filter(a=>a.status==='fulfilled').length,1);
  const evidence=JSON.parse(await cli('computer','evidence',proposal.id));
  assert.match(evidence.result.process.stdout,/v\d+\./);
  const events=await readEvents(root);
  assert.ok(events.every(e=>e.taskId===task));
  for(const type of ['task.queued','tool.proposed','tool.awaiting_approval','approval.decision','tool.approved','tool.running','tool.executed']) assert.ok(events.some(e=>e.type===type),type);
  assert.equal(events.filter(e=>e.type==='tool.executed').length,1);
  assert.ok(!JSON.stringify(events).includes('private goal'));
  const second=JSON.parse(await cli('computer','propose',task,work,file));
  const third=JSON.parse(await cli('computer','propose',task,work,file));
  const grant=JSON.parse(await cli('computer','grant',second.proposal.id,second.approvalDigest,'2'));
  assert.equal(JSON.parse(await cli('computer','auto',third.proposal.id)).state,'awaiting_approval');
  await cli('computer','revoke',grant.id);
  assert.equal(JSON.parse(await cli('computer','auto',second.proposal.id)).state,'awaiting_approval');
  await cli('computer','grant',second.proposal.id,second.approvalDigest,'2');
  assert.equal(JSON.parse(await cli('computer','auto',second.proposal.id)).state,'executed');
  await assert.rejects(cli('computer','auto',second.proposal.id));
});
test('SDK interruption checks the full batch and durably consumes the exact request once',async t=>{
  const {root}=await setup(t), taskId=randomUUID(), identity={taskId,adapter:'harness',agent:'test',workspace:root};
  const descriptor={adapter:'harness',tool:'lookup',risk:'read',hardFloor:false,fingerprint:'v1'};
  const approval={kind:'approval',session_id:'session-1',id:'item-1',tool:'lookup',arguments:{n:1}};
  const key=requestKey({...identity,tool:'lookup',fingerprint:'v1',args:{n:1}});
  await writeRecord(root,'os-tool-grants',{key,expiresAt:new Date(Date.now()+60000).toISOString()});
  let actions=0;
  const stream=result=>({async *[Symbol.asyncIterator](){},async result(){return result;},checkpoint(){return {};}});
  const run=(interruptions,context=identity)=>runWithOSApprovals({root,identity:context,catalog:[descriptor],input:'fixture',session:{
    async send(){return {events:()=>stream({status:'interrupted',interruptions})};},
    async respond(){actions++;},async resumeStreamed(){return stream({status:'completed'});}
  }});
  assert.equal((await run([approval,{kind:'safety'}])).result.status,'interrupted');assert.equal(actions,0);
  assert.equal((await run([approval],{...identity,taskId:randomUUID()})).result.status,'interrupted');assert.equal(actions,0);
  assert.equal((await run([approval])).result.status,'completed');assert.equal(actions,1);
  await assert.rejects(run([approval]),{code:'EEXIST'});assert.equal(actions,1);
});
test('scheduler starts published native Harness, worker recovers reviewed text without replay', {timeout:120000}, async t=>{
  const {root,env,cli}=await setup(t);
  const plan=JSON.stringify({steps:[{goal:'draft',acceptance:'clear'}]});
  const yes=JSON.stringify({pass:true,reason:'verified'});
  const replies=[plan,'one draft',yes,'first synthesis','invalid verdict','second synthesis',yes];
  const observed=[];
  const server=createServer(async(req,res)=>{
    let data=''; for await(const chunk of req) data+=chunk;
    const body=JSON.parse(data);
    observed.push({tools:body.tools??[],url:req.url});
    const answer=replies[observed.length-1]??'unexpected';
    const frame=obj=>'data: '+JSON.stringify(obj)+'\n\n';
    res.writeHead(200,{'content-type':'text/event-stream'});
    res.end(frame({type:'response.output_text.delta',delta:answer})+
      frame({type:'response.completed',response:{status:'completed',output:[{type:'message',role:'assistant',content:[{type:'output_text',text:answer}]}],usage:{input_tokens:10,output_tokens:4}}}));
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  t.after(()=>{server.closeAllConnections();return new Promise(ok=>server.close(ok));});
  env.OPENWORKER_MODEL_URL='http://127.0.0.1:'+server.address().port+'/v1';
  env.OPENWORKER_INPUT_USD_PER_MTOK='1';
  env.OPENWORKER_OUTPUT_USD_PER_MTOK='2';
  const {id}=JSON.parse(await cli('scheduler','submit','draft'));
  await assert.rejects(cli('scheduler','dispatch'));
  const interrupted=JSON.parse(await cli('worker','status',id));
  assert.equal(interrupted.status,'needs_review',interrupted.error);
  assert.equal(observed.length,5,interrupted.error);
  const completed=JSON.parse(await cli('worker','resume',id));
  assert.equal(completed.status,'completed',completed.error);
  assert.equal(completed.results[0].output,'one draft');
  assert.equal(completed.output,'second synthesis');
  assert.equal(completed.usage.inputTokens,70);
  assert.equal(completed.usage.outputTokens,28);
  assert.equal(completed.usage.estimatedUsd,126/1e6);
  assert.equal(observed.length,7);
  assert.ok(observed.every(o=>o.url==='/v1/responses' && o.tools.length===0));
  const events=await readEvents(root);
  assert.ok(events.every(e=>e.taskId===id));
  assert.ok(events.some(e=>e.source==='scheduler' && e.phase==='dispatch_failed'));
  assert.ok(events.some(e=>e.type==='task.completed'));
});
test('recover the claim of a terminated local process without stealing a live claim',async t=>{
  const {root,env,cli}=await setup(t);
  const {releaseAbandoned,loadJSON}=await import('./records.mjs');
  const owner=spawn(process.execPath,['--input-type=module','-e',
    "import {claim} from './os/records.mjs'; await claim(process.argv[1]);console.log('claimed');process.stdin.resume();",
    join(root,'scheduler.lock')],{cwd:fileURLToPath(new URL('../',import.meta.url)),env,stdio:['pipe','pipe','pipe'],windowsHide:true});
  const exited=once(owner,'exit');
  try{
    await once(owner.stdout,'data');
    assert.equal((await loadJSON(join(root,'scheduler.lock'))).pid,owner.pid);
    await assert.rejects(releaseAbandoned(join(root,'scheduler.lock')),/active/);
  }finally{owner.kill();await exited;}
  await cli('scheduler','recover-scheduler');
  assert.equal(JSON.parse(await cli('scheduler','recovery')).schedulerClaim,false);
});
