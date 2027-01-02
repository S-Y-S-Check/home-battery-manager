import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { MIN, NOW, world, type Options } from '../../test/set-world';
import { reportDays, type ReportDay } from '../report/day';
import { reportAnswer } from '../report/read';
import { REPORT_SENT_META, REPORT_SETTINGS_KEY } from '../report/ready';
import type { ReportTokens } from '../report/text';
import { WEEK_START_KEY } from '../week';
import { REPORT_PRICES_MS, ShadowService } from './shadow';
import { STRAT_KEEP_DAYS } from './strategies';

/**
 * 0.6.2: the day of the report after a plan run: at most one per run, also
 * when that run failed, never after the first one of a start, and without
 * any effect on the plan or on what is written to the battery.
 */

type Deps = ConstructorParameters<typeof ShadowService>[0];
interface Inner {
  deps: Deps;
  heavy: { free(): boolean };
  reportStep(): Promise<void>;
}
const inner = (svc: ShadowService): Inner => svc as unknown as Inner;

/** Saturday 05-12, 12:25: past the night with its work on past days. */
const NOON = NOW + 12 * 60 * MIN;
/**
 * After a start the strategy comparison tries one past day per run; the
 * report waits for the first run without one.
 */
const BUSY = STRAT_KEEP_DAYS + 1;

beforeEach(() => void vi.useFakeTimers({ now: NOON }));
afterEach(() => void vi.useRealTimers());

/** The world of `set-world.ts` with the app's own timer running. */
function started(o: Options = {}, over: Partial<Deps> = {}, step = true) {
  const x = world(o);
  const errors: unknown[][] = [];
  const svc = new ShadowService({
    ...inner(x.service).deps,
    now: () => {
      x.w.now = Date.now();
      return Date.now();
    },
    setTimeout: (fn, ms) => setTimeout(fn, ms),
    clearTimeout: h => clearTimeout(h as ReturnType<typeof setTimeout>),
    error: (...a: unknown[]) => void errors.push(a),
    ...over,
  });
  if (!step) inner(svc).reportStep = async () => undefined;
  const kept = (): ReportDay[] =>
    reportDays(x.s.readContextFor(['report:day'], 0, 4e9));
  /** One regular plan run further. */
  const next = () => vi.advanceTimersByTimeAsync(5 * MIN);
  return { ...x, svc, kept, next, errors };
}

