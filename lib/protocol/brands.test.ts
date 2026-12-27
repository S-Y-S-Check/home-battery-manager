import { describe, expect, it } from 'vitest';
import type { BrandId } from '../types';
import {
  BRAND_LABELS,
  brandNamed,
  BRAND_PROFILES,
  DEFAULT_MAX_POWER_W,
  getBrandMaxPowerW,
  getBrandProfile,
  scheduleModeCustom,
  slotField6,
} from './brands';

describe('BRAND_PROFILES', () => {
  it('matches the confirmed thresholds for lunergy', () => {
    expect(BRAND_PROFILES.lunergy).toEqual({
      socZeroRejectDuringActiveW: 50,
      socMaxRatePctPerMin: 5.0,
      holdLastValueSeconds: 120,
    });
  });

  it.each<BrandId>([
    'sunpura',
    'voltdeer',
    'aeg',
    'aferiy',
    'accumate',
    'jet',
    'oscal',
    'fossibot',
    'tsun',
  ])('matches the permissive thresholds for %s', brand => {
    expect(BRAND_PROFILES[brand]).toEqual({
      socZeroRejectDuringActiveW: 200,
      socMaxRatePctPerMin: 10.0,
      holdLastValueSeconds: 120,
    });
  });

  it('matches the conservative default thresholds for other', () => {
    expect(BRAND_PROFILES.other).toEqual({
      socZeroRejectDuringActiveW: 100,
      socMaxRatePctPerMin: 8.0,
      holdLastValueSeconds: 120,
    });
  });
});

describe('BRAND_LABELS', () => {
  it('has a display name for every brand', () => {
    expect(BRAND_LABELS).toEqual({
      lunergy: 'Lunergy',
      sunpura: 'Sunpura',
      voltdeer: 'Voltdeer',
      aeg: 'AEG',
      aferiy: 'AFERIY',
      accumate: 'AccuMate',
      jet: 'JET',
      oscal: 'Oscal',
      fossibot: 'Fossibot',
      tsun: 'TSUN',
      other: 'Other',
    });
  });
});

describe('getBrandProfile', () => {
  it('returns the matching profile for a known brand', () => {
    expect(getBrandProfile('jet')).toBe(BRAND_PROFILES.jet);
  });

  it('falls back to the other profile for an unknown brand', () => {
    expect(getBrandProfile('made-up' as BrandId)).toBe(BRAND_PROFILES.other);
  });
});

describe('getBrandMaxPowerW', () => {
  it('gives TSUN the measured 2500W ceiling', () => {
    expect(getBrandMaxPowerW('tsun')).toBe(2500);
  });

  it.each<BrandId>([
    'lunergy',
    'sunpura',
    'voltdeer',
    'aeg',
    'aferiy',
    'accumate',
    'jet',
    'oscal',
    'fossibot',
    'other',
  ])('keeps %s at the 2400W platform default', brand => {
    expect(getBrandMaxPowerW(brand)).toBe(DEFAULT_MAX_POWER_W);
  });

  it('falls back to the default for an unknown brand', () => {
    expect(getBrandMaxPowerW('made-up' as BrandId)).toBe(DEFAULT_MAX_POWER_W);
  });
});

describe('scheduleModeCustom', () => {
  it('returns 3 for aeg', () => {
    expect(scheduleModeCustom('aeg')).toBe('3');
  });

  it.each<BrandId>(['lunergy', 'sunpura', 'jet', 'other'])(
    'returns 6 for %s',
    brand => {
      expect(scheduleModeCustom(brand)).toBe('6');
    }
  );

  // 0.7.1: the maker of Sunpura uses 3 for every mode; nobody else was asked.
  it.each(Object.keys(BRAND_LABELS) as BrandId[])(
    'the choice “as the manufacturer (3)” changes a Sunpura only: %s',
    brand => {
      expect(scheduleModeCustom(brand, '6')).toBe(scheduleModeCustom(brand));
      expect(scheduleModeCustom(brand, '3')).toBe(
        brand === 'sunpura' ? '3' : scheduleModeCustom(brand)
      );
    }
  );
});

// 0.7.2: the lists offer Sunpura and "another brand" with a field for its name.
describe('brandNamed', () => {
  it('knows every other brand by its name, however it is written', () => {
    for (const [id, label] of Object.entries(BRAND_LABELS)) {
      const known = id === 'sunpura' || id === 'other' ? null : id;
      expect(brandNamed(label), label).toBe(known);
      expect(brandNamed(` ${label.toUpperCase()} 2400 `), label).toBe(known);
    }
    expect(brandNamed('Accu-Mate')).toBe('accumate');
    expect(brandNamed('aeg/solarcube')).toBe('aeg');
  });

  it('no brand in a word that only contains its letters', () => {
    for (const text of ['Jetson', 'Straegel', 'tsunami', '', ' ', null, 5]) {
      expect(brandNamed(text), String(text)).toBe(null);
    }
  });
});

describe('slotField6', () => {
  it('returns 0 for aeg regardless of field7', () => {
    expect(slotField6('aeg', 5)).toBe(0);
    expect(slotField6('aeg', 4)).toBe(0);
  });

  it('returns field7 unchanged for other brands', () => {
    expect(slotField6('jet', 5)).toBe(5);
    expect(slotField6('jet', 4)).toBe(4);
  });
});
