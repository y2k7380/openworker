import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp,rm,stat,writeFile } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { initializeStorage } from './storage.mjs';

test('provision a new owner-only state root and refuse existing directories',async t=>{
  const temp=await mkdtemp(join(tmpdir(),'ow-storage-'));
  t.after(()=>rm(temp,{recursive:true,force:true}));
  const dir=join(temp,'private');
  assert.equal((await initializeStorage(dir)).access,'owner');
  await writeFile(join(dir,'fixture'),'ok',{mode:0o600});
  if(process.platform!=='win32')assert.equal((await stat(dir)).mode&0o777,0o700);
  await assert.rejects(initializeStorage(dir),{code:'EEXIST'});
});
