import { intText } from './amount';
import {
  durText,
  eurText,
  shownSaving,
  whenText,
  type ApplianceView,
} from './appliances';
import { localTime, type PlanResult, type PlanRow } from './planner';
import { ON_W, type WatchState } from './run-watch';
import { pick, type TextLang } from './text-lang';

/**
 * 0.7.7 (owner, 02-01-2027: "hoe iemand functioneel met flows slim kan doen"):
 * what the flow cards of the plan say. Only reading: nothing here steers, and
 * a card never switches another device by itself.
 *
 * Pure: no Homey, no clock, no state.
 */

/**
 * What the battery does, in the four words of the cards. `full` and "keep the
 * reserve" are `hold`: nothing goes in or out.
 */
export type FlowStep = 'charge' | 'help' | 'hold' | 'supply';
export const FLOW_STEPS: readonly FlowStep[] = [
  'charge',
  'help',
  'hold',
  'supply',
];

const QUARTER_MS = 900_000;
/** An older plan says nothing about now: runs come every five minutes. */
export const PLAN_OLD_MS = 20 * 60_000;

export const stepOf = (r: Pick<PlanRow, 'a' | 'f'>): FlowStep =>
  r.a === 'SELF'
    ? 'help'
    : r.a === 'HOLD' || r.f === 1
      ? 'hold'
      : r.a.startsWith('G')
        ? 'charge'
        : 'supply';

export const stepWords = (s: FlowStep, lang: TextLang): string =>
  s === 'charge'
    ? pick(lang, 'laden uit het net', 'charging from the grid')
    : s === 'help'
      ? pick(lang, 'het huis helpen', 'helping the house')
      : s === 'hold'
        ? pick(lang, 'zijn lading bewaren', 'keeping its charge')
        : pick(lang, 'leveren', 'supplying');

export interface StepNow {
  step: FlowStep;
  /** The fixed power (W); 0 when the step has none. */
  watts: number;
  /** When something else comes (ms); null: the plan ends before that. */
  toMs: number | null;
  /** Up to there, or to the end of the plan. */
  minutes: number;
  /** The charge at the end of it (%). */
  socEnd: number;
  /** Mean price over it (€/kWh). */
  price: number;
}

/** The rows from the running quarter on, without a hole; empty without it. */
function rowsFrom(plan: Pick<PlanResult, 'rows'>, nowMs: number): PlanRow[] {
  const q = nowMs - (nowMs % QUARTER_MS);
  const at = plan.rows.findIndex(r => r.t === q);
  if (at < 0) return [];
  const out: PlanRow[] = [];
  for (const r of plan.rows.slice(at)) {
    if (r.t !== q + out.length * QUARTER_MS) break;
    out.push(r);
  }
  return out;
}

/** What the plan does now, and until when. Null without a plan for now. */
export function stepNow(
  plan: Pick<PlanResult, 'rows'>,
  nowMs: number
): StepNow | null {
  const rows = rowsFrom(plan, nowMs);
  if (rows.length === 0) return null;
  const step = stepOf(rows[0]!);
  let n = 1;
  while (n < rows.length && stepOf(rows[n]!) === step) n++;
  const part = rows.slice(0, n);
  const end = rows[0]!.t + n * QUARTER_MS;
  const watts = /^[GD](\d+)$/.exec(rows[0]!.a)?.[1];
  return {
    step,
    watts: step === 'hold' || watts === undefined ? 0 : Number(watts),
    toMs: n < rows.length ? end : null,
    minutes: Math.max(0, Math.round((end - nowMs) / 60_000)),
    socEnd: Math.round(part.at(-1)!.soc),
    price: Math.round((part.reduce((s, r) => s + r.p, 0) / n) * 1000) / 1000,
  };
}

/**
 * Whether the plan does `step` within so many hours. `short`: not as far as
 * the plan goes, and it ends before that: nobody knows yet.
 */
export function stepWithin(
  plan: Pick<PlanResult, 'rows'>,
  step: FlowStep,
  hours: number,
  nowMs: number
): boolean | 'short' | null {
  const rows = rowsFrom(plan, nowMs);
  if (rows.length === 0) return null;
  if (hours <= 0) return stepOf(rows[0]!) === step;
  const end = nowMs + hours * 3_600_000;
  if (rows.some(r => r.t < end && stepOf(r) === step)) return true;
  return rows.at(-1)!.t + QUARTER_MS < end ? 'short' : false;
}

/** Less than this (W) is no order to charge or to supply (`standOf`). */
const NO_POWER_W = 10;

/** What the battery was told (`QuickFacts.orderW`), in the same words. */
export const stepOrdered = (w: number | null): FlowStep =>
  w === null
    ? 'help'
    : Math.abs(w) < NO_POWER_W
      ? 'hold'
      : w > 0
        ? 'charge'
        : 'supply';

/** Near full the shown charge falls back now and then: still full (%). */
const STILL_FULL_PCT = 95;

/**
 * What the battery does now: what it was told, and until when by the plan. The
 * plan alone is not enough: an order can get lost, a fuse can hold it back, and
 * a plan that changes in the middle of a quarter waits for the next one.
 * `wasFull`: the last step was a full battery, and it stays that while the plan
 * only has the word "charge" for it.
 */
