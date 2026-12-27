import { localTime } from './planner';
import {
  actionText,
  constraintsFor,
  readSchedule,
  type Schedule,
  type ScheduleBlock,
} from './schedule';
import { pick, type TextLang } from './text-lang';

/**
 * 0.6.9: "Laad vannacht", a button on tab Overview: charge the battery full
 * once, this night (22:00–07:00), in the cheapest stretch that still fills
 * it. The app chooses the times; the power is the user's own maximum.
 *
 * Kept as a setting of its own (`emsTonight`), not in the weekly schedule: a
 * page that stood open saves that schedule as a whole and would wipe it, and
 * the first block of the schedule wins, so a block put behind another one
 * would do nothing. The plan puts this one first (`withTonight`). Once it is
 * over it counts for nothing and the next run clears it.
 *
 * Its end is an estimate. A battery that is not full then goes on per quarter
 * (`tonightGoOn`), at the latest until 07:00 (owner, 23-12-2026: "liever
 * langer doorladen dan een fout of te kort laden").
 *
 * Pure: no Homey, no clock.
 */

export const TONIGHT_KEY = 'emsTonight';

/** The night the button is about, in local time. */
export const NIGHT_FROM = '22:00';
export const NIGHT_TO = '07:00';

const Q = 900_000;
const MIN = 60_000;
const HOUR = 3_600_000;
/** The next plan run has to see the block before its first quarter. */
const LEAD_MS = 2 * MIN;
/**
 * Quarters in hand after the one it should be full in, for a battery that
 * charges slower near full or pauses to balance its cells (owner, 23-12-2026:
 * rather charging on than ending too early). Never past NIGHT_TO.
 */
const SPARE = 2;
/** Less night left than this: the next night. */
const LEAST_NIGHT_MS = HOUR;
/** An older charge says nothing about now. */
export const SOC_OLD_MS = 10 * MIN;
/** Windows that fill the battery within this of the fullest are as good. */
const AS_FULL_PCT = 2;
/** So close to its upper limit (%) the battery is full. */
const FULL_PCT = 0.05;
/** The last run before the end of the block (runs come every 5 minutes). */
const LAST_MS = 5 * MIN;

/**
 * The last percents before full, for the estimate of this block only: from
 * this charge on at most this power (W), and which share of it shows in the
 * %. Measured per minute on a S2400 with 7.2 kWh in the night of 23-12-2026,
 * at its plug: about 590 W at 98 % for 13 minutes (by the power alone that
 * would be 8), then from 480 down to 135 W at 99 % for 11 minutes; there it
 * stopped by itself, at 100 %. On 4 and 7-12 it was quicker. The planner
 * keeps `NEAR_FULL` (plan-settings.ts).
 */
export const TONIGHT_TOP: ReadonlyArray<readonly [number, number, number]> = [
  [0.97, 590, 1],
  [0.98, 590, 0.62],
  [0.99, 250, 1.73],
];
/** From the press to the start of the night it is about, at most. */
const FAR_MS = 48 * HOUR;

export interface TonightBlock extends ScheduleBlock {
  date: string;
  action: { kind: 'charge'; w: number };
}

/** What is stored. */
export interface Tonight {
  id: string;
  block: TonightBlock;
  /** When the button was pressed (ms). */
  atMs: number;
  /** The power asked for (W). */
  w: number;
  /** The charge expected at the end (%), or null. */
  endSoc: number | null;
  /** 1: the message that it does not charge was given (once per block). */
  told?: 1;
  /** 1: the battery was charging in it already. */
  begun?: 1;
  /** 1: the battery was full in it: it does not go on after its end. */
  full?: 1;
  /** 1: it took nothing near the end, and was not nearly full: the same. */
  none?: 1;
}

/** The stored value; anything that is not one is null, never an error. */
export function readTonight(raw: unknown): Tonight | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const block = readSchedule({ base: 'ems', blocks: [r.block] }).schedule
    .blocks[0];
  if (
    block?.date === undefined ||
    block.action.kind !== 'charge' ||
    typeof r.id !== 'string' ||
    r.id === '' ||
    typeof r.atMs !== 'number' ||
    !Number.isFinite(r.atMs)
  ) {
    return null;
  }
  const { date, from, to, action } = block;
  const soc = r.endSoc;
  return {
    id: r.id,
    block: { days: [], date, from, to, action },
    atMs: r.atMs,
    w: action.w,
    endSoc:
      typeof soc === 'number' && soc >= 0 && soc <= 100
        ? Math.round(soc)
        : null,
    ...(r.told === 1 ? { told: 1 as const } : {}),
    ...(r.begun === 1 ? { begun: 1 as const } : {}),
    ...(r.full === 1 ? { full: 1 as const } : {}),
    ...(r.none === 1 ? { none: 1 as const } : {}),
  };
}

