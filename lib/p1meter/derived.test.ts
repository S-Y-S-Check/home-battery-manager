import { describe, expect, it } from 'vitest';
import sample from '../../test/fixtures/p1meter-smeter.json';
import {
  extraCapabilitiesToAdd,
  extraCapabilityValues,
  initialTariffState,
  nextTariff,
  nextToday,
  P1_DEFAULT_PHASE_CAPACITY_A,
  P1_EXTRA_CAPABILITIES,
  P1_REWRITE_AFTER_MS,
  P1WriteFilter,
  parsePhaseCapacity,
  parseTodayStart,
  phaseInUse,
  phaseLoadPct,
  type P1ExtraInput,
  type P1TariffState,
} from './derived';
import { emptyCounters, parseP1Frame, type P1Counters } from './reading';

function frameOf(status: Record<string, unknown> = {}) {
  const copy = JSON.parse(JSON.stringify(sample)) as {
    device: { status: Record<string, unknown> };
  };
  Object.assign(copy.device.status, status);
  const result = parseP1Frame(copy);
  if (!result.ok) throw new Error(`fixture does not parse: ${result.reason}`);
  return result.frame;
}

function counters(values: Partial<P1Counters>): P1Counters {
  return { ...emptyCounters(), ...values };
}

const DAY = '2026-12-17';

describe('parsePhaseCapacity and phaseLoadPct', () => {
  it('reads the setting, with 25 A for a missing or impossible value', () => {
    expect(parsePhaseCapacity(40)).toBe(40);
    expect(parsePhaseCapacity(' 35 ')).toBe(35);
    for (const value of [undefined, null, '', 'x', 0, -25, 251, NaN, {}]) {
      expect(parsePhaseCapacity(value)).toBe(P1_DEFAULT_PHASE_CAPACITY_A);
    }
  });

  it('gives the current against the capacity in whole percents', () => {
    expect(phaseLoadPct(1, 25)).toBe(4);
    expect(phaseLoadPct(25, 25)).toBe(100);
    expect(phaseLoadPct(30, 25)).toBe(120);
    expect(phaseLoadPct(-10, 40)).toBe(25);
    expect(phaseLoadPct(0, 25)).toBe(0);
    expect(phaseLoadPct(null, 25)).toBeNull();
    expect(phaseLoadPct(5, 0)).toBeNull();
  });
});

describe('nextTariff', () => {
  const at = (t1: number, t2: number, e1 = 0, e2 = 0): P1Counters =>
    counters({
      consumedT1: t1,
      consumedT2: t2,
      producedT1: e1,
      producedT2: e2,
    });

  it('restores the shown tariff after a restart, only 1 or 2', () => {
    expect(initialTariffState(2)).toEqual({ last: null, tariff: 2 });
    for (const value of [null, undefined, 0, 3, '1', 1.5]) {
      expect(initialTariffState(value).tariff).toBeNull();
    }
  });

  it('follows the tariff counter that rises, for import and for export', () => {
    let s: P1TariffState = initialTariffState(null);
    s = nextTariff(s, at(100, 200));
    expect(s.tariff).toBeNull();
    s = nextTariff(s, at(100.001, 200));
    expect(s.tariff).toBe(1);
    s = nextTariff(s, at(100.001, 200.002));
    expect(s.tariff).toBe(2);
    // Export on tariff 1 (solar on a weekend morning).
    s = nextTariff(s, at(100.001, 200.002, 0.003));
    expect(s.tariff).toBe(1);
  });

  it('keeps the tariff while nothing flows', () => {
    let s = nextTariff(initialTariffState(2), at(100, 200));
    for (let i = 0; i < 10; i++) s = nextTariff(s, at(100, 200));
    expect(s.tariff).toBe(2);
  });

  it('keeps the last tariff when both rise between two frames (the switch)', () => {
    let s = nextTariff(initialTariffState(1), at(100, 200));
    s = nextTariff(s, at(100.002, 200.001));
    expect(s.tariff).toBe(1);
    s = nextTariff(s, at(100.002, 200.004));
    expect(s.tariff).toBe(2);
    // Unknown before: the larger rise decides.
    let u = nextTariff(initialTariffState(null), at(100, 200));
    u = nextTariff(u, at(100.001, 200.005));
    expect(u.tariff).toBe(2);
  });

  it('sees small steps that add up past the rounding limit', () => {
    let s = nextTariff(initialTariffState(null), at(100, 200));
    s = nextTariff(s, at(100.0004, 200));
    expect(s.tariff).toBeNull();
    s = nextTariff(s, at(100.0008, 200));
    expect(s.tariff).toBe(1);
  });

  it('only resets the comparison when a counter goes down (replaced meter)', () => {
    let s = nextTariff(initialTariffState(2), at(100, 200));
    s = nextTariff(s, at(5, 7));
    expect(s).toEqual({ last: { t1: 5, t2: 7 }, tariff: 2 });
    s = nextTariff(s, at(5.001, 7));
    expect(s.tariff).toBe(1);
  });

  it('ignores a frame without the tariff counters', () => {
    const s = nextTariff(initialTariffState(1), at(100, 200));
    expect(nextTariff(s, counters({ consumed: 5 }))).toBe(s);
    expect(
      nextTariff(s, counters({ consumedT1: 100.5, consumedT2: null }))
    ).toBe(s);
  });
});

