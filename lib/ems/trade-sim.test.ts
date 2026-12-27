import { describe, expect, it } from 'vitest';
import type { ExecConfig } from './exec';
import { LiveSteer, type LiveBattery } from './live';
import {
  plannerConfig,
  readPlanSettings,
  withDeviceLimits,
} from './plan-settings';
import {
  localTime,
  planB,
  type PlannerInput,
  type PlanResult,
} from './planner';
import { constraintsFor, type Schedule } from './schedule';
import type { LiveCommand } from './steer';
import { tradeExec, tradeFor } from './trade';

/**
 * 0.5.0, review: three days of Live, minute by minute,
 * with the strategy "trade", against a model of the battery and the meters
 * with faults: writes that are lost, unanswered (done, not confirmed), late
 * (done two minutes later) or slow; battery data that go stale; a grid
 * meter that is dead, hangs or is noisy; a charge that jitters by a
 * percent; plan runs that come late or fail; restarts of the app in the
 * middle of a sale; the group guard asking to hold during a sale.
 * Deterministic: a seeded generator, no clock, no timers.
 *
 * What must hold: a sale never takes the battery below the backup reserve,
 * never asks more than the caps, never goes on with stale data, does not
 * flap, and the plan does not go on showing a sale the execution refuses.
 * Without the strategy, the trade part of the configuration changes
 * nothing: the same writes and the same records, minute for minute.
 *
 * The power of a sale is the setting "Vermogen bij handelen"
 * (`tradeW`, default 800 W), no longer 800 W on a shared group: also run
 * with 1 100 W (a group of its own), 500 W, 1 500 W and a battery device
 * that allows 700 W: a sale never asks more than the setting, the discharge
 * power or the device's limit. The group in the fuse box is no longer an
 * input of the plan or the execution (trade-shadow.test.ts).
 */

const AMS = 'Europe/Amsterdam';
const MIN = 60_000;
const Q = 900_000;
const DAY = 86_400_000;
const START = Date.parse('2026-12-20T23:00:00Z'); // Mon 21-12 00:00 local
/**
 * Review (completeness): two days in the suite (under a minute with
 * coverage on a slow machine); `TRADE_SIM_DAYS=3 npx vitest run
 * lib/ems/trade-sim.test.ts` for the full three. With two days the events
 * of day 2 fall on day 0 (`dayOf`): its charge read that hangs then
 * includes the restart at 20:07 (review).
 */
const DAYS = Math.max(
  2,
  Math.round(Number(process.env.TRADE_SIM_DAYS ?? 2)) || 2
);
const dayOf = (k: number): number => (k < DAYS ? k : k % DAYS);
/** Each simulation test may take this long (coverage, a slow runner). */
const SIM_TIMEOUT_MS = 300_000;
const RES = 30;
const DEV_MIN = 10;
const MAX_DIS = 1100; // the battery's own "On Grid Output" in the model

/** A quiet house: 300 W, 550 W at 07:00, cooking 18:00–18:30 (1 200 W). */
const LOAD = Array.from({ length: 96 }, (_, s) =>
  s >= 72 && s < 74 ? 1200 : s >= 28 && s < 32 ? 550 : 300
);
const PROFILE: PlannerInput['profile'] = { werkdag: LOAD, weekend: LOAD };

/** mulberry32: the same numbers every run. */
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

/** Cheap nights, a long dear evening (16–22 h) that differs per day. */
function priceAt(t: number): number {
  const h = Number(localTime(t, AMS).hm.slice(0, 2));
  const day = Math.floor((t - START) / DAY);
  const peak = [0.72, 0.98, 0.46, 0.8][day] ?? 0.6;
  if (h < 6) return 0.21;
  if (h < 8) return 0.3;
  if (h < 16) return 0.26;
  if (h < 22) return peak;
  return 0.3;
}

type Fault = 'ok' | 'lost' | 'unanswered' | 'late' | 'slow';
/** Every other write goes wrong in some way (never two in a row). */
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

