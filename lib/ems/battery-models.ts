/**
 * 0.5.7 (owner, 19-12: "er is ook een S4800, U8000 AC, U6000, U6000 AC Pro"):
 * the Sunpura models the capacity card on tab Instellingen offers, with what
 * the maker's own product pages say (read 19-12-2026):
 *
 * - S2400: sunpuraenergy.com/product/sunpura-s2400-balcony-power-plant-with-system/
 *   and sunpura.co.za/products/s2400
 * - S2400 AC: sunpura.co.za/products/s2400-ac; how many modules it takes
 *   stands only in the manual it shares with the S2400 (0.7.2, below)
 * - S4800: sunpuraenergy.com/product/sunpura-4800wh-balcony-power-plant-with-storage/
 *   and sunpura.co.za/products/s4800
 * - U6000: sunpuraenergy.com/product/6kwh-stackable-plug-in-home-battery/
 * - U6000 AC Pro: sunpuraenergy.com/product/sunpura-s6000-ac-pro-plug-in-home-battery/
 * - U8000 AC: sunpuraenergy.com/product/8kwh-plug-in-battery/
 *
 * A figure those pages do not give is `null` here, never a guess: the page
 * then offers the model with the free field only. The capacities are the
 * rated ones, as the app has counted since 0.3.9 (2.4 kWh per S2400 module).
 *
 * The model is a description only: the plan reads the capacity and the two
 * powers from the plan settings, as before. Choosing a model changes nothing
 * by itself; the page fills in a field only when the user asks for it.
 */

export const BATTERY_MODEL_KEY = 'batteryModel';

/** "Another model or brand": only the free field. */
export const OTHER_MODEL = 'other';

export interface BatteryModel {
  id: string;
  name: string;
  /** Rated capacity of one unit (kWh). */
  unitKwh: number;
  /** Units in one stack, the first included; null = not stated. */
  maxUnits: number | null;
  /** The most one system holds (kWh); null = not stated. */
  maxKwh: number | null;
  /** The most it charges from the socket, one unit (W); null = not stated. */
  chargeW: number | null;
  /**
   * What it feeds the house as delivered (W): the limit for a plug-in
   * device in Europe; null = not stated.
   */
  dischargeW: number | null;
  /** What the hardware can feed at most on its own circuit (W). */
  dischargeMaxW: number | null;
}

/** In the order the page offers them. */
export const BATTERY_MODELS: readonly BatteryModel[] = [
  {
    id: 'S2400',
    name: 'S2400',
    unitKwh: 2.4,
    maxUnits: 4,
    maxKwh: 9.6,
    chargeW: 2400,
    dischargeW: 800,
    dischargeMaxW: 2400,
  },
  {
    // The product page names no expansion and no discharge power. 0.7.2: the
    // manual does name the first, one to four modules as the S2400
    // (sunpuraenergy.com, S2400-User-Manual-EN-202510.pdf, read 26-12-2026).
    // Without it the page told whoever has three that this does not fit.
    id: 'S2400AC',
    name: 'S2400 AC',
    unitKwh: 2.4,
    maxUnits: 4,
    maxKwh: 9.6,
    chargeW: 2400,
    dischargeW: null,
    dischargeMaxW: null,
  },
  {
    // 3 units: the EU page says "4 units" and 14.4 kWh in one breath, the
    // South African page 1 + 2; 3 × 4.8 = 14.4 is the reading that fits.
    id: 'S4800',
    name: 'S4800',
    unitKwh: 4.8,
    maxUnits: 3,
    maxKwh: 14.4,
    chargeW: 2400,
    dischargeW: 800,
    dischargeMaxW: 2400,
  },
  {
    // "24 kWh per system"; the number of units is not stated.
    id: 'U6000',
    name: 'U6000',
    unitKwh: 6,
    maxUnits: null,
    maxKwh: 24,
    chargeW: 3500,
    dischargeW: 800,
    dischargeMaxW: 2500,
  },
  {
    // Charges with 3 000 W as one unit (3 500 W from 12 kWh up).
    id: 'U6000ACPRO',
    name: 'U6000 AC Pro',
    unitKwh: 6,
    maxUnits: null,
    maxKwh: 24,
    chargeW: 3000,
    dischargeW: 800,
    dischargeMaxW: 3500,
  },
  {
    // 8 038.4 Wh rated; no stacking figure.
    id: 'U8000AC',
    name: 'U8000 AC',
    unitKwh: 8,
    maxUnits: null,
    maxKwh: null,
    chargeW: 3680,
    dischargeW: 800,
    dischargeMaxW: 3680,
  },
];

