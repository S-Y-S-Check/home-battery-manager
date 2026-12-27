import { nearFullNow } from './near-full';
import { describe, expect, it } from 'vitest';
import { localTime } from './planner';
import { constraintsFor, type Schedule } from './schedule';
import {
  chooseTonight,
  readTonight,
  TONIGHT_TOP,
  tonightFull,
  tonightGoOn,
  tonightLate,
  tonightLateText,
  tonightOver,
  tonightOverrides,
  tonightSpan,
  withTonight,
  type Tonight,
  type TonightChoice,
  type TonightInput,
} from './tonight';

const AMS = 'Europe/Amsterdam';
const Q = 900_000;
const HOUR = 3_600_000;
const day = (date: string) => Date.parse(`${date}T00:00:00+01:00`);

/** A night with its cheapest hours from 04:00 to 06:00, quarter by quarter. */
const priceAt = (hm: string): number => {
  const h = Number(hm.slice(0, 2)) + Number(hm.slice(3)) / 60;
  return h >= 4 && h < 6 ? 0.2 : h < 7 ? 0.24 : h >= 17 && h < 21 ? 0.4 : 0.3;
};
const prices = (from: number, n: number) =>
  Array.from({ length: n }, (_, i) => {
    const t = from + i * Q;
    return { t, p: priceAt(localTime(t, AMS).hm) };
  });

const input = (x: Partial<TonightInput> = {}): TonightInput => ({
  nowMs: Date.parse('2026-12-10T15:00:00+01:00'),
  zone: AMS,
  prices: prices(day('2026-12-10'), 192),
  socPct: 40,
  socAgeMs: 20_000,
  capKwh: 7.2,
  minSocPct: 10,
  maxSocPct: 100,
  etaC: 0.91,
  chargeW: 2400,
  nearFull: TONIGHT_TOP,
  ...x,
});
const pick = (x: Partial<TonightInput> = {}): TonightChoice => {
  const r = chooseTonight(input(x));
  if (!r.ok) throw new Error(r.why);
  return r;
};

const SET: Tonight = {
  id: 'n1',
  block: {
    days: [],
    date: '2026-12-11',
    from: '04:00',
    to: '06:30',
    action: { kind: 'charge', w: 2400 },
  },
  atMs: Date.parse('2026-12-10T15:00:00+01:00'),
  w: 2400,
  endSoc: 99,
};