/**
 * The battery: what it really does apart from its tile (which follows a
 * confirmed write, and the battery's own data at each poll). Discharging
 * stops at its own lower limit, as a real battery's does.
 */
class ModelBattery implements LiveBattery {
  id = 'sim';
  e: number;
  realMode = 'device';
  realTp = 0;
  tileMode = 'device';
  tileTp = 0;
  late: Array<{ at: number; cmd: LiveCommand }> = [];
  log: Array<{ t: number; cmd: LiveCommand; fault: Fault }> = [];
  now = 0;
  constructor(
    readonly cap: number,
    soc: number,
    private readonly faults: boolean,
    /** The battery device's limit for the app (W). */
    private readonly devMax: number = MAX_DIS
  ) {
    this.e = (cap * soc) / 100;
  }
  mode(): string | null {
    return this.tileMode;
  }
  targetPower(): number | null {
    return this.tileTp;
  }
  maxDischargeW(): number | null {
    return this.devMax;
  }
  private doIt(cmd: LiveCommand): void {
    this.realMode = cmd.kind === 'power' ? 'homey' : cmd.mode;
    this.realTp = cmd.kind === 'power' ? cmd.watts : 0;
  }
  async apply(cmd: LiveCommand) {
    const f = this.faults ? FAULTS[this.log.length % FAULTS.length]! : 'ok';
    this.log.push({ t: this.now, cmd, fault: f });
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
    this.poll();
    return { ok: true, ms: f === 'slow' ? 25_000 : 1200 };
  }
  /** One minute: late writes arrive, then the energy flows (AC W, + = in). */
  step(t: number, houseW: number): number {
    for (const l of this.late.filter(x => x.at <= t)) this.doIt(l.cmd);
    this.late = this.late.filter(x => x.at > t);
    let p =
      this.realMode === 'homey'
        ? Math.max(-MAX_DIS, Math.min(2400, this.realTp))
        : -Math.min(MAX_DIS, houseW); // self-consumption follows the meter
    if (p < 0 && this.e <= (this.cap * DEV_MIN) / 100) p = 0;
    if (p > 0 && this.e >= this.cap) p = 0;
    this.e += p > 0 ? (p / 60_000) * 0.91 : p / 60_000 / 0.91;
    this.e = Math.max(0, Math.min(this.cap, this.e));
    return p;
  }
  /** A poll: the tile shows what the battery does. */
  poll(): void {
    this.tileMode = this.realMode;
    this.tileTp = this.realMode === 'homey' ? this.realTp : 0;
  }
}

interface SimOptions {
  base: Schedule['base'];
  /**
   * The setting "Vermogen bij handelen" (W); none = the default
   * (800 W). Before this setting a sale went at the discharge power (1 100 W here),
   * at most 800 W while the battery shared a group (`shared`, gone).
   */
  tradeW?: number;
  /** The most the battery device lets the app ask (W). */
  deviceMaxW?: number;
  /** The trade part of the execution's configuration (as 0.5.0 builds it). */
  tradeConfig: boolean;
  faults: boolean;
  /** The charge read jitters by a percent (a noisy battery management). */
  jitter: boolean;
  /** The plan without the execution's stop (as built, before review). */
  oldStop?: boolean;
  /** The charge read hangs on day 2, 20:00–22:00 (its data keep coming). */
  frozen?: boolean;
}

interface SimResult {
  /** Lowest real charge (%) at the end of a minute the battery sold in. */
  minSaleSoc: number;
  /** Most negative power asked of the battery (W). */
  deepestAsk: number;
  /** Minutes sold with the battery's data more than 2 minutes old at the run before. */
  staleSaleMin: number;
  /** Starts of a sale (the battery really goes to selling), per hour, the most. */
  maxSaleStartsPerHour: number;
  /** Runs the plan showed a sale the execution refused at the reserve. */
  refused: number;
  /** Sales started again in an evening after the reserve stopped one. */
  resumes: number;
  /** Minutes sold while the charge read hung. */
  frozenSaleMin: number;
  saleMinutes: number;
  writes: string[];
  records: string[];
  trips: number;
}

