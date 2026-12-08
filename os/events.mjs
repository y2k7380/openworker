import { randomUUID } from 'node:crypto';
import { mkdir, writeFile, rename, readdir, readFile } from 'node:fs/promises';
import { join } from 'node:path';
const types=new Set(['task.queued','task.running','task.checkpoint','task.completed','task.needs_review','tool.proposed','tool.awaiting_approval','tool.approved','tool.running','tool.executed','tool.needs_review','approval.decision','download.detected','download.moved','download.restored','session.ingested','wiki.updated','node.observed']);
const idPattern=/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i;
export function makeEvent(type,{taskId,source,entityId,phase,decision}={}){
  if(!types.has(type)||typeof source!=='string'||!/^[a-z][a-z0-9.-]{0,63}$/.test(source)||!idPattern.test(taskId||''))throw Error('Invalid event identity');
  if(entityId!==undefined&&!idPattern.test(entityId))throw Error('Invalid entity ID');
  if(phase!==undefined&&!/^[a-z][a-z0-9_.-]{0,63}$/.test(phase))throw Error('Invalid phase');
  if(decision!==undefined&&!['auto','manual','deny'].includes(decision))throw Error('Invalid decision');
  return {version:1,id:randomUUID(),at:new Date().toISOString(),type,taskId,source,...(entityId?{entityId}:{}),...(phase?{phase}:{}),...(decision?{decision}:{})};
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
  return events.sort((a,b)=>a.at.localeCompare(b.at)||a.id.localeCompare(b.id));
}
