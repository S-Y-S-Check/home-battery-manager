import { sunElevation } from '../solar/sun';
import { exportAfter, exportKey, type ExportRule } from './export-price';
import { localTime } from './planner';

/**
 * 0.4.27: what a kWh fed back is worth after the end of
 * net metering (01-01-2027), by the rule of the user's own supplier. Until
 * 0.4.26 the app had one formula for day and night (Homey Energie's) or one
 * fixed price. Suppliers pay more by day than at night (Zonneplan's sun
 * bonus), up to a yearly number of kWh, or take a fee off: the plan should
 * know that when it chooses between feeding in and keeping the sun.
 *
 * One model for all of them, per quarter, from the market price p (€/kWh,
 * without VAT, as Homey Energie gives it):
 *
 *   p + returned purchase fee + bonus % − sales fee
 *
 * The fee and the bonus each count always, between sunrise and sunset, or
 * within fixed hours per month; the bonus goes over p or over p + fee, only
 * when that is above 0, optionally over at most a top price; above the
 * yearly kWh both fall away (at Frank Energie only the bonus). Optional: the
 * legal floor (Energiewet art.
 * 2.34 para 9: until 01-01-2030 at least half the bare price the user pays
 * himself, without energy tax and VAT).
 *
 * The suppliers below were looked up on 15-12-2026 at the source (their own
 * terms first, comparison sites for amounts they do not publish). 'check' =
 * the user must compare the amounts with his own contract. Feed-in carries
 * no VAT for a household; a sales fee does, so it is taken off with VAT.
 *
 * Pure: no Homey, no clock, no database.
 */

/** App setting: {supplier, overrides}; absent = no supplier chosen. */
export const FEED_IN_KEY = 'feedIn';
/** When the suppliers' terms below were looked up. */
export const FEED_IN_CHECKED = '2026-12-15';
/** No clear terms for 2027 found on that date: not in the list. */
export const FEED_IN_UNCLEAR = ['Essent', 'Coolblue', 'ENGIE', 'Innova'];

const ZONE = 'Europe/Amsterdam';
const QUARTER_MS = 900_000;
/** The legal floor ends at 01-01-2030 00:00 in the Netherlands. */
export const FLOOR_END_MS = Date.UTC(2029, 11, 31, 23);

/** Always, while the sun is up, or within `windows` (hours per month). */
export type FeedInWhen = 'always' | 'sun' | 'window';

export interface FeedInRule {
  /** The purchase fee the supplier gives back (€/kWh). */
  fee: number;
  feeWhen: FeedInWhen;
  /** Extra in per cent (10 = 10 %). */
  bonusPct: number;
  bonusWhen: FeedInWhen;
  bonusOver: 'price' | 'price_fee';
  /** The bonus counts over at most this price (€/kWh), or null. */
  bonusCap: number | null;
  /** What the supplier takes off every kWh fed back (€/kWh, with VAT). */
  salesFee: number;
  /** kWh per calendar year with fee and bonus; above it neither. */
  yearKwh: number | null;
  /** The yearly limit is for the bonus only: the fee goes on above it. */
  feeBeyondYear?: boolean;
  /** The legal floor: before or after the sales fee is taken off. */
  floor: 'none' | 'before' | 'after';
  /** The purchase fee without VAT, for the floor (€/kWh). */
  buyFee: number;
  /** [from, to) hours, January first, for 'window'. */
  windows?: ReadonlyArray<readonly [number, number]>;
}

export interface FeedInPreset {
  id: string;
  name: string;
  /** 'check': amounts to compare with the user's own contract. */
  status: 'checked' | 'check';
  /** The supplier settles per hour (the mean of four quarters). */
  hourly: boolean;
  /** Markup on buying, with VAT (€/kWh); from 2027 when it changes. */
  buyIncl: number | null;
  buyIncl2027?: number;
  /** The markup is on the supplier's own page (else comparison sites). */
  buyOwn: boolean;
  rule: FeedInRule;
  /** Where the terms were read (host), and the date of that page. */
  source: string;
  date: string;
  /** Where the sales fee comes from, when not from the supplier. */
  feeSource?: string;
  /** settings.feedin.note_<key> in the locales: what is uncertain. */
  note: string;
}

