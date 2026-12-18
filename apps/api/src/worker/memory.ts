import type { PrismaClient } from '@bloom/db';

const STOP = new Set(['the', 'and', 'for', 'that', 'this', 'with', 'from', 'have', 'are', 'was', 'you', 'your', 'about', 'what', 'when', 'will', 'can', 'not', 'has', 'how', 'all', 'any', 'get', 'its', 'our', 'out', 'who', 'please']);
export const tokens = (s: string) => [...new Set(s.toLowerCase().split(/[^a-z0-9äöüßéèàçñ]+/).filter(w => w.length >= 3 && !STOP.has(w)))];

/** Keyword-overlap retrieval (no embeddings are claimed): score = distinct query-term hits, tag hits count double, slight recency bonus. */
export async function recall(prisma: PrismaClient, workspaceId: string, query: string, limit = 5) {
  const q = tokens(query); if (!q.length) return [];
  const rows = await prisma.memory.findMany({ where: { workspaceId }, orderBy: { createdAt: 'desc' }, take: 500 });
  const now = Date.now();
  const scored = rows.map(m => { const body = m.content.toLowerCase(); const tags = m.tags.map(t => t.toLowerCase()); let s = 0; for (const t of q) { if (body.includes(t)) s += 1; if (tags.some(g => g.includes(t))) s += 2; } return { m, s: s + (s > 0 ? Math.max(0, 0.5 - (now - m.createdAt.getTime()) / (1000 * 3600 * 24 * 365)) : 0) }; })
    .filter(x => x.s > 0).sort((a, b) => b.s - a.s).slice(0, limit).map(x => x.m);
  if (scored.length) await prisma.memory.updateMany({ where: { id: { in: scored.map(m => m.id) } }, data: { lastUsedAt: new Date() } });
  return scored;
}
export async function remember(prisma: PrismaClient, workspaceId: string, content: string, tags: string[] = [], source = 'agent') {
  const text = content.trim().slice(0, 2000); if (!text) throw new Error('nothing to remember');
  const dup = await prisma.memory.findFirst({ where: { workspaceId, content: text } }); if (dup) return dup;
  if ((await prisma.memory.count({ where: { workspaceId } })) >= 1000) throw new Error('memory is full (1000 entries); delete some in Worker → Memory');
  return prisma.memory.create({ data: { workspaceId, content: text, tags: tags.map(t => t.trim().toLowerCase()).filter(Boolean).slice(0, 8), source } });
}
