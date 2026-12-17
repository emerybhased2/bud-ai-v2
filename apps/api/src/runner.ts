import { Queue, Worker, type Job } from 'bullmq';
import { Redis } from 'ioredis';
import { mkdtemp, rm } from 'node:fs/promises';
import { tmpdir } from 'node:os';
import path from 'node:path';
import type { PrismaClient } from '@bloom/db';
import type { Message, Provider } from '@bloom/ai';
import { runAgent, type AgentEvent } from '@bloom/agent';
import type { SandboxDriver } from '@bloom/sandbox';
import { decryptSecret } from './crypto.js';

export type SandboxLike = SandboxDriver & { destroy?: () => Promise<void> };
export interface RunJob { runId: string; projectId: string; workspaceId: string; userId: string; conversationId: string; prompt: string; provider: string; model: string; maxSteps: number }
export interface RunnerDeps { prisma: PrismaClient; redisUrl: string; masterKey: string; providerFor: (id: string) => Provider; sandboxFactory: (dir: string) => Promise<SandboxLike>; concurrency?: number; queueName?: string }

export const QUEUE = 'agent-runs';
export const keys = {
  stream: (id: string) => `run:${id}:events`, abort: (id: string) => `run:${id}:abort`,
  approval: (id: string, call: string) => `run:${id}:approval:${call}`, lock: (projectId: string) => `project:${projectId}:runlock`,
};
export const newRedis = (url: string) => new Redis(url, { maxRetriesPerRequest: null });

export async function emit(r: Redis, runId: string, event: string, data: unknown) {
  await r.xadd(keys.stream(runId), '*', 'e', event, 'd', JSON.stringify(data));
}

export function createRunQueue(redis: Redis, name = QUEUE) { return new Queue<RunJob>(name, { connection: redis, defaultJobOptions: { removeOnComplete: 200, removeOnFail: 200, attempts: 1 } }); }

export function startWorker(deps: RunnerDeps) {
  const conn = newRedis(deps.redisUrl);
  const worker = new Worker<RunJob>(deps.queueName ?? QUEUE, job => processRun(job, deps, conn), { connection: newRedis(deps.redisUrl), concurrency: deps.concurrency ?? 4 });
  worker.on('error', () => { /* connection hiccups are retried by BullMQ */ });
  return { worker, close: async () => { await worker.close(); conn.disconnect(); } };
}

async function processRun(job: Job<RunJob>, d: RunnerDeps, r: Redis) {
  const j = job.data; const { prisma } = d;
  const ac = new AbortController();
  const poll = setInterval(async () => { if (await r.exists(keys.abort(j.runId))) ac.abort(); }, 400);
  const blocking = r.duplicate(); // dedicated connection for BLPOP
  const send = (e: string, data: unknown) => emit(r, j.runId, e, data);
  let sb: SandboxLike | undefined; let dir = '';
  let status: 'COMPLETED' | 'FAILED' | 'ABORTED' | 'MAX_STEPS' = 'FAILED', steps = 0, error: string | undefined, inTok = 0, outTok = 0;
  const keyRow = await prisma.providerKey.findUnique({ where: { workspaceId_provider: { workspaceId: j.workspaceId, provider: j.provider } } });
  const apiKey = keyRow ? decryptSecret(keyRow.encrypted, d.masterKey) : '';
  const audit = (action: string, detail?: object) => prisma.auditLog.create({ data: { workspaceId: j.workspaceId, userId: j.userId, action, detail } }).catch(() => {});
  try {
    if (!keyRow) throw new Error(`no ${j.provider} API key configured`);
    dir = await mkdtemp(path.join(tmpdir(), 'bloom-run-'));
    sb = await d.sandboxFactory(dir);
    const before = await prisma.projectFile.findMany({ where: { projectId: j.projectId } });
    for (const f of before) await sb.writeFile(f.path, f.content);
    const hist = await prisma.chatMessage.findMany({ where: { conversationId: j.conversationId }, orderBy: { createdAt: 'asc' } });
    const history = hist.map(h => h.data as unknown as Message);

    const res = await runAgent(j.prompt, {
      provider: d.providerFor(j.provider), model: j.model, callOpts: { apiKey, baseUrl: keyRow.baseUrl ?? process.env[`${j.provider.toUpperCase()}_BASE_URL`] }, sandbox: sb,
      maxSteps: j.maxSteps, signal: ac.signal, stream: true,
      onEvent: e => { if (e.type === 'usage') { inTok += e.inputTokens; outTok += e.outputTokens; } void send(e.type, e); },
      approve: async (call, reason) => {
        for (let i = 0; i < 300 && !ac.signal.aborted; i++) { // up to 5 min, in 1s slices so abort is honoured
          const v = await blocking.blpop(keys.approval(j.runId, call.id), 1);
          if (v) { const ok = v[1] === '1'; await audit('agent.approval', { runId: j.runId, tool: call.name, approved: ok, reason }); return ok; }
        }
        return false;
      },
      audit: a => void audit(`agent.${a.tool}`, { outcome: a.outcome, runId: j.runId }),
    }, history);
    steps = res.steps; status = res.reason === 'completed' ? 'COMPLETED' : res.reason === 'max_steps' ? 'MAX_STEPS' : res.reason === 'aborted' ? 'ABORTED' : 'FAILED';
    if (res.reason === 'error') error = 'agent error';
    // persist conversation (new messages only)
    const fresh = res.messages.slice(history.length);
    await prisma.chatMessage.createMany({ data: fresh.map((m, i) => ({ conversationId: j.conversationId, data: m as any, createdAt: new Date(Date.now() + i) })) });
    // sync sandbox -> DB
    const after = new Map<string, string>(); for (const f of await sb.listFiles()) { try { after.set(f, await sb.readFile(f)); } catch { /* unreadable/binary */ } }
    const beforeMap = new Map(before.map(f => [f.path, f.content]));
    const deletes = [...beforeMap.keys()].filter(k => !after.has(k));
    const changed = [...after].filter(([k, v]) => beforeMap.get(k) !== v && Buffer.byteLength(v) < 2_000_000);
    await prisma.$transaction([
      prisma.projectFile.deleteMany({ where: { projectId: j.projectId, path: { in: deletes } } }),
      ...changed.map(([p, content]) => prisma.projectFile.upsert({ where: { projectId_path: { projectId: j.projectId, path: p } }, create: { projectId: j.projectId, path: p, content }, update: { content } })),
    ]);
    await send('files_synced', { changed: changed.map(c => c[0]), deleted: deletes });
  } catch (e: any) {
    error = String(e.message).replaceAll(apiKey || '\0', '[REDACTED]'); await send('error', { error });
  } finally {
    clearInterval(poll); blocking.disconnect();
    await sb?.destroy?.().catch(() => {}); if (dir) await rm(dir, { recursive: true, force: true });
    const cost = Math.max(1, Math.ceil((inTok + outTok) / 1000));
    await prisma.$transaction([
      prisma.agentRun.update({ where: { id: j.runId }, data: { status, steps, error, finishedAt: new Date() } }),
      prisma.usageRecord.create({ data: { workspaceId: j.workspaceId, provider: j.provider, model: j.model, inputTokens: inTok, outputTokens: outTok } }),
      prisma.workspace.update({ where: { id: j.workspaceId }, data: { credits: { decrement: cost } } }),
    ]);
    await audit('agent.run', { runId: j.runId, status });
    await send('end', { status });
    await r.expire(keys.stream(j.runId), 86400); await r.del(keys.abort(j.runId));
    const lock = await r.get(keys.lock(j.projectId)); if (lock === j.runId) await r.del(keys.lock(j.projectId));
  }
}
