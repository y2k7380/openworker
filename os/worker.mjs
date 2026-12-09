#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';
import { claim, releaseAbandoned } from './records.mjs';
import { executeGoal, instructions, memoryContext } from './kernel.mjs';
import { emit } from './events.mjs';
import { runWithOSApprovals } from './approval-broker.mjs';

const root = resolve(process.env.OPENWORKER_OS_HOME || join(homedir(), '.openworker-os'));
const tasks = join(root, 'tasks');
await mkdir(tasks, { recursive: true, mode: 0o700 });
const [command = 'help', ...args] = process.argv.slice(2);
const validate = id => {
  if (!/^[0-9a-f]{8}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{4}-[0-9a-f]{12}$/i.test(id || '')) throw new Error('Invalid task ID');
  return id;
};
const path = id => join(tasks, validate(id) + '.json');
const load = async id => JSON.parse(await readFile(path(id), 'utf8'));
async function save(task) {
  const temp = path(task.id) + '.' + randomUUID() + '.tmp';
  await writeFile(temp, JSON.stringify(task, null, 2) + '\n', { mode: 0o600, flag: 'wx' });
  await rename(temp, path(task.id));
}
async function run(id,resume=false) {
  const lock = path(id) + '.lock';
  // A stranded claim is intentionally not retried automatically.
  await claim(lock);
  const { unlink } = await import('node:fs/promises');
  let harness;
  try {
    const task = await load(id);
    if (resume ? !['running','needs_review'].includes(task.status) : task.status!=='queued') throw new Error('Task state does not allow this operation');
    const endpoint = new URL(process.env.OPENWORKER_MODEL_URL || 'https://api.openai.com/v1');
    const external = !['localhost','127.0.0.1','[::1]'].includes(endpoint.hostname);
    if (endpoint.username || endpoint.password || endpoint.search || endpoint.hash || (endpoint.protocol !== 'https:' && (external || endpoint.protocol !== 'http:'))) throw Error('Invalid model endpoint');
    if (external && !(task.cloudOk === true && args.includes('--allow-cloud'))) throw Error('Cloud task requires submission and run approval');
    if(resume && (external || task.endpoint!==endpoint.href || !task.checkpoints?.some(e=>e.phase==='planned')))throw Error('Recovery requires the original loopback endpoint and a saved plan');
    const model = process.env.OPENWORKER_MODEL;
    if (!model || !process.env.OPENAI_API_KEY) throw new Error('Set OPENWORKER_MODEL and OPENAI_API_KEY');
    if(resume && task.model!==model)throw Error('Recovery requires the original model');
    const prices=['OPENWORKER_INPUT_USD_PER_MTOK','OPENWORKER_OUTPUT_USD_PER_MTOK'].map(k=>process.env[k]);
    if(prices.some(v=>v!==undefined) && !prices.every(v=>typeof v==='string'&&v.trim()!==''&&Number.isFinite(Number(v))&&Number(v)>=0))throw Error('Provide two nonnegative USD prices per million tokens');
    if(!resume && prices[0]!==undefined)task.prices=prices.map(Number);
    task.model=model;
    const { Harness } = await import('@openworkerai/harness-sdk');
    task.status = 'running';
    task.endpoint=endpoint.href;
    task.startedAt = new Date().toISOString();
    await save(task);
    await emit(root,'task.running',{taskId:id,source:'worker'});
    try {
      // Text-only bootstrap: no shell, file, browser, or other action tools.
      harness = await Harness.start({ stateDir: join(root, 'harness'), sandbox: 'off' });
      await harness.setModelProvider({
        name: 'OpenAI', api: 'responses',
        baseUrl: process.env.OPENWORKER_MODEL_URL || 'https://api.openai.com/v1',
        credentials: { apiKeyEnv: 'OPENAI_API_KEY', storage: 'memory' },
      });
      const agents = new Map();
      const call = async (role,prompt) => {
        await emit(root,'task.checkpoint',{taskId:id,source:'worker.'+role,phase:'working'});
        if (!agents.has(role)) agents.set(role,harness.createAgent({
          name: 'openworker-os-'+role+'-v2',
          instructions: instructions[role],
          defaultModel: { provider: 'OpenAI', name: model },
          tools: [], planning: false, memory: false, scheduling: false,
        }));
        const session = await agents.get(role).newSession();
        const {result}=await runWithOSApprovals({session,input:prompt,root,catalog:[],
          identity:{taskId:id,adapter:'harness',agent:role,workspace:root},
          onEvent:async event=>{
            const metric=event.summary;
            if(metric?.type==='model_usage'){
              const usage=metric;
              if(Number.isSafeInteger(usage.inputTokens)&&Number.isSafeInteger(usage.outputTokens)){
                task.usage??={inputTokens:0,outputTokens:0};
                task.usage.inputTokens+=usage.inputTokens;
                task.usage.outputTokens+=usage.outputTokens;
                if(task.prices)task.usage.estimatedUsd=(task.usage.inputTokens*task.prices[0]+task.usage.outputTokens*task.prices[1])/1e6;
              }
            }
          }});
        if (result.status !== 'completed') throw Error('Stage '+role+' ended: '+result.status);
        await emit(root,'task.checkpoint',{taskId:id,source:'worker.'+role,phase:'completed'});
        return result.finalOutput;
      };
      const memory = resume ? task.memorySnapshot : await memoryContext(root,task.goal,external);
      if(!Array.isArray(memory))throw Error('Missing original context');
      task.memorySnapshot=memory;
      const result = await executeGoal({goal:task.goal,memory,call,resume:resume?task.checkpoints:undefined,checkpoint:async event=>{
        task.checkpoints ??= [];
        task.checkpoints.push({...event,at:new Date().toISOString()});
        await save(task);
        await emit(root,'task.checkpoint',{taskId:id,source:'worker',phase:event.phase});
      }});
      task.status = result.status;
      task.output = result.output;
      task.plan = result.plan;
      task.results = result.results;
      task.finalVerdict = result.finalVerdict ?? null;
    } catch (error) {
      task.status = 'needs_review';
      task.error = String(error.message ?? error);
    }
    task.finishedAt = new Date().toISOString();
    await save(task);
    await emit(root,'task.'+task.status,{taskId:id,source:'worker'});
    console.log(JSON.stringify(task, null, 2));
    if (task.status !== 'completed') process.exitCode = 1;
  } finally {
    try { if (harness) await harness.shutdown(); }
    finally { await unlink(lock); }
  }
}

