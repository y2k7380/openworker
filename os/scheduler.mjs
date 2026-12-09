#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile, appendFile, unlink } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { homedir, hostname, platform, arch, totalmem, freemem, availableParallelism } from 'node:os';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';
import assert from 'node:assert/strict';
import { emit } from './events.mjs';
import { claim, releaseAbandoned } from './records.mjs';

function chooseTask(records, { cloud, cloudApproved, blocked = [], now = Date.now() }) {
  const denied = new Set(blocked);
  const score = t => (Number.isInteger(t.priority) ? t.priority : 0) + Math.max(0, Math.floor((now - Date.parse(t.createdAt)) / 3600000));
  return records.filter(t => t.status === 'queued' && !denied.has(t.id) &&
    (!cloud || (cloudApproved && t.cloudOk === true)) &&
    Number.isFinite(Date.parse(t.createdAt)))
    .sort((a,b) => score(b)-score(a) || Date.parse(a.createdAt)-Date.parse(b.createdAt) || a.id.localeCompare(b.id))[0] || null;
}

function classifyEndpoint(value) {
  const u = new URL(value || 'https://api.openai.com/v1');
  if (u.username || u.password || u.search || u.hash) throw new Error('Endpoint must not include credentials, query or fragment');
  const local = ['localhost','127.0.0.1','[::1]'].includes(u.hostname);
  if (u.protocol !== 'https:' && !(local && u.protocol === 'http:')) throw new Error('Use HTTPS or loopback HTTP');
  return local ? 'loopback' : 'external';
}

