import { link, lstat, open, realpath, readdir, unlink } from 'node:fs/promises';
import { basename, join } from 'node:path';
import { readFile } from 'node:fs/promises';
import { randomUUID } from 'node:crypto';
import { digest } from './computer-adapters.mjs';
import { emitOnce } from './events.mjs';
import { claim, loadJSON, osHome, privateDir, releaseAbandoned, saveJSON, uuid } from './records.mjs';
import { pathToFileURL } from 'node:url';

const categories = ['Documents','Images','Review'];
function filename(name) {
  if (typeof name !== 'string' || !name || name.length > 220 || name !== basename(name)
    || /[<>:"/\\|?*\x00-\x1f]|[ .]$/.test(name) || name.startsWith('.')
    || /^(con|prn|aux|nul|com\d|lpt\d)(\.|$)/i.test(name)
    || /\.(part|partial|tmp|crdownload|download)$/i.test(name)) throw Error('Invalid or unfinished download');
  return name;
}
async function regular(file) {
  try {
    const s = await lstat(file,{bigint:true});
    if (!s.isFile()) throw Error('Expected a regular file');
    return s;
  } catch(e) { if(e.code==='ENOENT') return null; throw e; }
}
async function classify(file,name) {
  const fd=await open(file,'r');
  try {
    const head=Buffer.alloc(16);
    await fd.read(head,0,16,0);
    if (/\.pdf$/i.test(name) && head.subarray(0,5).toString()==='%PDF-') return 'Documents';
    if (/\.png$/i.test(name) && head.subarray(0,8).toString('hex')==='89504e470d0a1a0a') return 'Images';
    return 'Review';
  } finally { await fd.close(); }
}
async function categoryDir(base,category) {
  if(!categories.includes(category)) throw Error('Invalid category');
  const dir=await privateDir(base,category);
  if ((await lstat(dir)).isSymbolicLink() || await realpath(dir)!==dir) throw Error('Redirected category');
  return dir;
}
async function relocate(from,to,job) {
  const hash=job.sha256;
  let src=await regular(from), dst=await regular(to);
  for(const s of [src,dst].filter(Boolean))if(String(s.ino)!==job.ino||String(s.dev)!==job.dev)throw Error('File identity changed or destination occupied');
  if(dst && await digest(to)!==hash) throw Error('Destination changed or occupied');
  if(!src) {
    if(dst) return; // Previous attempt completed the unlink before recording success.
    throw Error('File missing at both locations');
  }
  if(await digest(from)!==hash) throw Error('Source changed');
  if(!dst) {
    await link(from,to); // No replacement, including concurrent collisions.
    dst=await regular(to);
  }
  src=await regular(from);
  if(!src || !dst || src.dev!==dst.dev || src.ino!==dst.ino || await digest(to)!==hash)
    throw Error('Destination occupied by a different file');
  await unlink(from);
}
async function apply(root,id,reverse) {
  const file=join(root,'downloads',uuid(id)+'.json'), lock=file+'.lock';
  await claim(lock);
  try {
    const job=await loadJSON(file);
    if(!['moving','moved','restoring','restored'].includes(job.state)) throw Error('No move to reconcile');
    if((reverse && job.state==='moving')||(!reverse && job.state==='restoring')) throw Error('Finish pending operation first');
    if(job.state==='restored'||(!reverse && job.state==='moved')) {
      await reportMove(root,job);
      return job;
    }
    if(await realpath(job.base)!==job.base) throw Error('Download root changed');
    const dir=await categoryDir(job.base,job.category), name=filename(job.name);
    const original=join(job.base,name), sorted=join(dir,name);
    if(reverse) {job.state='restoring'; await saveJSON(file,job);}
    await relocate(reverse?sorted:original,reverse?original:sorted,job);
    job.state=reverse?'restored':'moved';
    await saveJSON(file,job);
    await reportMove(root,job);
    return job;
  } finally { await unlink(lock); }
}
async function reportMove(root,job){
  await emitOnce(root,'download.'+job.state,{taskId:job.id,source:'downloads',phase:job.category.toLowerCase()},job.id);
}
async function reportReceipt(root,job){
  const held=job.state==='held';
  await emitOnce(root,'download.detected',{taskId:job.id,source:'downloads',phase:held?'held':'moving'},job.id);
  await emitOnce(root,'approval.decision',{taskId:job.id,source:'downloads',decision:held?'manual':'auto',phase:held?'held':'classify'},job.id);
}
// A downloader publishes a completion receipt only after closing the final file.
// The trusted project supplies its reference inventory. Unknown inventories hold files in place.
async function referenced(project,name,budget={files:0,bytes:0}) {
  for(const e of await readdir(project,{withFileTypes:true})){
    if(['.git','node_modules'].includes(e.name))continue;
    if(++budget.files>5000)return true;
    const file=join(project,e.name);
    if(e.isSymbolicLink())return true;
    if(e.isDirectory()){if(await referenced(file,name,budget))return true;continue;}
    if(!e.isFile())return true;
    const s=await lstat(file);
    if(s.size>1024*1024||(budget.bytes+=s.size)>32*1024*1024)return true;
    const data=await readFile(file);
    if(data.includes(0)||data.toString('utf8').toLowerCase().includes(name.toLowerCase()))return true;
  }
  return false;
}
export async function receive(root,base,receipt,project) {
  base=await realpath(base);
  const name=filename(receipt.name), file=join(base,name), id=uuid(receipt.id);
  if(receipt.complete!==true || !/^[a-f0-9]{64}$/.test(receipt.sha256)) throw Error('Completed download receipt required');
  const dir=await privateDir(root,'downloads'), journal=join(dir,id+'.json');
  const existing=await regular(journal);
  if(existing) {
    const previous=await loadJSON(journal);
    if(previous.sha256!==receipt.sha256 || previous.name!==name || previous.base!==base) throw Error('Receipt ID already used');
    await reportReceipt(root,previous);
    if(['moved','restored'].includes(previous.state))await reportMove(root,previous);
    return previous.state==='moving'?apply(root,id,false):previous;
  }
  const info=await regular(file);
  if(!info || await digest(file)!==receipt.sha256) throw Error('File missing, incomplete or changed');
  const category=await classify(file,name);
  let reason;
  if(!Array.isArray(receipt.references)||receipt.references.length || info.nlink!==1n) reason='references_unknown_or_present';
  if(!reason && project && await referenced(await realpath(project),name))reason='project_reference_or_unscannable';
  if(!reason) {
    for(const group of categories) {
      const sub=await categoryDir(base,group);
      for(const entry of await readdir(sub,{withFileTypes:true})) {
        if(entry.isFile() && (entry.name.toLowerCase()===name.toLowerCase() || await digest(join(sub,entry.name))===receipt.sha256)) reason='duplicate_or_collision';
      }
    }
  }
  const job={id,base,name,sha256:receipt.sha256,ino:String(info.ino),dev:String(info.dev),category,state:reason?'held':'moving',reason};
  const stage=journal+'.'+randomUUID()+'.tmp';
  await saveJSON(stage,job);
  try {await link(stage,journal);} finally {await unlink(stage);}
  await reportReceipt(root,job);
  return reason?job:apply(root,id,false);
}
export const undo=(root,id)=>apply(root,id,true);
export async function captureDownload(root,base,project,download) {
  const id=randomUUID(), name=filename(download.suggestedFilename());
  base=await realpath(base);
  const staged=join(base,'.ow-download-'+id+'.part');
  await download.saveAs(staged);
  if(await download.failure())throw Error('Browser reported an incomplete download');
  let finalName=name;
  try{await link(staged,join(base,name));}catch(e){
    if(e.code!=='EEXIST')throw e;
    finalName=id+'-'+name;
    await link(staged,join(base,finalName));
  }
  await unlink(staged);
  return receive(root,base,{id,name:finalName,complete:true,sha256:await digest(join(base,finalName)),references:project&&finalName===name?[]:null},project);
}
export async function scanReceipts(root,base,inbox,project) {
  const results=[];
  for(const item of await readdir(inbox,{withFileTypes:true})) {
    if(item.isFile() && item.name.endsWith('.ready.json')) results.push(await receive(root,base,await loadJSON(join(inbox,item.name)),project));
  }
  return results;
}
if(process.argv[1] && pathToFileURL(process.argv[1]).href===import.meta.url) {
  const [command,...args]=process.argv.slice(2), root=osHome();
  try {
    if(command==='browser'){
      const [base,project,address]=args,url=new URL(address);
      if(url.username||url.password||!(url.protocol==='https:'||url.protocol==='http:'&&['127.0.0.1','[::1]'].includes(url.hostname)))throw Error('Expected HTTPS or loopback HTTP address');
      const {chromium}=await import('playwright-core');
      const browser=await chromium.launch({headless:false,chromiumSandbox:true,executablePath:process.env.OWOS_CHROMIUM});
      const context=await browser.newContext({acceptDownloads:true});
      context.on('page',page=>page.on('download',download=>captureDownload(root,base,project,download).then(result=>console.log(JSON.stringify(result))).catch(e=>console.error(e.message))));
      await (await context.newPage()).goto(url.href);
    } else if(command==='scan') console.log(JSON.stringify(await scanReceipts(root,...args)));
    else if(command==='watch') {
      const {watch}=await import('node:fs/promises');
      const watcher=watch(args[1]);
      try {
        console.log(JSON.stringify(await scanReceipts(root,...args)));
        for await(const event of watcher) if(!event.filename||event.filename.endsWith('.ready.json')) console.log(JSON.stringify(await scanReceipts(root,...args)));
      } finally {await watcher.return();}
    } else if(command==='undo') console.log(JSON.stringify(await undo(root,args[0])));
    else if(command==='reconcile') {
      const path=join(root,'downloads',uuid(args[0])+'.json');
      await releaseAbandoned(path+'.lock');
      console.log(JSON.stringify(await apply(root,args[0],(await loadJSON(path)).state==='restoring')));
    }
    else console.log('browser <downloads> <project> <url> | scan|watch <downloads> <receipt-directory> [project-directory] | undo|reconcile <receipt-id>');
  } catch(e) { console.error(e.message); process.exitCode=1; }
}