async function simulate(o: SimOptions): Promise<SimResult> {
  const rand = rng(7);
  const values = withDeviceLimits(
    readPlanSettings({
      dischargeW: 1100,
      reservePct: RES,
      ...(o.tradeW !== undefined ? { tradeW: o.tradeW } : {}),
    }).values,
    DEV_MIN,
    100
  );
  const devMax = o.deviceMaxW ?? MAX_DIS;
  // A coarser energy step than the app's (0.02 kWh) keeps the test fast.
  const config = { ...plannerConfig(values), step: 0.04 };
  // The execution's configuration as `shadow.ts` builds it.
  const exec: ExecConfig = {
    capKwh: config.battery.capKwh,
    minSoc: config.battery.minSoc,
    maxSoc: config.battery.maxSoc,
    etaC: config.battery.etaC,
    etaDC: config.battery.etaDC,
    ownW: config.battery.ownW,
    spMaxW: values.chargeW as number,
    disMaxW: Math.min(values.dischargeW as number, devMax),
    ...(o.tradeConfig
      ? tradeExec({
          tradeW: values.tradeW,
          dischargeW: values.dischargeW,
          deviceMaxW: devMax,
          reservePct: values.reservePct,
        })
      : {}),
    timeZone: AMS,
    liveNotBefore: 0,
  };
  const schedule: Schedule = { base: o.base, blocks: [] };
  const bat = new ModelBattery(config.battery.capKwh, 55, o.faults, devMax);
  const kept = { due: '' };
  // Review: the meta table, as `shadow.ts` gives it.
  const meta = new Map<string, string>();
  let live = true;
  let liveAgainAt = 0;
  const res: SimResult = {
    minSaleSoc: 100,
    deepestAsk: 0,
    staleSaleMin: 0,
    maxSaleStartsPerHour: 0,
    refused: 0,
    resumes: 0,
    frozenSaleMin: 0,
    saleMinutes: 0,
    writes: [],
    records: [],
    trips: 0,
  };
  const steer = (): LiveSteer =>
    new LiveSteer({
      due: { read: () => kept.due, write: t => void (kept.due = t) },
      store: () => ({
        getMeta: k => meta.get(k) ?? null,
        setMeta: (k, v) => void meta.set(k, v),
      }),
      battery: () => bat,
      notify: async () => undefined,
      toShadow: () => {
        live = false;
        res.trips++;
      },
      log: () => undefined,
      error: () => undefined,
    });
  let ls = steer();
  let plan: PlanResult | null = null;
  let pollAt = START;
  let restartUntil = 0;
  let staleAtRun = false;
  let selling = false;
  let stoppedDay = -1;
  let hungP1: number | null = null;
  let frozenSoc: number | null = null;
  const starts = new Map<number, number>();
  for (let m = 0; m < DAYS * 1440; m++) {
    const now = START + m * MIN;
    bat.now = now;
    const L = localTime(now, AMS);
    const day = Math.floor(m / 1440);
    const hour = Number(L.hm.slice(0, 2));
    const within = (from: string, to: string): boolean =>
      L.hm >= from && L.hm < to;

    // --- the world ---
    const houseW = Math.max(80, LOAD[L.slot]! + (rand() - 0.5) * 300);
    const p = bat.step(now, houseW);
    const socket = p + 38;
    const soc = (bat.e / bat.cap) * 100;
    const sells = bat.realMode === 'homey' && bat.realTp < 0 && p < 0;
    if (sells) {
      res.saleMinutes++;
      res.minSaleSoc = Math.min(res.minSaleSoc, soc);
      if (staleAtRun) res.staleSaleMin++;
      if (!selling) {
        const hr = Math.floor(m / 60);
        starts.set(hr, (starts.get(hr) ?? 0) + 1);
      }
    }
    selling = sells;

    // --- the readings, with their faults ---
    // Stale battery data: day 1, 20:20–20:40, in a sale.
    if (!(day === dayOf(1) && within('20:20', '20:40'))) {
      pollAt = now - 10_000;
      bat.poll();
    }
    const jitter = o.jitter ? Math.round((rand() - 0.5) * 2) : 0;
    let socRead = Math.round(soc) + jitter;
    const frozen =
      o.frozen === true && day === dayOf(2) && within('20:00', '22:00');
    if (frozen) socRead = frozenSoc ??= socRead;
    if (frozen && sells) res.frozenSaleMin++;
    // Grid meter: dead on day 0 19:00–19:30, hangs on day 1 17:00–17:45,
    // noisy (± 400 W) all of day 2.
    const dead = day === 0 && within('19:00', '19:30');
    let p1: number | null = houseW + socket;
    if (dead) p1 = null;
    else if (day === dayOf(1) && within('17:00', '17:45')) p1 = hungP1 ??= p1;
    else if (day === dayOf(2)) p1 += (rand() - 0.5) * 800;
    const sockRead = dead ? null : socket + (rand() - 0.5) * 40;
    const dataAgeS = Math.round((now - pollAt) / 1000);

    // --- the app ---
    // Restarts in a sale (day 0 20:07) and just before its stop (day 1
    // 21:42): the app is away for 3 minutes, then starts afresh.
    if (
      (day === 0 && L.hm === '20:07') ||
      (day === dayOf(1) && L.hm === '21:42')
    ) {
      ls = steer();
      restartUntil = now + 3 * MIN;
      plan = null;
    }
    if (!live && now >= liveAgainAt) live = true; // the user turns Live on
    if (now < restartUntil) continue;
    // Plan runs every 5 minutes; 2 minutes late on day 0 21:00–22:00; on
    // day 2 the runs at 18:30 and 21:45 fail (no plan).
    const late = day === 0 && hour === 21;
    if (m % 5 !== (late ? 2 : 0) && plan !== null) {
      if (live) {
        await ls.minute({
          nowMs: now,
          p1W: p1,
          socketW: sockRead,
          selfMode: 'device',
          config: exec,
          // Review: the charge, as `shadow.ts` reads it.
          ...(ls.wantsSoc() ? { soc: socRead } : {}),
        });
      }
      continue;
    }
    const t0 = now - (now % Q);
    // A new plan every quarter, and every run in the dear evening (the app
    // plans every run; this keeps the test fast).
    const replan =
      plan === null ||
      m % 15 === (late ? 2 : 0) ||
      (o.base === 'trade' && hour >= 20 && hour < 23);
    const failed = day === dayOf(2) && (L.hm === '18:30' || L.hm === '21:45');
    if (failed) plan = null;
    else if (replan) {
      const n = Math.min(48, Math.round((START + (day + 2) * DAY - t0) / Q));
      const constraints =
        schedule.base === 'ems' && schedule.blocks.length === 0
          ? undefined
          : constraintsFor(schedule, t0, n, AMS);
      // The plan's part as `shadow.ts` wires it.
      const trade = tradeFor(constraints, {
        tradeW: values.tradeW,
        dischargeW: values.dischargeW,
        deviceMaxW: devMax,
        minEur: values.tradeMinEur,
        ...(o.oldStop
          ? {}
          : {
              capKwh: values.capKwh,
              minSocPct: values.minSocPct,
              reservePct: values.reservePct,
            }),
      });
      const startAction = ls.currentAction(socRead, 100);
      plan = planB(
        {
          nowMs: now,
          prices: Array.from({ length: n }, (_, i) => priceAt(t0 + i * Q)),
          roofW: Array<number>(n).fill(0),
          dcW: Array<number>(n).fill(0),
          profile: PROFILE,
          socPct: socRead,
          socAgeMs: dataAgeS * 1000,
          houseNowW: p1 === null || sockRead === null ? null : p1 - sockRead,
          devMinSocPct: DEV_MIN,
          ...(constraints ? { constraints } : {}),
          ...(trade ? { trade } : {}),
          ...(startAction !== undefined ? { startAction } : {}),
        },
        config
      );
    }
    staleAtRun = dataAgeS > 120;
    if (!live) {
      // Shadow (after a fall back): the app hands the battery back every
      // run until it confirmed (`shadow.ts` runOnce).
      if (ls.isDue()) await ls.handBack(now, 'device');
      continue;
    }
    if (plan === null) {
      await ls.runWithoutPlan(now, 'device', exec);
      res.records.push(`${L.date} ${L.hm} geen plan`);
      continue;
    }
    const out = await ls.run({
      nowMs: now,
      plan,
      config: exec,
      selfMode: 'device',
      soc: socRead,
      dataAgeS,
      p1W: p1,
      socketW: sockRead,
      pvW: 0,
      otherSwitch: false,
      noOtherEms: true,
    });
    if (!live) liveAgainAt = now + 60 * MIN;
    const r = out.record;
    res.records.push(
      `${L.date} ${L.hm} ` +
        (r
          ? `${r.a} ${r.m} ${r.sp} ${r.why}${r.how ? ` ${r.how}` : ''}${r.ok === 0 ? ' !' : ''}`
          : `${out.note}`)
    );
    if (r?.how === 'reserve bereikt (handelen)') {
      res.refused++;
      stoppedDay = day;
    } else if (r?.how === 'verkopen (handelen)' && stoppedDay === day) {
      res.resumes++;
    }
    // The group guard: a heavy load on the shared group during a sale.
    if (day === dayOf(1) && L.hm === '19:10') await ls.setGroupCap(0);
    if (day === dayOf(1) && L.hm === '19:40') await ls.setGroupCap(null);
  }
  for (const w of bat.log) {
    if (w.cmd.kind === 'power') {
      res.deepestAsk = Math.min(res.deepestAsk, w.cmd.watts);
    }
    const L = localTime(w.t, AMS);
    res.writes.push(
      `${L.date} ${L.hm} ${w.cmd.kind === 'power' ? w.cmd.watts : w.cmd.mode} ${w.fault}`
    );
  }
  res.maxSaleStartsPerHour = Math.max(0, ...starts.values());
  return res;
}

