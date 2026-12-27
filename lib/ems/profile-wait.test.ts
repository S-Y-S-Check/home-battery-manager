import { describe, expect, it } from 'vitest';
import {
  NO_BATTERY_MESSAGES,
  NO_GRID_MESSAGE,
  NO_SOURCES_MESSAGE,
  PROFILE_WAIT_MESSAGE,
  firstPlanAt,
  quartersToday,
  statusCodeOf,
} from './profile-wait';

const AMS = 'Europe/Amsterdam';
const H = 3_600_000;
const MIN = 60_000;

describe('statusCodeOf: the plan run error as a code (P20)', () => {
  it('knows the four texts the page has words for', () => {
    expect(statusCodeOf(PROFILE_WAIT_MESSAGE)).toBe('profile_wait');
    expect(statusCodeOf(NO_SOURCES_MESSAGE)).toBe('no_sources');
    expect(statusCodeOf(NO_GRID_MESSAGE)).toBe('no_grid');
    for (const m of NO_BATTERY_MESSAGES) {
      expect(statusCodeOf(m)).toBe('no_battery');
    }
    expect(
      statusCodeOf('prijzen: app-API: App not found: com.gruijter.powerhour')
    ).toBe('no_prices');
  });

  it('any other text, or none, has no code', () => {
    expect(statusCodeOf('database niet gestart')).toBeNull();
    expect(statusCodeOf('')).toBeNull();
    expect(statusCodeOf(null)).toBeNull();
    expect(statusCodeOf(undefined)).toBeNull();
  });

  it('the texts are those of the plan run, word for word', () => {
    expect(PROFILE_WAIT_MESSAGE).toBe(
      'nog geen volledige dag in de database voor het verbruiksprofiel'
    );
    expect(NO_SOURCES_MESSAGE).toBe(
      'geen bronnen opgeslagen (Instellen, Meters en zon)'
    );
  });
});

describe('firstPlanAt: when the first plan comes (P20)', () => {
  const base = {
    timeZone: AMS,
    need: 90,
    learnEveryMs: H,
    runEveryMs: 5 * MIN,
  };

  it('started just after midnight: today can be full, the plan comes after midnight', () => {
    // Tue 15-12-2026 00:20 local (23:20 UTC the day before).
    const now = Date.parse('2026-12-14T23:20:00Z');
    const r = firstPlanAt({
      ...base,
      nowMs: now,
      quartersToday: 1,
      learnedAtMs: now,
    });
    expect(r.dayEndMs).toBe(Date.parse('2026-12-15T23:00:00Z'));
    // The learner looks every hour from 00:20: first at 00:20 the next
    // night, the plan in the run after it.
    expect(r.firstPlanMs).toBe(Date.parse('2026-12-15T23:25:00Z'));
  });

  it('started in the afternoon: today cannot be full, tomorrow is the first day', () => {
    // Tue 15-12-2026 14:05 local: 56 quarters left, 0 measured.
    const now = Date.parse('2026-12-15T13:05:00Z');
    const r = firstPlanAt({
      ...base,
      nowMs: now,
      quartersToday: 0,
      learnedAtMs: now,
    });
    expect(r.dayEndMs).toBe(Date.parse('2026-12-16T23:00:00Z'));
    expect(r.firstPlanMs).toBe(Date.parse('2026-12-16T23:10:00Z'));
  });

  it('measured enough today, late in the evening: tonight', () => {
    // 22:00 local: 8 quarters left, 84 measured: 92 ≥ 90.
    const now = Date.parse('2026-12-15T21:00:00Z');
    const r = firstPlanAt({
      ...base,
      nowMs: now,
      quartersToday: 84,
      learnedAtMs: now - 30 * MIN,
    });
    expect(r.dayEndMs).toBe(Date.parse('2026-12-15T23:00:00Z'));
    // Learned at 21:30 local: again at 00:30.
    expect(r.firstPlanMs).toBe(Date.parse('2026-12-15T23:35:00Z'));
  });

  it('a gap today: 80 measured and 8 to come is short, so tomorrow', () => {
    const now = Date.parse('2026-12-15T21:00:00Z');
    const r = firstPlanAt({
      ...base,
      nowMs: now,
      quartersToday: 80,
      learnedAtMs: null,
    });
    expect(r.dayEndMs).toBe(Date.parse('2026-12-16T23:00:00Z'));
    expect(r.firstPlanMs).toBe(Date.parse('2026-12-16T23:05:00Z'));
  });

  it('0.7.1: just after midnight: yesterday was the full day, the plan is near', () => {
    // 00:05 local; the learner looked at 23:36 and looks again at 00:36.
    const now = Date.parse('2026-12-15T23:05:00Z');
    const learned = Date.parse('2026-12-15T22:36:00Z');
    const at = (quartersYesterday: number, learnedAtMs = learned) =>
      firstPlanAt({
        ...base,
        nowMs: now,
        quartersToday: 0,
        quartersYesterday,
        learnedAtMs,
      });
    expect(at(95)).toEqual({
      firstPlanMs: Date.parse('2026-12-15T23:41:00Z'),
      dayEndMs: Date.parse('2026-12-15T23:00:00Z'),
    });
    // Yesterday was too short, or the learner has looked since and found no
    // full day: then it is the next night.
    const next = Date.parse('2026-12-16T23:00:00Z');
    expect(at(80).dayEndMs).toBe(next);
    expect(at(95, now - MIN).dayEndMs).toBe(next);
  });

  it('the day of the clock change has 25 hours', () => {
    // Sun 25-10-2026 00:10 local (CEST): the day ends at 23:00 UTC.
    const now = Date.parse('2026-10-24T22:10:00Z');
    const r = firstPlanAt({
      ...base,
      nowMs: now,
      quartersToday: 0,
      learnedAtMs: now,
    });
    expect(r.dayEndMs).toBe(Date.parse('2026-10-25T23:00:00Z'));
  });
});

