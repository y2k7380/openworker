import test from 'node:test';
import assert from 'node:assert/strict';
import https from 'node:https';
import { mkdtemp, readFile, rm, writeFile } from 'node:fs/promises';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { certificateIssuer } from './qualification/certificates.mjs';
import { grantDevice, revokeDevice, startOffice } from './office.mjs';
import { chromium } from 'playwright-core';

test('TLS device access is scoped to one task and revocation applies to the next request', async t=>{
  const root=await mkdtemp(join(tmpdir(),'office-device-'));
  let office,browser;
  t.after(async()=>{await browser?.close();if(office)await office.close();await rm(root,{recursive:true,force:true,maxRetries:4});});
  const issue=await certificateIssuer(root),host=await issue('host'),device=await issue('phone');
  office=await startOffice(root,{...host,host:'127.0.0.1',origin:'https://127.0.0.1',port:0});
  const origin=new URL(office.url).origin;
  const options={agent:false,ca:await readFile(host.ca),cert:await readFile(device.cert),key:await readFile(device.key)};
  function request(path,body,extra={}){
    return new Promise((ok,fail)=>{
      const req=https.request(new URL(path,origin),{...options,method:body?'POST':'GET',headers:{origin,'content-type':'application/json'},...extra},async res=>{
        let data='';for await(const c of res)data+=c;ok({status:res.statusCode,data});
      });
      req.on('error',fail);req.end(body?JSON.stringify(body):undefined);
    });
  }
  const cli=async(script,...args)=>(await promisify(execFile)(process.execPath,[fileURLToPath(new URL(script+'.mjs',import.meta.url)),...args],{env:{...process.env,OPENWORKER_OS_HOME:root}})).stdout.trim();
  const id=await cli('worker','submit','Test mobile approvals'),other=await cli('worker','submit','Unrelated task');
  const action=join(root,'action.json');await writeFile(action,JSON.stringify({kind:'terminal.probe',program:'node'}));
  const propose=async task=>{
    const p=JSON.parse(await cli('computer','propose',task,root,action));
    return {id:p.proposal.id,digest:p.approvalDigest};
  };
  const p=await propose(id),q=await propose(other);
  await assert.rejects(request('/snapshot',null,{key:undefined,cert:undefined}));
  assert.equal((await request('/snapshot')).status,403);
  await grantDevice(root,device.fingerprint,id,'view');
  const snapshot=await request('/snapshot');assert.equal(snapshot.status,200);
  assert.deepEqual(JSON.parse(snapshot.data).tasks.map(t=>t.id),[id]);assert.ok(!snapshot.data.includes(other));
  assert.equal((await request('/detail?id='+other)).status,403);
  assert.equal((await request('/approve',p)).status,403);
  browser=await chromium.launch({executablePath:process.env.OWOS_CHROMIUM,headless:true});
  const mobile=await browser.newContext({viewport:{width:390,height:844},isMobile:true,hasTouch:true,ignoreHTTPSErrors:true,clientCertificates:[{origin,certPath:device.cert,keyPath:device.key}]});
  const page=await mobile.newPage();
  await page.goto(office.url);
  await page.getByRole('button',{name:/computer.*Approval requested/i}).click();
  await page.getByText('Test mobile approvals',{exact:true}).waitFor();
  assert.equal(await page.getByRole('button',{name:/Approve and run/}).count(),0);
  await grantDevice(root,device.fingerprint,id,'approve');
  assert.equal((await request('/approve',q)).status,403);
  assert.equal((await request('/approve',p,{headers:{origin:'https://other.invalid','content-type':'application/json'}})).status,403);
  await page.reload();
  await page.getByRole('button',{name:/computer.*Approval requested/i}).click();
  const [approved]=await Promise.all([page.waitForResponse(response=>response.url()===origin+'/approve'),page.getByRole('button',{name:'Approve and run terminal.probe'}).click()]);
  if(approved.status()!==204)assert.fail('Approval HTTP '+approved.status()+': '+await approved.text());
  await page.getByRole('button',{name:/computer.*Completed/i}).waitFor();
  assert.equal(JSON.parse(await cli('computer','evidence',p.id)).result.process.code,0);
  assert.ok((await request('/approve',p)).status>=400);
  await revokeDevice(root,device.fingerprint);
  assert.equal((await request('/detail?id='+id)).status,403);
});