export function stepDone(
  plan: Pick<PlanResult, 'rows'>,
  orderW: number | null,
  nowMs: number,
  wasFull: boolean,
  maxSocPct = 100
): (StepNow & { full: boolean }) | null {
  const p = stepNow(plan, nowMs);
  const row = plan.rows.find(r => r.t === nowMs - (nowMs % QUARTER_MS));
  if (p === null || row === undefined) return null;
  const told = stepOrdered(orderW);
  const full =
    told === 'charge'
      ? row.f === 1 || (wasFull && row.soc >= STILL_FULL_PCT)
      : told === 'hold' && row.soc >= maxSocPct - 1;
  const step = full ? 'hold' : told;
  const watts =
    step === 'hold' || orderW === null ? 0 : Math.round(Math.abs(orderW));
  // The plan says something else: until the next quarter, as far as is known.
  if (p.step !== step) {
    const toMs = row.t + QUARTER_MS;
    return {
      step,
      watts,
      toMs,
      minutes: Math.max(0, Math.round((toMs - nowMs) / 60_000)),
      socEnd: Math.round(row.soc),
      price: Math.round(row.p * 1000) / 1000,
      full,
    };
  }
  return { ...p, watts, full };
}

/** "De accu gaat laden uit het net: 2.400 W, tot 05:00." */
export function stepText(
  s: StepNow,
  why: string | null,
  zone: string,
  lang: TextLang
): string {
  const until =
    s.toMs === null
      ? ''
      : pick(
          lang,
          ` tot ${localTime(s.toMs, zone).hm}`,
          ` until ${localTime(s.toMs, zone).hm}`
        );
  const w = s.watts > 0 ? ` (${intText(s.watts, lang)} W)` : '';
  const does = pick(
    lang,
    {
      charge: `De accu laadt nu uit het net${w}`,
      help: 'De accu helpt nu het huis',
      hold: 'De accu bewaart nu zijn lading',
      supply: `De accu levert nu${w}`,
    }[s.step],
    {
      charge: `The battery now charges from the grid${w}`,
      help: 'The battery now helps the house',
      hold: 'The battery now keeps its charge',
      supply: `The battery now supplies${w}`,
    }[s.step]
  );
  return `${does}${until}.${why ? ` ${why}` : ''}`;
}

/**
 * What the battery can still give the house (kWh): from the charge down to
 * the lower limit, or to the reserve where that counts.
 */
export function kwhLeft(
  socPct: number,
  floorPct: number,
  capKwh: number,
  etaD: number
): number {
  const kwh = (Math.max(0, socPct - floorPct) / 100) * capKwh * etaD;
  return Math.round(kwh * 10) / 10;
}

/** This long a device has to run before the card says anything. */
export const DEAR_AFTER_MS = 3 * 60_000;
/** And it has used this much: setting a delayed start takes next to nothing. */
export const DEAR_LEAST_KWH = 0.01;
/** Later than this it is no news any more. */
export const DEAR_LATE_MS = 20 * 60_000;

/**
 * A device that can wait really began (and did not only blink): time to say
 * that later is cheaper. `watchedFrom`: since when the app watches; a run
 * that went on over a restart of the app is not new.
 */
export const reallyBegan = (
  s: WatchState,
  nowMs: number,
  watchedFrom: number
): boolean =>
  s.on &&
  s.startMs !== null &&
  s.startMs > watchedFrom &&
  (s.lastW ?? 0) >= ON_W &&
  s.kwh >= DEAR_LEAST_KWH &&
  nowMs - s.startMs >= DEAR_AFTER_MS &&
  nowMs - s.startMs <= DEAR_LATE_MS;

export interface DearStart {
  /** Whole cents, for the limit of the card. */
  cents: number;
  saving: number;
  costNow: number;
  costBest: number;
  bestTime: string;
  text: string;
}

/**
 * "Droger: nu starten kost € 0,52, vanavond 22:15 € 0,31. Wachten scheelt
 * € 0,21." Null when waiting saves nothing. `v`: the advice of just before
 * the start; of a device that runs there is none.
 */
export function dearStart(
  v: ApplianceView,
  nowMs: number,
  zone: string,
  lang: TextLang
): DearStart | null {
  const a = v.advice;
  if (a === null || a.goodNow || a.startMs <= nowMs) return null;
  const saving = shownSaving(a);
  if (saving <= 0) return null;
  const eur = (x: number): string => eurText(x, lang);
  const when = whenText(a.startMs, nowMs, zone, lang);
  return {
    cents: Math.round(saving * 100),
    saving,
    costNow: Number(a.nowCost.toFixed(2)),
    costBest: Number(a.cost.toFixed(2)),
    bestTime: when,
    text: pick(
      lang,
      `${v.name}: nu starten kost ${eur(a.nowCost)}, ${when} ${eur(a.cost)}. Wachten scheelt ${eur(saving)} (start over ${durText(a.startMs - nowMs, lang)}).`,
      `${v.name}: starting now costs ${eur(a.nowCost)}, ${when} ${eur(a.cost)}. Waiting saves ${eur(saving)} (start in ${durText(a.startMs - nowMs, lang)}).`
    ),
  };
}

/** Flow cards may change a setting this often in this time; then no more. */
export const FLOW_LIMIT = { max: 4, ms: 10 * 60_000 };

/**
 * Two flows that undo each other would go on for ever, each time with a new
 * plan. As `AwayFlowLimit`, for a change that is not the safe way round.
 */
export class FlowLimit {
  private at: number[] = [];

  allows(nowMs: number): boolean {
    this.at = this.at.filter(t => t <= nowMs && nowMs - t < FLOW_LIMIT.ms);
    if (this.at.length >= FLOW_LIMIT.max) return false;
    this.at.push(nowMs);
    return true;
  }
}
