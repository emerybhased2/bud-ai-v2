import path from 'node:path';
import os from 'node:os';
import type { Redis } from 'ioredis';
import type { PrismaClient } from '@bloom/db';
import type { SandboxLike } from './runner.js';

export const MARKER = '.bloom-synced';
export const workspacesDir = () => process.env.WORKSPACES_DIR ?? path.join(os.tmpdir(), 'bloom-workspaces');
export const usedKey = (projectId: string) => `ws:${projectId}:used`;
export const IDLE_SECONDS = 900;
export type WorkspaceFactory = (dir: string, projectId: string) => Promise<SandboxLike & { persistent?: boolean }>;

const chains = new Map<string, Promise<unknown>>();
/** serialize syncs per project within this process */
function serial<T>(projectId: string, fn: () => Promise<T>): Promise<T> {
  const next = (chains.get(projectId) ?? Promise.resolve()).catch(() => {}).then(fn); chains.set(projectId, next); return next;
}
const syncable = (f: string) => f !== MARKER && !f.split('/').some(seg => seg === '.bloom-tmp');

/** DB -> workspace dir: write files that are missing or differ. Creates the marker that permits syncOut. */
export function syncIn(prisma: PrismaClient, projectId: string, sb: SandboxLike) {
  return serial(projectId, async () => {
    for (const f of await prisma.projectFile.findMany({ where: { projectId } })) {
      const cur = await sb.readFile(f.path).catch(() => null);
      if (cur !== f.content) await sb.writeFile(f.path, f.content);
    }
    await sb.writeFile(MARKER, new Date().toISOString());
  });
}
/** workspace dir -> DB (adds/changes/deletes). Refuses to run before a successful syncIn (so a lost dir can never wipe the DB). */
export function syncOut(prisma: PrismaClient, projectId: string, sb: SandboxLike) {
  return serial(projectId, async () => {
    if ((await sb.readFile(MARKER).catch(() => null)) == null) return { changed: [] as string[], deleted: [] as string[] };
    const before = new Map((await prisma.projectFile.findMany({ where: { projectId } })).map(f => [f.path, f.content]));
    const after = new Map<string, string>();
    for (const f of (await sb.listFiles()).filter(syncable)) { try { const c = await sb.readFile(f); if (c.length < 1_000_000 && !c.includes('\0')) after.set(f, c); } catch { /* unreadable */ } }
    const deleted = [...before.keys()].filter(k => !after.has(k));
    const changed = [...after].filter(([k, v]) => before.get(k) !== v);
    if (deleted.length || changed.length) await prisma.$transaction([
      prisma.projectFile.deleteMany({ where: { projectId, path: { in: deleted } } }),
      ...changed.map(([p, content]) => prisma.projectFile.upsert({ where: { projectId_path: { projectId, path: p } }, create: { projectId, path: p, content }, update: { content } })),
      prisma.project.update({ where: { id: projectId }, data: {} }),
    ]);
    return { changed: changed.map(c => c[0]), deleted };
  });
}
/** Get the project's (persistent) workspace, synced from the DB, and mark it active. */
export async function openWorkspace(d: { prisma: PrismaClient; redis: Redis; factory: WorkspaceFactory }, projectId: string) {
  await d.redis.set(usedKey(projectId), '1', 'EX', IDLE_SECONDS); // mark active BEFORE creating the container so the idle reaper can't race it
  const sb = await d.factory(path.join(workspacesDir(), projectId), projectId);
  await syncIn(d.prisma, projectId, sb);
  return sb;
}
