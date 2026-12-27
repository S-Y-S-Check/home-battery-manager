import { describe, expect, it } from 'vitest';
import { EXEC_CONFIG, tradeStopPct, type ExecConfig } from './exec';
import { LiveSteer, type LiveBattery } from './live';
import type { PlanAction, PlanResult } from './planner';
import type { LiveCommand } from './steer';
import {
  countSale,
  frozenLimitWh,
  keptSaleWatch,
  readSaleCount,
  readSaleWatch,
  SALE_FROZEN_MIN,
  SALE_FROZEN_PCT,
  SALE_WATCH_META,
  soldWatts,
} from './trade';

/**
 * Review: a charge read that hangs just above the sale's stop.
 * The stop leaves 1 % + 8 minutes of selling above the reserve; the watch
 * by time (`watchSale`, 15 minutes or 3 × what 1 % takes, at plan runs) let
 * a read that hung there take the battery under the reserve (review: 7.2
 * kWh at 300 W 29.4 %, 2.4 kWh at 2 400 W 20.5 %). Now Live counts what was
 * sold since the read last changed, every minute (`countSale`).
 *
 * Simulated minute by minute against a battery (91 % on the way out, a read
 * in whole percents, rounded) at 100/300/500/800/1 100/2 400 W on 2.4, 7.2
 * and 14.4 kWh, reserve 30 %:
 *  - a read that hangs at the whole percents just above the stop, from
 *    different moments in the minute and the 5-minute cycle, with writes
 *    that are lost, unanswered, late or slow, a read 2 minutes behind, a
 *    noisy read before it hangs, 85 % on the way out or a battery 5 %
 *    smaller than the app was told: never under the reserve;
 *  - limits: a restart in the minutes before the hold (Live is away until
 *    the first plan run after the start), or a read that hung before the
 *    sale began: a little under it at worst (review, 1.5 %: 28.99 %
 *    and 29.39 %), by time only 8–29 %;
 *  - a read that moves (also noisy, behind, with faults and restarts, 97 %
 *    on the way out, a battery 5 % bigger; review: steps of 1.5 and
 *    0.5 % by turns as a real battery took, DC solar into the battery): never
 *    held, so Live writes what it wrote before (minute for minute the same
 *    as 0.5.0 before the count by energy, checked once: 2 106 runs,
 *    no difference; review once more: 144 runs incl. uneven steps,
 *    solar, faults and restarts, and 60 runs without trading).
 * `SALE_FROZEN_FULL=1` runs every combination and the powers where the stop
 * falls just under a whole percent (some 10 s), `SALE_FROZEN_LOG=1` prints
 * the lowest charges.
 */

const MIN = 60_000;
const Q = 900_000;
// Tuesday 22-12-2026 16:00 local (a quarter start).
const T0 = Date.parse('2026-12-22T15:00:00Z');
const RES = 30;
const ETA = 0.91;
const OWN = 38;
const HOUSE = 300;
const FULL = process.env.SALE_FROZEN_FULL === '1';
const LOG = process.env.SALE_FROZEN_LOG === '1';
const POWERS = [100, 300, 500, 800, 1100, 2400] as const;
const CAPS = [2.4, 7.2, 14.4] as const;
/**
 * With `SALE_FROZEN_FULL=1` also the powers where the stop falls just under
 * a whole percent (its 8 minutes of selling k − 0.02 %): the read can then
 * hang just above the stop, the worst place (7.2 kWh: 529 and 1 069 W).
 */
const powersFor = (cap: number): number[] =>
  FULL
    ? [
        ...POWERS,
        ...[1, 2, 3, 4, 5]
          .map(k => Math.round(((k - 0.02) / 8) * cap * 600))
          .filter(w => w >= 100 && w <= 2400),
      ]
    : [...POWERS];
const SIM_TIMEOUT_MS = 300_000;
const HUNG = 'lading staat stil (handelen)';

type Fault = 'ok' | 'lost' | 'unanswered' | 'late' | 'slow';
/** As the trade simulation: every other write goes wrong in some way. */
const FAULTS: readonly Fault[] = [
  'ok',
  'lost',
  'ok',
  'unanswered',
  'ok',
  'late',
  'ok',
  'slow',
];

function rng(seed: number): () => number {
  let a = seed >>> 0;
  return () => {
    a = (a + 0x6d2b79f5) >>> 0;
    let t = a;
    t = Math.imul(t ^ (t >>> 15), t | 1);
    t ^= t + Math.imul(t ^ (t >>> 7), t | 61);
    return ((t ^ (t >>> 14)) >>> 0) / 4294967296;
  };
}

const configFor = (cap: number, w: number): ExecConfig => ({
  ...EXEC_CONFIG,
  capKwh: cap,
  spMaxW: 2400,
  disMaxW: 2400,
  tradeMaxW: w,
  tradeFloorPct: RES,
  timeZone: 'Europe/Amsterdam',
  liveNotBefore: 0,
});

