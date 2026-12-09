import https from 'node:https';
import { createHash } from 'node:crypto';
import { availableParallelism, freemem } from 'node:os';
import { readFile, readdir, stat } from 'node:fs/promises';
import { isAbsolute, join } from 'node:path';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { selectNode } from './kernel.mjs';
import { emit, emitOnce } from './events.mjs';
import { osHome, privateDir, loadJSON, saveJSON, uuid } from './records.mjs';

const limit=256*1024;
const sha=data=>createHash('sha256').update(data).digest('hex');
async function body(stream,max) {
  const chunks=[];let size=0;
  for await(const part of stream){size+=part.length;if(size>max)throw Error('Payload too large');chunks.push(part);}
  return JSON.parse(Buffer.concat(chunks).toString('utf8'));
}
async function tls(config) {
  const [cert,key,ca]=await Promise.all([config.cert,config.key,config.ca].map(p=>readFile(p)));
  return {cert,key,ca,minVersion:'TLSv1.3',rejectUnauthorized:true};
}
function pin(cert,expected) {
  if(!cert?.fingerprint256 || cert.fingerprint256!==expected) throw Error('Unrecognized peer certificate');
}
export async function resources(config){
  const gpus=[];
  if(config.nvidiaSmi){
    if(!isAbsolute(config.nvidiaSmi))throw Error('Expected trusted absolute NVIDIA utility path');
    const {stdout}=await promisify(execFile)(config.nvidiaSmi,['--query-gpu=name,memory.total,memory.free','--format=csv,noheader,nounits'],{timeout:5000,windowsHide:true,maxBuffer:16384});
    for(const line of stdout.trim().split(/\r?\n/)){
      const [name,total,free]=line.split(',').map(v=>v.trim());
      if(!name||!/^\d+$/.test(total)||!/^\d+$/.test(free))throw Error('Invalid GPU inventory');
      gpus.push({name,totalMiB:Number(total),freeMiB:Number(free)});
    }
  }
  if(config.amdDrmRoot){
    if(!isAbsolute(config.amdDrmRoot))throw Error('Expected absolute DRM sysfs directory');
    for(const card of (await readdir(config.amdDrmRoot)).filter(n=>/^card\d+$/.test(n))){
      const device=join(config.amdDrmRoot,card,'device');
      const attr=async name=>(await readFile(join(device,name),'utf8')).trim();
      let vendor;
      try{vendor=await attr('vendor');}catch(e){if(e.code==='ENOENT')continue;throw e;}
      if(vendor!=='0x1002')continue;
      const [total,used]=await Promise.all(['mem_info_vram_total','mem_info_vram_used'].map(attr));
      if(!/^\d+$/.test(total)||!/^\d+$/.test(used)||!Number.isSafeInteger(Number(total))||Number(used)>Number(total))throw Error('Invalid AMD VRAM counters');
      gpus.push({name:'AMD '+card,totalMiB:Math.floor(Number(total)/1048576),freeMiB:Math.floor((Number(total)-Number(used))/1048576)});
    }
  }
  return {logicalCPU:availableParallelism(),freeMemoryBytes:freemem(),gpus,gpu:gpus.map(g=>g.name).join(', ')||null};
}
export async function startNode(root,config) {
  uuid(config.id);
  let modelUrl,busy=false;
  if(config.model){
    modelUrl=new URL('/api/generate',config.model.url);
    if(config.model.usdPerMillion!==undefined && (!Array.isArray(config.model.usdPerMillion)||config.model.usdPerMillion.length!==2||!config.model.usdPerMillion.every(p=>Number.isFinite(p)&&p>=0)))throw Error('Expected nonnegative input/output token prices');
    if(modelUrl.protocol!=='http:'||!['127.0.0.1','[::1]'].includes(modelUrl.hostname)||modelUrl.username||modelUrl.password||!config.model.name||/:cloud$/i.test(config.model.name))throw Error('Expected a local model endpoint');
  }
  const capabilities=modelUrl?['text.stats','text.generate']:['text.stats'];
  const dir=await privateDir(root,'cluster');
  const credentials=await tls(config);
  const db=new DatabaseSync(join(dir,'receipts.sqlite'));
  db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS jobs(task TEXT PRIMARY KEY, digest TEXT NOT NULL, result TEXT NOT NULL)');
  const server=https.createServer({...credentials,requestCert:true},async(req,res)=>{
    res.setHeader('content-type','application/json');
    try {
      pin(req.socket.getPeerCertificate(),config.controllerFingerprint);
      if(req.method==='GET' && req.url.startsWith('/receipts/')){
        const task=uuid(req.url.slice('/receipts/'.length));
        const row=db.prepare('SELECT result FROM jobs WHERE task=?').get(task);
        if(!row||JSON.parse(row.result).pending){res.writeHead(409);res.end('{}');return;}
        res.end(row.result);return;
      }
      if(req.url==='/resources' && req.method==='GET'){
        res.end(JSON.stringify({id:config.id,capabilities,...await resources(config),freeSlots:busy?0:1,enabled:true,seenAt:Date.now()}));return;
      }
      if(req.url!=='/jobs'||req.method!=='POST'){res.writeHead(404);res.end('{}');return;}
      const job=await body(req,limit*6+2048);
      uuid(job.taskId);
      if(!capabilities.includes(job.capability) || typeof job.text!=='string' || Buffer.byteLength(job.text)>limit || sha(job.text)!==job.digest) throw Error('Invalid job');
      db.exec('BEGIN IMMEDIATE');
      let result,generate=false;
      try{
        const cached=db.prepare('SELECT digest,result FROM jobs WHERE task=?').get(job.taskId);
        if(cached && cached.digest!==job.digest) throw Error('Task ID bound to different content');
        if(cached) {
          result=JSON.parse(cached.result);
          if(result.pending || result.capability!==job.capability)throw Error('Existing work requires reconciliation');
        }
        else {
          if(busy)throw Error('Worker busy');
          result={node:config.id,taskId:job.taskId,digest:job.digest,bytes:Buffer.byteLength(job.text),capability:job.capability};
          generate=job.capability==='text.generate';
          if(generate)result.pending=true;
          else Object.assign(result,{words:job.text.match(/\S+/gu)?.length??0,tokens:0,modelCost:0});
          db.prepare('INSERT INTO jobs VALUES(?,?,?)').run(job.taskId,job.digest,JSON.stringify(result));
        }
        db.exec('COMMIT');
      }catch(e){db.exec('ROLLBACK');throw e;}
      if(generate){
        busy=true;
        try{
          const answer=await fetch(modelUrl,{method:'POST',redirect:'error',signal:AbortSignal.timeout(120000),headers:{'content-type':'application/json'},body:JSON.stringify({model:config.model.name,prompt:job.text,stream:false,options:{num_predict:512}})});
          if(!answer.ok)throw Error('Model failed');
          const output=await answer.json();
          if(output.done!==true || typeof output.response!=='string'||!output.response.trim()||Buffer.byteLength(output.response)>32768)throw Error('Invalid model output');
          delete result.pending;
          const measured=[output.prompt_eval_count,output.eval_count].every(n=>Number.isSafeInteger(n)&&n>=0);
          Object.assign(result,{output:output.response,outputHash:sha(output.response),model:config.model.name,tokens:measured?output.eval_count+output.prompt_eval_count:null});
          if(measured && config.model.usdPerMillion){
            const [input,completion]=config.model.usdPerMillion;
            result.estimatedUsd=(output.prompt_eval_count*input+output.eval_count*completion)/1e6;
          }
          db.prepare('UPDATE jobs SET result=? WHERE task=?').run(JSON.stringify(result),job.taskId);
        }finally{busy=false;}
      }
      res.end(JSON.stringify(result));
    }catch{if(!res.headersSent)res.writeHead(400);res.end('{"error":"Request rejected"}');}
  });
  server.requestTimeout=15000;
  server.on('close',()=>db.close());
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(config.port??0,config.host??'127.0.0.1',ok);});
  return server;
}
async function request(node,path,credentials,job) {
  const url=new URL(node.url);
  if(url.protocol!=='https:'||url.username||url.password||url.search||url.hash||url.pathname!=='/') throw Error('Invalid node endpoint');
  const {checkServerIdentity}=await import('node:tls');
  return new Promise((ok,fail)=>{
    const req=https.request(new URL(path,url),{...credentials,agent:false,method:job?'POST':'GET',signal:AbortSignal.timeout(job?.capability==='text.generate'?130000:12000),
      checkServerIdentity:(host,cert)=>{
        const err=checkServerIdentity(host,cert);if(err)return err;
        try{pin(cert,node.fingerprint);}catch(e){return e;}
      },headers:{'content-type':'application/json'}},async res=>{
        try{if(res.statusCode!==200)throw Error('Node rejected request');ok(await body(res,256*1024));}
        catch(e){res.resume();fail(e);}
      });
    req.once('error',fail);req.end(job?JSON.stringify(job):undefined);
  });
}
export async function distribute(root,config,taskId,file,approval,allowCloud=false) {
  uuid(taskId);
  const task=await loadJSON(join(root,'tasks',taskId+'.json'));
  if(task.id!==taskId || !/^[a-f0-9]{64}$/.test(approval??''))throw Error('Exact transfer approval required');
  if(!(await stat(file)).isFile() || (await stat(file)).size>limit)throw Error('Expected small UTF-8 text');
  const bytes=await readFile(file), text=new TextDecoder('utf-8',{fatal:true,ignoreBOM:true}).decode(bytes);
  if(sha(bytes)!==approval || sha(text)!==approval)throw Error('Transfer content changed');
  if(!Array.isArray(config.nodes)||!config.nodes.length)throw Error('No trusted nodes');
  const credentials=await tls(config);
  const capability=config.capability??'text.stats';
  if(!['text.stats','text.generate'].includes(capability))throw Error('Unsupported remote capability');
  const dir=await privateDir(root,'cluster');
  const bindings=new DatabaseSync(join(dir,'dispatch.sqlite'));
  let previous;
  try{
    bindings.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS bindings(task TEXT PRIMARY KEY, node TEXT, fingerprint TEXT, capability TEXT, digest TEXT)');
    previous=bindings.prepare('SELECT * FROM bindings WHERE task=?').get(taskId);
  }finally{bindings.close();}
  const candidates=config.nodes.filter(n=>n.enabled===true && (n.zone==='local'||(n.zone==='cloud'&&allowCloud&&task.cloudOk===true)));
  const snapshots=await Promise.all(candidates.map(async n=>{
    try {
      const resource=await request(n,'/resources',credentials);
      // This is a fresh authenticated response. Measure its age on the controller.
      return resource.id===uuid(n.id)?{...resource,seenAt:Date.now(),config:n}:null;
    }catch{return null;}
  }));
  const minimum=config.minFreeGpuMiB??0;
  if(!Number.isSafeInteger(minimum)||minimum<0)throw Error('Invalid GPU memory requirement');
  const eligible=snapshots.filter(n=>n && (!minimum||n.gpus?.some(g=>g.freeMiB>=minimum)));
  const chosen=previous?snapshots.find(n=>n?.id===previous.node&&(n.config.fingerprint===previous.fingerprint||n.config.previousFingerprint===previous.fingerprint)):selectNode(eligible,capability);
  if(!chosen)throw Error('No authenticated eligible node');
  const oldPin=previous?.fingerprint??chosen.config.fingerprint;
  let firstDispatch=false;
  const binding=new DatabaseSync(join(dir,'dispatch.sqlite'));
  try{
    binding.exec('PRAGMA busy_timeout=5000');
    firstDispatch=binding.prepare('INSERT OR IGNORE INTO bindings VALUES(?,?,?,?,?)').run(taskId,chosen.id,chosen.config.fingerprint,capability,approval).changes===1;
    const match=binding.prepare('SELECT 1 AS ok FROM bindings WHERE task=? AND node=? AND fingerprint=? AND capability=? AND digest=?').get(taskId,chosen.id,oldPin,capability,approval);
    if(!match)throw Error('Changed dispatch rejected');
  }finally{binding.close();}
  await emit(root,'node.observed',{taskId,entityId:chosen.id,source:'scheduler',phase:'available'});
  if(firstDispatch)await emit(root,'approval.decision',{taskId,entityId:chosen.id,source:'broker',decision:'manual',phase:'transfer'});
  const result=firstDispatch
    ? await request(chosen.config,'/jobs',credentials,{taskId,capability,digest:approval,text})
    : await request(chosen.config,'/receipts/'+taskId,credentials);
  if(result.node!==chosen.id||result.taskId!==taskId||result.capability!==capability||result.digest!==approval||result.bytes!==bytes.length||result.pending)throw Error('Invalid node receipt');
  if(capability==='text.stats' && (!Number.isSafeInteger(result.words)||result.words<0))throw Error('Invalid word count');
  if(capability==='text.generate' && (typeof result.output!=='string'||sha(result.output)!==result.outputHash))throw Error('Invalid model result');
  if(oldPin!==chosen.config.fingerprint){
    const db=new DatabaseSync(join(dir,'dispatch.sqlite'));
    try{
      db.exec('PRAGMA busy_timeout=5000');
      db.prepare('UPDATE bindings SET fingerprint=? WHERE task=? AND node=? AND fingerprint=? AND digest=? AND capability=?').run(chosen.config.fingerprint,taskId,chosen.id,oldPin,approval,capability);
    }finally{db.close();}
  }
  const receipts=await privateDir(root,'node-receipts');
  await saveJSON(join(receipts,taskId+'.json'),{id:taskId,taskId,result,logicalCPU:chosen.logicalCPU,gpu:chosen.gpu,zone:chosen.config.zone});
  await emitOnce(root,'task.checkpoint',{taskId,entityId:chosen.id,source:'scheduler',phase:'remote_verified'},approval);
  return result;
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  try {
    if(process.argv[2]==='resources')console.log(JSON.stringify(await resources(await loadJSON(process.argv[3]))));
    else if(process.argv[2]!=='serve')console.log('serve|resources <trusted-node-config.json>');
    else {
      const server=await startNode(osHome(),await loadJSON(process.argv[3]));
      console.log(JSON.stringify({port:server.address().port}));
    }
  }catch(e){console.error(e.message);process.exitCode=1;}
}
