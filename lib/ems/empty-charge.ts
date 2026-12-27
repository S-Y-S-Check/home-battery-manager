import { messageHead } from '../app-name';
import {
  broughtMs,
  CHARGE_SOON_MS,
  emptySince,
  HIGHER_MS,
  RISE_PCT,
  type BatteryWatch,
  type WatchLook,
} from './battery-watch';
import { decimalText } from './amount';
import { longDay, longWhen } from './words';
import { localTime } from './planner';
import { PROTECT_SOC } from './protect';
import { pick, type TextLang } from './text-lang';
import {
  readTonight,
  tonightSpan,
  type Tonight,
  type TonightBlock,
} from './tonight';

/**
 * 0.6.9 (owner, 23-12-2026, after a battery that stood empty for 36 hours
 * sank to 0 %): a battery that is empty, with no charge to come, gets a
 * little from the grid.
 *
 * 0.7.1 (owner, 25-12-2026): within a day, no longer after two. At "10 %" his
 * battery most likely holds some 0.3 to 0.5 kWh, and it uses 8 to 15 W of that
 * itself, which no meter shows. So from 12 hours on, in the cheapest half hour
 * that is over before the 24 hours are. The plan may use what came in; then it
 * is empty again, and there are at least 20 hours between two of these charges
 * (`APART_MS`). When it stays in, the next one comes once the battery itself
 * has used it up.
 *
 * It goes the way of "Laad vannacht" (`tonight.ts`): a block of one date in a
 * setting of its own (`emsEmptyBlock`), before every block of the week. Only
 * while Live steers; the choice `emsEmptyCharge` is on unless it is switched
 * off. The count is `drained` of battery-watch.ts, which survives a restart.
 *
 * A battery that takes nothing ends the block, not Live: the guard lets this
 * charge pass (`GuardInput.anyCharge`), and it is looked at here.
 *
 * 0.7.2 (owner, 27-12-2026): it stays away when the plan itself charges from
 * the grid within 6 hours after it (`planSoon`). Live that was switched on with
 * a battery that was empty for long charged it at 08:15 for 0.35 euro, and the
 * plan did at 12:15 for less. Never for longer than 30 hours after it was
 * empty: a plan can go on putting its charge off, or not be carried out.
 *
 * Pure: no Homey, no clock.
 */

export const EMPTY_CHARGE_KEY = 'emsEmptyCharge';
export const EMPTY_BLOCK_KEY = 'emsEmptyBlock';

/** On unless the user switched it off. */
export const readEmptyCharge = (raw: unknown): boolean => raw !== false;

const Q = 900_000;
const MIN = 60_000;
const HOUR = 60 * MIN;
/** So long empty before it is charged; and by then it is in it. */
export const EMPTY_CHARGE_AFTER_MS = 12 * HOUR;
export const EMPTY_CHARGE_BY_MS = 24 * HOUR;
/**
 * 0.7.1: at least so long after the last one: no more than one a day. When
 * that brought little, only for as long as it lasts (`broughtMs`).
 */
export const APART_MS = 20 * HOUR;
/** After a battery that took nothing: no new try within this. */
export const EMPTY_AGAIN_MS = 24 * HOUR;
/** 0.7.1: nor within this when the app could not ask it (no plan, no room). */
export const MISSED_AGAIN_MS = 2 * HOUR;
/** Too late already: a charge of the plan this soon is still waited for. */
const SOON_MS = HOUR;
/** 0.7.2: the plan itself charges so soon after it: then it stays away. */
export const PLAN_SOON_MS = 6 * HOUR;
/** 0.7.2: but so long after it was empty nothing is waited for any more. */
export const EMPTY_CHARGE_LAST_MS = 30 * HOUR;
/**
 * 0.7.2: to be charging by then it is decided this much sooner: the next
 * quarter but one, and a run or two that see that the plan did not charge.
 */
