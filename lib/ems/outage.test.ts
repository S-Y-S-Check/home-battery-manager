import { describe, expect, it } from 'vitest';
import { OUTAGE_EXAMPLE_W, outageOf } from './outage';
import { readPlanSettings } from './plan-settings';

describe('how long a reserve lasts when the power fails', () => {
  const { values } = readPlanSettings({ capKwh: 7.2 });
  const hours = (o: ReturnType<typeof outageOf>, pct: number) =>
    (o.capKwh * (pct - o.minPct) * o.hPerKwh) / 100;

  it('counts with what this house always uses, once a night was measured', () => {
    const o = outageOf(values, 190.4);
    expect(o).toMatchObject({ w: 190, own: true, capKwh: 7.2, minPct: 10 });
    // 30 % of 7.2 kWh, down to the lower limit: 1.44 kWh. With 190 W, the loss
    // of the battery and its own use (some 240 W together) about 6 hours.
    expect(hours(o, 30)).toBeGreaterThan(5.5);
    expect(hours(o, 30)).toBeLessThan(6.5);
  });

  it('before that with an example, and says so', () => {
    for (const w of [null, 0, 19]) {
      expect(outageOf(values, w)).toMatchObject({
        w: OUTAGE_EXAMPLE_W,
        own: false,
      });
    }
    expect(outageOf(values, 20)).toMatchObject({ w: 20, own: true });
  });

  it('never promises more than the charge that is there', () => {
    for (const w of [20, 100, 500, 3000]) {
      const { hPerKwh } = outageOf(values, w);
      expect(hPerKwh).toBeLessThan(1000 / w);
      expect(hPerKwh).toBeGreaterThan(0);
    }
  });
});