describe('nextToday', () => {
  const c = (consumed: number | null, returned: number | null) =>
    counters({ consumed, returned });

  it('starts at the first frame of the day and counts from there', () => {
    const first = nextToday(null, c(26867.448, 4500.719), DAY);
    expect(first).toEqual({
      start: { day: DAY, consumed: 26867.448, returned: 4500.719 },
      changed: true,
      importKWh: 0,
      exportKWh: 0,
    });
    const later = nextToday(first.start, c(26867.748, 4501.953), DAY);
    // Rounded to the counters' three decimals: no 0.30000000000000004.
    expect(later).toEqual({
      start: first.start,
      changed: false,
      importKWh: 0.3,
      exportKWh: 1.234,
    });
  });

  it('starts again at the first frame of the next day', () => {
    const start = { day: DAY, consumed: 100, returned: 10 };
    const next = nextToday(start, c(112, 10.5), '2026-12-18');
    expect(next.start).toEqual({
      day: '2026-12-18',
      consumed: 112,
      returned: 10.5,
    });
    expect(next.changed).toBe(true);
    expect(next.importKWh).toBe(0);
  });

  it('continues after a restart on the same day (stored start)', () => {
    const stored = parseTodayStart({ day: DAY, consumed: 100, returned: 10 });
    const r = nextToday(stored, c(103.5, 10), DAY);
    expect(r.changed).toBe(false);
    expect(r.importKWh).toBe(3.5);
    expect(r.exportKWh).toBe(0);
  });

  it('starts afresh when a counter goes down (replaced or reset meter)', () => {
    const start = { day: DAY, consumed: 100, returned: 10 };
    const r = nextToday(start, c(2, 10.2), DAY);
    expect(r.importKWh).toBe(0);
    expect(r.exportKWh).toBe(0.2);
    expect(r.changed).toBe(true);
    expect(r.start).toEqual({ day: DAY, consumed: 2, returned: 10 });
    // A drop within the rounding is not a reset.
    expect(nextToday(start, c(99.9999, 10), DAY).changed).toBe(false);
  });

  it('gives nothing for a counter the meter does not send, and picks it up later', () => {
    const first = nextToday(null, c(null, 10), DAY);
    expect(first.importKWh).toBeNull();
    expect(first.exportKWh).toBe(0);
    const later = nextToday(first.start, c(50, 10.1), DAY);
    expect(later.importKWh).toBe(0);
    expect(later.changed).toBe(true);
    expect(later.start.consumed).toBe(50);
    expect(nextToday(later.start, c(50.25, 10.1), DAY).importKWh).toBe(0.25);
  });

  it('reads only a well-formed stored start', () => {
    expect(parseTodayStart({ day: DAY, consumed: 1, returned: null })).toEqual({
      day: DAY,
      consumed: 1,
      returned: null,
    });
    expect(parseTodayStart({ day: DAY, consumed: -1, returned: 'x' })).toEqual({
      day: DAY,
      consumed: null,
      returned: null,
    });
    for (const raw of [null, undefined, 'x', [], {}, { day: '17-12-2026' }]) {
      expect(parseTodayStart(raw)).toBeNull();
    }
  });
});

