import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash,randomUUID } from 'node:crypto';
import { copyFile,mkdtemp,rm,writeFile } from 'node:fs/promises';
import { execFile,spawn } from 'node:child_process';
import { createInterface } from 'node:readline';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { distribute } from '../nodes.mjs';
import { privateDir,saveJSON } from '../records.mjs';
import { certificateIssuer } from './certificates.mjs';

const image='node@sha256:be979e5523c76fa4d5ca4ebd3099078f220aa47ec39c48ad5b5df9314debd6eb';
const docker=async(...args)=>(await promisify(execFile)('docker',args,{windowsHide:true,timeout:180000})).stdout.trim();
test('controller routes to two TLS Linux containers and recovers after loss of a node', {timeout:240000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'ow-net-')),ids=[];
  t.after(async()=>{
    try{for(const id of ids)await docker('rm','-f',id);}
    finally{await rm(root,{recursive:true,force:true});}
  });
  const issue=await certificateIssuer(root),controller=await issue('controller');
  const input=join(root,'input.txt'),data='network qualification';
  await writeFile(input,data);
  const digest=createHash('sha256').update(data).digest('hex');
  const nodes=[];
  for(const zone of ['local','cloud']){
    const id=randomUUID(),cred=await issue(zone),dir=await privateDir(root,zone);
    for(const [name,file] of Object.entries({cert:cred.cert,key:cred.key,ca:cred.ca}))await copyFile(file,join(dir,name));
    await saveJSON(join(dir,'config.json'),{id,cert:'/keys/cert',key:'/keys/key',ca:'/keys/ca',controllerFingerprint:controller.fingerprint,host:'0.0.0.0',port:8443});
    const source=fileURLToPath(new URL('../',import.meta.url));
    const state=await privateDir(root,zone+'-state');
    const owner=process.getuid?String(process.getuid())+':'+process.getgid():'1000:1000';
    const cid=await docker('run','--detach','--publish','127.0.0.1::8443','--user',owner,'--cap-drop','ALL','--security-opt','no-new-privileges','--mount','type=bind,src='+source+',dst=/app,readonly','--mount','type=bind,src='+dir+',dst=/keys,readonly','--mount','type=bind,src='+state+',dst=/state','-e','OPENWORKER_OS_HOME=/state',image,'node','/app/nodes.mjs','serve','/keys/config.json');
    ids.push(cid);
    const log=spawn('docker',['logs','-f',cid],{stdio:['ignore','pipe','ignore'],windowsHide:true,signal:AbortSignal.timeout(30000)});
    const lines=createInterface({input:log.stdout});
    try{
      let started=false;
      for await(const line of lines){if(JSON.parse(line).port===8443){started=true;break;}}
      if(!started)throw Error('Node exited before readiness: '+(await promisify(execFile)('docker',['logs',cid])).stderr);
    }finally{lines.close();log.kill();}
    const mapping=await docker('port',cid,'8443/tcp');
    assert.match(mapping,/^127\.0\.0\.1:\d+$/);
    nodes.push({id,zone,url:'https://'+mapping,fingerprint:cred.fingerprint,enabled:true});
  }
  const rootTasks=await privateDir(root,'tasks');
  async function task(cloudOk){const id=randomUUID();await saveJSON(join(rootTasks,id+'.json'),{id,cloudOk});return id;}
  const cfg={...controller,nodes},localId=await task(false);
  const run=(id,approved=false)=>distribute(root,cfg,id,input,digest,approved);
  const first=await run(localId);assert.equal(first.node,nodes[0].id);
  await docker('stop',ids[0]);
  await assert.rejects(run(localId,true),/eligible/);
  const cloudId=await task(true);
  await assert.rejects(run(cloudId),/eligible/);
  const second=await run(cloudId,true);assert.equal(second.node,nodes[1].id);
  assert.equal(second.words,2);
  await docker('start',ids[0]);
  nodes[0].url='https://'+await docker('port',ids[0],'8443/tcp');
  // The first resource lookup is the readiness check after a container restart.
  const until=Date.now()+10000;
  for(;;){
    try{assert.deepEqual(await run(localId),first);break;}
    catch(e){if(!/eligible/.test(e.message)||Date.now()>=until)throw e;}
  }
});
