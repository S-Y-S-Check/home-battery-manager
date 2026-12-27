import { describe, expect, it } from 'vitest';
import type { Aggregate, Storage } from '../db/types';
import { META } from '../recorder/summarizer';
import type { ApplianceDevice } from './appliances';
import type { LearnKeys } from './learner';
import { ACTUAL_LOG_KEY, PRICE_SOURCE } from './price-log';
import { usageToday } from './usage-today';

const AMS = 'Europe/Amsterdam';
const DAY = Date.parse('2026-12-14T23:00:00Z') / 1000; // Tue 15-12 00:00
const KEYS: LearnKeys = {
  gridPower: 'p1/measure_power',
  consumed: 'p1/meter_power.consumed',
  returned: 'p1/meter_power.returned',
  pvAc: ['pv/measure_power'],
  batteryAc: ['sock/measure_power'],
};
const IDS = [
  KEYS.gridPower!,
  KEYS.consumed!,
  KEYS.returned!,
  'pv/measure_power',
  'pv/meter_power',
  'sock/measure_power',
  'plug/measure_power',
  'lamp/lamp_w',
];

/**
 * Quarters of today: the grid counters 0.1 kWh each (400 W), the battery
 * charges 100 W, a solar reading of 50 W, the plug 120 W, the lamp 6 W.
 */
function world(quarters: number, leaveOut: number[] = [], prices = true) {
  const asked: Array<[number, number]> = [];
  const value: Record<number, number> = { 1: 400, 4: 50, 6: 100, 7: 120, 8: 6 };
  const s = {
    listSignals: () => IDS.map((key, i) => ({ key, id: i + 1 })),
    getMeta: (k: string) =>
      k === META.quarterNext ? String(DAY + quarters * 900) : null,
    readAggregatesFor: (
      _l: string,
      ids: readonly number[],
      from: number,
      to: number
    ) => {
      asked.push([from, to]);
      const out: Aggregate[] = [];
      for (let ts = DAY; ts < DAY + quarters * 900; ts += 900) {
        if (ts < from || ts >= to) continue;
        for (const id of ids) {
          const k = (ts - DAY) / 900;
          if (id === 6 && leaveOut.includes(k)) continue;
          // The solar reading moves by day; at night it hangs.
          const move = id === 4 && k >= 36 ? 5 : 0;
          const v = id === 5 ? 100.12 : (value[id] ?? null);
          out.push({
            signalId: id,
            ts,
            n: 15,
            mean: v,
            min: v === null ? null : v - move,
            max: v === null ? null : v + move,
            first: v,
            last: v,
            delta: id === 2 ? 0.1 : id === 3 ? 0 : null,
            rise: id === 5 ? 0 : null,
          });
        }
      }
      return out;
    },
    readContextFor: () =>
      prices
        ? [
            {
              ts: DAY - 36_000,
              source: PRICE_SOURCE,
              key: ACTUAL_LOG_KEY,
              value: JSON.stringify({
                date: '2026-12-15',
                prices: Array<number>(96).fill(0.4),
              }),
            },
          ]
        : [],
  } as unknown as Storage;
  return { s, asked };
}
const PLUGS: ApplianceDevice[] = [
  {
    id: 'plug',
    name: 'Servers',
    className: 'socket',
    signalId: 7,
    role: 'fixed',
    parent: null,
  },
];
const LAMPS = [{ id: 'lamp', name: 'Hal', signalId: 8 }];
const dark = (a: number): boolean => a < DAY + 36 * 900; // until 09:00

describe('use per device today so far (0.4.29)', () => {
  it('whole quarters, with the rows of "Gisteren"', () => {
    const { s, asked } = world(40);
    const now = DAY + 40 * 900 + 300; // 10:05
    const v = usageToday(s, KEYS, PLUGS, LAMPS, AMS, now, dark)!;
    // 300 W in the dark (no solar then), 350 W in the four quarters after.
    expect(v).toMatchObject({
      date: '2026-12-15',
      untilS: DAY + 40 * 900,
      gaps: 0,
      days: 1,
      houseKwh: 3.05,
      eur: 1.22,
    });
    expect(v.plugs).toEqual([
      { id: 'plug', name: 'Servers', kwh: 1.2, eur: 0.48, pct: 39 },
      { id: 'lamp', name: 'Hal', kwh: 0.06, eur: 0.02, pct: 2, est: true },
    ]);
    expect(v.restKwh).toBe(1.79);
    // One day at most per read (memory).
    for (const [from, to] of asked)
      expect(to - from).toBeLessThanOrEqual(86400);
  });

  it('a quarter without the house does not count, for the plugs either', () => {
    const { s } = world(40, [3, 4]);
    const v = usageToday(s, KEYS, PLUGS, [], AMS, DAY + 40 * 900, dark)!;
    expect(v.gaps).toBe(2);
    expect(v.houseKwh).toBe(2.9);
    expect(v.plugs[0]!.kwh).toBe(1.14);
  });

  it('0.6.10: a plug behind another one is named under it, in no total', () => {
    // The lamp's signal as a plug of 6 W behind the servers.
    const kid: ApplianceDevice = {
      ...PLUGS[0]!,
      id: 'kid',
      name: 'Kid',
      signalId: 8,
      parent: 'plug',
    };
    const at = (plugs: ApplianceDevice[]) =>
      usageToday(
        world(40, [38, 39]).s,
        KEYS,
        plugs,
        [],
        AMS,
        DAY + 40 * 900,
        dark
      )!;
    const now = at([...PLUGS, kid]);
    // 38 quarters: the two without the house do not count here either.
    expect(now.plugs[0]!.behind).toEqual([
      {
        name: 'Servers',
        list: [{ id: 'kid', name: 'Kid', v: 0.057, eur: 0.02 }],
      },
    ]);
    const { behind: _, ...row } = now.plugs[0]!;
    expect({ ...now, plugs: [row] }).toEqual(at(PLUGS));
  });

  it('without prices no amounts; before the first quarter nothing', () => {
    const at = (q: number, nowS: number) =>
      usageToday(world(q, [], false).s, KEYS, PLUGS, [], AMS, nowS, dark);
    expect(at(8, DAY + 8 * 900)!.eur).toBeNull();
    expect(at(0, DAY + 600)).toBeNull();
    // The summaries lag behind after a start: only as far as they go.
    expect(at(8, DAY + 20 * 900)!.untilS).toBe(DAY + 8 * 900);
  });
});