const BARE: FeedInRule = {
  fee: 0,
  feeWhen: 'always',
  bonusPct: 0,
  bonusWhen: 'always',
  bonusOver: 'price',
  bonusCap: null,
  salesFee: 0,
  yearKwh: null,
  floor: 'none',
  buyFee: 0,
};

/** Budget's ZonneBonus hours per month (terms of 20-10-2026). */
const BUDGET_HOURS: ReadonlyArray<readonly [number, number]> = [
  [9, 17],
  [8, 18],
  [7, 19],
  [7, 21],
  [6, 21],
  [5, 22],
  [6, 22],
  [6, 21],
  [7, 20],
  [8, 19],
  [8, 17],
  [9, 17],
];

/** By name, "another supplier" last. */
export const FEED_IN_PRESETS: readonly FeedInPreset[] = [
  {
    id: 'anwb',
    name: 'ANWB Energie',
    status: 'checked',
    hourly: true,
    buyIncl: 0.018,
    // With feed-in; without it 0.015.
    buyIncl2027: 0.017,
    buyOwn: true,
    rule: BARE,
    source: 'anwb.nl/energie',
    date: '2026-12-15',
    note: 'anwb',
  },
  {
    id: 'budget',
    name: 'Budget Energie (Budget Thuis)',
    status: 'checked',
    hourly: true,
    buyIncl: 0.0179,
    buyOwn: false,
    rule: {
      ...BARE,
      bonusPct: 30,
      bonusWhen: 'window',
      bonusCap: 0.2,
      yearKwh: 5000,
      windows: BUDGET_HOURS,
    },
    source: 'gaslicht.com',
    date: '2026-10-20',
    note: 'budget',
  },
  {
    id: 'easyenergy',
    name: 'easyEnergy',
    status: 'checked',
    hourly: false,
    buyIncl: 0.02178,
    buyOwn: true,
    rule: BARE,
    source: 'easyenergy.com',
    date: '2026-12-15',
    note: 'easyenergy',
  },
  {
    id: 'eneco',
    name: 'Eneco (Dynamisch)',
    status: 'check',
    hourly: true,
    buyIncl: 0.0189,
    buyOwn: false,
    rule: { ...BARE, salesFee: 0.0189 },
    source: 'eneco.nl',
    date: '2026-12-15',
    feeSource: 'jeroen.nl',
    note: 'eneco',
  },
  {
    id: 'energyzero',
    name: 'EnergyZero',
    status: 'check',
    hourly: false,
    buyIncl: 0.0224,
    buyOwn: false,
    rule: { ...BARE, salesFee: 0.0224 },
    source: 'energyzero.nl',
    date: '2026-12-15',
    feeSource: 'energievergelijk.nl',
    note: 'energyzero',
  },
  {
    // Signed up with "Slim Terugleveren"; without it a sales fee of 0.0127.
    id: 'frank',
    name: 'Frank Energie (Slim Terugleveren)',
    status: 'check',
    hourly: false,
    buyIncl: 0.0182,
    buyOwn: false,
    rule: {
      ...BARE,
      fee: 0.015,
      bonusPct: 15,
      bonusWhen: 'sun',
      yearKwh: 7500,
      feeBeyondYear: true,
    },
    source: 'frankenergie.nl',
    date: '2026-12-14',
    note: 'frank',
  },
  {
    id: 'greenchoice',
    name: 'Greenchoice',
    status: 'check',
    hourly: false,
    buyIncl: 0.0224,
    buyOwn: false,
    rule: { ...BARE, salesFee: 0.0224 },
    source: 'greenchoice.nl',
    date: '2026-12-15',
    feeSource: 'energievergelijk.nl',
    note: 'greenchoice',
  },
  {
    id: 'hegg',
    name: 'Hegg Energy',
    status: 'checked',
    hourly: false,
    buyIncl: 0.022,
    buyOwn: true,
    rule: BARE,
    source: 'hegg.energy',
    date: '2026-12-15',
    note: 'hegg',
  },
  {
    // No sun bonus at all with a home or plug-in battery, so none here.
    id: 'nextenergy',
    name: 'NextEnergy',
    status: 'check',
    hourly: true,
    buyIncl: 0.0219,
    buyOwn: false,
    rule: { ...BARE, salesFee: 0.01, floor: 'after', buyFee: 0.0181 },
    source: 'nextenergy.nl',
    date: '2026-11-30',
    feeSource: 'keuze.nl',
    note: 'nextenergy',
  },
  {
    id: 'oxxio',
    name: 'Oxxio',
    status: 'check',
    hourly: true,
    buyIncl: 0.023,
    buyOwn: false,
    rule: { ...BARE, salesFee: 0.0224 },
    source: 'gaslicht.com',
    date: '2026-09-23',
    feeSource: 'energievergelijk.nl',
    note: 'oxxio',
  },
  {
    id: 'pure',
    name: 'Pure Energie',
    status: 'check',
    hourly: false,
    buyIncl: 0.0199,
    buyOwn: false,
    rule: { ...BARE, salesFee: 0.0199 },
    source: 'gaslicht.com',
    date: '2026-05-01',
    feeSource: 'energievergelijk.nl',
    note: 'pure',
  },
  {
    id: 'quatt',
    name: 'Quatt Energy',
    status: 'checked',
    hourly: false,
    buyIncl: 0.0182,
    buyOwn: false,
    rule: BARE,
    source: 'support.quatt.io',
    date: '2026-12-15',
    note: 'quatt',
  },
  {
    id: 'tibber',
    name: 'Tibber',
    status: 'checked',
    hourly: false,
    buyIncl: 0.018,
    buyOwn: true,
    rule: BARE,
    source: 'tibber.com',
    date: '2026-11-26',
    note: 'tibber',
  },
  {
    id: 'vandebron',
    name: 'Vandebron',
    status: 'check',
    hourly: true,
    buyIncl: 0.0219,
    buyOwn: false,
    rule: { ...BARE, salesFee: 0.0213 },
    source: 'vandebron.nl',
    date: '2026-12-15',
    feeSource: 'energievergelijk.nl',
    note: 'vandebron',
  },
  {
    // The higher of p and the floor, per hour (product terms, art. 13.3).
    id: 'vattenfall',
    name: 'Vattenfall (FlexPrijs)',
    status: 'checked',
    hourly: true,
    buyIncl: 0.015,
    buyOwn: false,
    rule: { ...BARE, floor: 'before', buyFee: 0.0124 },
    source: 'vattenfall.nl',
    date: '2026-12-15',
    note: 'vattenfall',
  },
  {
    // VAT on the fee is unsettled: Zonneplan's own 2027 example (7.92 ct at
    // a market price of 5.2 ct) only works with 0.0200; its terms say
    // 0.0165 (without VAT). So the fee stays editable, and the page says so.
    id: 'zonneplan',
    name: 'Zonneplan',
    status: 'checked',
    hourly: false,
    buyIncl: 0.02,
    buyOwn: true,
    rule: {
      ...BARE,
      fee: 0.0165,
      feeWhen: 'sun',
      bonusPct: 10,
      bonusWhen: 'sun',
      bonusOver: 'price_fee',
      yearKwh: 7500,
      floor: 'before',
      buyFee: 0.0165,
    },
    source: 'zonneplan.nl/energie/zonnebonus',
    date: '2026-11-30',
    note: 'zonneplan',
  },
  {
    id: 'other',
    name: 'Andere leverancier',
    status: 'check',
    hourly: false,
    buyIncl: null,
    buyOwn: false,
    rule: BARE,
    source: '',
    date: '',
    note: 'other',
  },
];