/** Sales in every quarter (`D<w>` with `tr`), from a quarter before T0. */
function salePlan(w: number): PlanResult {
  const from = T0 - Q;
  return {
    safe: false,
    reason: null,
    start: from,
    n: 48,
    rows: Array.from({ length: 48 }, (_, i) => ({
      t: from + i * Q,
      a: `D${w}` as PlanAction,
      x: -w,
      soc: 50,
      p: 1,
      rw: 0,
      dw: 0,
      tr: 1 as const,
    })),
    blocks: [],
    plan: null,
    ref: null,
    inp: { soc: 50, socAgeS: 0, houseNow: HOUSE },
  };
}

/**
 * The battery: what it does apart from its tile, which (as on Homey) only
 * follows a write it confirmed. Discharging stops at its lower limit (10 %).
 * `bms`: its own size against the one the app was given (its read in
 * percent of that), `eta` on the way out.
 */
class Bat implements LiveBattery {
  id = 'b';
  realMode = 'homey';
  realTp: number;
  tileMode = 'homey';
  tileTp: number;
  e: number;
  late: Array<{ at: number; cmd: LiveCommand }> = [];
  writes: Array<{ t: number; cmd: LiveCommand; f: Fault }> = [];
  now = 0;
  /** Review: DC solar into the battery (W, 96 % into its cells). */
  pv = 0;
  private readonly size: number;
  constructor(
    cap: number,
    soc: number,
    w: number,
    private readonly faults: boolean,
    private readonly shift: number,
    private readonly eta = ETA,
    bms = 1
  ) {
    this.size = cap * bms;
    this.e = (this.size * soc) / 100;
    // Live was selling before minute 0 (it wrote the sale).
    this.realTp = this.tileTp = -w;
  }
  mode(): string {
    return this.tileMode;
  }
  targetPower(): number {
    return this.tileTp;
  }
  maxDischargeW(): number {
    return 2400;
  }
  private doIt(cmd: LiveCommand): void {
    this.realMode = cmd.kind === 'power' ? 'homey' : cmd.mode;
    this.realTp = cmd.kind === 'power' ? cmd.watts : 0;
  }
  async apply(cmd: LiveCommand) {
    const f = this.faults
      ? FAULTS[(this.writes.length + this.shift) % FAULTS.length]!
      : 'ok';
    this.writes.push({ t: this.now, cmd, f });
    if (f === 'lost') return { ok: false, ms: 10_000, error: 'time-out' };
    if (f === 'unanswered') {
      this.doIt(cmd);
      return { ok: false, ms: 10_000, error: 'time-out' };
    }
    if (f === 'late') {
      this.late.push({ at: this.now + 2 * MIN, cmd });
      return { ok: false, ms: 10_000, error: 'time-out' };
    }
    this.doIt(cmd);
    this.tileMode = this.realMode;
    this.tileTp = this.realTp;
    return { ok: true, ms: f === 'slow' ? 25_000 : 900 };
  }
  /** One minute: late writes arrive, then the energy flows (AC W). */
  step(t: number, houseW: number): number {
    for (const l of this.late.filter(x => x.at <= t)) this.doIt(l.cmd);
    this.late = this.late.filter(x => x.at > t);
    let p =
      this.realMode === 'homey'
        ? Math.max(-2400, Math.min(2400, this.realTp))
        : -Math.min(800, houseW + OWN);
    if (p < 0 && this.e <= this.size * 0.1) p = 0;
    this.e += p > 0 ? (p / 60_000) * this.eta : p / 60_000 / this.eta;
    this.e += (this.pv * 0.96) / 60_000;
    return p;
  }
  soc(): number {
    return (this.e / this.size) * 100;
  }
}

interface Sim {
  w: number;
  cap: number;
  /** The real charge at minute 0 (%). */
  start: number;
  /** The read hangs once it shows this or lower (%); null = it moves. */
  freezeAt: number | null;
  /** The read hangs from minute 0 at this (%), the charge at `start`. */
  frozenFrom?: number;
  /** Minutes the read is behind the battery. */
  lag?: number;
  /** A noisy read (± 1 %), until it hangs. */
  jitter?: boolean;
  /**
   * Review: a read that steps unevenly, as a real battery does: the step
   * from k to k − 1 comes `uneven` % early or late, by turns (0.25: steps
   * of 1.5 and 0.5 %).
   */
  uneven?: number;
  /** Review: DC solar into the battery during the sale (W). */
  pv?: number;
  faults?: boolean;
  shift?: number;
  /** Restart of the app (away 2 minutes): minutes after the read hangs (or after 0). */
  restart?: number | null;
  /** The minute in the 5 the plan runs come at. */
  runAt?: number;
  seed?: number;
  /** The battery on the way out (default 91 %). */
  eta?: number;
  /** The battery's own size against the one the app was given (1). */
  bms?: number;
}

interface SimOut {
  /** Lowest real charge (%) at the end of a minute the battery sold in. */
  minSaleSoc: number;
  /** The read hung at (%), and from minute. */
  frozeAt: number | null;
  frozeMin: number | null;
  /** Live held because the read hung: first minute, and how (run/minute). */
  heldMin: number | null;
  /** The count passed its limit at any moment. */
  counted: boolean;
  records: string[];
  writes: string[];
  stop: number;
  saleMinutes: number;
}