export function modelById(id: unknown): BatteryModel | null {
  return typeof id === 'string'
    ? (BATTERY_MODELS.find(m => m.id === id) ?? null)
    : null;
}

/** The stored choice: a model id, `other`, or null (nothing chosen yet). */
export function readBatteryModel(raw: unknown): string | null {
  if (raw === OTHER_MODEL) return OTHER_MODEL;
  return modelById(raw)?.id ?? null;
}

/** The name for a text ("S4800"); null for no choice or another brand. */
export function batteryModelName(raw: unknown): string | null {
  return modelById(raw)?.name ?? null;
}

const round1 = (x: number): number => Math.round(x * 10) / 10;

export interface CapacityOption {
  units: number;
  kwh: number;
}

/**
 * The capacities to offer as buttons: every stack size the maker states,
 * or the one unit alone when the stack is not stated.
 */
export function capacityOptions(m: BatteryModel): CapacityOption[] {
  const n = m.maxUnits ?? 1;
  return Array.from({ length: n }, (_, i) => ({
    units: i + 1,
    kwh: round1((i + 1) * m.unitKwh),
  }));
}

/** How many whole units this capacity is for this model, or null. */
export function unitsFor(m: BatteryModel, capKwh: number): number | null {
  if (!Number.isFinite(capKwh) || capKwh <= 0) return null;
  const n = capKwh / m.unitKwh;
  const whole = Math.round(n);
  if (whole < 1 || Math.abs(n - whole) > 0.001) return null;
  if (m.maxUnits !== null) return whole <= m.maxUnits ? whole : null;
  if (m.maxKwh !== null) return capKwh <= m.maxKwh + 0.001 ? whole : null;
  return whole === 1 ? 1 : null;
}

/**
 * Two models with the same modules: from two modules up a capacity never
 * tells the first from the second.
 */
const SAME_STACK: Readonly<Record<string, string>> = { S2400AC: 'S2400' };

/**
 * Which models a stored capacity fits, in the order of the table: only a
 * suggestion for an install that never chose (7.2 kWh fits a S2400 with
 * three modules; 4.8 kWh fits a S2400 with two and a S4800).
 *
 * 0.7.2: a stack of the S2400 AC is no suggestion beside the same stack of
 * the S2400. The answer for every capacity is the one of before that model
 * had its four modules here: `modelOf` takes a capacity that fits one model
 * only, so an install with 7.2 kWh that never chose would have turned from
 * "tested" into "not tested" by itself, and Live would have asked for a tick.
 */
export function guessModels(capKwh: unknown): string[] {
  if (typeof capKwh !== 'number') return [];
  return BATTERY_MODELS.filter(m => {
    const units = unitsFor(m, capKwh);
    return units !== null && (units === 1 || SAME_STACK[m.id] === undefined);
  }).map(m => m.id);
}

export interface PowerProposal {
  /** The maker's figure where it differs from what is set; else absent. */
  chargeW?: number;
  dischargeW?: number;
}

/**
 * What the maker states for this model where it differs from the current
 * fields: a proposal the user confirms, never applied by the app itself.
 */
export function powerProposal(
  m: BatteryModel,
  now: { chargeW: number | null; dischargeW: number | null }
): PowerProposal {
  const out: PowerProposal = {};
  if (m.chargeW !== null && m.chargeW !== now.chargeW) out.chargeW = m.chargeW;
  if (m.dischargeW !== null && m.dischargeW !== now.dischargeW)
    out.dischargeW = m.dischargeW;
  return out;
}

export interface BatteryModelView {
  models: readonly BatteryModel[];
  other: string;
  /** The stored choice, or null. */
  model: string | null;
  /** Without a choice: what the stored capacity fits (a suggestion). */
  modelGuess: string[];
}

/** For the plan-settings answer of the page. */
export function batteryModelView(
  raw: unknown,
  capKwh: unknown
): BatteryModelView {
  const model = readBatteryModel(raw);
  return {
    models: BATTERY_MODELS,
    other: OTHER_MODEL,
    model,
    modelGuess: model === null ? guessModels(capKwh) : [],
  };
}
