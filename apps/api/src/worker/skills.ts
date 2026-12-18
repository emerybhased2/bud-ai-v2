import type { PrismaClient } from '@bloom/db';
const MAX_INLINE = 6000;
/** Skills whose trigger keywords appear in the task are inlined; the rest are listed and loaded on demand via use_skill. */
export async function skillsFor(prisma: PrismaClient, workspaceId: string, prompt: string) {
  const all = await prisma.skill.findMany({ where: { workspaceId, enabled: true }, orderBy: { name: 'asc' } }); const p = prompt.toLowerCase();
  const matched = all.filter(s => s.triggers.some(t => t.trim() && p.includes(t.trim().toLowerCase())));
  let used = 0; const inline = matched.filter(s => (used += s.instructions.length) <= MAX_INLINE);
  return { all, inline, rest: all.filter(s => !inline.includes(s)) };
}
export function skillsBlock(s: Awaited<ReturnType<typeof skillsFor>>): string {
  const L: string[] = [];
  if (s.inline.length) L.push('## Skills that apply to this task (follow them)', ...s.inline.map(k => `### ${k.name}\n${k.instructions}`));
  if (s.rest.length) L.push('## Other available skills (call use_skill to load one when relevant)', ...s.rest.map(k => `- ${k.name}: ${k.description}`));
  return L.join('\n\n');
}
