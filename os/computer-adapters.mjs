import { createHash } from 'node:crypto';
import { createReadStream } from 'node:fs';
import { stat, realpath, readdir } from 'node:fs/promises';
import { resolve, join, isAbsolute, relative, sep } from 'node:path';
import { spawn } from 'node:child_process';
import { fileURLToPath } from 'node:url';

const fail = msg => { throw Error(msg); };
const text = (x,n=1000) => typeof x==='string' && x.length>0 && x.length<=n && !x.includes('\0');
const exact = (x,keys) => x && typeof x==='object' && !Array.isArray(x) && Object.keys(x).every(k=>keys.includes(k));
export function validateAction(a){
  if(!a||typeof a!=='object')fail('Expected action');
  if(a.kind==='terminal.probe'){
    if(!exact(a,['kind','program'])||!['node','python','blender','ffmpeg','ffprobe'].includes(a.program))fail('Unsupported probe');
  }else if(['codex.version','claude.version','mcp.inspect'].includes(a.kind)){
    if(!exact(a,['kind']))fail('Unexpected adapter arguments');
  }else if(a.kind==='browser.capture'){
    if(!exact(a,['kind','url','steps'])||!text(a.url,2000))fail('Invalid browser action');
    const u=new URL(a.url);
    if(u.protocol!=='https:'||u.username||u.password||u.hash)fail('HTTPS URL without credentials/fragment required');
    if(!Array.isArray(a.steps)||a.steps.length>6)fail('Expected 0–6 browser steps');
    for(const s of a.steps){
      if(!exact(s,['op','selector','value'])||!['click','fill'].includes(s.op)||!text(s.selector,300)||(s.op==='fill'?!text(s.value,500):s.value!==undefined))fail('Invalid browser step');
    }
  }else if(a.kind==='blender.frame'){
    if(!exact(a,['kind','input','frame'])||!text(a.input)||!a.input.toLowerCase().endsWith('.blend')||!Number.isInteger(a.frame)||a.frame<1||a.frame>100000)fail('Invalid Blender action');
  }else if(a.kind==='resolve.inspect'){
    if(!exact(a,['kind']))fail('Invalid Resolve action');
  }else if(a.kind==='resolve.render'){
    if(!exact(a,['kind','project','timeline','preset'])||![a.project,a.timeline,a.preset].every(x=>text(x,200)))fail('Invalid Resolve render action');
  }else fail('Unknown capability');
  return a;
}
export async function digest(file){
  const hash=createHash('sha256');
  for await(const part of createReadStream(file))hash.update(part);
  return hash.digest('hex');
}
export async function scopedInput(workspace,input){
  if(isAbsolute(input)||input.split(/[\\/]/).includes('..'))fail('Input must be workspace-relative');
  const root=await realpath(workspace), target=await realpath(resolve(root,input));
  const rel=relative(root,target);
  if(!rel||rel==='..'||rel.startsWith('..'+sep)||isAbsolute(rel)||!(await stat(target)).isFile())fail('Input outside workspace or not a file');
  return target;
}
function executable(name){
  const env={node:null,python:'OWOS_PYTHON',blender:'OWOS_BLENDER',ffmpeg:'OWOS_FFMPEG',ffprobe:'OWOS_FFPROBE',codex:'OWOS_CODEX',claude:'OWOS_CLAUDE'}[name];
  if(name==='node')return process.execPath;
  const value=process.env[env];
  if(!value||!isAbsolute(value))fail('Set '+env+' to a trusted absolute executable path');
  return value;
}
// Never pass agent-supplied shell strings. Child environment excludes model keys.
function childEnv(){
  const result={};
  for(const k of ['PATH','HOME','USERPROFILE','SYSTEMROOT','WINDIR','TMP','TEMP','TMPDIR','LANG','LC_ALL','DISPLAY','WAYLAND_DISPLAY','XDG_RUNTIME_DIR','RESOLVE_SCRIPT_API','RESOLVE_SCRIPT_LIB','PYTHONPATH'])if(process.env[k])result[k]=process.env[k];
  return result;
}
export async function runProcess(program,args,cwd,timeout=30000){
  return new Promise((ok, reject)=>{
    let stdout='',stderr='',timedOut=false,overflow=false;
    const child=spawn(program,args,{cwd,env:childEnv(),shell:false,windowsHide:true,stdio:['ignore','pipe','pipe']});
    const collect=(which,chunk)=>{
      if(which==='stdout')stdout+=chunk.toString();else stderr+=chunk.toString();
      if(stdout.length+stderr.length>1000000){overflow=true;child.kill('SIGKILL');}
    };
    child.stdout.on('data',x=>collect('stdout',x));child.stderr.on('data',x=>collect('stderr',x));
    const timer=setTimeout(()=>{timedOut=true;child.kill('SIGKILL');},timeout);
    child.once('error',e=>{clearTimeout(timer);reject(e);});
    child.once('close',(code,signal)=>{clearTimeout(timer);if(timedOut||overflow||code!==0)reject(Error(JSON.stringify({code,signal,timedOut,overflow,stdout:stdout.slice(-3000),stderr:stderr.slice(-3000)})));else ok({code,stdout:stdout.slice(-10000),stderr:stderr.slice(-3000)});});
  });
}
async function artifact(file){
  const s=await stat(file);
  if(!s.isFile()||s.size===0)fail('Empty or invalid artifact');
  return {file,bytes:s.size,sha256:await digest(file)};
}
export async function executeAction(action,{workspace,output,inputHash}){
  validateAction(action);
  switch(action.kind){
    case 'codex.version':
    case 'claude.version':
      return {process:await runProcess(executable(action.kind.split('.')[0]),['--version'],output),artifacts:[]};
    case 'mcp.inspect':{
      const url=new URL(process.env.OWOS_MCP_URL);
      if(url.protocol!=='http:'||!['127.0.0.1','[::1]'].includes(url.hostname)||url.username||url.password||url.search||url.hash)fail('Expected owner-configured loopback MCP endpoint');
      const proc=await runProcess(executable('python'),[fileURLToPath(new URL('./mcp_inspect.py',import.meta.url)),url.href],output);
      return {report:JSON.parse(proc.stdout),artifacts:[]};
    }
    case 'terminal.probe':
      return {process:await runProcess(executable(action.program),[action.program==='ffmpeg'||action.program==='ffprobe'?'-version':'--version'],output),artifacts:[]};
    case 'browser.capture':{
      const {chromium}=await import('playwright-core');
      const browser=await chromium.launch({headless:true,chromiumSandbox:true,executablePath:process.env.OWOS_CHROMIUM,env:childEnv()});
      try{
        const origin=new URL(action.url).origin;
        const context=await browser.newContext({serviceWorkers:'block',acceptDownloads:false,viewport:{width:1280,height:900}});
        // Request routing is best effort, not an OS sandbox or an SSRF boundary.
        await context.route('**/*',r=>{
          try{const u=new URL(r.request().url());return u.origin===origin&&['GET','HEAD'].includes(r.request().method())?r.continue():r.abort();}catch{return r.abort();}
        });
        if(typeof context.routeWebSocket==='function')await context.routeWebSocket('**/*',ws=>ws.close());
        const page=await context.newPage();
        page.setDefaultTimeout(10000);
        const response=await page.goto(action.url,{waitUntil:'domcontentloaded',timeout:30000});
        if(!response||!response.ok()||new URL(page.url()).origin!==origin)fail('Navigation failed');
        for(const step of action.steps){
          if(new URL(page.url()).origin!==origin)fail('Unexpected origin');
          const locator=page.locator(step.selector);
          if(step.op==='click')await locator.click();else await locator.fill(step.value);
        }
        if(new URL(page.url()).origin!==origin)fail('Unexpected final origin');
        const file=join(output,'browser.png');
        await page.screenshot({path:file,timeout:15000});
        return {url:page.url(),title:await page.title(),artifacts:[await artifact(file)]};
      }finally{await browser.close();}
    }
    case 'blender.frame':{
      const input=await scopedInput(workspace,action.input);
      if(!inputHash||await digest(input)!==inputHash)fail('Input changed after proposal');
      const process=await runProcess(executable('blender'),['--background','--factory-startup','--disable-autoexec',input,'-o',join(output,'frame_#####'),'-F','PNG','-x','1','-f',String(action.frame)],output,30*60*1000);
      const files=(await readdir(output)).filter(n=>/^frame_\d+\.png$/.test(n));
      if(files.length!==1)fail('Expected exactly one rendered PNG');
      return {process,artifacts:[await artifact(join(output,files[0]))]};
    }
    case 'resolve.inspect':
    case 'resolve.render':{
      const script=fileURLToPath(new URL('./resolve_adapter.py',import.meta.url));
      const proc=await runProcess(executable('python'),[script,JSON.stringify(action),output],output,action.kind==='resolve.render'?60*60*1000:30000);
      // Python adapter must emit a JSON report on its final line.
      const report=JSON.parse(proc.stdout.trim().split('\n').at(-1));
      if(report.ok!==true)fail('Resolve action did not succeed');
      const artifacts=[];
      if(action.kind==='resolve.render'){
        for(const name of await readdir(output))if(name.startsWith('render'))artifacts.push(await artifact(join(output,name)));
        if(!artifacts.length)fail('No render artifact found');
      }
      return {report,artifacts};
    }
  }
}
