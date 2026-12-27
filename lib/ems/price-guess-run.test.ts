import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import {
  compileFormula,
  parseEnergyPrices,
  type EnergyDay,
} from '../webapi/homey-energy';
import {
  localTime,
  pricesRanOut,
  type PlanResult,
  type PlanRow,
} from './planner';
import type { PriceGuess } from './price-guess';
import {
  guessNotes,
  guessReasons,
  guessRoute,
  GuessRun,
  markGuessed,
  onlySureSales,
  withGuess,
} from './price-guess-run';
import { actualRow, knownIn } from './price-log';
import { refreshPrices } from './price-rework';

const Z = 'Europe/Amsterdam';
const Q = 900_000;
const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;
const at = (s: string): number => Date.parse(s);
const F = compileFormula('1.21 * [[price]] + 0.13');
/** Homey's day from local midnight, at one price (winter time). */
const energyDay = (date: string, price: number): EnergyDay =>
  parseEnergyPrices({
    interval: 15,
    pricesPerInterval: Array.from({ length: 96 }, (_, i) => ({
      periodStart: new Date(at(`${date}T00:00:00+01:00`) + i * Q).toISOString(),
      value: price,
    })),
  });
const read = (...days: EnergyDay[]) => ({ days, formula: F });
/** As a plan run keeps the real prices of today (`price-rework.ts`). */
const keep = (
  s: SqliteStorage,
  nowMs: number,
  e: ReturnType<typeof read>
): unknown => refreshPrices(s, e, localTime(nowMs, Z).date, nowMs, Z);

