import { afterEach, describe, expect, it } from 'vitest';
import {
  aheadHours,
  aheadRuns,
  dueAhead,
  type AheadInput,
  type AheadPart,
} from './appliance-ahead';
import { aheadText } from './appliance-ahead-text';
import type { ApplianceView } from './appliances';
import { setTone, type TextLang } from './text-lang';

const AMS = 'Europe/Amsterdam';
const Q = 900_000;
const HOURS = { evening: 20, morning: 7 };

/** A device of `kw` during `quarters` quarters (one is on at its edges). */
const device = (name: string, quarters = 6, w = 1300): ApplianceView => ({
  id: name.toLowerCase(),
  name,
  role: 'shift',
  parent: null,
  className: null,
  learn: {
    n: 4,
    kwh: (quarters * w) / 4000,
    quarters,
    shape: Array<number>(quarters).fill(w / 4000),
    peakW: w,
    heatW: Array<number>(quarters).fill(w),
    startHours: Array<number>(24).fill(0),
    perWeek: 2,
    last: null,
  },
  advice: null,
  hours: null,
});
const DW = device('Vaatwasser');
const WM = device('Wasmachine', 8, 600);

/** Prices from `start` on: `at` gives €/kWh for the hours since then. */
const input = (
  part: AheadPart,
  at: (hour: number) => number,
  over: Partial<AheadInput> = {}
): AheadInput & { nowMs: number } => {
  const start = Date.parse(
    part === 'evening'
      ? '2026-12-12T20:00:00+01:00'
      : '2026-12-13T07:00:00+01:00'
  );
  const quarters = part === 'evening' ? 112 : 68; // to midnight
  return {
    part,
    hours: HOURS,
    views: [DW],
    prices: Array.from({ length: quarters }, (_, k) => at(k / 4)),
    quarterMs: start,
    nowMs: start + 90_000,
    zone: AMS,
    group: null,
    busy: [],
    ...over,
  };
};
const say = (
  i: AheadInput & { nowMs: number },
  lang: TextLang = 'nl'
): string => aheadText(aheadRuns(i)!, i, lang);
/** Cheap from hour `from` for two hours; dear else. */
const dip =
  (from: number, low: number, high = 0.4, long = 2) =>
  (h: number): number =>
    h >= from && h < from + long ? low : high;

afterEach(() => void setTone('plain'));

describe('when the advice ahead is due', () => {
  it('takes the last hour of the plan message, and the hour of the report', () => {
    const of = (planHours: number[], reportHour: number) =>
      aheadHours({ planHours, reportHour });
    expect(of([8, 20], 7)).toEqual(HOURS);
    expect(of([8, 13, 18, 22], 6)).toEqual({ evening: 22, morning: 6 });
    // No hour in the evening, a report that is not in the morning.
    expect(of([8, 13], 7)).toEqual(HOURS);
    expect(of([], 0)).toEqual(HOURS);
    expect(of([8, 20], 20)).toEqual(HOURS);
  });

  it('is due once, in the first half hour of its hour', () => {
    const due = (hour: number, minute: number, ahead?: string) =>
      dueAhead(HOURS, { ahead }, '2026-12-12', hour, minute);
    expect(due(20, 1)).toEqual({ part: 'evening', key: '2026-12-12 20' });
    expect(due(7, 29)).toEqual({ part: 'morning', key: '2026-12-12 07' });
    expect(due(20, 30)).toBeNull();
    expect(due(12, 1)).toBeNull();
    expect(due(20, 6, '2026-12-12 20')).toBeNull();
    expect(due(20, 1, '2026-12-12 07')).not.toBeNull();
  });
});

