import { describe, expect, it } from 'vitest';
import {
  capsAtSoc,
  cellLimits,
  coldCheck,
  coldMapView,
  coldModel,
  coldView,
  COLD_MARGIN_W,
  emptyCold,
  limitsNothing,
  mapBattery,
  mapChargeW,
  ownColdW,
  type ColdManual,
} from './cold';

/** 0.5.5: the cold from Sunpura's table, in `cold.ts`. */

const M: ColdManual = {
  coldC: 10,
  coldW: 1600,
  chargeW: 2400,
  capKwh: 7.2,
  etaC: 0.91,
  etaD: 0.91,
  dischargeW: 800,
};

describe('what the battery takes from the socket', () => {
  it('owner, 16-12: ± 1 580 W at ± 7 °C in the cells', () => {
    const { w, by } = mapChargeW(7, 50, M);
    expect(by).toBe('cold');
    expect(w).toBe(1582); // 1 440 W at the cells / 91 %
    expect(Math.abs(w - 1580) / 1580).toBeLessThan(0.01);
  });

  it('warm or nearly empty: the inverter is the limit', () => {
    expect(mapChargeW(15, 37, M)).toEqual({ w: 2400, by: 'inverter' });
    expect(mapChargeW(7, 15, M)).toEqual({ w: 2400, by: 'inverter' });
    // 10–15 °C, nearly full: 2 374 W, within 50 W of 2 400: no limit.
    expect(2400 - Math.round(2160 / 0.91)).toBeLessThan(COLD_MARGIN_W);
    expect(mapChargeW(12, 85, M)).toEqual({ w: 2400, by: 'inverter' });
  });

  it('colder than the table goes: nothing (the safe side)', () => {
    expect(mapChargeW(-22, 50, M)).toEqual({ w: 0, by: 'cold' });
  });

  it('the settings only as an own lower limit', () => {
    expect(ownColdW(5, M)).toBe(Infinity); // the defaults: no limit
    expect(ownColdW(5, { ...M, coldW: 1200 })).toBe(1200);
    expect(ownColdW(11, { ...M, coldW: 1200 })).toBe(Infinity);
    expect(ownColdW(11, { ...M, coldC: 12 })).toBe(1600);
    expect(mapChargeW(7, 50, { ...M, coldW: 1200 })).toEqual({
      w: 1200,
      by: 'own',
    });
    // Higher than the table: the lowest wins.
    expect(mapChargeW(7, 50, { ...M, coldW: 2000 }).w).toBe(1582);
  });

  it('the battery from the settings, else the planner’s defaults', () => {
    expect(mapBattery(M)).toEqual({
      packs: 3,
      etaC: 0.91,
      etaD: 0.91,
      chargeW: 2400,
      dischargeW: 800,
    });
    expect(mapBattery({ coldC: 10, coldW: 1600, chargeW: 2400 }).packs).toBe(3);
    expect(mapBattery({ ...M, capKwh: 4.8 }).packs).toBe(2);
  });
});