describe('GuessRun', () => {
  it('keeps the real prices of today once, and only when nobody did', () => {
    const s = new SqliteStorage(sqlite, null);
    const rows = () =>
      s.readContextFor(['ems:prices'], 0, 4e9, 'actual').length;
    const noon = at('2026-12-08T11:00:00Z');
    const e = read(energyDay('2026-12-08', 0.1));
    // Homey gave a part of the day only.
    const cut = energyDay('2026-12-08', 0.1);
    keep(s, noon, read({ ...cut, slots: cut.slots.slice(0, 90) }));
    expect(rows()).toBe(0);
    keep(s, noon, e);
    keep(s, noon + 5 * 60_000, e);
    expect(rows()).toBe(1);
  });

  it('a day kept with a hole gives way to the whole one', () => {
    const s = new SqliteStorage(sqlite, null);
    const cut = energyDay('2026-12-08', 0.1);
    const eve = at('2026-12-07T13:00:00Z');
    const a = at('2026-12-08T00:00:00+01:00');
    s.writeContext([
      actualRow(
        { ...cut, slots: cut.slots.slice(0, 48) },
        ...([F, '2026-12-08', a, a + 96 * Q, eve] as const)
      ),
    ]);
    const known = () =>
      s.readContextFor(['ems:prices'], 0, 4e9, 'actual').map(knownIn);
    const noon = at('2026-12-08T11:00:00Z');
    keep(s, noon, read({ ...cut, slots: cut.slots.slice(0, 90) }));
    expect(known()).toEqual([48]);
    keep(s, noon, read(cut));
    keep(s, noon + 5 * 60_000, read(cut));
    expect(known()).toEqual([48, 96]);
  });

  it('gives nothing while real prices are there or were there', () => {
    const s = new SqliteStorage(sqlite, null);
    const run = new GuessRun();
    const e = read(energyDay('2026-12-08', 0.1));
    const three = at('2026-12-08T14:01:00Z');
    keep(s, three, e);
    /** The days guessed when `known` quarters are there. */
    const days = (t: number, known: number, x: typeof e | null) =>
      run
        .fill(s, t, Z, Array<number>(known).fill(0.2), x, x)
        .guesses.map(g => g.guess.date);
    expect(days(three - 7_200_000, 44, e)).toEqual([]); // 13:01
    expect(days(three, 36, e)).toEqual(['2026-12-09']);
    // They came at 16:00 and were kept; just after midnight Homey is silent.
    const both = read(...e.days, energyDay('2026-12-09', 0.3));
    expect(days(three + 3_600_000, 128, both)).toEqual([]);
    keep(s, at('2026-12-08T23:01:00Z'), both);
    expect(days(at('2026-12-08T23:06:00Z'), 0, null)).toEqual([]);
  });

  it('0.7.0: fills a hole in today first, and then tomorrow', () => {
    const s = new SqliteStorage(sqlite, null);
    let run = new GuessRun();
    const D = '2026-12-08';
    const mid = at(`${D}T00:00:00+01:00`);
    // Homey's day at 0.1 without the hours from `a` up to `b`.
    const cut = (date: string, price: number, a: number, b: number) => {
      const day = energyDay(date, price);
      return {
        ...day,
        slots: day.slots.filter((_x, i) => i < a * 4 || i >= b * 4),
      };
    };
    keep(s, at('2026-12-07T11:00:00Z'), read(energyDay('2026-12-07', 0.2)));
    const p = (spot: number): number => 1.21 * spot + 0.13;
    const look = (
      hour: number,
      real: number,
      ...days: ReturnType<typeof energyDay>[]
    ) => {
      const e = read(...days);
      const got = run.fill(
        s,
        mid + hour * 4 * Q + 60_000,
        Z,
        Array<number>(real).fill(p(0.1)),
        e,
        e
      );
      return {
        ...got,
        prices: got.prices.map(x => Math.round(x * 1e4) / 1e4),
        guesses: got.guesses.map(x => [
          x.guess.date,
          (x.fromMs - mid) / (4 * Q),
        ]),
      };
    };
    const real = Math.round(p(0.1) * 1e4) / 1e4;
    // 18:00, 20:00–21:00 is missing: tomorrow is there, or not yet.
    const hole = cut(D, 0.1, 20, 21);
    const known = look(18, 8, hole, energyDay('2026-12-09', 0.3));
    expect(known.guesses).toEqual([[D, 20]]);
    expect(known.prices).toHaveLength(24 + 96);
    // The day before was at 0.2; the hours beside the hole say 0.1.
    expect(known.prices.slice(0, 24)).toEqual(Array(24).fill(real));
    // Tomorrow is guessed from today: half today, half its own level: 0.1.
    const later = look(18, 8, hole);
    expect(later.guesses).toEqual([
      [D, 20],
      ['2026-12-09', 24],
    ]);
    expect(later.prices).toEqual([
      ...known.prices.slice(0, 24),
      ...Array(96).fill(real),
    ]);
    // Each market price at its own place; none where the price is real.
    expect(Object.keys(later.spots).map(Number)).toEqual(
      Array.from({ length: 112 }, (_, i) => 8 + i)
    );
    const spot = (k: number): number => Number(later.spots[k]!.toFixed(4));
    expect([spot(8), spot(12), spot(24)]).toEqual([0.1, 0.1, 0.1]);
    // Before 15:00 nothing is guessed of tomorrow.
    expect(look(14, 24, hole).prices).toHaveLength(40);
    // Around midnight: 23:00–01:00, from 23:00 on.
    const both = look(23, 0, cut(D, 0.1, 23, 24), cut('2026-12-09', 0.3, 0, 1));
    expect(both.guesses).toEqual([
      [D, 23],
      ['2026-12-09', 24],
    ]);
    expect(both.prices).toHaveLength(4 + 96);
    expect(both.prices.slice(8)).toEqual(
      Array(92).fill(Math.round(p(0.3) * 1e4) / 1e4)
    );
    // No guess on a guess: today itself is not there, so tomorrow neither.
    run = new GuessRun();
    const none = look(18, 0);
    expect(none.guesses).toEqual([[D, 18]]);
    expect(none.prices).toHaveLength(24);
    // Without a gap: one guess, or none, as always.
    const day = energyDay(D, 0.1);
    expect(look(18, 24, day).guesses).toEqual([['2026-12-09', 24]]);
    const whole = look(18, 120, day, energyDay('2026-12-09', 0.3));
    expect([whole.guesses, whole.spots]).toEqual([[], []]);
  });

  it('0.7.0: Homey silent: what it gave of a day with a hole is not lost', () => {
    const s = new SqliteStorage(sqlite, null);
    const run = new GuessRun();
    const D = '2026-12-08';
    // Of today the app kept nothing: it had a hole when it came.
    keep(s, at('2026-12-07T11:00:00Z'), read(energyDay('2026-12-07', 0.2)));
    const today = energyDay(D, 0.1);
    const slots = today.slots.filter((_x, i) => i < 80 || i >= 84);
    const e = read({ ...today, slots });
    const now = at(`${D}T16:01:00+01:00`);
    const fill = (t: number, real: number, x: typeof e | null) =>
      run.fill(s, t, Z, Array<number>(real).fill(0.251), x, x);
    const seen = fill(now, 16, e);
    expect(seen.guesses.map(g => g.guess.date)).toEqual([D, '2026-12-09']);
    const known = seen.guesses[0]!.guess.real!;
    expect(known.filter(Boolean)).toHaveLength(92);
    // Both guesses stand, also when it stays silent; then "Laad vannacht".
    for (const t of [now + 3e5, now + 36e5]) {
      expect(fill(t, 0, null).guesses.map(g => g.guess)).toEqual(
        seen.guesses.map(g => g.guess)
      );
      run.forTonight(s, t, Z, null);
    }
    // Homey gives the day whole: nothing of it is guessed any more.
    const whole = fill(now + 72e5, 24, read(today));
    expect(whole.guesses.map(g => g.guess.date)).toEqual(['2026-12-09']);
  });

  it('0.7.0: a guess stands when the day before it was not kept', () => {
    const s = new SqliteStorage(sqlite, null);
    const cut = (date: string, price: number, a: number, b: number) => {
      const day = energyDay(date, price);
      const slots = day.slots.filter((_x, i) => i < a * 4 || i >= b * 4);
      return { ...day, slots };
    };
    // Around midnight an hour is missing, 23:30–00:30; the app keeps nothing
    // of the first day, for that has a hole.
    const one = cut('2026-12-08', 0.1, 23.5, 24);
    const two = cut('2026-12-09', 0.3, 0, 0.5);
    keep(s, at('2026-12-07T11:00:00Z'), read(energyDay('2026-12-07', 0.2)));
    const run = new GuessRun();
    const fill = (t: string, real: number, x: ReturnType<typeof read>) =>
      run.fill(s, at(t), Z, Array<number>(real).fill(0.251), x, x);
    const before = fill('2026-12-08T22:01:00Z', 2, read(one, two));
    expect(before.guesses.map(g => g.guess.date)).toEqual([
      '2026-12-08',
      '2026-12-09',
    ]);
    // Behind midnight Homey gives the new day, still without its first half
    // hour: nothing says what the day before it cost.
    const after = fill('2026-12-08T23:01:00Z', 0, read(two));
    expect(after.guesses.map(g => g.guess.date)).toEqual(['2026-12-09']);
    expect(after.prices).toEqual(before.prices.slice(4));
    // Without a price of the day itself there is no such guess.
    expect(
      new GuessRun().fill(s, at('2026-12-08T23:01:00Z'), Z, [], read(two), null)
        .guesses
    ).toEqual([]);
  });

  it('a database that fails costs the guess, not the plan', () => {
    const broken = {
      readContextFor: () => {
        throw new Error('disk');
      },
    } as unknown as SqliteStorage;
    const e = read(energyDay('2026-12-08', 0.1));
    const real = Array<number>(36).fill(0.2);
    const now = at('2026-12-08T14:01:00Z');
    expect(new GuessRun().fill(broken, now, Z, real, e, e)).toEqual({
      prices: real,
      spots: [],
      guesses: [],
    });
  });
});