describe('the start per device', () => {
  const one = (i: AheadInput) => aheadRuns(i)![0]!;

  it('in the evening looks to the morning, in the morning to the evening', () => {
    const night = one(input('evening', dip(8.25, 0.25)));
    expect(night).toMatchObject({ when: 'later', overNight: 0 });
    expect(night.startMs).toBe(Date.parse('2026-12-13T04:15:00+01:00'));
    expect(night.endMs).toBe(Date.parse('2026-12-13T05:30:00+01:00'));
    // At 21:00 it is cheapest, but that is for the message of the evening.
    const day = one(
      input('morning', h => (h >= 14 ? 0.1 : h >= 6 && h < 8 ? 0.3 : 0.4))
    );
    expect(day.startMs).toBe(Date.parse('2026-12-13T13:00:00+01:00'));
  });

  it('any saving counts; what saves no cent is a start now', () => {
    expect(one(input('morning', dip(5.5, 0.385))).when).toBe('later');
    expect(one(input('morning', dip(5.5, 0.3985)))).toMatchObject({
      when: 'now',
      startMs: Date.parse('2026-12-13T07:00:00+01:00'),
    });
  });

  it('waits for tomorrow only when that is five cents cheaper than the night', () => {
    const prices = (day: number) => (h: number) =>
      h >= 8 && h < 10 ? 0.3 : h >= 17 && h < 19 ? day : 0.4;
    expect(one(input('evening', prices(0.28))).when).toBe('later');
    expect(one(input('evening', prices(0.26)))).toMatchObject({
      when: 'tomorrow',
      startMs: Date.parse('2026-12-13T13:00:00+01:00'),
    });
  });

  it('counts the sun of tomorrow', () => {
    const at = dip(8, 0.3);
    const surplusKwh = Array.from({ length: 112 }, (_, k) =>
      k >= 68 && k < 76 ? 1 : 0
    );
    const exportPrice = Array<number>(112).fill(0.1);
    expect(one(input('evening', at)).when).toBe('later');
    expect(one(input('evening', at, { surplusKwh, exportPrice })).when).toBe(
      'tomorrow'
    );
  });

  it('says nothing yet without the prices, and nothing at a flat price', () => {
    const i = input('evening', dip(8, 0.3));
    expect(aheadRuns({ ...i, prices: i.prices.slice(0, 16) })).toBeNull();
    // Known to the morning only: the night, and not a word about tomorrow.
    expect(one({ ...i, prices: i.prices.slice(0, 50) }).when).toBe('later');
    expect(aheadRuns(input('evening', () => 0.25))).toEqual([]);
    expect(aheadRuns(input('evening', dip(8, 0.3), { views: [] }))).toEqual([]);
  });

  it('keeps its hours when the clock changes', () => {
    // 28-03-2027: 02:00 becomes 03:00, so 07:00 is ten hours after 20:00.
    const start = Date.parse('2027-03-27T20:00:00+01:00');
    const i = input('evening', h => (h >= 10 ? 0.38 : 0.4), {
      quarterMs: start,
    });
    expect(one(i)).toMatchObject({ when: 'later' });
    expect(one(i).startMs).toBeLessThan(start + 40 * Q);
  });
});

describe('two devices on one group', () => {
  const A = device('Vaatwasser', 6, 2500);
  const B = device('Wasmachine', 6, 2300);
  const group = { plugs: [A.id, B.id], limitW: 3680 };
  const both = (over: Partial<AheadInput> = {}) =>
    aheadRuns(
      input('evening', dip(8, 0.25, 0.4, 3), { views: [A, B], group, ...over })
    )!;
  const overlap = (runs: ReturnType<typeof both>): boolean =>
    Math.abs(runs[0]!.startMs - runs[1]!.startMs) < 6 * Q;

  it('do not run together when that is too much for it', () => {
    const runs = both();
    expect(runs).toHaveLength(2);
    expect(overlap(runs)).toBe(false);
    expect(runs.filter(r => r.apartFrom !== null)).toHaveLength(1);
  });

  it('may run together when it fits, without a group, or one behind the other', () => {
    for (const over of [
      { group: { ...group, limitW: 5000 } },
      { group: null },
      { group: { ...group, plugs: [A.id] } },
      { group: { ...group, parents: new Map([[B.id, A.id]]) } },
    ]) {
      const runs = both(over);
      expect(overlap(runs)).toBe(true);
      expect(runs.every(r => r.apartFrom === null)).toBe(true);
    }
  });

  it('stays clear of a device that is set ready', () => {
    const heatW = Array.from({ length: 112 }, (_, k) =>
      k >= 32 && k < 38 ? 2300 : 0
    );
    const busy = [{ id: B.id, name: B.name, heatW }];
    const [run, ...rest] = both({ views: [A], busy });
    expect(rest).toEqual([]);
    expect(run!.apartFrom).toBe('Wasmachine');
    expect(run!.startMs).toBe(Date.parse('2026-12-13T05:30:00+01:00'));
    // No start at all that fits: then no advice for it.
    const all = [{ id: B.id, name: B.name, heatW: heatW.map(() => 2300) }];
    expect(both({ views: [A], busy: all })).toEqual([]);
  });
});