const DECIDE_MS = 45 * MIN;
/** The most it asks (W), and about what should end up in the cells (kWh). */
const MAX_W = 1200;
const KWH = 0.5;
/** This part of it is "about" (a round number of quarters). */
const ABOUT = 0.9;
/** Less than this (W) is no charging (`exec.ts`). */
const MIN_W = 100;
const MAX_QUARTERS = 12;
/** A plan run (every 5 minutes) must see the block before it begins. */
const LEAD_MS = 6 * MIN;
/** Without one known price: the hours that are cheap on most days. */
const NIGHT = ['00:00', '06:00'] as const;

/** More than its stand-by (W): the battery takes something. */
export const TAKES_W = 60;
/** The guard's usual time for a battery that does not follow. */
const NOTHING_MS = 8 * MIN;
/** So much (Wh in the cells, %) is a charge that worked. */
const TOOK_WH = 100;
const ROSE_PCT = 2;
/** The time between two looks that is counted at most (ms). */
const LOOK_MAX_MS = 10 * MIN;
/** Fewer looks while it was asked to charge say nothing about the battery. */
const LOOKS_MIN = 3;

/** What is stored: the block, and what was seen in it so far. */
export interface EmptyBlock extends Tonight {
  /** The charge just before it began (%): the sun may bring some first. */
  soc0: number | null;
  /** 0.7.1: the charge when it was set (%). */
  was?: number;
  /** Into the cells so far (Wh), at how many looks, and the last one (ms). */
  wh?: number;
  looks?: number;
  lookMs?: number;
  /** It takes nothing since (ms). */
  idle?: number;
  /** Before it began: a higher charge is shown since (ms). */
  higher?: number;
}

const fin = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/** The stored value; anything that is not one is null, never an error. */
export function readEmptyBlock(raw: unknown): EmptyBlock | null {
  const t = readTonight(raw);
  if (t === null) return null;
  const r = raw as Record<string, unknown>;
  const out: EmptyBlock = { ...t, soc0: fin(r.soc0) ? r.soc0 : null };
  for (const k of ['was', 'wh', 'looks', 'lookMs', 'idle', 'higher'] as const) {
    if (fin(r[k])) out[k] = r[k];
  }
  return out;
}

// --- When, and how much ------------------------------------------------------

export interface EmptyDue extends Pick<WatchLook, 'rows' | 'busy'> {
  watch: BatteryWatch;
  nowMs: number;
  /** The charge now, and its lower limit (%). */
  soc: number;
  floorPct: number;
  capKwh: number;
}

/** 0.7.1: it is time for a small charge, and what to reckon with. */
export interface EmptyWindow {
  /** The charge is in it by then (ms). */
  byMs: number;
  /** The plan expects the sun to bring some before that, from (ms). */
  sunMs: number | null;
}

type EmptyNow = Omit<EmptyDue, 'rows'>;

/**
 * 0.7.1: the first moment it may be, and when it has to be over (ms); 0.7.2:
 * and from when on nothing is waited for any more. Live that was switched on
 * later (`off`) still has 6 hours for the plan.
 */
function emptyTimes(i: EmptyNow): [number, number, number] | null {
  const { topped, tried, missed, off } = i.watch;
  const since = emptySince(i.watch, i.soc, i.floorPct, i.capKwh);
  if (since === null) return null;
  const old = -Infinity;
  const apart = Math.min(APART_MS, broughtMs(i.watch));
  const byMs = Math.max(
    since + EMPTY_CHARGE_BY_MS,
    (topped ?? old) + apart + EMPTY_CHARGE_BY_MS - APART_MS,
    (tried ?? old) + EMPTY_AGAIN_MS + EMPTY_CHARGE_AFTER_MS
  );
  return [
    Math.max(
      since + EMPTY_CHARGE_AFTER_MS,
      (topped ?? old) + apart,
      (tried ?? old) + EMPTY_AGAIN_MS,
      (missed ?? old) + MISSED_AGAIN_MS
    ),
    byMs,
    Math.max(
      since + EMPTY_CHARGE_LAST_MS - DECIDE_MS,
      byMs + SOON_MS,
      (off ?? old) + PLAN_SOON_MS
    ),
  ];
}