const row = (
  i: number,
  a: PlanRow['a'],
  x: Partial<PlanRow> = {}
): PlanRow => ({
  t: i * Q,
  a,
  x: 0,
  soc: 50,
  p: 0.3,
  rw: 0,
  dw: 0,
  ...x,
});
const planOf = (list: string[]): PlanResult => {
  const rows = list.map((a, i) => row(i, a as PlanRow['a']));
  const blocks: PlanResult['blocks'] = [];
  for (const r of rows) {
    const b = blocks.at(-1);
    if (b?.a === r.a) b.n++;
    else {
      blocks.push({
        a: r.a,
        date: '',
        startHm: '',
        endHm: '',
        n: 1,
        avgPrice: 0.3,
        socEnd: 50,
      });
    }
  }
  return { rows, blocks } as unknown as PlanResult;
};

describe('what leans on a guess says so', () => {
  it('marks the quarters and counts them per block', () => {
    const p = planOf(['SELF', 'SELF', 'G2400', 'G2400', 'SELF']);
    markGuessed(p, 3 * Q);
    expect(p.rows.map(r => r.g ?? 0)).toEqual([0, 0, 0, 1, 1]);
    expect(p.blocks.map(b => b.g ?? 0)).toEqual([0, 1, 1]);
    const real = planOf(['SELF', 'HOLD']);
    const before = JSON.stringify(real);
    markGuessed(real, 9 * Q);
    expect(JSON.stringify(real)).toBe(before);
  });

  it('the reason of a charge or a hold for guessed hours; not of what is over before', () => {
    // self | charge | self (real) | hold | charge | self (guessed)
    const p = planOf(['SELF', 'G600', 'SELF', 'HOLD', 'G600', 'SELF', 'SELF']);
    markGuessed(p, 5 * Q);
    const say = (texts: string[], lang: 'nl' | 'en' = 'nl') =>
      guessReasons(texts, p, lang).map(t => t.includes('schatting'));
    const eur = p.blocks.map(() => 'x (€ 0,30)');
    // The first charge is used up before the second one.
    expect(say(eur)).toEqual([false, false, false, false, true, true]);
    expect(guessReasons(eur, p, 'en').at(-1)).toBe(
      'x (€ 0,30) The prices are still an estimate.'
    );
    // No amount in it: it leans on nothing.
    expect(say(p.blocks.map(() => 'de accu is leeg'))).toEqual(
      Array(6).fill(false)
    );
    // 0.6.10: a playful text may leave the amount out; the plain one decides.
    const fun = p.blocks.map(() => 'wat in het vat zit, verzuurt niet');
    const marked = (plain: string[]): boolean[] =>
      guessReasons(fun, p, 'nl', plain).map(t => t.includes('schatting'));
    expect(marked(eur)).toEqual([false, false, false, false, true, true]);
    expect(marked(fun)).toEqual(Array(6).fill(false));
  });

  it('hours at a full battery between a charge and its use are no next charge', () => {
    const p = planOf(['G600', 'G600', 'SELF', 'SELF']);
    markGuessed(p, 2 * Q);
    const n = p.blocks.length;
    // As the page has it: the charge in two pieces, the second one full.
    const first = p.blocks[0]!;
    const blocks = [
      { ...first, n: 1 },
      { ...first, n: 1, full: true as const },
      ...p.blocks.slice(1),
    ];
    const texts = blocks.map(() => 'x (€ 0,30)');
    const say = (full: boolean): boolean =>
      guessReasons(
        texts,
        {
          rows: p.rows,
          blocks: full ? blocks : blocks.map(q => ({ a: q.a, n: q.n, g: q.g })),
        },
        'nl'
      )[0]!.includes('schatting');
    expect(n).toBeGreaterThan(1);
    expect(say(true)).toBe(true);
    expect(say(false)).toBe(false);
  });

  it('the notes of the chart', () => {
    const p = planOf(['G600', 'SELF', 'SELF', 'SELF']);
    markGuessed(p, 2 * Q);
    const trade = (to: number) => ({
      charge: { from: 0, to: Q, price: 0.2 },
      use: { from: Q, to, price: 0.4 },
      lossCt: 1,
      cheapest: true,
    });
    const n = (to: number) =>
      guessNotes({ trade: trade(to), hold: null }, p.rows)!.trade!.g;
    expect(n(2 * Q)).toBeUndefined();
    expect(n(3 * Q)).toBe(1);
    expect(guessNotes(null, p.rows)).toBeNull();
  });
});