describe('the words', () => {
  const night = input('evening', dip(8.25, 0.31));
  const two = input('evening', dip(8.25, 0.31, 0.4, 1.75), {
    views: [device('Vaatwasser', 6, 2500), device('Wasmachine', 6, 2300)],
    group: { plugs: ['vaatwasser', 'wasmachine'], limitW: 3680 },
  });

  it('plain', () => {
    expect(say(night)).toBe(
      '20:01 – Zet klaar voor vannacht: Vaatwasser om 04:15 (over 8 u 15 min), klaar ± 05:30. Scheelt ± € 0,18 met nu starten.'
    );
    expect(say(night, 'en')).toBe(
      '20:01 – Schedule for tonight: Vaatwasser at 04:15 (in 8 h 15 min), done ± 05:30. Saves ± € 0.18 compared with starting now.'
    );
    const now = input('morning', h => (h < 2 ? 0.32 : 0.4));
    expect(say(now)).toBe(
      '07:01 – Start Vaatwasser nu: ± € 0,62 per beurt, klaar ± 08:15. Overdag wordt het niet goedkoper, op het duurst € 0,78.'
    );
    const wait = input('evening', h =>
      h >= 8 && h < 10 ? 0.32 : h >= 17 && h < 19 ? 0.2 : 0.4
    );
    expect(say(wait)).toBe(
      '20:01 – Wacht met Vaatwasser tot morgen 13:00 (over 17 u), klaar ± 14:15. Scheelt ± € 0,39 met nu starten, en € 0,23 meer dan vannacht.'
    );
  });

  // Owner, 01-01-2027: the times keep them apart; no warning about the group.
  it('two devices in one message: their times, and no word about the group', () => {
    expect(aheadRuns(two)!.some(r => r.apartFrom !== null)).toBe(true);
    expect(say(two)).toMatch(
      /^20:01 – Zet klaar voor vannacht: \S+ om \d\d:\d\d \(over [^)]+\), scheelt ± € 0,\d\d\. \S+ om \d\d:\d\d \(over [^)]+\), scheelt ± € 0,\d\d\.$/
    );
  });

  it('names a device it stays clear of when that one is not in the message', () => {
    const one = input('evening', dip(8, 0.25, 0.4, 3), {
      views: [device('Vaatwasser', 6, 2500)],
      group: { plugs: ['vaatwasser', 'wasmachine'], limitW: 3680 },
      busy: [
        {
          id: 'wasmachine',
          name: 'Wasmachine',
          heatW: Array.from({ length: 112 }, (_, k) =>
            k >= 32 && k < 38 ? 2300 : 0
          ),
        },
      ],
    });
    expect(say(one)).toBe(
      '20:01 – Zet klaar voor vannacht: Vaatwasser om 05:30 (over 9 u 30 min), klaar ± 06:45. Scheelt ± € 0,56 met nu starten. De app houdt hierbij rekening met Wasmachine, op dezelfde groep.'
    );
    setTone('short');
    expect(say(one)).toBe(
      '20:01 – Vannacht: Vaatwasser 05:30 (over 9 u 30 min), scheelt € 0,56. Houdt rekening met Wasmachine (zelfde groep).'
    );
    expect(say(one, 'en')).toMatch(
      / Takes Wasmachine into account \(same circuit\)\.$/
    );
    setTone('fun');
    expect(say(one)).toContain(' rekening met Wasmachine, op dezelfde groep. ');
  });

  it('short and playful', () => {
    setTone('short');
    expect(say(night)).toBe(
      '20:01 – Vannacht: Vaatwasser 04:15 (over 8 u 15 min), scheelt € 0,18.'
    );
    expect(say(two)).not.toMatch(/tegelijk|groep/);
    setTone('fun');
    expect(say(night)).toBe(
      '20:01 – Vaatwasser, zet je wekker! Om 04:15 (over 8 u 15 min) ben je het goedkoopst uit. Klaar ± 05:30, scheelt ± € 0,18 met nu starten. ⏰'
    );
  });

  it('names the evening when it starts before midnight', () => {
    expect(say(input('evening', dip(2, 0.2)))).toContain('voor vanavond: ');
    const mixed = input('evening', h => (h >= 2 && h < 4 ? 0.2 : 0.4), {
      views: [device('Vaatwasser', 6, 2500), device('Wasmachine', 6, 2300)],
      group: { plugs: ['vaatwasser', 'wasmachine'], limitW: 3680 },
    });
    expect(say(mixed)).toMatch(/voor vanavond(?: en vannacht)?: /);
  });

  // Owner, 01-01-2027: 09:30 is not "vannacht".
  it('names the morning when the report comes later than the night', () => {
    const late = { hours: { evening: 20, morning: 10 } };
    const at = (from: number, over: Partial<AheadInput> = {}) =>
      input('evening', dip(from, 0.2, 0.4, 1.5), { ...late, ...over });
    expect(say(at(12.5))).toContain(
      'Zet klaar voor morgenochtend: Vaatwasser om 08:30 (over 12 u 30 min)'
    );
    expect(say(at(12.5), 'en')).toContain(
      'Schedule for tomorrow morning: Vaatwasser at 08:30 '
    );
    // The night is until 07:00.
    expect(say(at(10.75))).toContain('voor vannacht: Vaatwasser om 06:45');
    expect(say(at(11))).toContain('voor morgenochtend: Vaatwasser om 07:00');
    // One in the night, one after it: kept apart by the group.
    const mixed = at(10, {
      views: [device('Vaatwasser', 6, 2500), device('Wasmachine', 6, 2300)],
      group: { plugs: ['vaatwasser', 'wasmachine'], limitW: 3680 },
      prices: Array.from({ length: 112 }, (_, k) =>
        k >= 38 && k < 50 ? 0.2 : 0.4
      ),
    });
    expect(say(mixed)).toContain('voor vannacht en morgenochtend: ');
    expect(say(mixed, 'en')).toContain('for tonight and tomorrow morning: ');
    // Cheaper still after 10:00: compared with the morning, not the night.
    const wait = input(
      'evening',
      h => (h >= 12 && h < 14 ? 0.32 : h >= 17 && h < 19 ? 0.2 : 0.4),
      late
    );
    expect(say(wait)).toMatch(/, en € 0,23 meer dan morgenochtend\.$/);
    expect(say(wait, 'en')).toMatch(
      /, and € 0\.23 more than tomorrow morning\.$/
    );
    setTone('short');
    expect(say(at(12.5))).toContain(' – Morgenochtend: Vaatwasser 08:30 ');
    expect(say(mixed)).toContain(' – Vannacht en morgenochtend: ');
  });

  it('a price below zero is money in', () => {
    const paid = input('morning', h => (h < 2 ? -0.12 : 0.2));
    expect(say(paid)).toContain('nu: dat levert ± € 0,23 per beurt op, klaar');
    expect(say(paid)).not.toContain('−');
  });

  it('is one line in every tone, language and case, with one emoji at most', () => {
    let told = 0;
    for (const tone of ['plain', 'short', 'fun']) {
      setTone(tone);
      for (const lang of ['nl', 'en'] as const) {
        for (const part of ['evening', 'morning'] as const) {
          for (let from = 0; from < 17; from += 0.75) {
            for (const views of [[DW], [WM], [DW, WM]]) {
              const i = input(part, dip(from, 0.2), {
                views,
                group: { plugs: [DW.id, WM.id], limitW: 1500 },
              });
              // Cheap after the evening only: nothing for the morning to tell.
              if (aheadRuns(i)!.length === 0) continue;
              told++;
              const text = say(i, lang);
              expect(text).toMatch(/^\d\d:0\d – \p{Lu}/u);
              expect(text).not.toMatch(/undefined|null|NaN| {2}|\.\.|−/);
              expect([...text].filter(c => c === '⏰')).toHaveLength(
                tone === 'fun' ? 1 : 0
              );
            }
          }
        }
      }
    }
    expect(told).toBeGreaterThan(500);
  });
});
