import { describe, expect, it } from 'vitest';
import {
  bandOf,
  COLD_DEFAULT_C,
  COLD_DEFAULT_W,
  coldCaps,
  coldDiffers,
  coldLimit,
  coldStretches,
  coldThreshold,
  coldView,
  DEFAULT_THERMAL,
  emptyCold,
  expectedSensor,
  fitRoom,
  fitThermal,
  mergeCold,
  outdoorQuarters,
  parseCold,
  surroundings,
  type ColdLearned,
  type ColdMinute,
  type ColdStretch,
  type ThermalQuarter,
} from './cold';
import { SETTING_DEFS } from './plan-settings';

const AMS = 'Europe/Amsterdam';
const M = { coldC: 10, coldW: 1600, chargeW: 2400 };
// 30-11-2026 23:00 local.
const NIGHT1 = Date.parse('2026-11-30T22:00:00Z') / 1000;
const NIGHT2 = NIGHT1 + 86400;

function minutes(
  n: number,
  o: Partial<ColdMinute> & { from?: number } = {}
): ColdMinute[] {
  const { from = NIGHT1, ...rest } = o;
  return Array.from({ length: n }, (_, i) => ({
    t: from + i * 60,
    w: 2395,
    sp: 2400,
    soc: 45,
    dc: 0,
    sensor: 12,
    ...rest,
  }));
}

function learned(...list: ColdMinute[][]): ColdLearned {
  return list.reduce(
    (l, m) => mergeCold(l, coldStretches(m), M.chargeW, AMS),
    emptyCold()
  );
}

/** The two cold nights as measured, and full power just above 10 °C. */
const COLD_NIGHTS = [
  minutes(24, { w: 1590, sensor: 8.2 }),
  minutes(29, { from: NIGHT2, w: 1592, sensor: 10.2 }),
  minutes(15, { from: NIGHT2 + 3600, sensor: 10.4 }),
  minutes(60, { from: NIGHT2 + 86400, sensor: 12 }),
];

describe('steady stretches of charging', () => {
  it('sees what the battery did not take, and what it did', () => {
    const [cold] = coldStretches(minutes(16, { w: 1590, sensor: 6.4 }));
    // The first three minutes after the setpoint do not count.
    expect(cold).toMatchObject({ min: 13, w: 1590, limited: true, lo: 6.1 });
    expect(coldStretches(minutes(16))).toMatchObject([
      { w: 2395, limited: false },
    ]);
  });

  it('a setpoint that was the limit itself proves nothing (13-12)', () => {
    const l = learned(
      minutes(20, { w: 1587, sp: 1590, sensor: 9.9 }),
      minutes(20, { from: NIGHT2, w: 1587, sp: 1590, sensor: 9.9 })
    );
    expect(l.bands[2]!.lim).toEqual([]);
    expect(l.bands[2]!.fol).toHaveLength(2);
    expect(l.edge).toEqual({ limited: null, full: null });
    expect(coldLimit(8, l, M)).toEqual({ w: 1600, from: 'setting' });
    expect(coldView(l, M, { sensor: true, ambient: true }).bands[2]).toEqual({
      lo: 5,
      hi: 10,
      seen: 'less',
      w: 1587,
      minutes: 34,
      days: 2,
      enough: true,
      useW: 1600,
      from: 'setting',
    });
  });

  it('without a setpoint (Sunpura AI) only what it took counts', () => {
    const [s] = coldStretches(minutes(16, { w: 2397, sp: 0 }));
    expect(s).toMatchObject({ w: 2397, limited: false });
    expect(coldStretches(minutes(16, { sp: null }))[0]!.limited).toBe(false);
  });

  it('leaves out standing still, nearly full, sun, jumps and gaps', () => {
    expect(coldStretches(minutes(16, { w: 0 }))).toEqual([]);
    expect(coldStretches(minutes(16, { soc: 97 }))).toEqual([]);
    expect(coldStretches(minutes(16, { dc: 115 }))).toEqual([]);
    expect(coldStretches(minutes(16, { sensor: null }))).toEqual([]);
    expect(coldStretches(minutes(10))).toEqual([]); // 7 steady minutes
    const jump = minutes(40).map((m, i) => (i < 20 ? { ...m, w: 1590 } : m));
    expect(coldStretches(jump).map(s => [s.w, s.min])).toEqual([
      [1590, 17],
      [2395, 20],
    ]);
    const gap = minutes(20).filter((_, i) => i < 8 || i > 11);
    expect(coldStretches(gap)).toEqual([]);
  });

  it('splits at the edge of a band', () => {
    const m = minutes(30).map((x, i) => ({
      ...x,
      sensor: i < 15 ? 10.2 : 10.4,
    }));
    expect(coldStretches(m).map(s => bandOf(s.lo))).toEqual([2, 3]);
  });
});

