import { localDayStart } from '../db/time';
import type { Aggregate, Storage } from '../db/types';
import { dayKind } from './holidays';
import { ROOF_MIN_W } from './measure-limits';
import { localTime, type ConsumptionProfile } from './planner';
import { hangingQuarters, meterKeyOf, pvGuard } from './pv-guard';

/**
 * House consumption per quarter and a profile per day type (0.2.9):
 * the method of the EMS script ems-learn-b v1.1 (the owner's earlier Homey
 * script), on the app's own quarter summaries instead of Homey Insights.
 *
 * House = grid (P1 counters: taken − returned, else the grid power) + AC
 * solar − the battery's AC side (+ = charging). A quarter counts only when
 * every source has a value; a roof above roofMaxW or a house above
 * houseMaxW is a faulty reading (v1.1 filter; 0.6.9: limits that fit the
 * house, `measure-limits.ts`). A day counts with at least
 * minCoverage of its quarters. Profile = weighted mean per quarter of the
 * day, per day type (working day / weekend, 0.4.29: with the holidays),
 * weight 0.5^(age / half-life).
 *
 * ◐ Not yet: the hourly Insights blocks from before the app recorded
 * (the script uses last14Days per hour); the first weeks rest on the
 * app's own days only.
 */

export interface LearnKeys {
  /** Grid power (W, + = taken), the fallback for the counters. */
  gridPower: string | null;
  /** Grid counters (kWh): taken and returned. */
  consumed: string | null;
  returned: string | null;
  /** AC solar sources (W). */
  pvAc: readonly string[];
  /** AC side of each battery (W, + = charging). */
  batteryAc: readonly string[];
  /**
   * 0.5.6: AC side of the further batteries of a set (W). Counted
   * where there is a reading and 0 W where not: such a battery has no
   * history from before it was taken into use, and the days before must
   * not be lost for it. Absent: as before.
   */
  batteryAcExtra?: readonly string[];
}

export interface LearnConfig {
  timeZone: string;
  maxDays: number;
  halfLifeDays: number;
  minCoverage: number;
  houseMaxW: number;
  roofMaxW: number;
  /**
   * 0.4.4: true when the sun is below the horizon in [startS, endS);
   * AC solar then counts as 0 (a hanging reading, `pv-guard.ts`). Without
   * it the learner reads as the script does.
   */
  dark?: (startS: number, endS: number) => boolean;
  /**
   * 0.5.6: true for a quarter (local date, slot) in which nobody was
   * home (`away.ts`). It does not train the profile, unless fewer than 2
   * other days are left for that slot: then all days count, as before.
   * Without it the learner reads as before.
   */
  away?: (date: string, slot: number) => boolean;
}

export const LEARN_B_CONFIG: Omit<LearnConfig, 'timeZone'> = {
  maxDays: 28,
  halfLifeDays: 7,
  minCoverage: 90,
  houseMaxW: 25_000, // 0.6.9: was 9 000, which a car of 11 kW is above
  roofMaxW: ROOF_MIN_W, // the plan run gives that of the roof (roofMaxW)
};

/** The night: 00:00–06:00 local, as quarters of the day. */
export const NIGHT_QUARTERS = 24;

/**
 * 0.4.27 (owner, 15-12: "een reden erbij zetten waarom een dag niet vermeld
 * wordt"): why a quarter has no house value. The battery, grid or solar
 * meter gave nothing, the values were impossible ('bad'), or nothing was
 * recorded at all ('app': the app or Homey was off).
 */
export type GapCause = 'battery' | 'grid' | 'solar' | 'bad' | 'app';

export interface NightGaps {
  /** Night quarters with a house value, of NIGHT_QUARTERS. */
  valid: number;
  /** The other night quarters, per cause. */
  no: Record<GapCause, number>;
}

/**
 * 0.4.27: a night quarter in which the battery changed more than this (W)
 * or its meter missed more than two minutes is not steady: the grid counter
 * is exact and the battery the mean of minute readings, so the house of
 * such a quarter can be off by 171 W (measured 04–13 Dec, the start and
 * stop of charging). Steady charging is fine.
 */
