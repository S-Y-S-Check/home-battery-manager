import type { Run } from './appliances';
import { branch, groupTree, type PlugParents } from './group-tree';
import { dayKind, kindOfDay, type DayKind } from './holidays';
import type { DayLoad, LearnConfig, LearnResult } from './learner';
import { localTime, type ConsumptionProfile } from './planner';

/**
 * 0.5.6 ("Slim verbruiksprofiel"): a calmer consumption profile from
 * the days the learner already has (`learner.ts`), in two parts that each
 * keep the energy of the day:
 *
 * - Outliers: a quarter far above the usual value of that time and day kind
 *   (the kettle, the oven) is cut off at a cap, and what was above the cap
 *   is given back spread over two hours before and after. Measured on 34
 *   days: 4 % closer per quarter, the day and 3-hour energy unchanged.
 *   Cutting off WITHOUT giving back under-forecasts half a kWh a day, so
 *   that is not done. The part proves itself on the user's own days first
 *   (`walkForwardGain`, on the house without the runs that are kept
 *   apart), else the plain mean stays.
 * - Runs: what a device that can wait drew (washing machine, dishwasher,
 *   from its own plug) is taken out of the house value and put back as a
 *   calm layer, so a run in progress or set ready is not counted twice
 *   (`lessLayer`). A plug that reads more than the whole house used is a
 *   plug that hung (13 Dec: 2 189 and 2 409 W for 3.5 hours while the house
 *   used 220 W): that quarter is left out and counted, never subtracted.
 *
 * Both parts off, or nothing to change: the learner's own profile object is
 * returned, so the plan is that of 0.5.5.
 *
 * Pure: no Homey, no clock, no database.
 */

/** One quarter of a run of one plug: quarter start (s), mean power (W). */
export interface RunQuarter {
  id: string;
  ts: number;
  w: number;
  /** Start (s) of the run this quarter belongs to, to count runs. */
  run?: number;
}

export interface CalmOptions {
  cap: boolean;
  runs: boolean;
  /**
   * How many plugs have the role "can wait". Without it: as many as have
   * runs. Only tells "no plug" from "too few runs" on the page.
   */
  plugs?: number;
  /**
   * Nobody home in that quarter, the function the learner got: such
   * a quarter trains nothing here either. A quarter of the day with fewer
   * than 2 days at home counts all its days, as in `learner.ts`.
   */
  away?: (date: string, slot: number) => boolean;
}

export interface CalmInfo {
  cap: {
    on: boolean;
    why: 'ok' | 'off' | 'few_days' | 'no_gain';
    /** Energy moved off single quarters (kWh per day, 1 decimal). */
    kwhPerDay: number;
    /** How much closer per quarter in the self-check (%, 1 decimal). */
    gainPct: number | null;
    /** The days the self-check predicted. */
    testDays: number;
  };
  runs: {
    on: boolean;
    why: 'ok' | 'off' | 'no_plug' | 'few_runs';
    /** The plugs whose runs are kept apart. */
    ids: string[];
    /** Runs seen: of those plugs, or the most of one plug when too few. */
    n: number;
    /** Energy of those runs (kWh per day, 1 decimal). */
    kwhPerDay: number;
    /** Quarters left out: the plug read more than the whole house. */
    skipped: number;
  };
}

export interface CalmResult {
  /** What the plan counts with. */
  profile: ConsumptionProfile;
  /** The calm share of the runs inside `profile`; null when not apart. */
  runLayer: ConsumptionProfile | null;
  info: CalmInfo;
}

export const CALM = {
  /** Cap = usual value + K × spread. */
  K: 3,
  MIN_SPREAD_W: 30,
  MIN_SPREAD_PART: 0.15,
  /** Values a quarter needs for a cap of its own. */
  MIN_SLOT_DAYS: 5,
  /** Used days before the outlier part may switch on. */
  MIN_DAYS: 14,
  /** Earlier days a day needs to be predicted in the self-check. */
  MIN_TRAIN: 7,
  /** Predicted days the self-check needs. */
  MIN_TEST: 7,
  /** Quarters each side over which energy is given back (2 hours). */
  SPREAD_Q: 8,
  /** Runs of one plug before they are kept apart. */
  MIN_RUNS: 3,
  /** A plug this far above the house value hangs. */
  RUN_TOL_W: 100,
  /** The self-check switches on from this gain, and off again below... */
  ON_GAIN: 0.02,
  /** ...this one. */
  OFF_GAIN: 0,
} as const;

