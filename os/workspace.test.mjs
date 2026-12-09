import test from 'node:test';
import assert from 'node:assert/strict';
import { createHash, randomUUID } from 'node:crypto';
import { mkdtemp, mkdir, readFile, writeFile, rm, link, unlink, appendFile } from 'node:fs/promises';
import { createServer } from 'node:http';
import { join } from 'node:path';
import { fileURLToPath } from 'node:url';
import { tmpdir } from 'node:os';
import { receive, undo } from './downloads.mjs';
import { ingest, wiki, verifySource, conflicts, infer, projectWiki } from './knowledge.mjs';
import { readEvents } from './events.mjs';
import { loadJSON, saveJSON } from './records.mjs';

const hash=data=>createHash('sha256').update(data).digest('hex');
async function setup(t){
  const root=await mkdtemp(join(tmpdir(),'ow-workspace-'));
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4}));
  return root;
}
test('download references, incomplete files, duplicate contents, undo collision and crash journal', async t=>{
  const root=await setup(t),base=join(root,'downloads-in'),project=join(root,'project');
  await mkdir(base);await mkdir(project);
  const data=Buffer.from('%PDF-1.4\nfixture');
  const receipt=(name)=>({name,id:randomUUID(),complete:true,references:[],sha256:hash(data)});
  const a=receipt('file.pdf'), original=join(base,a.name);
  await writeFile(original,data);
  await assert.rejects(receive(root,base,{...a,name:'x.crdownload'}));
  await assert.rejects(receive(root,base,{...a,complete:false}));
  await assert.rejects(receive(root,base,{...a,sha256:'0'.repeat(64)}));
  await writeFile(join(project,'refs.md'),'Link: file.pdf');
  assert.equal((await receive(root,base,{...a,id:randomUUID()},project)).state,'held');
  await writeFile(join(project,'refs.md'),'no links');
  assert.equal((await receive(root,base,a,project)).category,'Documents');
  const b=receipt('duplicate.pdf');await writeFile(join(base,b.name),data);
  assert.equal((await receive(root,base,b,project)).state,'held');
  await writeFile(original,'occupied');
  await assert.rejects(undo(root,a.id));
  assert.equal(await readFile(original,'utf8'),'occupied');
  await unlink(original);
  assert.equal((await undo(root,a.id)).state,'restored');
  assert.deepEqual(await readFile(original),data);
  assert.equal((await receive(root,base,a,project)).state,'restored');
  const path=join(root,'downloads',a.id+'.json'), journal=await loadJSON(path);
  await saveJSON(path,{...journal,state:'moving'});
  await link(original,join(base,'Documents',a.name));
  assert.equal((await receive(root,base,a,project)).state,'moved');
  assert.equal((await undo(root,a.id)).state,'restored');
});
test('two agent exports produce cited versions, detect conflicts and withhold raw secrets',async t=>{
  const root=await setup(t), taskId=randomUUID(), repo=fileURLToPath(new URL('../',import.meta.url));
  const codex=join(root,'codex.jsonl'), claude=join(root,'claude.jsonl');
  const secret='secret-example@example.invalid';
  const rows=[
    {type:'event_msg',payload:{type:'user_message',message:secret}},
    {type:'response_item',payload:{type:'function_call',name:'exec_command',arguments:JSON.stringify({cmd:'git status '+secret})}},
    {type:'response_item',payload:{type:'custom_tool_call',name:'apply_patch',input:'*** Update File: os/KERNEL.md\n+'+secret}},
    {type:'event_msg',payload:{type:'exec_command_end',exit_code:0,aggregated_output:'3 passed '+secret}}
  ];
  await writeFile(codex,rows.map(x=>JSON.stringify(x)).join('\n')+'\n');
  await writeFile(claude,JSON.stringify({type:'assistant',message:{content:[{type:'tool_use',name:'Edit',input:{file_path:join(repo,'os','KERNEL.md'),new_string:secret}}]}})+'\n');
  const a={repo,taskId,provider:'codex',session:randomUUID(),file:codex};
  const b={repo,taskId,provider:'claude',session:randomUUID(),file:claude};
  const receipt=await ingest(root,a);assert.equal((await ingest(root,a)).version,receipt.version);
  await ingest(root,b);
  const [page]=await wiki(root,a.session);
  assert.equal(page.facts.length,4);
  assert.equal(page.facts.at(-1).tests.count,3);
  assert.equal(page.treeSources[0].path,'os/KERNEL.md');
  for(const f of page.facts)assert.equal(await verifySource(codex,f.source),true);
  assert.deepEqual((await conflicts(root))[0].files,['os/KERNEL.md']);
  await appendFile(claude,JSON.stringify({type:'result',is_error:false})+'\n');
  await ingest(root,b);
  assert.deepEqual(await conflicts(root),[]);
  let item={facts:[0,3],label:'decision',summary:'The session recorded an instruction and three passing tests.',invented:secret};
  const server=createServer((req,res)=>{req.resume();res.end(JSON.stringify({response:JSON.stringify({items:[item]})}));});
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  try {const classifications=await infer(root,receipt.version,'fixture','http://127.0.0.1:'+server.address().port);
    assert.equal(classifications[0].label,'decision');assert.deepEqual(classifications[0].source,page.facts[0].source);
    const article=await projectWiki(root,receipt.project);
    assert.ok(article.includes(item.summary));assert.ok(article.includes(page.facts[3].source.sha256));
    const latest=(await wiki(root,a.session))[0].version;
    item={...item,summary:secret};
    await assert.rejects(infer(root,latest,'fixture','http://127.0.0.1:'+server.address().port),/Sensitive/);
    item={...item,facts:[9999]};
    await assert.rejects(infer(root,latest,'fixture','http://127.0.0.1:'+server.address().port),/citations/);
  }finally{server.closeAllConnections();await new Promise(ok=>server.close(ok));}
  assert.equal((await wiki(root,'',true)).length,4);
  assert.equal((await wiki(root,secret)).length,0);
  const db=await readFile(join(root,'knowledge','index.sqlite'));assert.ok(!db.includes(Buffer.from(secret)));
  assert.ok(!(await readEvents(root)).some(e=>JSON.stringify(e).includes(secret)));
  await writeFile(codex,'{}\n');
  assert.equal(await verifySource(codex,page.facts[0].source),false);
  await assert.rejects(ingest(root,a),/No supported session events in 1 input rows/);
  assert.equal((await wiki(root,'',true)).length,4);
});
