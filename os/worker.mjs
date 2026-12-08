#!/usr/bin/env node
import { randomUUID } from 'node:crypto';
import { mkdir, readFile, readdir, rename, writeFile } from 'node:fs/promises';
import { resolve, join } from 'node:path';
import { homedir } from 'node:os';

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
async function run(id) {
  const lock = path(id) + '.lock';
  // A stranded claim is intentionally not retried automatically.
  await writeFile(lock, String(process.pid), { flag: 'wx', mode: 0o600 });
  const { unlink } = await import('node:fs/promises');
  let harness;
  try {
    const task = await load(id);
    if (task.status !== 'queued') throw new Error('Only queued tasks may be started');
    const model = process.env.OPENWORKER_MODEL;
    if (!model || !process.env.OPENAI_API_KEY) throw new Error('Set OPENWORKER_MODEL and OPENAI_API_KEY');
    const { Harness } = await import('@openworkerai/harness-sdk');
    task.status = 'running';
    task.startedAt = new Date().toISOString();
    await save(task);
    try {
      // Text-only bootstrap: no shell, file, browser, or other action tools.
      harness = await Harness.start({ stateDir: join(root, 'harness'), sandbox: 'off' });
      await harness.setModelProvider({
        name: 'OpenAI', api: 'responses',
        baseUrl: process.env.OPENWORKER_MODEL_URL || 'https://api.openai.com/v1',
        credentials: { apiKeyEnv: 'OPENAI_API_KEY', storage: 'memory' },
      });
      const agent = harness.createAgent({
        name: 'openworker-os-coordinator-v1',
        instructions: 'You are the OpenWorker OS coordinator. Produce a clear actionable result from the requested goal. Distinguish plans from completed actions. You have no external action tools; never claim to have executed them.',
        defaultModel: { provider: 'OpenAI', name: model },
        tools: [], planning: false, memory: false, scheduling: false,
      });
      const session = await agent.newSession();
      const result = await session.run(task.goal);
      task.status = result.status === 'completed' ? 'completed' : 'needs_review';
      task.output = result.finalOutput ?? null;
      task.runtimeStatus = result.status;
    } catch (error) {
      task.status = 'needs_review';
      task.error = String(error.message ?? error);
    }
    task.finishedAt = new Date().toISOString();
    await save(task);
    console.log(JSON.stringify(task, null, 2));
    if (task.status !== 'completed') process.exitCode = 1;
  } finally {
    try { if (harness) await harness.shutdown(); }
    finally { await unlink(lock); }
  }
}

try {
  switch (command) {
    case 'submit': {
      const goal = args.join(' ').trim();
      if (!goal) throw new Error('Provide a goal');
      const task = { id: randomUUID(), goal, status: 'queued', createdAt: new Date().toISOString() };
      await save(task);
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
    case 'help': console.log('OpenWorker OS v0.1 prototype\nsubmit <goal> | list | status <id> | run <id>'); break;
    default: throw new Error('Unknown command: ' + command);
  }
} catch (error) {
  console.error(error.message ?? error);
  process.exitCode = 1;
}