/**
 * The battery's read (whole percents, rounded); review: with `uneven`
 * the step from k to k − 1 comes at k − 0.5 ± `uneven`, by turns.
 */
function readOf(soc: number, uneven = 0): number {
  const at = (k: number): number =>
    k - 0.5 + (Math.abs(k) % 2 === 0 ? uneven : -uneven);
  let k = Math.round(soc);
  while (soc < at(k)) k--;
  while (soc >= at(k + 1)) k++;
  return k;
}

async function simulate(o: Sim): Promise<SimOut> {
  const cfg = configFor(o.cap, o.w);
  const stop = tradeStopPct(cfg, o.w);
  const plan = salePlan(o.w);
  const rand = rng(o.seed ?? 11);
  const bat = new Bat(
    o.cap,
    o.start,
    o.w,
    o.faults === true,
    o.shift ?? 0,
    o.eta,
    o.bms
  );
  bat.pv = o.pv ?? 0;
  const kept = { due: `homey/${-o.w}`, meta: new Map<string, string>() };
  const steer = (): LiveSteer =>
    new LiveSteer({
      battery: () => bat,
      notify: async () => undefined,
      toShadow: () => undefined,
      due: { read: () => kept.due, write: t => void (kept.due = t) },
      store: () => ({
        getMeta: k => kept.meta.get(k) ?? null,
        setMeta: (k, v) => void kept.meta.set(k, v),
      }),
      log: () => undefined,
      error: () => undefined,
    });
  let ls = steer();
  const lag = o.lag ?? 0;
  const runAt = o.runAt ?? 0;
  const hist: number[] = [];
  const out: SimOut = {
    minSaleSoc: 100,
    frozeAt: o.frozenFrom ?? null,
    frozeMin: o.frozenFrom !== undefined ? 0 : null,
    heldMin: null,
    counted: false,
    records: [],
    writes: [],
    stop,
    saleMinutes: 0,
  };
  // Long enough to sell down to some 3 % under the stop, at most 10 hours.
  // Review: DC solar makes the cells give less.
  const xDc = pctMin({
    ...o,
    w: Math.max(1, o.w - (o.pv ?? 0) * 0.96 * (o.eta ?? ETA)),
  });
  const minutes = Math.min(600, Math.ceil((o.start - stop + 3) / xDc) + 30);
  let away = -1;
  let lastSale = 0;
  for (let m = 0; m < minutes; m++) {
    const now = T0 + m * MIN;
    bat.now = now;
    const p = bat.step(now, HOUSE);
    const soc = bat.soc();
    hist.push(soc);
    if (bat.realMode === 'homey' && p < 0) {
      out.saleMinutes++;
      out.minSaleSoc = Math.min(out.minSaleSoc, soc);
      lastSale = m;
    }
    // The read: rounded, `lag` minutes behind, noisy until it hangs.
    // Before minute 0 the battery sold too (`xDc` a minute).
    const k = m - lag;
    let read = readOf(k >= 0 ? hist[k]! : o.start - (k + 1) * xDc, o.uneven);
    if (out.frozeAt !== null) read = out.frozeAt;
    else if (o.freezeAt !== null && read <= o.freezeAt) {
      out.frozeAt = read;
      out.frozeMin = m;
    } else if (o.jitter) read += Math.round((rand() - 0.5) * 2);
    const sock = p + OWN + (rand() - 0.5) * 20;
    const meters = { p1W: HOUSE + sock, socketW: sock };
    // A restart, counted from the moment the read hung (or from 0).
    const from =
      o.freezeAt === null || o.frozenFrom !== undefined ? 0 : out.frozeMin;
    if (
      o.restart !== undefined &&
      o.restart !== null &&
      from !== null &&
      m === from + o.restart
    ) {
      ls = steer();
      away = m + 2;
    }
    if (m < away) continue;
    // Live ran before minute 0 too: a run at 0, then every 5 minutes.
    if (m === 0 || m % 5 === runAt) {
      const r = await ls.run({
        nowMs: now + 30_000,
        plan,
        config: cfg,
        selfMode: 'device',
        soc: read,
        // Data up to 110 s old (the guard falls back above 120 s).
        dataAgeS: Math.min(110, 10 + lag * 60),
        ...meters,
        pvW: o.pv ?? 0,
        otherSwitch: false,
        noOtherEms: true,
      });
      const rec = r.record;
      out.records.push(
        `${m} ${rec ? `${rec.sp} ${rec.how ?? rec.why}${rec.ok === 0 ? ' !' : ''}` : r.note}`
      );
      if (rec?.how === HUNG) out.heldMin ??= m;
    } else {
      await ls.minute({
        nowMs: now + 30_000,
        ...meters,
        selfMode: 'device',
        config: cfg,
        ...(ls.wantsSoc() ? { soc: read } : {}),
      });
    }
    if (readSaleCount(kept.meta.get(SALE_WATCH_META))?.hold === 1) {
      out.counted = true;
      out.heldMin ??= m;
    }
    // Done: held or stopped for half an hour.
    if (m - lastSale > 30 && m > 60) break;
  }
  out.writes = bat.writes.map(
    x =>
      `${(x.t - T0) / MIN} ${x.cmd.kind === 'power' ? x.cmd.watts : x.cmd.mode} ${x.f}`
  );
  return out;
}