describe('chooseTonight: the hours', () => {
  it('fills the battery in the cheapest stretch of the night', () => {
    const r = pick();
    expect(r.block.date).toBe('2026-12-11');
    expect(r.block.from >= '03:00' && r.block.from <= '04:00').toBe(true);
    expect(r.block.to <= '07:00').toBe(true);
    expect(r.endSoc).toBeGreaterThanOrEqual(98);
    expect(r).toMatchObject({ w: 2400, startSoc: 40, prices: 'known' });
    // 60 % of 7.2 kWh, with the loss of charging: ± 4.7 kWh.
    expect(r.kwh).toBeGreaterThan(4.5);
    expect(r.kwh).toBeLessThan(5);
    expect(r.eur).toBeGreaterThan(0.9);
    expect(r.eur).toBeLessThan(1.15);
  });

  it('is never longer than it needs: two quarters in hand', () => {
    const r = pick({ socPct: 80 });
    // 20 % is 1.6 kWh: 40 minutes and the slow end, not the whole night.
    expect((r.endMs - r.startMs) / Q).toBeLessThanOrEqual(9);
    // At one speed to the end it is easy to count: 1.44 kWh in the cells,
    // 0.39 of it per quarter at 1700 W: 4 quarters, and two in hand.
    const even = pick({ socPct: 80, chargeW: 1700, etaC: 0.92, nearFull: [] });
    expect((even.endMs - even.startMs) / Q).toBe(4 + 2);
    expect(even.full).toBe(true);
  });

  it('counts the last percents as they were measured', () => {
    // 23-12-2026: 13 minutes at 98 %, 11 at 99 %.
    const last = (from: number) => {
      const [, w, share] = TONIGHT_TOP.find(x => x[0] * 100 === from)!;
      return ((0.072 / 0.91) * 60_000) / w / share;
    };
    expect(last(98)).toBeGreaterThan(12);
    expect(last(98)).toBeLessThan(14);
    expect(last(99)).toBeGreaterThan(10);
    expect(last(99)).toBeLessThan(12);
    // From 97 %: three quarters, and two in hand.
    const r = pick({ socPct: 97 });
    expect((r.endMs - r.startMs) / Q).toBe(3 + 2);
    expect(r).toMatchObject({ full: true, endSoc: 100 });
  });

  it('full is full: no cheaper window that ends at 98 %, and with quarters in hand', () => {
    // Cheap only from 05:15: too late to be full by 07:00.
    const known = prices(day('2026-12-10'), 192).map(x => {
      const { hm } = localTime(x.t, AMS);
      return { ...x, p: hm >= '05:15' && hm < '07:00' ? 0.05 : 0.3 };
    });
    for (const socPct of [40, 60, 80, 90]) {
      const r = pick({ socPct, prices: known });
      expect(r.full).toBe(true);
      expect(r.endSoc).toBe(100);
      expect(r.block.to).toBe('07:00');
    }
  });

  it('with two quarters in hand, or full without them, before cheaper', () => {
    const cheapFrom = (hm: string) =>
      prices(day('2026-12-10'), 192).map(x => {
        const at = localTime(x.t, AMS).hm;
        return { ...x, p: at >= hm && at < '07:00' ? 0.05 : 0.3 };
      });
    // Two quarters later it would still be full by 07:00, and cheaper.
    const known = cheapFrom('05:15');
    const r = pick({ socPct: 60, prices: known });
    const later = pick({
      socPct: 60,
      prices: known,
      nowMs: r.startMs + 60_000,
    });
    expect(later).toMatchObject({ startMs: r.startMs + 2 * Q, full: true });
    // Pressed so late that none has them: the one that is full.
    const late = { socPct: 80, prices: cheapFrom('06:45') };
    const first = pick({
      ...late,
      nowMs: Date.parse('2026-12-11T05:42:00+01:00'),
    });
    expect(first).toMatchObject({ full: true, block: { from: '05:45' } });
    const next = pick({
      ...late,
      nowMs: Date.parse('2026-12-11T05:57:00+01:00'),
    });
    expect(next.full).toBe(false);
    expect(next.endSoc).toBeGreaterThanOrEqual(98); // within 2 %, cheaper
  });

  it('the quarters in hand never go past 07:00', () => {
    for (let soc = 10; soc <= 95; soc += 5) {
      for (const cheap of ['05:00', '05:45', '06:15', '06:30']) {
        const known = prices(day('2026-12-10'), 192).map(x => ({
          ...x,
          p: localTime(x.t, AMS).hm >= cheap && x.p === 0.24 ? 0.05 : x.p,
        }));
        const r = pick({ socPct: soc, prices: known });
        expect(r.block.to >= '00:15' && r.block.to <= '07:00').toBe(true);
      }
    }
  });

  it('says that the prices are not known yet, and names no amount', () => {
    const r = pick({
      nowMs: Date.parse('2026-12-10T10:00:00+01:00'),
      prices: prices(day('2026-12-10'), 96),
    });
    expect(r).toMatchObject({ prices: 'guessed', eur: null });
    expect(r.block.date).toBe('2026-12-11');
    expect(pick({ prices: [] })).toMatchObject({ prices: 'none', eur: null });
  });

  it('goes by the guess of the plan rather than by today’s prices', () => {
    const now = {
      nowMs: Date.parse('2026-12-10T10:00:00+01:00'),
      prices: prices(day('2026-12-10'), 96),
    };
    // Today the cheap hours are late; the guess says they are early.
    const guess = (t: number): number | null =>
      localTime(t, AMS).hm < '03:30' ? 0.1 : 0.5;
    const r = pick({ ...now, guess });
    expect(r).toMatchObject({ prices: 'guessed', eur: null });
    // All of the charging in the hours the guess calls cheap; the quarters in
    // hand may lie after them.
    expect(r.block.from < '02:00' && r.block.to <= '04:00').toBe(true);
    expect(pick(now).block.from >= '03:00').toBe(true);
    // No real price at all, only the guess: that is not "no prices".
    expect(pick({ ...now, prices: [], guess }).prices).toBe('guessed');
    // A guess that ends at midnight says nothing about this night.
    const today = (t: number): number | null =>
      t < day('2026-12-11') ? 0.5 : null;
    expect(pick({ ...now, prices: [], guess: today }).prices).toBe('none');
  });

  it('never takes an hour without a known price for a free one', () => {
    // Only the evening is known (dear), nothing of the night.
    const evening = prices(Date.parse('2026-12-10T20:00:00+01:00'), 16);
    expect(pick({ prices: evening })).toMatchObject({
      prices: 'guessed',
      eur: null,
    });
    // The clock went forward today: 02:00–03:00 never was, 04:00–07:00 is
    // cheap, so tomorrow's night goes by that.
    const midnight = Date.parse('2027-03-28T00:00:00+01:00');
    const spring = Array.from({ length: 92 }, (_, k) => {
      const t = midnight + k * Q;
      const h = new Date(t + (k < 8 ? 1 : 2) * HOUR).getUTCHours();
      return { t, p: h >= 4 && h < 7 ? 0.24 : 0.3 };
    });
    const r = pick({
      nowMs: Date.parse('2027-03-28T10:00:00+02:00'),
      prices: spring,
    });
    expect(r.block.date).toBe('2027-03-29');
    // As late as it can be and still full, with the quarters in hand.
    expect(r.block.from >= '03:30').toBe(true);
    expect(r.prices).toBe('guessed');
  });

  it('starts from the real charge, also below the lower limit', () => {
    const r = pick({ socPct: 3 });
    expect(r.startSoc).toBe(3);
    expect(r.kwh).toBeGreaterThan(7.4); // 97 % of 7.2 kWh and the loss
    // The plan counts from the lower limit (10 %); the real charge is lower.
    expect(pick({ socPct: 3, socAt: () => 10 }).startSoc).toBe(3);
    expect(pick({ socPct: 3, socAt: () => 60 }).startSoc).toBe(60);
  });

  it('counts with what the plan leaves in the battery by then', () => {
    const t22 = Date.parse('2026-12-10T22:00:00+01:00');
    expect(pick({ socPct: 90, socAt: t => (t < t22 ? 90 : 20) }).startSoc).toBe(
      20
    );
  });

  it('does not count a charge the plan had in the same night', () => {
    const t2 = Date.parse('2026-12-11T02:00:00+01:00');
    expect(pick({ socAt: t => (t < t2 ? 25 : 90) }).startSoc).toBe(25);
  });

  it('takes the night that is left; under an hour of it the next one', () => {
    const at = (hm: string) =>
      pick({ nowMs: Date.parse(`2026-12-11T${hm}:00+01:00`) });
    expect(at('05:30').block).toMatchObject({
      date: '2026-12-11',
      from: '05:45',
      to: '07:00',
    });
    expect(at('05:30').full).toBe(false);
    expect(at('06:50').startMs).toBeGreaterThan(day('2026-12-11') + 20 * HOUR);
  });

  it('leaves the plan two minutes before the first quarter', () => {
    const at = (t: string) =>
      pick({ nowMs: Date.parse(t), socPct: 5 }).startMs - Date.parse(t);
    for (const t of ['05:44:30', '05:43:10', '05:40:00']) {
      expect(at(`2026-12-11T${t}+01:00`)).toBeGreaterThanOrEqual(120_000);
    }
  });

  it('counts the group, the cold and the own limit for the grid', () => {
    const r = pick({ capW: () => 900 });
    expect(r.w).toBe(2400); // asked; the caps lower it where they hold
    expect((r.endMs - r.startMs) / Q).toBeGreaterThan(19);
    expect(pick({ capW: () => 300 }).full).toBe(false);
  });

  it('refuses without a charge it can trust, and when it is full', () => {
    const why = (x: Partial<TonightInput>) => {
      const r = chooseTonight(input(x));
      return r.ok ? 'ok' : r.why;
    };
    expect(why({ socPct: null })).toBe('soc_unknown');
    expect(why({ socPct: NaN })).toBe('soc_unknown');
    expect(why({ socAgeMs: null })).toBe('soc_old');
    expect(why({ socAgeMs: 11 * 60_000 })).toBe('soc_old');
    expect(why({ socPct: 100 })).toBe('full');
    expect(why({ socPct: 90, maxSocPct: 90 })).toBe('full');
    // Full now, but the evening empties it.
    expect(why({ socPct: 100, socAt: () => 30 })).toBe('ok');
    expect(why({ capW: () => 0 })).toBe('no_time');
  });

  it('gives a window the schedule returns exactly, at every clock change', () => {
    for (const night of ['2027-03-28', '2027-10-31', '2026-10-25']) {
      const base = Date.parse(`${night}T00:00:00Z`) - 26 * HOUR;
      for (let k = 0; k < 112; k++) {
        const nowMs = base + k * Q + 60_000;
        for (const socPct of [5, 45, 75, 92]) {
          const r = pick({
            nowMs,
            socPct,
            prices: prices(base - 24 * HOUR, 288),
          });
          const n = (r.endMs - r.startMs) / Q;
          const held = constraintsFor(
            { base: 'ems', blocks: [r.block] },
            r.startMs - 4 * Q,
            n + 8,
            AMS
          );
          expect(held.map(c => c !== null)).toEqual([
            ...Array<boolean>(4).fill(false),
            ...Array<boolean>(n).fill(true),
            ...Array<boolean>(4).fill(false),
          ]);
        }
      }
    }
  });
});

