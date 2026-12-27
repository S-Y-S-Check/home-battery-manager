import { describe, expect, it } from 'vitest';
import { EXEC_CONFIG, tradeStopPct, type ExecConfig } from './exec';
import { LIVE_WHY } from './live-text';
import { LiveSteer, type LiveBattery } from './live';
import type { PlanAction, PlanResult } from './planner';
import type { LiveCommand } from './steer';
import {
  holdBroken,
  keepReads,
  keptSaleWatch,
  lowestRead,
  readSaleCount,
  readSaleReads,
  readSaleWatch,
  SALE_END_MIN,
  SALE_LATE_MIN,
  SALE_LOW_MIN,
  SALE_WATCH_META,
  saleEndNear,
  saleStopRead,
} from './trade';

/**
 * Open point of review: a charge read that jitters by ± 1 %
 * took a sale under the reserve. Two mechanisms (see `trade.ts`):
 *  1. one low read stopped the sale early, the next high one started it
 *     again (a new quarter, a plan run), and so on: many writes, and the
 *     charge went down as long as some read came above the stop;
 *  2. a sale write the battery did not confirm and did after the hold that
 *     followed it (late): the tile showed the hold, the battery sold on
 *     unseen, without a socket reading down to its own lower limit.
 * Before this check, in the scan below (minute by minute, 91 % on the way out, a
 * read in whole percents ± 1 %, writes lost, unanswered, late or slow,
 * restarts, a plan that drops the sale on a low read, no socket reading,
 * DC solar, 2.4/7.2/14.4 kWh at 100–2 400 W, reserve 30 %): lowest 9.1 %;
 * 2.4 kWh at 100 W 19.8 % (review saw 26.6 %). Now: lowest 30.4 %, and
 * some 80 % fewer sale writes (the read that jitters no longer restarts a
 * sale). With a clean read the writes are those of before (checked once
 * against the code of 0.5.0: 2 664 runs, plus 7 992 runs without trading
 * with every record the same).
 *
 * Limits (`limits` test): the meta table lost at a restart in the last
 * minutes of a sale, the plan dropping the sale and that write lost: down
 * to 27.5 % (2.4 kWh at 2 400 W), the same as before this check, also with a clean
 * read; Live then cannot tell a sale from a discharge of the schedule.
 *
 * `SALE_JITTER_FULL=1` runs the whole scan (some 12 000 runs, 15 s),
 * `SALE_JITTER_LOG=1` prints the lowest charges.
 */

const MIN = 60_000;
const Q = 900_000;
// Tuesday 22-12-2026 16:00 local (a quarter start).
const T0 = Date.parse('2026-12-22T15:00:00Z');
const RES = 30;
const ETA = 0.91;
const OWN = 38;
const HOUSE = 300;
const FULL = process.env.SALE_JITTER_FULL === '1';
const LOG = process.env.SALE_JITTER_LOG === '1';
const POWERS = [100, 300, 500, 800, 1100, 2400] as const;
const CAPS = [2.4, 7.2, 14.4] as const;
const SIM_TIMEOUT_MS = 300_000;

type Fault = 'ok' | 'lost' | 'unanswered' | 'late' | 'slow';
/** As the other sale simulations: every other write goes wrong somehow. */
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

/** 64 quarters from a quarter before T0: a sale (`D<w>`, `tr`) or SELF. */
function planOf(w: number, sale: boolean): PlanResult {
  const from = T0 - Q;
  return {
    safe: false,
    reason: null,
    start: from,
    n: 64,
    rows: Array.from({ length: 64 }, (_, i) => ({
      t: from + i * Q,
      a: (sale ? `D${w}` : 'SELF') as PlanAction,
      x: sale ? -w : 0,
      soc: 50,
      p: 1,
      rw: 0,
      dw: 0,
      ...(sale ? { tr: 1 as const } : {}),
    })),
    blocks: [],
    plan: null,
    ref: null,
    inp: { soc: 50, socAgeS: 0, houseNow: HOUSE },
  };
}

/**
 * The battery: what it does apart from its tile, which (as on Homey) only
 * follows a write it confirmed. A late write is done two minutes later.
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
  pv = 0;
  private readonly size: number;
  constructor(
    cap: number,
    soc: number,
    w: number,
    /** The fault of write number n (from 0). */
    private readonly fault: (n: number, cmd: LiveCommand) => Fault,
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
    const f = this.fault(this.writes.length, cmd);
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
  step(t: number): number {
    for (const l of this.late.filter(x => x.at <= t)) this.doIt(l.cmd);
    this.late = this.late.filter(x => x.at > t);
    let p =
      this.realMode === 'homey'
        ? Math.max(-2400, Math.min(2400, this.realTp))
        : -Math.min(800, HOUSE + OWN);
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
  /** The real charge at minute 0 (%); default 3.3 % above the stop. */
  start?: number;
  /** The read jitters by ± 1 % (25/50/25 %); false: a clean read. */
  jitter?: boolean;
  seed?: number;
  faults?: boolean;
  shift?: number;
  /** A restart of the app at this minute (away 2 minutes). */
  restart?: number;
  /** ... that lost the meta table too. */
  fresh?: boolean;
  /** The minute in the 5 the plan runs come at. */
  runAt?: number;
  /** Minutes the read is behind the battery. */
  lag?: number;
  /** No socket reading (null). */
  noSocket?: boolean;
  /** The plan sells only while its read is above the stop, else SELF. */
  flip?: boolean;
  /** DC solar into the battery (W). */
  pv?: number;
  eta?: number;
  bms?: number;
}