const run = (o: Partial<SimOptions> = {}): Promise<SimResult> =>
  simulate({
    base: 'trade',
    tradeConfig: true,
    faults: true,
    jitter: false,
    ...o,
  });

describe('three days of Live with trading, minute by minute (review)', () => {
  const check = (
    r: SimResult,
    o: Partial<SimOptions>,
    /** 500 W does not sell the battery down in these evenings. */
    toStop = true
  ): void => {
    const what = JSON.stringify(o);
    // It does sell, every evening, down to the stop above the reserve.
    // (With two days and 1 100 W the plan keeps the first evening's charge
    // for the dearer second one, and the fall back at 20:20 ends that one
    // 1.2 % above its stop of 33 %.)
    expect(r.saleMinutes, what).toBeGreaterThan(DAYS * 120);
    if (toStop) {
      expect(r.minSaleSoc, what).toBeLessThan(RES + (DAYS >= 3 ? 4 : 5));
    }
    // Never below the reserve, even with lost, late and unanswered writes,
    // late runs, failed plans and restarts in the middle of a sale.
    expect(r.minSaleSoc, what).toBeGreaterThanOrEqual(RES);
    // The caps: the setting "Vermogen bij handelen" (default
    // 800 W), at most the discharge power (1 100 W) and the battery
    // device's limit: reached, never passed.
    expect(r.deepestAsk, what).toBe(
      -Math.min(o.tradeW ?? 800, 1100, o.deviceMaxW ?? MAX_DIS)
    );
    // Battery data older than 2 minutes end a sale at the next run (the
    // guard falls back; when that write is lost, the hand back of the run
    // after it does).
    expect(r.staleSaleMin, what).toBeLessThanOrEqual(
      o.faults === false ? 5 : 10
    );
    // That one fall back (day 1, 20:20–20:40), no other.
    expect(r.trips, what).toBe(1);
    // No flapping: a sale starts at most twice an hour (a write that is
    // lost and done again), and once stopped at the reserve it does not
    // start again that evening.
    expect(r.maxSaleStartsPerHour, what).toBeLessThanOrEqual(2);
    expect(r.resumes, what).toBe(0);
    // The plan does not go on showing a sale the execution refuses.
    expect(r.refused, what).toBeLessThanOrEqual(DAYS);
  };

  it(
    'with faults in every write, run and meter',
    async () => {
      const o = { jitter: true };
      check(await run(o), o);
    },
    SIM_TIMEOUT_MS
  );

  it(
    'with a group of its own (1 100 W), and without faults',
    async () => {
      // A group of its own no longer sells at the discharge power
      // by itself: the setting does.
      for (const o of [{ tradeW: 1100 }, { faults: false }]) {
        check(await run(o), o);
      }
    },
    SIM_TIMEOUT_MS
  );

  it(
    '500 W, and a setting above what the battery gives',
    async () => {
      // As slow as set: it sells, never more than 500 W, never below the
      // reserve (in these two evenings not down to its stop).
      check(await run({ jitter: true, tradeW: 500 }), { tradeW: 500 }, false);
      // Above the discharge power (1 100 W): at most that; under the
      // battery device's own limit (700 W): at most that.
      for (const o of [{ tradeW: 1500 }, { tradeW: 1100, deviceMaxW: 700 }]) {
        check(await run(o), o);
      }
    },
    SIM_TIMEOUT_MS
  );

  it(
    'a charge read that hangs in a sale: the sale holds within about 10 minutes',
    async () => {
      // As built, the battery sold on with a charge that hung (the data kept
      // coming): to 29.8 % here, and on to its own lower limit without the
      // failed plan run at 21:45. Review: Live held once it sold 15
      // minutes (or 3 × what 1 % takes) without the charge going down (21–22
      // minutes here). Once it sold 1.5 % of the battery and a
      // minute more (121 Wh, some 9 minutes at 800 W; review), checked
      // every minute: 10 minutes with three days, 12 with two, where the
      // restart at 20:07 (review) keeps Live away for 3 minutes.
      const o = { frozen: true, jitter: true };
      const r = await run(o);
      expect(r.frozenSaleMin).toBeGreaterThan(5);
      expect(r.frozenSaleMin).toBeLessThanOrEqual(14);
      check(r, o);
    },
    SIM_TIMEOUT_MS
  );

  it(
    'the test bites: the plan as built showed refused sales for hours',
    async () => {
      const r = await run({ oldStop: true });
      expect(r.minSaleSoc).toBeGreaterThanOrEqual(RES);
      expect(r.refused).toBeGreaterThan(10 * DAYS);
    },
    SIM_TIMEOUT_MS
  );

  it(
    'without the strategy, the trade part changes nothing, minute for minute',
    async () => {
      for (const base of ['ems', 'self_charge'] as const) {
        const now = await run({ base });
        const before = await run({ base, tradeConfig: false });
        expect(now.saleMinutes).toBe(0);
        expect(now.writes.length).toBeGreaterThan(5);
        expect(now.writes.join('\n')).not.toMatch(/ -\d/);
        expect(now.writes).toEqual(before.writes);
        expect(now.records).toEqual(before.records);
        // Nor does the setting "Vermogen bij handelen".
        const set = await run({ base, tradeW: base === 'ems' ? 500 : 1500 });
        expect(set.writes).toEqual(before.writes);
        expect(set.records).toEqual(before.records);
      }
    },
    SIM_TIMEOUT_MS
  );
});
