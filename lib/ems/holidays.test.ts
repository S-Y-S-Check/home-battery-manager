import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import { rowDevices } from './appliance-run';
import { hourlyUse, type ApplianceView } from './appliances';
import {
  dayKind,
  easterSunday,
  holidayDates,
  holidayNotes,
  holidayOn,
  kindOfDay,
} from './holidays';
import { houseLoad } from './house-load';
import { learnProfile, LEARN_B_CONFIG } from './learner';
import { localTime, PLAN_B_CONFIG, planB, type PlannerInput } from './planner';
import { profileAt } from './shadow';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const NL = 'Europe/Amsterdam';
const Q = 900_000;
const at = (iso: string): number => Date.parse(iso);

/** Every date of a year with its holiday. */
function holidaysOf(year: number): Record<string, string> {
  const out: Record<string, string> = {};
  for (
    let t = Date.UTC(year, 0, 1, 12);
    new Date(t).getUTCFullYear() === year;
    t += 86_400_000
  ) {
    const date = new Date(t).toISOString().slice(0, 10);
    const name = holidayOn(date, NL);
    if (name !== null) out[date.slice(5)] = name.nl;
  }
  return out;
}

describe('the Dutch public holidays (0.4.29)', () => {
  it('finds Easter in any year', () => {
    expect(
      [2008, 2024, 2025, 2026, 2027, 2028, 2030, 2038].map(easterSunday)
    ).toEqual([
      '2008-03-23',
      '2024-03-31',
      '2025-04-20',
      '2026-04-05',
      '2027-03-28',
      '2028-04-16',
      '2030-04-21',
      '2038-04-25',
    ]);
    for (let y = 1900; y < 2200; y++) {
      const d = easterSunday(y);
      expect(new Date(`${d}T12:00:00Z`).getUTCDay()).toBe(0);
      expect(d.slice(5) >= '03-22' && d.slice(5) <= '04-25').toBe(true);
    }
  });

  it('knows all of 2027, without Good Friday and 5 May', () => {
    expect(holidaysOf(2027)).toEqual({
      '01-01': 'Nieuwjaarsdag',
      '03-29': 'Tweede paasdag',
      '04-27': 'Koningsdag',
      '05-06': 'Hemelvaartsdag',
      '05-17': 'Tweede pinksterdag',
      '12-25': 'Eerste kerstdag',
      '12-26': 'Tweede kerstdag',
    });
  });

  it('Bevrijdingsdag once in five years, Koningsdag never on a Sunday', () => {
    expect(holidaysOf(2030)['05-05']).toBe('Bevrijdingsdag');
    expect(holidaysOf(2031)['05-05']).toBeUndefined();
    expect(holidaysOf(2035)['05-05']).toBe('Bevrijdingsdag');
    // 27 April 2031 is a Sunday.
    expect(holidaysOf(2031)['04-26']).toBe('Koningsdag');
    expect(holidaysOf(2031)['04-27']).toBeUndefined();
    expect(holidaysOf(2030)['04-26']).toBeUndefined();
  });

  it('has the names in English too, and none in another time zone', () => {
    expect(holidayOn('2026-12-25', NL)).toEqual({
      nl: 'Eerste kerstdag',
      en: 'Christmas Day',
    });
    expect(holidayOn('2026-12-25', 'Europe/Brussels')).toBeNull();
    expect(dayKind({ date: '2026-12-25', wd: 'Fri' }, 'Europe/Brussels')).toBe(
      'werkdag'
    );
    expect(
      holidayDates(at('2026-12-25T08:00Z'), at('2026-12-26T08:00Z'), 'UTC')
    ).toBeUndefined();
  });

  it('a holiday is a weekend day, an ordinary Friday is not', () => {
    expect(dayKind({ date: '2026-12-25', wd: 'Fri' }, NL)).toBe('weekend');
    expect(dayKind({ date: '2026-12-18', wd: 'Fri' }, NL)).toBe('werkdag');
    expect(dayKind({ date: '2026-12-19', wd: 'Sat' }, NL)).toBe('weekend');
    expect(kindOfDay({ date: '2026-12-25', wd: 'Fri' })).toBe('werkdag');
  });

  it('tells the page which day, also when the plan does not reach it', () => {
    // Thursday 24-12, 10:00: the prices end at midnight.
    const end = at('2026-12-24T23:00Z');
    expect(holidayNotes(at('2026-12-24T09:00Z'), end, NL)).toEqual([
      {
        date: '2026-12-25',
        nl: 'Eerste kerstdag',
        en: 'Christmas Day',
        inPlan: false,
      },
    ]);
    expect(holidayDates(at('2026-12-24T09:00Z'), end, NL)).toBeUndefined();
    // From 13:00 the plan runs to the end of Christmas Day.
    const later = at('2026-12-25T23:00Z');
    expect(holidayNotes(at('2026-12-24T13:00Z'), later, NL)[0]!.inPlan).toBe(
      true
    );
    expect([...holidayDates(at('2026-12-24T13:00Z'), later, NL)!]).toEqual([
      '2026-12-25',
    ]);
    // Boxing Day 2026 is a Saturday: nothing changes, so nothing is said.
    expect(
      holidayNotes(at('2026-12-26T09:00Z'), at('2026-12-27T23:00Z'), NL)
    ).toEqual([]);
    // Without a plan (no prices): today and tomorrow all the same.
    const now = at('2026-12-31T09:00Z');
    expect(holidayNotes(now, now, NL).map(h => h.date)).toEqual(['2027-01-01']);
  });
});

