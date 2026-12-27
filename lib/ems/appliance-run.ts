import type { Storage } from '../db/types';
import {
  bestStart,
  detectRuns,
  hourlyUse,
  idlePower,
  learnRuns,
  shownRunQ,
  type ApplianceDevice,
  type ApplianceLearn,
  type ApplianceView,
  type HourUse,
  type QuarterPower,
  type Run,
} from './appliances';
import { dayKind } from './holidays';
import { localTime } from './planner';

/**
 * 0.4.7: the big consumers in the shadow run. Reads the quarter
 * summaries of the plugs' power (only those signals), learns per
 * device once an hour, and works out the advice in every run.
 */

export const APPLIANCE_DAYS = 28;
const Q_MS = 900_000;

export interface Learned {
  learn: ApplianceLearn | null;
  hours: HourUse | null;
  /**
   * 0.5.6: the runs seen in the app's own quarters, for a device that
   * can wait: `profile-calm.ts` takes them out of the consumption profile.
   */
  runs?: Run[];
}

export function learnAppliances(
  storage: Storage,
  devices: readonly ApplianceDevice[],
  nowS: number,
  timeZone: string,
  days = APPLIANCE_DAYS
): Map<string, Learned> {
  const out = new Map<string, Learned>();
  // One plug at a time (memory): ± 2 700 quarter rows each, not all
  // plugs' rows at once.
  for (const d of devices) {
    if (d.role === 'off') continue;
    const qs: QuarterPower[] = storage
      .readAggregatesFor('quarter', [d.signalId], nowS - days * 86400, nowS)
      .map(a => ({ ts: a.ts, mean: a.n > 0 ? a.mean : null }));
    // 0.4.9 (owner, 12-12 "best belangrijk"): before the app's own
    // quarters, the hourly Insights blocks it caught up (backfill) count
    // too: each hour spread over its four quarters. Energy and start hour
    // come from both; the shape from the app's own quarters when it has
    // them (an hour is too coarse for the shape).
    const firstOwn = qs.reduce((m, q) => Math.min(m, q.ts), nowS);
    const hourly = storage
      .readInsightsFor([d.signalId], nowS - days * 86400, firstOwn)
      .filter(b => b.res === 3600 && b.ts + 3600 <= firstOwn);
    const coarse = detectRuns(
      hourly.flatMap(b =>
        [0, 1, 2, 3].map(k => ({ ts: b.ts + k * 900, mean: b.value }))
      ),
      10,
      4
    ).filter(r => !r.open);
    const fine = detectRuns(qs);
    // 0.6.9: the days there is data of. Divided by 28 a machine that ran
    // every other day did so 1.8 times a week for a new user, not 3.5:
    // Insights knows 14 days by the hour, a new plug even less.
    const seen = Math.min(
      days,
      Math.max(
        1,
        qs.filter(q => q.mean !== null).length / 96 + hourly.length / 24
      )
    );
    const learn = learnRuns(
      [...coarse, ...fine],
      seen,
      timeZone,
      fine.some(r => !r.open) ? fine : undefined
    );
    // 0.4.28: the same test as in learnRuns: nothing but hour means.
    const onlyHours = !fine.some(r => !r.open && r.cut !== true);
    const idleW = idlePower(qs);
    out.set(d.id, {
      learn:
        learn === null
          ? null
          : {
              ...learn,
              ...(onlyHours ? { hourly: true as const } : {}),
              days: Math.round(seen),
              runQ: shownRunQ({
                quarters: learn.quarters,
                ...(onlyHours ? { hourly: true as const } : {}),
              }),
              ...(idleW !== null ? { idleW } : {}),
            },
      hours:
        d.role === 'fixed' && qs.length > 0 ? hourlyUse(qs, timeZone) : null,
      ...(d.role === 'shift' && fine.length > 0 ? { runs: fine } : {}),
    });
  }
  return out;
}

export interface AdviceInput {
  /** €/kWh per quarter, index 0 = the current quarter. */
  prices: readonly number[];
  /** Start of the current quarter (ms). */
  quarterMs: number;
  /** Expected solar surplus per quarter (kWh). */
  surplusKwh?: readonly number[];
  /** What surplus is worth when exported, per quarter (€/kWh). */
  exportPrice?: readonly number[];
}

export function applianceViews(
  devices: readonly ApplianceDevice[],
  learned: ReadonlyMap<string, Learned>,
  input: AdviceInput | null
): ApplianceView[] {
  return devices.map(d => {
    const l = learned.get(d.id) ?? { learn: null, hours: null };
    let advice: ApplianceView['advice'] = null;
    if (d.role === 'shift' && l.learn !== null && input !== null) {
      const a = bestStart(l.learn.shape, input.prices, {
        ...(input.surplusKwh ? { surplusKwh: input.surplusKwh } : {}),
        ...(input.exportPrice ? { exportPrice: input.exportPrice } : {}),
      });
      if (a !== null) {
        advice = {
          ...a,
          startMs: input.quarterMs + a.startQ * Q_MS,
          // Only shown ("klaar ±"): how long it takes, not what it touches.
          endMs: input.quarterMs + (a.startQ + shownRunQ(l.learn)) * Q_MS,
          pricesEndMs: input.quarterMs + input.prices.length * Q_MS,
        };
      }
    }
    return {
      id: d.id,
      name: d.name,
      role: d.role,
      parent: d.parent,
      className: d.className,
      learn: l.learn,
      advice,
      hours: l.hours,
    };
  });
}

/**
 * Per plan row, the plugs that explain the house load then, with
 * their usual kWh in that quarter. A plug behind another one is left out
 * (its use is in that one already, owner, 12-12).
 */
export function rowDevices(
  views: readonly ApplianceView[],
  rowTimes: readonly number[],
  timeZone: string
): Array<Array<{ name: string; kwh: number }>> {
  const fixed = views.filter(
    v => v.role === 'fixed' && v.parent === null && v.hours !== null
  );
  return rowTimes.map(t => {
    if (fixed.length === 0) return [];
    const L = localTime(t, timeZone);
    const kind = dayKind(L, timeZone);
    const hour = Math.floor(L.slot / 4);
    const out: Array<{ name: string; kwh: number }> = [];
    for (const v of fixed) {
      const kwh = (v.hours![kind][hour] ?? 0) / 4;
      if (kwh >= 0.005) out.push({ name: v.name, kwh });
    }
    return out;
  });
}