describe('what the plan uses per temperature', () => {
  it('nothing learned: the two settings, as before', () => {
    expect(coldLimit(9.9, null, M)).toEqual({ w: 1600, from: 'setting' });
    expect(coldLimit(10, null, M).w).toBe(Infinity);
    expect(coldThreshold(null, M)).toEqual({ c: 10, measured: false });
    expect(coldDiffers(null, M)).toBe(false);
    const def = (id: string) => SETTING_DEFS.find(d => d.id === id)?.def;
    expect([def('coldC'), def('coldW')]).toEqual([
      COLD_DEFAULT_C,
      COLD_DEFAULT_W,
    ]);
  });

  it('learns the step of 30-11 and 01-12', () => {
    const l = learned(...COLD_NIGHTS);
    expect(l.edge).toEqual({ limited: 9.9, full: 10.1 });
    expect(coldThreshold(l, M)).toEqual({ c: 10, measured: true });
    expect(coldLimit(7.5, l, M)).toEqual({ w: 1590, from: 'measured' });
    expect(coldLimit(12, l, M)).toEqual({ w: Infinity, from: 'measured' });
    // Colder was not measured: what the next warmer band took.
    expect(coldLimit(-3, l, M)).toEqual({ w: 1590, from: 'warmer' });
    // 10 W apart: the comparison per day does not need it.
    expect(coldDiffers(l, M)).toBe(false);
  });

  it('one short stretch is not enough', () => {
    const l = learned(minutes(16, { w: 900, sensor: 2 }));
    expect(coldLimit(2, l, M)).toEqual({ w: 1600, from: 'setting' });
    expect(
      coldView(l, M, { sensor: true, ambient: true }).bands[1]
    ).toMatchObject({
      seen: 'limit',
      w: 900,
      minutes: 13,
      days: 1,
      enough: false,
      useW: 1600,
    });
  });

  it('a slower band below 0 °C is learned and changes the comparison', () => {
    const l = learned(
      ...COLD_NIGHTS,
      minutes(16, { from: NIGHT2 + 2 * 86400, w: 800, sensor: -2 }),
      minutes(16, { from: NIGHT2 + 3 * 86400, w: 810, sensor: -4 })
    );
    expect(coldLimit(-3, l, M)).toEqual({ w: 810, from: 'measured' });
    expect(coldLimit(3, l, M).w).toBe(1590);
    expect(coldDiffers(l, M)).toBe(true);
  });

  it('the settings win when the user changed them', () => {
    const l = learned(...COLD_NIGHTS);
    expect(coldLimit(7, l, { ...M, coldW: 1200 })).toEqual({
      w: 1200,
      from: 'setting',
    });
    expect(coldLimit(7, l, { ...M, coldC: 5 }).w).toBe(Infinity);
    expect(coldLimit(4, l, { ...M, coldC: 5 }).w).toBe(1590);
    expect(coldThreshold(l, { ...M, coldC: 5 }).c).toBe(5);
  });

  it('keeps a few samples per band and reads them back', () => {
    let l = emptyCold();
    const s = (t: number): ColdStretch => ({
      t,
      min: 10,
      w: 1590,
      limited: true,
      lo: 7,
      hi: 7,
    });
    for (let i = 0; i < 30; i++) {
      l = mergeCold(l, [s(NIGHT1 + i * 86400)], 2400, AMS);
    }
    expect(l.bands[2]!.lim).toHaveLength(12);
    expect(parseCold(JSON.stringify(l))).toEqual(l);
    expect(parseCold(null)).toBeNull();
    expect(parseCold('{"v":2}')).toBeNull();
    expect(parseCold('broken')).toBeNull();
  });
});

