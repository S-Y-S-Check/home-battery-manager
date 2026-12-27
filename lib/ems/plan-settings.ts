import { PLAN_B_CONFIG, type PlannerConfig } from './planner';
import { pick, type TextLang } from './text-lang';

/**
 * The planner's fixed numbers as settings (0.3.3;
 * owner, 06-12: "de afwijking van 10 % aanpassen in de app"). Every default
 * is the value of the script ems-plan-b v1.6 (and the measured cold ceiling),
 * so with nothing changed the app plans as the script does;
 * 0.4.8: except the discharge power, 800 W (factory value, owner, 12-12).
 * For now they only steer the plan in shadow.
 *
 * Stored as one app setting: only the values that differ from the default.
 */

/** 0.4.8: the default discharge power (W): the factory "On Grid Output". */
export const DISCHARGE_DEFAULT_W = 800;

/**
 * The default power of a sale to the grid (W), as the discharge
 * power's: the factory "On Grid Output", and the safe value while the
 * battery shares a group in the fuse box (`TRADE_SHARED_SAFE_W`, trade.ts).
 */
export const TRADE_DEFAULT_W = DISCHARGE_DEFAULT_W;

export const PLAN_SETTINGS_KEY = 'planSettings';

export type SettingGroup = 'solar' | 'battery' | 'plan' | 'tariff' | 'cold';

export interface SettingDef {
  id: string;
  group: SettingGroup;
  kind: 'number' | 'date';
  unit: string;
  def: number | string;
  min?: number;
  max?: number;
  step?: number;
  /**
   * 0.3.6: shown, not settable here; a stored value is
   * ignored. 0.3.7 (owner, 08-12 evening): the lower and upper limit follow
   * the battery device in Homey (Ontlaadlimiet / Oplaadlimiet, settable
   * there like the target power); `device` names that capability. The
   * default is used while the device has no value. 0.3.8: tab Instellingen
   * sets them on the device (PUT /battery/limits), not in these settings.
   */
  fixed?: boolean;
  device?: string;
  /** 0.3.6: the Sunpura Plus app has its own setting for this, which leads. */
  sunpura?: boolean;
  /** 0.3.9: shown with a slider beside the number. */
  slider?: boolean;
  /**
   * 0.3.9: the default is the script's value, not a standard
   * (capacity: a S2400 comes with one module of 2.4 kWh); the page shows
   * its own words (`<id>_default`) instead of "standaard: …".
   */
  defText?: boolean;
  /**
   * 0.5.6: not shown until the recalculation of past days (`tune.ts`) says
   * it matters, or the stored value differs from the default; saving the
   * tab while it is hidden keeps a stored value.
   */
  offer?: 'tune';
}

const B = PLAN_B_CONFIG.battery;
const pct = (x: number): number => Math.round(x * 1000) / 10;

