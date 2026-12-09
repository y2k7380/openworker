import test from 'node:test';
import assert from 'node:assert/strict';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { mkdtemp, mkdir, readFile, writeFile, appendFile, rm } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { fileURLToPath } from 'node:url';
import { createHash } from 'node:crypto';

test('native Blender renders the reviewed input and rejects a changed scene', {timeout:120000},async t=>{
  const blender=process.env.OWOS_BLENDER;
  assert.ok(blender,'Set OWOS_BLENDER to the trusted native executable');
  const root=await mkdtemp(join(tmpdir(),'ow-blender-')), work=join(root,'work'), scene=join(work,'scene.blend');
  t.after(()=>rm(root,{recursive:true,force:true,maxRetries:4}));
  await mkdir(work);
  const exec=promisify(execFile), env={...process.env,OPENWORKER_OS_HOME:join(root,'state')};
  const setup=[
    'import bpy,sys','s=bpy.context.scene',"s.render.engine='CYCLES'","s.cycles.device='CPU'","s.cycles.samples=1",
    's.cycles.use_denoising=False','s.render.resolution_x=64','s.render.resolution_y=48','s.render.resolution_percentage=100',
    'bpy.ops.wm.save_as_mainfile(filepath=sys.argv[-1])'
  ].join('\n');
  await exec(blender,['--background','--factory-startup','--disable-autoexec','--python-exit-code','1','--python-expr',setup,'--',scene],{env,windowsHide:true});
  const cli=async(name,...args)=>(await exec(process.execPath,[fileURLToPath(new URL('../'+name+'.mjs',import.meta.url)),...args],{env,windowsHide:true})).stdout.trim();
  const task=await cli('worker','submit','Render the qualification frame'),action=join(root,'action.json');
  await writeFile(action,JSON.stringify({kind:'blender.frame',input:'scene.blend',frame:1}));
  const propose=async()=>JSON.parse(await cli('computer','propose',task,work,action));
  const approved=await propose(), run=p=>cli('computer','run',p.proposal.id,p.approvalDigest);
  let evidenceText;
  try{evidenceText=await run(approved);}catch(e){throw Error('Blender execution failed: '+(JSON.parse(e.stdout||'{}').error??e.message),{cause:e});}
  const {result}=JSON.parse(evidenceText);
  assert.equal(result.artifacts.length,1);
  const [artifact]=result.artifacts, data=await readFile(artifact.file);
  assert.equal(data.subarray(0,8).toString('hex'),'89504e470d0a1a0a');
  assert.equal(data.readUInt32BE(16),64);assert.equal(data.readUInt32BE(20),48);
  assert.equal(artifact.sha256,createHash('sha256').update(data).digest('hex'));
  t.diagnostic('Verified PNG 64x48, '+data.length+' bytes, SHA-256 '+artifact.sha256);
  const changed=await propose();await appendFile(scene,'changed');
  await assert.rejects(run(changed));
  const evidence=JSON.parse(await cli('computer','evidence',changed.proposal.id));
  assert.equal(evidence.state,'needs_review');assert.match(evidence.error,/Input changed/);
});