describe('the use of the house on a holiday', () => {
  const flat = (w: number): number[] => Array<number>(96).fill(w);
  const profile = { werkdag: flat(300), weekend: flat(700) };
  const NOON = at('2026-12-25T11:00:00Z'); // Friday, Christmas Day
  const n = 24;
  const input: PlannerInput = {
    nowMs: NOON,
    prices: Array.from({ length: n }, (_, i) => (i < 12 ? 0.2 : 0.5)),
    roofW: Array<number>(n).fill(0),
    dcW: Array<number>(n).fill(0),
    profile,
    socPct: 60,
    socAgeMs: 0,
    houseNowW: null,
    devMinSocPct: null,
  };
  const weekendDates = new Set(['2026-12-25']);

  it('the plan and its house load take the weekend profile', () => {
    const times = Array.from({ length: n }, (_, i) => NOON + i * Q);
    expect(houseLoad(input, PLAN_B_CONFIG, times)[0]).toBe(300);
    expect(houseLoad({ ...input, weekendDates }, PLAN_B_CONFIG, times)[0]).toBe(
      700
    );
    const sat = planB(
      { ...input, profile: { werkdag: flat(700), weekend: flat(0) } },
      PLAN_B_CONFIG
    );
    expect(planB({ ...input, weekendDates }, PLAN_B_CONFIG)).toEqual(sat);
  });

  it('without a holiday in the plan the plan is exactly the same', () => {
    const before = JSON.stringify(planB(input, PLAN_B_CONFIG));
    for (const dates of [undefined, new Set<string>(), new Set(['2027-01-01'])])
      expect(
        JSON.stringify(planB({ ...input, weekendDates: dates }, PLAN_B_CONFIG))
      ).toBe(before);
  });

  it('the rest of the app asks the same question', () => {
    expect(profileAt(profile, NOON, NL)).toBe(700);
    expect(profileAt(profile, NOON, 'Europe/Brussels')).toBe(300);
    expect(profileAt(profile, NOON - 7 * 86_400_000, NL)).toBe(300);
    const view = {
      id: 'tv',
      name: 'tv',
      role: 'fixed',
      parent: null,
      hours: {
        werkdag: Array<number>(24).fill(0.1),
        weekend: Array<number>(24).fill(0.4),
      },
    } as unknown as ApplianceView;
    expect(rowDevices([view], [NOON, NOON - 7 * 86_400_000], NL)).toEqual([
      [{ name: 'tv', kwh: 0.1 }],
      [{ name: 'tv', kwh: 0.025 }],
    ]);
    // A plug on Christmas Day trains its weekend hours.
    const use = hourlyUse([{ ts: NOON / 1000, mean: 1000 }], NL);
    expect([use.weekend[12], use.werkdag[12]]).toEqual([0.25, 0]);
  });

  it('a past holiday trains the weekend profile', () => {
    const storage = new SqliteStorage(sqlite, null);
    const grid = storage.ensureSignal(
      {
        key: 'p1/measure_power',
        deviceId: 'p1',
        capability: 'measure_power',
        deviceName: 'P1',
        title: 'Power',
        units: 'W',
        kind: 'gauge',
      },
      0
    );
    // Thursday 24-12 at 300 W, Friday 25-12 at 700 W.
    const from = at('2026-12-23T23:00:00Z') / 1000;
    storage.writeAggregates(
      'quarter',
      Array.from({ length: 192 }, (_, i) => ({
        signalId: grid,
        ts: from + i * 900,
        n: 15,
        mean: i < 96 ? 300 : 700,
        min: 0,
        max: 0,
        first: 0,
        last: 0,
        delta: null,
        rise: null,
      }))
    );
    const learn = (timeZone: string) =>
      learnProfile(
        storage,
        {
          consumed: null,
          returned: null,
          gridPower: 'p1/measure_power',
          pvAc: [],
          batteryAc: [],
        },
        from + 192 * 900 + 60,
        { ...LEARN_B_CONFIG, timeZone }
      );
    const r = learn(NL);
    expect(localTime(from * 1000, NL).date).toBe('2026-12-24');
    expect(r.n).toEqual({ werkdag: 1, weekend: 1 });
    expect([r.profile.werkdag[40], r.profile.weekend[40]]).toEqual([300, 700]);
    // Elsewhere it is a Friday like any other.
    expect(learn('Europe/Brussels').n).toEqual({ werkdag: 2, weekend: 0 });
  });
});
