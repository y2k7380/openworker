import { createServer } from 'node:http';
import { createServer as createSecureServer } from 'node:https';
import { randomBytes, createHash, constants } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, realpath, stat, unlink } from 'node:fs/promises';
import { watch } from 'node:fs';
import { join, basename } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { readEvents } from './events.mjs';
import { readRecords } from './kernel.mjs';
import { digest } from './computer-adapters.mjs';
import { wiki } from './knowledge.mjs';
import { loadJSON, osHome, privateDir, saveJSON, uuid } from './records.mjs';

async function optional(file) {
  try{return await loadJSON(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
}
function deviceKey(fingerprint){
  if(typeof fingerprint!=='string'||!/^(?:[0-9a-f]{2}:){31}[0-9a-f]{2}$/i.test(fingerprint))throw Error('Expected SHA-256 certificate fingerprint');
  return fingerprint.replaceAll(':','').toLowerCase();
}
export async function grantDevice(root,fingerprint,taskId,scope){
  if(!['view','approve'].includes(scope))throw Error('Expected view or approve scope');
  const grant={taskId:uuid(taskId),scope};
  if((await loadJSON(join(root,'tasks',taskId+'.json'))).id!==taskId)throw Error('Unknown task');
  await saveJSON(join(await privateDir(root,'office-devices'),deviceKey(fingerprint)+'.json'),grant);
}
export async function revokeDevice(root,fingerprint){
  await unlink(join(root,'office-devices',deviceKey(fingerprint)+'.json'));
}
export async function startOffice(root,remote) {
  const token=randomBytes(32).toString('hex'),clients=new Set();
  const eventsDir=await privateDir(root,'events');
  let port,origin;
  if(remote){
    const url=new URL(remote.origin);
    if(url.protocol!=='https:'||url.origin!==remote.origin||!remote.host||!Number.isInteger(remote.port)||remote.port<0||remote.port>65535)throw Error('Expected explicit TLS origin and listen address');
    origin=url.origin;
  }
  const handler=async(req,res)=>{
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try {
      if(req.headers.host!==new URL(origin).host || (req.headers.origin && req.headers.origin!==origin)){
        res.writeHead(403);res.end();return;
      }
      const url=new URL(req.url,origin);
      if(!remote && req.method==='GET' && url.pathname==='/open/'+token){
        res.writeHead(303,{'Set-Cookie':'office='+token+'; HttpOnly; SameSite=Strict; Path=/','Location':'/'});res.end();return;
      }
      let grant,device;
      if(remote){
        if(!req.socket.authorized){res.writeHead(403);res.end();return;}
        device=deviceKey(req.socket.getPeerCertificate().fingerprint256);
        grant=await optional(join(root,'office-devices',device+'.json'));
        if(!grant||!['view','approve'].includes(grant.scope)||uuid(grant.taskId)!==grant.taskId){res.writeHead(403);res.end();return;}
      }else if(!req.headers.cookie?.split('; ').includes('office='+token)){res.writeHead(403);res.end();return;}
      if(req.method==='POST' && url.pathname==='/approve' && req.headers.origin===origin && req.headers['content-type']==='application/json'){
        let data='';for await(const part of req){data+=part;if(data.length>512)throw Error('Invalid request');}
        const {id,digest}=JSON.parse(data);
        if(!/^[0-9a-f]{64}$/.test(digest))throw Error('Invalid review digest');
        if(grant){
          const p=await loadJSON(join(root,'computer',uuid(id),'proposal.json'));
          const live=await optional(join(root,'office-devices',device+'.json'));
          if(live?.scope!=='approve'||live.taskId!==grant.taskId||p.taskId!==grant.taskId){res.writeHead(403);res.end();return;}
        }
        await promisify(execFile)(process.execPath,[fileURLToPath(new URL('./computer.mjs',import.meta.url)),'run',uuid(id),digest],{env:{...process.env,OPENWORKER_OS_HOME:root},windowsHide:true});
        res.writeHead(204);res.end();return;
      }
      if(req.method!=='GET'){res.writeHead(405);res.end();return;}
      if(url.pathname==='/events'){
        res.writeHead(200,{'content-type':'text/event-stream','Connection':'keep-alive'});
        const client={res,device,taskId:grant?.taskId};
        clients.add(client);res.write('data: refresh\n\n');res.on('close',()=>clients.delete(client));return;
      }
      if(url.pathname==='/snapshot'){
        const events=await readEvents(root);
        const tasks=await readRecords(root,'tasks');
        res.setHeader('content-type','application/json');
        const nodes=(await readRecords(root,'node-receipts')).map(({result,...r})=>({...r,result:{node:result.node,capability:result.capability,tokens:result.tokens,estimatedUsd:result.estimatedUsd}}));
        res.end(JSON.stringify({events:events.filter(e=>!grant||e.taskId===grant.taskId),tasks:tasks.filter(t=>!grant||t.id===grant.taskId).map(({id,status,usage})=>({id,status,usage})),nodes:nodes.filter(n=>!grant||n.taskId===grant.taskId)}));return;
      }
      if(url.pathname==='/detail'){
        const id=uuid(url.searchParams.get('id'));
        if(grant && id!==grant.taskId){res.writeHead(403);res.end();return;}
        const task=await optional(join(root,'tasks',id+'.json'));
        const events=(await readEvents(root)).filter(e=>e.taskId===id);
        const tools=[];
        for(const proposalId of new Set(events.filter(e=>e.source==='computer').map(e=>e.entityId))){
          const dir=join(root,'computer',uuid(proposalId));
          const proposal=await optional(join(dir,'proposal.json')), evidence=await optional(join(dir,'evidence.json'));
          if(proposal?.taskId!==id) continue;
          const artifacts=(evidence?.result?.artifacts??[]).map(a=>({name:basename(a.file),sha256:a.sha256,href:'/artifact/'+proposalId+'/'+encodeURIComponent(basename(a.file))}));
          const approvalDigest=createHash('sha256').update(JSON.stringify(proposal)).digest('hex');
          let claimed=true;
          try{await stat(join(dir,'approved.claim'));}catch(e){if(e.code!=='ENOENT')throw e;claimed=false;}
          tools.push({proposalId,kind:proposal.action.kind,state:evidence?.state,approval:evidence?.approval,artifacts,proposal,approvalDigest,claimed,canApprove:!grant||grant.scope==='approve'});
        }
        res.setHeader('content-type','application/json');
        const remote=await optional(join(root,'node-receipts',id+'.json'));
        res.end(JSON.stringify({goal:task?.goal,output:task?.output,remote:remote?.result,events,tools,wiki:(await wiki(root,id)).filter(p=>p.taskId===id)}));return;
      }
      if(url.pathname.startsWith('/artifact/')){
        const [, ,id,encoded,...rest]=url.pathname.split('/'),name=decodeURIComponent(encoded);
        if(rest.length || !/^[A-Za-z0-9._-]+$/.test(name)||name==='.'|| name==='..')throw Error('Invalid artifact');
        const dir=join(root,'computer',uuid(id)), file=join(dir,'artifacts',name);
        const evidence=await loadJSON(join(dir,'evidence.json'));
        if(grant && evidence.taskId!==grant.taskId){res.writeHead(403);res.end();return;}
        const record=evidence.result?.artifacts?.find(a=>a.file===file);
        if(evidence.state!=='executed'||!record||await realpath(file)!==file||(await stat(file)).size!==record.bytes||await digest(file)!==record.sha256)throw Error('Artifact verification failed');
        res.writeHead(200,{'content-type':'application/octet-stream','content-disposition':'attachment; filename="'+name+'"'});
        const {createReadStream}=await import('node:fs');
        createReadStream(file).on('error',()=>res.destroy()).pipe(res);return;
      }
      const assets=new Map([['/',['office.html','text/html']],['/office.js',['office.js','text/javascript']],['/office.css',['office.css','text/css']]]);
      if(!assets.has(url.pathname)){res.writeHead(404);res.end();return;}
      const [file,type]=assets.get(url.pathname);
      res.setHeader('content-type',type+'; charset=utf-8');
      res.end(await readFile(new URL(file,import.meta.url)));
    } catch {if(!res.headersSent)res.writeHead(400);res.end('Unavailable');}
  };
  const server=remote?createSecureServer({cert:await readFile(remote.cert),key:await readFile(remote.key),ca:await readFile(remote.ca),requestCert:true,rejectUnauthorized:true,minVersion:'TLSv1.3',secureOptions:constants.SSL_OP_NO_TICKET},handler):createServer(handler);
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(remote?.port??0,remote?.host??'127.0.0.1',ok);});
  port=server.address().port;
  if(remote?.port===0){const url=new URL(origin);url.port=String(port);origin=url.origin;}
  origin??='http://127.0.0.1:'+port;
  const watcher=watch(eventsDir,async(_,name)=>{
    if(name&&!name.endsWith('.json'))return;
    let taskId;
    if(remote && name){try{taskId=(await loadJSON(join(eventsDir,name))).taskId;}catch{return;}}
    for(const c of clients){
      if(c.taskId && taskId!==c.taskId)continue;
      if(c.device){
        try{if((await optional(join(root,'office-devices',c.device+'.json')))?.taskId!==c.taskId){c.res.end();continue;}}
        catch{c.res.end();continue;}
      }
      c.res.write('data: refresh\n\n');
    }
  });
  const devices=remote?watch(await privateDir(root,'office-devices'),(_,name)=>{
    for(const c of clients)if(!name||name===c.device+'.json')c.res.end();
  }):null;
  return {url:remote?origin+'/':origin+'/open/'+token,close:async()=>{
    watcher.close();devices?.close();for(const c of clients)c.res.end();
    await new Promise(ok=>server.close(ok));
  }};
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [cmd,...args]=process.argv.slice(2),root=osHome();
  if(cmd==='--help')console.log('office.mjs [serve-tls <config.json> | grant-device <fingerprint> <task-id> view|approve | revoke-device <fingerprint>]');
  else if(cmd==='grant-device')await grantDevice(root,...args);
  else if(cmd==='revoke-device')await revokeDevice(root,...args);
  else if(!cmd||cmd==='serve-tls'){const office=await startOffice(root,cmd?await loadJSON(args[0]):undefined);console.log(office.url);}
  else throw Error('Unknown office command');
}
