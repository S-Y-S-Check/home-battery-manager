import { describe, expect, it } from 'vitest';
import { dayMoments, MOMENTS_MAX, quarterMoment } from './day-moments';
import { costWithoutBattery, measuredCost, type QuarterData } from './evaluate';

/**
 * 0.5.4: yesterday in a few moments (card "Gisteren", tab Plan).
 */

const T0 = 1_766_012_400; // a midnight, epoch s
const Q = 900;

/** A quarter: house and roof (W), the meter (kWh), the battery AC (W). */
function q(
  i: number,
  houseW: number,
  gridKwh: number,
  more: Partial<QuarterData> = {}
): QuarterData {
  return {
    t: T0 + i * Q,
    houseW,
    roofW: 0,
    dcW: 0,
    gridKwh,
    price: 0.25,
    exportPrice: 0.25,
    cellT: null,
    actual: null,
    app: null,
    ...more,
  };
}

/** A day: idle, a charge at night, the house on the battery at 17:00. */
function day(): QuarterData[] {
  const qs: QuarterData[] = [];
  for (let i = 0; i < 96; i++) {
    // The house uses 400 W: 0,1 kWh per quarter; the battery's 37 W.
    let grid = 0.1 + 0.00925;
    let batW = 0;
    let price = 0.27;
    if (i >= 8 && i < 16) {
      // 02:00–04:00 charging 1 600 W from the grid, cheap.
      grid = 0.1 + 0.4;
      batW = 1600;
      price = 0.22;
    } else if (i >= 68 && i < 80) {
      // 17:00–20:00 the battery gives the house all it asks, dear.
      grid = 0;
      batW = -400;
      price = 0.33;
    }
    qs.push(q(i, 400, grid, { batW, price, exportPrice: price }));
  }
  return qs;
}

describe('quarterMoment', () => {
  it('a charge from the grid, the house on the battery, a quiet quarter', () => {
    const c = quarterMoment(q(0, 400, 0.5, { batW: 1600, price: 0.2 }));
    expect(c.kind).toBe('charge');
    expect(c.kwh).toBeCloseTo(0.4, 6);
    expect(c.eur).toBeCloseTo(0.08, 6);
    const g = quarterMoment(q(0, 400, 0, { batW: -400, price: 0.3 }));
    expect(g.kind).toBe('give');
    expect(g.eur).toBeCloseTo(-0.03, 6);
    const idle = quarterMoment(q(0, 400, 0.11, { batW: 0 }));
    expect(idle.kind).toBeNull();
  });

  it('sun stored: the meter feeds in less, from the roof or the panels', () => {
    // Roof 2 000 W, house 400 W: 0,4 kWh would go to the grid; 0,1 does.
    const roof = quarterMoment(
      q(0, 400, -0.1, { roofW: 2000, batW: 1200, exportPrice: 0.2 })
    );
    expect(roof.kind).toBe('sun');
    expect(roof.eur).toBeCloseTo(0.3 * 0.2, 6);
    // DC panels on the battery (no AC charge): the house takes more from
    // the grid, but that is no charge from the grid.
    const dc = quarterMoment(q(0, 800, 0.2, { dcW: 400, batW: 0 }));
    expect(dc.kind).toBe('sun');
  });

  it('without the AC side measured: by the meter alone', () => {
    const c = quarterMoment(q(0, 400, 0.5, { price: 0.2 }));
    expect(c.kind).toBe('charge');
  });
});

describe('dayMoments', () => {
  it('the charge at night and the evening, with their euros', () => {
    const m = dayMoments(day());
    expect(m.map(x => x.kind)).toEqual(['charge', 'give']);
    const [c, g] = m;
    expect(c).toEqual({
      kind: 'charge',
      from: T0 + 8 * Q,
      to: T0 + 16 * Q,
      kwh: 3.2,
      price: 0.22,
      eur: 0.7,
    });
    expect(g!.from).toBe(T0 + 68 * Q);
    expect(g!.to).toBe(T0 + 80 * Q);
    expect(g!.kwh).toBeCloseTo(1.2, 6);
    expect(g!.eur).toBeCloseTo(-0.4, 6);
    expect(g!.price).toBe(0.33);
  });

  it('the moments and the rest add up to the meter minus no battery', () => {
    const qs = day();
    const total = measuredCost(qs) - costWithoutBattery(qs);
    const all = qs.map(quarterMoment).reduce((s, x) => s + x.eur, 0);
    expect(all).toBeCloseTo(total, 9);
    const shown = dayMoments(qs).reduce((s, x) => s + x.eur, 0);
    // The rest: the stand-by of the quiet quarters.
    expect(total - shown).toBeCloseTo(72 * 0.00925 * 0.27, 1);
  });

  it('a short pause inside a stretch keeps it whole, a long one splits it', () => {
    const qs = day();
    // Quiet at 18:00 for half an hour: still one evening.
    qs[72] = q(72, 400, 0.10925, { price: 0.33, exportPrice: 0.33 });
    qs[73] = q(73, 400, 0.10925, { price: 0.33, exportPrice: 0.33 });
    expect(dayMoments(qs).filter(x => x.kind === 'give')).toHaveLength(1);
    // Two hours quiet: two evenings.
    for (let i = 70; i < 78; i++) {
      qs[i] = q(i, 400, 0.10925, { price: 0.33, exportPrice: 0.33 });
    }
    expect(dayMoments(qs).filter(x => x.kind === 'give')).toHaveLength(2);
  });

  it('at most three, the biggest euros, in the command of the day', () => {
    const qs = day();
    // Two more small charges (0,1 kWh) and a sun stretch at noon.
    qs[30] = q(30, 400, 0.2, { batW: 400, price: 0.24, exportPrice: 0.24 });
    qs[40] = q(40, 400, 0.2, { batW: 400, price: 0.24, exportPrice: 0.24 });
    for (let i = 48; i < 52; i++) {
      qs[i] = q(i, 400, -0.2, {
        roofW: 2400,
        batW: 1200,
        price: 0.26,
        exportPrice: 0.26,
      });
    }
    const m = dayMoments(qs);
    expect(m).toHaveLength(MOMENTS_MAX);
    expect(m.map(x => x.kind)).toEqual(['charge', 'sun', 'give']);
    expect(m.map(x => x.from)).toEqual([...m.map(x => x.from)].sort());
  });

  it('nothing to tell: no quarters, or a battery that did not move', () => {
    expect(dayMoments([])).toEqual([]);
    const idle = Array.from({ length: 96 }, (_, i) => q(i, 400, 0.10925));
    expect(dayMoments(idle)).toEqual([]);
  });

  it('quarters out of order and a gap in the measurements', () => {
    const qs = day().reverse();
    expect(dayMoments(qs).map(x => x.kind)).toEqual(['charge', 'give']);
    // A missing hour in the evening splits it (no measurement there).
    const gap = day().filter(x => x.t < T0 + 72 * Q || x.t >= T0 + 78 * Q);
    expect(dayMoments(gap).filter(x => x.kind === 'give')).toHaveLength(2);
  });
});
