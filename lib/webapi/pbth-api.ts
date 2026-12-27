/**
 * A list of prices in the shape of Power by the Hour's app API (0.2.13): one
 * entry per device (`deviceName`, `driverType` dap/dap15/dapg,
 * `priceInterval` 15 or 60, `slots`); a slot has `time` (ISO, UTC, start),
 * `importPrice` (incl. the user's markups) and `isForecast`. Slots start at the
 * current period.
 *
 * 0.7.2: the app does not ask that app for anything any more, and the
 * permission for it (homey:app:com.gruijter.powerhour) is gone (decided on
 * 06-12-2026, once Homey Energie gave the prices itself). What is left here
 * only reads such a list: the planner takes one through `ShadowDeps.dapPrices`,
 * which the app leaves out and the simulations fill.
 */
import { TextError } from '../ems/text-lang';

export interface DapSlot {
  t: number; // start, ms
  price: number; // €/kWh, import
  forecast: boolean;
}

export interface DapDevice {
  name: string;
  driverType: string;
  intervalMin: number;
  slots: DapSlot[];
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

/** The electricity devices in a /dap-prices answer (gas left out). */
export function parseDapPrices(payload: unknown): DapDevice[] {
  const list = isObj(payload) ? payload.prices : payload;
  if (!Array.isArray(list)) {
    throw new TextError(
      'Power by the Hour: geen lijst “prices” in het antwoord',
      'Power by the Hour: no list “prices” in the answer'
    );
  }
  const out: DapDevice[] = [];
  for (const raw of list) {
    if (!isObj(raw)) continue;
    const driverType = String(raw.driverType ?? '');
    if (driverType !== 'dap' && driverType !== 'dap15') continue;
    const intervalMin = Number(
      raw.priceInterval ?? (driverType === 'dap15' ? 15 : 60)
    );
    if (intervalMin !== 15 && intervalMin !== 60) continue;
    const slots: DapSlot[] = [];
    for (const s of Array.isArray(raw.slots) ? raw.slots : []) {
      if (!isObj(s)) continue;
      const t = Date.parse(String(s.time ?? ''));
      const price = Number(s.importPrice);
      if (!Number.isFinite(t) || !Number.isFinite(price)) continue;
      slots.push({ t, price, forecast: s.isForecast === true });
    }
    slots.sort((a, b) => a.t - b.t);
    out.push({
      name: String(raw.deviceName ?? ''),
      driverType,
      intervalMin,
      slots,
    });
  }
  return out;
}

/**
 * The entry for the price device chosen on the Sources tab: the one with
 * its name; else, if there is only one, that one (quarter prices first).
 */
export function pickDapDevice(
  devices: readonly DapDevice[],
  name: string
): DapDevice | null {
  const named = devices.filter(d => d.name === name);
  if (named.length > 0) return named[0]!;
  const quarter = devices.filter(d => d.driverType === 'dap15');
  if (quarter.length === 1) return quarter[0]!;
  return devices.length === 1 ? devices[0]! : null;
}

const QUARTER_MS = 15 * 60 * 1000;
export const MAX_QUARTERS = 192; // 48 hours, more than Power by the Hour gives

export interface QuarterPrices {
  prices: number[]; // €/kWh per quarter from the current quarter
  market: number; // quarters on a market price
  forecast: number; // quarters on a forecast price
}

/**
 * Price per quarter from the quarter of `nowMs`, as the planner wants it
 * (as the card `prices_json` with "next_hours" gave them, forecasts
 * included). Stops at the first quarter without a price, and with
 * `marketOnly` (0.3.2) at the first forecast price.
 */
export function quarterPrices(
  dev: DapDevice,
  nowMs: number,
  opts: { marketOnly?: boolean } = {}
): QuarterPrices {
  const lenMs = dev.intervalMin * 60 * 1000;
  const t0 = nowMs - (nowMs % QUARTER_MS);
  const prices: number[] = [];
  let market = 0;
  let forecast = 0;
  let k = 0;
  for (let i = 0; i < MAX_QUARTERS; i++) {
    const t = t0 + i * QUARTER_MS;
    while (k < dev.slots.length && dev.slots[k]!.t + lenMs <= t) k++;
    const slot = dev.slots[k];
    if (!slot || slot.t > t) break;
    if (opts.marketOnly && slot.forecast) break;
    prices.push(slot.price);
    if (slot.forecast) forecast++;
    else market++;
  }
  return { prices, market, forecast };
}
