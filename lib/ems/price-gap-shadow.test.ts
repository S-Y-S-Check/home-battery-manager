import { describe, expect, it } from 'vitest';
import { add, dayMs, late, market, NEVER, pub } from '../../test/price-world';
import { BATTERY_WATCH_META } from './battery-watch';
import { EMPTY_BLOCK_KEY } from './empty-charge';
import type { PlanRow } from './planner';
import { guessAt } from './quick';
import type { ShadowStatus } from './shadow';

/**
 * 0.7.0: the plan service while Homey Energie leaves an hour out of a day,
 * as `price-guess-shadow.test.ts`. Every day has the same prices here, so the
 * guess for a missing hour comes out right: then a plan with a gap has to be
 * the plan without one, quarter by quarter, but for the mark of the guess.
 */

const Q = 9e5;
const HOUR = 36e5;
/** From, to: hours since midnight of the day; behind its end: tomorrow. */
type Gap = readonly [from: number, to: number];
const same = (_date: string, x: number): number => market('2026-12-05', x);

interface Case {
  gaps: Gap[];
  /** The day it is; a Saturday when absent. */
  day?: string;
  hourly?: boolean;
  /** Homey never gives the prices of tomorrow. */
  noTomorrow?: boolean;
  /** The app was off the day before: it did not see those of today then. */
  fresh?: boolean;
  set?: Record<string, unknown>;
  soc?: number;
  price?: (date: string, x: number) => number;
}

const dayOf = (c: Case): string => c.day ?? '2026-12-05';
const hoursOf = (c: Case): number =>
  (dayMs(add(dayOf(c), 1)) - dayMs(dayOf(c))) / HOUR;

/** That world at an hour of the day, with what the app kept until then. */
function gapWorld(c: Case, now: number) {
  const day = dayOf(c);
  const next = add(day, 1);
  const w = late(
    pub(c.noTomorrow ? { [next]: NEVER } : {}),
    c.set ?? {},
    { soc: c.soc ?? 60, at: dayMs(day) + 25 * 6e4 },
    c.price ?? same
  );
  const at = (x: number): number => dayMs(day) + Math.round(x * 60) * 6e4;
  w.s.hourly = c.hourly === true;
  w.s.gaps = c.gaps.map(([a, b]) => [at(a), at(b)] as const);
  const tomorrow = now >= hoursOf(c);
  w.keep(add(day, -1));
  if (tomorrow || c.fresh !== true) w.keep(day);
  if (tomorrow && c.fresh !== true) w.keep(next);
  return { ...w, look: (x: number) => w.run(at(x) + 90_000) };
}

const bare = (rows: readonly PlanRow[]) =>
  rows.map(({ g: _g, ...rest }) => rest);
/** The quarters on a guess, as hours of that day. */
const guessed = (st: ShadowStatus, c: Case): number[] =>
  st.plan!.rows.filter(r => r.g === 1).map(r => (r.t - dayMs(dayOf(c))) / HOUR);
/** The quarters of these hours from the quarter of `now` on. */
const quarters = (now: number, ...of: Gap[]): number[] =>
  of
    .flatMap(([a, b]) =>
      Array.from({ length: (b - a) * 4 }, (_, i) => a + i / 4)
    )
    .filter(x => x + 0.25 > now);

/** One run at `now`, with these gaps and without: the same plan? */
async function looks(
  now: number,
  c: Case,
  marks: number[] = quarters(now, ...c.gaps),
  end = hoursOf(c) + 24
): Promise<void> {
  const w = gapWorld(c, now);
  const whole = gapWorld({ ...c, gaps: [] }, now);
  const st = await w.look(now);
  const ref = await whole.look(now);
  expect([st.lastError, st.errorCode, st.pricesShort]).toEqual([
    null,
    null,
    false,
  ]);
  const rows = st.plan!.rows;
  // To the same end, every quarter at its own price.
  expect((rows.at(-1)!.t + Q - dayMs(dayOf(c))) / HOUR).toBe(end);
  expect(bare(rows)).toEqual(bare(ref.plan!.rows));
  // A quarter without a price is said to be a guess, and no other one.
  expect(guessed(st, c)).toEqual(marks);
  // The battery is told the same.
  expect(w.x.w.a.writes).toEqual(whole.x.w.a.writes);
}