describe('quartersToday (P20)', () => {
  const now = Date.parse('2026-12-15T09:00:00Z'); // 10:00 local
  const dayStart = Date.parse('2026-12-14T23:00:00Z') / 1000;
  const storage = (rows: Array<{ ts: number; n: number }>) => ({
    listSignals: () =>
      [
        { id: 1, key: 'p1/measure_power' },
        { id: 2, key: 'p1/meter_power' },
      ] as never,
    readAggregatesFor: (
      _level: string,
      ids: readonly number[],
      from: number,
      to: number
    ) =>
      rows
        .filter(r => ids.includes(1) && r.ts >= from && r.ts < to)
        .map(r => ({ signalId: 1, ...r })) as never,
  });

  it('counts the quarters of today with a grid reading', () => {
    const rows = [
      { ts: dayStart - 900, n: 5 }, // yesterday
      { ts: dayStart, n: 5 },
      { ts: dayStart + 900, n: 0 }, // no reading
      { ts: dayStart + 1800, n: 3 },
      { ts: dayStart + 2000, n: 3 }, // not a quarter
    ];
    expect(
      quartersToday(
        storage(rows),
        { gridPower: 'p1/measure_power', consumed: null },
        now / 1000,
        AMS
      )
    ).toBe(2);
  });

  // Somebody without a meter at the battery: until 0.7.1 its own power was not
  // recorded, from the update on it is. The learner takes no quarter without it,
  // so 91 quarters of the grid meter promised a plan a day too early.
  it('0.7.1: a quarter without a value of the battery does not count', () => {
    const start = dayStart;
    const quarter = (id: number, i: number, n = 15) => ({
      signalId: id,
      ts: start + i * 900,
      n,
      mean: 300,
      delta: null,
    });
    const both = {
      listSignals: () =>
        [
          { id: 1, key: 'p1/measure_power' },
          { id: 3, key: 'bat/measure_power' },
        ] as never,
      readAggregatesFor: (_level: string, ids: readonly number[]) =>
        [
          ...Array.from({ length: 36 }, (_, i) => quarter(1, i)),
          // The battery: from the 30th quarter on, once without an answer.
          ...Array.from({ length: 6 }, (_, i) =>
            quarter(3, 30 + i, i === 2 ? 0 : 15)
          ),
        ].filter(r => ids.includes(r.signalId)) as never,
    };
    const count = (batteryAc?: string[]) =>
      quartersToday(
        both,
        {
          gridPower: 'p1/measure_power',
          consumed: null,
          ...(batteryAc ? { batteryAc } : {}),
        },
        now / 1000,
        AMS
      );
    expect(count(['bat/measure_power'])).toBe(5);
    // Not recorded at all: no quarter of today will be of use.
    expect(count(['sock/measure_power'])).toBe(0);
    expect(count()).toBe(36);
  });

  it('0 without a grid signal', () => {
    expect(
      quartersToday(
        storage([{ ts: dayStart, n: 5 }]),
        { gridPower: null, consumed: null },
        now / 1000,
        AMS
      )
    ).toBe(0);
    expect(
      quartersToday(
        storage([{ ts: dayStart, n: 5 }]),
        { gridPower: 'other', consumed: null },
        now / 1000,
        AMS
      )
    ).toBe(0);
  });
});
