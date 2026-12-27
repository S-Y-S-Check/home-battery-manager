import { completeDay, type DayLike } from './steering';
import type { PerfectSource } from './strategies';

/**
 * 0.5.6: "how close to perfect?". Afterwards everything is known: the
 * prices, the use and the sun. The strategy comparison (`strategies.ts`)
 * already makes the plan with that knowledge, with the plan rules and since
 * 0.5.6 also without them; the lower of the two is "perfect". Beside it:
 * what the app's own plan came to and what really happened (the day table,
 * `evaluate.ts`), all as € saved against the same day without a battery.
 *
 * Nothing is calculated here: two kept lists are joined by date.
 *
 * Pure: no Homey, no clock, no I/O.
 */

/** Perfect must have saved at least this much (€) for a percentage. */
export const PERFECT_MIN_EUR = 0.02;
/** The meter this much (€) cheaper than perfect: the model does not fit. */
export const PERFECT_OFF_EUR = 0.01;

export interface PerfectDay {
  date: string;
  /** € saved against no battery: perfect, the app's plan, the meter. */
  best: number;
  app: number;
  real: number | null;
  /** Share of what perfect saved (%); null when that was under 2 cents. */
  appPct: number | null;
  realPct: number | null;
  /**
   * In the sums; false: incomplete, another number of quarters, off, or
   * (0.6.9) the two lists worked it out with other battery settings.
   */
  counts: boolean;
  /** The meter was more than a cent cheaper than perfect. */
  off: boolean;
}

/** A day of the day table, with the settings it was worked out with. */
export type PerfectEval = DayLike & { key?: string };

export interface PerfectView {
  /** Every day both lists have, oldest first. */
  days: PerfectDay[];
  yesterday: PerfectDay | null;
  /** Over the days that count; null without any. */
  sum: {
    n: number;
    best: number;
    app: number;
    real: number | null;
    appPct: number | null;
    realPct: number | null;
  } | null;
  /** Days still to be worked out (one per plan run). */
  todo: number;
}

/**
 * 0.6.9: a kept day of the day table is not done again after a change of the
 * reserve or the battery, the strategies are: then they do not match.
 */
const otherSettings = (d: PerfectEval, p: PerfectSource): boolean =>
  d.key !== undefined && p.model !== undefined && d.key !== p.model;

const r2 = (x: number): number => Math.round(x * 100) / 100 + 0;

const pctOf = (part: number | null, whole: number): number | null =>
  part === null || whole < PERFECT_MIN_EUR - 1e-9
    ? null
    : Math.round((part / whole) * 100);

export function perfectView(
  evals: readonly PerfectEval[],
  perfect: readonly PerfectSource[] | undefined,
  yesterday: string,
  todo = 0
): PerfectView {
  const byDate = new Map(evals.map(d => [d.date, d]));
  const days: PerfectDay[] = [];
  for (const p of [...(perfect ?? [])].sort((a, b) =>
    a.date < b.date ? -1 : 1
  )) {
    const d = byDate.get(p.date);
    const nets = [p.best, p.rules].filter(
      (x): x is number => typeof x === 'number' && Number.isFinite(x)
    );
    if (d === undefined || nets.length === 0) continue;
    const net = Math.min(...nets);
    const none = d.none.cost;
    const best = none - net;
    const app = none - d.app.net;
    const real = d.measured === null ? null : none - d.measured.net;
    const off =
      d.measured !== null && d.measured.net < net - PERFECT_OFF_EUR - 1e-9;
    days.push({
      date: p.date,
      best: r2(best),
      app: r2(app),
      real: real === null ? null : r2(real),
      appPct: pctOf(app, best),
      realPct: pctOf(real, best),
      counts:
        completeDay(d) &&
        d.quarters === p.quarters &&
        !off &&
        !otherSettings(d, p),
      off,
    });
  }
  const ok = days.filter(d => d.counts);
  const total = (f: (d: PerfectDay) => number | null): number | null =>
    ok.reduce<number | null>((s, d) => {
      const x = f(d);
      return s === null || x === null ? null : s + x;
    }, 0);
  const best = total(d => d.best) ?? 0;
  const app = total(d => d.app) ?? 0;
  const real = total(d => d.real);
  return {
    days,
    yesterday: days.find(d => d.date === yesterday) ?? null,
    sum:
      ok.length === 0
        ? null
        : {
            n: ok.length,
            best: r2(best),
            app: r2(app),
            real: real === null ? null : r2(real),
            appPct: pctOf(app, best),
            realPct: pctOf(real, best),
          },
    todo,
  };
}
