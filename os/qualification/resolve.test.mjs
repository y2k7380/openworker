import test from 'node:test';
import assert from 'node:assert/strict';
import { randomUUID } from 'node:crypto';
import { promisify } from 'node:util';
import { execFile } from 'node:child_process';
import { mkdtemp,rm,appendFile,stat } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { verifyRender } from './resolve.mjs';
import { privateDir,saveJSON } from '../records.mjs';
import { digest } from '../computer-adapters.mjs';

test('inspect rendered media and reject changed content without queue access',async t=>{
  const root=await mkdtemp(join(tmpdir(),'ow-media-')),id=randomUUID(),dir=join(root,'computer',id);
  t.after(()=>rm(root,{recursive:true,force:true}));
  const output=await privateDir(dir,'artifacts'),file=join(output,'render.mp4');
  await promisify(execFile)(process.env.OWOS_FFMPEG,['-nostdin','-v','error','-f','lavfi','-i','color=black:s=64x48:r=2','-t','1','-c:v','mpeg4',file],{windowsHide:true});
  const record={id,kind:'resolve.render',state:'executed',result:{report:{ok:true,job:'fixture'},artifacts:[{file,bytes:(await stat(file)).size,sha256:await digest(file)}]}};
  await saveJSON(join(dir,'evidence.json'),record);
  const checked=await verifyRender(root,id,process.env.OWOS_FFPROBE);
  assert.equal(checked.artifacts[0].streams[0].width,64);assert.equal(checked.artifacts[0].streams[0].height,48);
  await appendFile(file,'changed');
  await assert.rejects(verifyRender(root,id,process.env.OWOS_FFPROBE),/differs/);
});