/** Until when a charge that begins is in time (ms); too late already: soon. */
const inTime = (byMs: number, nowMs: number): number =>
  nowMs < byMs ? byMs : nowMs + SOON_MS;

/** 0.7.1: is it "Laad vannacht" that charges it, and in time (0.7.2: 30 h)? */
export function tonightHelps(
  t: Tonight | null,
  i: EmptyNow,
  zone: string
): boolean {
  const span = t === null ? null : tonightSpan(t, zone);
  const times = emptyTimes(i);
  if (span === null || times === null) return span !== null;
  const [, byMs, lastMs] = times;
  return span.startMs < Math.min(inTime(byMs, i.nowMs), lastMs + DECIDE_MS);
}

/** A quarter in which it charges from the grid. */
const fromGrid = (r: { a: string }): boolean => /^G\d/.test(r.a);

/**
 * Empty for 12 hours, and nothing brings enough before the 24 hours are over:
 * not the plan, the weekly schedule or "Laad vannacht" (all in `rows`). The
 * sun is waited for as long as there is time (`chooseEmptyCharge`). A plan
 * that knows nothing (no rows) says nothing. Null: not now.
 */
export function emptyChargeDue(i: EmptyDue): EmptyWindow | null {
  const times = emptyTimes(i);
  if (times === null || i.nowMs < times[0]) return null;
  const [, byMs, lastMs] = times;
  const ahead = i.rows.filter(r => r.t + Q > i.nowMs);
  if (ahead.length === 0) return null;
  // 0.7.2: what the plan promises counts no more, only what it does.
  if (i.nowMs > lastMs) return i.busy === true ? null : { byMs, sunMs: null };
  const goal = Math.max(i.soc, i.floorPct) + RISE_PCT;
  const k = ahead.findIndex(r => r.soc >= goal);
  let sunMs: number | null = null;
  if (k >= 0 && ahead[k]!.t < inTime(byMs, i.nowMs)) {
    if (ahead.slice(0, k + 1).some(fromGrid)) return null;
    if (i.nowMs < byMs) sunMs = ahead[k]!.t;
  }
  return { byMs, sunMs };
}

/** 0.7.2: the plan itself charges soon after the moment of the small charge. */
export interface PlanSoon {
  /** From when on (ms). */
  startMs: number;
  /** False: too late for this battery, so it does not wait for it. */
  wait: boolean;
}

/**
 * 0.7.2: does the plan itself charge from the grid within 6 hours after
 * `startMs`, the moment of the small charge? Only a real block counts: quarters
 * after each other that bring at least as much as the small one, as the plan
 * reckons (so with the group, the cold and the user's own limit). `mine`: the
 * quarters in `rows` that are the small charge itself (`emptyQuarters`).
 *
 * Not waited for by a battery that sinks already (`PROTECT_SOC`), nor when it
 * begins too late to charge it in time after all, should it not come.
 */
export function planSoon(
  i: EmptyDue,
  startMs: number,
  mine: readonly number[] = []
): PlanSoon | null {
  const times = emptyTimes(i);
  if (times === null) return null;
  const ahead = i.rows.filter(r => r.t + Q > i.nowMs);
  if (i.nowMs > times[2]) {
    const next = ahead.find(r => fromGrid(r) && !mine.includes(r.t));
    return next && next.t - startMs <= PLAN_SOON_MS
      ? { startMs: next.t, wait: false }
      : null;
  }
  let from: number | null = null;
  let soc = Math.max(i.soc, i.floorPct);
  let soc0 = soc;
  for (const r of ahead) {
    if (!fromGrid(r) || mine.includes(r.t)) from = null;
    else {
      if (from === null) {
        from = r.t;
        soc0 = soc;
      }
      const more = r.soc - soc0;
      if (more >= RISE_PCT && (more / 100) * i.capKwh >= KWH * ABOUT) {
        // One that began already must charge it: a full group may not let it.
        const real = from > i.nowMs || i.busy === true;
        if (!real || from - startMs > PLAN_SOON_MS) return null;
        const wait = from <= times[2] && i.soc >= PROTECT_SOC;
        return { startMs: from, wait };
      }
    }
    soc = r.soc;
  }
  return null;
}

