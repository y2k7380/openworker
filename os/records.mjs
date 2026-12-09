import { randomUUID } from 'node:crypto';
import { mkdir, open, readFile, rename, unlink, writeFile } from 'node:fs/promises';
import { homedir, hostname } from 'node:os';
import { dirname, join, resolve } from 'node:path';

export const osHome = () => resolve(process.env.OPENWORKER_OS_HOME || join(homedir(), '.openworker-os'));
export function uuid(value) {
  if (typeof value !== 'string' || !/^[0-9a-f]{8}(?:-[0-9a-f]{4}){3}-[0-9a-f]{12}$/i.test(value)) throw Error('Invalid ID');
  return value;
}
export const loadJSON = async file => JSON.parse(await readFile(file, 'utf8'));
export const claim = file => writeFile(file,JSON.stringify({host:hostname(),pid:process.pid}),{flag:'wx',mode:0o600});
export async function releaseAbandoned(file) {
  const gate=file+'.recovery';
  await claim(gate);
  try{
    let owner;
    try{owner=await loadJSON(file);}catch(e){if(e.code==='ENOENT')return;throw e;}
    if(owner?.host!==hostname()||!Number.isSafeInteger(owner.pid)||owner.pid<=0)throw Error('Unknown claim owner; reconcile manually');
    try{process.kill(owner.pid,0);throw Error('Owner is still active');}catch(e){if(e.code!=='ESRCH')throw e;}
    await unlink(file);
  }finally{await unlink(gate);}
}
export async function saveJSON(file, value) {
  const temporary = file + '.' + randomUUID() + '.tmp';
  await writeFile(temporary, JSON.stringify(value) + '\n', {flag:'wx', mode:0o600, flush:true});
  await rename(temporary, file);
  if(process.platform!=='win32'){
    const directory=await open(dirname(file),'r');
    try{await directory.sync();}finally{await directory.close();}
  }
}
export async function privateDir(...parts) {
  const dir = join(...parts);
  await mkdir(dir, {recursive:true, mode:0o700});
  return dir;
}