describe('extra capabilities', () => {
  function input(
    frame: ReturnType<typeof frameOf>,
    more: Partial<P1ExtraInput> = {}
  ): P1ExtraInput {
    return {
      reading: frame.reading,
      details: frame.details,
      tariff: null,
      today: { importKWh: null, exportKWh: null },
      capacityA: 25,
      ...more,
    };
  }

  it('adds only what this single-phase meter really supplies', () => {
    // Recorded answer: L1 3 W / 1 A, L2 and L3 0, voltage 0 (not sent).
    expect(extraCapabilitiesToAdd(input(frameOf()), () => false)).toEqual([
      'measure_current.l1',
      'p1_phase_load.l1',
    ]);
  });

  it('adds voltage once it is not 0, and the tariff and today once known', () => {
    const add = extraCapabilitiesToAdd(
      input(frameOf({ la_voltage: 231 }), {
        tariff: 2,
        today: { importKWh: 1.2, exportKWh: 0 },
      }),
      () => false
    );
    expect(add).toEqual([
      'measure_current.l1',
      'measure_voltage.l1',
      'p1_phase_load.l1',
      'p1_tariff',
      'p1_energy_today.import',
      'p1_energy_today.export',
    ]);
  });

  it('adds a phase as soon as it reports power or current, and keeps it', () => {
    const f = frameOf({ lb_power: 0, lb_current: 2, lc_power: 0 });
    expect(phaseInUse(f.reading, f.details, 1, false)).toBe(true);
    expect(phaseInUse(f.reading, f.details, 2, false)).toBe(false);
    // L3 at 0 W and 0 A, but the device already shows its power: in use.
    expect(phaseInUse(f.reading, f.details, 2, true)).toBe(true);
    expect(
      extraCapabilitiesToAdd(
        input(f),
        id => id === 'measure_power.l3' || id === 'measure_current.l1'
      )
    ).toEqual([
      'measure_current.l2',
      'measure_current.l3',
      'p1_phase_load.l1',
      'p1_phase_load.l2',
      'p1_phase_load.l3',
    ]);
  });

  it('adds no current for a meter that sends none', () => {
    const f = frameOf({
      la_current: undefined,
      lb_current: undefined,
      lc_current: undefined,
    });
    expect(extraCapabilitiesToAdd(input(f), () => false)).toEqual([]);
  });

  it('adds nothing twice', () => {
    expect(
      extraCapabilitiesToAdd(
        input(frameOf({ la_voltage: 230 }), {
          tariff: 1,
          today: { importKWh: 0, exportKWh: 0 },
        }),
        () => true
      )
    ).toEqual([]);
  });

  it('gives every value it has; the device skips the ids it lacks', () => {
    expect(
      extraCapabilityValues(
        input(frameOf({ la_current: 12, la_voltage: 229.8 }), {
          tariff: 1,
          today: { importKWh: 3.25, exportKWh: 0.5 },
          capacityA: 40,
        })
      )
    ).toEqual([
      { id: 'measure_current.l1', value: 12 },
      { id: 'measure_current.l2', value: 0 },
      { id: 'measure_current.l3', value: 0 },
      { id: 'measure_voltage.l1', value: 229.8 },
      { id: 'p1_phase_load.l1', value: 30 },
      { id: 'p1_phase_load.l2', value: 0 },
      { id: 'p1_phase_load.l3', value: 0 },
      { id: 'p1_tariff', value: 1 },
      { id: 'p1_energy_today.import', value: 3.25 },
      { id: 'p1_energy_today.export', value: 0.5 },
    ]);
  });

  it('lists every extra capability once', () => {
    expect(new Set(P1_EXTRA_CAPABILITIES).size).toBe(
      P1_EXTRA_CAPABILITIES.length
    );
  });
});

describe('P1WriteFilter', () => {
  it('writes a change at once and the same value again after about 10 s', () => {
    const f = new P1WriteFilter();
    const t = 1_000_000;
    expect(f.shouldWrite('measure_power', 3, t)).toBe(true);
    expect(f.shouldWrite('measure_power', 3, t + 1_000)).toBe(false);
    expect(f.shouldWrite('measure_power', 4, t + 2_000)).toBe(true);
    expect(f.shouldWrite('measure_power', 4, t + 2_000 + 8_999)).toBe(false);
    expect(
      f.shouldWrite('measure_power', 4, t + 2_000 + P1_REWRITE_AFTER_MS)
    ).toBe(true);
    // Each capability on its own.
    expect(f.shouldWrite('meter_power.consumed', 4, t + 3_000)).toBe(true);
  });

  it('writes every value at the old pace of one read per 10 s', () => {
    const f = new P1WriteFilter();
    for (let i = 0; i < 10; i++) {
      expect(f.shouldWrite('meter_power.consumed', 100, i * 10_000)).toBe(true);
    }
  });

  it('writes again at the next reading after forget or clear', () => {
    const f = new P1WriteFilter();
    f.shouldWrite('a', 1, 0);
    f.shouldWrite('b', 1, 0);
    f.forget('a');
    expect(f.shouldWrite('a', 1, 1_000)).toBe(true);
    expect(f.shouldWrite('b', 1, 1_000)).toBe(false);
    f.clear();
    expect(f.shouldWrite('b', 1, 2_000)).toBe(true);
  });
});