const UNSTEADY_W = 150;
const STEADY_MIN_N = 13;

export interface DayLoad {
  date: string;
  wd: string;
  load: Array<number | null>; // 96 quarters, W
  fallbackQuarters: number; // quarters on grid power instead of counters
  badQuarters: number;
  /** The app's own quarters, or Insights hour blocks from before them. */
  source: 'quarters' | 'insights';
  /** 0.4.27 (own days): what the night missed, for sluipverbruik. */
  night?: NightGaps;
  /** 0.4.27 (own days): the night quarters that are not steady. */
  unsteady?: number[];
}

export interface LearnResult {
  profile: ConsumptionProfile;
  days: DayLoad[];
  used: string[];
  skipped: string[];
  n: { werkdag: number; weekend: number };
  /**
   * 0.4.27: own days with too few quarters for the profile, oldest first.
   * The profile leaves them out as before; their night can still count for
   * sluipverbruik (`usage.ts`), or the page says what was missing.
   */
  short: DayLoad[];
  /** 0.5.6: with `away`: the quarters left out as nobody home. */
  awayQuarters?: number;
}

const Q_S = 900;
const HOUR_S = 3600;

type Kind = 'p' | 'n' | 'c';

/**
 * Counter difference in the hour block starting at t (kWh), as ems-learn-b:
 * an Insights block is the mean of the meter reading, so the use in hour h
 * ≈ (B[h+1] − B[h−1]) / 2 (central, 'c'); at an edge the one-sided
 * difference ('n' with the next block, 'p' with the previous one).
 */
function hourCounterDiff(
  m: Map<number, number>,
  t: number
): { d: number; kind: Kind } | null {
  const cur = m.get(t);
  if (cur === undefined) return null;
  const prev = m.get(t - HOUR_S);
  const next = m.get(t + HOUR_S);
  if (prev !== undefined && next !== undefined) {
    return { d: Math.max(0, (next - prev) / 2), kind: 'c' };
  }
  if (next !== undefined) return { d: Math.max(0, next - cur), kind: 'n' };
  if (prev !== undefined) return { d: Math.max(0, cur - prev), kind: 'p' };
  return null;
}

/** A power with the same weighting as the counter difference. */
function hourSmoothed(
  m: Map<number, number>,
  t: number,
  kind: Kind
): number | null {
  const c = m.get(t);
  const p = m.get(t - HOUR_S);
  const n = m.get(t + HOUR_S);
  if (c === undefined) return null;
  if (kind === 'c') {
    return p !== undefined && n !== undefined
      ? 0.25 * p + 0.5 * c + 0.25 * n
      : null;
  }
  if (kind === 'n') return n !== undefined ? 0.5 * c + 0.5 * n : null;
  return p !== undefined ? 0.5 * p + 0.5 * c : null;
}

/**
 * House power per Insights hour block (before the app's own recording):
 * P1 counters with the ¼-½-¼ weighting on AC solar and battery, or else
 * the mean grid power with the others unweighted (ems-learn-b v1.1).
 */
