import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import { awaySlots, EMPTY_AWAY, markDay } from './away';
import { LEARN_B_CONFIG, learnProfile, type LearnKeys } from './learner';

/**
 * 0.5.6: the learner option `away`: quarters with nobody home do
 * not train the profile; a slot with fewer than 2 days at home falls back
 * to all days, so there is always a profile.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
// Monday 30-11-2026 00:00 local.
const MON = Date.parse('2026-11-29T23:00:00Z') / 1000;
const DAY_S = 86400;
const dateOf = (d: number): string =>
  new Date((MON + d * DAY_S + 43200) * 1000).toISOString().slice(0, 10);

const KEYS: LearnKeys = {
  gridPower: 'p1/measure_power',
  consumed: null,
  returned: null,
  pvAc: [],
  batteryAc: [],
};

function signal(key: string): SignalDef {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName: deviceId,
    title: capability,
    units: 'W',
    kind: 'gauge',
  };
}

/** Days 0 … n-1 from Monday 30-11, the house at houseW(day, slot). */
function world(
  n: number,
  houseW: (day: number, slot: number) => number,
  only: (day: number) => boolean = () => true
): SqliteStorage {
  const s = new SqliteStorage(sqlite, null);
  const grid = s.ensureSignal(signal(KEYS.gridPower!), MON);
  const rows: Aggregate[] = [];
  for (let d = 0; d < n; d++) {
    if (!only(d)) continue;
    for (let slot = 0; slot < 96; slot++) {
      const mean = houseW(d, slot);
      rows.push({
        signalId: grid,
        ts: MON + d * DAY_S + slot * 900,
        n: 15,
        mean,
        min: mean,
        max: mean,
        first: mean,
        last: mean,
        delta: null,
        rise: null,
      });
    }
  }
  s.writeAggregates('quarter', rows);
  return s;
}

const config = { ...LEARN_B_CONFIG, timeZone: AMS };
/** Home: a day with a shape that differs per day; away: 180 W flat. */
const home = (d: number, slot: number): number =>
  300 + d * 7 + (slot >= 68 && slot < 88 ? 900 : 0) + (slot % 5) * 11;
const NOW28 = MON + 28 * DAY_S + 3600;

