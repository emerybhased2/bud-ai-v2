import { describe, it, expect, beforeAll, afterAll } from 'vitest';
import { PrismaClient } from '@bloom/db'; import { buildApp } from './app.js';
const prisma = new PrismaClient(); const sfx = Date.now(); let calls = 0;
const zen = { data: [
  { id: 'big-pickle', type: 'chat', name: 'Big Pickle', recommended_api: 'chat-completions', capabilities: { tools: { supported: true } }, cost: { text: { input: { price: 0 }, output: { price: 0 } } }, limit: { context: 200000 } },
  { id: 'gpt-5', type: 'chat', recommended_api: 'responses', capabilities: { tools: { supported: true } }, cost: { text: { input: { price: 1 }, output: { price: 2 } } } },
  { id: 'cheap-paid', type: 'chat', recommended_api: 'chat-completions', capabilities: { tools: { supported: true } }, cost: { text: { input: { price: 0 }, output: { price: 1 } } } },
  { id: 'free-no-tools', type: 'chat', recommended_api: 'chat-completions', capabilities: { tools: { supported: false } }, cost: { text: { input: { price: 0 }, output: { price: 0 } } } },
  { id: 'free-responses-only', type: 'chat', recommended_api: 'responses', capabilities: { tools: { supported: true } }, cost: { text: { input: { price: 0 }, output: { price: 0 } } } }] };
let app: Awaited<ReturnType<typeof buildApp>>;
beforeAll(async () => { app = await buildApp({ prisma, masterKey: 'test-master-key-1234567890', queueName: `q-${Math.random()}`, fetchImpl: (async () => { calls++; return Response.json(zen); }) as typeof fetch }); });
afterAll(async () => { await prisma.workspace.deleteMany({ where: { name: { contains: String(sfx) } } }); await prisma.user.deleteMany({ where: { email: { endsWith: `${sfx}@c.dev` } } }); await app.close(); await prisma.$disconnect(); });
describe('OpenCode Zen free models', () => {
  it('catalogue keeps only free, tool-capable chat-completions models, cached; opencode key accepted', async () => {
    const a = (await app.inject({ method: 'POST', url: '/auth/register', payload: { email: `a${sfx}@c.dev`, password: 'password123', name: String(sfx) } })).json(); const h = { authorization: `Bearer ${a.token}` };
    const r = await app.inject({ method: 'GET', url: '/catalog/opencode-free', headers: h }); expect(r.json()).toEqual([{ id: 'big-pickle', name: 'Big Pickle', context: 200000 }]);
    await app.inject({ method: 'GET', url: '/catalog/opencode-free', headers: h }); expect(calls).toBe(1);
    expect((await app.inject({ method: 'GET', url: '/catalog/opencode-free' })).statusCode).toBe(401);
    expect((await app.inject({ method: 'PUT', url: `/workspaces/${a.workspaceId}/provider-keys/opencode`, headers: h, payload: { apiKey: 'oc-key-1234567890' } })).statusCode).toBe(200);
    expect((await app.inject({ method: 'GET', url: `/workspaces/${a.workspaceId}/provider-keys`, headers: h })).json()[0]).toMatchObject({ provider: 'opencode', hint: expect.stringContaining('7890') });
  });
});