/** The whole percents a read can hang at just above the stop. */
const above = (stop: number, n: number): number[] =>
  Array.from({ length: n }, (_, i) => Math.floor(stop) + 1 + i);

/** What a minute of selling takes off the battery's read (%). */
const pctMin = (o: Pick<Sim, 'w' | 'cap' | 'eta' | 'bms'>): number =>
  (o.w / 1000 / 60 / (o.cap * (o.bms ?? 1))) * (100 / (o.eta ?? ETA));

/**
 * The real charge at minute 0 so that the read first shows `at` at minute
 * 1 (it showed more at minute 0): `ph` (0–1) of a minute of selling below
 * where it changed, or of the whole percent when a minute sells more.
 */
const startFor = (
  at: number,
  ph: number,
  o: Pick<Sim, 'w' | 'cap' | 'eta' | 'bms'>
): number => {
  const x = pctMin(o);
  return at + 0.5 - ph * Math.min(1, x) + 2 * x;
};

describe('the count (countSale)', () => {
  const T = Date.parse('2026-12-21T17:00:00Z');
  const base = { sale: true, soldW: 800, w: 800, capKwh: 7.2 };
  const step = (
    prev: Parameters<typeof countSale>[0],
    min: number,
    soc: number | null | undefined,
    over: Partial<typeof base> = {}
  ) => countSale(prev, { ...base, ...over, nowMs: T + min * MIN, soc });

  it('counts what was sold at one read, and holds past 1.5 % + a minute', () => {
    expect(SALE_FROZEN_PCT).toBe(1.5);
    expect(SALE_FROZEN_MIN).toBe(1);
    // 7.2 kWh: 108 Wh + a minute at 800 W.
    expect(frozenLimitWh(7.2, 800)).toBeCloseTo(121.33, 2);
    let r = step(null, 0, 50);
    expect(r).toEqual({ count: { soc: 50, wh: 0, t: T }, hangs: false });
    r = step(r.count, 5, 50);
    expect(r.count!.wh).toBeCloseTo(66.67, 2);
    // Nothing sold (a hold) adds nothing.
    r = step(r.count, 6, 50, { soldW: 0 });
    expect(r.count!.wh).toBeCloseTo(66.67, 2);
    r = step(r.count, 10, 50);
    expect(r).toMatchObject({ hangs: false });
    expect(r.count!.wh).toBeCloseTo(120, 2);
    r = step(r.count, 11, 50);
    expect(r).toMatchObject({ hangs: true, count: { hold: 1 } });
    // Held: it stays held at that read, also with a lower limit or power.
    r = step(r.count, 12, 50, { soldW: 0, w: 0 });
    expect(r.hangs).toBe(true);
    // A read that changes (down, or up) starts again.
    expect(step(r.count, 13, 49)).toEqual({
      count: { soc: 49, wh: 0, t: T + 13 * MIN },
      hangs: false,
    });
    expect(step(r.count, 13, 51).count).toMatchObject({ wh: 0 });
  });

  it('review: a step as long as the real battery took (103 Wh at 325 W) is no hang', () => {
    // A real battery (7.2 kWh) once took 103 Wh of output for one 1 % step
    // at some 325 W (19 minutes); counted from the first look after the
    // read changed, at every minute: not held. With 1.25 % it was (95 Wh).
    let r = step(null, 0, 79, { soldW: 325, w: 325 });
    for (let m = 1; m <= 19; m++) {
      r = step(r.count, m, 79, { soldW: 325, w: 325 });
      expect(r.hangs, `minute ${m}`).toBe(false);
    }
    expect(r.count!.wh).toBeCloseTo(103, 0);
    expect(frozenLimitWh(7.2, 325)).toBeCloseTo(113.42, 2);
    expect(7.2 * 10 * 1.25 + 325 / 60).toBeLessThan(r.count!.wh);
  });

  it('a look that came late (a restart): what was surely sold at the new read counts', () => {
    // Kept at 35 %; 7 minutes later (the app was away) it reads 34 %, and
    // 58.3 Wh were sold (500 W): one whole percent of 2.4 kWh took at most
    // 24 Wh, so at least 34.3 Wh went at 34 % already.
    const kept = { soc: 35, wh: 10, t: T };
    const look = (soc: number, soldW = 500) =>
      countSale(kept, {
        ...base,
        capKwh: 2.4,
        w: 500,
        soldW,
        nowMs: T + 7 * MIN,
        soc,
      });
    expect(look(34).count).toEqual({ soc: 34, wh: 34.33, t: T + 7 * MIN });
    expect(look(33).count!.wh).toBeCloseTo(10.33, 2);
    expect(look(32).count!.wh).toBe(0);
    // Up (sun, a noisy read): nothing known, from 0.
    expect(look(36).count!.wh).toBe(0);
    // Past the limit already (44.3 Wh at 500 W): held at once.
    expect(look(34, 800)).toMatchObject({ hangs: true, count: { hold: 1 } });
  });

  it('an unknown read is no change; outside a sale it is kept, not started', () => {
    let r = step(null, 0, 50);
    r = step(r.count, 5, null);
    expect(r.count).toMatchObject({ soc: 50 });
    expect(r.count!.wh).toBeCloseTo(66.67, 2);
    r = step(r.count, 6, undefined);
    expect(r.count!.wh).toBeCloseTo(80, 2);
    expect(step(r.count, 7, Number.NaN).count!.soc).toBe(50);
    // A quarter that does not sell: kept (and counted) at the same read,
    // never held there; a new read ends it; nothing starts outside a sale.
    const out = step(r.count, 20, 50, { sale: false });
    expect(out).toMatchObject({ hangs: false, count: { soc: 50 } });
    expect(out.count!.hold).toBeUndefined();
    expect(step(out.count, 21, 50).hangs).toBe(true);
    expect(step(r.count, 20, 49, { sale: false })).toEqual({
      count: null,
      hangs: false,
    });
    expect(step(null, 0, 50, { sale: false }).count).toBeNull();
    expect(step(null, 0, null).count).toBeNull();
    // A clock that goes back starts again.
    expect(step(r.count, -5, 50).count).toMatchObject({ wh: 0 });
    // An unknown battery size: never by energy.
    expect(frozenLimitWh(0, 800)).toBe(Infinity);
    expect(frozenLimitWh(Number.NaN, 800)).toBe(Infinity);
    expect(step(step(null, 0, 50).count, 600, 50, { capKwh: 0 }).hangs).toBe(
      false
    );
  });

  it('what was sold: the ask, at most what the socket shows (own use back)', () => {
    const s = (askedW: number, socketW: number | null, tileW = askedW) =>
      soldWatts({ askedW, socketW, ownW: 37, tileW });
    expect(s(800, -762)).toBe(799);
    expect(s(800, -900)).toBe(800); // more on the socket: the ask
    expect(s(800, -462)).toBe(499); // the battery gives less
    expect(s(800, 38)).toBe(0); // a write that did not arrive
    expect(s(800, null)).toBe(800);
    expect(s(800, null, 0)).toBe(0); // not confirmed, no socket
    expect(s(0, -762)).toBe(0);
    expect(s(-500, -762)).toBe(0);
    expect(s(Number.NaN, -762)).toBe(0);
    expect(s(800, Number.NaN, Number.NaN)).toBe(0);
    // Review: DC solar into the battery does not come out of its cells.
    const pv = (socketW: number | null, pvW: unknown, tileW = 800) =>
      soldWatts({
        askedW: 800,
        socketW,
        ownW: 37,
        tileW,
        pvW: pvW as number | null,
      });
    expect(pv(-762, 300)).toBe(499);
    expect(pv(null, 300)).toBe(500);
    expect(pv(-762, 900)).toBe(0);
    expect(pv(null, 300, 0)).toBe(0);
    // Unknown or odd: nothing taken off.
    for (const x of [null, undefined, Number.NaN, -50, 'x']) {
      expect(pv(-762, x), String(x)).toBe(799);
    }
  });

  it('kept with the watch: read back, an older watch without it, garbage', () => {
    const count = { soc: 33, wh: 42.5, t: 5, hold: 1 as const };
    const watch = { soc: 33, ms: 60_000, t: 5 };
    expect(keptSaleWatch(null, null)).toBe('');
    const both = keptSaleWatch(watch, count);
    expect(readSaleWatch(both)).toEqual(watch);
    expect(readSaleCount(both)).toEqual(count);
    const only = keptSaleWatch(null, { soc: 33, wh: 0, t: 5 });
    expect(readSaleWatch(only)).toBeNull();
    expect(readSaleCount(only)).toEqual({ soc: 33, wh: 0, t: 5 });
    // A watch kept by 0.5.0 before (no count), and garbage.
    expect(readSaleCount(JSON.stringify(watch))).toBeNull();
    for (const raw of [
      null,
      '',
      '{x',
      '7',
      '{"e":7}',
      '{"e":null}',
      '{"e":{"soc":33,"wh":-1,"t":5}}',
      '{"e":{"soc":"33","wh":0,"t":5}}',
      '{"e":{"soc":33,"wh":0}}',
    ]) {
      expect(readSaleCount(raw), String(raw)).toBeNull();
    }
    expect(readSaleCount('{"e":{"soc":33,"wh":0,"t":5,"hold":true}}')).toEqual({
      soc: 33,
      wh: 0,
      t: 5,
    });
  });
});