// --- the value per quarter -------------------------------------------------

/**
 * The sun is up in the quarter that starts at tMs: its centre above −0.833°
 * (sunrise and sunset as the KNMI counts them) at the middle of the
 * quarter, in De Bilt, the place Zonneplan names.
 */
export function sunUp(tMs: number): boolean {
  const mid = (tMs - (tMs % QUARTER_MS) + QUARTER_MS / 2) / 1000;
  return sunElevation(52.1, 5.18, mid) > -0.833;
}

function counts(rule: FeedInRule, when: FeedInWhen, tMs: number): boolean {
  if (when === 'always') return true;
  if (when === 'sun') return sunUp(tMs);
  const L = localTime(tMs, ZONE);
  const w = rule.windows?.[Number(L.date.slice(5, 7)) - 1];
  const hour = Math.floor(L.slot / 4);
  return w !== undefined && hour >= w[0] && hour < w[1];
}

/**
 * What a kWh fed back in the quarter from tMs is worth (€/kWh). `p`: the
 * market price without VAT. `soldKwh`: fed back this calendar year before
 * that day, or null when unknown (then the yearly limit does not count).
 */
export function feedInValue(
  rule: FeedInRule,
  p: number,
  tMs: number,
  soldKwh: number | null = null
): number {
  const extra =
    rule.yearKwh === null || soldKwh === null || soldKwh < rule.yearKwh;
  const fee =
    (extra || rule.feeBeyondYear === true) &&
    rule.fee !== 0 &&
    counts(rule, rule.feeWhen, tMs)
      ? rule.fee
      : 0;
  let v = p + fee;
  if (extra && rule.bonusPct > 0) {
    const base = rule.bonusOver === 'price_fee' ? p + fee : p;
    if (base > 0 && counts(rule, rule.bonusWhen, tMs)) {
      v += (rule.bonusPct / 100) * Math.min(base, rule.bonusCap ?? base);
    }
  }
  const floor =
    rule.floor === 'none' || tMs >= FLOOR_END_MS
      ? -Infinity
      : 0.5 * (p + rule.buyFee);
  return rule.floor === 'after'
    ? Math.max(v - rule.salesFee, floor)
    : Math.max(v, floor) - rule.salesFee;
}