/**
 * 0.7.2: the small charge is set, and by now the plan charges after it: from
 * when on (ms). Null: it stays. Not once it began, and not a second time: a
 * plan that goes to and fro must not take the charge away every time.
 */
export function planInstead(
  t: EmptyBlock,
  i: EmptyDue,
  zone: string,
  mine: readonly number[]
): number | null {
  const from = tonightSpan(t, zone)?.startMs ?? 0;
  const told = i.watch.waits !== undefined;
  if (told || t.begun === 1 || i.nowMs >= from) return null;
  const soon = planSoon(i, from, mine);
  return soon?.wait === true && soon.startMs > from ? soon.startMs : null;
}

export interface EmptyChoiceInput {
  nowMs: number;
  zone: string;
  /** Known prices per quarter (€/kWh), past quarters too. */
  prices: ReadonlyArray<{ t: number; p: number }>;
  /** The guess for quarters without one, as the plan has it. */
  guess?: (t: number) => number | null;
  socPct: number;
  /** The share of the power that ends up in the cells (0–1). */
  etaC: number;
  /** The user's own maximum charge power, or the device's when lower (W). */
  chargeW: number;
  /** The least of cold, group and the user's own limit in quarter t (W). */
  capW?: (t: number, socPct: number) => number;
  /** 0.7.1: when it has to be over (ms), and the sun that is expected. */
  byMs: number;
  sunMs?: number | null;
}

export interface EmptyChoice {
  block: TonightBlock;
  startMs: number;
  endMs: number;
  w: number;
  /** Into the cells (kWh). */
  kwh: number;
  /**
   * `guessed`: by the guess of the plan (`price-guess.ts`), or else by
   * today's price at that hour; `none`: no price is known.
   */
  prices: 'known' | 'guessed' | 'none';
  /** 0.7.1: too late already: as soon as it can. */
  late?: true;
}

/**
 * The cheapest stretch that is over in time (0.7.1: `byMs`), of the coming 12
 * hours; when there is none, the next one that can be. Null: none will do
 * (yet).
 *
 * With sun to come: the cheapest after it, or before it when that would be
 * too late; not chosen until it is about to begin, so that the sun has had
 * its chance.
 */