describe('the stored block', () => {
  it('reads what was stored', () => {
    expect(readTonight(JSON.parse(JSON.stringify(SET)))).toEqual(SET);
    expect(readTonight({ ...SET, told: 1 })?.told).toBe(1);
    expect(readTonight({ ...SET, begun: 1 })?.begun).toBe(1);
    expect(readTonight({ ...SET, begun: 'x' })).toEqual(SET);
  });

  it('ignores anything else, and never throws', () => {
    const b = SET.block;
    for (const raw of [
      null,
      undefined,
      0,
      'x',
      [],
      {},
      { ...SET, id: '' },
      { ...SET, id: 7 },
      { ...SET, atMs: 'x' },
      { ...SET, block: null },
      { ...SET, block: { ...b, date: '2026-13-40' } },
      { ...SET, block: { ...b, date: undefined } },
      { ...SET, block: { ...b, from: '04:05' } },
      { ...SET, block: { ...b, to: b.from } },
      { ...SET, block: { ...b, action: { kind: 'discharge', w: 800 } } },
      { ...SET, block: { ...b, action: { kind: 'charge', w: 1e9 } } },
      {
        ...SET,
        block: { ...b, action: { kind: 'strategy', strategy: 'ems' } },
      },
    ]) {
      expect(readTonight(raw)).toBeNull();
    }
  });

  it('knows its own hours, and is over after them', () => {
    const span = tonightSpan(SET, AMS)!;
    expect(new Date(span.startMs).toISOString()).toBe(
      '2026-12-11T03:00:00.000Z'
    );
    expect(new Date(span.endMs).toISOString()).toBe('2026-12-11T05:30:00.000Z');
    expect(tonightOver(SET, SET.atMs, AMS)).toBe(false);
    expect(tonightOver(SET, span.endMs - 1, AMS)).toBe(false);
    // Not full at its end: it may go on until 07:00 (`tonightGoOn`).
    expect(tonightOver(SET, span.endMs, AMS)).toBe(false);
    expect(tonightOver(SET, span.endMs + 2 * Q - 1, AMS)).toBe(false);
    expect(tonightOver(SET, span.endMs + 2 * Q, AMS)).toBe(true);
    for (const x of [{ full: 1 as const }, { none: 1 as const }]) {
      expect(tonightOver({ ...SET, ...x }, span.endMs - 1, AMS)).toBe(false);
      expect(tonightOver({ ...SET, ...x }, span.endMs, AMS)).toBe(true);
    }
    // Another year, or a night before the press: never of this night.
    const other = (date: string) => ({ ...SET, block: { ...SET.block, date } });
    expect(tonightOver(other('2027-12-11'), SET.atMs, AMS)).toBe(true);
    expect(tonightOver(other('2026-12-10'), SET.atMs, AMS)).toBe(true);
  });

  it('goes first in the plan, and names the blocks it goes before', () => {
    const week: Schedule = {
      base: 'self',
      blocks: [
        {
          days: ['ma'],
          from: '01:00',
          to: '02:00',
          action: { kind: 'strategy', strategy: 'hold' },
        },
        {
          days: ['do'],
          from: '23:00',
          to: '05:00',
          action: { kind: 'strategy', strategy: 'hold' },
        },
      ],
    };
    const both = withTonight(week, SET);
    const c = constraintsFor(both, tonightSpan(SET, AMS)!.startMs, 12, AMS);
    expect(c.slice(0, 10)).toEqual(
      Array(10).fill({ kind: 'charge', w: 2400, own: true })
    );
    expect(c[10]).toEqual({ kind: 'strategy', strategy: 'self' });
    const span = tonightSpan(SET, AMS)!;
    expect(tonightOverrides(week, span, AMS)).toBe(
      'blok 2 (23:00–05:00, bewaren)'
    );
    expect(tonightOverrides(week, span, AMS, 'en')).toBe(
      'block 2 (23:00–05:00, hold)'
    );
    expect(tonightOverrides({ base: 'ems', blocks: [] }, span, AMS)).toBeNull();
  });
});

