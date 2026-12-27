import { describe, expect, it } from 'vitest';
import {
  EXEC_CONFIG,
  tradeStopPct,
  TRADE_STOP_MIN,
  type ExecConfig,
} from './exec';
import { PaperExec } from './exec-paper';
import { LiveSteer, type LiveBattery, type LiveRunInput } from './live';
import type { PlanAction, PlanResult } from './planner';
import type { LiveCommand } from './steer';
import { readSaleWatch, SALE_WATCH_META, tradeInSchedule } from './trade';

/**
 * Review: the steering of a sale after the integrated review,
 * with the review's own scenarios as regression
 * tests:
 *  - a sale stops at the reserve within the minute (the minute check
 *    reads the charge), and a stop the battery did not confirm is sent
 *    again every minute; before, one lost stop write plus a late run took
 *    the battery to 29.86 %, two lost writes to 29.05 % (reserve 30 %).
 *  - a grid meter that hangs at the export of a sale is no proof that
 *    the battery delivers by itself (safety net 3), while trading or a
 *    backup meter is in use; otherwise as 0.4.29.
 *  - what Live watched of a sale whose charge hangs is kept over a
 *    restart; before, a restart started the count again (29.67 %).
 * `SALE_STOP_LOG=1` prints the numbers of the scan.
 */

const AMS = 'Europe/Amsterdam';
const MIN = 60_000;
const Q = 900_000;
// Tuesday 22-12-2026 21:00 local (a quarter start).
const T0 = Date.parse('2026-12-22T20:00:00Z');
const CAP = 7.2;
const RESERVE = 30;
const LOG = process.env.SALE_STOP_LOG === '1';

const EXEC: ExecConfig = {
  ...EXEC_CONFIG,
  capKwh: CAP,
  disMaxW: 1100,
  tradeMaxW: 800,
  tradeFloorPct: RESERVE,
  timeZone: AMS,
  liveNotBefore: 0,
};

/** A plan from `from` on; `[action, sale]` per quarter. */
function plan(from: number, acts: Array<[string, boolean]>): PlanResult {
  return {
    safe: false,
    reason: null,
    start: from,
    n: acts.length,
    rows: acts.map(([a, tr], i) => ({
      t: from + i * Q,
      a: a as PlanAction,
      x: a.startsWith('D') ? -Number(a.slice(1)) : 0,
      soc: 50,
      p: 1,
      rw: 0,
      dw: 0,
      ...(tr ? { tr: 1 as const } : {}),
    })),
    blocks: [],
    plan: null,
    ref: null,
    inp: { soc: 50, socAgeS: 0, houseNow: 300 },
  };
}
const SALES = Array.from({ length: 8 }, (): [string, boolean] => [
  'D800',
  true,
]);

/** A battery that sells at its setpoint; a write can be lost. */
class Bat implements LiveBattery {
  id = 'b';
  realMode = 'device';
  realTp = 0;
  tileMode = 'device';
  tileTp = 0;
  e: number;
  lose: (cmd: LiveCommand) => boolean = () => false;
  writes: Array<{ t: number; cmd: LiveCommand; ok: boolean }> = [];
  now = 0;
  constructor(socPct: number) {
    this.e = (CAP * socPct) / 100;
  }
  mode() {
    return this.tileMode;
  }
  targetPower() {
    return this.tileTp;
  }
  maxDischargeW() {
    return 1100;
  }
  async apply(cmd: LiveCommand) {
    const lost = this.lose(cmd);
    this.writes.push({ t: this.now, cmd, ok: !lost });
    if (lost) return { ok: false, ms: 10_000, error: 'time-out' };
    this.realMode = cmd.kind === 'power' ? 'homey' : cmd.mode;
    this.realTp = cmd.kind === 'power' ? cmd.watts : 0;
    this.tileMode = this.realMode;
    this.tileTp = this.realTp;
    return { ok: true, ms: 900 };
  }
  /** One minute; self-consumption covers the house up to 800 W. */
  step(houseW: number): number {
    let p =
      this.realMode === 'homey' ? this.realTp : -Math.min(800, houseW + 38);
    if (p < 0 && this.e <= CAP * 0.1) p = 0;
    this.e += p > 0 ? (p / 60_000) * 0.91 : p / 60_000 / 0.91;
    return p;
  }
  soc() {
    return (this.e / CAP) * 100;
  }
}