export function chooseEmptyCharge(i: EmptyChoiceInput): EmptyChoice | null {
  const { nowMs, zone, byMs } = i;
  const sunMs = i.sunMs ?? null;
  const w = Math.floor(Math.min(MAX_W, i.chargeW));
  if (!(w >= MIN_W) || !(i.etaC > 0)) return null;
  const hmOf = (t: number): string => localTime(t, zone).hm;
  const known = new Map(i.prices.map(x => [x.t, x.p]));
  const atHm = new Map(i.prices.map(x => [hmOf(x.t), x.p]));
  const end = nowMs + CHARGE_SOON_MS;
  const ends = Math.floor(end / Q) * Q - Q;
  const none = i.prices.length === 0 && (i.guess?.(ends) ?? null) === null;
  const usual =
    i.prices.reduce((s, x) => s + x.p, 0) / Math.max(1, i.prices.length);
  const first = nowMs + LEAD_MS;
  interface Found {
    choice: EmptyChoice;
    eur: number;
  }
  let best: Found | null = null;
  let early: Found | null = null; // before the sun
  let late: Found | null = null; // the first that is too late
  for (let s = first - (first % Q) + Q; s < end && late === null; s += Q) {
    let kwh = 0;
    let eur = 0;
    let guessed = false;
    let e = s;
    for (let n = 0; n < MAX_QUARTERS && kwh < KWH * ABOUT; n++, e += Q) {
      const got = Math.min(w, i.capW?.(e, i.socPct) ?? Infinity);
      if (e + Q > end || !(got >= MIN_W)) break;
      const hm = hmOf(e);
      const p = none
        ? hm >= NIGHT[0] && hm < NIGHT[1]
          ? 0
          : 1
        : (known.get(e) ?? i.guess?.(e) ?? atHm.get(hm) ?? usual);
      guessed ||= !known.has(e);
      eur += (got / 4000) * p;
      kwh += (got / 4000) * i.etaC;
    }
    if (kwh < KWH * ABOUT) continue;
    const before = sunMs !== null && s < sunMs;
    const than = e > byMs ? late : before ? early : best;
    // The cheapest per kWh; as cheap: the first, the battery is waiting.
    if (than !== null && eur / kwh >= than.eur - 1e-9) continue;
    const from = localTime(s, zone);
    const block: TonightBlock = {
      days: [],
      date: from.date,
      from: from.hm,
      to: hmOf(e),
      action: { kind: 'charge', w },
    };
    // A time that comes twice or not at all when the clock changes.
    const span = tonightSpan({ block }, zone);
    if (
      span?.startMs !== s ||
      span.endMs !== e ||
      span.quarters !== (e - s) / Q
    ) {
      continue;
    }
    const found: Found = {
      eur: eur / kwh,
      choice: {
        block,
        startMs: s,
        endMs: e,
        w,
        kwh: Math.round(kwh * 10) / 10,
        prices: none ? 'none' : guessed ? 'guessed' : 'known',
        ...(e > byMs ? { late: true as const } : {}),
      },
    };
    if (e > byMs) late = found;
    else if (before) early = found;
    else best = found;
  }
  const found = best ?? early ?? late;
  if (found === null) return null;
  const wait = sunMs !== null || found === late;
  return wait && found.choice.startMs > first + Q ? null : found.choice;
}

/**
 * The quarters of this charge in a plan that counts with it: the block, and
 * what the plan charges right before and after it. With the block set, a bit
 * more can pay, and a battery that takes nothing is the same battery then.
 */
export function emptyQuarters(
  rows: ReadonlyArray<{ t: number; a: string }>,
  isBlock: (i: number) => boolean
): number[] {
  const at = rows.findIndex((_r, i) => isBlock(i));
  if (at < 0) return [];
  const g = (i: number): boolean => fromGrid(rows[i] ?? { a: '' });
  let from = at;
  let to = at;
  while (g(from - 1)) from--;
  while (g(to + 1) || isBlock(to + 1)) to++;
  return rows.slice(from, to + 1).map(r => r.t);
}

// --- While it is set ---------------------------------------------------------

export interface EmptyLook {
  nowMs: number;
  zone: string;
  /** Live is chosen, and the option is on. */
  steers: boolean;
  /** "Laad vannacht" is set, and charges it in time. */
  tonight: boolean;
  /** The charge (%), null when it is not known. */
  soc: number | null;
  floorPct: number;
  /** The battery's plug and its cells (W, + = charging). */
  socketW: number | null;
  cellsW: number | null;
  /** What the battery was asked since the last run (W); null: nothing. */
  askedW: number | null;
  /** That was this charge, also in a quarter the plan put before it. */
  mine: boolean;
  etaC: number;
}

/**
 * Why the block is no more. `dropped`: not needed any more, or the app does
 * not steer; `took`: it charged; `nothing`: the battery took nothing;
 * `missed`: the app could not ask it (no plan, the battery away).
 */
export type EmptyEnd = 'dropped' | 'took' | 'nothing' | 'missed';