export interface Span {
  startMs: number;
  endMs: number;
}

/** Its first moment and its end (ms), as the schedule counts it; or null. */
export function tonightSpan(
  t: Pick<Tonight, 'block'>,
  zone: string
): (Span & { quarters: number }) | null {
  // From before that date began to after the morning behind it, in any zone.
  const from = Date.parse(t.block.date) - 14 * HOUR;
  const held = constraintsFor(
    { base: 'ems', blocks: [t.block] },
    from,
    (74 * HOUR) / Q,
    zone
  ).flatMap((c, i) => (c === null ? [] : [from + i * Q]));
  return held.length === 0
    ? null
    : {
        startMs: held[0]!,
        endMs: held.at(-1)! + Q,
        quarters: held.length,
      };
}

/** 07:00 of the night it is in (ms): it never goes on after that. */
function nightEnd(span: Span, zone: string): number {
  let t = span.endMs;
  const far = span.startMs + 12 * HOUR;
  while (t < far && localTime(t, zone).hm !== NIGHT_TO) t += Q;
  return t < far ? t : span.endMs;
}

/**
 * Over (or never of this night): it counts for nothing any more. Not yet at
 * the end of its hours while the battery was not full: see `tonightGoOn`.
 */
export function tonightOver(t: Tonight, nowMs: number, zone: string): boolean {
  const span = tonightSpan(t, zone);
  if (span === null || span.startMs - t.atMs > FAR_MS || span.endMs <= t.atMs) {
    return true;
  }
  if (nowMs < span.endMs) return false;
  return t.full === 1 || t.none === 1 || nowMs >= nightEnd(span, zone);
}

/**
 * The block after one look, once per plan run in Live, before the plan is
 * made. A battery that is not full in the last minutes gets a quarter more,
 * at the latest until 07:00, also when it pauses near full. After a run that
 * was missed (a restart) it goes on from the quarter of now. Not for one that
 * takes nothing while it was not nearly full: there the guard's rules hold.
 */
export function tonightGoOn(
  t: Tonight,
  l: {
    nowMs: number;
    zone: string;
    /** The charge (%), null when it is not known: then it is not full. */
    soc: number | null;
    maxSocPct: number;
    /** It is asked to charge and takes nothing. */
    idle: boolean;
    /** It is or was nearly full in this charge (`near-full.ts`). */
    nearFull: boolean;
  }
): Tonight {
  const { nowMs, zone, soc } = l;
  const span = tonightSpan(t, zone);
  if (span === null || nowMs < span.startMs || tonightOver(t, nowMs, zone)) {
    return t;
  }
  if (t.full === 1) return t;
  if (soc !== null && soc >= Math.min(100, l.maxSocPct) - FULL_PCT) {
    return { ...t, full: 1 };
  }
  if (nowMs < span.endMs - LAST_MS) return t;
  const { none: _none, ...rest } = t;
  if (l.idle && !l.nearFull) return { ...t, none: 1 };
  const last = nightEnd(span, zone);
  let end = Math.max(span.endMs, nowMs - (nowMs % Q)) + Q;
  // A time that comes twice when the clock changes: the next that is right.
  for (; end <= last; end += Q) {
    const next: Tonight = {
      ...rest,
      block: { ...t.block, to: localTime(end, zone).hm },
    };
    const s = tonightSpan(next, zone);
    if (
      s?.startMs === span.startMs &&
      s.endMs === end &&
      s.quarters === (end - span.startMs) / Q
    ) {
      return next;
    }
  }
  return rest;
}

/**
 * The schedule with this block first, so that it wins from every other.
 * `empty`: it is the small charge for an empty battery (`empty-charge.ts`).
 */
export function withTonight(
  schedule: Schedule,
  t: Pick<Tonight, 'block'>,
  empty = false
): Schedule {
  const { block } = t;
  const mark = {
    own: true as const,
    ...(empty ? { empty: true as const } : {}),
  };
  return {
    ...schedule,
    blocks: [
      { ...block, action: { ...block.action, ...mark } },
      ...schedule.blocks,
    ],
  };
}

