#!/usr/bin/env node
import { resolve, join } from 'node:path';
import { homedir, hostname, platform, availableParallelism, freemem } from 'node:os';
import { writeRecord, readRecords, selectNode } from './kernel.mjs';
const root=resolve(process.env.OPENWORKER_OS_HOME||join(homedir(),'.openworker-os'));
const [command,...args]=process.argv.slice(2);
const out=x=>console.log(JSON.stringify(x,null,2));
const required=(x,label)=>{if(typeof x!=='string'||!x.trim()||x.length>4000)throw Error('Invalid '+label);return x.trim();};
try {
  switch(command){
    case 'remember': {
      const cloudOk=args[0]==='--cloud-ok';
      if(cloudOk)args.shift();
      out({id:await writeRecord(root,'memory',{text:required(args.join(' '),'memory'),cloudOk})});break;
    }
    case 'memory': out(await readRecords(root,'memory'));break;
    case 'propose-tool': {
      const [name,...description]=args;
      if(!/^[a-z][a-z0-9-]{0,63}$/.test(name||''))throw Error('Invalid tool name');
      out({id:await writeRecord(root,'tool-proposals',{name,description:required(description.join(' '),'description'),status:'proposed',executable:false})});break;
    }
    case 'proposals': out(await readRecords(root,'tool-proposals'));break;
    case 'review-tool': {
      const [id,decision,...reason]=args;
      const proposals=await readRecords(root,'tool-proposals');
      if(!proposals.some(p=>p.id===id)||!['approve-design','reject'].includes(decision))throw Error('Unknown proposal or decision');
      out({id:await writeRecord(root,'tool-reviews',{proposalId:id,decision,reason:required(reason.join(' '),'reason'),executable:false})});break;
    }
    case 'tool-reviews': out(await readRecords(root,'tool-reviews'));break;
    case 'probe': {
      const node={id:hostname(),platform:platform(),enabled:true,capabilities:['text'],freeSlots:1,logicalCPU:availableParallelism(),freeMemoryBytes:freemem(),seenAt:Date.now()};
      out(node);break;
    }
    case 'route': {
      // Offline simulation only. Inventory is not authenticated; no work is sent.
      const {readFile}=await import('node:fs/promises');
      const [file,capability='text']=args;
      const nodes=JSON.parse(await readFile(required(file,'inventory path'),'utf8'));
      if(!Array.isArray(nodes))throw Error('Expected inventory array');
      out({candidate:selectNode(nodes,capability),remoteExecution:false,simulation:true});break;
    }
    default: console.log('remember [--cloud-ok] <text> | memory | propose-tool <name> <description> | proposals | review-tool <id> <approve-design|reject> <reason> | tool-reviews | probe | route <inventory.json> [capability]');
  }
}catch(e){console.error(e.message);process.exitCode=1;}