/** 0.0165 → "0.0165", 1.1 → "1.1": no more digits than needed. */
const short = (x: number): string => String(Math.round(x * 1e4) / 1e4);

/**
 * The rule by day as a formula for Homey Energie, which has one formula for
 * day and night (so without the yearly limit, top price and legal floor).
 */
export function homeyFormula(rule: FeedInRule): string {
  const f = short(1 + rule.bonusPct / 100);
  const fee = rule.fee > 0 ? ` + ${short(rule.fee)}` : '';
  let x = `[[price]]${fee}`;
  if (rule.bonusPct > 0) {
    x =
      rule.bonusOver === 'price_fee' && fee !== ''
        ? `([[price]]${fee}) * ${f}`
        : `[[price]] * ${f}${fee}`;
  }
  if (rule.salesFee > 0) x += ` - ${short(rule.salesFee)}`;
  return `{{ ${x} }}`;
}

/** 0.4.27: more by day than at night, so that one formula says too much. */
export const paysMoreByDay = (rule: FeedInRule): boolean =>
  (rule.fee > 0 && rule.feeWhen !== 'always') ||
  (rule.bonusPct > 0 && rule.bonusWhen !== 'always');

// --- the stored choice -----------------------------------------------------

export interface FeedInChoice {
  supplier: string;
  /** Only what differs from the supplier's amounts. */
  overrides: Partial<FeedInRule>;
}

const WHENS: readonly unknown[] = ['always', 'sun'];

function amount(v: unknown, min: number, max: number): number | undefined {
  const x =
    typeof v === 'number'
      ? v
      : typeof v === 'string' && v.trim() !== ''
        ? Number(v.replace(',', '.'))
        : NaN;
  return Number.isFinite(x) && x >= min && x <= max ? x : undefined;
}

/**
 * The stored choice, checked: null without a known supplier; an amount that
 * cannot be right is left out (the supplier's own counts). Of a supplier
 * in the list the fee, the bonus and the sales fee can differ; of "another
 * supplier" everything but the hours per month.
 */