/** One plan run while the block is set, before the plan is made. */
export function emptyChargeStep(
  t: EmptyBlock,
  l: EmptyLook
): { block: EmptyBlock; end: EmptyEnd | null } {
  const now = l.nowMs;
  const span = tonightSpan(t, l.zone);
  // A block further away than it can be chosen was never one of this charge.
  if (
    !l.steers ||
    span === null ||
    span.startMs - t.atMs > CHARGE_SOON_MS ||
    span.endMs <= t.atMs
  ) {
    return { block: t, end: 'dropped' };
  }
  const s: EmptyBlock = { ...t };
  // 0.7.1: a bit of sun is no charge (`RISE_PCT`).
  const low = !fin(l.soc) || l.soc < (t.was ?? l.floorPct) + RISE_PCT;
  if (low) delete s.higher;
  else s.higher ??= now;
  // One look that is higher may be wrong: it must last (`HIGHER_MS`).
  const empty = low || now - s.higher! < HIGHER_MS;
  if (t.begun !== 1 && fin(l.soc) && low) s.soc0 = l.soc;
  // From the last look on, or from its begin at the first one in it.
  const begins = t.lookMs ?? span.startMs;
  const asked =
    (l.mine || now >= span.startMs) && fin(l.askedW) && l.askedW > 0;
  const rose = fin(l.soc) && fin(s.soc0) && l.soc >= s.soc0 + ROSE_PCT;
  if (asked) {
    s.begun = 1;
    const plug = fin(l.socketW) ? l.socketW : null;
    const cells = fin(l.cellsW) ? l.cellsW : null;
    const takes =
      rose ||
      (plug !== null && plug > TAKES_W) ||
      (cells !== null && cells > TAKES_W);
    if (plug === null && cells === null && !rose) delete s.idle;
    else {
      const w = Math.max(plug === null ? 0 : plug * l.etaC, cells ?? 0);
      const ms = Math.min(LOOK_MAX_MS, now - begins);
      if (takes) s.wh = (t.wh ?? 0) + (w * Math.max(0, ms)) / HOUR;
      // Told to charge less by the group or by the user's own limit: that is
      // no battery that takes nothing.
      if (l.askedW! >= t.w - 50) s.looks = (t.looks ?? 0) + 1;
      if (takes) delete s.idle;
      else s.idle ??= now;
    }
  }
  if (asked || now >= span.startMs) s.lookMs = now;
  const took = rose || (s.wh ?? 0) >= TOOK_WH;
  if (now >= span.endMs) {
    const fault = !took && (s.looks ?? 0) >= LOOKS_MIN;
    return { block: s, end: took ? 'took' : fault ? 'nothing' : 'missed' };
  }
  if (s.idle !== undefined && now - s.idle >= NOTHING_MS) {
    return { block: s, end: 'nothing' };
  }
  // Charged by the sun, the user or itself before it began.
  if (s.begun !== 1 && (l.tonight || !empty)) {
    return { block: s, end: 'dropped' };
  }
  return { block: s, end: null };
}

// --- The words ---------------------------------------------------------------

/** Since when it is empty, and whether that is the whole sentence. */
function sinceText(
  watch: BatteryWatch,
  elseMs: number,
  zone: string,
  lang: TextLang
): { since: string; still: boolean } {
  const { drained, empty, topped } = watch;
  // The last small charge was after that, and nothing worth it since.
  const again = topped !== undefined && topped > (drained ?? topped);
  // At its limit all that time: no sun in between, and always seen.
  const still = !again && (empty ?? Infinity) - (drained ?? 0) < 2 * HOUR;
  const since0 = again ? topped : still ? empty : drained;
  const from = longWhen(since0 ?? elseMs, zone, lang);
  const since = again
    ? pick(
        lang,
        `De accu kreeg ${from} een beetje lading en is daarna niet echt geladen`,
        `The battery got a little charge on ${from} and has not really charged since`,
        `De accu kreeg ${from} een slokje en is daarna niet echt geladen`,
        `The battery got a little sip on ${from} and has not really charged since`
      )
    : still
      ? pick(
          lang,
          `De accu is al leeg sinds ${from}`,
          `The battery has been empty since ${from}`,
          `De accu staat al droog sinds ${from}`,
          `The battery has been running on empty since ${from}`
        )
      : pick(
          lang,
          `De accu raakte ${from} leeg en is daarna niet echt geladen`,
          `The battery ran empty on ${from} and has not really charged since`,
          `De accu stond ${from} droog en is daarna niet echt geladen`,
          `The battery ran dry on ${from} and has not really charged since`
        );
  return { since, still };
}

