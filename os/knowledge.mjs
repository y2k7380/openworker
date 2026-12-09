import { createHash } from 'node:crypto';
import { execFileSync } from 'node:child_process';
import { readFile, stat } from 'node:fs/promises';
import { isAbsolute, join, relative } from 'node:path';
import { pathToFileURL } from 'node:url';
import { DatabaseSync } from 'node:sqlite';
import { emit, emitOnce } from './events.mjs';
import { osHome, privateDir, uuid } from './records.mjs';

const hash=data=>createHash('sha256').update(data).digest('hex');
const git=(repo,...args)=>execFileSync('git',['-C',repo,...args],{encoding:'utf8',maxBuffer:16*1024*1024,windowsHide:true});
const safePath=p=>typeof p==='string' && /^(?:[A-Za-z0-9_-]+\/)*[A-Za-z0-9_-]+\.(?:mjs|js|ts|py|rs|go|md|json|css|html)$/i.test(p)
  && !/(?:password|credential|secret|token|private|users\/|home\/)/i.test(p);
const commandNames=new Set(['git','node','npm','pytest','python','cargo','go','bun','pnpm','uv']);
const subcommands=new Set(['status','diff','log','show','add','commit','test','build','run','check','install','--test','-m']);
function instruction(text,files){
  const intents=[['test',/\btest|테스트|검증/i],['fix',/\bfix|수정|고쳐/i],['review',/\breview|검토/i],['implement',/\bimplement|구현/i],['document',/\bdocument|문서/i]];
  const tokens=typeof text==='string'?text.match(/[\w./-]{1,256}/g)??[]:[];
  return {kind:'instruction',intent:intents.find(([,re])=>re.test(typeof text==='string'?text:''))?.[0]??'unspecified',files:[...new Set(tokens.filter(p=>files.has(p)))]};
}
function toolFact(tool,input,files,repo) {
  const file=input.file_path??input.path??input.file;
  if(['Write','Edit','apply_patch'].includes(tool)) {
    const paths=tool==='apply_patch' && typeof input.patch==='string'
      ? [...input.patch.matchAll(/^\*\*\* (?:Update|Add|Delete) File: ([^\r\n]+)$/gm)].map(m=>m[1]) : [file];
    const local=paths.filter(p=>typeof p==='string').map(p=>(isAbsolute(p)?relative(repo,p):p).replaceAll('\\','/'));
    return {kind:'change_requested',files:[...new Set(local.filter(p=>files.has(p)))]};
  }
  if(['Bash','exec_command','shell_command','shell'].includes(tool)) {
    const cmd=input.command??input.cmd, first=typeof cmd==='string'?cmd.trim().split(/\s/)[0]:'';
    const sub=typeof cmd==='string'?cmd.trim().split(/\s+/)[1]:null;
    return {kind:'command_requested',command:commandNames.has(first)?first:'other',...(subcommands.has(sub)?{subcommand:sub}:{})};
  }
  return {kind:'tool_requested'};
}
function projectFact(row,provider,files,repo) {
  if(provider==='codex') {
    const p=row.payload??{};
    if(row.type==='event_msg') {
      if(p.type==='user_message') return [instruction(p.message,files)];
      if(p.type==='task_complete'||p.type==='task_aborted') return [{kind:p.type==='task_complete'?'completed':'interrupted'}];
      if(p.type==='error') return [{kind:'error_reported'}];
      if(p.type==='exec_command_end') return [outcome(p.exit_code,p.aggregated_output)];
    }
    if(row.type==='response_item' && ['function_call','custom_tool_call'].includes(p.type)) {
      let args={};
      if(typeof p.arguments==='string') {try {args=JSON.parse(p.arguments)??{};} catch {}}
      if(p.name==='apply_patch') args={patch:p.input};
      return [toolFact(p.name,args,files,repo)];
    }
  } else {
    const blocks=row.message?.content;
    if(row.type==='user' && typeof blocks==='string')return [instruction(blocks,files)];
    if(row.type==='user' && Array.isArray(blocks)&&blocks.some(b=>b.type==='text'))return [instruction(blocks.filter(b=>b.type==='text').map(b=>b.text).join(' '),files)];
    if(Array.isArray(blocks)) return blocks.flatMap(b=>b.type==='tool_use'?[toolFact(b.name,b.input??{},files,repo)]
      :b.type==='tool_result'?[b.is_error?{kind:'error_reported'}:outcome(null,b.content)]:[]);
    if(row.type==='result') return [{kind:row.is_error?'interrupted':'completed'}];
  }
  return [];
}
function outcome(code,output) {
  const result={kind:'tool_result'};
  if(Number.isSafeInteger(code)) result.exitCode=code;
  if(typeof output==='string') {
    const test=output.match(/\b(\d{1,6}) (passed|failed)\b/);
    if(test) result.tests={count:Number(test[1]),outcome:test[2]};
    const commit=output.match(/^\[[^\]\r\n]+ ([a-f0-9]{7,40})\]/m);
    if(commit) result.commit=commit[1];
  }
  return result;
}
async function openStore(root) {
  await privateDir(root,'knowledge');
  const db=new DatabaseSync(join(root,'knowledge','index.sqlite'));
  db.exec('PRAGMA busy_timeout=5000; CREATE TABLE IF NOT EXISTS versions (version INTEGER PRIMARY KEY, task TEXT NOT NULL, project TEXT NOT NULL, provider TEXT NOT NULL, session TEXT NOT NULL, digest TEXT NOT NULL, page TEXT NOT NULL, UNIQUE(task,project,provider,session,digest))');
  return db;
}
const latest='SELECT * FROM versions WHERE version IN (SELECT MAX(version) FROM versions GROUP BY task, project, provider, session)';
function checkCommit(repo,commit) {
  if(!/^[a-f0-9]{7,40}$/.test(commit??'')) return null;
  try {return git(repo,'rev-parse','--verify',commit+'^{commit}').trim();} catch {return null;}
}
export async function ingest(root,{taskId,repo,provider,file,session}) {
  uuid(taskId); uuid(session);
  if(!['codex','claude'].includes(provider)) throw Error('Unknown session format');
  if(!(await stat(file)).isFile() || (await stat(file)).size>16*1024*1024) throw Error('Expected JSONL export up to 16 MiB');
  const revision=git(repo,'rev-parse','HEAD').trim();
  const project=hash(git(repo,'rev-list','--max-parents=0','HEAD').trim()).slice(0,24);
  const files=new Set(git(repo,'ls-tree','-rz','--name-only',revision).split('\0').filter(safePath));
  const data=await readFile(file), facts=[];
  const lines=data.toString('utf8').split(/\r?\n/);
  let inputRows=0,recognizedRows=0;
  for(const [index,line] of lines.entries()) {
    if(!line.trim()) continue;
    let row;
    try {row=JSON.parse(line);} catch {throw Error('Invalid JSONL at line '+(index+1));}
    if(!row||typeof row!=='object') throw Error('Invalid row at line '+(index+1));
    inputRows++;
    const projected=projectFact(row,provider,files,repo);
    if(projected.length)recognizedRows++;
    for(const fact of projected) {
      if(fact.commit) {
        const verified=checkCommit(repo,fact.commit);
        if(verified) fact.commit=verified; else delete fact.commit;
      }
      facts.push({...fact,source:{session,line:index+1,sha256:hash(line)}});
    }
  }
  if(!recognizedRows)throw Error('No supported session events in '+inputRows+' input rows');
  const coverage={inputRows,recognizedRows,omittedRows:inputRows-recognizedRows};
  const treeSources=[...new Set(facts.flatMap(f=>f.files??[]))].map(path=>({path,commit:revision}));
  const documents=treeSources.filter(s=>s.path.endsWith('.md')).flatMap(s=>{
    const blob=git(repo,'show',revision+':'+s.path);
    return blob.split(/\r?\n/).flatMap((line,i)=>{
      if(!/^#{1,4} /.test(line))return [];
      const topic=[['architecture',/architect|design|구조|설계/i],['decision',/decision|결정/i],['incident',/incident|failure|장애/i],['unfinished',/todo|remaining|미완료/i]].find(([,re])=>re.test(line));
      return topic?[{topic:topic[0],source:{...s,line:i+1,sha256:hash(line)}}]:[];
    });
  });
  const page={taskId,project,provider,session,revision,coverage,facts,treeSources,documents,inferences:[]};
  const digest=hash(revision+':'+hash(data));
  const db=await openStore(root);
  try {
    db.prepare('INSERT OR IGNORE INTO versions(task,project,provider,session,digest,page) VALUES(?,?,?,?,?,?)').run(taskId,project,provider,session,digest,JSON.stringify(page));
    const {version}=db.prepare('SELECT version FROM versions WHERE task=? AND project=? AND provider=? AND session=? AND digest=?').get(taskId,project,provider,session,digest);
    await emitOnce(root,'session.ingested',{taskId,entityId:session,source:provider},version);
    await emitOnce(root,'wiki.updated',{taskId,entityId:session,source:'wiki'},version);
    return {version,project,session,facts:facts.length,coverage};
  } finally {db.close();}
}
export async function wiki(root,query='',history=false) {
  const db=await openStore(root);
  try {
    return db.prepare('SELECT version,page FROM ('+(history?'SELECT * FROM versions':latest)+') ORDER BY version').all()
      .map(r=>({version:r.version,...JSON.parse(r.page)})).filter(p=>JSON.stringify(p).toLowerCase().includes(query.toLowerCase()));
  } finally {db.close();}
}
export async function conflicts(root) {
  const active=(await wiki(root)).filter(p=>p.facts.at(-1)?.kind!=='completed');
  return active.flatMap((a,i)=>active.slice(i+1).filter(b=>b.project===a.project).flatMap(b=>{
    const paths=new Set(b.treeSources.map(f=>f.path));
    const overlap=a.treeSources.filter(f=>paths.has(f.path)).map(f=>f.path);
    return overlap.length||a.taskId===b.taskId?[{sessions:[a.session,b.session],sameTask:a.taskId===b.taskId,files:overlap}]:[];
  }));
}
export async function verifySource(file,source) {
  const line=(await readFile(file,'utf8')).split(/\r?\n/)[source.line-1];
  return typeof line==='string' && hash(line)===source.sha256;
}
const topics=['architecture','decision','incident','resolution','unfinished','change'];
function checkedSummary(value){
  if(typeof value!=='string'||!value.trim()||value.length>420)throw Error('Invalid inference summary');
  // The model receives projected facts only. Reject credential-like or personal
  // material in its output before it can enter the persistent version history.
  if(/[\x00-\x1f]|[\w.+-]+@[\w.-]+\.[a-z]{2,}|(?:https?:\/\/|[A-Z]:\\|\/Users\/|\/home\/)|(?:bearer\s+|BEGIN.*PRIVATE KEY|(?:api.?key|password|token)\s*[:=])|(?:sk-|gh[pousr]_|AKIA)[A-Za-z0-9_-]{8,}|[a-z0-9+/_=-]{40,}|(?:\+?\d[ -]?){10,}/i.test(value))throw Error('Sensitive or unsupported inference text');
  return value.trim();
}
function citation(s){
  return s.session?'session '+s.session+' line '+s.line+' sha256 '+s.sha256:'git '+s.commit+' '+s.path+(s.line?' line '+s.line:'');
}
export async function projectWiki(root,project){
  const pages=(await wiki(root,project)).filter(p=>p.project===project);
  if(!pages.length)throw Error('Unknown project');
  const lines=['# Project '+project,'','## Observed facts',''];
  for(const p of pages){
    for(const f of p.facts){
      const detail=[f.intent,f.command,f.subcommand,...(f.files??[]),f.commit,
        f.exitCode!==undefined?'exit '+f.exitCode:'',f.tests?f.tests.count+' '+f.tests.outcome:''].filter(Boolean).join(' ');
      lines.push('- '+f.kind.replaceAll('_',' ')+' '+detail+' — '+citation(f.source));
    }
    for(const doc of p.documents??[])lines.push('- '+doc.topic+' heading — '+citation(doc.source));
  }
  lines.push('','## Model inferences');
  for(const topic of topics){
    const items=pages.flatMap(p=>p.inferences).filter(i=>i.label===topic);
    if(!items.length)continue;
    lines.push('','### '+topic,'');
    for(const i of items)lines.push('- '+(i.summary??i.label)+' — '+(i.sources??[i.source]).map(citation).join(', '));
  }
  return lines.join('\n');
}
// Only labeled inferences linked to existing facts can enter the Wiki.
export async function infer(root,version,model,endpoint='http://127.0.0.1:11434') {
  const url=new URL(endpoint);
  if(url.protocol!=='http:'||!['127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash) throw Error('Local inference endpoint required');
  const db=await openStore(root);
  try {
    const row=db.prepare('SELECT * FROM versions WHERE version=?').get(Number(version));
    if(!row) throw Error('Unknown wiki version');
    const page=JSON.parse(row.page);
    const evidence=[...page.facts,...(page.documents??[]).map(d=>({kind:'document_heading',topic:d.topic,source:d.source})),...page.treeSources.map(s=>({kind:'tracked_file',file:s.path,source:s}))];
    const index={type:'integer',minimum:0,maximum:Math.max(0,evidence.length-1)};
    const format={type:'object',required:['items'],properties:{items:{type:'array',maxItems:Math.min(12,evidence.length),items:{type:'object',required:['label','summary','facts'],properties:{label:{enum:topics},summary:{type:'string',maxLength:420},facts:{type:'array',minItems:1,maxItems:4,items:index}}}}}};
    const facts=evidence.map(({source,...f},i)=>({index:i,...f,...(source.path?{path:source.path}:{})}));
    const response=await fetch(new URL('/api/generate',url),{method:'POST',redirect:'error',signal:AbortSignal.timeout(120000),headers:{'Content-Type':'application/json'},body:JSON.stringify({model,stream:false,format,options:{temperature:0},prompt:'Write short project Wiki entries. Use one sentence per summary. Cite the zero-based indices of the evidence supporting each entry in facts. Distinguish requested edits from verified commits. Omit unsupported conclusions. Use no personal data, identifiers or secrets. Evidence: '+JSON.stringify(facts)})});
    if(!response.ok) throw Error('Inference endpoint failed');
    const {items}=JSON.parse((await response.json()).response);
    if(!Array.isArray(items)||items.length>Math.min(12,evidence.length))throw Error('Invalid inference list');
    page.inferences=items.map(item=>{
      if(!topics.includes(item?.label)||!Array.isArray(item.facts)||!item.facts.length||item.facts.length>4||item.facts.some(i=>!Number.isInteger(i)||!evidence[i]))throw Error('Invalid inference citations');
      const sources=[...new Set(item.facts)].map(i=>evidence[i].source);
      return {label:item.label,summary:checkedSummary(item.summary),source:sources[0],sources};
    });
    const digest=hash(JSON.stringify(page));
    db.exec('BEGIN IMMEDIATE');
    try {
      const current=db.prepare('SELECT MAX(version) AS v FROM versions WHERE task=? AND project=? AND provider=? AND session=?').get(row.task,row.project,row.provider,row.session);
      if(current.v!==row.version) throw Error('Source version superseded');
      db.prepare('INSERT OR IGNORE INTO versions(task,project,provider,session,digest,page) VALUES(?,?,?,?,?,?)').run(row.task,row.project,row.provider,row.session,digest,JSON.stringify(page));
      db.exec('COMMIT');
    } catch(e){db.exec('ROLLBACK'); throw e;}
    await emit(root,'wiki.updated',{taskId:page.taskId,entityId:page.session,source:'wiki',phase:'inference'});
    return page.inferences;
  } finally {db.close();}
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [cmd,...a]=process.argv.slice(2), root=osHome();
  try {
    let result;
    if(cmd==='ingest'||cmd==='watch'){
      const update=async()=>{
        const receipt=await ingest(root,{taskId:a[0],repo:a[1],provider:a[2],session:a[3],file:a[4]});
        if(process.env.OPENWORKER_WIKI_MODEL){
          const pages=await wiki(root,receipt.session);
          if(pages.some(p=>p.version===receipt.version))await infer(root,receipt.version,process.env.OPENWORKER_WIKI_MODEL,process.env.OPENWORKER_WIKI_URL);
        }
        return receipt;
      };
      if(cmd==='watch'){
        const {watch}=await import('node:fs/promises');
        const watcher=watch(a[4]);
        const sync=async()=>{try{console.log(JSON.stringify(await update()));}catch(e){console.error(e.message);}};
        try {await sync(); for await(const _ of watcher)await sync();}finally{await watcher.return();}
      }else result=await update();
    }
    else if(cmd==='search'||cmd==='history') result=await wiki(root,a.join(' '),cmd==='history');
    else if(cmd==='project')console.log(await projectWiki(root,a[0]));
    else if(cmd==='conflicts') result=await conflicts(root);
    else if(cmd==='context'){
      const pages=(await wiki(root,uuid(a[0]))).filter(p=>p.taskId===a[0]);
      result=pages.map(p=>({session:p.session,provider:p.provider,revision:p.revision,last:p.facts.at(-1),instructions:p.facts.filter(f=>f.kind==='instruction'),commands:p.facts.filter(f=>f.kind==='command_requested'),tests:p.facts.filter(f=>f.tests),files:p.treeSources}));
    }
    else if(cmd==='infer') result=await infer(root,...a);
    else if(cmd==='verify') result=await verifySource(a[0],{line:Number(a[1]),sha256:a[2]});
    else result='ingest|watch <task> <repository> codex|claude <session-uuid> <export.jsonl> | search|history [term] | project <project-id> | context <task> | conflicts | infer <version> <local-model> [endpoint] | verify <export> <line> <sha256>';
    if(result!==undefined)console.log(JSON.stringify(result));
  } catch(e){console.error(e.message); process.exitCode=1;}
}