/** In the order the Settings tab shows them. */
export const SETTING_DEFS: readonly SettingDef[] = [
  {
    id: 'solarPct',
    group: 'solar',
    kind: 'number',
    unit: '%',
    def: 100,
    min: 0,
    max: 150,
    step: 5,
    slider: true, // 0.4.2
  },
  {
    id: 'capKwh',
    group: 'battery',
    kind: 'number',
    unit: 'kWh',
    def: B.capKwh,
    min: 0.5,
    max: 100,
    step: 0.1,
    defText: true,
  },
  {
    id: 'minSocPct',
    group: 'battery',
    kind: 'number',
    unit: '%',
    def: pct(B.minSoc),
    min: 5,
    max: 50,
    step: 1,
    fixed: true,
    device: 'battery_min_soc',
    sunpura: true,
  },
  {
    id: 'maxSocPct',
    group: 'battery',
    kind: 'number',
    unit: '%',
    def: pct(B.maxSoc),
    min: 50,
    max: 100,
    step: 1,
    fixed: true,
    device: 'battery_max_soc',
    // 0.3.9: no "hard limit" line: the Sunpura Plus app has an
    // upper limit only inside its schedules.
  },
  {
    id: 'chargeW',
    group: 'battery',
    kind: 'number',
    unit: 'W',
    def: Math.round(B.pChgKw * 1000),
    min: 100,
    max: 20000,
    step: 50,
    sunpura: true,
  },
  {
    id: 'dischargeW',
    group: 'battery',
    kind: 'number',
    unit: 'W',
    // 0.4.8: 800 W, the factory "On Grid Output" of the
    // Sunpura Plus app, not the scripts' 1 100 W (which is his own value).
    def: DISCHARGE_DEFAULT_W,
    min: 100,
    max: 20000,
    step: 50,
    sunpura: true,
  },
  {
    // Owner, 17-12: "niet een vaste beperking, maar instelbaar, net
    // als het ontlaadvermogen": the power of a sale to the grid (strategy
    // "trade"), at most the discharge power (`tradeWatts`). Before, a sale
    // went at the discharge power, at most 800 W on a shared group.
    id: 'tradeW',
    group: 'battery',
    kind: 'number',
    unit: 'W',
    def: TRADE_DEFAULT_W,
    min: 100,
    max: 20000,
    step: 50,
    sunpura: true,
  },
  {
    id: 'etaCPct',
    group: 'battery',
    kind: 'number',
    unit: '%',
    def: pct(B.etaC),
    min: 50,
    max: 100,
    step: 1,
    slider: true, // 0.4.2
  },
  {
    id: 'etaDPct',
    group: 'battery',
    kind: 'number',
    unit: '%',
    def: pct(B.etaD),
    min: 50,
    max: 100,
    step: 1,
    slider: true, // 0.4.2
  },
  {
    id: 'ownW',
    group: 'battery',
    kind: 'number',
    unit: 'W',
    def: B.ownW,
    min: 0,
    max: 500,
    step: 1,
  },
  {
    id: 'minProfitEur',
    group: 'plan',
    kind: 'number',
    unit: '€/kWh',
    def: PLAN_B_CONFIG.fc,
    min: 0,
    max: 0.5,
    step: 0.005,
  },
  {
    id: 'switchEur',
    group: 'plan',
    kind: 'number',
    unit: '€',
    def: PLAN_B_CONFIG.sw,
    min: 0,
    max: 0.2,
    step: 0.005,
  },
  {
    id: 'reservePct',
    group: 'plan',
    kind: 'number',
    unit: '%',
    def: pct(PLAN_B_CONFIG.noodSoc),
    min: 0,
    max: 100,
    step: 1,
    slider: true,
  },
  {
    id: 'storeSunEur',
    group: 'plan',
    kind: 'number',
    unit: '€/kWh',
    def: PLAN_B_CONFIG.exportPen,
    min: 0,
    max: 1,
    step: 0.01,
  },
  {
    // 0.5.6: the worth of the charge left at the end of the plan, as a
    // share of the mean price. The default is the script's 0.9; then the
    // planner gets no `endFactor` and plans as before.
    id: 'endValuePct',
    group: 'plan',
    kind: 'number',
    unit: '%',
    def: 90,
    min: 50,
    max: 110,
    step: 5,
    offer: 'tune',
  },
  {
    // 0.5.0: the least a sale to the grid must earn (€/kWh,
    // losses included), only with the strategy "trade". The default is
    // `TRADE_MIN_EUR` (strategies.ts), the margin of the comparison.
    id: 'tradeMinEur',
    group: 'plan',
    kind: 'number',
    unit: '€/kWh',
    def: 0.05,
    min: 0.01,
    max: 0.5,
    step: 0.005,
  },
  {
    id: 'salderingEnd',
    group: 'tariff',
    kind: 'date',
    unit: '',
    def: PLAN_B_CONFIG.salderingEnd,
    // 0.4.2: set by law, so information only.
    fixed: true,
  },
  {
    id: 'exportEur',
    group: 'tariff',
    kind: 'number',
    unit: '€/kWh',
    def: PLAN_B_CONFIG.exportEur,
    min: 0,
    max: 1,
    step: 0.005,
  },
  {
    id: 'coldC',
    group: 'cold',
    kind: 'number',
    unit: '°C',
    def: 10,
    min: -20,
    max: 30,
    step: 0.5,
  },
  {
    id: 'coldW',
    group: 'cold',
    kind: 'number',
    unit: 'W',
    def: 1600,
    min: 100,
    max: 20000,
    step: 50,
  },
];

export type PlanSettings = Record<string, number | string>;

export interface ReadSettings {
  values: PlanSettings;
  /** Ids that differ from the default, in the order of SETTING_DEFS. */
  changed: string[];
  notes: string[];
}

const DATE = /^\d{4}-\d{2}-\d{2}$/;

function valid(d: SettingDef, raw: unknown): number | string | null {
  if (d.kind === 'date') {
    return typeof raw === 'string' &&
      DATE.test(raw) &&
      !Number.isNaN(Date.parse(raw))
      ? raw
      : null;
  }
  const v = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  if (typeof v !== 'number' || !Number.isFinite(v)) return null;
  if (d.min !== undefined && v < d.min) return null;
  if (d.max !== undefined && v > d.max) return null;
  return v;
}

/**
 * 0.5.6: whether the user chose the capacity: true once it is stored (also
 * when it equals the default), false when settings are stored without it,
 * null when nothing is stored yet.
 */
export function capacityStored(raw: unknown): boolean | null {
  if (typeof raw !== 'object' || raw === null) return null;
  return typeof (raw as Record<string, unknown>).capKwh === 'number';
}

