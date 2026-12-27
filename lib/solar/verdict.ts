/**
 * 0.4.27: one rule for every
 * correction of the solar forecast: it is used only when looking back it
 * was better over the same days, and it never makes the day total worse.
 * Each day is judged with what the app knew before that day.
 *
 * ◐ The thresholds are a choice, not a measured fact: 10 days, 5 % less
 * error, better on 55 % of the days. Once used it stays on as long as it is
 * not worse, so it does not switch to and fro every night.
 */

export interface Verdict {
  used: boolean;
  /** Days it was judged on. */
  days: number;
  /** Days needed before it can be used. */
  need: number;
  /** Mean error per day (kWh) without and with the correction. */
  before: number;
  after: number;
  /** Days on which it was better. */
  wins: number;
  why: 'few' | 'better' | 'same' | 'worse' | 'total';
}

export interface VerdictRule {
  minDays: number;
  /** Least gain to switch on (share of the error). */
  gain: number;
  /** Least gain to stay on. */
  keep: number;
  /** Least share of the days that got better. */
  wins: number;
}

export const RULE: VerdictRule = {
  minDays: 10,
  gain: 0.05,
  keep: 0,
  wins: 0.55,
};

/** An error without (`before`) and with (`after`) the correction. */
export interface ErrorPair {
  before: number;
  after: number;
}

/** kWh per day the total may differ anyhow (rounding of the factors). */
const TOTAL_SLACK = 0.01;

const r3 = (x: number): number => Math.round(x * 1000) / 1000;

export function verdict(
  pairs: readonly ErrorPair[],
  wasUsed: boolean,
  rule: VerdictRule = RULE,
  /** Mean error of the day total (kWh): may not get over 2 % worse. */
  total?: ErrorPair
): Verdict {
  const days = pairs.length;
  const mean = (f: (p: ErrorPair) => number): number =>
    days === 0 ? 0 : pairs.reduce((s, p) => s + f(p), 0) / days;
  const before = mean(p => p.before);
  const after = mean(p => p.after);
  const wins = pairs.filter(p => p.after < p.before - 1e-9).length;
  const out = {
    days,
    need: rule.minDays,
    before: r3(before),
    after: r3(after),
    wins,
  };
  if (days < rule.minDays) return { used: false, ...out, why: 'few' };
  if (total && total.after > total.before * 1.02 + TOTAL_SLACK) {
    return { used: false, ...out, why: 'total' };
  }
  const gain = before > 0 ? 1 - after / before : 0;
  if (gain < 0) return { used: false, ...out, why: 'worse' };
  const ok = wasUsed
    ? gain >= rule.keep
    : gain >= rule.gain && wins >= rule.wins * days;
  return { used: ok, ...out, why: ok ? 'better' : 'same' };
}