describe('a charge read that hangs just above the stop', () => {
  /**
   * Every power and battery, the read hanging at whole percents just above
   * the stop, from `phases` of a minute (or of a percent); the lowest real
   * charge in a sale at least `bound`.
   */
  const scan = async (
    name: string,
    variants: Array<Partial<Sim>>,
    hangs: number,
    phases: number[],
    bound = RES,
    /** The read already hung before the sale (from minute 0). */
    before = false
  ) => {
    const rows: string[] = [];
    let worst = 100;
    for (const cap of CAPS) {
      for (const w of powersFor(cap)) {
        const stop = tradeStopPct(configFor(cap, w), w);
        let low = 100;
        let lowAt = '';
        for (const at of above(stop, hangs)) {
          for (const ph of phases) {
            for (const v of variants) {
              const r = await simulate({
                w,
                cap,
                // Before the sale: the charge anywhere in its whole percent.
                start: before
                  ? at + 0.5 - ph
                  : startFor(at, ph, { w, cap, ...v }),
                freezeAt: at,
                ...(before ? { frozenFrom: at } : {}),
                ...v,
              });
              const what = JSON.stringify({ w, cap, at, ph, ...v });
              // It hung, and Live held because of it.
              expect(r.frozeAt, what).toBe(at);
              expect(r.heldMin, what).not.toBeNull();
              expect(r.minSaleSoc, what).toBeGreaterThanOrEqual(bound);
              if (r.minSaleSoc < low) {
                low = r.minSaleSoc;
                lowAt = what;
              }
            }
          }
        }
        worst = Math.min(worst, low);
        rows.push(
          `${name} ${cap} kWh ${w} W: stop ${stop.toFixed(2)} %, lowest ${low.toFixed(2)} % ${lowAt}`
        );
      }
    }
    if (LOG) console.log(rows.join('\n'));
    return worst;
  };
  const shifts = (n: number) => Array.from({ length: n }, (_, i) => i);

  it(
    'never under the reserve: every power and battery, with lost, unanswered, late or slow writes',
    async () => {
      const variants: Array<Partial<Sim>> = FULL
        ? [
            {},
            ...shifts(8).map(shift => ({ faults: true, shift })),
            ...shifts(5).map(runAt => ({ runAt, faults: true, shift: runAt })),
          ]
        : [
            {},
            { faults: true, shift: 1 },
            { faults: true, shift: 5, runAt: 3 },
          ];
      const phases = FULL ? [0.05, 0.25, 0.5, 0.75, 0.95] : [0.1, 0.6];
      const worst = await scan('faults', variants, FULL ? 4 : 2, phases);
      expect(worst).toBeGreaterThanOrEqual(RES);
    },
    SIM_TIMEOUT_MS
  );

  it(
    'never under the reserve: a read 2 minutes behind, noisy before it hangs, other losses or battery size',
    async () => {
      // 85 % on the way out, or a battery 5 % smaller than the app was
      // told: each 1 % of the read goes with less sold.
      const variants: Array<Partial<Sim>> = FULL
        ? [
            { lag: 2 },
            ...shifts(8).map(shift => ({ lag: 2, faults: true, shift })),
            { jitter: true },
            ...shifts(4).map(seed => ({
              jitter: true,
              seed,
              faults: true,
              shift: seed,
            })),
            { eta: 0.85 },
            { eta: 0.85, faults: true, shift: 1 },
            { bms: 0.95 },
            { bms: 0.95, faults: true, shift: 5 },
          ]
        : [
            { lag: 2, faults: true, shift: 1 },
            { jitter: true, faults: true, shift: 3 },
            { eta: 0.85, faults: true, shift: 1 },
            { bms: 0.95 },
          ];
      const phases = FULL ? [0.1, 0.5, 0.9] : [0.3];
      const worst = await scan(
        'lag/jitter/eta',
        variants,
        FULL ? 3 : 1,
        phases
      );
      expect(worst).toBeGreaterThanOrEqual(RES);
    },
    SIM_TIMEOUT_MS
  );

  it(
    'limits: a restart just before the hold, or a read that hung before the sale',
    async () => {
      const LIMIT = RES - 1.1;
      // A restart: the battery sells on until the first plan run after the
      // start (up to 6 minutes; with a read that moves the stop's 8 minutes
      // cover that), with a hung read on top of the count's 1.5 %. And a
      // read that already hung before the sale began, the real charge low
      // in that whole percent: the count starts with the sale. Both may end
      // a little under the reserve. Full scan, worst powers (review,
      // 1.5 %): a restart 28.99 % (7.2 kWh at 2 149 W: 6 minutes away is
      // 3 % there), a read that hung before the sale 29.39 %; with 1.25 %
      // 29.45 % and 29.67 %. By time only (before) the same cases
      // went to 8–29 % (2.4 kWh at 2 400 W: 8.4 %).
      const restarts: Array<Partial<Sim>> = FULL
        ? [
            ...shifts(16).map(restart => ({ restart })),
            ...shifts(16).map(restart => ({ restart, runAt: 2 })),
            ...[1, 5, 6, 7, 8, 9].map(restart => ({
              restart,
              faults: true,
              shift: 1,
            })),
          ]
        : [
            { restart: 0 },
            { restart: 4, runAt: 2 },
            { restart: 8, faults: true, shift: 1 },
          ];
      const worst = await scan(
        'restart',
        restarts,
        FULL ? 3 : 1,
        FULL ? [0.1, 0.5, 0.9] : [0.9],
        LIMIT
      );
      const before = await scan(
        'before the sale',
        FULL
          ? [{}, ...shifts(8).map(shift => ({ faults: true, shift }))]
          : [{}, { faults: true, shift: 1 }],
        FULL ? 2 : 1,
        FULL ? [0.05, 0.3, 0.6, 0.95] : [0.95],
        LIMIT,
        true
      );
      expect(Math.min(worst, before)).toBeGreaterThanOrEqual(LIMIT);
    },
    SIM_TIMEOUT_MS
  );

  it('the cases of the review: 7.2 kWh at 300 W and 2.4 kWh at 2 400 W hold in time', async () => {
    // Review (by time): 29.4 % and 20.5 %.
    const w300 = { w: 300, cap: 7.2 };
    const a = await simulate({
      ...w300,
      start: startFor(32, 0.5, w300),
      freezeAt: 32,
    });
    expect(a.frozeAt).toBe(32);
    expect(a.minSaleSoc).toBeGreaterThan(RES);
    // 1.5 % of 7.2 kWh + a minute at 300 W = 113 Wh: some 22 minutes.
    expect(a.heldMin! - a.frozeMin!).toBeGreaterThan(15);
    expect(a.heldMin! - a.frozeMin!).toBeLessThan(25);
    const w2400 = { w: 2400, cap: 2.4 };
    const b = await simulate({
      ...w2400,
      start: startFor(45, 0.5, w2400),
      freezeAt: 45,
    });
    expect(b.frozeAt).toBe(45);
    expect(b.minSaleSoc).toBeGreaterThan(RES + 4);
    expect(b.heldMin! - b.frozeMin!).toBeLessThanOrEqual(3);
    // Held: no write any more, and the plan runs say why.
    expect(a.records.at(-1)).toMatch(/^\d+ 0 lading staat stil/);
    expect(b.records.at(-1)).toMatch(/^\d+ 0 lading staat stil/);
    expect(a.writes.filter(x => / 0 /.test(x))).toHaveLength(1);
  });
});

