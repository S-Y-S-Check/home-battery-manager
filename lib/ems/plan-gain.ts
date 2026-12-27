import type { PlanResult } from './planner';

/**
 * 0.5.6: what a plan is expected to earn against only self-consumption with
 * the same backup reserve, per 24 hours (€); null without totals (a plan
 * that could not be made). Both are judged net: the cost less the worth of
 * the charge left at the end, as the planner itself counts.
 *
 * Pure: no Homey, no clock.
 */
export function expectedGainPerDay(plan: PlanResult): number | null {
  const self = plan.refRes ?? plan.ref;
  if (plan.plan === null || self === null || !(plan.n > 0)) return null;
  return ((self.netEur - plan.plan.netEur) * 96) / plan.n;
}
