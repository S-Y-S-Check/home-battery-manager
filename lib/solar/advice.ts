/**
 * 0.4.27 (owner, 13-12: "een advies hoeveel % je moet invullen"): two
 * answers about the setting "Zonverwachting meetellen voor … %".
 *  1. How much of the expected sun came: over the last weeks together,
 *     and on 9 of 10 days. That low value is the cautious choice, not the
 *     cheapest one, so it is told but not advised.
 *  2. What each percentage would have earned: every past day planned
 *     again (`lib/ems/solar-replay.ts`). Another percentage is advised only
 *     with at least 14 days and a gain that is worth it and not luck.
 */

export function quantile(xs: readonly number[], p: number): number {
  const s = [...xs].sort((a, b) => a - b);
  const i = (s.length - 1) * p;
  const l = Math.floor(i);
  const a = s[l]!;
  return a + (s[Math.min(l + 1, s.length - 1)]! - a) * (i - l);
}

export interface SolarShare {
  /** Days with enough expected sun, at most the last 28. */
  days: number;
  /** Days needed before the percentages are given. */
  need: number;
  /** Sum measured ÷ sum expected, %; null with too few days. */
  meanPct: number | null;
  /** Reached on 9, 5 and 1 of 10 days, %. */
  p10: number | null;
  p50: number | null;
  p90: number | null;
  /** Looking back: days that reached the low value known then, of how many. */
  hit: number;
  of: number;
}

export const SHARE_WINDOW = 28;
export const SHARE_MIN = 14;
/** kWh: a day with less expected sun says nothing in %. */
export const SHARE_MIN_KWH = 0.2;

export function solarShare(
  list: ReadonlyArray<{ meas: number; pred: number }>
): SolarShare {
  const all = list.filter(d => d.pred >= SHARE_MIN_KWH);
  const ratio = all.map(d => d.meas / d.pred);
  const last = all.slice(-SHARE_WINDOW);
  if (last.length < SHARE_MIN) {
    return {
      days: last.length,
      need: SHARE_MIN,
      meanPct: null,
      p10: null,
      p50: null,
      p90: null,
      hit: 0,
      of: 0,
    };
  }
  let hit = 0;
  for (let j = SHARE_MIN; j < all.length; j++) {
    const before = ratio.slice(Math.max(0, j - SHARE_WINDOW), j);
    if (ratio[j]! >= quantile(before, 0.1)) hit++;
  }
  const r = ratio.slice(-SHARE_WINDOW);
  const pct = (x: number): number => Math.round(x * 100);
  return {
    days: last.length,
    need: SHARE_MIN,
    meanPct: pct(
      last.reduce((s, d) => s + d.meas, 0) /
        last.reduce((s, d) => s + d.pred, 0)
    ),
    p10: pct(quantile(r, 0.1)),
    p50: pct(quantile(r, 0.5)),
    p90: pct(quantile(r, 0.9)),
    hit,
    of: all.length - SHARE_MIN,
  };
}

/** The percentages every past day is planned with. */
export const REPLAY_PCTS = [50, 75, 100, 125] as const;
/** The way that knew the sun exactly ("m" = measured). */
export const REPLAY_MEASURED = 'm';

/** Net € of one past day per percentage ('50' …) and with 'm'. */
export interface ReplayDay {
  date: string;
  net: Record<string, number>;
}

export interface EuroAdvice {
  /** Days planned again, at most the last 28. */
  days: number;
  need: number;
  /** The setting now, %. */
  current: number;
  /** € per day each percentage cost more than the cheapest one. */
  extra: Record<string, number>;
  /** € per day a perfect forecast would have saved on the cheapest one. */
  perfect: number | null;
  /** The cheapest percentage, and what it saves per day on the setting. */
  best: number | null;
  gain: number;
  /** Days on which it was cheaper. */
  wins: number;
  /** Worth changing the setting for. */
  change: boolean;
  /**
   * few: too few days; best: the setting is (nearest to) the cheapest;
   * small: less than 2 cents a day; unsure: more, but not often enough;
   * far: the setting is not near a percentage that was worked out.
   */
  why: 'few' | 'best' | 'small' | 'unsure' | 'far' | 'better';
}

export const EURO_WINDOW = 28;
export const EURO_MIN_DAYS = 14;
export const EURO_MIN_GAIN = 0.02;
const FAR_PCT = 15;

const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/**
 * 0.5.6: is a gain per day worth it and not luck? `diff` = per day what
 * the value in use cost more than the other one (€). Sure when the mean is
 * above twice its standard error and the other one was cheaper on at least
 * 60 % of the days. Also for the recalculation of the plan settings
 * (`lib/ems/tune.ts`).
 */
export function gainStats(diff: readonly number[]): {
  gain: number;
  wins: number;
  sure: boolean;
} {
  const n = diff.length;
  if (n === 0) return { gain: 0, wins: 0, sure: false };
  const gain = diff.reduce((s, x) => s + x, 0) / n;
  const sd = Math.sqrt(
    diff.reduce((s, x) => s + (x - gain) ** 2, 0) / Math.max(1, n - 1)
  );
  const wins = diff.filter(x => x > 0.001).length;
  const sure = gain > (2 * sd) / Math.sqrt(n) && wins >= 0.6 * n;
  return { gain, wins, sure };
}

export function euroAdvice(
  all: readonly ReplayDay[],
  current: number
): EuroAdvice {
  const days = all
    .filter(d => REPLAY_PCTS.every(p => Number.isFinite(d.net[p])))
    .slice(-EURO_WINDOW);
  const n = days.length;
  const base = { days: n, need: EURO_MIN_DAYS, current };
  if (n === 0) {
    return {
      ...base,
      extra: {},
      perfect: null,
      best: null,
      gain: 0,
      wins: 0,
      change: false,
      why: 'few',
    };
  }
  const mean = (key: number | string): number =>
    days.reduce((s, d) => s + d.net[key]!, 0) / n;
  // The cheapest; when equal, the one nearest to 100 %.
  const best = [...REPLAY_PCTS]
    .sort((a, b) => Math.abs(a - 100) - Math.abs(b - 100))
    .reduce((a, b) => (mean(b) < mean(a) - 1e-9 ? b : a));
  const near = [...REPLAY_PCTS].reduce((a, b) =>
    Math.abs(b - current) < Math.abs(a - current) ? b : a
  );
  const { gain, wins, sure } = gainStats(
    days.map(d => d.net[near]! - d.net[best]!)
  );
  const why: EuroAdvice['why'] =
    n < EURO_MIN_DAYS
      ? 'few'
      : Math.abs(near - current) > FAR_PCT
        ? 'far'
        : best === near
          ? 'best'
          : gain < EURO_MIN_GAIN
            ? 'small'
            : sure
              ? 'better'
              : 'unsure';
  return {
    ...base,
    extra: Object.fromEntries(
      REPLAY_PCTS.map(p => [p, r3(mean(p) - mean(best))])
    ),
    perfect: days.every(d => Number.isFinite(d.net[REPLAY_MEASURED]))
      ? r3(mean(best) - mean(REPLAY_MEASURED))
      : null,
    best,
    gain: r3(gain),
    wins,
    change: why === 'better',
    why,
  };
}
