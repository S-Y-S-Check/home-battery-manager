import type { SocLimits } from '../session';

/**
 * 0.6.9: the charge limits of a battery, kept with its device: the S2400 does
 * not say which it holds, so after a start of the app they were 10 and 100 %
 * again, on the tiles, in the plan and in the next order. Pure.
 */

const pct = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) && v >= 0 && v <= 100 ? v : null;

/** What the device kept; null for what it did not, or not as a percentage. */
export function keptLimits(raw: unknown): SocLimits {
  const o = (typeof raw === 'object' && raw !== null ? raw : {}) as Partial<
    Record<keyof SocLimits, unknown>
  >;
  const minSoc = pct(o.minSoc);
  const maxSoc = pct(o.maxSoc);
  // A pair that leaves nothing to do was never set through the app.
  return minSoc !== null && maxSoc !== null && minSoc >= maxSoc
    ? { minSoc: null, maxSoc: null }
    : { minSoc, maxSoc };
}

/** Why the limits are refused. */
export function limitsText(
  minSoc: number,
  maxSoc: number
): { en: string; nl: string } {
  return {
    en: `The discharge limit (${minSoc}%) must be lower than the charge limit (${maxSoc}%).`,
    nl: `De ontlaadlimiet (${minSoc} %) moet lager zijn dan de laadlimiet (${maxSoc} %).`,
  };
}
