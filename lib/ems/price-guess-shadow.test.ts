import { describe, expect, it } from 'vitest';
import { at, late, market, NEVER, pub } from '../../test/price-world';
import { quickWorld } from '../../test/quick-world';
import { shadowRuns } from './shadow';
import type { PlanResult, PlanRow } from './planner';
import { quarterPrices, quickDo } from './quick';

/**
 * 0.6.9: the plan service while the prices of a day stay away. Real plan
 * runs against the battery of `quick-world.ts`; Homey Energie gives each day
 * from the moment the test says (`price-world.ts`).
 */

describe('prices of tomorrow that stay away', () => {
  it('from 15:00 the plan goes on with a guess; the real ones take over', async () => {
    const w = late(pub({ '2026-12-06': '2026-12-05T15:32:00Z' }));
    const before = await w.run('2026-12-05T13:56:30Z'); // 14:56
    expect(before.guess).toBeNull();
    expect(before.plan!.n).toBe(37);
    const g = await w.run('2026-12-05T14:01:30Z'); // 15:01
    expect(g.lastError).toBeNull();
    expect(g.guess).toMatchObject({
      date: '2026-12-06',
      days: 1,
      last: '2026-12-05',
      start: at('2026-12-05T23:00:00Z'),
      from: at('2026-12-05T23:00:00Z'),
    });
    expect(g.guess!.q).toHaveLength(96);
    expect(g.plan!.n).toBe(36 + 96);
    // Only the quarters of tomorrow are marked, and so are their blocks.
    expect(g.plan!.rows.map(r => r.g === 1)).toEqual([
      ...Array<boolean>(36).fill(false),
      ...Array<boolean>(96).fill(true),
    ]);
    expect(g.plan!.blocks.some(b => (b.g ?? 0) > 0)).toBe(true);
    expect(
      g.reasons!.some(r => r.endsWith('De prijzen zijn nog een schatting.'))
    ).toBe(true);
    expect(g.routes!.price).toContain('06-12 geschat uit de prijzen van 05-12');
    // Never as if real: the summary, the kept prices.
    expect(g.prices!.days.map(d => d.date)).toEqual(['2026-12-05']);
    expect(w.kept()).toEqual(['2026-12-05']);
    const real = await w.run('2026-12-05T15:36:30Z'); // 16:36
    expect(real.guess).toBeNull();
    expect(real.plan!.rows.some(r => r.g !== undefined)).toBe(false);
    expect(real.reasons!.join()).not.toContain('schatting');
    expect(w.kept()).toEqual(['2026-12-05', '2026-12-06']);
  });

  it('Live goes on through the night, over a restart, until they come at 02:00', async () => {
    const w = late(
      pub({ '2026-12-06': '2026-12-06T01:00:00Z' }),
      {},
      {
        soc: 20,
      }
    );
    w.x.w.now = at('2026-12-05T20:55:30Z'); // 21:55
    await w.minutes(130); // over 22:16 and midnight
    expect(w.mode()).toBe('live');
    expect(w.x.service.status().guess?.date).toBe('2026-12-06');
    expect(w.x.service.status().prices).toBeNull();
    expect(w.x.service.status().lastError).toBeNull();
    // It charges in the cheap hours of the night on the guess.
    expect(w.x.w.a.tp).toBeGreaterThan(500);
    const plan = w.x.service.status().plan!;
    w.restart();
    w.x.w.now = at('2026-12-05T23:20:30Z');
    await w.minutes(12);
    const again = w.x.service.status();
    expect(again.guess).toMatchObject({ date: '2026-12-06', days: 1 });
    // The same guess as before the restart (kept prices have 4 decimals).
    for (const r of again.plan!.rows) {
      const old = plan.rows.find(x => x.t === r.t)!;
      expect(Math.abs(old.p - r.p)).toBeLessThan(2e-4);
    }
    expect(w.mode()).toBe('live');
    w.restart(); // the hour between is not run here
    w.x.w.now = at('2026-12-06T00:55:30Z');
    await w.minutes(8);
    const real = w.x.service.status();
    expect(real.guess).toBeNull();
    expect(real.prices!.days[0]!.date).toBe('2026-12-06');
    // Kept after all, for the evaluation of that day.
    expect(w.kept()).toContain('2026-12-06');
    expect(w.x.said.filter(([k]) => k === 'problem')).toEqual([]);
  });

  it('never a guess on a guess: after a day self-consumption, Live stays on', async () => {
    const w = late(pub({ '2026-12-06': NEVER, '2026-12-07': NEVER }), {
      emsSchedule: { base: 'hold', blocks: [] },
    });
    await w.run('2026-12-05T14:01:30Z');
    w.restart(); // the hours between are not run here
    const day = await w.run('2026-12-06T14:01:30Z'); // 15:01, still nothing
    expect(day.guess).toMatchObject({ date: '2026-12-06' });
    expect(day.plan!.n).toBe(36);
    // It holds, up to the last two hours of the guess.
    w.restart();
    await w.run('2026-12-06T21:11:30Z');
    expect(w.x.w.a.mode).toBe('homey');
    const last = await w.run('2026-12-06T21:16:30Z'); // 22:16
    expect(last.pricesShort).toBe(true);
    expect(w.x.w.a.mode).toBe('self');
    expect(w.mode()).toBe('live');
    w.restart();
    const none = await w.run('2026-12-06T23:01:30Z'); // 00:01
    expect(none.errorCode).toBe('no_prices');
    // The formula is there: the page asks nobody to turn a contract on.
    expect(none.hasFormula).toBe(true);
    expect(w.mode()).toBe('live');
    // The day after they are there again.
    w.s.pub = pub({ '2026-12-07': '2026-12-07T12:00:00Z' });
    const back = await w.run('2026-12-07T12:01:30Z');
    expect(back.lastError).toBeNull();
    expect(back.guess).toBeNull();
    expect(back.steer!.live.active).toBe(true);
    expect(w.x.said.filter(([k]) => k === 'problem')).toEqual([]);
  });

  it('no guess possible while it charges: self-consumption, and Live stays on', async () => {
    // Another price source, of which no day is kept.
    const w = quickWorld({ soc: 20 });
    await w.minutes(20);
    expect(w.x.w.a.mode).toBe('homey');
    w.state.fewPrices = 7;
    await w.minutes(10);
    expect(w.x.service.status().pricesShort).toBe(true);
    expect(w.x.w.a.mode).toBe('self');
    expect(w.x.settings.get('emsMode')).toBe('live');
    w.state.fewPrices = null;
    await w.minutes(20);
    expect(w.x.w.a.mode).toBe('homey');
    expect(w.x.said.filter(([k]) => k === 'problem')).toEqual([]);
  });

  it('Homey does not answer: the plan goes on with the real prices it kept', async () => {
    const w = late(pub());
    const both = await w.run('2026-12-05T13:01:30Z'); // both days known
    const rows = w.x.s.readContextFor(['ems:prices'], 0, 4e9, 'actual');
    w.s.down = true;
    const st = await w.run('2026-12-05T13:06:30Z');
    expect([st.lastError, st.errorCode, st.guess]).toEqual([null, null, null]);
    expect(st.pricesShort).toBe(false);
    // The same prices, for real: no mark of a guess, on the page too.
    expect(st.plan!.rows.map(r => [r.t, r.p])).toEqual(
      both.plan!.rows.map(r => [r.t, r.p])
    );
    expect(st.plan!.rows.some(r => r.g !== undefined)).toBe(false);
    expect(st.prices!.days).toEqual(both.prices!.days);
    expect(st.prices!.exportFormula).toBe('[[price]] * 0.5');
    expect(st.routes!.price).toBe(
      'Homey Energie, eerder gelezen (05-12 en 06-12)'
    );
    // The next morning, also after a restart.
    w.restart();
    const next = await w.run('2026-12-06T09:01:30Z');
    expect([next.lastError, next.guess]).toEqual([null, null]);
    expect(next.plan!.n).toBe(56);
    // From 15:00 a guess for tomorrow behind them.
    w.restart(); // the hours between are not run here
    const eve = await w.run('2026-12-06T14:01:30Z');
    expect(eve.guess).toMatchObject({ date: '2026-12-07', last: '2026-12-06' });
    expect(eve.plan!.rows.filter(r => r.g !== 1)).toHaveLength(36);
    // After midnight nothing real is left, only the guess.
    w.restart();
    const night = await w.run('2026-12-06T23:01:30Z');
    expect(night.guess).toMatchObject({ date: '2026-12-07' });
    expect(w.mode()).toBe('live');
    expect(w.x.said.filter(([k]) => k === 'problem')).toEqual([]);
    // Nothing is kept as new.
    expect(w.x.s.readContextFor(['ems:prices'], 0, 4e9, 'actual')).toEqual(
      rows
    );
  });

  it('Homey gives today only, while tomorrow was kept: no guess', async () => {
    const w = late(pub());
    const both = await w.run('2026-12-05T14:01:30Z');
    w.s.pub = pub({ '2026-12-06': NEVER });
    const st = await w.run('2026-12-05T14:06:30Z');
    expect(st.guess).toBeNull();
    expect(st.plan!.n).toBe(both.plan!.n);
    expect(st.prices!.days).toHaveLength(2);
    expect(st.routes!.price).toContain(
      '; Homey Energie, eerder gelezen (06-12)'
    );
    expect(w.kept()).toEqual(['2026-12-06', '2026-12-05']);
    // Nor is it kept again as new by an app that started again.
    w.restart();
    const again = await w.run('2026-12-05T14:16:30Z');
    expect(again.prices!.days).toHaveLength(2);
    expect(w.kept()).toEqual(['2026-12-06', '2026-12-05']);
  });

  it('a kept day counts at the feed-in price after net metering too', async () => {
    const w = late(pub());
    const sells: number[][] = [];
    const svc = w.x.service as unknown as {
      appliancesAndReasons: (...a: unknown[]) => unknown;
    };
    const real = svc.appliancesAndReasons.bind(w.x.service);
    svc.appliancesAndReasons = (...a) => {
      sells.push([...(a[4] as { exportPrices: number[] }).exportPrices]);
      return real(...a);
    };
    await w.run('2026-12-05T14:01:30Z');
    w.s.down = true;
    await w.run('2026-12-05T14:06:30Z');
    expect(sells[1]).toEqual(sells[0]);
    expect(sells[0]![8]).toBeCloseTo(0.225, 4);
  });

  it('Power by the Hour goes before them only when it knows more', async () => {
    const w = late(pub());
    const at15 = await w.run('2026-12-05T11:01:30Z'); // 12:01, today only
    const d = (w.x.service as unknown as { deps: Record<string, unknown> })
      .deps;
    const slots = (n: number) => ({
      prices: [
        {
          deviceName: 'pbth',
          driverType: 'dap15',
          slots: Array.from({ length: n }, (_, i) => ({
            time: new Date(at('2026-12-05T11:00:00Z') + i * 9e5).toISOString(),
            importPrice: 0.77,
            isForecast: false,
          })),
        },
      ],
    });
    w.s.down = true;
    d.dapPrices = async () => slots(12);
    const kept = await w.run('2026-12-05T11:06:30Z');
    expect(kept.plan!.rows.map(r => r.p)).toEqual(
      at15.plan!.rows.map(r => r.p)
    );
    d.dapPrices = async () => slots(80);
    const more = await w.run('2026-12-05T11:11:30Z');
    expect(more.plan!.rows.map(r => r.p)).toEqual(Array(80).fill(0.77));
    // With tomorrow kept too there is nothing it could know more.
    w.s.down = false;
    await w.run('2026-12-05T12:01:30Z');
    w.s.down = true;
    d.dapPrices = async () => slots(190);
    const both = await w.run('2026-12-05T12:06:30Z');
    expect(both.plan!.n).toBe(44 + 96);
    expect(both.plan!.rows.some(r => r.p === 0.77)).toBe(false);
    expect(both.lastError).toBeNull();
  });

  it('a hole in tomorrow: only that is guessed, and it is marked', async () => {
    const w = late(pub());
    const D = '2026-12-06';
    const mid = at('2026-12-05T23:00:00Z');
    w.s.holes[D] = i => i === 15 || i === 16;
    // Before 15:00 it may still come: the plan reaches the hole.
    const early = await w.run('2026-12-05T13:56:30Z');
    expect([early.guess, early.plan!.n]).toEqual([null, 37 + 15]);
    const st = await w.run('2026-12-05T14:01:30Z');
    expect(st.guess).toMatchObject({ date: D, part: 1, from: mid + 15 * 9e5 });
    const rows = st.plan!.rows;
    expect(rows).toHaveLength(36 + 96);
    expect(rows.filter(r => r.g === 1).map(r => (r.t - mid) / 9e5)).toEqual([
      15, 16,
    ]);
    // Every other quarter at its real price.
    const real = late(pub());
    const whole = await real.run('2026-12-05T14:01:30Z');
    rows.forEach((r, k) => {
      if (r.g !== 1) expect(r.p).toBeCloseTo(whole.plan!.rows[k]!.p, 3);
    });
    expect(st.routes!.price).toContain('06-12 deels geschat');
    // The known prices at their own time, not a quarter too early.
    const facts = w.x.service.quickFacts();
    const seen = new Map(quarterPrices(facts).map(x => [x.t, x.p]));
    expect(seen.has(mid + 15 * 9e5)).toBe(false);
    for (const x of quarterPrices(real.x.service.quickFacts())) {
      if (seen.has(x.t)) expect(seen.get(x.t)).toBe(x.p);
    }
    // In the night too, in the hole itself, and with Homey silent.
    for (const t of ['2026-12-06T01:01:30Z', '2026-12-06T02:46:30Z']) {
      for (const down of [false, true]) {
        w.s.down = down;
        w.restart(); // the hours between are not run here
        const n = await w.run(t);
        expect(n.lastError).toBeNull();
        expect(n.plan!.rows.at(-1)!.t).toBe(mid + 95 * 9e5);
        expect(n.plan!.rows.some(r => r.g === 1)).toBe(true);
        expect(n.plan!.rows.some(r => r.g !== 1)).toBe(true);
      }
    }
    expect(w.mode()).toBe('live');
  });

  it('a hole in today while tomorrow is known: a plan to the end of tomorrow', async () => {
    const w = late(pub());
    const prices = Array.from({ length: 96 }, (_, i) =>
      market('2026-12-04', Math.floor(i / 4))
    );
    w.x.s.writeContext([
      {
        ts: at('2026-12-03T13:00:00Z') / 1000,
        source: 'ems:prices',
        key: 'actual',
        value: JSON.stringify({ date: '2026-12-04', prices, spots: prices }),
      },
    ]);
    w.s.holes['2026-12-05'] = i => i === 76; // 19:00
    const st = await w.run('2026-12-05T13:01:30Z');
    expect(st.guess).toMatchObject({ date: '2026-12-05', part: 1 });
    expect(st.plan!.rows).toHaveLength(40 + 96);
    expect(st.plan!.rows.filter(r => r.g === 1)).toHaveLength(1);
  });

  it('0.7.0: within an hour without a price the page keeps the known ones', async () => {
    const w = late(pub());
    const D = '2026-12-06';
    w.s.holes[D] = i => i >= 40 && i < 44; // 10:00
    await w.run('2026-12-05T14:01:30Z');
    w.restart(); // the hours between are not run here
    const st = await w.run('2026-12-06T09:16:30Z'); // 10:16
    // The plan counts on: a guess for this hour, the real prices after it.
    expect([st.lastError, st.errorCode]).toEqual([null, null]);
    expect(st.guess).toMatchObject({ date: D, part: 1 });
    expect(st.plan!.rows.slice(0, 4).map(r => r.g)).toEqual([
      1,
      1,
      1,
      undefined,
    ]);
    // "The prices of today are not there yet", said the widget of this hour,
    // and the day of the battery lost those of before it.
    expect(st.prices!.days.map(d => [d.date, d.n])).toEqual([[D, 92]]);
    expect(st.prices!.days[0]!.at).toHaveLength(92);
    expect(st.prices!.now).toBeNull();
    expect(st.prices!.formula).toBe('(0.1081 + [[price]]) * 1.21');
    expect(st.prices!.exportFormula).toBe('[[price]] * 0.5');
    // After it with a price of now again.
    const after = await w.run('2026-12-06T10:01:30Z');
    expect(after.prices).toMatchObject({ days: st.prices!.days });
    expect(after.prices!.now).not.toBeNull();
    // Homey silent: nothing is known, so nothing is shown.
    w.s.down = true;
    w.restart();
    const silent = await w.run('2026-12-06T10:06:30Z');
    expect(silent.prices).toBeNull();
  });

  it('a day that came for a half is kept whole later, never the other way', async () => {
    const w = late(pub());
    const D = '2026-12-06';
    const rows = () =>
      w.x.s
        .readContextFor(['ems:prices'], 0, 4e9, 'actual')
        .map(r => JSON.parse(r.value!) as { date: string; prices: unknown[] })
        .filter(r => r.date === D)
        .map(r => r.prices.filter(p => p !== null).length);
    w.s.holes[D] = i => i >= 48;
    await w.run('2026-12-05T12:01:30Z');
    await w.run('2026-12-05T12:06:30Z');
    expect(rows()).toEqual([48]);
    w.s.holes = {};
    await w.run('2026-12-05T14:01:30Z');
    expect(rows()).toEqual([48, 96]);
    // Homey is silent from now on: the whole day is known, no guess.
    w.s.down = true;
    const night = await w.run('2026-12-05T23:01:30Z');
    expect([night.guess, night.lastError]).toEqual([null, null]);
    expect(night.plan!.n).toBe(96);
    // With a hole again, also after a restart: what was kept stays.
    w.s.down = false;
    w.s.holes[D] = i => i >= 48;
    w.restart();
    await w.run('2026-12-05T21:01:30Z');
    await w.run('2026-12-05T21:06:30Z');
    expect(rows()).toEqual([48, 96]);
  });

  it('the start advice for a machine knows real prices only', async () => {
    const w = late(pub({ '2026-12-06': NEVER }));
    const seen: number[] = [];
    const svc = w.x.service as unknown as {
      appliancesAndReasons: (...a: unknown[]) => unknown;
    };
    const real = svc.appliancesAndReasons.bind(w.x.service);
    svc.appliancesAndReasons = (...a) => {
      seen.push(
        a.at(-1) as number,
        (a[4] as { prices: number[] }).prices.length
      );
      return real(...a);
    };
    await w.run('2026-12-05T14:01:30Z');
    await w.run('2026-12-05T23:01:30Z');
    expect(seen).toEqual([36, 132, 0, 96]);
  });

  it('the feed-in after net metering goes by the guessed market price', async () => {
    const w = late(pub({ '2026-12-06': NEVER }));
    let sell: readonly number[] = [];
    const svc = w.x.service as unknown as {
      appliancesAndReasons: (...a: unknown[]) => unknown;
    };
    const real = svc.appliancesAndReasons.bind(w.x.service);
    svc.appliancesAndReasons = (...a) => {
      sell = (a[4] as { exportPrices: number[] }).exportPrices;
      return real(...a);
    };
    await w.run('2026-12-05T14:01:30Z');
    expect(sell).toHaveLength(132);
    // Tonight 17:00 for real, tomorrow 03:00 and 17:00 guessed (5 Dec again).
    expect(sell[8]).toBeCloseTo(0.225, 4);
    expect(sell[36 + 12]).toBeCloseTo(0.025, 4);
    expect(sell[36 + 68]).toBeCloseTo(0.225, 4);
  });

  it('a guessed price never makes the plan sell', async () => {
    const set = {
      emsSchedule: { base: 'trade', blocks: [] },
      planSettings: {
        tradeW: 800,
        tradeMinEur: 0,
        reservePct: 10,
        capKwh: 7.2,
      },
    };
    const sales = (
      rows: ReadonlyArray<{ t: number; tr?: 1; g?: 1 }>
    ): number[] => rows.filter(r => r.tr === 1).map(r => r.t);
    const a = late(pub({ '2026-12-06': NEVER }), set, { soc: 95 });
    const base = await a.run('2026-12-05T13:56:30Z'); // real prices only
    const sold = sales(base.plan!.rows);
    expect(sold.length).toBeGreaterThan(0);
    const g = await a.run('2026-12-05T14:01:30Z');
    expect(g.guess).not.toBeNull();
    // With tomorrow for real the plan does sell on that day too …
    const b = late(pub(), set, { soc: 95 });
    const real = await b.run('2026-12-05T14:01:30Z');
    const midnight = at('2026-12-05T23:00:00Z');
    expect(sales(real.plan!.rows).some(t => t >= midnight)).toBe(true);
    // … but never on the guess, and tonight only where it did without it.
    const now = sales(g.plan!.rows);
    expect(now.every(t => t < midnight && sold.includes(t))).toBe(true);
    const night = await a.run('2026-12-05T23:01:30Z');
    expect(night.guess).not.toBeNull();
    expect(sales(night.plan!.rows)).toEqual([]);
  });

  it('“Laad vannacht” chooses by the guess, also in the morning', async () => {
    const w = late(pub(), {}, { soc: 40 });
    await w.run('2026-12-05T09:01:30Z'); // 10:01: tomorrow is not there yet
    const facts = w.x.service.quickFacts();
    const days = facts.guess!();
    expect(days.map(d => (d as { date?: string }).date)).toEqual([
      '2026-12-06',
    ]);
    const p = await w.press({ do: 'charge_preview' });
    // Another guess, other hours: cheap from 03:00 only.
    const start = at('2026-12-05T23:00:00Z');
    const q = Array.from({ length: 96 }, (_, i) => (i < 12 ? 0.9 : 0.1));
    const deps = w.deps();
    const other = await quickDo(
      {
        ...deps,
        host: {
          quickFacts: () => ({ ...facts, guess: () => [{ start, q }] }),
          nowReading: () => w.x.service.nowReading(),
          kick: () => undefined,
        },
      },
      { do: 'charge_preview' }
    );
    const from = other.ok ? other.preview!.from : '';
    // As late as it can with 30 minutes in hand before 07:00 (5e24985: the
    // last percents as measured, which take less time than was thought).
    expect(from).toBe('03:45');
    expect(other.ok && [other.preview!.to, other.preview!.full]).toEqual([
      '07:00',
      true,
    ]);
    // The guessed quarters of the plan are no known prices.
    const rows = [
      { t: 0, p: 0.3 },
      { t: 900_000, p: 0.4, g: 1 },
    ] as unknown as PlanRow[];
    expect(
      quarterPrices({
        prices: null,
        plan: { rows } as unknown as PlanResult,
      })
    ).toEqual([{ t: 0, p: 0.3 }]);
    expect(p.ok && p.preview!.prices).toBe('guessed');
    expect(
      p.ok && p.preview!.from >= '00:00' && p.preview!.from < '06:00'
    ).toBe(true);
  });

  it('says it in the run it keeps and in the plan message', async () => {
    const w = late(pub({ '2026-12-06': NEVER }), {
      notifySettings: {
        kinds: { plan: { timeline: true, flow: false } },
        planHours: [16],
      },
    });
    await w.run('2026-12-05T15:02:30Z'); // 16:02
    const rec = shadowRuns(w.x.s, 0, 4e9).map(
      r => JSON.parse(r.value!) as { gq?: number }
    );
    expect(rec.at(-1)!.gq).toBe(96);
    const said = w.x.said.filter(([k]) => k === 'plan').map(([, t]) => t);
    expect(said).toHaveLength(1);
    expect(said[0]).toContain('Dit plan rekent met een schatting.');
  });
});