/** The blocks of the weekly schedule it goes before, in words; or null. */
export function tonightOverrides(
  schedule: Schedule,
  span: Span,
  zone: string,
  lang: TextLang = 'nl'
): string | null {
  const n = Math.round((span.endMs - span.startMs) / Q);
  const names: string[] = [];
  const hit = new Set<number>();
  // The first block that holds wins, so ask per block what is left for it.
  const per = schedule.blocks.map(b =>
    constraintsFor({ base: 'ems', blocks: [b] }, span.startMs, n, zone)
  );
  for (let i = 0; i < n; i++) {
    const k = per.findIndex(c => c[i] !== null);
    if (k < 0 || hit.has(k)) continue;
    hit.add(k);
    const b = schedule.blocks[k]!;
    names.push(
      pick(
        lang,
        `blok ${k + 1} (${b.from}–${b.to}, ${actionText(b.action, lang)})`,
        `block ${k + 1} (${b.from}–${b.to}, ${actionText(b.action, lang)})`
      )
    );
  }
  return names.length === 0 ? null : names.join(pick(lang, ' en ', ' and '));
}

// --- Choosing the hours ------------------------------------------------------

export interface TonightInput {
  nowMs: number;
  zone: string;
  /** Known prices per quarter (€/kWh), past quarters too. */
  prices: ReadonlyArray<{ t: number; p: number }>;
  /** The guess for quarters without one, as the plan has it. */
  guess?: (t: number) => number | null;
  /** The real charge now (%), also when it is below the lower limit. */
  socPct: number | null;
  socAgeMs: number | null;
  /** The plan's charge (%) at the start of quarter t; null: not planned. */
  socAt?: (t: number) => number | null;
  capKwh: number;
  /** The plan never counts with less than this (%). */
  minSocPct: number;
  maxSocPct: number;
  /** The share of the power that ends up in the cells (0–1). */
  etaC: number;
  /** The user's own maximum charge power (W). */
  chargeW: number;
  /** How fast it still charges near full (`TONIGHT_TOP`). */
  nearFull: ReadonlyArray<readonly [number, number, number?]>;
  /** The least of cold, group and the user's own limit in quarter t (W). */
  capW?: (t: number, socPct: number) => number;
}

export type TonightRefusal =
  'soc_unknown' | 'soc_old' | 'full' | 'no_time' | 'no_window';

export interface TonightChoice {
  ok: true;
  block: TonightBlock;
  startMs: number;
  endMs: number;
  w: number;
  startSoc: number;
  endSoc: number;
  kwh: number;
  /** What it costs (€); null when a price of it is not known yet. */
  eur: number | null;
  /**
   * `guessed`: tonight's are not all there yet, so chosen by the guess of
   * the plan (`price-guess.ts`), or else by today's at that hour. `none`: not
   * one price is known.
   */
  prices: 'known' | 'guessed' | 'none';
  /** Full by the end of it. */
  full: boolean;
}

interface Window {
  s: number;
  e: number;
  soc0: number;
  soc: number;
  kwh: number;
  eur: number;
  guessed: boolean;
}

/** The night to charge in: from its first free quarter to its end (ms). */
function nightOf(nowMs: number, zone: string): { from: number; to: number } {
  let first = nowMs - (nowMs % Q) + Q;
  if (first - nowMs < LEAD_MS) first += Q;
  const at = (t: number): string => localTime(t, zone).hm;
  let to = first + LEAST_NIGHT_MS;
  while (at(to) !== NIGHT_TO) to += Q;
  let from = to - Q;
  while (from > first && at(from) !== NIGHT_FROM) from -= Q;
  return { from, to };
}

