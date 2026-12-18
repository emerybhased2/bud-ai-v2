export interface Plan { id: string; name: string; monthlyCredits: number; maxProjects: number; maxSteps: number; maxMembers: number }
export const PLANS: Record<string, Plan> = {
  free: { id: 'free', name: 'Free', monthlyCredits: 1000, maxProjects: 3, maxSteps: 25, maxMembers: 1 },
  pro: { id: 'pro', name: 'Pro', monthlyCredits: 20000, maxProjects: 100, maxSteps: 50, maxMembers: 5 },
  team: { id: 'team', name: 'Team', monthlyCredits: 100000, maxProjects: 1000, maxSteps: 50, maxMembers: 50 },
};
export const planOf = (id: string) => PLANS[id] ?? PLANS.free;
/** env STRIPE_PRICE_PRO / STRIPE_PRICE_TEAM map checkout to plans */
export const priceFor = (plan: string) => process.env[`STRIPE_PRICE_${plan.toUpperCase()}`];
export const planForPrice = (price?: string) => Object.keys(PLANS).find(p => p !== 'free' && priceFor(p) === price);

/** Free plan: top credits back up to the monthly allowance every 30 days (paid plans are credited by Stripe's invoice.paid). Atomic: only one concurrent caller wins. */
export async function refreshFreeCredits(prisma: { workspace: { updateMany: Function; findUniqueOrThrow: Function } }, ws: { id: string; plan: string; credits: number; creditsResetAt: Date }) {
  if (ws.plan !== 'free' || Date.now() - ws.creditsResetAt.getTime() < 30 * 86_400_000) return ws.credits;
  const r = await prisma.workspace.updateMany({ where: { id: ws.id, plan: 'free', creditsResetAt: ws.creditsResetAt }, data: { credits: Math.max(ws.credits, PLANS.free.monthlyCredits), creditsResetAt: new Date() } });
  return r.count ? Math.max(ws.credits, PLANS.free.monthlyCredits) : (await prisma.workspace.findUniqueOrThrow({ where: { id: ws.id } })).credits;
}
