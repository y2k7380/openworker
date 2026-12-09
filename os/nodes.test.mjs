import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { spawn } from 'node:child_process';
import { certificateIssuer } from './qualification/certificates.mjs';
import { once } from 'node:events';
import { createInterface } from 'node:readline';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { mkdtemp, rm, writeFile } from 'node:fs/promises';
import { DatabaseSync } from 'node:sqlite';
import { createServer } from 'node:http';
import { distribute, resources } from './nodes.mjs';
import { privateDir, saveJSON } from './records.mjs';

test('mutual TLS worker, exact content consent, cloud gate and durable idempotency',async t=>{
  const root=await mkdtemp(join(tmpdir(),'ow-cluster-'));
  let server;
  async function stop(proc){if(proc.exitCode!==null||proc.signalCode!==null)return;const exited=once(proc,'exit');proc.kill();await exited;}
  t.after(async()=>{
    if(server)await stop(server);
    await rm(root,{recursive:true,force:true,maxRetries:4});
  });
  const cert=await certificateIssuer(root);
  const controller=await cert('controller'), node=await cert('node');
  let modelCalls=0;
  const model=createServer(async(req,res)=>{
    let body='';for await(const chunk of req)body+=chunk;
    modelCalls++;
    const prompt=JSON.parse(body).prompt;
    res.end(JSON.stringify({done:prompt!=='fail',response:'Summary',eval_count:2,prompt_eval_count:3}));
  });
  await new Promise(ok=>model.listen(0,'127.0.0.1',ok));
  t.after(()=>{model.closeAllConnections();return new Promise(ok=>model.close(ok));});
  const nodeId=randomUUID(), nodeRoot=join(root,'device'), serverConfig={...node,id:nodeId,controllerFingerprint:controller.fingerprint,model:{name:'fixture',usdPerMillion:[1,2],url:'http://127.0.0.1:'+model.address().port}};
  const configPath=join(root,'node.json');await saveJSON(configPath,serverConfig);
  async function start(){
    server=spawn(process.execPath,[fileURLToPath(new URL('./nodes.mjs',import.meta.url)),'serve',configPath],{env:{...process.env,OPENWORKER_OS_HOME:nodeRoot},stdio:['ignore','pipe','inherit'],windowsHide:true});
    const lines=createInterface({input:server.stdout});
    try{for await(const line of lines)return 'https://127.0.0.1:'+JSON.parse(line).port;}finally{lines.close();}
    throw Error('Node exited before publishing its port');
  }
  const n={id:nodeId,url:await start(),fingerprint:node.fingerprint,zone:'local',enabled:true};
  const cfg={...controller,nodes:[n]}, id=randomUUID(), file=join(root,'input.txt');
  await privateDir(root,'tasks');await saveJSON(join(root,'tasks',id+'.json'),{id,cloudOk:false});
  await writeFile(file,'alpha beta');
  const sum=createHash('sha256').update('alpha beta').digest('hex');
  const run=(config=cfg,hash=sum)=>distribute(root,config,id,file,hash);
  await assert.rejects(run(cfg,'0'.repeat(64)),/changed/);
  await assert.rejects(run({...cfg,nodes:[{...n,zone:'cloud'}]}),/eligible/);
  await assert.rejects(run({...cfg,nodes:[{...n,fingerprint:controller.fingerprint}]}),/eligible/);
  await assert.rejects(run({...node,nodes:[n]}),/eligible/);
  const result=await run();assert.equal(result.words,2);assert.equal(result.bytes,10);
  await stop(server);
  n.url=await start();
  assert.deepEqual(await run(),result);
  const replacement=await cert('replacement');
  await stop(server);
  await saveJSON(configPath,{...serverConfig,...replacement});
  n.url=await start();
  await assert.rejects(run(),/eligible/);
  n.fingerprint=replacement.fingerprint;
  await assert.rejects(run(),/eligible/);
  n.previousFingerprint=node.fingerprint;
  assert.deepEqual(await run(),result);
  delete n.previousFingerprint;
  assert.deepEqual(await run(),result);
  await writeFile(file,'different');
  await assert.rejects(run(cfg,createHash('sha256').update('different').digest('hex')),/rejected/);
  const db=new DatabaseSync(join(nodeRoot,'cluster','receipts.sqlite'),{readOnly:true});
  try {assert.equal(db.prepare('SELECT COUNT(*) AS n FROM jobs').get().n,1);} finally {db.close();}
  for(const [input,ok] of [['summarize',true],['fail',false]]){
    const task=randomUUID();await saveJSON(join(root,'tasks',task+'.json'),{id:task,cloudOk:false});
    await writeFile(file,input);
    const generate=()=>distribute(root,{...cfg,capability:'text.generate'},task,file,createHash('sha256').update(input).digest('hex'));
    const before=modelCalls;
    if(ok){
      const receipt=await generate();assert.equal(receipt.output,'Summary');assert.equal(receipt.tokens,5);assert.equal(receipt.estimatedUsd,7/1e6);assert.deepEqual(await generate(),receipt);
      const nodeStore=new DatabaseSync(join(nodeRoot,'cluster','receipts.sqlite'));
      try{nodeStore.prepare('DELETE FROM jobs WHERE task=?').run(task);}finally{nodeStore.close();}
      await assert.rejects(generate(),/rejected/);
    }
    else{await assert.rejects(generate(),/rejected/);await assert.rejects(generate(),/rejected/);}
    assert.equal(modelCalls,before+1);
  }
});
test('AMD DRM inventory converts byte counters and rejects inconsistent telemetry',async t=>{
  const root=await mkdtemp(join(tmpdir(),'ow-drm-'));
  t.after(()=>rm(root,{recursive:true,force:true}));
  const device=await privateDir(root,'card0','device');
  await writeFile(join(device,'vendor'),'0x1002\n');
  await writeFile(join(device,'mem_info_vram_total'),'8589934592\n');
  await writeFile(join(device,'mem_info_vram_used'),'1073741824\n');
  assert.deepEqual((await resources({amdDrmRoot:root})).gpus,[{name:'AMD card0',totalMiB:8192,freeMiB:7168}]);
  await writeFile(join(device,'mem_info_vram_used'),'9999999999\n');
  await assert.rejects(resources({amdDrmRoot:root}),/counters/);
});