/**
 * 0.7.1: `byMs`: the end of the time in which it had to be. `short`: the whole
 * of it was told a few days ago (`TOLD_MS`).
 *
 * 0.7.2: `plan`: what the plan does: charge nothing for the time being
 * (`none`), nothing any more after the app said that it would (`gone`), or too
 * late to go on waiting for (`late`).
 */
export function emptyChargeText(
  hm: string,
  c: EmptyChoice,
  watch: BatteryWatch,
  byMs: number,
  zone: string,
  lang: TextLang,
  short = false,
  planDoes: 'none' | 'gone' | 'late' = 'none'
): string {
  const { since, still } = sinceText(watch, c.startMs, zone, lang);
  const day = longDay(localTime(c.startMs, zone).date, lang);
  const a = localTime(c.startMs, zone).hm;
  const b = localTime(c.endMs, zone).hm;
  const by = localTime(byMs - (byMs % Q), zone).hm;
  const kwh = decimalText(c.kwh, 1, lang);
  const why =
    c.late === true
      ? pick(lang, 'zodra het kan', 'as soon as it can')
      : {
          known: pick(
            lang,
            `het goedkoopste moment tot ${by}`,
            `the cheapest moment until ${by}`
          ),
          guessed: pick(
            lang,
            `waarschijnlijk het goedkoopste moment tot ${by} (de prijs van die uren is nog niet bekend)`,
            `probably the cheapest moment until ${by} (the price of those hours is not known yet)`
          ),
          none: pick(
            lang,
            'zonder naar de prijs te kijken, want die is nu niet bekend',
            'without looking at the price, as that is not known now'
          ),
        }[c.prices];
  const plan = {
    none: pick(
      lang,
      'en het plan laadt de komende uren niet',
      'and the plan does not charge in the coming hours'
    ),
    gone: pick(
      lang,
      'en het plan laadt de komende uren toch niet',
      'and the plan does not charge in the coming hours after all'
    ),
    late: pick(
      lang,
      'en het laden uit het plan laat te lang op zich wachten',
      'and the plan’s charge is too long in coming'
    ),
  }[planDoes];
  const what = short
    ? pick(
        lang,
        `Daarom laadt de app hem weer een beetje bij: ± ${kwh} kWh, ${day} van ${a} tot ${b}, ${why}.`,
        `So the app tops it up a little again: ± ${kwh} kWh, ${day} from ${a} to ${b}, ${why}.`,
        `Tijd voor weer een slokje: ${day} van ${a} tot ${b} krijgt hij ± ${kwh} kWh, ${why}. 🔋`,
        `Time for another little sip: on ${day} from ${a} to ${b} it gets ± ${kwh} kWh, ${why}. 🔋`
      )
    : pick(
        lang,
        `Daarom laadt de app hem een beetje bij, zodat hij niet verder zakt: ± ${kwh} kWh, ${day} van ${a} tot ${b}, ${why}. Uitzetten kan op tab Sturing.`,
        `So the app tops it up a little, to keep it from sinking further: ± ${kwh} kWh, ${day} from ${a} to ${b}, ${why}. You can switch this off on the Steering tab.`,
        `Tijd voor een slokje, zodat hij niet verder zakt: ${day} van ${a} tot ${b} krijgt hij ± ${kwh} kWh, ${why}. Liever niet? Uitzetten kan op tab Sturing. 🔋`,
        `Time for a little sip, to keep it from sinking further: on ${day} from ${a} to ${b} it gets ± ${kwh} kWh, ${why}. Not keen? You can switch this off on the Steering tab. 🔋`
      );
  const comma = still ? '' : ',';
  return `${messageHead(hm, lang)}${since}${comma} ${plan}. ${what}`;
}

