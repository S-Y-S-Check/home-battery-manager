import type { LearnResult } from './learner';
import type { ConsumptionProfile } from './planner';
import type { CalmInfo } from './profile-calm';
import type { TempView } from './profile-temp';

/**
 * 0.4.27 (owner, 10-12 "grafieken"): the consumption profile the plan
 * counts with (`learner.ts`), per hour instead of per quarter, for the chart
 * on tab Apparaten: the usual working day, the usual weekend day and the
 * last day the app measured. Only shows; the plan keeps the quarters.
 *
 * Pure: no Homey, no clock.
 */

const HOURS = 24;

export interface ProfileView {
  /** Mean W per hour of the day; null without a day of that kind. */
  werkdag: Array<number | null> | null;
  weekend: Array<number | null> | null;
  /** Days behind each line. */
  n: { werkdag: number; weekend: number };
  /** How many of those come from Homey Insights (before the app recorded). */
  insights: number;
  /** kWh of such a day. */
  kwh: { werkdag: number | null; weekend: number | null };
  /** The newest day the app measured itself. */
  last: { date: string; load: Array<number | null> } | null;
  /**
   * 0.5.6: what "Slim verbruiksprofiel" did with this profile, one
   * entry per part, for the lines under the chart.
   */
  tune?: ProfileTune;
}

export interface ProfileTune {
  /** The switch on tab Instellingen. */
  smart: boolean;
  /** Outliers cut off and given back (`profile-calm.ts`). */
  cap: CalmInfo['cap'];
  /** Runs of devices that can wait kept apart, with the devices' names. */
  runs: CalmInfo['runs'] & { names: string[] };
  /**
   * The outside temperature (`profile-temp.ts`), set by the plan run after
   * the planner input is made; absent until then.
   */
  temp?: TempView;
}

/** The tune entry from the calm profile's info and the plugs' names. */
export function profileTune(
  smart: boolean,
  info: CalmInfo,
  nameOf: (id: string) => string | undefined
): ProfileTune {
  return {
    smart,
    cap: { ...info.cap },
    runs: {
      ...info.runs,
      ids: [...info.runs.ids],
      names: info.runs.ids.map(id => nameOf(id) ?? id),
    },
  };
}

/** 96 quarters → 24 hourly means; an hour without a value is null. */
export function hourly(
  load: ReadonlyArray<number | null>
): Array<number | null> {
  return Array.from({ length: HOURS }, (_, h) => {
    const vals = load
      .slice(h * 4, h * 4 + 4)
      .filter((v): v is number => v !== null && Number.isFinite(v));
    return vals.length
      ? Math.round(vals.reduce((s, v) => s + v, 0) / vals.length)
      : null;
  });
}

/** kWh of a day of quarters (W), a gap filled with the mean of the rest. */
function dayKwh(load: ReadonlyArray<number | null>): number | null {
  const vals = load.filter(
    (v): v is number => v !== null && Number.isFinite(v)
  );
  if (vals.length === 0) return null;
  const meanW = vals.reduce((s, v) => s + v, 0) / vals.length;
  return Math.round(((meanW * 24) / 1000) * 10) / 10;
}

/**
 * `tuned` (0.5.6): the profile the plan counts with when that is not the
 * learner's own, and what was done to it; the lines then show that one.
 */
export function profileView(
  r: LearnResult,
  tuned?: { profile: ConsumptionProfile; tune: ProfileTune }
): ProfileView | null {
  if (r.used.length === 0) return null;
  const profile = tuned?.profile ?? r.profile;
  const used = new Set(r.used);
  const line = (k: 'werkdag' | 'weekend'): Array<number | null> | null =>
    r.n[k] > 0 ? hourly(profile[k]) : null;
  const last = r.days.filter(d => d.source === 'quarters').pop();
  return {
    werkdag: line('werkdag'),
    weekend: line('weekend'),
    n: { ...r.n },
    insights: r.days.filter(d => d.source === 'insights' && used.has(d.date))
      .length,
    kwh: {
      werkdag: r.n.werkdag > 0 ? dayKwh(profile.werkdag) : null,
      weekend: r.n.weekend > 0 ? dayKwh(profile.weekend) : null,
    },
    last: last ? { date: last.date, load: hourly(last.load) } : null,
    ...(tuned ? { tune: tuned.tune } : {}),
  };
}
