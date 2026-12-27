import { describe, expect, it } from 'vitest';
import type { ContextRow } from '../db/types';
import { baseWidget } from '../widgets/view';
import {
  EFF_SOURCE,
  EFF_VERSION,
  measuredRestW,
  type EffDay,
} from './battery-efficiency';
import { batteryBase, withBatteryBase, type UsageView } from './usage';

/**
 * 0.5.4: the battery itself as a row of Sluipverbruik. The owner's
 * S2400 draws 35,6 W standing still (tab Accu); at € 0,326 that is ± 312 kWh
 * and ± € 102 a year, the same rule as the number of the house.
 */

const day = (date: string, rest: number, hRest: number): EffDay => ({
  v: EFF_VERSION,
  date,
  tot: {
    in: 5,
    out: 4,
    pv: 0.2,
    rest,
    hRest,
    hChg: 4,
    hDis: 6,
    hGap: 0,
    idle: rest,
    hIdle: hRest,
  },
  soc0: 30,
  soc1: 30,
  full: [],
});

const VIEW: UsageView = {
  days: 7,
  baseW: 150,
  baseKwhYear: 1314,
  baseEurYear: 428,
  priceAvg: 0.326,
  baseDate: '2026-12-08',
  basePlugs: [],
  baseRestW: 150,
  perDay: [],
  yesterday: null,
  week: null,
};

describe('measuredRestW (0.5.4)', () => {
  it('the watts while standing still, from 24 hours on', () => {
    // 0,4984 kWh in 14 hours, twice: 35,6 W.
    const days = [day('2026-12-10', 0.4984, 14), day('2026-12-11', 0.4984, 14)];
    expect(measuredRestW(days)).toBe(35.6);
    expect(measuredRestW(days.slice(0, 1))).toBeNull();
    expect(measuredRestW([])).toBeNull();
    // Giving back while "still" (small discharges): no stand-by.
    expect(measuredRestW([day('2026-12-10', -0.2, 30)])).toBeNull();
  });
});

describe('batteryBase (0.5.4)', () => {
  it('measured: per year by the rule of the house', () => {
    expect(batteryBase(35.6, 36, 0.326, true)).toEqual({
      w: 35.6,
      measured: true,
      apart: true,
      kwhYear: 312,
      eurYear: 102,
    });
  });

  it('else the setting, marked; without a price no euros', () => {
    expect(batteryBase(null, 36, null, false)).toEqual({
      w: 36,
      measured: false,
      apart: false,
      kwhYear: 315,
      eurYear: null,
    });
    expect(batteryBase(0, 25, 0.3, true)).toMatchObject({
      w: 25,
      measured: false,
    });
  });

  it('nothing without watts', () => {
    expect(batteryBase(null, 0, 0.3, true)).toBeNull();
    expect(batteryBase(null, null, 0.3, true)).toBeNull();
    expect(batteryBase(Number.NaN, undefined, 0.3, true)).toBeNull();
  });
});

describe('withBatteryBase (0.5.4)', () => {
  const storage = (days: EffDay[]) => {
    const asked: unknown[][] = [];
    return {
      asked,
      readContextFor: (...a: unknown[]): ContextRow[] => {
        asked.push(a);
        return days.map(d => ({
          ts: Date.parse(`${d.date}T00:00:00Z`) / 1000,
          source: EFF_SOURCE,
          key: 'bat',
          value: JSON.stringify(d),
        }));
      },
    };
  };
  const NOW_S = Date.parse('2026-12-15T12:00:00Z') / 1000;

  it('the kept days of the efficiency of this battery', () => {
    const s = storage([
      day('2026-12-10', 0.4984, 14),
      day('2026-12-11', 0.4984, 14),
    ]);
    const v = withBatteryBase(VIEW, s, 'bat', 36, NOW_S, true);
    expect(v.battery).toEqual({
      w: 35.6,
      measured: true,
      apart: true,
      kwhYear: 312,
      eurYear: 102,
    });
    expect(v.baseW).toBe(150);
    expect(s.asked[0]).toEqual([
      [EFF_SOURCE],
      NOW_S - 61 * 86400,
      NOW_S,
      'bat',
    ]);
  });

  it('without kept days the setting; without a battery nothing asked', () => {
    const s = storage([]);
    expect(withBatteryBase(VIEW, s, 'bat', 36, NOW_S, false).battery).toEqual({
      w: 36,
      measured: false,
      apart: false,
      kwhYear: 315,
      eurYear: 103,
    });
    const none = storage([]);
    expect(withBatteryBase(VIEW, none, '', 0, NOW_S, false).battery).toBeNull();
    expect(none.asked).toEqual([]);
  });

  it('the widget gets the row as it is', () => {
    const battery = batteryBase(35.6, 36, 0.326, true);
    expect(baseWidget({ ...VIEW, battery }).battery).toEqual(battery);
    expect(baseWidget(VIEW).battery).toBeNull();
    expect(baseWidget(null).battery).toBeNull();
  });
});