/** The settings with defaults for what is missing; refused values named. */
export function readPlanSettings(
  raw: unknown,
  lang: TextLang = 'nl'
): ReadSettings {
  const src =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const values: PlanSettings = {};
  const changed: string[] = [];
  const notes: string[] = [];
  for (const d of SETTING_DEFS) {
    values[d.id] = d.def;
    if (d.fixed) continue; // 0.3.6: a value stored before stays unused
    if (!(d.id in src) || src[d.id] === null || src[d.id] === '') continue;
    const v = valid(d, src[d.id]);
    if (v === null) {
      notes.push(
        pick(
          lang,
          `instelling ${d.id} ongeldig: standaard gebruikt`,
          `setting ${d.id} not valid: default used`
        )
      );
      continue;
    }
    values[d.id] = v;
    if (v !== d.def) changed.push(d.id);
  }
  // 0.3.6: the lower and upper limit are fixed, so they cannot cross.
  return { values, changed, notes };
}

const num = (v: PlanSettings, id: string): number => v[id] as number;

/**
 * 0.4.8: the defaults that changed, with what they were. The page stores
 * only values that differ from the default, so an install that used the
 * old default would silently get the new one; `keepOldDefaults` writes the
 * old value in once, for installs that ran before (app.ts).
 */
export const OLD_DEFAULTS: Readonly<Record<string, number>> = {
  dischargeW: 1100,
};

export function keepOldDefaults(raw: unknown): Record<string, unknown> | null {
  const src =
    typeof raw === 'object' && raw !== null && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  const add = Object.entries(OLD_DEFAULTS).filter(
    ([id]) => !(id in src) || src[id] === null || src[id] === ''
  );
  return add.length === 0 ? null : { ...src, ...Object.fromEntries(add) };
}

/**
 * 0.3.7: the lower and upper limit from the battery device in Homey
 * (Ontlaadlimiet / Oplaadlimiet). A missing or odd value keeps the default;
 * the upper limit must stay above the lower one.
 */
export function withDeviceLimits(
  v: PlanSettings,
  devMin: number | null,
  devMax: number | null
): PlanSettings {
  const out = { ...v };
  if (
    devMin !== null &&
    Number.isFinite(devMin) &&
    devMin >= 0 &&
    devMin < 100
  ) {
    out.minSocPct = devMin;
  }
  if (
    devMax !== null &&
    Number.isFinite(devMax) &&
    devMax <= 100 &&
    devMax > num(out, 'minSocPct')
  ) {
    out.maxSocPct = devMax;
  }
  return out;
}

/**
 * 0.4.27: how fast the battery still charges near full (from this
 * charge level at most this many W, AC side), as measured by the minute at
 * the two full charges that were recorded: 04-12 06:04–06:20 and 07-12
 * 03:36–03:52. Both held ± 555 W at 97–98 %, then went from 560 to 100 W
 * within 99 %, and stopped at 100 %: 16 minutes. The script's numbers
 * (1 200 W from 98 %, 50 W from 99 %) made the last percent take an hour
 * and a half. 50 W was seen once, on 02-12 at 99 % after a rest. The script's
 * own config stays as it is, for the equality test.
 */
export const NEAR_FULL: ReadonlyArray<readonly [number, number]> = [
  [0.97, 555],
  [0.99, 250],
];

/**
 * The planner configuration from the settings. `ownSolar`: the forecast is
 * the app's own (already measured), so the solar percentage is the whole
 * factor; with defaults that is 1, not the script's 0.9 on PBTH.
 */
export function plannerConfig(
  v: PlanSettings,
  base: PlannerConfig = PLAN_B_CONFIG
): PlannerConfig {
  return {
    ...base,
    battery: {
      ...base.battery,
      capKwh: num(v, 'capKwh'),
      minSoc: num(v, 'minSocPct') / 100,
      maxSoc: num(v, 'maxSocPct') / 100,
      pChgKw: num(v, 'chargeW') / 1000,
      pDisKw: num(v, 'dischargeW') / 1000,
      etaC: num(v, 'etaCPct') / 100,
      etaD: num(v, 'etaDPct') / 100,
      ownW: num(v, 'ownW'),
    },
    // 0.4.27: 0 % = plan without sun, as the page says; the planner
    // (as the script) reads a factor of 0 as "none given" and counted all.
    solarFactor: Math.max(num(v, 'solarPct') / 100, 1e-6),
    fc: num(v, 'minProfitEur'),
    sw: num(v, 'switchEur'),
    noodSoc: num(v, 'reservePct') / 100,
    exportPen: num(v, 'storeSunEur'),
    salderingEnd: v.salderingEnd as string,
    exportEur: num(v, 'exportEur'),
    chgTop: NEAR_FULL,
    // 0.5.6: only when it is not the script's 0.9.
    ...(num(v, 'endValuePct') === 90
      ? {}
      : { endFactor: num(v, 'endValuePct') / 100 }),
  };
}

/** "fc=0.03 · noodSoc=20" style summary of what differs, for the run record. */
export function changedText(r: ReadSettings): string {
  return r.changed.map(id => `${id}=${r.values[id]}`).join(' · ');
}
