#!/usr/bin/env node
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { readFile } from 'node:fs/promises';
import { requestKey, evaluate, decideAndAudit } from './approval-broker.mjs';
import { writeRecord, readRecords } from './kernel.mjs';

const root=resolve(process.env.OPENWORKER_OS_HOME||join(homedir(),'.openworker-os'));
const [command,...args]=process.argv.slice(2);
const load=async p=>JSON.parse(await readFile(p,'utf8'));
const out=x=>console.log(JSON.stringify(x,null,2));
try{
  switch(command){
    case 'inspect':{
      if(args.length!==2)throw Error('inspect <request.json> <trusted-catalog.json>');
      const req=await load(args[0]),catalog=await load(args[1]);
      out({request:req,key:requestKey(req),decision:await decideAndAudit(root,req,catalog)});break;
    }
    case 'grant':{
      if(args.length!==4)throw Error('grant <request.json> <trusted-catalog.json> <exact-key> <minutes>');
      const req=await load(args[0]),catalog=await load(args[1]),key=requestKey(req),minutes=Number(args[3]);
      if(key!==args[2]||!Number.isInteger(minutes)||minutes<1||minutes>120)throw Error('Review exact request key and choose 1–120 minutes');
      const now=Date.now(),expiresAt=new Date(now+minutes*60000).toISOString();
      if(evaluate(req,catalog,[{id:'check',key,createdAt:new Date(now).toISOString(),expiresAt}],[],now).decision!=='auto')throw Error('Tool is not eligible for standing permission');
      out({id:await writeRecord(root,'os-tool-grants',{key,expiresAt,tool:req.tool,adapter:req.adapter,agent:req.agent}),expiresAt});break;
    }
    case 'revoke':{
      const id=args[0];
      if(args.length!==1||!(await readRecords(root,'os-tool-grants')).some(g=>g.id===id))throw Error('Unknown grant');
      out({id:await writeRecord(root,'os-tool-revocations',{grantId:id})});break;
    }
    case 'list':out({grants:await readRecords(root,'os-tool-grants'),revocations:await readRecords(root,'os-tool-revocations')});break;
    case 'audit':out(await readRecords(root,'os-tool-audit'));break;
    default:console.log('inspect <request.json> <trusted-catalog.json> | grant <request.json> <trusted-catalog.json> <exact-key> <minutes> | revoke <id> | list | audit');
  }
}catch(e){console.error(e.message);process.exitCode=1;}
