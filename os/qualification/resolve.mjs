import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { join, basename, isAbsolute } from 'node:path';
import { pathToFileURL } from 'node:url';
import { realpath,stat } from 'node:fs/promises';
import { digest } from '../computer-adapters.mjs';
import { osHome,loadJSON,uuid } from '../records.mjs';

// Inspect the previous job's released evidence. Verification never enqueues another render.
export async function verifyRender(root,id,ffprobe){
  if(!ffprobe||!isAbsolute(ffprobe))throw Error('Set OWOS_FFPROBE to a trusted executable');
  const dir=join(root,'computer',uuid(id));
  const evidence=await loadJSON(join(dir,'evidence.json'));
  if(evidence.id!==id||evidence.kind!=='resolve.render'||evidence.state!=='executed'||evidence.result?.report?.ok!==true||!evidence.result.report.job)throw Error('No completed Resolve render receipt');
  const output=await realpath(join(dir,'artifacts')), verified=[];
  for(const entry of evidence.result.artifacts){
    const file=join(output,basename(entry.file));
    if(await realpath(entry.file)!==file||await realpath(file)!==file||(await stat(file)).size!==entry.bytes||await digest(file)!==entry.sha256)throw Error('Render artifact differs from receipt');
    const {stdout}=await promisify(execFile)(ffprobe,['-v','error','-show_entries','stream=codec_type,codec_name,width,height:format=duration','-of','json',file],{timeout:30000,windowsHide:true});
    const media=JSON.parse(stdout);
    if(!media.streams?.some(s=>s.codec_type==='audio'||s.codec_type==='video'&&s.width>0&&s.height>0))throw Error('No decodable media stream');
    verified.push({name:basename(file),bytes:entry.bytes,sha256:entry.sha256,streams:media.streams,duration:media.format?.duration});
  }
  if(!verified.length)throw Error('No render artifacts');
  return {job:evidence.result.report.job,artifacts:verified};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  if(process.argv[2]==='--help')console.log('node os/qualification/resolve.mjs <completed-proposal-id>');
  else console.log(JSON.stringify(await verifyRender(osHome(),process.argv[2],process.env.OWOS_FFPROBE)));
}