export function insightHours(
  rows: ReadonlyArray<{
    signalId: number;
    ts: number;
    res: number;
    value: number;
  }>,
  ids: {
    consumed: number | undefined;
    returned: number | undefined;
    grid: number | undefined;
    pv: ReadonlyArray<number | undefined>;
    bat: ReadonlyArray<number | undefined>;
  },
  beforeS: number,
  dark?: (startS: number, endS: number) => boolean
): Array<{ ts: number; houseW: number; roofW: number; fallback: boolean }> {
  const series = new Map<number, Map<number, number>>();
  const pvIds = new Set(ids.pv.filter((x): x is number => x !== undefined));
  for (const r of rows) {
    if (r.res !== HOUR_S) continue;
    const m = series.get(r.signalId) ?? new Map<number, number>();
    // 0.4.4: solar in an hour without sun is a hanging reading.
    const zero =
      dark !== undefined && pvIds.has(r.signalId) && dark(r.ts, r.ts + HOUR_S);
    m.set(r.ts, zero ? 0 : r.value);
    series.set(r.signalId, m);
  }
  const of = (id: number | undefined): Map<number, number> =>
    (id === undefined ? undefined : series.get(id)) ?? new Map();
  const cons = of(ids.consumed);
  const ret = of(ids.returned);
  const grid = of(ids.grid);
  const pv = ids.pv.map(of);
  const bat = ids.bat.map(of);
  const base = bat[0] ?? grid;
  const out: Array<{
    ts: number;
    houseW: number;
    roofW: number;
    fallback: boolean;
  }> = [];
  for (const t of [...base.keys()].sort((a, b) => a - b)) {
    if (t + HOUR_S > beforeS) continue;
    if (pv.some(m => !m.has(t)) || bat.some(m => !m.has(t))) continue;
    let p1W: number | null = null;
    let roofW = pv.reduce((s, m) => s + m.get(t)!, 0);
    let batW = bat.reduce((s, m) => s + m.get(t)!, 0);
    let fallback = false;
    const c = hourCounterDiff(cons, t);
    const r = hourCounterDiff(ret, t);
    if (c && r && c.kind === r.kind) {
      const rs = pv.map(m => hourSmoothed(m, t, c.kind));
      const bs = bat.map(m => hourSmoothed(m, t, c.kind));
      if (rs.every(x => x !== null) && bs.every(x => x !== null)) {
        p1W = (c.d - r.d) * 1000;
        roofW = rs.reduce((s: number, x) => s + x!, 0);
        batW = bs.reduce((s: number, x) => s + x!, 0);
      }
    }
    if (p1W === null) {
      const g = grid.get(t);
      if (g === undefined) continue;
      p1W = g;
      roofW = pv.reduce((s, m) => s + m.get(t)!, 0);
      batW = bat.reduce((s, m) => s + m.get(t)!, 0);
      fallback = true;
    }
    out.push({
      ts: t,
      houseW: Math.max(0, p1W + roofW - batW),
      roofW,
      fallback,
    });
  }
  return out;
}

interface QuarterInput {
  consumed: Aggregate | undefined;
  returned: Aggregate | undefined;
  grid: Aggregate | undefined;
  pv: Array<Aggregate | undefined>;
  bat: Array<Aggregate | undefined>;
}

/**
 * House power (W) of one quarter, or null when a source has no value.
 * 0.4.4: `pvZero[i]` true = AC source i counts as 0 W in this
 * quarter (dark or hanging, `pv-guard.ts`). 0.4.27: also without a value:
 * a solar cloud that is down at night does not cost the quarter.
 * 0.5.6: `extraW` = what the further batteries of a set took (W,
 * + = charging), where recorded; 0 = as before.
 */
export function quarterHouseW(
  q: QuarterInput,
  pvZero: readonly boolean[] = [],
  extraW = 0
): { houseW: number; roofW: number; fallback: boolean } | null {
  const mean = (a: Aggregate | undefined): number | null =>
    a && a.n > 0 && a.mean !== null ? a.mean : null;
  let roofW = 0;
  for (const [i, a] of q.pv.entries()) {
    if (pvZero[i]) continue;
    const v = mean(a);
    if (v === null) return null;
    roofW += v;
  }
  let batW = 0;
  for (const a of q.bat) {
    const v = mean(a);
    if (v === null) return null;
    batW += v;
  }
  let gridW: number | null;
  let fallback = false;
  const c = q.consumed;
  const r = q.returned;
  if (c && r && c.n > 0 && r.n > 0 && c.delta !== null && r.delta !== null) {
    gridW = ((Math.max(0, c.delta) - Math.max(0, r.delta)) * 1000) / 0.25;
  } else {
    gridW = mean(q.grid);
    fallback = true;
  }
  if (gridW === null) return null;
  return {
    houseW: Math.max(0, gridW + roofW - batW - extraW),
    roofW,
    fallback,
  };
}

const hasValue = (a: Aggregate | undefined): boolean =>
  a !== undefined && a.n > 0 && (a.mean !== null || a.delta !== null);