const Q_S = 900;
const SLOTS = 96;
const KINDS: readonly DayKind[] = ['werkdag', 'weekend'];
const r1 = (x: number): number => Math.round(x * 10) / 10;
const dayMs = (d: string): number => new Date(`${d}T12:00:00Z`).getTime();

/** The lower weighted median: the first value at half the weight. */
function weightedMedian(xs: readonly number[], ws: readonly number[]): number {
  const order = xs.map((_, i) => i).sort((a, b) => xs[a]! - xs[b]!);
  const total = ws.reduce((s, w) => s + w, 0);
  let cum = 0;
  for (const i of order) {
    cum += ws[i]!;
    if (cum >= total / 2) return xs[i]!;
  }
  return xs[order[order.length - 1]!]!;
}

/** The cap of one quarter of the day, or Infinity with too few values. */
function capOf(xs: readonly number[], ws: readonly number[]): number {
  if (xs.length < CALM.MIN_SLOT_DAYS) return Infinity;
  const med = weightedMedian(xs, ws);
  const mad =
    1.4826 *
    weightedMedian(
      xs.map(x => Math.abs(x - med)),
      ws
    );
  return (
    med + CALM.K * Math.max(mad, CALM.MIN_SPREAD_PART * med, CALM.MIN_SPREAD_W)
  );
}

/**
 * Give `part` (W per quarter of the day) back evenly over SPREAD_Q quarters
 * each side, within the day and only on quarters that have a value.
 */
function spread(part: readonly number[], has: readonly boolean[]): number[] {
  const out = Array<number>(SLOTS).fill(0);
  for (let j = 0; j < SLOTS; j++) {
    const x = part[j]!;
    if (!(x > 0)) continue;
    const a = Math.max(0, j - CALM.SPREAD_Q);
    const b = Math.min(SLOTS - 1, j + CALM.SPREAD_Q);
    let n = 0;
    for (let i = a; i <= b; i++) if (has[i]) n++;
    if (n === 0) continue;
    for (let i = a; i <= b; i++) if (has[i]) out[i]! += x / n;
  }
  return out;
}

interface Row {
  kind: DayKind;
  w: number;
  /** House without the runs (W), null = no value or left out. */
  base: Array<number | null>;
  /** Run power taken out (W). */
  run: number[];
}

interface KindCalc {
  /** Not rounded; null = no value in that quarter. */
  profile: Array<number | null>;
  layer: number[];
  /** Sum over the day of the mean part above the cap / of the runs (W). */
  excessW: number;
  runW: number;
}

/** The calm profile of the rows of one day kind. */
function calcKind(rows: readonly Row[], useCap: boolean): KindCalc {
  const capped = Array<number>(SLOTS).fill(0);
  const excess = Array<number>(SLOTS).fill(0);
  const run = Array<number>(SLOTS).fill(0);
  const has = Array<boolean>(SLOTS).fill(false);
  for (let i = 0; i < SLOTS; i++) {
    const xs: number[] = [];
    const ws: number[] = [];
    let runSum = 0;
    for (const r of rows) {
      const x = r.base[i];
      if (x === null || x === undefined) continue;
      xs.push(x);
      ws.push(r.w);
      runSum += r.w * r.run[i]!;
    }
    if (xs.length === 0) continue;
    const cap = useCap ? capOf(xs, ws) : Infinity;
    let wsum = 0;
    let c = 0;
    let e = 0;
    for (let k = 0; k < xs.length; k++) {
      const x = xs[k]!;
      const w = ws[k]!;
      wsum += w;
      c += w * Math.min(x, cap);
      e += w * Math.max(0, x - cap);
    }
    has[i] = true;
    capped[i] = c / wsum;
    excess[i] = e / wsum;
    run[i] = runSum / wsum;
  }
  const back = spread(excess, has);
  const layer = spread(run, has);
  return {
    profile: capped.map((x, i) => (has[i] ? x + back[i]! + layer[i]! : null)),
    layer,
    excessW: excess.reduce((s, x) => s + x, 0),
    runW: run.reduce((s, x) => s + x, 0),
  };
}