describe('it goes on until the battery is full, at the latest 07:00', () => {
  const EARLY: Tonight = {
    ...SET,
    block: { ...SET.block, from: '02:00', to: '05:30' },
  };
  const at = (hm: string) => Date.parse(`2026-12-11T${hm}+01:00`);
  const look = (
    hm: string,
    soc: number | null,
    x: Partial<Parameters<typeof tonightGoOn>[1]> = {},
    t = EARLY
  ) =>
    tonightGoOn(t, {
      nowMs: at(hm),
      zone: AMS,
      soc,
      maxSocPct: 100,
      idle: false,
      nearFull: nearFullNow(false, { soc, rests: true }),
      ...x,
    });
  const to = (t: Tonight) => t.block.to;

  it('a quarter more in the last minutes, and only then', () => {
    expect(look('05:11:30', 99)).toEqual(EARLY);
    expect(look('05:21:30', 99)).toEqual(EARLY);
    expect(look('05:26:30', 99)).toEqual({
      ...EARLY,
      block: { ...EARLY.block, to: '05:45' },
    });
    expect(to(look('05:26:30', 60))).toBe('05:45');
    expect(look('01:58:00', 99)).toEqual(EARLY); // before it begins
  });

  it('also when it pauses near full, or its charge is not known', () => {
    expect(to(look('05:26:30', 99, { idle: true }))).toBe('05:45');
    expect(to(look('05:26:30', 90, { idle: true }))).toBe('05:45');
    expect(to(look('05:26:30', null))).toBe('05:45');
  });

  it('also when the shown % fell back in the pause (the rule of the guard)', () => {
    for (const soc of [89, 85, null]) {
      const x = { idle: true, nearFull: true };
      expect(to(look('05:26:30', soc, x))).toBe('05:45');
    }
  });

  it('not when it takes nothing below 90 %; then it is over at its end', () => {
    for (const soc of [89, 40, null]) {
      const t = look('05:26:30', soc, { idle: true });
      expect(t).toEqual({ ...EARLY, none: 1 });
      expect(tonightOver(t, at('05:30:00'), AMS)).toBe(true);
    }
    // It takes something again before the end.
    const t = look('05:28:00', 60, {}, { ...EARLY, none: 1 });
    expect(t).toEqual({ ...EARLY, block: { ...EARLY.block, to: '05:45' } });
  });

  it('full, or at its own upper limit: it ends as planned', () => {
    const t = look('04:46:30', 100);
    expect(t).toEqual({ ...EARLY, full: 1 });
    // Kept: the 99 % it shows a little later is no reason to go on.
    expect(look('05:26:30', 99, {}, t)).toEqual(t);
    expect(tonightOver(t, at('05:30:00'), AMS)).toBe(true);
    expect(look('05:26:30', 90, { maxSocPct: 90 }).full).toBe(1);
    expect(to(look('05:26:30', 89, { maxSocPct: 90 }))).toBe('05:45');
  });

  it('per quarter up to 07:00, never after it', () => {
    let t = EARLY;
    const ends: string[] = [];
    for (let ms = at('02:01:30'); ms < at('09:00:00'); ms += 300_000) {
      if (tonightOver(t, ms, AMS)) break;
      t = tonightGoOn(t, {
        nowMs: ms,
        zone: AMS,
        soc: 99,
        maxSocPct: 100,
        idle: true,
        nearFull: true,
      });
      if (ends.at(-1) !== to(t)) ends.push(to(t));
    }
    expect(ends).toEqual([
      '05:30',
      '05:45',
      '06:00',
      '06:15',
      '06:30',
      '06:45',
      '07:00',
    ]);
    expect(tonightOver(t, at('07:00:00'), AMS)).toBe(true);
    expect(to(look('06:59:00', 99, {}, t))).toBe('07:00');
  });

  it('goes on from the quarter of now after runs that were missed', () => {
    expect(to(look('05:31:30', 97))).toBe('05:45');
    expect(to(look('06:20:00', 97))).toBe('06:30');
    expect(to(look('06:50:00', 97))).toBe('07:00');
    expect(look('07:00:00', 97)).toEqual(EARLY);
  });

  it('is right in the night of a clock change', () => {
    for (const night of ['2027-03-28', '2027-10-31']) {
      const base = Date.parse(`${night}T00:00:00Z`) - 2 * HOUR;
      for (let k = 0; k < 24; k++) {
        const s = pick({
          nowMs: base - 6 * HOUR,
          socPct: 70,
          prices: Array.from({ length: 96 }, (_, i) => ({
            t: base - 6 * HOUR + i * Q,
            p: i < 24 + k ? 0.5 : 0.1 + i / 1000,
          })),
        });
        let t: Tonight = { ...SET, block: s.block, atMs: base - 6 * HOUR };
        let end = s.endMs;
        for (let ms = s.startMs + 90_000; ; ms += 300_000) {
          if (tonightOver(t, ms, AMS)) break;
          t = tonightGoOn(t, {
            nowMs: ms,
            zone: AMS,
            soc: 99,
            maxSocPct: 100,
            idle: false,
            nearFull: true,
          });
          const span = tonightSpan(t, AMS)!;
          expect(span.startMs).toBe(s.startMs);
          expect(span.quarters).toBe((span.endMs - s.startMs) / Q);
          expect(span.endMs).toBeGreaterThanOrEqual(end);
          end = span.endMs;
        }
        expect(localTime(end, AMS).hm).toBe('07:00');
        expect(end - s.startMs).toBeLessThan(11 * HOUR);
      }
    }
  });
});

