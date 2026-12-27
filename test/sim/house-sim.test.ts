import { describe, expect, it } from 'vitest';
import { SimBattery, SimHouse, type SimBatteryOptions } from './house-sim';

/**
 * 0.5.6: the house model with several batteries on one meter. What
 * the batteries do here is a model with assumed numbers (`house-sim.ts`),
 * not a measurement of a real battery.
 */

const battery = (
  id: string,
  over: Partial<SimBatteryOptions> = {}
): SimBattery =>
  new SimBattery({
    id,
    capKwh: 7.2,
    socPct: 60,
    minSocPct: 10,
    maxChargeW: 2400,
    maxDischargeW: 1100,
    etaC: 0.91,
    etaD: 0.91,
    ...over,
  });

describe('one battery', () => {
  it('self-consumption brings the meter to zero inside its range', () => {
    const house = new SimHouse([battery('a')], () => 600);
    house.run(30);
    const r = house.run(600);
    expect(r.meanAbs).toBeLessThan(1);
    expect(house.batteries[0]!.acW).toBeCloseTo(-600, 6);
  });

  it('above its power the rest comes from the grid', () => {
    const house = new SimHouse([battery('a')], () => 1500);
    house.run(30);
    expect(house.run(60).min).toBeCloseTo(400, 6);
  });

  it('charges the sun that is left over, and counts the energy', () => {
    const b = battery('a', { socPct: 50 });
    const house = new SimHouse(
      [b],
      () => 300,
      () => 1300
    );
    house.run(3600);
    // ± 1 000 W for an hour at 91 %: 0.91 kWh of 7.2 kWh = 12.6 points.
    expect(b.socPct).toBeGreaterThan(62);
    expect(b.socPct).toBeLessThan(63);
  });

  it('a power order is followed after the mode lag, not before', async () => {
    const b = battery('a');
    const house = new SimHouse([b], () => 0);
    house.run(10);
    expect((await b.apply({ kind: 'power', watts: 1200 })).ok).toBe(true);
    expect(b.mode()).toBe('self'); // the tile follows at the next step
    house.run(40);
    expect(b.mode()).toBe('homey');
    expect(b.targetPower()).toBe(1200);
    expect(b.acW).toBe(0);
    house.run(10);
    expect(b.acW).toBe(1200);
  });

  it('stops at full and at its lower limit', async () => {
    const b = battery('a', { socPct: 99.9, modeLagS: 0 });
    const house = new SimHouse([b], () => 0);
    await b.apply({ kind: 'power', watts: 2400 });
    house.run(600);
    expect(b.socPct).toBeCloseTo(100, 1);
    expect(b.acW).toBe(0);
    const low = battery('b', { socPct: 10.05, modeLagS: 0 });
    const h2 = new SimHouse([low], () => 0);
    await low.apply({ kind: 'power', watts: -1100 });
    h2.run(600);
    expect(low.socPct).toBeGreaterThan(9.9);
    expect(low.acW).toBe(0);
  });
});

describe('write faults', () => {
  it('lost: no answer and nothing changes', async () => {
    const b = battery('a', { faults: () => 'lost', modeLagS: 0 });
    const house = new SimHouse([b], () => 0);
    expect((await b.apply({ kind: 'power', watts: 800 })).ok).toBe(false);
    house.run(300);
    expect(b.mode()).toBe('self');
    expect(b.acW).toBe(0);
    expect(b.writes).toHaveLength(1);
  });

  it('unanswered: no answer, but the battery does it', async () => {
    const b = battery('a', { faults: () => 'unanswered', modeLagS: 0 });
    const house = new SimHouse([b], () => 0);
    expect((await b.apply({ kind: 'power', watts: 800 })).ok).toBe(false);
    house.run(5);
    expect(b.mode()).toBe('homey');
    expect(b.acW).toBe(800);
  });

  it('late: it lands after the next order', async () => {
    const b = battery('a', {
      faults: n => (n === 1 ? 'late' : 'ok'),
      modeLagS: 0,
      lateS: 90,
    });
    const house = new SimHouse([b], () => 0);
    expect((await b.apply({ kind: 'power', watts: 800 })).ok).toBe(false);
    house.run(10);
    expect((await b.apply({ kind: 'self', mode: 'self' })).ok).toBe(true);
    house.run(10);
    expect(b.mode()).toBe('self');
    house.run(90);
    // The old order arrived after all.
    expect(b.mode()).toBe('homey');
    expect(b.acW).toBe(800);
  });

  it('slow: an answer after 25 s', async () => {
    const b = battery('a', { faults: () => 'slow' });
    expect(await b.apply({ kind: 'power', watts: 0 })).toEqual({
      ok: true,
      ms: 25_000,
    });
  });

  it('away: the app cannot reach it, the battery goes on as it was', async () => {
    const b = battery('a');
    const house = new SimHouse([b], () => 500);
    house.run(30);
    b.setAway(true);
    expect(b.mode()).toBeNull();
    expect((await b.apply({ kind: 'power', watts: 0 })).ok).toBe(false);
    expect(house.run(300).meanAbs).toBeLessThan(1); // still regulating
    expect(b.regulating).toBe(true);
  });
});

