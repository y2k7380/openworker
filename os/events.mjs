import { createHash, randomUUID } from 'node:crypto';
import { link, mkdir, writeFile, rename, readdir, readFile, unlink } from 'node:fs/promises';
import { join } from 'node:path';
import { performance } from 'node:perf_hooks';
const types=new Set(['task.queued','task.running','task.checkpoint','task.completed','task.needs_review','tool.proposed','tool.awaiting_approval','tool.approved','tool.running','tool.executed','tool.needs_review','approval.decision','download.detected','download.moved','download.restored','session.ingested','wiki.updated','node.observed']);
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function makeEvent(type,{taskId,source,entityId,phase,decision}={}){
  if(!types.has(type)||typeof source!=='string'||!/^[a-z][a-z0-9.-]{0,63}$/.test(source)||!idPattern.test(taskId||''))throw Error('Invalid event identity');
  if(entityId!==undefined&&!idPattern.test(entityId))throw Error('Invalid entity ID');
  if(phase!==undefined&&!/^[a-z][a-z0-9_.-]{0,63}$/.test(phase))throw Error('Invalid phase');
  if(decision!==undefined&&!['auto','manual','deny'].includes(decision))throw Error('Invalid decision');
  const timeUs=Math.trunc((performance.timeOrigin+performance.now())*1000);
  return {version:1,id:randomUUID(),at:new Date(Math.floor(timeUs/1000)).toISOString(),timeUs,type,taskId,source,...(entityId?{entityId}:{}),...(phase?{phase}:{}),...(decision?{decision}:{})};
}
// One immutable file per event. Readers never see partially written JSON.
// Metadata only: no prompt, command, secrets, path, file content or tool arguments.
export async function emit(root,type,data){
  const event=makeEvent(type,data),dir=join(root,'events');
  await mkdir(dir,{recursive:true,mode:0o700});
  const dest=join(dir,event.id+'.json'),temp=dest+'.tmp';
  await writeFile(temp,JSON.stringify(event)+'\n',{flag:'wx',mode:0o600});
  await rename(temp,dest);
  return event;
}
export async function readEvents(root){
  const dir=join(root,'events');
  let names;try{names=await readdir(dir);}catch(e){if(e.code==='ENOENT')return [];throw e;}
  const events=await Promise.all(names.filter(n=>idPattern.test(n.slice(0,-5))&&n.endsWith('.json')).map(async n=>JSON.parse(await readFile(join(dir,n),'utf8'))));
  return events.sort((a,b)=>(a.timeUs??Date.parse(a.at)*1000)-(b.timeUs??Date.parse(b.at)*1000)||a.id.localeCompare(b.id));
}
// A committed operation can publish again after a crash without duplicating its event.
export async function emitOnce(root,type,data,operation){
  const event=makeEvent(type,data), dir=join(root,'events');
  const hex=createHash('sha256').update(JSON.stringify([type,data.taskId,data.source,operation])).digest('hex');
  event.id=[hex.slice(0,8),hex.slice(8,12),hex.slice(12,16),hex.slice(16,20),hex.slice(20,32)].join('-');
  await mkdir(dir,{recursive:true,mode:0o700});
  const dest=join(dir,event.id+'.json'),temp=dest+'.'+randomUUID()+'.tmp';
  await writeFile(temp,JSON.stringify(event)+'\n',{flag:'wx',mode:0o600});
  try{
    try{await link(temp,dest);}catch(e){if(e.code!=='EEXIST')throw e;return JSON.parse(await readFile(dest,'utf8'));}
    return event;
  }finally{await unlink(temp);}
}
