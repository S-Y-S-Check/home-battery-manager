import type { BrandId } from '../types';

export interface BrandProfile {
  socZeroRejectDuringActiveW: number;
  socMaxRatePctPerMin: number;
  holdLastValueSeconds: number;
}

// Lunergy is the flakiest SOC reporter (sustained SOC=0 during active
// discharge), so it gets the tightest thresholds. Brands without that
// pattern get a permissive profile that only catches impossible readings.
const LUNERGY: BrandProfile = {
  socZeroRejectDuringActiveW: 50,
  socMaxRatePctPerMin: 5.0,
  holdLastValueSeconds: 120,
};

const PERMISSIVE: BrandProfile = {
  socZeroRejectDuringActiveW: 200,
  socMaxRatePctPerMin: 10.0,
  holdLastValueSeconds: 120,
};

const OTHER: BrandProfile = {
  socZeroRejectDuringActiveW: 100,
  socMaxRatePctPerMin: 8.0,
  holdLastValueSeconds: 120,
};

export const BRAND_PROFILES: Record<BrandId, BrandProfile> = {
  lunergy: LUNERGY,
  sunpura: PERMISSIVE,
  voltdeer: PERMISSIVE,
  aeg: PERMISSIVE,
  aferiy: PERMISSIVE,
  accumate: PERMISSIVE,
  jet: PERMISSIVE,
  oscal: PERMISSIVE,
  fossibot: PERMISSIVE,
  tsun: PERMISSIVE,
  other: OTHER,
};

export const BRAND_LABELS: Record<BrandId, string> = {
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
};

/**
 * 0.7.2: the lists offer Sunpura and "another brand", with a field for its name.
 * This is the brand in what somebody typed there, or null when the app does not
 * know it: some of the others want their orders in another form (below), and
 * that stays so without a list of names nobody tested with this app.
 */
export function brandNamed(text: unknown): BrandId | null {
  if (typeof text !== 'string') return null;
  const words = text.toLowerCase().split(/[^a-z0-9]+/);
  const whole = words.join('');
  for (const id of Object.keys(BRAND_LABELS) as BrandId[]) {
    if (id === 'sunpura' || id === 'other') continue;
    const name = BRAND_LABELS[id].toLowerCase();
    // A short name only as a word of its own.
    if (words.includes(name) || (name.length > 4 && whole.includes(name))) {
      return id;
    }
  }
  return null;
}

export function getBrandProfile(brand: BrandId): BrandProfile {
  return BRAND_PROFILES[brand] ?? BRAND_PROFILES.other;
}

// The highest power this app will ever command, per brand. Deliberately not
// part of BrandProfile, which is only about cleaning noisy sensor readings.
//
// 2400W is what the devices of this platform were seen to do. It is no limit of
// register 3039: that is 4200 by default on a Sunpura (its maker, 25-12-2026;
// docs/protocol.md). Only a brand measured above it gets its own entry: the
// TSUN PowerTrunk MAU5000 is unlocked to 2500W and on 2026-09-14 reported
// 2621W of discharge while an independently wired HomeWizard meter read 2490W
// at the wall.
//
// This is the single source for the ceiling. It has to live in code because
// Homey declares a settings field's range and a flow card's argument range in
// the manifest, with no way to vary either per device, so both are declared at
// the widest brand's value and narrowed here instead.
export const DEFAULT_MAX_POWER_W = 2400;

const BRAND_MAX_POWER_W: Partial<Record<BrandId, number>> = {
  tsun: 2500,
};

export function getBrandMaxPowerW(brand: BrandId): number {
  return BRAND_MAX_POWER_W[brand] ?? DEFAULT_MAX_POWER_W;
}

/** 0.7.1: 3020 with an own order (charge, wait, discharge) of a Sunpura. */
export type OrderBase = '3' | '6';

/**
 * Register 3020 with an own order. AEG mirrors its own app: Customized mode
 * leaves it at 3 instead of the custom-schedule value 6.
 *
 * 0.7.1: `base` '3' does the same for a Sunpura battery. Its maker writes 3 in
 * every mode and advises that (mail of 25-12-2026); 6 is what this app always
 * wrote and what was measured. For any other brand `base` changes nothing.
 */
export function scheduleModeCustom(
  brand: BrandId,
  base: OrderBase = '6'
): string {
  if (brand === 'aeg') return '3';
  return brand === 'sunpura' ? base : '6';
}

// AEG wants field 6 of the control slot as 0; every other brand puts field7
// (the has-storage-list flag) there instead.
export function slotField6(brand: BrandId, field7: number): number {
  return brand === 'aeg' ? 0 : field7;
}
