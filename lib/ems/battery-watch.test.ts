import { describe, expect, it } from 'vitest';
import {
  batteryWatchStep,
  emptyText,
  lowText,
  noChargeUntil,
  readBatteryWatch,
  type BatteryWatch,
  type WatchLook,
} from './battery-watch';

/**
 * 23-12-2026: a battery stood at its lower limit for 36 hours, fell to 0 %
 * and did not charge itself for an hour and a half. Nothing said so.
 */

const T0 = Date.parse('2026-12-21T18:00:00Z');
const MIN = 60_000;
const HOUR = 60 * MIN;
const row = (t: number, a: string, soc: number) =>
  ({ t, a, soc }) as WatchLook['rows'][number];
const still = (now: number) =>
  Array.from({ length: 40 }, (_, i) =>
    row(now - (now % (15 * MIN)) + i * 15 * MIN, 'SELF', 10)
  );

/** A look every 5 minutes; when which warning was said (minutes). */
function days(
  minutes: number,
  over: (m: number) => Partial<WatchLook>,
  first: BatteryWatch = {}
) {
  let state = first;
  const low: number[] = [];
  const empty: number[] = [];

  for (let m = 0; m <= minutes; m += 5) {
    const nowMs = T0 + m * MIN;
    const last = batteryWatchStep(state, {
      nowMs,
      fresh: true,
      soc: 10,
      socketW: 25,
      cellsW: 0,
      floorPct: 10,
      rows: still(nowMs),
      ...over(m),
    });
    // As it is kept: through the meta table.
    state = readBatteryWatch(JSON.stringify(last.state));
    if (last.low) low.push(m);
    if (last.empty) empty.push(m);
  }
  return { low, empty, state };
}

describe('below 8 % and it does not charge', () => {
  it('is said after an hour, and again only after 12 hours', () => {
    expect(days(26 * 60, () => ({ soc: 3 })).low).toEqual([60, 780, 1500]);
    expect(days(600, () => ({ soc: 8 })).low).toEqual([]);
  });

  it('not while it charges, from the grid or from its own panels', () => {
    expect(days(300, () => ({ soc: 3, socketW: 2480 })).low).toEqual([]);
    expect(days(300, () => ({ soc: 3, cellsW: 210 })).low).toEqual([]);
    // More in it than before: it did charge, whatever the meters say.
    expect(days(300, m => ({ soc: 1 + Math.floor(m / 25) * 2 })).low).toEqual(
      []
    );
    // A percent up and down is no charge.
    expect(days(60, m => ({ soc: 3 + ((m / 5) % 2) })).low).toEqual([60]);
  });

  it('a short charge starts the hour again', () => {
    expect(
      days(120, m => ({ soc: 3, socketW: m === 40 ? 900 : 38 })).low
    ).toEqual([105]);
  });

  it('says nothing while it is away, has old data or gives no power', () => {
    expect(days(300, () => ({ soc: 3, fresh: false })).low).toEqual([]);
    expect(
      days(300, () => ({ soc: 3, socketW: null, cellsW: null })).low
    ).toEqual([]);
    expect(days(300, () => ({ soc: null })).low).toEqual([]);
    // Away for half an hour: it may have charged then, so a new hour.
    expect(days(180, m => ({ soc: 3, fresh: m < 40 || m > 70 })).low).toEqual([
      135,
    ]);
    // Two missed looks are no reason for that.
    expect(
      days(60, m => ({ soc: 3, fresh: m !== 30 && m !== 35 })).low
    ).toEqual([60]);
  });

  it('a restart of the app keeps the hour and what was said', () => {
    const half = days(30, () => ({ soc: 3 })).state;
    expect(half.low).toBe(T0);
    const told = { ...half, at: T0 - MIN, lowTold: T0 - HOUR };
    expect(days(300, () => ({ soc: 3 }), told).low).toEqual([]);
  });
});