describe('a day for the report after a plan run', () => {
  it('not after the first run; then the day before, once', async () => {
    const x = started();
    x.svc.start();
    await x.next();
    expect(x.svc.status().lastRunAt).not.toBeNull();
    expect(x.svc.status().lastError).toBeNull();
    expect(x.kept()).toEqual([]);
    for (let i = 0; i < BUSY + 4; i++) await x.next();
    const rows = x.s.readContextFor(['report:day'], 0, 4e9);
    expect(rows).toHaveLength(1);
    // Friday 04-12: 300 W from the grid, 37 W into the battery's meter.
    expect(x.kept()[0]).toMatchObject({
      date: '2026-12-04',
      q: 96,
      fl: [0, 0, 0, 0, 0, 6.312, 0.888],
      gi: 7.2,
      base: 263,
      nb: 1,
      bm: 1,
    });
    expect(x.errors).toEqual([]);
    x.svc.stop();
  });

  // 0.7.7 (M178): the report of that day is read with the same meters, prices
  // and worth, so its hours add up to the row of the keeper.
  it('then the hours of that day, from the same meters', async () => {
    const x = started();
    expect(x.svc.reportDaySource()).toBeNull();
    x.svc.start();
    for (let i = 0; i < BUSY + 5; i++) await x.next();
    const [row] = x.kept();
    const source = x.svc.reportDaySource();
    expect(source).not.toBeNull();
    const writes = vi.spyOn(x.s, 'writeContext');
    const answer = reportAnswer(x.s, 'day', row!.date, {
      nowMs: Date.now(),
      timeZone: 'Europe/Amsterdam',
      app: '0.7.7',
      weekStart: 1,
      capKwh: 7.2,
      gridKey: null,
      daySource: () => source,
    });
    await vi.advanceTimersByTimeAsync(1000); // it gives other work its turn
    const a = await answer;
    if (!a.ok || !('data' in a)) throw new Error(JSON.stringify(a));
    expect(a.data.day).toMatchObject({ q: 96, of: 96, hours: 'ok' });
    expect(a.data.cols).toHaveLength(24);
    expect(a.data.cols[5]).toMatchObject({
      fl: [0, 0, 0, 0, 0, 0.263, 0.037],
      gi: 0.3,
    });
    // It only reads: nothing of the plan or the battery changed.
    expect(writes).not.toHaveBeenCalled();
    expect(x.errors).toEqual([]);
    // Off afterwards: what the last run knew is still good.
    x.settings.set('emsMode', 'off');
    await x.next();
    expect(x.svc.reportDaySource()).not.toBeNull();
    x.svc.stop();
  });

  it('at most one day per run', async () => {
    const x = started();
    // The grid meter has been there for five days.
    const p1 = x.s.listSignals().find(s => s.key.startsWith('33333333'))!;
    const list = x.s.listSignals.bind(x.s);
    x.s.listSignals = () =>
      list().map(s =>
        s.id === p1.id ? { ...s, firstSeen: s.firstSeen - 4 * 86_400 } : s
      );
    x.svc.start();
    let before = 0;
    for (let i = 0; i < BUSY + 7; i++) {
      await x.next();
      const n = x.s.readContextFor(['report:day'], 0, 4e9).length;
      expect(n - before).toBeLessThanOrEqual(1);
      before = n;
    }
    expect(before).toBe(5);
    x.svc.stop();
  });

  it('also when the run fails on its prices', async () => {
    const x = started(
      {},
      { dapPrices: async () => Promise.reject(new Error('down')) }
    );
    x.svc.start();
    await x.next();
    expect(x.svc.status().lastError).toMatch(/^prijzen: /);
    expect(x.kept()).toEqual([]);
    await x.next();
    expect(x.svc.status().lastError).toMatch(/^prijzen: /);
    expect(x.kept()).toHaveLength(1);
    expect(x.kept()[0]).toMatchObject({ gi: 7.2, eur: null });
    x.svc.stop();
  });

  it('not after a run that worked on past days, nor while switched off', async () => {
    const x = started();
    inner(x.svc).heavy.free = () => false;
    x.svc.start();
    for (let i = 0; i < BUSY + 2; i++) await x.next();
    expect(x.kept()).toEqual([]);
    x.svc.stop();
    const y = started();
    y.settings.set('emsMode', 'off');
    y.svc.start();
    for (let i = 0; i < 4; i++) await y.next();
    expect(y.kept()).toEqual([]);
    y.svc.stop();
  });

  it('a failure is logged once and never stops the runs', async () => {
    const x = started();
    const write = x.s.writeContext.bind(x.s);
    let broken = true;
    x.s.writeContext = rows => {
      if (broken && rows[0]?.source === 'report:day') throw new Error('full');
      write(rows);
    };
    x.svc.start();
    for (let i = 0; i < BUSY + 3; i++) await x.next();
    expect(x.errors).toEqual([
      ['Report day failed:', expect.stringMatching(/full/)],
    ]);
    const at = x.svc.status().lastRunAt!;
    broken = false;
    await x.next();
    expect(x.svc.status().lastRunAt!).toBeGreaterThan(at);
    expect(x.kept()).toHaveLength(1);
    x.svc.stop();
  });

  /**
   * Up to the moment on which the report step asks Homey Energie for the
   * prices of its day; `answer` ends that wait. Plan runs get none.
   */
  async function waiting(o: Options = {}) {
    let answer = (): void => undefined;
    let asked = 0;
    let slow = true;
    const energy = {
      getDynamicElectricityUserCosts: async () => {
        asked++;
        if (slow) await new Promise<void>(r => (answer = r));
        throw new Error('down');
      },
    };
    const x = started(o);
    const step = inner(x.svc).reportStep.bind(x.svc);
    inner(x.svc).reportStep = async () => {
      const { deps } = inner(x.svc);
      deps.energy = (() => energy) as unknown as Deps['energy'];
      const done = step(); // asks at once
      delete deps.energy;
      await done;
    };
    x.svc.start();
    for (let i = 0; asked === 0 && i < BUSY * 400; i++) {
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(asked).toBe(1);
    expect(x.kept()).toEqual([]);
    return { ...x, answer: () => answer(), fast: () => void (slow = false) };
  }

  it('waits for prices: a change of the switch does not wait with it', async () => {
    const x = await waiting();
    const at = x.svc.status().lastRunAt!;
    x.svc.kick();
    await vi.advanceTimersByTimeAsync(1100);
    const run = x.svc.status().lastRunAt!;
    expect(run).toBeGreaterThan(at);
    // The day is still finished when the prices come after that run.
    x.answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(x.kept()).toHaveLength(1);
    // And the regular runs go on, one per five minutes.
    await x.next();
    const next = x.svc.status().lastRunAt!;
    expect(next).toBeGreaterThan(run);
    await x.next();
    expect(x.svc.status().lastRunAt! - next).toBe(5 * MIN);
    expect(x.errors).toEqual([]);
    x.svc.stop();
  });

  it('prices that come just after the change: that run is not dropped', async () => {
    const x = await waiting();
    const at = x.svc.status().lastRunAt!;
    x.svc.kick();
    x.answer(); // the step ends before the second is over
    await vi.advanceTimersByTimeAsync(1100);
    expect(x.svc.status().lastRunAt!).toBeGreaterThan(at);
    expect(x.kept()).toHaveLength(1);
    x.svc.stop();
  });

  it('writes nothing while a plan run is busy; that day comes later', async () => {
    const x = await waiting();
    const { deps } = inner(x.svc);
    const devices = deps.devices.bind(deps);
    let go = (): void => undefined;
    deps.devices = async () => {
      await new Promise<void>(r => (go = r));
      return devices();
    };
    x.svc.kick();
    await vi.advanceTimersByTimeAsync(1100); // the run waits for its devices
    x.answer();
    await vi.advanceTimersByTimeAsync(0);
    expect(x.kept()).toEqual([]);
    deps.devices = devices;
    x.fast();
    go();
    await x.next();
    expect(x.kept()).toHaveLength(1);
    expect(x.errors).toEqual([]);
    x.svc.stop();
  });

  it('prices that never come: the next run is on time, the day later', async () => {
    const x = await waiting();
    const at = x.svc.status().lastRunAt!;
    await x.next();
    expect(x.svc.status().lastRunAt! - at).toBe(5 * MIN);
    await x.next();
    expect(x.svc.status().lastRunAt! - at).toBe(10 * MIN);
    // Not kept without its prices; said once.
    expect(x.kept()).toEqual([]);
    await vi.advanceTimersByTimeAsync(REPORT_PRICES_MS);
    expect(x.errors).toEqual([
      ['Report day failed:', expect.stringMatching(/no answer within 15 s/)],
    ]);
    x.fast();
    await x.next();
    expect(x.kept()).toHaveLength(1);
    x.svc.stop();
  });

  it('prices that never come: Off still hands the battery back at once', async () => {
    const x = await waiting({ mode: 'live' });
    const before = x.w.a.writes.length;
    x.settings.set('emsMode', 'off');
    x.svc.kick();
    await vi.advanceTimersByTimeAsync(1100);
    expect(x.w.a.writes.length).toBeGreaterThan(before);
    expect(x.w.a.mode).not.toBe('homey');
    expect(x.svc.status().notes).toEqual([
      expect.stringMatching(/^de app staat op Uit/),
    ]);
    x.svc.stop();
  });

  it('Off during a plan run does not wait for the report after it', async () => {
    const x = started({ mode: 'live' });
    const svc = inner(x.svc) as Inner & { running: boolean };
    const step = svc.reportStep.bind(x.svc);
    let asked = 0;
    let armed = false;
    svc.reportStep = async () => {
      const { deps } = svc;
      if (!armed && x.svc.status().strategies && svc.heavy.free()) {
        // As when Off comes while the run still reads the devices.
        armed = true;
        x.settings.set('emsMode', 'off');
        svc.running = true;
        x.svc.kick();
        svc.running = false;
      }
      deps.energy = (() => ({
        getDynamicElectricityUserCosts: () => {
          asked++;
          return new Promise(() => undefined);
        },
      })) as unknown as Deps['energy'];
      const done = step();
      delete deps.energy;
      await done;
    };
    x.svc.start();
    for (let i = 0; !armed && i < BUSY * 400; i++) {
      await vi.advanceTimersByTimeAsync(1000);
    }
    expect(armed).toBe(true);
    const before = x.w.a.writes.length;
    await vi.advanceTimersByTimeAsync(1100);
    expect(asked).toBe(0);
    expect(x.w.a.writes.length).toBeGreaterThan(before);
    expect(x.w.a.mode).not.toBe('homey');
    x.svc.stop();
  });

  /** Monday 07-12, 12:25: the week with the recorded Friday has ended. */
  const MONDAY = NOON + 2 * 24 * 60 * MIN;
  /** A flat price from then on; `world` has prices for Saturday only. */
  const flatFrom = (startMs: number) => async () => ({
    prices: [
      {
        deviceName: 'Stroomprijs',
        driverType: 'dap15',
        priceInterval: 15,
        slots: Array.from({ length: 120 }, (_, i) => ({
          time: new Date(
            startMs - (startMs % 900_000) + i * 900_000
          ).toISOString(),
          importPrice: 0.3,
          isForecast: false,
        })),
      },
    ],
  });
  const flat = flatFrom(MONDAY);
  const WEEK_48 = { v: 1, week: '2026-W48', month: '2026-11', year: '2025' };

  it('then the signal that a report is ready, once', async () => {
    vi.setSystemTime(MONDAY);
    const got: Array<[string, ReportTokens, boolean]> = [];
    const x = started(
      {},
      {
        dapPrices: flat,
        language: () => 'en',
        reportReady: (...a) => void got.push(a),
      }
    );
    x.settings.set(REPORT_SETTINGS_KEY, { week: true, timeline: true });
    x.s.setMeta(REPORT_SENT_META, JSON.stringify(WEEK_48));
    x.svc.start();
    for (let i = 0; i < BUSY + 8; i++) await x.next();
    expect(got).toHaveLength(1);
    expect(got[0]).toMatchObject([
      'week',
      { kind: 'week', period: 'week 49 of 2026', grid_in_kwh: 7.2 },
      true,
    ]);
    expect(got[0]![1].text).toMatch(/^Week 49 of 2026: house 6 kWh, /);
    expect(JSON.parse(x.s.getMeta(REPORT_SENT_META)!)).toEqual({
      ...WEEK_48,
      week: '2026-W49',
    });
    expect(x.errors).toEqual([]);
    x.svc.stop();
  });

  it('0.6.3: from Sunday on Sunday, and not again on Monday', async () => {
    const sunday = NOON + 24 * 60 * MIN;
    vi.setSystemTime(sunday);
    const got: ReportTokens[] = [];
    const x = started(
      {},
      {
        dapPrices: flatFrom(sunday),
        reportReady: (_kind, tokens) => void got.push(tokens),
      }
    );
    x.settings.set(REPORT_SETTINGS_KEY, { week: true });
    x.settings.set(WEEK_START_KEY, 'sun');
    x.s.setMeta(REPORT_SENT_META, JSON.stringify(WEEK_48));
    x.svc.start();
    for (let i = 0; i < BUSY + 8; i++) await x.next();
    expect(got).toMatchObject([
      { period: 'week 49 van 2026', grid_in_kwh: 7.2 },
    ]);
    // By its number, so the change back does not tell it again.
    const state = { ...WEEK_48, week: '2026-W49' };
    expect(JSON.parse(x.s.getMeta(REPORT_SENT_META)!)).toEqual(state);
    x.settings.set(WEEK_START_KEY, 'mon');
    vi.setSystemTime(MONDAY);
    for (let i = 0; i < 4; i++) await x.next();
    expect(got).toHaveLength(1);
    x.svc.stop();
  });

  it('a signal that fails is logged and never stops the runs', async () => {
    vi.setSystemTime(MONDAY);
    const x = started(
      {},
      {
        dapPrices: flat,
        reportReady: () => {
          throw new Error('no card');
        },
      }
    );
    x.settings.set(REPORT_SETTINGS_KEY, { week: true });
    x.s.setMeta(REPORT_SENT_META, JSON.stringify(WEEK_48));
    x.svc.start();
    for (let i = 0; i < BUSY + 6; i++) await x.next();
    expect(x.errors).toEqual([
      ['Report signal failed:', expect.stringMatching(/no card/)],
    ]);
    const at = x.svc.status().lastRunAt!;
    await x.next();
    expect(x.svc.status().lastRunAt!).toBeGreaterThan(at);
    expect(x.svc.status().lastError).toBeNull();
    x.svc.stop();
  });

  it('switched off or just started: marked, never sent later', async () => {
    vi.setSystemTime(MONDAY);
    const got: unknown[] = [];
    const x = started(
      {},
      { dapPrices: flat, reportReady: (...a) => void got.push(a) }
    );
    x.settings.set('emsMode', 'off');
    x.s.setMeta(REPORT_SENT_META, JSON.stringify(WEEK_48));
    x.svc.start();
    await x.next();
    expect(JSON.parse(x.s.getMeta(REPORT_SENT_META)!)).toMatchObject({
      week: '2026-W49',
    });
    x.settings.set('emsMode', 'shadow');
    x.settings.set(REPORT_SETTINGS_KEY, { week: true });
    for (let i = 0; i < BUSY + 6; i++) await x.next();
    expect(x.kept().length).toBeGreaterThan(0);
    expect(got).toEqual([]);
    x.svc.stop();
  });

  it('changes nothing about the plan or the battery', async () => {
    // Cheap and dear in turns of an hour and a half: charging and giving.
    const T0 = NOON - (NOON % 900_000);
    const dapPrices = async () => ({
      prices: [
        {
          deviceName: 'Stroomprijs',
          driverType: 'dap15',
          priceInterval: 15,
          slots: Array.from({ length: 96 }, (_, i) => ({
            time: new Date(T0 + i * 900_000).toISOString(),
            importPrice: Math.floor(i / 6) % 2 === 0 ? 0.05 : 0.6,
            isForecast: false,
          })),
        },
      ],
    });
    const play = async (step: boolean) => {
      const x = started({ mode: 'live' }, { dapPrices }, step);
      x.svc.start();
      const seen: unknown[] = [];
      for (let i = 0; i < BUSY + 6; i++) {
        // The meters move, so the steering has something to do.
        x.w.p1W = [260, 900, -400, 1500][i % 4]!;
        x.w.a.soc = 36 + i * 2;
        await x.next();
        const st = x.svc.status();
        seen.push([st.lastRunAt, st.lastError, st.plan, st.last, st.notes]);
      }
      x.svc.stop();
      const rows = x.s
        .readContextFor(['ems:shadow', 'ems:exec', 'ems:eval'], 0, 4e9)
        .map(r => [r.ts, r.source, r.key, r.value]);
      return { seen, writes: x.w.a.writes, rows, kept: x.kept().length };
    };
    vi.setSystemTime(NOON);
    const without = await play(false);
    vi.setSystemTime(NOON);
    const withStep = await play(true);
    expect(without.kept).toBe(0);
    expect(withStep.kept).toBe(1);
    expect(without.writes.length).toBeGreaterThan(0);
    expect(withStep.writes).toEqual(without.writes);
    expect(withStep.seen).toEqual(without.seen);
    expect(withStep.rows).toEqual(without.rows);
  });
});
