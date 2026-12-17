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