export function readFeedIn(raw: unknown): FeedInChoice | null {
  if (typeof raw !== 'object' || raw === null || Array.isArray(raw)) {
    return null;
  }
  const { supplier, overrides } = raw as Record<string, unknown>;
  const preset = FEED_IN_PRESETS.find(x => x.id === supplier);
  if (preset === undefined) return null;
  const o = (
    typeof overrides === 'object' && overrides !== null ? overrides : {}
  ) as Record<string, unknown>;
  const out: Partial<FeedInRule> = {};
  const num = (
    key: 'fee' | 'bonusPct' | 'salesFee' | 'bonusCap' | 'yearKwh' | 'buyFee',
    min: number,
    max: number
  ): void => {
    // 0.7.0: a year in kWh as text, "2.400" or "2,400", is 2400: no house
    // feeds in 2.4 kWh a year. The page sends a number; an amount in euros or
    // percents is read as ever (0.127 and 0,127).
    const raw = o[key];
    const x =
      key === 'yearKwh' && typeof raw === 'string'
        ? raw.replace(/(\d)[.,\s](?=\d{3}(?!\d))/g, '$1')
        : raw;
    const v = amount(x, min, max);
    if (v !== undefined) out[key] = v;
  };
  num('fee', 0, 1);
  num('bonusPct', 0, 200);
  num('salesFee', 0, 1);
  if (preset.id === 'other') {
    num('bonusCap', 0.001, 10);
    num('yearKwh', 1, 1e6);
    num('buyFee', 0, 1);
    if (WHENS.includes(o.feeWhen)) out.feeWhen = o.feeWhen as FeedInWhen;
    if (WHENS.includes(o.bonusWhen)) out.bonusWhen = o.bonusWhen as FeedInWhen;
    if (o.bonusOver === 'price' || o.bonusOver === 'price_fee') {
      out.bonusOver = o.bonusOver;
    }
    if (o.floor === 'none' || o.floor === 'before' || o.floor === 'after') {
      out.floor = o.floor;
    }
  }
  return { supplier: preset.id, overrides: out };
}

/** The chosen supplier with the rule the app counts with. */
export interface FeedInUse {
  supplier: string;
  name: string;
  rule: FeedInRule;
  /** Everything that decides the value, for days already worked out. */
  key: string;
}

export function feedInUse(raw: unknown): FeedInUse | null {
  const choice = readFeedIn(raw);
  if (choice === null) return null;
  const preset = FEED_IN_PRESETS.find(x => x.id === choice.supplier)!;
  const rule: FeedInRule = { ...preset.rule, ...choice.overrides };
  const key = [
    `leverancier ${preset.id}`,
    `${rule.fee} ${rule.feeWhen}`,
    `${rule.bonusPct}% ${rule.bonusWhen} ${rule.bonusOver} ${rule.bonusCap ?? '-'}`,
    `-${rule.salesFee}`,
    `${rule.yearKwh ?? '-'} kWh`,
    rule.floor === 'none' ? '-' : `${rule.floor} ${rule.buyFee}`,
  ].join(' | ');
  return { supplier: preset.id, name: preset.name, rule, key };
}

// --- one answer for every place in the app ---------------------------------

/** What a kWh fed back is worth after net metering, for the whole app. */
export interface ExportWorth {
  /**
   * What decides the value: kept with a worked-out day, so the day is done
   * again when it changes. Null = the fixed price.
   */
  key: string | null;
  /** The chosen supplier, or null (Homey Energie's formula or fixed). */
  supplier: string | null;
  /** €/kWh in the quarter from tMs; an unknown market price: fixed. */
  at(spot: number | null, tMs: number): number;
}

/**
 * In this order: the supplier chosen in the app, Homey Energie's feed-in
 * formula on the market price, the fixed price. `soldAt`: kWh fed back in
 * the calendar year before the day of tMs (null = not known).
 */
export function exportWorth(
  use: FeedInUse | null,
  rule: ExportRule,
  fixed: number,
  soldAt: ((tMs: number) => number | null) | null = null
): ExportWorth {
  if (use === null) {
    return {
      key: exportKey(rule),
      supplier: null,
      at: spot => exportAfter(rule, spot, fixed),
    };
  }
  return {
    key: use.key,
    supplier: use.name,
    at: (spot, tMs) =>
      spot === null || !Number.isFinite(spot)
        ? fixed
        : feedInValue(use.rule, spot, tMs, soldAt?.(tMs) ?? null),
  };
}
