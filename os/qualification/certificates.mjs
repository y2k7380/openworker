import { execFileSync } from 'node:child_process';
import { X509Certificate } from 'node:crypto';
import { join } from 'node:path';
import { readFile, writeFile } from 'node:fs/promises';

export async function certificateIssuer(root){
  const conf=join(root,'openssl.cnf');
  await writeFile(conf,'[req]\ndistinguished_name=dn\n[dn]\n');
  const openssl=(...args)=>execFileSync('openssl',args,{cwd:root,env:{...process.env,OPENSSL_CONF:conf},stdio:'pipe',windowsHide:true});
  openssl('req','-x509','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-keyout','ca.key','-out','ca.crt','-subj','/CN=Test CA','-days','1','-addext','basicConstraints=critical,CA:TRUE');
  await writeFile(join(root,'extensions'),'subjectAltName=IP:127.0.0.1\nextendedKeyUsage=serverAuth,clientAuth\nbasicConstraints=CA:FALSE\n');
  return async name=>{
    openssl('req','-new','-newkey','ec','-pkeyopt','ec_paramgen_curve:P-256','-nodes','-keyout',name+'.key','-out',name+'.csr','-subj','/CN='+name);
    openssl('x509','-req','-in',name+'.csr','-CA','ca.crt','-CAkey','ca.key','-CAcreateserial','-out',name+'.crt','-days','1','-extfile','extensions');
    const file=join(root,name+'.crt');
    return {cert:file,key:join(root,name+'.key'),ca:join(root,'ca.crt'),fingerprint:new X509Certificate(await readFile(file)).fingerprint256};
  };
}