/**
 * 0.7.2: it waits for the plan, that charges from `planMs` on (`planSoon`).
 * `setMs`: the small charge was set for then already, and that was told.
 */
export function emptyWaitText(
  hm: string,
  planMs: number,
  watch: BatteryWatch,
  zone: string,
  lang: TextLang,
  setMs: number | null = null
): string {
  const { since } = sinceText(watch, planMs, zone, lang);
  // "Around": every plan run may move it a bit, and it is told once.
  const { date, hm: from } = localTime(planMs, zone);
  const at = `${longDay(date, lang)} ${pick(lang, 'rond', 'around')} ${from}`;
  const was = setMs === null ? '' : longWhen(setMs, zone, lang);
  const what =
    setMs === null
      ? pick(
          lang,
          `Het plan laadt hem ${at} uit het net. Daarom laadt de app hem nu niet apart bij. Gaat het laden niet door, dan doet de app dat alsnog.`,
          `The plan charges it from the grid on ${at}. So the app does not top it up separately now. If that charge does not happen, the app will do it after all.`,
          `Volgens het plan krijgt hij ${at} een flinke teug uit het net, dus een slokje vooraf is niet nodig. Gaat dat niet door, dan krijgt hij het slokje alsnog. 🔋`,
          `According to the plan it gets a good drink from the grid on ${at}, so there is no need for a little sip before that. If that does not happen, it still gets its sip. 🔋`
        )
      : pick(
          lang,
          `Het plan laadt hem ${at} zelf uit het net. Daarom gaat het beetje bijladen van ${was} niet door. Gaat het laden niet door, dan laadt de app hem alsnog bij.`,
          `The plan itself charges it from the grid on ${at}. So the little top-up of ${was} is off. If that charge does not happen, the app still tops it up.`,
          `Volgens het plan krijgt hij ${at} een flinke teug uit het net, dus het slokje van ${was} gaat niet door. Komt die teug er niet, dan krijgt hij het slokje alsnog. 🔋`,
          `According to the plan it gets a good drink from the grid on ${at}, so the little sip of ${was} is off. If that does not happen, it still gets its sip. 🔋`
        );
  return `${messageHead(hm, lang)}${since}. ${what}`;
}

/** May be a fault of the battery: no joke, also in the playful tone. */
export function emptyNothingText(hm: string, lang: TextLang): string {
  return `${messageHead(hm, lang)}${pick(
    lang,
    'De lege accu kreeg de opdracht een beetje bij te laden, maar nam (bijna) niets op. De app is ermee gestopt en stuurt verder volgens het plan. Kijk in de app van de fabrikant of er een storing staat; deze app kan dat niet zien. Op zijn vroegst over 24 uur probeert de app het opnieuw.',
    'The empty battery was told to charge a little, but took in (almost) nothing. The app has stopped that and keeps steering by the plan. Check the manufacturer’s app for a fault; this app cannot see that. The app tries again in 24 hours at the earliest.',
    'Let op: de lege accu kreeg de opdracht een beetje bij te laden, maar nam (bijna) niets op. De app is ermee gestopt en stuurt verder volgens het plan. Kijk jij even in de app van de fabrikant of er een storing staat? Deze app kan dat niet zien. Op z’n vroegst over 24 uur probeert de app het opnieuw. ⚠️',
    'Heads up: the empty battery was told to charge a little, but took in (almost) nothing. The app has stopped that and keeps steering by the plan. Could you check the manufacturer’s app for a fault? This app cannot see that. The app tries again in 24 hours at the earliest. ⚠️'
  )}`;
}