describe('the parts of a plan run', () => {
  const guess: PriceGuess = {
    date: '2026-12-09',
    startMs: 4 * Q,
    endMs: 8 * Q,
    prices: [1, 2, 3, 4],
    spots: null,
    last: '2026-12-08',
    days: 28,
  };
  it('puts the guess behind the real prices, or gives them alone', () => {
    expect(withGuess([8, 9], guess, 2 * Q + 5)).toEqual({
      prices: [8, 9, 1, 2, 3, 4],
      fromMs: 4 * Q,
      spots: [null, null, null, null],
    });
    expect(withGuess([], guess, 6 * Q + 5).prices).toEqual([3, 4]);
    expect(withGuess([8, 9], null, 2 * Q).prices).toEqual([8, 9]);
  });
  it('allows a sale only where a plan on real prices sells', () => {
    const trade = { kind: 'strategy', strategy: 'trade' } as const;
    const hold = { kind: 'strategy', strategy: 'hold' } as const;
    const sure = planOf(['D800', 'SELF']);
    sure.rows[0]!.tr = 1;
    const cons = [trade, trade, hold, null, trade];
    const ems = { kind: 'strategy', strategy: 'ems' };
    expect(onlySureSales(cons, sure)).toEqual([trade, ems, hold, null, ems]);
    expect(onlySureSales(cons, null)).toEqual([ems, ems, hold, null, ems]);
  });
  it('names the days in the route', () => {
    expect(guessRoute(guess, null, 'nl')).toBe(
      '09-12 geschat uit de prijzen van 11-11 tot en met 08-12'
    );
    expect(guessRoute({ ...guess, days: 1 }, 'Homey', 'en')).toBe(
      'Homey; 09-12 estimated from the prices of 08-12'
    );
  });
  it('knows a plan that only ran out of prices', () => {
    const p = (reason: string) => pricesRanOut({ safe: true, reason });
    expect(p('horizon 7 < 8')).toBe(true);
    expect(p('horizon 7 < 8; SoC onbekend')).toBe(false);
    expect(p('SoC 12 min oud')).toBe(false);
    expect(pricesRanOut({ safe: false, reason: null })).toBe(false);
  });
});