describe('the count in Live', () => {
  it('a meta table that fails: held all the same (in memory), the error said', async () => {
    const w = 800;
    const cap = 7.2;
    const cfg = configFor(cap, w);
    const bat = new Bat(cap, 40, w, false, 0);
    const errors: string[] = [];
    const ls = new LiveSteer({
      battery: () => bat,
      notify: async () => undefined,
      toShadow: () => undefined,
      store: () => ({
        getMeta: () => {
          throw new Error('locked');
        },
        setMeta: () => {
          throw new Error('locked');
        },
      }),
      log: () => undefined,
      error: (...a: unknown[]) => void errors.push(String(a[0])),
    });
    const plan = salePlan(w);
    const meters = { p1W: HOUSE - 762, socketW: -762 };
    await ls.run({
      nowMs: T0 + 30_000,
      plan,
      config: cfg,
      selfMode: 'device',
      soc: 40,
      dataAgeS: 10,
      ...meters,
      pvW: 0,
      otherSwitch: false,
      noOtherEms: true,
    });
    for (let m = 1; m <= 10; m++) {
      await ls.minute({
        nowMs: T0 + m * MIN + 30_000,
        ...meters,
        selfMode: 'device',
        config: cfg,
        ...(ls.wantsSoc() ? { soc: 40 } : {}),
      });
      // 121 Wh at 799 W: the minute check at minute 10 holds.
      expect(bat.writes, `minute ${m}`).toHaveLength(m < 10 ? 0 : 1);
    }
    expect(bat.writes.map(x => x.cmd)).toEqual([{ kind: 'power', watts: 0 }]);
    // Held, still read (the stop is judged on the last minutes).
    expect(ls.wantsSoc()).toBe(true);
    expect(errors).toContain('Sale watch not read:');
    expect(errors).toContain('Sale watch not kept:');
  });

  it('review: DC solar into the battery is not counted as sold (also in the minute checks)', async () => {
    // 800 W sold, 400 W of it from DC solar: the cells give some 450 W, so
    // the read may stay 15 minutes; counted without the solar it was held
    // after 9 (121 Wh at 800 W).
    const w = 800;
    const cap = 7.2;
    const cfg = configFor(cap, w);
    const plan = salePlan(w);
    const meters = { p1W: HOUSE - 762, socketW: -762 };
    const run = async (pvW: number) => {
      const bat = new Bat(cap, 40, w, false, 0);
      const ls = new LiveSteer({
        battery: () => bat,
        notify: async () => undefined,
        toShadow: () => undefined,
        log: () => undefined,
        error: () => undefined,
      });
      const recs: string[] = [];
      for (let m = 0; m <= 15; m++) {
        const nowMs = T0 + m * MIN + 30_000;
        if (m % 5 === 0) {
          const r = await ls.run({
            nowMs,
            plan,
            config: cfg,
            selfMode: 'device',
            soc: 40,
            dataAgeS: 10,
            ...meters,
            pvW,
            otherSwitch: false,
            noOtherEms: true,
          });
          recs.push(`${m} ${r.record?.how ?? r.record?.why}`);
        } else {
          await ls.minute({
            nowMs,
            ...meters,
            selfMode: 'device',
            config: cfg,
            ...(ls.wantsSoc() ? { soc: 40 } : {}),
          });
        }
      }
      return { writes: bat.writes.map(x => x.cmd), recs };
    };
    const sun = await run(400);
    expect(sun.writes).toEqual([]);
    expect(sun.recs.some(x => x.includes(HUNG))).toBe(false);
    const dark = await run(0);
    expect(dark.writes).toEqual([{ kind: 'power', watts: 0 }]);
    expect(dark.recs).toContain(`10 ${HUNG}`);
  });
});