export function chooseTonight(
  i: TonightInput
): TonightChoice | { ok: false; why: TonightRefusal } {
  const no = (why: TonightRefusal) => ({ ok: false as const, why });
  const { nowMs, zone, socPct, maxSocPct: full } = i;
  if (socPct === null || !Number.isFinite(socPct)) return no('soc_unknown');
  if (i.socAgeMs === null || i.socAgeMs > SOC_OLD_MS) return no('soc_old');
  const night = nightOf(nowMs, zone);
  const hmOf = (t: number): string => localTime(t, zone).hm;
  const known = new Map(i.prices.map(x => [x.t, x.p]));
  const atHm = new Map(i.prices.map(x => [hmOf(x.t), x.p]));
  // A quarter of which nothing is known, not even at that time today: as
  // dear as the others on average, so it is never taken for a free one.
  const empty = i.prices.length === 0;
  const none = empty && (i.guess?.(night.to - Q) ?? null) === null;
  const guess = none ? undefined : i.guess;
  const usual = empty
    ? 0
    : i.prices.reduce((sum, x) => sum + x.p, 0) / i.prices.length;
  // What the battery holds at each quarter of the night: the lowest of the
  // plan so far. A charge the plan itself has in this night does not count:
  // with this block the plan is made anew.
  const start = new Map<number, number>();
  const planned = (t: number): number | null => {
    const v = i.socAt?.(t) ?? null;
    // At the lower limit the plan counts with that; the battery may hold less.
    return v !== null && v <= i.minSocPct + 0.5 ? Math.min(v, socPct) : v;
  };
  let low = planned(night.from) ?? socPct;
  for (let t = night.from; t < night.to; t += Q) {
    low = Math.min(low, planned(t) ?? low);
    start.set(t, low);
  }
  if (socPct >= full - 1 && low >= full - 1) return no('full');

  const windows: Window[] = [];
  for (let s = night.from; s < night.to; s += Q) {
    const soc0 = Math.max(0, Math.min(full, start.get(s)!));
    let soc = soc0;
    let kwh = 0;
    let eur = 0;
    let guessed = false;
    let e = s;
    for (let t = s; t < night.to && soc < full - FULL_PCT; t += Q) {
      let p = known.get(t);
      if (p === undefined) {
        p = guess?.(t) ?? atHm.get(hmOf(t)) ?? usual;
        guessed = true;
      }
      for (let m = 0; m < 15 && soc < full; m++) {
        let w = Math.min(i.chargeW, i.capW?.(t, soc) ?? Infinity);
        let shows = 1;
        for (const [from, top, share = 1] of i.nearFull) {
          if (soc < from * 100) continue;
          w = Math.min(w, top);
          shows = share;
        }
        const k = Math.max(0, w) / 60_000;
        kwh += k;
        eur += k * p;
        soc = Math.min(full, soc + (k * i.etaC * 100 * shows) / i.capKwh);
      }
      e = t + Q;
    }
    if (kwh > 0) windows.push({ s, e, soc0, soc, kwh, eur, guessed });
  }
  if (windows.length === 0) return no('no_time');

  const top = Math.max(...windows.map(c => c.soc));
  // Full is really full: when it can be, 98 % is no choice (only in the night
  // of a clock change, when no other window will do). And with the quarters in
  // hand before 07:00, when there is such a window.
  const rank = (c: Window): number =>
    c.soc < full - FULL_PCT ? 2 : c.e + SPARE * Q > night.to ? 1 : 0;
  const good = windows
    .filter(c => c.soc >= top - AS_FULL_PCT)
    // The cheapest per kWh; as cheap: the latest.
    .sort(
      (a, b) => rank(a) - rank(b) || a.eur / a.kwh - b.eur / b.kwh || b.s - a.s
    );
  const w = Math.round(i.chargeW);
  for (const c of good) {
    const from = localTime(c.s, zone);
    // The quarters in hand; fewer only where the clock change allows no more.
    for (let k = SPARE; k >= 0; k--) {
      const e = Math.min(c.e + k * Q, night.to);
      const block: TonightBlock = {
        days: [],
        date: from.date,
        from: from.hm,
        to: hmOf(e),
        action: { kind: 'charge', w },
      };
      // In the night of a clock change a time can come twice or not at all:
      // only a window the schedule gives back exactly.
      const span = tonightSpan({ block }, zone);
      if (
        span?.startMs !== c.s ||
        span.endMs !== e ||
        span.quarters !== (e - c.s) / Q
      ) {
        continue;
      }
      if (readSchedule({ blocks: [block] }).notes.length > 0) continue;
      return {
        ok: true,
        block,
        startMs: c.s,
        endMs: e,
        w,
        startSoc: Math.round(c.soc0),
        endSoc: Math.round(c.soc),
        kwh: Math.round(c.kwh * 10) / 10,
        eur: c.guessed ? null : Math.round(c.eur * 100) / 100,
        prices: none ? 'none' : c.guessed ? 'guessed' : 'known',
        full: c.soc >= full - FULL_PCT,
      };
    }
  }
  return no('no_window');
}

// --- It should charge, and does not ------------------------------------------

/** So long without a plan inside the block before it is said. */
export const TONIGHT_LATE_MS = 15 * MIN;
/** Within this of the charge it was for (%): nothing worth telling is lost. */
const NEARLY_PCT = 5;