describe('empty for more than a day', () => {
  it('is said after 24 hours and then once a day', () => {
    expect(days(50 * 60, () => ({})).empty).toEqual([1440, 2880]);
  });

  it('since when is the first look at the lower limit', () => {
    const r = days(1440 + 60, m => ({ soc: m < 60 ? 14 : 10 }));
    expect(r.empty).toEqual([1500]);
    expect(r.state.empty).toBe(T0 + HOUR);
  });

  it('a percent up is still empty; more is not', () => {
    expect(days(1440, m => ({ soc: m % 60 === 30 ? 11 : 10 })).empty).toEqual([
      1440,
    ]);
    // 0.6.9: when it lasts half an hour; one look or two may be wrong.
    const up = (min: number) => (m: number) => ({
      soc: m >= 600 && m < 600 + min ? 14 : 10,
    });
    expect(days(1440, up(35)).empty).toEqual([]);
    for (const min of [5, 30]) {
      const r = days(1440, up(min));
      expect(r.empty).toEqual([1440]);
      expect(r.state.higher).toBeUndefined();
    }
    // Nothing is said, and nothing is new, while it is shown.
    const last = days(1440, m => ({ soc: m === 1440 ? 14 : 10 }));
    expect(last.empty).toEqual([]);
    expect(last.state).toMatchObject({ empty: T0, higher: T0 + 1440 * MIN });
    expect(days(1440, () => ({ soc: 11 })).empty).toEqual([]);
  });

  it('not when the plan charges, or expects enough sun', () => {
    const G = (nowMs: number) => [
      ...still(nowMs),
      row(nowMs + 11 * HOUR, 'G2400', 18),
    ];
    const sun = (nowMs: number) => [
      ...still(nowMs),
      row(nowMs + 11 * HOUR, 'SELF', 24),
    ];
    for (const rows of [G, sun, () => []]) {
      expect(days(1500, m => ({ rows: rows(T0 + m * MIN) })).empty).toEqual([]);
    }
    // The charge fell out of the plan: said then.
    expect(
      days(1600, m => ({
        rows: m < 1520 ? G(T0 + m * MIN) : still(T0 + m * MIN),
      })).empty
    ).toEqual([1520]);
    // A charge that is over is none.
    expect(noChargeUntil([row(T0 - HOUR, 'G2400', 40)], T0, 10)).toBeNull();
    expect(
      noChargeUntil(
        [row(T0 - HOUR, 'G2400', 40), row(T0, 'SELF', 10)],
        T0 + MIN,
        10
      )
    ).toEqual({ untilMs: T0 + 15 * MIN, planned: false });
  });

  it('a charge more than 12 hours away comes too late: said, with when', () => {
    const at = T0 + 28 * HOUR;
    const late = (nowMs: number) => [...still(nowMs), row(at, 'G2400', 18)];
    expect(days(28 * 60, m => ({ rows: late(T0 + m * MIN) })).empty).toEqual(
      []
    );
    const later = T0 + 40 * HOUR;
    for (const [a, soc] of [
      ['G2400', 18],
      ['SELF', 24],
    ] as const) {
      const rows = [row(T0 + 24 * HOUR, 'SELF', 10), row(later, a, soc)];
      expect(noChargeUntil(rows, later - 12 * HOUR - MIN, 10)).toEqual({
        untilMs: later,
        planned: true,
      });
      expect(noChargeUntil(rows, later - 12 * HOUR, 10)).toBeNull();
      expect(days(1500, () => ({ rows })).empty).toEqual([1440]);
    }
  });

  it('below 8 % the other warning is the one that matters', () => {
    const r = days(1500, () => ({ soc: 0 }));
    expect(r.empty).toEqual([]);
    expect(r.low).toEqual([60, 780, 1500]);
  });
});

it('a battery with something in it: nothing is kept, so nothing written', () => {
  expect(days(60, () => ({ soc: 45 })).state).toEqual({});
  const told = { lowTold: T0 - HOUR };
  expect(days(60, () => ({ soc: 45 }), told).state).toEqual(told);
});

it('the words, Dutch and English', () => {
  expect(lowText('07:10', 0, 'nl')).toContain(
    '07:10 – De accu staat op 0 % en laadt al een uur niet. Onder de 8 % hoort hij zichzelf bij te laden. Kijk in de app van de fabrikant of er een storing staat'
  );
  expect(lowText('07:10', 0, 'en')).toContain(
    'The battery is at 0 % and has not charged for an hour'
  );
  const e = {
    sinceMs: T0,
    floorPct: 10,
    untilMs: T0 + 48 * HOUR,
    planned: false,
  };
  const at = T0 + 24 * HOUR;
  const text = emptyText(e, at, 'Europe/Amsterdam', 'nl');
  expect(text).toContain(
    '19:00 – De accu is al leeg sinds maandag 21-12 om 19:00 (ondergrens 10 %) en het plan laadt niet vóór woensdag 23-12 om 19:00'
  );
  expect(text).toMatch(/verbruikt zelf ook stroom.*weekschema/);
  expect(text).toContain('noodstroomreserve');
  expect(emptyText(e, at, 'Europe/Amsterdam', 'en')).toContain(
    'The battery has been empty since Monday 21-12 at 19:00 (lower limit 10 %)'
  );
  expect(text).toContain('verder kijkt het nog niet');
  // The plan knows the charge, but it comes late.
  const p = { ...e, planned: true };
  const late = emptyText(p, at, 'Europe/Amsterdam', 'nl');
  expect(late).toContain(
    'en het plan laadt pas vanaf woensdag 23-12 om 19:00. Een accu'
  );
  expect(late).not.toContain('verder kijkt');
  const en = emptyText(p, at, 'Europe/Amsterdam', 'en');
  expect(en).toContain(
    'and the plan only charges from Wednesday 23-12 at 19:00. A battery'
  );
  expect(en).not.toContain('look further');
});

it('what was kept but is no moment is dropped', () => {
  expect(readBatteryWatch(null)).toEqual({});
  expect(readBatteryWatch('no json')).toEqual({});
  expect(readBatteryWatch('null')).toEqual({});
  expect(readBatteryWatch('{"low":"x","empty":5,"zz":1}')).toEqual({
    empty: 5,
  });
});