const root = resolve(process.env.OPENWORKER_OS_HOME || join(homedir(), '.openworker-os'));
const tasksDir = join(root, 'tasks');
const idPattern = /^[a-f0-9]{8}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{4}-[a-f0-9]{12}$/i;
const out = x => console.log(JSON.stringify(x,null,2));
const [command='help', ...args] = process.argv.slice(2);
const audit = async (event, fields={}) => appendFile(join(root,'scheduler.jsonl'), JSON.stringify({at:new Date().toISOString(),event,...fields})+'\n',{mode:0o600});
async function snapshot() {
  const files = await readdir(tasksDir);
  const records = [];
  for (const name of files) {
    if (!name.endsWith('.json') || !idPattern.test(name.slice(0,-5))) continue;
    const t = JSON.parse(await readFile(join(tasksDir,name),'utf8'));
    if (t.id !== name.slice(0,-5)) throw new Error('Task identity mismatch: '+name);
    records.push(t);
  }
  const blocked = files.filter(n=>n.endsWith('.json.lock')).map(n=>n.slice(0,-10));
  return {records,blocked};
}
async function submit() {
  let priority=0, cloudOk=false;
  while(args[0]?.startsWith('--') && args[0]!=='--') {
    const flag=args.shift();
    if(flag==='--priority') {
      priority=Number(args.shift());
      if(!Number.isInteger(priority)||priority<0||priority>10) throw new Error('Priority must be an integer 0–10');
    } else if(flag==='--cloud-ok') cloudOk=true;
    else throw new Error('Unknown flag '+flag);
  }
  if(args[0]==='--') args.shift();
  const goal=args.join(' ').trim();
  if(!goal) throw new Error('Provide a goal');
  const task={id:randomUUID(),goal,status:'queued',priority,cloudOk,createdAt:new Date().toISOString()};
  const dest=join(tasksDir,task.id+'.json'), temp=dest+'.tmp';
  await writeFile(temp,JSON.stringify(task,null,2)+'\n',{flag:'wx',mode:0o600});
  await rename(temp,dest);
  await emit(root,'task.queued',{taskId:task.id,source:'scheduler'});
  await audit('submitted',{id:task.id,priority,cloudOk});
  out({id:task.id,status:task.status});
}
async function dispatch() {
  if(args.some(a=>a!=='--allow-cloud')) throw new Error('Unknown dispatch option');
  const endpoint=classifyEndpoint(process.env.OPENWORKER_MODEL_URL);
  const cloud=endpoint==='external', cloudApproved=args.includes('--allow-cloud');
  const lock=join(root,'scheduler.lock');
  await claim(lock);
  try {
    const {records,blocked}=await snapshot();
    const task=chooseTask(records,{cloud,cloudApproved,blocked});
    if(!task){out({status:'idle',endpoint,reason:'No eligible queued task'});return;}
    if(!process.env.OPENWORKER_MODEL||!process.env.OPENAI_API_KEY) throw new Error('Set OPENWORKER_MODEL and OPENAI_API_KEY before dispatch');
    await audit('dispatch_started',{id:task.id,endpoint});
    await emit(root,'task.checkpoint',{taskId:task.id,source:'scheduler',phase:'dispatch_started'});
    const exit=await new Promise((ok,fail)=>{
      const child=spawn(process.execPath,[fileURLToPath(new URL('./worker.mjs',import.meta.url)),'run',task.id,...(cloudApproved?['--allow-cloud']:[])],{stdio:'inherit',shell:false,env:{...process.env,OPENWORKER_OS_HOME:root}});
      child.once('error',fail);
      child.once('close',(code,signal)=>ok({code,signal}));
    });
    await audit('dispatch_exit',{id:task.id,...exit});
    await emit(root,'task.checkpoint',{taskId:task.id,source:'scheduler',phase:exit.code===0?'dispatch_finished':'dispatch_failed'});
    if(exit.code!==0) process.exitCode=1;
  } finally {await unlink(lock);}
}
function selftest(){
  const now=Date.parse('2026-12-09T00:00:00Z');
  const a={id:'a',status:'queued',priority:1,createdAt:'2026-12-08T22:00:00Z',cloudOk:false};
  const b={id:'b',status:'queued',priority:2,createdAt:'2026-12-08T23:00:00Z',cloudOk:true};
  assert.equal(chooseTask([a,b],{cloud:false,now}).id,'a');
  assert.equal(chooseTask([a,b],{cloud:true,cloudApproved:true,now}).id,'b');
  assert.equal(chooseTask([a,b],{cloud:true,cloudApproved:false,now}),null);
  assert.equal(chooseTask([a,b],{cloud:false,blocked:['a'],now}).id,'b');
  assert.equal(classifyEndpoint('http://127.0.0.1:1234/v1'),'loopback');
  assert.equal(classifyEndpoint(undefined),'external');
  assert.throws(()=>classifyEndpoint('http://example.com'));
  console.log('7 policy checks passed');
}
try {
  if(command==='selftest') selftest();
  else {
    await mkdir(tasksDir,{recursive:true,mode:0o700});
    switch(command){
      case 'submit': await submit(); break;
      case 'dispatch': await dispatch(); break;
      case 'recover-scheduler': await releaseAbandoned(join(root,'scheduler.lock'));out({status:'released'});break;
      case 'distribute': {
        const [inventory,id,file,flag,hash,cloudFlag]=args;
        if(flag!=='--approve-transfer'||(cloudFlag && cloudFlag!=='--allow-cloud')||args.length>6)throw Error('Expected inventory, task, file and exact transfer approval');
        const {distribute}=await import('./nodes.mjs');
        out(await distribute(root,JSON.parse(await readFile(inventory,'utf8')),id,file,hash,cloudFlag==='--allow-cloud'));break;
      }
      case 'queue': {const s=await snapshot();out(s.records.map(({goal,output,error,...t})=>({...t,claim:s.blocked.includes(t.id)})));break;}
      case 'recovery': {const s=await snapshot(); const files=await readdir(root);out({schedulerClaim:files.includes('scheduler.lock'),taskClaims:s.blocked,running:s.records.filter(t=>t.status==='running').map(t=>t.id),needsReview:s.records.filter(t=>t.status==='needs_review').map(t=>t.id),policy:'Inspect claims and reconcile outcomes manually; never auto-replay.'});break;}
      case 'resources': out({host:hostname(),platform:platform(),arch:arch(),logicalCPU:availableParallelism(),memoryBytes:totalmem(),availableMemoryBytes:freemem(),capabilities:['text'],remoteDispatch:false});break;
      case 'help': console.log('submit [--priority 0-10] [--cloud-ok] -- <goal> | queue | dispatch [--allow-cloud] | distribute <inventory> <task> <text-file> --approve-transfer <sha256> [--allow-cloud] | recovery | resources | selftest');break;
      default:throw new Error('Unknown command '+command);
    }
  }
}catch(e){console.error(e.message);process.exitCode=1;}