interface SimOut {
  /** Lowest real charge (%) at the end of a minute the battery sold in. */
  minSaleSoc: number;
  stop: number;
  writes: string[];
  /** Writes that start a sale (W < 0). */
  saleWrites: number;
  records: string[];
  said: string[];
}

const pctMin = (o: Pick<Sim, 'w' | 'cap' | 'eta' | 'bms'>): number =>
  (o.w / 1000 / 60 / (o.cap * (o.bms ?? 1))) * (100 / (o.eta ?? ETA));

async function simulate(o: Sim): Promise<SimOut> {
  const cfg = configFor(o.cap, o.w);
  const stop = tradeStopPct(cfg, o.w);
  const sale = planOf(o.w, true);
  const self = planOf(o.w, false);
  const rand = rng(o.seed ?? 11);
  const start = o.start ?? stop + 3.3;
  const bat = new Bat(
    o.cap,
    start,
    o.w,
    o.faults ? n => FAULTS[(n + (o.shift ?? 0)) % FAULTS.length]! : () => 'ok',
    o.eta,
    o.bms
  );
  bat.pv = o.pv ?? 0;
  const kept = { due: `homey/${-o.w}`, meta: new Map<string, string>() };
  const said: string[] = [];
  const steer = (): LiveSteer =>
    new LiveSteer({
      battery: () => bat,
      notify: async t => void said.push(t),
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
  const x = pctMin(o);
  const lag = o.lag ?? 0;
  const runAt = o.runAt ?? 0;
  const hist: number[] = [];
  const out: SimOut = {
    minSaleSoc: 100,
    stop,
    writes: [],
    saleWrites: 0,
    records: [],
    said,
  };
  const minutes = Math.min(900, Math.ceil((start - stop + 4) / x) + 120);
  let away = -1;
  let lastSale = 0;
  for (let m = 0; m < minutes; m++) {
    const now = T0 + m * MIN;
    bat.now = now;
    const p = bat.step(now);
    hist.push(bat.soc());
    if (bat.realMode === 'homey' && p < 0) {
      out.minSaleSoc = Math.min(out.minSaleSoc, bat.soc());
      lastSale = m;
    }
    const k = m - lag;
    let read = Math.round(k >= 0 ? hist[k]! : start - (k + 1) * x);
    if (o.jitter) read += Math.round((rand() - 0.5) * 2);
    const sock = p + OWN + (rand() - 0.5) * 20;
    const meters = o.noSocket
      ? { p1W: null, socketW: null }
      : { p1W: HOUSE + sock, socketW: sock };
    if (o.restart !== undefined && m === o.restart) {
      if (o.fresh) kept.meta.clear();
      ls = steer();
      away = m + 2;
    }
    if (m < away) continue;
    if (m === 0 || m % 5 === runAt) {
      const r = await ls.run({
        nowMs: now + 30_000,
        plan: o.flip && read <= stop ? self : sale,
        config: cfg,
        selfMode: 'device',
        soc: read,
        dataAgeS: Math.min(110, 10 + lag * 60),
        ...meters,
        pvW: o.pv ?? 0,
        otherSwitch: false,
        noOtherEms: true,
      });
      const rec = r.record;
      out.records.push(
        `${m} ${rec ? `${rec.sp} ${rec.why} ${rec.how ?? ''}` : r.note}`
      );
    } else {
      await ls.minute({
        nowMs: now + 30_000,
        ...meters,
        selfMode: 'device',
        config: cfg,
        ...(ls.wantsSoc() ? { soc: read } : {}),
      });
    }
    if (m - lastSale > 60 && m > 90) break;
  }
  out.writes = bat.writes.map(
    w =>
      `${(w.t - T0) / MIN} ${w.cmd.kind === 'power' ? w.cmd.watts : w.cmd.mode} ${w.f}`
  );
  out.saleWrites = bat.writes.filter(
    w => w.cmd.kind === 'power' && w.cmd.watts < 0
  ).length;
  return out;
}

describe('the pure parts', () => {
  const T = Date.parse('2026-12-21T17:00:00Z');

  it('keeps the reads of the last 10 minutes, the lowest counts', () => {
    expect(SALE_LOW_MIN).toBe(10);
    let r = keepReads(null, T, 33);
    r = keepReads(r, T + MIN, 32);
    r = keepReads(r, T + 2 * MIN, 34);
    expect(lowestRead(r)).toBe(32);
    // An unknown read is left out; the window goes on.
    r = keepReads(r, T + 3 * MIN, null);
    r = keepReads(r, T + 4 * MIN, Number.NaN);
    expect(r.map(x => x.soc)).toEqual([33, 32, 34]);
    // 10 minutes after the 32: gone.
    r = keepReads(r, T + 11 * MIN, 35);
    expect(r.map(x => x.soc)).toEqual([34, 35]);
    // A clock that went back: reads from the future are dropped.
    expect(keepReads(r, T, 36).map(x => x.soc)).toEqual([36]);
    // At most 20 kept.
    let many = keepReads(null, T, 50);
    for (let i = 1; i < 40; i++) many = keepReads(many, T + i * 10_000, 50);
    expect(many).toHaveLength(20);
    expect(lowestRead([])).toBeNull();
    expect(lowestRead(null)).toBeNull();
  });

  it('judges the stop on the lowest read, but on the read now with DC solar', () => {
    const r = [
      { t: T, soc: 31 },
      { t: T + MIN, soc: 33 },
    ];
    expect(saleStopRead(r, 33, 0)).toBe(31);
    expect(saleStopRead(r, 33, null)).toBe(31);
    expect(saleStopRead(r, 30, 0)).toBe(30);
    expect(saleStopRead(null, 33, 0)).toBe(33);
    // DC solar into the battery: the charge may really rise in a hold.
    expect(saleStopRead(r, 33, 49)).toBe(31);
    expect(saleStopRead(r, 33, 50)).toBe(33);
    expect(saleStopRead(r, 33, Number.NaN)).toBe(31);
    expect(saleStopRead(r, null, 0)).toBeNull();
    expect(saleStopRead(r, Number.NaN, 0)).toBeNull();
  });

  it('a hold the battery does not keep: the socket, else a write not confirmed', () => {
    const base = { nowMs: T, ownW: 38, saleW: 800, unsureSaleMs: null };
    // The socket shows the battery delivering: at least half the sale's
    // power, at least 50 W, at most 150 W.
    expect(holdBroken({ ...base, socketW: -112, prevSocketW: 30 })).toBe(true);
    expect(holdBroken({ ...base, socketW: -111, prevSocketW: 30 })).toBe(false);
    expect(holdBroken({ ...base, socketW: 37, prevSocketW: 30 })).toBe(false);
    const slow = { ...base, saleW: 100 };
    expect(holdBroken({ ...slow, socketW: -12, prevSocketW: 30 })).toBe(true);
    expect(holdBroken({ ...slow, socketW: -11, prevSocketW: 30 })).toBe(false);
    expect(holdBroken({ ...base, saleW: 0, socketW: -12 })).toBe(true);
    // A socket reading that hangs (the same as at the last look) proves
    // nothing: then as without one.
    expect(holdBroken({ ...base, socketW: -762, prevSocketW: -762 })).toBe(
      false
    );
    // Without one: within 3 minutes of a sale write not confirmed.
    const u = { ...base, socketW: null, unsureSaleMs: T };
    expect(SALE_LATE_MIN).toBe(3);
    expect(holdBroken({ ...u, nowMs: T + 3 * MIN })).toBe(true);
    expect(holdBroken({ ...u, nowMs: T + 3 * MIN + 1 })).toBe(false);
    expect(holdBroken({ ...u, nowMs: T - 1 })).toBe(false);
    expect(holdBroken({ ...u, socketW: Number.NaN })).toBe(true);
    expect(
      holdBroken({ ...u, socketW: -762, prevSocketW: -762, nowMs: T + MIN })
    ).toBe(true);
    expect(holdBroken({ ...u, unsureSaleMs: null })).toBe(false);
    expect(holdBroken({ ...u, unsureSaleMs: Number.NaN })).toBe(false);
  });

  it('a sale the plan ends with a write not confirmed: near its stop or not', () => {
    // 7.2 kWh at 800 W: 5 minutes of selling = 0.93 %.
    expect(SALE_END_MIN).toBe(5);
    expect(saleEndNear(33, 32.48, 7.2, 800)).toBe(true);
    expect(saleEndNear(33.4, 32.48, 7.2, 800)).toBe(true);
    expect(saleEndNear(33.41, 32.48, 7.2, 800)).toBe(false);
    expect(saleEndNear(null, 32.48, 7.2, 800)).toBe(true);
    expect(saleEndNear(Number.NaN, 32.48, 7.2, 800)).toBe(true);
    // Unknown power or size: at the stop itself.
    expect(saleEndNear(32.48, 32.48, 7.2, 0)).toBe(true);
    expect(saleEndNear(32.49, 32.48, 0, 800)).toBe(false);
  });

  it('kept with the watch: read back, older readers unchanged, garbage', () => {
    const watch = { soc: 33, ms: 0, t: T };
    const count = { soc: 33, wh: 12, t: T };
    const reads = [
      { t: T - MIN, soc: 32 },
      { t: T, soc: 33 },
    ];
    const json = keptSaleWatch(watch, count, reads);
    expect(readSaleReads(json)).toEqual(reads);
    // What an older version reads of it is as before.
    expect(readSaleWatch(json)).toEqual(watch);
    expect(readSaleCount(json)).toEqual(count);
    expect(keptSaleWatch(watch, count)).toBe(keptSaleWatch(watch, count, []));
    expect(keptSaleWatch(null, null, null)).toBe('');
    expect(keptSaleWatch(null, null, [])).toBe('');
    const only = keptSaleWatch(null, null, reads);
    expect(readSaleWatch(only)).toBeNull();
    expect(readSaleCount(only)).toBeNull();
    expect(readSaleReads(only)).toEqual(reads);
    // An older version's watch: no reads.
    expect(readSaleReads(JSON.stringify(watch))).toBeNull();
    for (const bad of ['', 'x', 'null', '{"l":3}', '[]']) {
      expect(readSaleReads(bad), bad).toBeNull();
    }
    expect(readSaleReads(null)).toBeNull();
    expect(
      readSaleReads('{"l":[[1,30],["2",31],[3,null],[4],5,[6,32.5]]}')
    ).toEqual([
      { t: 1, soc: 30 },
      { t: 6, soc: 32.5 },
    ]);
  });
});

describe('Live', () => {
  const CAP = 7.2;
  const W = 800;
  const cfg = configFor(CAP, W);
  const STOP = tradeStopPct(cfg, W); // 32.48 %
  /** A world with a battery that sells at 800 W; writes by `fault`. */
  const world = (
    o: {
      fault?: (n: number, cmd: LiveCommand) => Fault;
      flip?: () => boolean;
      noSocket?: boolean;
      pvW?: number;
    } = {}
  ) => {
    const bat = new Bat(CAP, 40, W, o.fault ?? (() => 'ok'));
    const kept = { due: `homey/${-W}`, meta: new Map<string, string>() };
    const said: string[] = [];
    const make = () =>
      new LiveSteer({
        battery: () => bat,
        notify: async t => void said.push(t),
        toShadow: () => undefined,
        due: { read: () => kept.due, write: t => void (kept.due = t) },
        store: () => ({
          getMeta: k => kept.meta.get(k) ?? null,
          setMeta: (k, v) => void kept.meta.set(k, v),
        }),
        log: () => undefined,
        error: () => undefined,
      });
    const w = { bat, kept, said, ls: make(), restart: () => (w.ls = make()) };
    /** Minute m: the battery moves, then a plan run (m % 5 = 0) or check. */
    const tick = async (m: number, read: number, asRun = m % 5 === 0) => {
      bat.now = T0 + m * MIN;
      const p = bat.step(bat.now);
      const sock = p + OWN + (m % 2 === 0 ? 1 : -1);
      const meters = o.noSocket
        ? { p1W: null, socketW: null }
        : { p1W: HOUSE + sock, socketW: sock };
      if (asRun) {
        return (
          await w.ls.run({
            nowMs: bat.now + 30_000,
            plan: planOf(W, o.flip ? o.flip() : true),
            config: cfg,
            selfMode: 'device',
            soc: read,
            dataAgeS: 10,
            ...meters,
            pvW: o.pvW ?? 0,
            otherSwitch: false,
            noOtherEms: true,
          })
        ).record;
      }
      await w.ls.minute({
        nowMs: bat.now + 30_000,
        ...meters,
        selfMode: 'device',
        config: cfg,
        ...(w.ls.wantsSoc() ? { soc: read } : {}),
      });
      return null;
    };
    const cmds = () =>
      bat.writes.map(x => (x.cmd.kind === 'power' ? x.cmd.watts : x.cmd.mode));
    return Object.assign(w, { tick, cmds });
  };

  it('a stop at the reserve and one of a read that hangs say why', async () => {
    expect(LIVE_WHY.R).toBe(
      'de verkoop is gestopt, want de reserve is bijna bereikt'
    );
    expect(LIVE_WHY.T).toBe(
      'de verkoop is gestopt, want de gemeten laadstand van de accu verandert niet meer'
    );
    // The minute check at the reserve.
    const a = world();
    expect(await a.tick(0, 34)).toMatchObject({ sp: -W, why: 'Q' });
    await a.tick(1, 32);
    expect(a.cmds()).toEqual([0]);
    expect(a.said.at(-1)).toMatch(
      /De accu bewaart nu zijn lading\. De verkoop is gestopt, want de reserve is bijna bereikt\. Daarvoor leverde hij 800 W\.$/
    );
    // The plan run after it: held, with the reason (the page shows it).
    expect(await a.tick(5, 33)).toMatchObject({
      sp: 0,
      why: 'R',
      how: 'reserve bereikt (handelen)',
    });
    // A read that hangs: the minute check holds once some 1.5 % was sold.
    const b = world();
    await b.tick(0, 40);
    for (let m = 1; m <= 12; m++) await b.tick(m, 40);
    expect(b.cmds()).toEqual([0]);
    expect(b.said.at(-1)).toMatch(
      / De verkoop is gestopt, want de gemeten laadstand van de accu verandert niet meer\. Daarvoor leverde hij 800 W\.$/
    );
    expect(await b.tick(15, 40)).toMatchObject({
      sp: 0,
      why: 'T',
      how: 'lading staat stil (handelen)',
    });
  });

  it('a read that jumps back above the stop does not start the sale again for 10 minutes', async () => {
    const w = world();
    await w.tick(0, 34);
    await w.tick(1, 32); // the stop (32.48 %)
    expect(w.cmds()).toEqual([0]);
    // Higher reads: held while the 32 is of the last 10 minutes, also in
    // a new quarter (before this check the sale started again at minute 15).
    for (const m of [2, 3, 4, 5, 6, 7, 8, 9, 10]) await w.tick(m, 34);
    expect(await w.tick(10, 34)).toMatchObject({ sp: 0, why: 'R' });
    expect(w.cmds()).toEqual([0]);
    // From minute 12 the low read is gone: the plan run at 15 sells.
    for (const m of [11, 12, 13, 14]) await w.tick(m, 34);
    expect(await w.tick(15, 34)).toMatchObject({ sp: -W, why: 'Q' });
    expect(w.cmds()).toEqual([0, -W]);
  });

  it('with DC solar into the battery a higher read counts at once, as before', async () => {
    // The charge may really rise in a hold: the next quarter sells again.
    const w = world({ pvW: 300 });
    await w.tick(0, 34);
    await w.tick(1, 32);
    for (const m of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]) {
      await w.tick(m, 34);
    }
    expect(await w.tick(15, 34)).toMatchObject({ sp: -W });
    expect(w.cmds()).toEqual([0, -W]);
  });

  it('the reads are kept over a restart', async () => {
    const w = world();
    await w.tick(0, 34);
    await w.tick(1, 32);
    expect(readSaleReads(w.kept.meta.get(SALE_WATCH_META))).toHaveLength(2);
    w.restart();
    // The first run after the start: the kept low read holds the sale.
    expect(await w.tick(5, 34)).toMatchObject({ sp: 0, why: 'R' });
    expect(w.cmds()).toEqual([0]);
  });

  it('a sale write done after the hold: the socket shows it, the hold is written again', async () => {
    // The sale write at minute 15 comes two minutes late; the stop at 16
    // is confirmed; at 17 the battery sells after all, the tile says 0 W.
    const w = world({
      fault: (n, cmd) =>
        cmd.kind === 'power' && cmd.watts < 0 && n === 1 ? 'late' : 'ok',
    });
    await w.tick(0, 34);
    await w.tick(1, 32);
    for (const m of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]) {
      await w.tick(m, 34);
    }
    expect(await w.tick(15, 34)).toMatchObject({ sp: -W });
    await w.tick(16, 32);
    expect(w.cmds()).toEqual([0, -W, 0]);
    // At 17 the late sale arrives: the battery sells that minute while the
    // tile says 0 W; the socket shows it, the minute check holds again.
    const e = w.bat.e;
    await w.tick(17, 32);
    expect(w.bat.e).toBeLessThan(e - 0.012);
    expect(w.bat.tileTp).toBe(0);
    expect(w.cmds()).toEqual([0, -W, 0, 0]);
    expect(w.bat.writes.at(-1)!.t).toBe(T0 + 17 * MIN);
    expect(w.bat.realTp).toBe(0);
    // Then quiet: no write every minute.
    for (const m of [18, 19, 20, 21, 22, 23, 24]) await w.tick(m, 32);
    expect(w.cmds()).toEqual([0, -W, 0, 0]);
  });

  it('also at a plan run that holds a sale the execution would start again', async () => {
    // As above, but the late sale arrives at a plan run (here at minute
    // 17) in which the execution wants to sell (the read is up again)
    // while the minute check held the sale at 16: held, and written again.
    const w = world({
      fault: (n, cmd) =>
        cmd.kind === 'power' && cmd.watts < 0 && n === 1 ? 'late' : 'ok',
    });
    await w.tick(0, 34);
    await w.tick(1, 32);
    for (const m of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]) {
      await w.tick(m, 34);
    }
    await w.tick(15, 34);
    await w.tick(16, 32);
    expect(w.cmds()).toEqual([0, -W, 0]);
    expect(await w.tick(17, 34, true)).toMatchObject({
      sp: 0,
      why: 'R',
      w: 'target_power 0 W',
    });
    expect(w.cmds()).toEqual([0, -W, 0, 0]);
    expect(w.bat.realTp).toBe(0);
  });

  it('without a socket reading: the hold is written again for 3 minutes after a sale write not confirmed', async () => {
    const w = world({
      noSocket: true,
      fault: (n, cmd) =>
        cmd.kind === 'power' && cmd.watts < 0 && n === 1 ? 'late' : 'ok',
    });
    await w.tick(0, 34);
    await w.tick(1, 32);
    for (const m of [2, 3, 4, 5, 6, 7, 8, 9, 10, 11, 12, 13, 14]) {
      await w.tick(m, 34);
    }
    await w.tick(15, 34); // the sale write, late
    await w.tick(16, 32); // the stop
    for (const m of [17, 18, 19, 20, 21]) await w.tick(m, 32);
    // 17 and 18 (within 3 minutes of 15:30), not after.
    expect(
      w.bat.writes.map(
        x =>
          `${(x.t - T0) / MIN} ${x.cmd.kind === 'power' ? x.cmd.watts : x.cmd.mode}`
      )
    ).toEqual(['1 0', '15 -800', '16 0', '17 0', '18 0']);
    expect(w.bat.realTp).toBe(0);
  });

  it('a socket reading that hangs at the sale: no write every minute', async () => {
    const w = world();
    await w.tick(0, 34);
    await w.tick(1, 32);
    // The socket sticks at the sale's value from here (as in the review
    // for a grid meter).
    const stuck = { p1W: HOUSE - 762, socketW: -762 };
    for (let m = 2; m <= 9; m++) {
      w.bat.now = T0 + m * MIN;
      w.bat.step(w.bat.now);
      await w.ls.minute({
        nowMs: w.bat.now + 30_000,
        ...stuck,
        selfMode: 'device',
        config: cfg,
        soc: 32,
      });
    }
    // One look that moved (from 39 W to -762 W) writes once; then nothing.
    expect(w.cmds()).toEqual([0, 0]);
  });

  it('a sale the plan ends near its stop with a lost write: sent again the next minute', async () => {
    // A restart at 31: Live away until its plan run at 35; the plan then
    // sells no more (SELF) and that write is lost.
    let sale = true;
    const w = world({
      flip: () => sale,
      fault: (n, cmd) => (cmd.kind === 'self' && n === 0 ? 'lost' : 'ok'),
    });
    await w.tick(0, 40);
    for (let m = 1; m < 31; m++) await w.tick(m, 40 - Math.floor(m / 5));
    expect(w.cmds()).toEqual([]);
    w.restart();
    sale = false;
    expect(await w.tick(35, 33)).toMatchObject({ m: 'D', ok: 0 });
    await w.tick(36, 33);
    expect(w.cmds()).toEqual(['device', 'device']);
    expect(w.bat.realMode).toBe('device');
    // Far above the stop it waits for the next plan run, as before.
    const far = world({
      flip: () => sale,
      fault: (n, cmd) => (cmd.kind === 'self' && n === 0 ? 'lost' : 'ok'),
    });
    sale = true;
    await far.tick(0, 40);
    sale = false;
    await far.tick(5, 39);
    await far.tick(6, 39);
    expect(far.cmds()).toEqual(['device']);
    await far.tick(10, 39);
    expect(far.cmds()).toEqual(['device', 'device']);
  });

  it('without trading nothing of this: a discharge of the schedule after a start', async () => {
    // The tile discharges (the weekly schedule), the plan has no sale:
    // a lost write is sent again at the next plan run, as in 0.4.29.
    const bat = new Bat(CAP, 33, W, n => (n === 0 ? 'lost' : 'ok'));
    const ls = new LiveSteer({
      battery: () => bat,
      notify: async () => undefined,
      toShadow: () => undefined,
      log: () => undefined,
      error: () => undefined,
    });
    const selfPlan = planOf(W, false);
    bat.now = T0;
    await ls.run({
      nowMs: T0 + 30_000,
      plan: selfPlan,
      config: cfg,
      selfMode: 'device',
      soc: 33,
      dataAgeS: 10,
      p1W: 0,
      socketW: -762,
      pvW: 0,
      otherSwitch: false,
      noOtherEms: true,
    });
    await ls.minute({
      nowMs: T0 + MIN + 30_000,
      p1W: 0,
      socketW: -762,
      selfMode: 'device',
      config: cfg,
      ...(ls.wantsSoc() ? { soc: 33 } : {}),
    });
    expect(ls.wantsSoc()).toBe(false);
    expect(bat.writes.map(x => x.cmd.kind)).toEqual(['self']);
    expect(STOP).toBeCloseTo(32.48, 2);
  });
});