describe('the limits per quarter for the planner', () => {
  const bat = mapBattery(M);

  it('per quarter the list of the cell temperature, null when free', () => {
    const sensor = [7.3, 12.3, 15.3, 25.3];
    const l = cellLimits(sensor, [], [0, 0, 0, 0], M, bat, 1);
    expect(l.cell).toEqual([7, 12, 15, 25]);
    expect(l.chg[0]).toEqual([
      3600, 3600, 2160, 1440, 1440, 1440, 1440, 1440, 1440, 1440,
    ]);
    expect(l.chg.slice(1)).toEqual([null, null, null]);
    expect(l.dis).toEqual([null, null, null, null]); // 3 packs: never
    expect(l.own).toEqual([Infinity, Infinity, Infinity, Infinity]);
    expect(limitsNothing(l)).toBe(false);
    expect(limitsNothing({ ...l, chg: [null, null, null, null] })).toBe(true);
  });

  it('charging warms the sensor later: half a degree less', () => {
    const l = cellLimits([10.6, 10.6], [1.5, 1.5], [0, 0], M, bat, 1);
    expect(l.cell).toEqual([10.3, 9.8]);
    expect(l.chg[1]).not.toBeNull();
  });

  it('one pack: the cold holds discharging back too', () => {
    const one = mapBattery({ ...M, capKwh: 2.4, dischargeW: 1200 });
    const l = cellLimits([-1.7], [], [0], M, one, 1);
    expect(l.dis[0]).toEqual(Array(10).fill(1200));
  });

  it('the own limit, less the sun straight on the battery', () => {
    const own = { ...M, coldW: 1200 };
    const l = cellLimits([5.3, 5.3], [], [0, 400], own, bat, 0.9);
    expect(l.own).toEqual([1200, 840]);
  });

  it('per quarter at the charge of the plan', () => {
    const l = cellLimits([7.3, 7.3, 7.3], [], [0, 0, 0], M, bat, 1);
    expect(capsAtSoc(l, [15, 25, 50], [0, 0, 0], bat, 1)).toEqual([
      Infinity, // 0,5C: more than the inverter
      Infinity, // 0,3C: 2 374 W, within 50 W
      1582,
    ]);
    expect(capsAtSoc(l, [50, 50, 50], [0, 0, 1000], bat, 0.9)).toEqual([
      1582, 1582, 682,
    ]);
  });
});

describe('the app’s own measurements as a check', () => {
  it('✓ within 15 %, else it differs; nothing to compare: null', () => {
    const l = emptyCold();
    l.bands[1]!.lim = [[900, 60, '2026-12-03']];
    l.bands[2]!.lim = [[1590, 60, '2026-12-01']];
    l.bands[3]!.fol = [[2400, 60, '2026-12-01']];
    l.bands[4]!.fol = [[1200, 60, '2026-12-01']]; // less was asked
    const v = coldView(l, M, { sensor: true, ambient: true });
    expect(coldCheck(v.bands, M)).toEqual([null, false, true, true, null]);
    // 1 590 W measured against 1 582 W: well within.
    expect(coldCheck(v.bands, M)[2]).toBe(true);
  });

  it('the view for the card', () => {
    const v = coldMapView(M, [], {
      at: 0,
      cellC: 15,
      socPct: 37,
      low: { cellC: 8, hm: '05:00', i: 20, socPct: 60 },
    });
    expect(v).toEqual({
      packs: 3,
      capKwh: 7.2,
      etaCPct: 91,
      now: { cellC: 15, socPct: 37, w: 2400, by: 'inverter' },
      low: {
        cellC: 8,
        hm: '05:00',
        i: 20,
        socPct: 60,
        w: 1582,
        by: 'cold',
      },
      disFree: true,
      own: false,
      check: [],
    });
    expect(coldMapView(M, [], null)).toMatchObject({ now: null, low: null });
    // One pack at 1 200 W: 0,5C below 0 °C gives 1 092 W at the socket.
    expect(
      coldMapView({ ...M, capKwh: 2.4, dischargeW: 1200 }, [], null).disFree
    ).toBe(false);
    expect(coldMapView({ ...M, capKwh: 2.4 }, [], null).disFree).toBe(true);
  });
});

describe('0.5.5 (review): the table for the comparison per day', () => {
  it('per 10 % of charge at the cells; null when it never holds back', () => {
    const c = coldModel({ ...M, capKwh: 7.2, etaC: 0.91 });
    // 5–10 °C: 0,5C below 20 %, 0,3C to 30 %, then 0,2C (3 packs).
    expect(c.cells(7)).toEqual([3600, 3600, 2160, ...Array(7).fill(1440)]);
    expect(c.cells(9.9)).toBe(c.cells(5)); // one list per row of 5 °C
    expect(c.cells(-0.1)).toEqual(c.cells(-5));
    expect(c.cells(20)).toBeNull();
    // Outside the table: nothing (the safe side).
    expect(c.cells(-25)).toEqual(Array(10).fill(0));
    // The defaults of group Kou are no own limit.
    expect(c.own(-3)).toBe(Infinity);
    const own = coldModel({ ...M, coldC: 8, coldW: 1000 });
    expect(own.own(7.9)).toBe(1000);
    expect(own.own(8)).toBe(Infinity);
  });
});