describe('it should charge, and there is no plan', () => {
  const start = tonightSpan(SET, AMS)!.startMs;
  it('is said once, after 15 minutes', () => {
    let late: { id: string; sinceMs: number } | null = null;
    const told: number[] = [];
    for (let m = -10; m < 170; m += 5) {
      const t = start + m * 60_000 + 90_000;
      const set = told.length > 0 ? { ...SET, told: 1 as const } : SET;
      const r = tonightLate(set, late, t, AMS);
      late = r.late;
      if (r.tell) told.push(m);
    }
    expect(told).toEqual([15]);
  });

  it('counts again after a run with a plan, and from the start of the app', () => {
    const at = (m: number) => start + m * 60_000;
    const r = tonightLate(SET, null, at(40), AMS);
    expect(r).toEqual({ late: { id: 'n1', sinceMs: at(40) }, tell: false });
    expect(tonightLate(SET, r.late, at(54), AMS).tell).toBe(false);
    expect(tonightLate(SET, r.late, at(55), AMS).tell).toBe(true);
    expect(tonightLate({ ...SET, id: 'n2' }, r.late, at(55), AMS).tell).toBe(
      false
    );
  });

  it('counts from the first run that failed, not from the start of the block', () => {
    const at = (m: number) => start + m * 60_000;
    // A plan at 1.5 minutes, none from 6.5 on.
    const r = tonightLate(SET, null, at(6.5), AMS);
    expect(r.late!.sinceMs).toBe(at(6.5));
    expect(tonightLate(SET, r.late, at(16.5), AMS).tell).toBe(false);
    expect(tonightLate(SET, r.late, at(21.5), AMS).tell).toBe(true);
  });

  it('is not said in the last quarter, nor for a battery that is nearly full', () => {
    const at = (m: number) => start + m * 60_000; // the block is 150 min
    const { late } = tonightLate(SET, null, at(100), AMS);
    expect(tonightLate(SET, late, at(134), AMS).tell).toBe(true);
    expect(tonightLate(SET, late, at(136), AMS).tell).toBe(false);
    expect(tonightFull(SET, 95, 100)).toBe(true);
    expect(tonightFull(SET, 80, 100)).toBe(false);
    expect(tonightFull({ endSoc: 60 }, 57, 100)).toBe(true);
    expect(tonightFull({ endSoc: null }, 86, 90)).toBe(true);
    expect(tonightFull(SET, null, 100)).toBe(false); // not known: said
  });

  it('has words in both languages, for what is true', () => {
    const begun = { ...SET, begun: 1 as const };
    for (const p of [true, false]) {
      for (const [t, charges] of [
        [SET, false],
        [begun, false],
        [begun, true],
      ] as const) {
        const nl = tonightLateText('04:16 ·', t, p, charges, 'nl');
        const en = tonightLateText('04:16 ·', t, p, charges, 'en');
        // It goes on after its own end (06:30) when it is not full.
        expect(nl).toContain('vóór 07:00');
        expect(en).toContain('before 07:00');
        expect(nl.includes('begint nog niet')).toBe(t === SET);
        expect(nl.includes('is onderbroken')).toBe(t === begun);
        expect(en.includes('has been interrupted')).toBe(t === begun);
        expect(/laadt (nu|zolang) niet uit het net/.test(nl)).toBe(!charges);
        expect(en.includes('does not charge from the grid')).toBe(!charges);
      }
    }
  });
});