interface Kept {
  due: string;
  meta: Map<string, string>;
}
const steerFor = (bat: Bat, kept: Kept, said: string[] = []) =>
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

const input = (
  m: number,
  p: PlanResult,
  over: Partial<LiveRunInput>
): LiveRunInput => ({
  nowMs: T0 + m * MIN + 30_000,
  plan: p,
  config: EXEC,
  selfMode: 'device',
  soc: 50,
  dataAgeS: 10,
  p1W: 0,
  socketW: 0,
  pvW: 0,
  otherSwitch: false,
  noOtherEms: true,
  ...over,
});

/**
 * Review: selling at 800 W from `start` %, a plan run every
 * 5 minutes with a charge read 110 s old and rounded; `losses` stop writes
 * (0 W) lost; `late`: the run after a lost write comes a minute late. With
 * `minute`, the minute check runs in between, with a charge read 2 minutes
 * old and rounded too.
 */
async function marginRun(
  start: number,
  o: { minute: boolean; late: boolean; losses: number }
) {
  const bat = new Bat(start);
  bat.realMode = bat.tileMode = 'homey';
  bat.realTp = bat.tileTp = -800;
  const kept: Kept = { due: 'homey/-800', meta: new Map() };
  const ls = steerFor(bat, kept);
  let lost = 0;
  bat.lose = cmd => {
    if (lost < o.losses && cmd.kind === 'power' && cmd.watts === 0) {
      lost++;
      return true;
    }
    return false;
  };
  const history: number[] = [];
  let minSoc = 100;
  let next = 0;
  for (let m = 0; m < 60; m++) {
    bat.now = T0 + m * MIN;
    const p = bat.step(300);
    history.push(bat.soc());
    if (p < 0) minSoc = Math.min(minSoc, bat.soc());
    const meters = { p1W: 300 + p + 38, socketW: p + 38 };
    if (m !== next) {
      if (o.minute) {
        await ls.minute({
          nowMs: T0 + m * MIN + 30_000,
          ...meters,
          selfMode: 'device',
          config: EXEC,
          ...(ls.wantsSoc()
            ? { soc: Math.round(history[Math.max(0, m - 2)]!) }
            : {}),
        });
      }
      continue;
    }
    const before = bat.writes.length;
    await ls.run(
      input(m, plan(T0, SALES), {
        soc: Math.round(history[Math.max(0, m - 2)]!),
        dataAgeS: 110,
        ...meters,
      })
    );
    const wasLost =
      bat.writes.length > before && !bat.writes[bat.writes.length - 1]!.ok;
    next = m + (wasLost && o.late ? 6 : 5);
  }
  return minSoc;
}

/** The lowest real charge in a sale over start charges 32.6–35 %. */
async function worst(o: { minute: boolean; late: boolean; losses: number }) {
  let low = 100;
  let at = 0;
  for (let s = 32.6; s <= 35.0; s += 0.02) {
    const r = await marginRun(s, o);
    if (r < low) {
      low = r;
      at = s;
    }
  }
  if (LOG) console.log('F-margin', JSON.stringify(o), low.toFixed(2), at);
  return low;
}

