import { describe, expect, it } from 'vitest';
import type { EnergyDay } from '../webapi/homey-energy';
import {
  exportAfter,
  exportKey,
  exportRule,
  exportValues,
  spotsFrom,
} from './export-price';

describe('one key and values per quarter (0.4.22)', () => {
  it('names the formula when it is used, else null (the fixed price)', () => {
    const zp = exportRule('{{ [[price]] * 1.1 + 0.02 }}');
    expect(exportKey(zp)).toBe('{{ [[price]] * 1.1 + 0.02 }}');
    expect(exportKey(exportRule('{{[[importPrice]] + 0}}'))).toBeNull();
    expect(exportKey(exportRule(null))).toBeNull();
  });

  it('values each quarter with the formula; an unknown spot gets the fixed price', () => {
    const zp = exportRule('[[price]] * 1.1 + 0.02');
    const v = exportValues(zp, [0.1, null, 0], 0.05)!;
    expect(v[0]).toBeCloseTo(0.13, 6);
    expect(v[1]).toBe(0.05);
    expect(v[2]).toBeCloseTo(0.02, 6);
    // Not used: no values (the caller keeps the fixed price).
    expect(exportValues(exportRule('[[importPrice]]'), [0.1], 0.05)).toBeNull();
    expect(exportValues(zp, null, 0.05)).toBeNull();
  });
});

describe('feed-in after net metering (0.4.21)', () => {
  it('uses a formula on the market price, e.g. Zonneplan 2027', () => {
    const r = exportRule('{{ [[price]] * 1.1 + 0.02 }}');
    expect(r).toMatchObject({ usable: true, note: null });
    expect(exportAfter(r, 0.1, 0.05)).toBeCloseTo(0.13, 6);
    // No market price for that quarter: the fixed price.
    expect(exportAfter(r, null, 0.05)).toBe(0.05);
  });

  it('does not use the net-metering formula of 2026 after the end', () => {
    const r = exportRule('{{[[importPrice]] + 0}}');
    expect(r.usable).toBe(false);
    expect(r.note).toMatch(/inkoopprijs \(saldering\)/);
    expect(exportAfter(r, 0.1, 0.05)).toBe(0.05);
  });

  it('falls back on no formula, one it cannot read, or unknown values', () => {
    expect(exportRule(null)).toMatchObject({ usable: false, note: null });
    expect(exportRule('{{ [[price]] * }}').note).toMatch(/niet lezen/);
    expect(exportRule('{{ [[tax]] + [[price]] }}').note).toMatch(/onbekende/);
  });

  it('finds the market price per quarter, also from hourly prices', () => {
    const t0 = Date.parse('2027-01-01T00:00:00Z');
    const day = {
      slots: [
        { t: t0, lenMs: 3_600_000, spot: 0.08 },
        { t: t0 + 3_600_000, lenMs: 900_000, spot: 0.12 },
      ],
    } as unknown as EnergyDay;
    expect(spotsFrom([day], t0 + 1_800_000, 4)).toEqual([
      0.08,
      0.08,
      0.12,
      null,
    ]);
  });
});

describe('Zonneplan 2027 as Zonneplan states it (0.4.26)', () => {
  it('reads (market price + € 0,0165) + 10 %, the daytime sun bonus', () => {
    const r = exportRule('{{ ([[price]] + 0.0165) * 1.1 }}');
    expect(r).toMatchObject({ usable: true, note: null });
    // Market € 0,10: (0,10 + 0,0165) × 1,1 = € 0,12815 a kWh fed back.
    expect(exportAfter(r, 0.1, 0.02)).toBeCloseTo(0.12815, 6);
    expect(exportKey(r)).toBe('{{ ([[price]] + 0.0165) * 1.1 }}');
  });
});