describe('the temperature per 15 min', () => {
  /** Five to fourteen days: charging at night, a shed that follows outdoors. */
  function history(days: number): ThermalQuarter[] {
    const out: ThermalQuarter[] = [];
    let room = 6;
    let battery = 10;
    let last = 0;
    for (let i = 0; i < days * 96; i++) {
      const h = (i % 96) / 4;
      const outdoor = 5 + 4 * Math.sin((h - 9) / 3.8) + 2 * Math.sin(i / 150);
      const kw = h >= 3 && h < 5.5 ? 2.2 : h >= 17 && h < 22 ? -0.6 : 0;
      room += (1 - Math.exp(-0.25 / 16)) * (outdoor + 0.3 - room);
      const p = (kw + last) / 2;
      last = kw;
      battery +=
        (1 - Math.exp(-0.25 / 0.75)) *
        (room + 3.8 + (p > 0 ? 2.3 * p : -1.8 * p) - battery);
      const noise = 0.2 * Math.sin(i * 12.9898);
      out.push({
        t: NIGHT1 + i * 900,
        battery: battery + noise,
        ambient: room,
        outdoor,
        kw,
      });
    }
    return out;
  }

  it('finds the numbers a series was made with', () => {
    const q = history(10);
    const f = fitThermal(q)!;
    expect(f.tauH).toBe(0.75);
    expect(f.offC).toBeCloseTo(3.8, 0);
    expect(f.chC).toBeGreaterThan(2.1);
    expect(f.chC).toBeLessThan(2.5);
    expect(f.disC).toBeGreaterThan(1.6);
    expect(f.disC).toBeLessThan(2);
    expect(f.rmse).toBeLessThan(0.25);
    const r = fitRoom(q)!;
    expect(r.tauH).toBe(16);
    expect(r.offC).toBeCloseTo(0.3, 1);
  });

  it('says nothing on too little or odd history', () => {
    expect(fitThermal(history(4))).toBeNull();
    expect(fitRoom(history(4))).toBeNull();
    const odd = history(8).map((q, i) => ({ ...q, battery: (i * 37) % 23 }));
    expect(fitThermal(odd)).toBeNull();
    const heated = history(8).map(q => ({ ...q, ambient: null }));
    expect(fitThermal(heated)).toBeNull();
  });

  it('reads the hourly forecast between the hours', () => {
    const t = NIGHT1 * 1000;
    const hours = [0, 1, 2].map(i => ({ t: t + i * 3_600_000, temp: 4 - i }));
    expect(outdoorQuarters(hours, t + 60_000, 10)).toEqual([
      4, 3.75, 3.5, 3.25, 3, 2.75, 2.5, 2.25, 2, 2,
    ]);
    expect(outdoorQuarters([], t, 2)).toEqual([null, null]);
  });

  it('lets the room follow the forecast only when that was measured', () => {
    const s = {
      sensorC: 9.9,
      ambientC: 6.4,
      outdoorC: 5,
      outdoor: Array<number>(96).fill(0),
    };
    const flat = surroundings(s, null, 96)!;
    expect(flat.around[95]).toBe(6.4);
    expect(flat.fit).toBe(DEFAULT_THERMAL);
    const l = {
      ...emptyCold(),
      room: { tauH: 16, offC: 0.3, rmse: 0.3, n: 900 },
    };
    const cooling = surroundings(s, l, 96)!.around;
    // 24 h with 0 °C outside (first corrected by the sensor: 5 °C).
    expect(cooling[0]).toBe(6.4);
    expect(cooling[95]).toBeGreaterThan(1.5);
    expect(cooling[95]).toBeLessThan(3);
  });

  it('without a sensor in the room: only what was learned outdoors', () => {
    const s = {
      sensorC: 20, // a battery indoors
      ambientC: null,
      outdoorC: null,
      outdoor: Array<number>(8).fill(0),
    };
    expect(surroundings(s, null, 8)).toBeNull();
    const thermal = { ...DEFAULT_THERMAL, via: 'outdoor' as const, n: 900 };
    expect(surroundings(s, { ...emptyCold(), thermal }, 8)?.fit).toBe(thermal);
    expect(surroundings({ ...s, sensorC: null }, null, 8)).toBeNull();
    // The room's sensor is gone, the numbers were learned with it: no guess.
    const room = { ...emptyCold(), thermal: { ...thermal, via: 'ambient' } };
    expect(surroundings(s, room as ColdLearned, 8)).toBeNull();
  });

  it('at rest it stays; charging warms it, in a cold shed not enough', () => {
    const around = (c: number) => Array<number>(12).fill(c);
    const rest = expectedSensor(9.9, around(6.4), [], DEFAULT_THERMAL);
    expect(Math.min(...rest)).toBe(9.9);
    expect(Math.max(...rest)).toBeLessThan(10.25);
    const kw = [1.6, 1.6, ...Array<number>(10).fill(2.4)];
    const warm = expectedSensor(9.9, around(6.4), kw, DEFAULT_THERMAL);
    expect(warm[0]).toBe(9.9);
    expect(warm[2]).toBeGreaterThan(10.8);
    const slow = Array<number>(12).fill(1.6);
    const cold = expectedSensor(5.8, around(2), slow, DEFAULT_THERMAL);
    expect(Math.max(...cold)).toBeLessThan(10.3);
  });
});

