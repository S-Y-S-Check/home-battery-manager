import {
  BRAND_LABELS,
  brandNamed,
  getBrandMaxPowerW,
  type OrderBase,
} from '../protocol/brands';
import { MAX_REGISTER_POWER_DEFAULT } from '../protocol/registers';
import type { BrandId } from '../types';

export interface AeccDeviceSettings {
  host: string;
  port: number;
  pollIntervalS: number;
  brand: BrandId;
  maxChargePowerW: number;
  maxDischargePowerW: number;
  verifyIntervalS: number;
  /** 0.7.1: 3020 with an own order; only a Sunpura uses it (brands.ts). */
  orderBase: OrderBase;
  /** 0.7.1: an order the battery does not carry out may go out again. */
  orderAgain: boolean;
}

export type RawSettings = {
  [key: string]: boolean | string | number | undefined | null;
};

// A battery without a stored value: added before 0.6.7, which read it every
// 5 s. The `value` in driver.settings.compose.json stays 5 for the same
// reason: whether Homey hands that default to a device that never stored the
// setting is not documented, so a new default there could change a battery
// that is in use without anybody asking for it.
const DEFAULT_POLL_INTERVAL_S = 5;

/**
 * 0.6.7: what a newly added battery gets, stored with it when pairing: the
 * maker advises one poll every 10 s (integration document of 22-12-2026,
 * page 4).
 */
export const NEW_BATTERY_POLL_INTERVAL_S = 10;
const DEFAULT_VERIFY_INTERVAL_S = 60;

/**
 * 0.7.2: the brand the app goes by. The list in Homey has Sunpura and another
 * brand; what was typed beside the last one tells a brand the app knows, with
 * the values it has for it.
 */
export function brandOf(raw: RawSettings): BrandId {
  const said = (raw.brand as BrandId | undefined) ?? 'other';
  return said === 'other' ? (brandNamed(raw.other_brand) ?? 'other') : said;
}

/**
 * 0.7.2: a battery that was added with a brand from the longer list of before:
 * the same brand, by its name beside "another brand"; the brand the app goes by
 * stays what it was. Null: nothing to move.
 */
export function brandMoved(raw: RawSettings): RawSettings | null {
  const id = raw.brand;
  if (
    typeof id !== 'string' ||
    id === 'sunpura' ||
    id === 'other' ||
    !Object.hasOwn(BRAND_LABELS, id)
  ) {
    return null;
  }
  return { brand: 'other', other_brand: BRAND_LABELS[id as BrandId] };
}

/**
 * Maps the raw driver.settings.compose.json keys to AeccDeviceSettings,
 * applying the same defaults as the settings page.
 *
 * The two power limits are additionally capped at the brand's ceiling. The
 * settings page offers the widest brand's range to everyone, because Homey
 * declares a settings field's range in the manifest with no way to vary it per
 * device, so the narrowing has to happen here. This is the only place it needs
 * to: the session's limits and the target_power slider's range are both built
 * from this result.
 */
export function settingsFrom(raw: RawSettings): AeccDeviceSettings {
  const brand = brandOf(raw);
  const ceilingW = getBrandMaxPowerW(brand);
  return {
    host: String(raw.host ?? ''),
    port: Number(raw.port ?? 0),
    pollIntervalS: Number(raw.poll_interval ?? DEFAULT_POLL_INTERVAL_S),
    brand,
    maxChargePowerW: Math.min(
      Number(raw.max_charge_power ?? MAX_REGISTER_POWER_DEFAULT),
      ceilingW
    ),
    maxDischargePowerW: Math.min(
      Number(raw.max_discharge_power ?? MAX_REGISTER_POWER_DEFAULT),
      ceilingW
    ),
    verifyIntervalS: Number(raw.verify_interval ?? DEFAULT_VERIFY_INTERVAL_S),
    // 3 unless somebody chose 6: also a battery that never stored it.
    orderBase: raw.order_base === '6' ? '6' : '3',
    orderAgain: raw.order_again !== false,
  };
}