describe('the sale stops at the reserve, also with lost writes', () => {
  it('the scan of the review: never below the reserve with the minute check', async () => {
    expect(TRADE_STOP_MIN).toBe(8);
    expect(tradeStopPct(EXEC, 800)).toBeCloseTo(32.48, 2);
    const minute = { minute: true, late: false };
    // No fault, one lost stop write, one lost and the next run late, two
    // and three lost in a row: the minute check sends it again.
    expect(await worst({ ...minute, losses: 0 })).toBeGreaterThan(RESERVE + 1);
    expect(await worst({ ...minute, losses: 1 })).toBeGreaterThan(RESERVE + 1);
    expect(
      await worst({ minute: true, late: true, losses: 1 })
    ).toBeGreaterThan(RESERVE + 1);
    expect(await worst({ ...minute, losses: 2 })).toBeGreaterThan(RESERVE);
    expect(await worst({ ...minute, losses: 3 })).toBeGreaterThan(RESERVE);
    // The plan runs alone (no minute check: as built) do not hold it.
    const runs = { minute: false, late: false };
    expect(await worst({ ...runs, losses: 0 })).toBeGreaterThan(RESERVE);
    expect(await worst({ ...runs, late: true, losses: 1 })).toBeLessThan(
      RESERVE
    );
  }, 300_000);

  describe('the minute check of a sale', () => {
    const world = (soc = 40, acts: Array<[string, boolean]> = SALES) => {
      const bat = new Bat(soc);
      const kept: Kept = { due: '', meta: new Map() };
      const said: string[] = [];
      const ls = steerFor(bat, kept, said);
      const p = plan(T0, acts);
      // The meters follow the battery (house 300 W).
      const meters = () => {
        const sock = bat.realMode === 'homey' ? bat.realTp + 38 : -338;
        return { p1W: 300 + sock, socketW: sock };
      };
      const run = (m: number, socRead: number) =>
        ls.run(input(m, p, { soc: socRead, ...meters() }));
      const minute = (m: number, soc?: number) =>
        ls.minute({
          nowMs: T0 + m * MIN + 30_000,
          ...meters(),
          selfMode: 'device',
          config: EXEC,
          ...(soc !== undefined ? { soc } : {}),
        });
      return { bat, kept, said, ls, run, minute };
    };

    it('holds at once at the stop, and stays held in that quarter', async () => {
      const w = world();
      expect((await w.run(0, 34)).record).toMatchObject({ sp: -800 });
      expect(w.ls.wantsSoc()).toBe(true);
      await w.minute(1, 33);
      expect(w.bat.writes).toHaveLength(1);
      // 32 % is at or below the stop (32.48 %): 0 W now, not at minute 5.
      await w.minute(2, 32);
      expect(w.bat.writes.map(x => x.cmd)).toEqual([
        { kind: 'power', watts: -800 },
        { kind: 'power', watts: 0 },
      ]);
      // Its own reason (before: 'U', "het laadvermogen is
      // aangepast aan het plan").
      expect(w.said.at(-1)).toMatch(
        /– De accu bewaart nu zijn lading\. De verkoop is gestopt, want de reserve is bijna bereikt\. Daarvoor leverde hij 800 W\.$/
      );
      // The charge is still read while the sale is held (its stop
      // is judged on the reads of the last minutes).
      expect(w.ls.wantsSoc()).toBe(true);
      // A charge read a percent higher at the run: it stays held, no write.
      const r = await w.run(5, 33);
      expect(r.record).toMatchObject({
        sp: 0,
        why: 'R',
        how: 'reserve bereikt (handelen)',
      });
      expect(r.record!.w).toBeUndefined();
      expect(w.bat.writes).toHaveLength(2);
      // The next quarter is the plan's again (here still a sale at 33 %).
      expect((await w.run(15, 33)).record).toMatchObject({ sp: -800 });
    });

    it('a stop the battery did not confirm goes again the next minute', async () => {
      const w = world();
      await w.run(0, 34);
      let lose = 1;
      w.bat.lose = cmd => cmd.kind === 'power' && cmd.watts === 0 && lose-- > 0;
      // The run stops the sale; that write is lost.
      const stop = await w.run(5, 32);
      expect(stop.record).toMatchObject({ sp: 0, ok: 0 });
      expect(w.bat.realTp).toBe(-800);
      // The minute check sends it again at once (it was 5 minutes).
      await w.minute(6);
      expect(w.bat.writes.map(x => [x.cmd, x.ok])).toEqual([
        [{ kind: 'power', watts: -800 }, true],
        [{ kind: 'power', watts: 0 }, false],
        [{ kind: 'power', watts: 0 }, true],
      ]);
      expect(w.bat.realTp).toBe(0);
      // Confirmed: nothing more.
      await w.minute(7);
      expect(w.bat.writes).toHaveLength(3);
    });

    it('a battery someone else put on self-consumption is left alone, as the plan run does (X)', async () => {
      // Check: the minute check wrote 0 W (Homey control) over it.
      const w = world();
      await w.run(0, 34);
      w.bat.realMode = w.bat.tileMode = 'device';
      w.bat.realTp = w.bat.tileTp = 0;
      await w.minute(1, 32);
      expect(w.bat.writes).toHaveLength(1);
      const r = await w.run(5, 32);
      expect(r.record).toMatchObject({ m: 'D', why: 'X' });
      expect(w.bat.writes).toHaveLength(1);
      // A sale write without an answer (the tile did not change): the
      // battery may sell, so the minute check does stop it.
      const u = world();
      u.bat.lose = cmd => cmd.kind === 'power' && cmd.watts === -800;
      await u.run(0, 34);
      expect(u.bat.tileMode).toBe('device');
      u.bat.lose = () => false;
      await u.minute(1, 32);
      expect(u.bat.writes.at(-1)!.cmd).toEqual({ kind: 'power', watts: 0 });
    });

    it('a discharge of the weekly schedule, no charge, or a write going on: nothing (as 0.4.29)', async () => {
      const plain = world(40, [
        ['D800', false],
        ['D800', false],
      ]);
      await plain.run(0, 34);
      expect(plain.ls.wantsSoc()).toBe(false);
      await plain.minute(1, 20);
      expect(plain.bat.writes).toHaveLength(1);
      const w = world();
      await w.run(0, 34);
      await w.minute(1);
      await w.minute(2, Number.NaN);
      expect(w.bat.writes).toHaveLength(1);
      // A write of the plan run in progress (a slow battery; the tile was
      // changed meanwhile): the minute check waits for the next minute.
      w.bat.tileTp = -500;
      let release: () => void = () => undefined;
      const slow = new Promise<void>(r => (release = r));
      const apply = w.bat.apply.bind(w.bat);
      w.bat.apply = async cmd => {
        await slow;
        return apply(cmd);
      };
      const running = w.run(5, 34.5);
      await w.minute(6, 30);
      release();
      await running;
      expect(w.bat.writes.map(x => x.cmd)).toEqual([
        { kind: 'power', watts: -800 },
        { kind: 'power', watts: -800 },
      ]);
      await w.minute(7, 30);
      expect(w.bat.writes.at(-1)!.cmd).toEqual({ kind: 'power', watts: 0 });
    });
  });
});