describe('an hour that Homey gives no price for', () => {
  for (const [hourly, fresh] of [
    [false, false],
    [true, false],
    [false, true],
  ] as const) {
    const per = `prices per ${hourly ? 'hour' : 'quarter'}${fresh ? ', seen today only' : ''}`;
    const c = (...gaps: Gap[]): Case => ({ gaps, hourly, fresh });

    it(`now: the plan goes on into tomorrow (${per})`, async () => {
      for (const now of [20, 20.25, 20.75]) await looks(now, c([20, 21]));
    });

    it(`now, late in the evening: there is a plan (${per})`, async () => {
      for (const now of [22, 22.25, 22.75]) await looks(now, c([22, 23]));
    });

    it(`later today (${per})`, async () => {
      await looks(18, c([20, 21]));
    });

    it(`at the end of the day (${per})`, async () => {
      for (const now of [18, 22.5, 23, 23.5]) await looks(now, c([23, 24]));
    });

    it(`around midnight (${per})`, async () => {
      for (const now of [18, 22.5, 23, 23.75, 24, 24.75]) {
        await looks(now, c([23, 25]));
      }
    });

    it(`twice on one day (${per})`, async () => {
      for (const now of [17, 18.25, 20, 22.25]) {
        await looks(now, c([18, 19], [22, 23]));
      }
    });

    it(`today and tomorrow (${per})`, async () => {
      for (const now of [18, 20.25, 21.5]) {
        await looks(now, c([20, 21], [32, 33]));
      }
    });

    it(`while tomorrow is not there yet (${per})`, async () => {
      // Before 15:00 nothing is guessed for tomorrow, as without a gap.
      const noon: Case = { ...c([12, 13]), noTomorrow: true };
      await looks(12.25, noon, quarters(12.25, [12, 13]), 24);
      // From then on the guess for tomorrow holds as it does without one.
      for (const [now, gap] of [
        [17, [18, 19]],
        [18.25, [18, 19]],
        [22.25, [22, 23]],
        [23.25, [23, 24]],
      ] as const) {
        const late: Case = { ...c(gap), noTomorrow: true };
        await looks(now, late, quarters(now, gap, [24, 48]));
      }
    });
  }

  for (const [day, h] of [
    ['2026-10-25', 25],
    ['2027-03-28', 23],
  ] as const) {
    it(`on a day of ${h} hours`, async () => {
      const c = (...gaps: Gap[]): Case => ({ gaps, day });
      expect(hoursOf(c())).toBe(h);
      for (const now of [h - 5, h - 4.75]) await looks(now, c([h - 5, h - 4]));
      for (const now of [h - 3, h - 0.5]) await looks(now, c([h - 1, h]));
      for (const now of [h - 3, h - 0.5]) await looks(now, c([h - 1, h + 1]));
      // Around the change itself, at night: tomorrow is not known then.
      const night = c([1, 3]);
      for (const now of [0.5, 1.25, 2.5]) {
        await looks(now, night, quarters(now, [1, 3]), h);
      }
      // The day after it, in the hour behind midnight.
      await looks(h + 0.25, c([h - 1, h + 1]));
    });
  }

  it('what the app kept of the day before counts as the real price', async () => {
    const c: Case = { gaps: [[13, 14]], fresh: true };
    const w = gapWorld(c, 13);
    const hole = w.s.gaps;
    w.s.gaps = [];
    w.keep('2026-12-05');
    w.s.gaps = hole;
    // Tomorrow comes within that same hour: it counts, and it is kept.
    const st = await w.look(13.25);
    expect(st.guess).toBeNull();
    expect(guessed(st, c)).toEqual([]);
    expect(st.plan!.rows).toHaveLength(43 + 96);
    expect(st.routes!.price).toBe('Homey Energie, eerder gelezen (05-12)');
    expect(st.prices!.days.map(d => d.n)).toEqual([96, 96]);
    expect(w.kept()).toEqual(['2026-12-04', '2026-12-05', '2026-12-06']);
  });

  it('Homey silent, today kept with the hole: tomorrow is not forgotten', async () => {
    const c: Case = { gaps: [[20, 21]] };
    const w = gapWorld(c, 18);
    const whole = gapWorld({ gaps: [] }, 18);
    for (const x of [w, whole]) await x.look(18);
    w.s.down = true;
    for (const now of [19, 20.25]) {
      for (const x of [w, whole]) x.restart(); // the time between is not run
      const st = await w.look(now);
      const ref = await whole.look(now);
      expect(st.lastError).toBeNull();
      expect(bare(st.plan!.rows)).toEqual(bare(ref.plan!.rows));
      expect(guessed(st, c)).toEqual(quarters(now, [20, 21]));
    }
  });

  it('Homey silent, today not kept: what it gave of today is not forgotten', async () => {
    // The prices of today came after midnight, and it is a dear day.
    const price = (date: string, x: number): number =>
      same(date, x) + (date === '2026-12-05' ? 0.1 : 0);
    const c: Case = {
      gaps: [[20, 21]],
      noTomorrow: true,
      fresh: true,
      price,
    };
    const w = gapWorld(c, 15);
    // The guess of tomorrow is made behind that of today.
    const before = await w.look(15.25);
    expect(guessed(before, c)).toEqual(quarters(15.25, [20, 21], [24, 48]));
    w.s.down = true;
    for (const now of [15.5, 18, 20.25, 21.5]) {
      const st = await w.look(now);
      expect(guessed(st, c)).toEqual(quarters(now, [20, 21], [24, 48]));
      const rows = new Map(before.plan!.rows.map(r => [r.t, r.p]));
      for (const r of st.plan!.rows) expect(r.p).toBe(rows.get(r.t));
    }
    // It answers again: the guess gives way to what it says then.
    w.s.down = false;
    w.s.gaps = [];
    const after = await w.look(22);
    expect(guessed(after, c)).toEqual(quarters(22, [24, 48]));
  });

  it('the page and “Laad vannacht” know the other prices, plan or not', async () => {
    // The cheapest hours of the coming night are other ones than last night.
    const price = (date: string, x: number): number =>
      date === '2026-12-06' && x >= 1 && x < 4 ? 0.01 : same(date, x);
    for (const noGuess of [false, true]) {
      const c: Case = { gaps: [[20, 21]], price, soc: 40 };
      const w = gapWorld(c, 20);
      const whole = gapWorld({ ...c, gaps: [] }, 20);
      // A plan before it: without one the button is not there.
      for (const x of [w, whole]) await x.look(19.5);
      if (noGuess) {
        w.x.s.setMeta('x', 'y');
        (w.x.service as unknown as { guess: { of: () => null } }).guess.of =
          () => null;
      }
      const st = await w.look(20.25);
      await whole.look(20.25);
      expect(st.errorCode).toBe(noGuess ? 'no_prices' : null);
      expect(st.prices!.days.map(d => d.n)).toEqual([92, 96]);
      expect(st.prices!.now).toBeNull();
      const pick = async (x: typeof w) => {
        const p = await x.press({ do: 'charge_preview' });
        if (!p.ok) throw new Error(p.why);
        const { date, from, to, eur, prices } = p.preview!;
        return { date, from, to, eur, prices };
      };
      expect(await pick(w)).toEqual(await pick(whole));
      expect((await pick(w)).prices).toBe('known');
    }
  });

  it('says what is guessed, of tomorrow first, and uses both tonight', async () => {
    const c: Case = { gaps: [[22, 23]], noTomorrow: true };
    const w = gapWorld(c, 18);
    const st = await w.look(18);
    // The page has one sentence: nothing of tomorrow is known, that counts most.
    const next = dayMs('2026-12-06');
    expect(st.guess).toMatchObject({ date: '2026-12-06', from: next });
    expect(st.guess!.part).toBeUndefined();
    expect(st.routes!.price).toContain(
      '; 05-12 deels geschat uit de prijzen van 04-12; 06-12 geschat uit de prijzen van 05-12'
    );
    // "Laad vannacht" knows the hour that is missing tonight as well.
    const price = guessAt(w.x.service.quickFacts());
    expect(price(next - 1.5 * HOUR)).toBeCloseTo((0.1081 + 0.2) * 1.21, 3);
    expect(price(next + 2 * HOUR)).toBeCloseTo((0.1081 + 0.05) * 1.21, 3);
  });

  it('an empty battery waits for the charge the plan has tonight', async () => {
    const c: Case = { gaps: [[20, 21]], soc: 10 };
    const blocks: unknown[] = [];
    for (const gaps of [c.gaps, []]) {
      const w = gapWorld({ ...c, gaps }, 20);
      await w.look(20);
      const now = w.x.w.now;
      w.x.s.setMeta(
        BATTERY_WATCH_META,
        JSON.stringify({ at: now, empty: now - 14 * HOUR, emptyTold: now })
      );
      const st = await w.look(20.25);
      // It charges in the cheap hours behind midnight: within the 24 hours.
      expect(st.plan!.rows.find(r => /^G/.test(r.a))!.t).toBeGreaterThan(
        dayMs('2026-12-06') - 1
      );
      blocks.push(w.x.settings.get(EMPTY_BLOCK_KEY) ?? null);
      expect(w.x.said.filter(([k]) => k === 'problem')).toEqual([]);
    }
    expect(blocks).toEqual([null, null]);
  });

  it('“Laad vannacht” and the weekly schedule go on in the last hours', async () => {
    const id = { id: 'n1', atMs: dayMs('2026-12-05') + 20 * HOUR };
    const block = { from: '22:15', to: '03:00' };
    const action = { kind: 'charge', w: 1500 };
    const once = { ...block, date: '2026-12-05', days: [], action };
    const week = { ...block, days: ['za'], action };
    for (const set of [
      { emsTonight: { ...id, block: once, w: 1500, endSoc: 100 } },
      { emsSchedule: { base: 'ems', blocks: [week] } },
    ]) {
      const w = gapWorld({ gaps: [[23, 24]], soc: 40, set }, 22);
      const asked: number[] = [];
      for (const now of [22.5, 23, 23.25, 23.5, 23.75]) {
        w.restart(); // the time between is not run
        await w.look(now);
        asked.push(w.x.w.a.mode === 'homey' ? w.x.w.a.tp : 0);
      }
      expect(asked).toEqual(Array(5).fill(1500));
      expect(w.x.said.filter(([k]) => k === 'problem')).toEqual([]);
    }
  });

  it('never sells in it, and sells again behind it', async () => {
    const c: Case = {
      gaps: [[19, 20]],
      soc: 95,
      set: {
        emsSchedule: { base: 'trade', blocks: [] },
        planSettings: {
          tradeW: 800,
          tradeMinEur: 0,
          reservePct: 10,
          capKwh: 7.2,
        },
      },
    };
    const w = gapWorld(c, 17);
    const whole = gapWorld({ ...c, gaps: [] }, 17);
    const sells = (x: typeof w): boolean =>
      x.x.w.a.mode === 'homey' && x.x.w.a.tp < 0;
    const sold: Record<string, boolean[]> = { gap: [], none: [] };
    for (const now of [17, 19, 19.25, 19.5, 19.75, 20]) {
      for (const x of [w, whole]) x.restart(); // the time between is not run
      const st = await w.look(now);
      await whole.look(now);
      sold.gap!.push(sells(w));
      sold.none!.push(sells(whole));
      // Nor does the plan sell in it later on, or anywhere on a guess.
      expect(st.plan!.rows.some(r => r.tr === 1 && r.g === 1)).toBe(false);
    }
    expect(sold.gap).toEqual([true, false, false, false, false, true]);
    expect([sold.none![0], sold.none![5]]).toEqual([true, true]);
    expect(sold.none!.slice(1, 5)).toContain(true);
  });

  it('no plan when nothing can be guessed: rather none than a wrong one', async () => {
    // A new user: nothing is known of the day before.
    const w = late(pub(), {}, { soc: 60 }, same);
    const at = (x: number): number => dayMs('2026-12-05') + x * HOUR;
    w.s.gaps = [[at(20), at(21)]];
    // Up to the gap, with the real prices only.
    const before = await w.run(at(17) + 90_000);
    expect(before.plan!.n).toBe(12);
    expect(before.guess).toBeNull();
    const st = await w.run(at(20.25) + 90_000);
    expect(st.errorCode).toBe('no_prices');
    expect(st.lastError).toContain('Homey Energie: geen prijzen vanaf nu');
    expect(w.x.w.a.mode).toBe('self');
    expect(w.mode()).toBe('live');
    // The prices that did come stay in sight, and behind it all is as usual.
    expect(st.prices!.days.map(d => d.n)).toEqual([92, 96]);
    w.restart(); // the time between is not run
    const after = await w.run(at(21) + 90_000);
    expect([after.lastError, after.plan!.n]).toEqual([null, 12 + 96]);
    expect(w.x.said.filter(([k]) => k === 'problem')).toEqual([]);
  });

  it('a restart within it changes nothing, also not the feed-in price', async () => {
    // After the end of net metering the formula of Homey counts for the sun.
    const c: Case = { gaps: [[20, 21]], day: '2027-01-09' };
    const w = gapWorld(c, 20);
    const sells: number[][] = [];
    const watch = (): void => {
      const svc = w.x.service as unknown as {
        appliancesAndReasons: (...a: unknown[]) => unknown;
      };
      const real = svc.appliancesAndReasons.bind(w.x.service);
      svc.appliancesAndReasons = (...a) => {
        sells.push([...(a[4] as { exportPrices: number[] }).exportPrices]);
        return real(...a);
      };
    };
    watch();
    const a = await w.look(20);
    w.restart();
    watch();
    const b = await w.look(20.05);
    expect(sells[1]).toEqual(sells[0]);
    expect(b.plan!.rows.map(r => [r.t, r.p, r.g])).toEqual(
      a.plan!.rows.map(r => [r.t, r.p, r.g])
    );
  });

  it('Power by the Hour still goes first when it has the price', async () => {
    const c: Case = { gaps: [[20, 21]] };
    const w = gapWorld(c, 20);
    const from = dayMs('2026-12-05') + 20 * HOUR;
    const d = (w.x.service as unknown as { deps: Record<string, unknown> })
      .deps;
    d.dapPrices = async () => ({
      prices: [
        {
          deviceName: 'pbth',
          driverType: 'dap15',
          slots: Array.from({ length: 112 }, (_, i) => ({
            time: new Date(from + i * Q).toISOString(),
            importPrice: 0.31,
            isForecast: false,
          })),
        },
      ],
    });
    const st = await w.look(20.25);
    expect(st.guess).toBeNull();
    expect(st.plan!.rows.map(r => r.p)).toEqual(Array(111).fill(0.31));
  });

  it('switched off: the prices of the other hours stay in sight', async () => {
    const w = gapWorld({ gaps: [[20, 21]], set: { emsMode: 'off' } }, 20);
    const st = await w.look(20.25);
    expect(st.plan).toBeNull();
    expect(st.prices!.days.map(d => d.n)).toEqual([92, 96]);
    // Homey silent: what was known stays, as before.
    w.s.down = true;
    expect((await w.look(20.5)).prices).toEqual(st.prices);
  });
});
