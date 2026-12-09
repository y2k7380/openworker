import { createServer } from 'node:http';
import { randomBytes, createHash } from 'node:crypto';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { readFile, realpath, stat } from 'node:fs/promises';
import { watch } from 'node:fs';
import { join, basename } from 'node:path';
import { pathToFileURL, fileURLToPath } from 'node:url';
import { readEvents } from './events.mjs';
import { readRecords } from './kernel.mjs';
import { digest } from './computer-adapters.mjs';
import { wiki } from './knowledge.mjs';
import { loadJSON, osHome, privateDir, uuid } from './records.mjs';

async function optional(file) {
  try{return await loadJSON(file);}catch(e){if(e.code==='ENOENT')return null;throw e;}
}
export async function startOffice(root) {
  const token=randomBytes(32).toString('hex'),clients=new Set();
  const eventsDir=await privateDir(root,'events');
  let port;
  const server=createServer(async(req,res)=>{
    const host='127.0.0.1:'+port;
    res.setHeader('Cache-Control','no-store');
    res.setHeader('X-Content-Type-Options','nosniff');
    res.setHeader('Referrer-Policy','no-referrer');
    res.setHeader('Content-Security-Policy',"default-src 'self'; connect-src 'self'; object-src 'none'; frame-ancestors 'none'; base-uri 'none'; form-action 'none'");
    try {
      if(req.headers.host!==host || (req.headers.origin && req.headers.origin!=='http://'+host)){
        res.writeHead(403);res.end();return;
      }
      const url=new URL(req.url,'http://'+host);
      if(req.method==='GET' && url.pathname==='/open/'+token){
        res.writeHead(303,{'Set-Cookie':'office='+token+'; HttpOnly; SameSite=Strict; Path=/','Location':'/'});res.end();return;
      }
      if(!req.headers.cookie?.split('; ').includes('office='+token)){res.writeHead(403);res.end();return;}
      if(req.method==='POST' && url.pathname==='/approve' && req.headers.origin==='http://'+host && req.headers['content-type']==='application/json'){
        let data='';for await(const part of req){data+=part;if(data.length>512)throw Error('Invalid request');}
        const {id,digest}=JSON.parse(data);
        if(!/^[0-9a-f]{64}$/.test(digest))throw Error('Invalid review digest');
        await promisify(execFile)(process.execPath,[fileURLToPath(new URL('./computer.mjs',import.meta.url)),'run',uuid(id),digest],{env:{...process.env,OPENWORKER_OS_HOME:root},windowsHide:true});
        res.writeHead(204);res.end();return;
      }
      if(req.method!=='GET'){res.writeHead(405);res.end();return;}
      if(url.pathname==='/events'){
        res.writeHead(200,{'content-type':'text/event-stream','Connection':'keep-alive'});
        clients.add(res);res.write('data: refresh\n\n');res.on('close',()=>clients.delete(res));return;
      }
      if(url.pathname==='/snapshot'){
        const events=await readEvents(root);
        const tasks=await readRecords(root,'tasks');
        res.setHeader('content-type','application/json');
        const nodes=(await readRecords(root,'node-receipts')).map(({result,...r})=>({...r,result:{node:result.node,capability:result.capability,tokens:result.tokens}}));
        res.end(JSON.stringify({events,tasks:tasks.map(({id,status,usage})=>({id,status,usage})),nodes}));return;
      }
      if(url.pathname==='/detail'){
        const id=uuid(url.searchParams.get('id')), task=await optional(join(root,'tasks',id+'.json'));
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
          tools.push({proposalId,kind:proposal.action.kind,state:evidence?.state,approval:evidence?.approval,artifacts,proposal,approvalDigest,claimed});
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
  });
  const watcher=watch(eventsDir,(_,name)=>{
    if(!name||name.endsWith('.json')) for(const client of clients)client.write('data: refresh\n\n');
  });
  await new Promise((ok,fail)=>{server.once('error',fail);server.listen(0,'127.0.0.1',ok);});
  port=server.address().port;
  return {url:'http://127.0.0.1:'+port+'/open/'+token,close:async()=>{
    watcher.close();for(const c of clients)c.end();
    await new Promise(ok=>server.close(ok));
  }};
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  if(process.argv.includes('--help'))console.log('node os/office.mjs — open the printed local URL in your browser.');
  else {const office=await startOffice(osHome());console.log(office.url);}
}