/**
 * A run that ended without a plan while the block holds: since when that
 * lasts (kept in memory from run to run), and whether to say it now. The
 * count begins at the first run that failed inside the block; a run with a
 * plan starts it again. Nothing is said in the last quarter of the block.
 */
export function tonightLate(
  t: Tonight,
  before: { id: string; sinceMs: number } | null,
  nowMs: number,
  zone: string
): { late: { id: string; sinceMs: number } | null; tell: boolean } {
  const span = tonightSpan(t, zone);
  if (span === null || nowMs < span.startMs || nowMs >= span.endMs) {
    return { late: null, tell: false };
  }
  const late =
    before !== null && before.id === t.id
      ? before
      : { id: t.id, sinceMs: nowMs };
  return {
    late,
    tell:
      t.told !== 1 &&
      nowMs - late.sinceMs >= TONIGHT_LATE_MS &&
      nowMs < span.endMs - Q,
  };
}

/** Is it (nearly) as full as the block was to make it? Unknown: no. */
export function tonightFull(
  t: Pick<Tonight, 'endSoc'>,
  socPct: number | null,
  maxSocPct: number
): boolean {
  const goal = Math.min(maxSocPct, t.endSoc ?? maxSocPct);
  return socPct !== null && socPct >= goal - NEARLY_PCT;
}

/**
 * That message; `head`: "02:31 – ", as `messageHead` gives it.
 * `charges`: the battery was told to charge and did not confirm that it
 * was handed back.
 */
export function tonightLateText(
  head: string,
  t: Tonight,
  noPrices: boolean,
  charges: boolean,
  lang: TextLang
): string {
  // The block goes on after its end when the battery is not full then.
  const to = NIGHT_TO;
  const begun = t.begun === 1;
  // Only prices that are missing, and nothing that still charges: then it is
  // the prices that are waited for.
  const wait = noPrices && !charges;
  const text = pick(
    lang,
    `Laad vannacht ${begun ? 'is onderbroken' : 'begint nog niet'}: ${
      noPrices
        ? 'er zijn nu geen stroomprijzen, en zonder prijzen maakt de app geen plan'
        : 'de app kan nu geen plan maken (tab Vandaag zegt waarom)'
    }. ${
      charges
        ? 'De accu heeft nog niet bevestigd dat hij stopt met laden'
        : `De accu laadt ${noPrices ? 'zolang' : 'nu'} niet uit het net`
    }. ${wait ? 'Komen de prijzen' : 'Lukt het weer'} vóór ${to}, dan ${begun ? 'gaat het laden verder' : 'begint het laden alsnog'}.`,
    `Charge tonight ${begun ? 'has been interrupted' : 'is not starting yet'}: ${
      noPrices
        ? 'there are no power prices now, and without prices the app makes no plan'
        : 'the app cannot make a plan now (the Today tab says why)'
    }. ${
      charges
        ? 'The battery has not confirmed yet that it is stopping'
        : 'Until then the battery does not charge from the grid'
    }. If ${wait ? 'the prices arrive' : 'it works again'} before ${to}, charging ${begun ? 'goes on' : 'still goes ahead'}.`,
    `Laad vannacht ${begun ? 'ligt even stil' : 'laat op zich wachten'}: ${
      noPrices
        ? 'de stroomprijzen zijn zoek, en zonder prijzen maakt de app geen plan'
        : 'de app komt nu niet tot een plan (tab Vandaag zegt waarom)'
    }. ${
      charges
        ? 'De accu heeft nog niet bevestigd dat hij stopt met laden'
        : 'De accu laadt zolang niet uit het net'
    }. ${wait ? 'Duiken de prijzen op' : 'Lukt het weer'} vóór ${to}, dan gaat het laden ${begun ? 'gewoon verder' : 'alsnog van start'}. ⏰`,
    `Charge tonight is ${begun ? 'on pause' : 'keeping us waiting'}: ${
      noPrices
        ? 'the power prices have gone missing, and without prices the app makes no plan'
        : 'the app cannot come up with a plan now (the Today tab says why)'
    }. ${
      charges
        ? 'The battery has not confirmed yet that it is stopping'
        : 'Until then the battery does not charge from the grid'
    }. If ${wait ? 'the prices turn up' : 'it works again'} before ${to}, charging ${begun ? 'simply goes on' : 'still gets going'}. ⏰`
  );
  return `${head}${text}`;
}
