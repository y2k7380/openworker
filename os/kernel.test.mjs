import test from 'node:test';
import assert from 'node:assert/strict';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import { join } from 'node:path';
import { executeGoal, validatePlan, validateVerdict, selectNode, writeRecord, memoryContext } from './kernel.mjs';

const plan=JSON.stringify({steps:[{goal:'draft',acceptance:'clear text'}]});
const yes=JSON.stringify({pass:true,reason:'clear'});
const no=JSON.stringify({pass:false,reason:'revise'});
test('plan validation bounds and verdict validation',()=>{
  assert.throws(()=>validatePlan({steps:[]}));
  assert.throws(()=>validatePlan({steps:Array(9).fill({goal:'x',acceptance:'x'})}));
  assert.throws(()=>validateVerdict({pass:'true',reason:'x'}));
  assert.equal(validatePlan(JSON.parse(plan))[0].id,1);
});
test('one revision then completion',async()=>{
  let checks=0, attempts=0;
  const events=[];
  const result=await executeGoal({goal:'test',checkpoint:async e=>events.push(e),call:async role=>{
    if(role==='planner')return plan;
    if(role==='executor')return 'draft '+(++attempts);
    if(role==='verifier')return ++checks===1?no:yes;
    return 'final';
  }});
  assert.equal(result.status,'completed');assert.equal(attempts,2);assert.equal(checks,3);
  assert.ok(events.some(e=>e.phase==='revision'));
});
test('persistent rejection halts',async()=>{
  let attempts=0;
  const result=await executeGoal({goal:'test',call:async role=>role==='planner'?plan:role==='executor'?'draft '+(++attempts):role==='verifier'?no:assert.fail('must not synthesize')});
  assert.equal(attempts,2);assert.equal(result.status,'needs_review');
});
test('final verifier can reject synthesis',async()=>{
  let count=0;
  const result=await executeGoal({goal:'test',call:async role=>role==='planner'?plan:role==='verifier'?(++count===1?yes:no):'text'});
  assert.equal(result.status,'needs_review');
});
test('memory is private by default',async()=>{
  const root=await mkdtemp(join(tmpdir(),'owos-test-'));
  try{
    await writeRecord(root,'memory',{text:'film private',cloudOk:false});
    await writeRecord(root,'memory',{text:'film shared',cloudOk:true});
    assert.equal((await memoryContext(root,'film',false)).length,2);
    assert.equal((await memoryContext(root,'film',true)).length,1);
  }finally{await rm(root,{recursive:true,force:true});}
});
test('routing ignores stale, disabled and incapable devices',()=>{
  const now=Date.now();
  const base={enabled:true,capabilities:['text'],freeSlots:1,seenAt:now};
  assert.equal(selectNode([{...base,id:'stale',seenAt:now-61000,freeSlots:8},{...base,id:'off',enabled:false,freeSlots:9},{...base,id:'good'}],'text',now).id,'good');
  assert.equal(selectNode([base],'gpu',now),null);
});