describe('simulations', () => {
  /** The variants of one battery and power (more with the full scan). */
  const variants = (cap: number, w: number): Sim[] => {
    const at = Math.round(3.3 / pctMin({ w, cap }));
    const seeds = FULL ? 12 : 3;
    const out: Sim[] = [];
    for (let seed = 0; seed < seeds; seed++) {
      const shift = (seed * 3) % 8;
      const v = { w, cap, jitter: true, seed };
      out.push(
        { ...v },
        { ...v, faults: true, shift },
        { ...v, faults: true, shift: (shift + 5) % 8, noSocket: true },
        { ...v, faults: true, shift, lag: 1 + (seed % 2), runAt: seed % 5 },
        { ...v, faults: true, shift, flip: true },
        {
          ...v,
          faults: true,
          shift: (shift + 1) % 8,
          flip: true,
          noSocket: true,
        },
        { ...v, faults: true, shift, pv: Math.min(300, w / 2) },
        { ...v, faults: true, shift, eta: 0.85, bms: 0.95 }
      );
      for (let d = -8; d <= 10; d += FULL ? 1 : 3) {
        const restart = Math.max(1, at + d);
        out.push(
          { ...v, faults: true, shift, restart },
          { ...v, faults: true, shift: (shift + 3) % 8, restart, flip: true }
        );
      }
    }
    return out;
  };

  it(
    'a read that jitters by ± 1 %: never under the reserve, few sale writes',
    async () => {
      const rows: string[] = [];
      let worst = 100;
      const plain = { n: 0, writes: 0 };
      for (const cap of CAPS) {
        for (const w of POWERS) {
          let low = 100;
          let lowAt = '';
          for (const v of variants(cap, w)) {
            const r = await simulate(v);
            const what = JSON.stringify(v);
            expect(r.minSaleSoc, what).toBeGreaterThanOrEqual(RES);
            // A read that jitters no longer starts the sale again and
            // again: without faults at most 6 sale writes a run, under 1 on
            // average (before this check up to 34, on average 1 to 28 by power).
            if (!v.faults && v.restart === undefined) {
              expect(r.saleWrites, what).toBeLessThanOrEqual(6);
              plain.n++;
              plain.writes += r.saleWrites;
            }
            if (r.minSaleSoc < low) {
              low = r.minSaleSoc;
              lowAt = what;
            }
          }
          worst = Math.min(worst, low);
          rows.push(`${cap} kWh ${w} W: lowest ${low.toFixed(2)} % ${lowAt}`);
        }
      }
      if (LOG) console.log(rows.join('\n'));
      expect(worst).toBeGreaterThanOrEqual(RES);
      expect(plain.writes / plain.n).toBeLessThan(1);
    },
    SIM_TIMEOUT_MS
  );

  it(
    'a clean read: a healthy sale sells down to its stop and is held once',
    async () => {
      for (const cap of CAPS) {
        for (const w of POWERS) {
          const r = await simulate({ w, cap });
          const what = JSON.stringify({ w, cap });
          expect(r.minSaleSoc, what).toBeGreaterThanOrEqual(RES);
          expect(r.minSaleSoc, what).toBeLessThan(r.stop + 1);
          // One write: the hold at the stop, with its reason.
          expect(
            r.writes.map(x => x.split(' ')[1]),
            what
          ).toEqual(['0']);
          expect(r.said.at(-1), what).toMatch(
            /verkoop is gestopt, want de reserve/
          );
        }
      }
    },
    SIM_TIMEOUT_MS
  );

  it(
    'limits: the meta table lost at a restart, with a lost write',
    async () => {
      // Live then knows nothing of the sale it ran (no reads, no watch):
      // when the plan drops the sale and that write is lost, the battery
      // sells on until the next plan run; the same as before this check, also with
      // a clean read. Worst 27.49 % (2.4 kWh at 2 400 W); 7.2 kWh up to
      // 1 100 W: 30.0 % or more.
      let worst = 100;
      for (const cap of CAPS) {
        for (const w of POWERS) {
          const at = Math.round(3.3 / pctMin({ w, cap }));
          for (const d of FULL ? [-6, -4, -2, 0, 2, 4] : [-4, 0]) {
            for (const jitter of [false, true]) {
              const r = await simulate({
                w,
                cap,
                jitter,
                faults: true,
                shift: 1,
                restart: Math.max(1, at + d),
                fresh: true,
                flip: true,
              });
              worst = Math.min(worst, r.minSaleSoc);
            }
          }
        }
      }
      expect(worst).toBeGreaterThanOrEqual(RES - 2.6);
    },
    SIM_TIMEOUT_MS
  );
});