describe('the caps per 15 min', () => {
  it('the sun on the battery uses the same cells', () => {
    expect(
      coldCaps([9, 9, 12], [0, 0, 0], [0, 500, 0], null, M, 0.95 / 0.91)
    ).toEqual([1600, 1078, Infinity]);
    expect(coldCaps([9], [0], [3000], null, M, 1)).toEqual([0]);
  });

  it('a predicted quarter of charging needs half a degree more', () => {
    const sensor = [10.4, 10.4, 10.4, 10.9];
    expect(coldCaps(sensor, [0, 0, 1.6, 2.4], [], null, M, 1)).toEqual([
      Infinity,
      Infinity,
      1600,
      Infinity,
    ]);
  });

  it('no cap when the battery charges slower than the limit anyway', () => {
    expect(coldCaps([5], [0], [0], null, { ...M, chargeW: 1200 }, 1)).toEqual([
      Infinity,
    ]);
  });
});

describe('the card bij Instellen, Accu', () => {
  it('shows per band what was measured and what the plan uses', () => {
    const l = { ...learned(...COLD_NIGHTS), at: 1, busy: false };
    const v = coldView(l, M, { sensor: true, ambient: true });
    expect(v.bands.map(b => [b.seen, b.w, b.useW, b.from])).toEqual([
      ['none', null, 1590, 'warmer'],
      ['none', null, 1590, 'warmer'],
      ['limit', 1590, 1590, 'measured'],
      ['full', 2395, null, 'measured'],
      ['none', null, null, 'setting'],
    ]);
    expect(v.bands[2]).toMatchObject({ minutes: 47, days: 2, enough: true });
    expect(v.warm).toEqual({
      offC: 3.8,
      upC: 5.5,
      slowBelowC: 3,
      slowUpC: 3.7,
      sensorC: 0.3,
      via: 'ambient',
      measured: false,
    });
    // 0.4.29: the page shows the sum, and it must come out.
    const w = v.warm!;
    expect(Math.round(v.threshold.c + w.sensorC - w.offC - w.slowUpC)).toBe(
      w.slowBelowC
    );
  });

  it('without sensors it says so', () => {
    const v = coldView(null, M, { sensor: false, ambient: false });
    expect(v).toMatchObject({ sensor: false, busy: true, warm: null });
    expect(v.bands.every(b => b.seen === 'none')).toBe(true);
  });
});