/** 0.4.27: which source kept a quarter from having a house value. */
function gapCauseOf(q: QuarterInput, pvZero: readonly boolean[]): GapCause {
  const all = [...q.bat, ...q.pv, q.grid, q.consumed, q.returned];
  if (!all.some(hasValue)) return 'app';
  if (!q.bat.every(hasValue)) return 'battery';
  if (!q.pv.every((a, i) => pvZero[i] || hasValue(a))) return 'solar';
  return 'grid';
}

/** 0.4.27: a battery that changes, or a meter with holes (see UNSTEADY_W). */
function isUnsteady(bat: ReadonlyArray<Aggregate | undefined>): boolean {
  return bat.some(
    a =>
      a === undefined ||
      a.n < STEADY_MIN_N ||
      (a.min !== null && a.max !== null && a.max - a.min > UNSTEADY_W)
  );
}

export function learnProfile(
  storage: Storage,
  keys: LearnKeys,
  nowS: number,
  config: LearnConfig
): LearnResult {
  const tz = config.timeZone;
  const byKey = new Map(storage.listSignals().map(s => [s.key, s.id]));
  const id = (k: string | null): number | undefined =>
    k === null ? undefined : byKey.get(k);
  const ids = {
    consumed: id(keys.consumed),
    returned: id(keys.returned),
    grid: id(keys.gridPower),
    pv: keys.pvAc.map(k => byKey.get(k)),
    bat: keys.batteryAc.map(k => byKey.get(k)),
  };
  // 0.5.6: the further batteries of a set, where recorded.
  const extraIds = (keys.batteryAcExtra ?? []).map(k => byKey.get(k));
  // 0.4.4: the energy meters of the AC solar sources, when recorded.
  const pvMeters = keys.pvAc.map(k => byKey.get(meterKeyOf(k)));
  const empty: LearnResult = {
    profile: {
      werkdag: Array<number | null>(96).fill(null),
      weekend: Array<number | null>(96).fill(null),
    },
    days: [],
    used: [],
    skipped: [],
    n: { werkdag: 0, weekend: 0 },
    short: [],
  };
  const gridOk =
    ids.grid !== undefined ||
    (ids.consumed !== undefined && ids.returned !== undefined);
  if (
    !gridOk ||
    ids.pv.some(x => x === undefined) ||
    ids.bat.some(x => x === undefined)
  ) {
    return empty;
  }

  const todayStart = localDayStart(nowS, tz);
  const fromS = todayStart - (config.maxDays + 2) * 86400;
  const wanted = [
    ids.consumed,
    ids.returned,
    ids.grid,
    ...ids.pv,
    ...ids.bat,
    ...extraIds,
  ].filter((x): x is number => x !== undefined);
  const meterIds = pvMeters.filter((x): x is number => x !== undefined);
  const rows = storage.readAggregatesFor(
    'quarter',
    [...wanted, ...meterIds],
    fromS,
    todayStart
  );
  const quarters = new Map<number, Map<number, Aggregate>>();
  const bySignal = new Map<number, Aggregate[]>();
  for (const row of rows) {
    const q = quarters.get(row.ts) ?? new Map<number, Aggregate>();
    q.set(row.signalId, row);
    quarters.set(row.ts, q);
    const list = bySignal.get(row.signalId) ?? [];
    list.push(row);
    bySignal.set(row.signalId, list);
  }
  const zero = pvGuard(
    ids.pv.map((pid, i) => {
      const mid = pvMeters[i];
      return pid === undefined || mid === undefined
        ? new Set<number>()
        : hangingQuarters(bySignal.get(pid) ?? [], bySignal.get(mid) ?? []);
    }),
    config.dark
  );

  type Acc = Map<
    string,
    { wd: string; sum: number[]; cnt: number[]; fb: number; bad: Set<number> }
  >;
  const isBad = (h: { houseW: number; roofW: number }): boolean =>
    h.roofW > config.roofMaxW || h.houseW > config.houseMaxW;
  const add = (
    acc: Acc,
    L: ReturnType<typeof localTime>,
    h: { houseW: number; roofW: number; fallback: boolean }
  ): void => {
    let day = acc.get(L.date);
    if (!day) {
      day = {
        wd: L.wd,
        sum: Array<number>(96).fill(0),
        cnt: Array<number>(96).fill(0),
        fb: 0,
        bad: new Set<number>(),
      };
      acc.set(L.date, day);
    }
    if (isBad(h)) {
      day.bad.add(L.slot);
      return;
    }
    day.sum[L.slot]! += h.houseW;
    day.cnt[L.slot]! += 1;
    if (h.fallback) day.fb += 1;
  };

  // 0.4.27: per own day, why a night quarter has no value and which night
  // quarters are not steady.
  const nights = new Map<
    string,
    { wd: string; no: Map<number, GapCause>; unsteady: Set<number> }
  >();
  const noteNight = (
    L: ReturnType<typeof localTime>,
    cause: GapCause | null,
    unsteady: boolean
  ): void => {
    let night = nights.get(L.date);
    if (!night) {
      night = { wd: L.wd, no: new Map(), unsteady: new Set() };
      nights.set(L.date, night);
    }
    if (L.slot >= NIGHT_QUARTERS) return;
    if (cause !== null) night.no.set(L.slot, cause);
    else if (unsteady) night.unsteady.add(L.slot);
  };

  const acc: Acc = new Map();
  let firstOwn: number | null = null;
  for (const ts of [...quarters.keys()].sort((a, b) => a - b)) {
    if (ts % Q_S !== 0) continue;
    const q = quarters.get(ts)!;
    const get = (x: number | undefined): Aggregate | undefined =>
      x === undefined ? undefined : q.get(x);
    const input: QuarterInput = {
      consumed: get(ids.consumed),
      returned: get(ids.returned),
      grid: get(ids.grid),
      pv: ids.pv.map(get),
      bat: ids.bat.map(get),
    };
    const pvZero = ids.pv.map((_, i) => zero(i, ts));
    // Before the clamp at 0 W: one battery may charge from the other.
    let extraW = 0;
    for (const a of extraIds.map(get)) {
      if (a && a.n > 0 && a.mean !== null) extraW += a.mean;
    }
    const h = quarterHouseW(input, pvZero, extraW);
    const L = localTime(ts * 1000, tz);
    noteNight(
      L,
      h === null ? gapCauseOf(input, pvZero) : isBad(h) ? 'bad' : null,
      isUnsteady(input.bat)
    );
    if (h === null) continue;
    if (firstOwn === null) firstOwn = ts;
    add(acc, L, h);
  }

  // Before the app recorded: Insights hour blocks, as ems-learn-b
  // uses last14Days. Only for days the app has no own quarters of.
  const accIns: Acc = new Map();
  const insEnd = firstOwn ?? todayStart;
  if (insEnd > fromS) {
    for (const hr of insightHours(
      // 0.3.5: only the signals of the house (was: every signal).
      storage.readInsightsFor(wanted, fromS, insEnd),
      ids,
      insEnd,
      config.dark
    )) {
      for (let o = 0; o < HOUR_S; o += Q_S) {
        add(accIns, localTime((hr.ts + o) * 1000, tz), hr);
      }
    }
  }

  const days: DayLoad[] = [];
  const short: DayLoad[] = [];
  const nightInfo = (
    date: string,
    cnt: readonly number[]
  ): Pick<DayLoad, 'night' | 'unsteady'> => {
    const notes = nights.get(date);
    const night: NightGaps = {
      valid: 0,
      no: { battery: 0, grid: 0, solar: 0, bad: 0, app: 0 },
    };
    for (let s = 0; s < NIGHT_QUARTERS; s++) {
      if (cnt[s]) night.valid += 1;
      else night.no[notes?.no.get(s) ?? 'app'] += 1;
    }
    return {
      night,
      unsteady: [...(notes?.unsteady ?? [])].sort((x, y) => x - y),
    };
  };
  const toDays = (from: Acc, source: DayLoad['source']): void => {
    for (const [date, a] of from) {
      if (days.some(d => d.date === date)) continue;
      const cov = a.cnt.filter(c => c > 0).length;
      if (cov < config.minCoverage && source !== 'quarters') continue;
      (cov < config.minCoverage ? short : days).push({
        date,
        wd: a.wd,
        load: a.sum.map((s, i) =>
          a.cnt[i] ? Math.round(s / a.cnt[i]!) : null
        ),
        fallbackQuarters: a.fb,
        badQuarters: [...a.bad].filter(s => a.cnt[s] === 0).length,
        source,
        ...(source === 'quarters' ? nightInfo(date, a.cnt) : {}),
      });
    }
  };
  toDays(acc, 'quarters');
  toDays(accIns, 'insights');
  // 0.4.27: days on which rows were written but no quarter was complete.
  for (const [date, night] of nights) {
    if (acc.has(date)) continue;
    short.push({
      date,
      wd: night.wd,
      load: Array<number | null>(96).fill(null),
      fallbackQuarters: 0,
      badQuarters: 0,
      source: 'quarters',
      ...nightInfo(date, []),
    });
  }
  short.sort((x, y) => (x.date < y.date ? -1 : 1));
  days.sort((x, y) => (x.date < y.date ? -1 : 1));
  const kept = days.slice(-config.maxDays);

  const okVal = (x: number | null): x is number =>
    x !== null && x <= config.houseMaxW;
  const skipped: string[] = [];
  const used = kept.filter(d => {
    if (d.load.filter(okVal).length >= config.minCoverage) return true;
    skipped.push(d.date);
    return false;
  });
  const dayMs = (d: string): number => new Date(`${d}T12:00:00Z`).getTime();
  const newest = used.length ? dayMs(used[used.length - 1]!.date) : 0;
  const prof = {
    werkdag: Array<number>(96).fill(0),
    weekend: Array<number>(96).fill(0),
  };
  const wsum = {
    werkdag: Array<number>(96).fill(0),
    weekend: Array<number>(96).fill(0),
  };
  const n = { werkdag: 0, weekend: 0 };
  // 0.5.6: the sums above hold the quarters at home only; these hold
  // every quarter, for a slot with fewer than 2 days at home.
  const profAll = {
    werkdag: Array<number>(96).fill(0),
    weekend: Array<number>(96).fill(0),
  };
  const wsumAll = {
    werkdag: Array<number>(96).fill(0),
    weekend: Array<number>(96).fill(0),
  };
  const homeDays = {
    werkdag: Array<number>(96).fill(0),
    weekend: Array<number>(96).fill(0),
  };
  let awayQuarters = 0;
  for (const d of used) {
    // 0.4.29: a holiday trains the weekend profile.
    const k = dayKind(d, tz);
    const age = Math.round((newest - dayMs(d.date)) / 86400000);
    const w = Math.pow(0.5, age / config.halfLifeDays);
    n[k]++;
    d.load.forEach((x, i) => {
      if (okVal(x)) {
        profAll[k][i]! += w * x;
        wsumAll[k][i]! += w;
        if (config.away?.(d.date, i) === true) {
          awayQuarters += 1;
          return;
        }
        homeDays[k][i]! += 1;
        prof[k][i]! += w * x;
        wsum[k][i]! += w;
      }
    });
  }
  const finish = (k: 'werkdag' | 'weekend'): Array<number | null> =>
    prof[k].map((s, i) => {
      // 0.5.6: too few days at home for this quarter: all days.
      const all = homeDays[k][i]! < 2;
      const ws = all ? wsumAll[k][i]! : wsum[k][i]!;
      return ws ? Math.round((all ? profAll[k][i]! : s) / ws) : null;
    });
  return {
    profile: { werkdag: finish('werkdag'), weekend: finish('weekend') },
    days: kept,
    used: used.map(d => d.date),
    skipped,
    n,
    short,
    ...(config.away ? { awayQuarters } : {}),
  };
}

/**
 * A day type without any day yet borrows the other one, so the planner has
 * a profile from the first full day on (◐; the script needs ems-learn-b to
 * have run first and stops otherwise).
 */
export function withFallbackProfile(
  profile: ConsumptionProfile,
  n: { werkdag: number; weekend: number }
): ConsumptionProfile {
  if (n.weekend === 0 && n.werkdag > 0) {
    return { werkdag: profile.werkdag, weekend: profile.werkdag };
  }
  if (n.werkdag === 0 && n.weekend > 0) {
    return { werkdag: profile.weekend, weekend: profile.weekend };
  }
  return profile;
}