/** The learner's weight of each used day: 0.5^(age / half-life). */
function weights(days: readonly DayLoad[], halfLifeDays: number): number[] {
  const newest = days.length ? dayMs(days[days.length - 1]!.date) : 0;
  return days.map(d =>
    Math.pow(
      0.5,
      Math.round((newest - dayMs(d.date)) / 86400000) / halfLifeDays
    )
  );
}

export interface WalkForward {
  /** Fraction by which the error per quarter is lower with the cap. */
  gainPct: number;
  testDays: number;
  /** Mean error per quarter (W): plain mean, and with cap and spread. */
  plainW: number;
  calmW: number;
  /** Mean error of the day energy (kWh), over the same days. */
  plainDayKwh: number;
  calmDayKwh: number;
}

/**
 * The self-check of the outlier part: each day is predicted from the days
 * before it only (at most `maxDays`, the learner's weights), once with the
 * plain mean and once with cap and spread. null without a day to predict.
 * `days` oldest first; a day kind without an earlier day borrows the other
 * (as `withFallbackProfile`).
 */
export function walkForwardGain(
  days: readonly DayLoad[],
  timeZone: string,
  config: Pick<LearnConfig, 'halfLifeDays' | 'houseMaxW'>,
  maxDays = 28
): WalkForward | null {
  const ok = (x: number | null | undefined): x is number =>
    x !== null && x !== undefined && x <= config.houseMaxW;
  const kinds = days.map(d => dayKind(d, timeZone));
  const zero = Array<number>(SLOTS).fill(0);
  let testDays = 0;
  let n = 0;
  let plainAbs = 0;
  let calmAbs = 0;
  let plainDay = 0;
  let calmDay = 0;
  for (let t = CALM.MIN_TRAIN; t < days.length; t++) {
    const from = Math.max(0, t - maxDays);
    const train = days.slice(from, t);
    const w = weights(train, config.halfLifeDays);
    let rows: Row[] = [];
    train.forEach((d, k) => {
      if (kinds[from + k] !== kinds[t]) return;
      rows.push({
        kind: kinds[t]!,
        w: w[k]!,
        base: d.load.map(x => (ok(x) ? x : null)),
        run: zero,
      });
    });
    if (rows.length === 0) {
      rows = train.map((d, k) => ({
        kind: kinds[t]!,
        w: w[k]!,
        base: d.load.map(x => (ok(x) ? x : null)),
        run: zero,
      }));
    }
    const plain = calcKind(rows, false).profile;
    const calm = calcKind(rows, true).profile;
    let seen = 0;
    let sumPlain = 0;
    let sumCalm = 0;
    let sumReal = 0;
    for (let i = 0; i < SLOTS; i++) {
      const a = days[t]!.load[i];
      const p = plain[i];
      const c = calm[i];
      if (!ok(a) || p === null || p === undefined || c === null) continue;
      seen++;
      plainAbs += Math.abs(p - a);
      calmAbs += Math.abs(c! - a);
      sumPlain += p;
      sumCalm += c!;
      sumReal += a;
    }
    if (seen === 0) continue;
    testDays++;
    n += seen;
    plainDay += Math.abs(sumPlain - sumReal) / 4000;
    calmDay += Math.abs(sumCalm - sumReal) / 4000;
  }
  if (testDays === 0 || !(plainAbs > 0)) return null;
  return {
    gainPct: 1 - calmAbs / plainAbs,
    testDays,
    plainW: plainAbs / n,
    calmW: calmAbs / n,
    plainDayKwh: plainDay / testDays,
    calmDayKwh: calmDay / testDays,
  };
}

/**
 * The runs of the plugs with the role "can wait" as quarters, each use
 * counted once: of two plugs behind each other ("Zit achter") the branch
 * rule of `group-tree.ts` keeps the higher of the front plug and what is
 * behind it, as `runLoad` does.
 */
