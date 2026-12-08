import test from 'node:test';
import assert from 'node:assert/strict';
import { requestKey, evaluate, decideApproval } from './approval-broker.mjs';
const now=Date.parse('2026-12-09T00:00:00Z');
const req={adapter:'harness',agent:'creator-v1',workspace:'/trusted',tool:'app.lookup',fingerprint:'v1',args:{name:'scene'}};
const catalog=[{adapter:'harness',tool:'app.lookup',fingerprint:'v1',risk:'read',hardFloor:false}];
const grant={id:'g',key:requestKey(req),createdAt:new Date(now-60000).toISOString(),expiresAt:new Date(now+60000).toISOString()};
test('exact grant, expiry, revocation, changed argument and identity',()=>{
  assert.equal(evaluate(req,catalog,[grant],[],now).decision,'auto');
  assert.equal(evaluate(req,catalog,[grant],['g'],now).decision,'manual');
  assert.equal(evaluate(req,catalog,[grant],[],now+120000).decision,'manual');
  for(const patch of [{args:{name:'other'}},{agent:'other'},{workspace:'/other'},{fingerprint:'v2'}])assert.equal(evaluate({...req,...patch},catalog,[grant],[],now).decision,'manual');
});
test('hard floor or unsafe risk never auto approved',()=>{
  for(const patch of [{hardFloor:true},{risk:'external'},{risk:'unknown'}])assert.equal(evaluate(req,[{...catalog[0],...patch}],[grant],[],now).decision,'manual');
});
test('canonical argument ordering',()=>{
  assert.equal(requestKey({...req,args:{a:1,b:2}}),requestKey({...req,args:{b:2,a:1}}));
});
test('computer actions require grant and sensitive actions stay manual',()=>{
  const p={action:{kind:'terminal.probe'},workspace:'/trusted'};
  const g={...grant,kind:'terminal.probe',workspace:'/trusted'};
  assert.equal(decideApproval(p,[g],[],now).decision,'auto');
  assert.equal(decideApproval({...p,action:{kind:'resolve.render'}},[g],[],now).decision,'manual');
});