describe('review: the new minute writes respect the other safety rules', () => {
  const CAP = 7.2;
  const W = 800;
  const cfg = configFor(CAP, W);
  /** Quarters from T0 − Q: S a sale (`tr`), G a charge from the grid, H hold, else SELF. */
  const planFrom = (kinds: string, soc0: number): PlanResult => {
    const from = T0 - Q;
    let soc = soc0;
    return {
      safe: false,
      reason: null,
      start: from,
      n: kinds.length,
      rows: [...kinds].map((k, i) => {
        if (k === 'G') soc += ((2.4 * 0.25 * ETA) / CAP) * 100;
        if (k === 'S') soc -= ((0.8 * 0.25) / ETA / CAP) * 100;
        return {
          t: from + i * Q,
          a: (k === 'G'
            ? 'G2400'
            : k === 'S'
              ? `D${W}`
              : k === 'H'
                ? 'HOLD'
                : 'SELF') as PlanAction,
          x: k === 'G' ? 2400 : k === 'S' ? -W : 0,
          soc: Math.round(soc * 100) / 100,
          p: 1,
          rw: 0,
          dw: 0,
          ...(k === 'S' ? { tr: 1 as const } : {}),
        };
      }),
      blocks: [],
      plan: null,
      ref: null,
      inp: { soc: soc0, socAgeS: 0, houseNow: HOUSE },
    };
  };
  /** Live selling at 800 W; the writes numbered in `bad` go wrong (lost). */
  const world = (bad: number[], soc = 34) => {
    const bat = new Bat(CAP, soc, W, n => (bad.includes(n) ? 'lost' : 'ok'));
    const kept = { due: `homey/${-W}` };
    const said: string[] = [];
    const ls = new LiveSteer({
      battery: () => bat,
      notify: async t => void said.push(t),
      toShadow: () => undefined,
      due: { read: () => kept.due, write: t => void (kept.due = t) },
      log: () => undefined,
      error: () => undefined,
    });
    const run = (m: number, plan: PlanResult, soc: number, p1W = 300) => {
      bat.now = T0 + m * MIN;
      return ls.run({
        nowMs: bat.now + 30_000,
        plan,
        config: cfg,
        selfMode: 'device',
        soc,
        dataAgeS: 10,
        p1W,
        socketW: p1W - HOUSE,
        pvW: 0,
        otherSwitch: false,
        noOtherEms: true,
      });
    };
    const minute = (m: number, p1W = 300) => {
      bat.now = T0 + m * MIN;
      return ls.minute({
        nowMs: bat.now + 30_000,
        p1W,
        socketW: -762,
        selfMode: 'device',
        config: cfg,
        ...(ls.wantsSoc() ? { soc: 33 } : {}),
      });
    };
    const watts = () =>
      bat.writes.map(x => (x.cmd.kind === 'power' ? x.cmd.watts : x.cmd.mode));
    return { bat, ls, said, run, minute, watts };
  };
  // A sale until 18:15, then the plan charges from the grid; the charge
  // write at the run of 18:15 is lost, near the sale's stop (32.48 %).
  const plan = planFrom('SSGGGG', 36);

  it('a sale the plan ends into a charge: no charge above the group ceiling', async () => {
    const w = world([0, 1]);
    await w.run(10, plan, 34);
    expect((await w.run(15, plan, 33)).record).toMatchObject({
      a: 'G2400',
      sp: 2400,
      ok: 0,
    });
    // The group guard asks for 1 000 W; that write is lost as well.
    expect(await w.ls.setGroupCap(1000)).toBe(false);
    await w.minute(16);
    await w.minute(17);
    // Before the review the minute check sent the 2 400 W again.
    expect(w.watts()).toEqual([2400, 1000]);
    expect(w.watts().filter(x => typeof x === 'number' && x > 1000)).toEqual([
      2400,
    ]);
  });

  it('a sale the plan ends into a charge: not again after the overload check', async () => {
    const w = world([0, 1]);
    await w.run(10, plan, 34);
    await w.run(15, plan, 33);
    // 7.5 kW from the grid: self-consumption until the next quarter (that
    // write is lost too); the minute after, the charge must not come back.
    expect(await w.minute(16, 7500)).toMatchObject({ ok: 'E' });
    await w.minute(17, 7000);
    await w.minute(18, 7000);
    expect(w.watts()).toEqual([2400, 'device']);
  });

  it('a hold of safety net 3 in a quarter that sells keeps its reason', async () => {
    // The battery on self-consumption delivers 700 W by itself at two runs
    // (safety net 3: hold until the whole hour); the plan of that quarter
    // is a sale by then, at the reserve: the hold still says 'Z'.
    const bat = new Bat(CAP, 32, W, () => 'ok');
    bat.tileMode = bat.realMode = 'device';
    bat.tileTp = bat.realTp = 0;
    const said: string[] = [];
    const ls = new LiveSteer({
      battery: () => bat,
      notify: async t => void said.push(t),
      toShadow: () => undefined,
      log: () => undefined,
      error: () => undefined,
    });
    const self = planFrom('FFFFFF', 32);
    const sale = planFrom('FSSSSS', 32);
    const run = async (m: number, p: PlanResult) => {
      bat.now = T0 + m * MIN;
      return (
        await ls.run({
          nowMs: bat.now + 30_000,
          plan: p,
          config: cfg,
          selfMode: 'device',
          soc: 32,
          dataAgeS: 10,
          p1W: -600,
          socketW: -700,
          pvW: 0,
          otherSwitch: false,
          noOtherEms: true,
        })
      ).record;
    };
    await run(0, self);
    await run(5, self);
    const r = await run(10, sale);
    expect(r).toMatchObject({ a: 'D800', m: 'H', sp: 0, why: 'Z' });
    expect(said.at(-1)).toContain(LIVE_WHY.Z.slice(1));
  });
});
