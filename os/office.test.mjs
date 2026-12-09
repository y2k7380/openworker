import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, mkdir, readFile, rm, writeFile } from 'node:fs/promises';
import { execFile } from 'node:child_process';
import { promisify } from 'node:util';
import { fileURLToPath } from 'node:url';
import { join } from 'node:path';
import { tmpdir } from 'node:os';
import { createServer } from 'node:http';
import { chromium } from 'playwright-core';
import { startOffice } from './office.mjs';
import { captureDownload, undo } from './downloads.mjs';

test('browser download completion, live Pixel Office detail, UI closure, undo and reconnect', {timeout:60000},async t=>{
  const root=await mkdtemp(join(tmpdir(),'ow-office-')), base=join(root,'incoming'),project=join(root,'project');
  await mkdir(base);await mkdir(project);
  const server=createServer((req,res)=>{
    if(req.url==='/download'){
      res.writeHead(200,{'Content-Disposition':'attachment; filename="fixture.pdf"','Content-Type':'application/pdf'});res.end('%PDF-fixture');
    }else{res.setHeader('content-type','text/html');res.end('<a href="/download">Download fixture</a>');}
  });
  await new Promise(ok=>server.listen(0,'127.0.0.1',ok));
  const office=await startOffice(root);
  let browser;
  t.after(async()=>{
    await browser?.close();await office.close();server.closeAllConnections();
    await new Promise(ok=>server.close(ok));await rm(root,{recursive:true,force:true,maxRetries:4});
  });
  assert.equal((await fetch(new URL('/snapshot',office.url))).status,403);
  browser=await chromium.launch({executablePath:process.env.OWOS_CHROMIUM,headless:true});
  const context=await browser.newContext({acceptDownloads:true}), board=await context.newPage();
  const errors=[];board.on('pageerror',e=>errors.push(e.message));
  await board.goto(office.url);await board.getByText('No recorded activity.').waitFor();
  const downloadPage=await context.newPage();
  await downloadPage.goto('http://127.0.0.1:'+server.address().port);
  const [download]=await Promise.all([downloadPage.waitForEvent('download'),downloadPage.getByText('Download fixture').click()]);
  const journal=await captureDownload(root,base,project,download);
  assert.equal(journal.state,'moved');
  const card=board.getByRole('button',{name:/downloads.*Moved/i});
  await card.click();await board.locator('#detail').getByText(/download\.moved/).waitFor();
  const cli=async(name,...args)=>(await promisify(execFile)(process.execPath,[fileURLToPath(new URL(name+'.mjs',import.meta.url)),...args],{env:{...process.env,OPENWORKER_OS_HOME:root}})).stdout.trim();
  const task=await cli('worker','submit','Inspect the local node version');
  const file=join(project,'probe.json');await writeFile(file,JSON.stringify({kind:'terminal.probe',program:'node'}));
  const proposal=JSON.parse(await cli('computer','propose',task,project,file));
  await board.getByRole('button',{name:/computer.*Approval requested/i}).click();
  await board.getByRole('button',{name:'Approve and run terminal.probe'}).click();
  await board.getByRole('button',{name:/computer.*Completed/i}).waitFor();
  assert.equal(JSON.parse(await cli('computer','evidence',proposal.proposal.id)).result.process.code,0);
  await board.close();
  assert.equal((await undo(root,journal.id)).state,'restored');
  assert.equal(await readFile(join(base,'fixture.pdf'),'utf8'),'%PDF-fixture');
  const reopened=await context.newPage();await reopened.goto(office.url);
  await reopened.getByRole('button',{name:/downloads.*Restored/i}).waitFor();
  assert.deepEqual(errors,[]);
});