export function runQuarters(
  runsById: ReadonlyMap<string, readonly Run[]>,
  parents?: PlugParents
): RunQuarter[] {
  const per = new Map<string, Map<number, { w: number; run: number }>>();
  for (const [id, runs] of runsById) {
    const m = new Map<number, { w: number; run: number }>();
    for (const r of runs) {
      r.shape.forEach((kwh, k) => {
        const w = Math.round(kwh * 4000);
        if (w > 0) m.set(r.start + k * Q_S, { w, run: r.start });
      });
    }
    if (m.size > 0) per.set(id, m);
  }
  const out: RunQuarter[] = [];
  const tree = groupTree([...per.keys()], parents);
  if (tree.up.size === 0) {
    for (const [id, m] of per) {
      for (const [ts, q] of m) out.push({ id, ts, w: q.w, run: q.run });
    }
    return out;
  }
  const all = new Set<number>();
  for (const m of per.values()) for (const ts of m.keys()) all.add(ts);
  for (const ts of all) {
    const wOf = (id: string): number => per.get(id)?.get(ts)?.w ?? 0;
    for (const root of tree.roots) {
      for (const id of branch(tree, root, wOf).by) {
        const q = per.get(id)?.get(ts);
        if (q) out.push({ id, ts, w: q.w, run: q.run });
      }
    }
  }
  return out;
}

const INFO_OFF: CalmInfo = {
  cap: { on: false, why: 'off', kwhPerDay: 0, gainPct: null, testDays: 0 },
  runs: { on: false, why: 'off', ids: [], n: 0, kwhPerDay: 0, skipped: 0 },
};

/**
 * The profile the plan counts with. `runs`: see `runQuarters`. `wasOn`:
 * whether the outlier part was on the last time (it then stays on until
 * the self-check turns negative).
 */