async function recover(id){
  await releaseAbandoned(path(id)+'.lock');
  await run(id,true);
}

try {
  switch (command) {
    case 'submit': {
      const cloudOk = args[0] === '--cloud-ok';
      if (cloudOk) args.shift();
      const goal = args.join(' ').trim();
      if (!goal) throw new Error('Provide a goal');
      const task = { id: randomUUID(), goal, cloudOk, status: 'queued', createdAt: new Date().toISOString() };
      await save(task);
      await emit(root,'task.queued',{taskId:task.id,source:'worker'});
      console.log(task.id);
      break;
    }
    case 'list': {
      const records = await Promise.all((await readdir(tasks)).filter(n => n.endsWith('.json')).map(n => load(n.slice(0, -5))));
      console.log(JSON.stringify(records, null, 2));
      break;
    }
    case 'status': console.log(JSON.stringify(await load(args[0]), null, 2)); break;
    case 'run': await run(args[0]); break;
    case 'resume': await recover(args[0]); break;
    case 'help': console.log('submit [--cloud-ok] <goal> | list | status <id> | run <id> [--allow-cloud] | resume <id>'); break;
    default: throw new Error('Unknown command: ' + command);
  }
} catch (error) {
  console.error(error.message ?? error);
  process.exitCode = 1;
}