describe('learnProfile with away quarters', () => {
  it('a function that is never true changes nothing', () => {
    const s = world(28, home);
    const plain = learnProfile(s, KEYS, NOW28, config);
    expect(plain.awayQuarters).toBeUndefined();
    expect(Object.keys(plain)).not.toContain('awayQuarters');
    const off = learnProfile(s, KEYS, NOW28, { ...config, away: () => false });
    expect(off).toEqual({ ...plain, awayQuarters: 0 });
  });

  it('14 days at home and 14 days away give the profile of the 14 days at home', () => {
    const both = world(28, (d, slot) => (d < 14 ? home(d, slot) : 180));
    const only = world(28, home, d => d < 14);
    const want = learnProfile(only, KEYS, NOW28, config);
    expect(want.used).toHaveLength(14);
    const awayDates = new Set(
      Array.from({ length: 14 }, (_, i) => dateOf(14 + i))
    );
    const got = learnProfile(both, KEYS, NOW28, {
      ...config,
      away: date => awayDates.has(date),
    });
    expect(got.profile).toEqual(want.profile);
    expect(got.awayQuarters).toBe(14 * 96);
    // The days are all there (sluipverbruik and the away level read them).
    expect(got.used).toHaveLength(28);
    // Friday 25-12 is a holiday: a weekend day.
    expect(got.n).toEqual({ werkdag: 19, weekend: 9 });
    // Without the option the empty days pull the profile far down.
    const mixed = learnProfile(both, KEYS, NOW28, config);
    expect(mixed.profile.werkdag[70]!).toBeLessThan(
      0.5 * want.profile.werkdag[70]!
    );
  });

  it('with the periods of the setting: a weekend away from Friday 18:00', () => {
    // Away from Fri 18-12 18:00 until Sun 20-12 20:00 local (days 18 … 20).
    const fromMs = (MON + 18 * DAY_S + 18 * 3600) * 1000;
    const untilMs = (MON + 20 * DAY_S + 20 * 3600) * 1000;
    const inPeriod = (d: number, slot: number): boolean => {
      const t = (MON + d * DAY_S + slot * 900) * 1000;
      return t >= fromMs && t < untilMs;
    };
    const s = world(28, (d, slot) => (inPeriod(d, slot) ? 180 : home(d, slot)));
    const away = awaySlots(
      { ...EMPTY_AWAY, periods: [{ fromMs, untilMs, src: 'page' }] },
      (MON - 3 * DAY_S) * 1000,
      NOW28 * 1000,
      AMS
    )!;
    const got = learnProfile(s, KEYS, NOW28, { ...config, away });
    expect(got.awayQuarters).toBe(24 + 96 + 80);
    // The same as when the house had been lived in all along, except that
    // those quarters come from the other days only.
    const lived = learnProfile(world(28, home), KEYS, NOW28, config);
    const without = learnProfile(world(28, home), KEYS, NOW28, {
      ...config,
      away,
    });
    expect(got.profile).toEqual(without.profile);
    // Friday before 18:00 still trains the working-day profile.
    expect(got.profile.werkdag.slice(0, 72)).toEqual(
      lived.profile.werkdag.slice(0, 72)
    );
    // Friday evening and the weekend: close to the lived-in house, where
    // learning from everything is pulled down by the empty quarters.
    const all = learnProfile(s, KEYS, NOW28, config);
    for (const [k, slot] of [
      ['werkdag', 80],
      ['weekend', 50],
    ] as const) {
      expect(
        Math.abs(got.profile[k][slot]! - lived.profile[k][slot]!)
      ).toBeLessThan(20);
      expect(all.profile[k][slot]!).toBeLessThan(got.profile[k][slot]! - 50);
    }
  });

  it('a quarter with fewer than 2 days at home falls back to all days', () => {
    // Working days: day 0 at home, the other working days away at slot 40
    // only; the weekend has 2 days at home at slot 40.
    const s = world(14, (d, slot) =>
      slot === 40 && d > 0 ? 180 : home(d, slot)
    );
    const weekendHome = new Set([dateOf(5), dateOf(6)]);
    const NOW14 = MON + 14 * DAY_S + 3600;
    const plain = learnProfile(s, KEYS, NOW14, config);
    const got = learnProfile(s, KEYS, NOW14, {
      ...config,
      away: (date, slot) =>
        slot === 40 && date !== dateOf(0) && !weekendHome.has(date),
    });
    // Working day: one day at home is too few, so all days, as before.
    expect(got.profile.werkdag).toEqual(plain.profile.werkdag);
    // Weekend: two days at home are enough: only those two (both 180 W).
    expect(got.profile.weekend[40]).toBe(180);
    expect(got.profile.weekend[41]).toBe(plain.profile.weekend[41]);
    expect(got.awayQuarters).toBe(9 + 2);
  });

  it('only days away: the same as without the option, never no profile', () => {
    const s = world(28, () => 180);
    const plain = learnProfile(s, KEYS, NOW28, config);
    const got = learnProfile(s, KEYS, NOW28, { ...config, away: () => true });
    expect(got.profile).toEqual(plain.profile);
    expect(got.profile.werkdag.every(x => x === 180)).toBe(true);
    expect(got.used).toEqual(plain.used);
    expect(got.used.length).toBeGreaterThan(0);
    expect(got.awayQuarters).toBe(28 * 96);
  });

  it('"was away" for one past day leaves that day out at the next learning', () => {
    const s = world(28, (d, slot) => (d === 26 ? 180 : home(d, slot)));
    const set = markDay(EMPTY_AWAY, dateOf(26), true, AMS);
    const away = awaySlots(
      set,
      (NOW28 - 32 * DAY_S) * 1000,
      NOW28 * 1000,
      AMS
    )!;
    const got = learnProfile(s, KEYS, NOW28, { ...config, away });
    const want = learnProfile(
      world(28, home, d => d !== 26),
      KEYS,
      NOW28,
      config
    );
    expect(got.awayQuarters).toBe(96);
    expect(got.profile).toEqual(want.profile);
  });
});