describe('two batteries on one meter (a model, not a measurement)', () => {
  it('both on self-consumption: the meter swings 1 000 W or more', () => {
    const house = new SimHouse([battery('a'), battery('b')], () => 600);
    house.run(60);
    const r = house.run(600);
    expect(r.max - r.min).toBeGreaterThanOrEqual(1000);
    expect(r.meanAbs).toBeGreaterThan(300);
  });

  it('with a higher gain the swing reaches the limits of both', () => {
    const house = new SimHouse(
      [battery('a', { selfGain: 1.5 }), battery('b', { selfGain: 1.5 })],
      () => 600
    );
    house.run(120);
    const r = house.run(600);
    // Both at full discharge, then both charging against each other.
    expect(r.min).toBeCloseTo(600 - 2200, 6);
    expect(r.max).toBeGreaterThan(2000);
  });

  it.each([200, 600, 900, 1100])(
    'one regulates and one holds: the meter stays within 50 W at %i W',
    async load => {
      const a = battery('a');
      const b = battery('b');
      const house = new SimHouse([a, b], () => load);
      await b.apply({ kind: 'power', watts: 0 });
      house.run(120); // the hold is followed after 45 s
      expect(b.regulating).toBe(false);
      const r = house.run(1800);
      expect(r.meanAbs).toBeLessThan(50);
      expect(b.acW).toBe(0);
      expect(a.acW).toBeCloseTo(-load, 6);
    }
  );

  it('one regulates and one holds, with sun: the lead charges the surplus', async () => {
    const a = battery('a', { socPct: 40 });
    const b = battery('b', { socPct: 40 });
    const house = new SimHouse(
      [a, b],
      tMs => 400 + 200 * Math.sin(tMs / 60_000),
      () => 1500
    );
    await b.apply({ kind: 'power', watts: 0 });
    house.run(120);
    expect(house.run(1800).meanAbs).toBeLessThan(50);
    expect(a.socPct).toBeGreaterThan(40);
    expect(b.socPct).toBeCloseTo(40, 0);
  });
});

describe('a Master with 2 Slaves: three guesses at what an order means', () => {
  const master = (setpoint: 'total' | 'each' | 'master'): SimBattery =>
    battery('m', {
      modeLagS: 0,
      stack: { devices: 3, slaveLagS: 2, setpoint },
    });

  it.each([
    ['total', 600],
    ['each', 1800],
    ['master', 600],
  ] as const)('%s: +600 W to the Master gives %i W', async (variant, w) => {
    const b = master(variant);
    const house = new SimHouse([b], () => 0);
    await b.apply({ kind: 'power', watts: 600 });
    house.run(30);
    expect(b.acW).toBeCloseTo(w, 6);
  });

  it('the Slaves follow later', async () => {
    const b = master('each');
    const house = new SimHouse([b], () => 0);
    await b.apply({ kind: 'power', watts: 600 });
    house.step(1);
    expect(b.acW).toBeCloseTo(600, 6); // the Master only
    house.run(3);
    expect(b.acW).toBeCloseTo(1800, 6);
  });

  it('0 W stops all of them in every variant', async () => {
    for (const variant of ['total', 'each', 'master'] as const) {
      const b = master(variant);
      const house = new SimHouse([b], () => 0);
      await b.apply({ kind: 'power', watts: 600 });
      house.run(10);
      await b.apply({ kind: 'power', watts: 0 });
      house.run(10);
      expect(b.acW).toBe(0);
    }
  });

  it('in self-consumption the system covers three times one device', () => {
    const b = master('total');
    const house = new SimHouse([b], () => 2500);
    house.run(60);
    expect(house.run(300).meanAbs).toBeLessThan(50);
  });

  it('the capacity is that of three devices', async () => {
    const b = master('each');
    const house = new SimHouse([b], () => 0);
    await b.apply({ kind: 'power', watts: 2400 });
    const before = b.socPct;
    house.run(3600);
    // 7.2 kW × 0.91 for an hour into 21.6 kWh: ± 30 points.
    expect(b.socPct - before).toBeGreaterThan(29);
    expect(b.socPct - before).toBeLessThan(31);
  });
});