describe('a restart in a sale whose charge read hangs', () => {
  /** Review: real 37 %, the charge read hangs at 37 %. */
  const run = async (restartAt: number | null) => {
    const bat = new Bat(37);
    bat.realMode = bat.tileMode = 'homey';
    bat.realTp = bat.tileTp = -800;
    const kept: Kept = { due: 'homey/-800', meta: new Map() };
    let ls = steerFor(bat, kept);
    // Live was selling before minute 0 (it wrote the -800).
    await ls.run(
      input(-5, plan(T0 - Q, [['D800', true], ...SALES]), {
        soc: 38,
        p1W: -460,
        socketW: -762,
      })
    );
    let held: number | null = null;
    let minSoc = 100;
    let away = -1;
    for (let m = 0; m < 75; m++) {
      bat.now = T0 + m * MIN;
      const p = bat.step(300);
      if (p < 0) minSoc = Math.min(minSoc, bat.soc());
      if (restartAt !== null && m === restartAt) {
        ls = steerFor(bat, kept); // the app restarts; Live goes on
        away = m + 2;
      }
      if (m < away || m % 5 !== 0) continue;
      const out = await ls.run(
        input(m, plan(T0, SALES), {
          soc: 37,
          p1W: 300 + p + 38,
          socketW: p + 38,
        })
      );
      if (held === null && out.record?.how === 'lading staat stil (handelen)') {
        held = m;
      }
    }
    if (LOG) console.log('F-watch', restartAt, held, minSoc.toFixed(2));
    return { held, minSoc, kept, ls };
  };

  it('one restart still holds within about 10 minutes, above the reserve', async () => {
    // Held by what was sold (121 Wh, 1.5 % of 7.2 kWh + a minute
    // at 800 W) at the run of minute 10; before by time, at 20. A restart
    // while counting (7) or while held (12, 17) does not start it again.
    const plain = await run(null);
    expect(plain.held).toBe(10);
    expect(plain.minSoc).toBeGreaterThan(RESERVE + 4);
    for (const at of [3, 7, 12, 17]) {
      const restarted = await run(at);
      expect(restarted.held, `restart at ${at}`).toBeLessThanOrEqual(10);
      expect(restarted.minSoc, `restart at ${at}`).toBeGreaterThan(RESERVE + 4);
    }
  });

  it('the kept watch: read back, garbage ignored, cleared when Live lets go', async () => {
    expect(readSaleWatch(null)).toBeNull();
    expect(readSaleWatch('')).toBeNull();
    expect(readSaleWatch('{x')).toBeNull();
    expect(readSaleWatch('7')).toBeNull();
    expect(readSaleWatch('{"soc":37,"ms":-1,"t":5}')).toBeNull();
    expect(readSaleWatch('{"soc":"37","ms":0,"t":5}')).toBeNull();
    expect(readSaleWatch('{"soc":37,"ms":60000,"t":5}')).toEqual({
      soc: 37,
      ms: 60_000,
      t: 5,
    });
    const r = await run(12);
    // Held: the watch stays kept while the sale quarter lasts.
    const kept = r.kept.meta.get(SALE_WATCH_META);
    expect(readSaleWatch(kept)).toMatchObject({ soc: 37 });
    await r.ls.stop(T0 + 80 * MIN, 'device', () => 'Live gestopt: test.');
    expect(r.kept.meta.get(SALE_WATCH_META)).toBe('');
    // A watch kept from an earlier sale (Live ended before its first run
    // after a restart): a new Live with the battery on self-consumption at
    // the same charge does not count it.
    const bat = new Bat(37);
    const again: Kept = { due: '', meta: new Map([[SALE_WATCH_META, kept!]]) };
    const ls = steerFor(bat, again);
    const out = await ls.run(
      input(90, plan(T0 + 90 * MIN - ((90 * MIN) % Q), SALES), { soc: 37 })
    );
    expect(out.record).toMatchObject({ sp: -800, how: 'verkopen (handelen)' });
  });

  it('a self-consumption quarter clears it; without a meta table it works as before', async () => {
    const bat = new Bat(50);
    const kept: Kept = { due: '', meta: new Map() };
    const ls = steerFor(bat, kept);
    const p = plan(T0, [
      ['D800', true],
      ['SELF', false],
    ]);
    await ls.run(input(0, p, { soc: 50 }));
    expect(kept.meta.get(SALE_WATCH_META)).toMatch(/"soc":50/);
    await ls.run(input(15, p, { soc: 48 }));
    expect(kept.meta.get(SALE_WATCH_META)).toBe('');
    const bare = new LiveSteer({
      battery: () => new Bat(50),
      notify: async () => undefined,
      toShadow: () => undefined,
      log: () => undefined,
      error: () => undefined,
    });
    expect((await bare.run(input(0, p, { soc: 50 }))).record).toMatchObject({
      sp: -800,
    });
  });
});