export function calmProfile(
  learn: LearnResult,
  runs: readonly RunQuarter[],
  timeZone: string,
  config: Pick<LearnConfig, 'halfLifeDays' | 'houseMaxW'>,
  opts: CalmOptions,
  wasOn?: boolean
): CalmResult {
  const info: CalmInfo = {
    cap: { ...INFO_OFF.cap },
    runs: { ...INFO_OFF.runs, ids: [] },
  };
  const same: CalmResult = { profile: learn.profile, runLayer: null, info };
  if (!opts.cap && !opts.runs) return same;
  const usedSet = new Set(learn.used);
  const days = learn.days.filter(d => usedSet.has(d.date));
  if (days.length === 0) {
    if (opts.cap) info.cap.why = 'few_days';
    if (opts.runs) info.runs.why = 'no_plug';
    return same;
  }

  // The runs per day and quarter of the day, only on the used days.
  const runAt = new Map<string, Map<number, Map<number, number>>>();
  let apart: string[] = [];
  if (opts.runs) {
    const counts = new Map<string, Set<number>>();
    const mine: Array<{ q: RunQuarter; date: string; slot: number }> = [];
    for (const q of runs) {
      if (!(q.w > 0)) continue;
      const L = localTime(q.ts * 1000, timeZone);
      if (!usedSet.has(L.date)) continue;
      mine.push({ q, date: L.date, slot: L.slot });
      const set = counts.get(q.id) ?? new Set<number>();
      set.add(q.run ?? q.ts);
      counts.set(q.id, set);
    }
    apart = [...counts.entries()]
      .filter(([, set]) => set.size >= CALM.MIN_RUNS)
      .map(([id]) => id);
    if (apart.length === 0) {
      const most = Math.max(0, ...[...counts.values()].map(s => s.size));
      info.runs.n = most;
      info.runs.why =
        counts.size === 0 && !((opts.plugs ?? 0) > 0) ? 'no_plug' : 'few_runs';
    } else {
      const ids = new Set(apart);
      info.runs.n = apart.reduce((s, id) => s + counts.get(id)!.size, 0);
      for (const { q, date, slot } of mine) {
        if (!ids.has(q.id)) continue;
        const day = runAt.get(date) ?? new Map<number, Map<number, number>>();
        runAt.set(date, day);
        // Per clock quarter the sum of the plugs; a quarter of the day that
        // comes twice (the end of summer time) takes their mean, below.
        const at = day.get(slot) ?? new Map<number, number>();
        day.set(slot, at);
        at.set(q.ts, (at.get(q.ts) ?? 0) + q.w);
      }
    }
  }
  const okVal = (x: number | null | undefined): x is number =>
    x !== null && x !== undefined && x <= config.houseMaxW;
  const w = weights(days, config.halfLifeDays);
  const kinds = days.map(d => dayKind(d, timeZone));
  // The quarters the learner left out: nobody home, unless that quarter of
  // the day has fewer than 2 days at home in its day kind (then all count).
  const awayAt = opts.away
    ? days.map(d => d.load.map((x, i) => okVal(x) && opts.away!(d.date, i)))
    : null;
  const homeDays = {
    werkdag: Array<number>(SLOTS).fill(0),
    weekend: Array<number>(SLOTS).fill(0),
  };
  if (awayAt) {
    days.forEach((d, k) => {
      d.load.forEach((x, i) => {
        if (i < SLOTS && okVal(x) && !awayAt[k]![i])
          homeDays[kinds[k]!][i]! += 1;
      });
    });
  }
  const leftOut = (k: number, i: number): boolean =>
    awayAt !== null && awayAt[k]![i] === true && homeDays[kinds[k]!][i]! >= 2;
  let anyLeftOut = false;
  let skipped = 0;
  const rows: Row[] = days.map((d, k) => {
    const at = runAt.get(d.date);
    const run = Array<number>(SLOTS).fill(0);
    const base = d.load.map((x, i) => {
      if (!okVal(x)) return null;
      if (leftOut(k, i)) {
        anyLeftOut = true;
        return null;
      }
      const m = at?.get(i);
      if (m === undefined) return x;
      let r = 0;
      for (const v of m.values()) r += v;
      r /= m.size;
      if (r > x + CALM.RUN_TOL_W) {
        skipped++; // a plug that hung: never subtracted
        return null;
      }
      const out = Math.max(0, x - r);
      run[i] = x - out;
      return out;
    });
    return { kind: kinds[k]!, w: w[k]!, base, run };
  });

  // The outlier part: enough days, and proven on those days, on the same
  // values the cap works on (the house without the runs that are apart and
  // without the quarters with nobody home).
  let useCap = false;
  if (opts.cap) {
    const check =
      days.length >= CALM.MIN_DAYS
        ? walkForwardGain(
            apart.length === 0 && !anyLeftOut
              ? days
              : days.map((d, k) => ({ ...d, load: rows[k]!.base })),
            timeZone,
            config
          )
        : null;
    if (check === null || check.testDays < CALM.MIN_TEST) {
      info.cap.why = 'few_days';
      info.cap.testDays = check?.testDays ?? 0;
    } else {
      info.cap.testDays = check.testDays;
      info.cap.gainPct = r1(check.gainPct * 100);
      useCap = check.gainPct >= (wasOn === true ? CALM.OFF_GAIN : CALM.ON_GAIN);
      info.cap.why = useCap ? 'ok' : 'no_gain';
    }
  }
  if (!useCap && apart.length === 0) return same;

  const calc = {} as Record<DayKind, KindCalc | null>;
  const n = { werkdag: 0, weekend: 0 };
  for (const k of KINDS) {
    const mine = rows.filter(r => r.kind === k);
    n[k] = mine.length;
    calc[k] = mine.length > 0 ? calcKind(mine, useCap) : null;
  }
  const total = n.werkdag + n.weekend;
  /** Mean over all used days of a per-day-kind sum of W, as kWh per day. */
  const perDay = (pick: (c: KindCalc) => number): number =>
    r1(
      KINDS.reduce((s, k) => s + n[k] * (calc[k] ? pick(calc[k]) : 0), 0) /
        total /
        4000
    );
  if (useCap) {
    info.cap.on = true;
    info.cap.kwhPerDay = perDay(c => c.excessW);
  }
  if (apart.length > 0) {
    info.runs.on = true;
    info.runs.why = 'ok';
    info.runs.ids = apart;
    info.runs.kwhPerDay = perDay(c => c.runW);
    info.runs.skipped = skipped;
  }

  // A day kind in which nothing changed keeps the learner's own array.
  const line = (k: DayKind): ReadonlyArray<number | null> => {
    const own = learn.profile[k];
    const c = calc[k];
    if (c === null || (c.excessW === 0 && c.runW === 0 && skipped === 0)) {
      return own;
    }
    // A quarter in which nothing could be worked out (a plug hung there on
    // every day of this kind) keeps the learner's value, never a gap.
    const next = c.profile.map((x, i) =>
      x === null ? (own[i] ?? null) : Math.round(x)
    );
    return next.length === own.length && next.every((x, i) => x === own[i])
      ? own
      : next;
  };
  const werkdag = line('werkdag');
  const weekend = line('weekend');
  const profile =
    werkdag === learn.profile.werkdag && weekend === learn.profile.weekend
      ? learn.profile
      : { werkdag, weekend };
  const layerOf = (k: DayKind): Array<number | null> =>
    profile[k].map((x, i) =>
      x === null ? null : Math.round(calc[k]?.layer[i] ?? 0)
    );
  return {
    profile,
    runLayer:
      apart.length > 0
        ? { werkdag: layerOf('werkdag'), weekend: layerOf('weekend') }
        : null,
    info,
  };
}