describe('a read that moves is never held', () => {
  const healthy = async (variants: Array<Partial<Sim>>) => {
    for (const cap of CAPS) {
      for (const w of powersFor(cap)) {
        const stop = tradeStopPct(configFor(cap, w), w);
        for (const v of variants) {
          // Review: solar of at most half the sale (else it hardly sells).
          if ((v.pv ?? 0) > w / 2) continue;
          const r = await simulate({
            w,
            cap,
            start: stop + (FULL ? 6.3 : 3.3),
            freezeAt: null,
            ...v,
          });
          const what = JSON.stringify({ w, cap, ...v });
          expect(r.counted, what).toBe(false);
          expect(r.heldMin, what).toBeNull();
          expect(
            r.records.filter(x => x.includes(HUNG)),
            what
          ).toEqual([]);
          // It sold down to its stop. (A noisy read stops a slow sale a
          // little early: it reads under the stop now and then, and that
          // quarter stays stopped.)
          expect(r.minSaleSoc, what).toBeLessThan(stop + (v.jitter ? 2 : 1));
          expect(
            r.records.some(x => x.includes('reserve bereikt')),
            what
          ).toBe(true);
          // Not under the reserve. Also with a read noisy by ± 1 %
          // and lost writes (before, it could go under:
          // 2.4 kWh at 100 W 26.6 %; `sale-jitter.test.ts`).
          expect(r.minSaleSoc, what).toBeGreaterThanOrEqual(RES);
        }
      }
    }
  };

  it(
    'plain, noisy, behind, with faults, restarts, less loss or a bigger battery',
    async () => {
      // 97 % on the way out and a battery 5 % bigger than the app was
      // told: each 1 % of the read goes with more sold (1.02 % of the size
      // the app knows); the count must still not hold.
      await healthy(
        FULL
          ? [
              {},
              { jitter: true },
              { jitter: true, seed: 3 },
              { lag: 2 },
              { lag: 2, jitter: true },
              ...[0, 1, 2, 3, 4, 5, 6, 7].map(shift => ({
                faults: true,
                shift,
              })),
              { faults: true, shift: 1, jitter: true, lag: 1 },
              ...[0, 3, 11, 27].map(restart => ({ restart })),
              { restart: 13, faults: true, shift: 1 },
              ...[1, 2, 3, 4].map(runAt => ({ runAt })),
              { eta: 0.97, bms: 1.05 },
              { eta: 0.97, bms: 1.05, lag: 2, faults: true, shift: 3 },
              { eta: 0.97, bms: 1.05, jitter: true, restart: 7 },
            ]
          : [
              {},
              { jitter: true },
              { lag: 2, jitter: true },
              { faults: true, shift: 1 },
              { faults: true, shift: 5, jitter: true },
              { restart: 11, faults: true, shift: 1 },
              { eta: 0.97, bms: 1.05, lag: 2, faults: true, shift: 3 },
            ]
      );
    },
    SIM_TIMEOUT_MS
  );

  it(
    'review: a read that steps unevenly (as a real battery) or DC solar in the sale',
    async () => {
      // Steps of 1.5 and 0.5 % by turns at 95 % on the way out: a step of
      // 1.43 % of output, as the longest the real battery took (103 Wh of
      // 7.2 kWh). With 1.25 % + a minute this held sales of 100–1 100 W.
      // And DC solar into the battery: the cells give less than is sold.
      await healthy(
        FULL
          ? [
              { uneven: 0.25, eta: 0.95 },
              { uneven: 0.25, eta: 0.95, lag: 2, faults: true, shift: 1 },
              { uneven: 0.25, eta: 0.95, restart: 9, faults: true, shift: 5 },
              ...[0, 1, 2, 3, 4].map(runAt => ({
                uneven: 0.25,
                eta: 0.95,
                runAt,
              })),
              ...[100, 300, 500].map(pv => ({ pv })),
              { pv: 300, uneven: 0.25, eta: 0.95 },
              { pv: 300, faults: true, shift: 3, restart: 12 },
            ]
          : [
              { uneven: 0.25, eta: 0.95 },
              { uneven: 0.25, eta: 0.95, restart: 9, faults: true, shift: 5 },
              { pv: 300 },
              { pv: 300, uneven: 0.25, eta: 0.95, faults: true, shift: 1 },
            ]
      );
    },
    SIM_TIMEOUT_MS
  );
});