describe('a grid meter that hangs at the export of a sale', () => {
  /**
   * Review: two quarters of selling (house 200 W), then SELF
   * (house 900 W). Meter 1 hangs from minute 20 at the export it read in
   * the sale; the failover would take the backup at minute 50.
   */
  const run = async (skipSameP1: boolean | undefined) => {
    const bat = new Bat(60);
    const kept: Kept = { due: '', meta: new Map() };
    const ls = steerFor(bat, kept);
    const rows: Array<[string, boolean]> = [
      ['D800', true],
      ['D800', true],
      ...Array.from({ length: 6 }, (): [string, boolean] => ['SELF', false]),
    ];
    let frozen: number | null = null;
    const whys: string[] = [];
    let heldMin = 0;
    for (let m = 0; m < 90; m++) {
      bat.now = T0 + m * MIN;
      const house = m < 30 ? 200 : 900;
      const p = bat.step(house);
      const grid = house + p + 38;
      if (m === 20) frozen = grid;
      const p1 = frozen !== null && m < 50 ? frozen : grid;
      if (bat.realMode === 'homey' && bat.realTp === 0 && m >= 30) heldMin++;
      if (m % 5 !== 0) continue;
      const q = Math.floor(m / 15);
      const out = await ls.run(
        input(m, plan(T0 + q * Q, rows.slice(q)), {
          soc: Math.round(bat.soc()),
          p1W: p1,
          socketW: p + 38,
          ...(skipSameP1 !== undefined ? { skipSameP1 } : {}),
        })
      );
      whys.push(`${m}:${out.record?.why}`);
    }
    return { whys, heldMin };
  };

  it('no false "the battery delivers by itself" while trading or a backup meter is in use', async () => {
    const r = await run(true);
    expect(r.whys.filter(x => x.endsWith(':Z'))).toEqual([]);
    expect(r.heldMin).toBe(0);
  });

  it('without it, as 0.4.29 (the frozen meter still trips safety net 3)', async () => {
    for (const flag of [undefined, false]) {
      const r = await run(flag);
      expect(r.whys.filter(x => x.endsWith(':Z')).length).toBeGreaterThan(0);
      expect(r.heldMin).toBeGreaterThanOrEqual(15);
    }
  });

  it('a real battery that delivers by itself is still seen (a meter that moves)', async () => {
    const bat = new Bat(60);
    const kept: Kept = { due: '', meta: new Map() };
    const ls = steerFor(bat, kept);
    const p = plan(T0, [
      ['SELF', false],
      ['SELF', false],
      ['SELF', false],
    ]);
    const whys: string[] = [];
    // The battery delivers 900 W on its own into a house of 200 W.
    for (let m = 0; m <= 20; m += 5) {
      const out = await ls.run(
        input(m, p, {
          soc: 60,
          p1W: 200 - 900 + 38 + (m % 3),
          socketW: -862,
          skipSameP1: true,
        })
      );
      whys.push(out.record!.why);
    }
    expect(whys).toContain('Z');
  });

  it('on paper too', () => {
    const records = (skipSameP1: boolean) => {
      const paper = new PaperExec(EXEC);
      const out: string[] = [];
      for (let m = 0; m <= 20; m += 5) {
        const r = paper.run({
          nowMs: T0 + m * MIN + 30_000,
          plan: plan(T0, [
            ['SELF', false],
            ['SELF', false],
          ]),
          battery: { mode: 'device', targetPower: 0, soc: 60, dataAgeS: 5 },
          p1W: -626,
          socketW: -862,
          pvW: 0,
          skipSameP1,
        });
        out.push(r.record.vg ?? '');
      }
      return out;
    };
    expect(records(false)).toEqual(['', 'E1', 'E!', 'Z', 'Z']);
    expect(records(true).filter(x => x !== '')).toEqual([]);
  });

  it('the weekly schedule uses trading: as the strategy or in a block', () => {
    const block = (strategy: string) => ({
      days: ['ma' as const],
      from: '17:00',
      to: '18:00',
      action: { kind: 'strategy' as const, strategy: strategy as 'trade' },
    });
    expect(tradeInSchedule({ base: 'trade', blocks: [] })).toBe(true);
    expect(tradeInSchedule({ base: 'ems', blocks: [block('trade')] })).toBe(
      true
    );
    expect(tradeInSchedule({ base: 'ems', blocks: [block('self')] })).toBe(
      false
    );
    expect(tradeInSchedule({ base: 'ems', blocks: [] })).toBe(false);
    expect(tradeInSchedule(null)).toBe(false);
    expect(tradeInSchedule(undefined)).toBe(false);
  });
});