/**
 * The extra load of a run in progress or set ready (`runLoad`), less the
 * calm run layer that is in the profile already: the plan then counts with
 * the higher of the layer and the run, never their sum. Never below 0; an
 * empty list stays empty. `layer` as the planner gets its profile (after
 * `withFallbackProfile`), `t0` the start of the first quarter (ms).
 * `overrideW` (`PlannerInput.profileOverrideW`): in a quarter with nobody
 * home the plan counts the away load instead of the profile, and that load
 * holds no layer, so the run stays whole there.
 */
export function lessLayer(
  extraW: readonly number[],
  layer: ConsumptionProfile,
  t0: number,
  timeZone: string,
  weekendDates?: ReadonlySet<string>,
  overrideW?: ReadonlyArray<number | null> | null
): number[] {
  return extraW.map((x, i) => {
    if (!Number.isFinite(x) || !(x > 0)) return x;
    // The same test as the planner's for "the away load counts here".
    const ov = overrideW?.[i];
    if (typeof ov === 'number' && Number.isFinite(ov) && ov >= 0) return x;
    const L = localTime(t0 + i * Q_S * 1000, timeZone);
    const lay = layer[kindOfDay(L, weekendDates)][L.slot] ?? 0;
    return Math.max(0, Math.round(x - Math.max(0, lay)));
  });
}

/** The meta key that remembers whether the outlier part was on. */
export const CALM_META = 'profileCalm';

/**
 * What the shadow run calls: the calm profile from the learner's result and
 * what the plugs learned (`appliance-run.ts`, only the devices that can wait
 * carry runs). `smart` is the switch; off gives the learner's own profile.
 */
export function tuneProfile(
  learn: LearnResult,
  learned: ReadonlyMap<string, { runs?: readonly Run[] }> | null,
  o: {
    smart: boolean;
    timeZone: string;
    config: Pick<LearnConfig, 'halfLifeDays' | 'houseMaxW'>;
    parents?: PlugParents;
    /** Plugs with the role "can wait". */
    plugs?: number;
    wasOn?: boolean;
    /** Nobody home in that quarter: the function the learner got. */
    away?: (date: string, slot: number) => boolean;
  }
): CalmResult {
  const byId = new Map<string, readonly Run[]>();
  if (o.smart) {
    for (const [id, l] of learned ?? []) if (l.runs) byId.set(id, l.runs);
  }
  return calmProfile(
    learn,
    runQuarters(byId, o.parents),
    o.timeZone,
    o.config,
    {
      cap: o.smart,
      runs: o.smart,
      ...(o.plugs !== undefined ? { plugs: o.plugs } : {}),
      ...(o.smart && o.away ? { away: o.away } : {}),
    },
    o.wasOn
  );
}
