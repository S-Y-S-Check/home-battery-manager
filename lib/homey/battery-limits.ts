/**
 * 0.3.8: the lower and upper limit for the battery from tab
 * Instellingen, checked as the device's own sliders allow them
 * (Ontlaadlimiet 5–50 %, Oplaadlimiet 50–100 %, whole numbers, lower below
 * upper). These are the battery's limits in Homey, apart from "Minimale
 * ontlaad-SOC" in the Sunpura Plus app (the owner tested 08-12). null when not
 * valid.
 */
export function limitsFrom(
  body: unknown
): { minSocPct: number; maxSocPct: number } | null {
  const b = (typeof body === 'object' && body !== null ? body : {}) as {
    minSocPct?: unknown;
    maxSocPct?: unknown;
  };
  if (b.minSocPct === null || b.maxSocPct === null) return null;
  if (b.minSocPct === '' || b.maxSocPct === '') return null;
  const min = Number(b.minSocPct);
  const max = Number(b.maxSocPct);
  if (!Number.isInteger(min) || !Number.isInteger(max)) return null;
  if (min < 5 || min > 50 || max < 50 || max > 100 || min >= max) return null;
  return { minSocPct: min, maxSocPct: max };
}
