import { createHash } from 'node:crypto';
import { readRecords, writeRecord } from './kernel.mjs';

// Catalog entries are trusted host configuration, never supplied by a model.
// Exact argument grants apply only to audited read/local-output capabilities.
const eligible = new Set(['read','local-output']);
function canonical(v,depth=0){
  if(depth>20)throw Error('Argument nesting too deep');
  if(v===null||typeof v==='string'||typeof v==='boolean')return JSON.stringify(v);
  if(typeof v==='number'&&Number.isFinite(v))return JSON.stringify(v);
  if(Array.isArray(v))return '['+v.map(x=>canonical(x,depth+1)).join(',')+']';
  if(v&&typeof v==='object'&&(Object.getPrototypeOf(v)===Object.prototype||Object.getPrototypeOf(v)===null))return '{'+Object.keys(v).sort().map(k=>JSON.stringify(k)+':'+canonical(v[k],depth+1)).join(',')+'}';
  throw Error('Invalid JSON arguments');
}
export function requestKey(request){
  const {adapter,agent,workspace,tool,fingerprint,args}=request;
  if(![adapter,agent,workspace,tool,fingerprint].every(v=>typeof v==='string'&&v.length>0&&v.length<=4096))throw Error('Incomplete trusted request identity');
  if(!args||typeof args!=='object'||Array.isArray(args))throw Error('Expected argument object');
  const encoded=canonical({adapter,agent,workspace,tool,fingerprint,args});
  if(encoded.length>65536)throw Error('Arguments too large');
  return createHash('sha256').update(encoded).digest('hex');
}
export function evaluate(request,catalog,grants=[],revoked=[],now=Date.now()){
  if(!Array.isArray(catalog)||!Array.isArray(grants)||!Array.isArray(revoked))return {decision:'manual',reason:'Invalid policy'};
  const descriptor=catalog.find(x=>x.adapter===request?.adapter&&x.tool===request?.tool&&x.fingerprint===request?.fingerprint);
  if(!descriptor||!eligible.has(descriptor.risk)||descriptor.hardFloor!==false)return {decision:'manual',reason:'Unknown, sensitive or nondelegable tool'};
  let key;
  try{key=requestKey(request);}catch{return {decision:'manual',reason:'Incomplete or invalid request'};}
  const g=grants.find(g=>g&&g.key===key&&!revoked.includes(g.id)&&Number.isFinite(Date.parse(g.createdAt))&&Date.parse(g.createdAt)<=now&&Date.parse(g.expiresAt)>now&&Date.parse(g.expiresAt)-Date.parse(g.createdAt)<=120*60000);
  return g?{decision:'auto',grantId:g.id,key,reason:'Exact owner-approved tool and arguments'}:{decision:'manual',key,reason:'No matching standing grant'};
}
export async function decideAndAudit(root,request,catalog){
  const grants=await readRecords(root,'os-tool-grants');
  const revoked=(await readRecords(root,'os-tool-revocations')).map(r=>r.grantId);
  const decision=evaluate(request,catalog,grants,revoked);
  await writeRecord(root,'os-tool-audit',{adapter:request.adapter,agent:request.agent,tool:request.tool,decision});
  return decision;
}
// Public SDK approval interruption flow. Hard policy remains in the SDK.
// The host must supply an immutable identity, catalog and workspace; no model writes.
// Unknown approval requests are left pending; do not resend the original message.
export async function runWithOSApprovals({session,input,root,identity,catalog,onEvent=async()=>{}}){
  let stream=(await session.send(input)).events();
  while(true){
    for await(const event of stream)await onEvent(event);
    const result=await stream.result();
    if(result.status!=='interrupted')return {result};
    if(!result.interruptions?.length)return {result,checkpoint:stream.checkpoint()};
    for(const pending of result.interruptions){
      if(pending.kind!=='approval')return {result,checkpoint:stream.checkpoint()};
      const tool=pending.qualified_name||pending.tool;
      const descriptor=catalog.find(x=>x.adapter===identity.adapter&&x.tool===tool);
      if(!descriptor)return {result,checkpoint:stream.checkpoint()};
      const request={...identity,tool,fingerprint:descriptor.fingerprint,args:pending.arguments};
      const decision=await decideAndAudit(root,request,catalog);
      if(decision.decision!=='auto')return {result,checkpoint:stream.checkpoint(),decision};
      await session.respond(pending,{decision:'once'});
    }
    stream=await session.resumeStreamed(stream.checkpoint());
  }
}

// Owner-controlled standing permissions. Model output cannot create grants.
export const AUTO_KINDS=Object.freeze(['terminal.probe','blender.frame','resolve.inspect']);
export function decideApproval(proposal,grants,revoked=[],now=Date.now()){
  if(!proposal?.action||!AUTO_KINDS.includes(proposal.action.kind))return {decision:'manual',reason:'External interaction or project mutation requires specific approval'};
  if(proposal.action.kind==='blender.frame'&&!/^[0-9a-f]{64}$/.test(proposal.inputHash||''))return {decision:'manual',reason:'Missing input hash'};
  if(!Array.isArray(grants)||!Array.isArray(revoked))return {decision:'manual',reason:'Invalid policy records'};
  const grant=grants.find(g=>g&&typeof g.id==='string'&&!revoked.includes(g.id)&&g.kind===proposal.action.kind&&g.workspace===proposal.workspace&&Number.isFinite(Date.parse(g.expiresAt))&&Date.parse(g.expiresAt)>now&&Number.isFinite(Date.parse(g.createdAt))&&Date.parse(g.createdAt)<=now&&Date.parse(g.expiresAt)-Date.parse(g.createdAt)<=120*60000);
  return grant?{decision:'auto',grantId:grant.id,reason:'Active owner grant for exact action kind and workspace'}:{decision:'manual',reason:'No active owner grant'};
}
