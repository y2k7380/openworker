import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { chmod, mkdir, stat } from 'node:fs/promises';
import { join,resolve } from 'node:path';
import { fileURLToPath,pathToFileURL } from 'node:url';

export async function initializeStorage(directory,efs=false){
  if(!directory)throw Error('Specify a new private state directory');
  if(efs && process.platform!=='win32')throw Error('EFS requires Windows');
  const path=resolve(directory);
  await mkdir(path,{mode:0o700}); // An existing directory must never have its ACL replaced.
  if(process.platform==='win32'){
    const program=join(process.env.SystemRoot,'System32','WindowsPowerShell','v1.0','powershell.exe');
    const script=fileURLToPath(new URL('./windows/initialize-storage.ps1',import.meta.url));
    await promisify(execFile)(program,['-NoProfile','-NonInteractive','-File',script,'-Directory',path,...(efs?['-Encrypt']:[])],{windowsHide:true});
  }else{
    await chmod(path,0o700);
    if(((await stat(path)).mode&0o777)!==0o700)throw Error('Private mode could not be verified');
  }
  return {path,access:'owner',efs};
}
if(process.argv[1]&&pathToFileURL(process.argv[1]).href===import.meta.url){
  const [command,directory,option,...rest]=process.argv.slice(2);
  if(command==='--help')console.log('storage.mjs init <new-directory> [--efs]');
  else if(command==='init'&&!rest.length&&(option===undefined||option==='--efs'))console.log(JSON.stringify(await initializeStorage(directory,option==='--efs')));
  else throw Error('Expected init <new-directory> [--efs]');
}
