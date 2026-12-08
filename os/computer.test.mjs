import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, writeFile, rm, symlink } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { validateAction, scopedInput, digest, executeAction } from './computer-adapters.mjs';

test('only fixed executable probes allowed',()=>{
  assert.doesNotThrow(()=>validateAction({kind:'terminal.probe',program:'node'}));
  assert.throws(()=>validateAction({kind:'terminal.probe',program:'sh'}));
  assert.throws(()=>validateAction({kind:'terminal.probe',program:'node',args:['-e','something']}));
});
test('browser action bound and HTTPS restriction',()=>{
  assert.doesNotThrow(()=>validateAction({kind:'browser.capture',url:'https://example.com',steps:[]}));
  assert.throws(()=>validateAction({kind:'browser.capture',url:'file:///etc/passwd',steps:[]}));
  assert.throws(()=>validateAction({kind:'browser.capture',url:'https://example.com',steps:[{op:'evaluate',selector:'x'}]}));
});
test('render requests require exact supported shape',()=>{
  assert.throws(()=>validateAction({kind:'blender.frame',input:'a.blend',frame:0}));
  assert.throws(()=>validateAction({kind:'resolve.render',project:'x',timeline:'y'}));
  assert.doesNotThrow(()=>validateAction({kind:'resolve.render',project:'x',timeline:'y',preset:'z'}));
});
test('workspace paths and hashes',async()=>{
  const root=await mkdtemp(join(tmpdir(),'owos-tool-'));
  try{
    const work=join(root,'work');await mkdir(work);
    const local=join(work,'a.blend');await writeFile(local,'sample');
    const outside=join(root,'secret.blend');await writeFile(outside,'secret');
    assert.equal(await digest(await scopedInput(work,'a.blend')),(await digest(local)));
    await assert.rejects(scopedInput(work,'../secret.blend'));
    if(process.platform!=='win32'){
      await symlink(outside,join(work,'link.blend'));
      await assert.rejects(scopedInput(work,'link.blend'));
    }
  }finally{await rm(root,{recursive:true,force:true});}
});
test('real subprocess: fixed node version probe',async()=>{
  const root=await mkdtemp(join(tmpdir(),'owos-probe-'));
  try{
    const result=await executeAction({kind:'terminal.probe',program:'node'},{workspace:root,output:root});
    assert.equal(result.process.code,0);
    assert.match(result.process.stdout,/v\d+\.\d+/);
  }finally{await rm(root,{recursive:true,force:true});}
});
