import { messageHead } from '../app-name';
import { longWhen } from './words';
import { localTime, type PlanRow } from './planner';
import { PROTECT_SOC, PROTECT_W } from './protect';
import { pick, type TextLang } from './text-lang';

/**
 * Two warnings about an empty battery, seen on 23-12-2026: it stood at its
 * lower limit for 36 hours without a planned charge, fell to 0 % and did not
 * charge itself, while the battery's own answers showed no fault.
 *  - low: below PROTECT_SOC and no charge for an hour. The maker says the
 *    battery then charges itself (protect.ts); when it does not, the
 *    manufacturer's app may show why.
 *  - empty: at or below its lower limit for more than a day, and the plan
 *    holds no charge in the coming CHARGE_SOON_MS.
 *
 * Words only: nothing here steers, and the plan does not read it. A battery
 * that is out of reach, or whose data are old, says nothing about now.
 * 0.7.1: the small charge (empty-charge.ts) has a count of its own, `drained`.
 *
 * Pure: no Homey, no clock, no I/O.
 */

/** The meta table: what is kept over a restart of the app. */
export const BATTERY_WATCH_META = 'battery.watch';
/**
 * Data older than this are old (s). The longest time between two questions
 * to the battery that its settings allow is 300 s.
 */
export const BATTERY_OLD_S = 360;

const MIN = 60_000;
const HOUR = 60 * MIN;
export const LOW_AFTER_MS = HOUR;
export const LOW_EVERY_MS = 12 * HOUR;
export const EMPTY_AFTER_MS = 24 * HOUR;
export const EMPTY_EVERY_MS = 24 * HOUR;
/** A planned charge later than this comes too late: it is said all the same. */
export const CHARGE_SOON_MS = 12 * HOUR;
/** Not seen for longer: it may have charged meanwhile, so count anew. */
const LOW_GAP_MS = 20 * MIN;
const EMPTY_GAP_MS = HOUR;
/** 0.6.9: a higher % must last this long: one look may be wrong. */
export const HIGHER_MS = 30 * MIN;
/**
 * 0.7.1: empty, for the small charge, is this charge (%) at most: a battery
 * with a lower limit of 20 or 30 % still has plenty in it there.
 */
export const EMPTY_TOP_PCT = 12;
/** 0.7.1: so much more in it (%) is a charge; less may be a bit of sun. */
export const RISE_PCT = 3;
/**
 * 0.7.1: what a battery uses of its own cells (W), and no meter shows. On a
 * S2400 with 7.2 kWh most likely 8 to 15 W (worked out from its counters, at
 * rest and from full to full, December 2026): the most, so rather too soon.
 */
const DRAIN_W = 15;
/**
 * 0.7.1: so far above empty (%) it is really charged. Below that a battery
 * that was empty may give the house nothing (a S2400 at 17 % did not, at 33 %
 * it did): then it shows the same % for days, while it uses it up itself.
 */
const CHARGED_PCT = 25;
/** 0.7.1: longer ago (or later than now) is no time, but a wrong clock. */
const WRONG_MS = 60 * 24 * HOUR;
/** 0.7.1: the whole message about the small charge again after this. */
export const TOLD_MS = 7 * 24 * HOUR;
/** So much more in the battery (%) is a charge, whatever the meters say. */
const ROSE_PCT = 2;
/** More than this into the cells (W) is charging, as on tab Overzicht. */
const CELLS_W = 50;

export interface BatteryWatch {
  /** The last look at a battery that could be read, while counting (ms). */
  at?: number;
  /** Below PROTECT_SOC without a charge since (ms), and its lowest %. */
  low?: number;
  lowSoc?: number;
  lowTold?: number;
  /** At or below its lower limit since (ms). */
  empty?: number;
  emptyTold?: number;
  /** 0.6.9: while that counts, a higher charge is shown since (ms). */
  higher?: number;
  /** 0.6.9: it was told to charge a little and took nothing (ms). */
  tried?: number;
  /**
   * 0.7.1: empty since (ms), for the small charge, and not really charged
   * after that. `RISE_PCT` more is shown since (ms); 1: that lasted.
   */
  drained?: number;
  more?: number;
  up?: number;
  /** 0.7.1: meanwhile it gave the house something, so it was not empty (ms). */
  gave?: number;
  /** 0.7.1: the last small charge was over (ms). */
  topped?: number;
  /** 0.7.1: what that brought into the cells (Wh), when it was measured. */
  brought?: number;
  /** 0.7.1: the app could not ask it to charge a little (ms). */
  missed?: number;
  /** 0.7.1: the whole message about that charge was given (ms). */
  told?: number;
  /** 0.7.2: the last moment, while it counts as empty, of `offMs` (ms). */
  off?: number;
  /** 0.7.2: it was told that it waits for the charge of the plan (ms). */
  waits?: number;
}

export interface WatchLook {
  nowMs: number;
  /** The battery can be reached and its data are fresh. */
  fresh: boolean;
  soc: number | null;
  /** The battery's plug (W, + = charging). */
  socketW: number | null;
  /** The cells (W, + = charging): its own solar panels charge them too. */
  cellsW: number | null;
  /** The battery's lower limit (%). */
  floorPct: number | null;
  rows: ReadonlyArray<Pick<PlanRow, 't' | 'a' | 'soc'>>;
  /** 0.6.9: how the small charge for an empty battery just ended. */
  charged?: 'took' | 'nothing' | 'missed';
  /** 0.7.1: what that brought into the cells (Wh), when it was measured. */
  chargedWh?: number;
  /**
   * 0.7.2: the last moment the app was not to charge it: another mode than
   * Live, or switched off (ms). Absent: it was all the time.
   */
  offMs?: number;
  /** 0.7.2: it charges at this moment, or was only just told to. */
  busy?: boolean;
}

/** No charge before `untilMs`; `planned`: the plan charges from then on. */
export interface NoCharge {
  untilMs: number;
  planned: boolean;
}

export interface WatchStep {
  state: BatteryWatch;
  low: { soc: number } | null;
  empty: ({ sinceMs: number; floorPct: number } & NoCharge) | null;
}

const fin = (v: number | null | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/** What was kept; anything that is no moment is dropped. */
export function readBatteryWatch(raw: string | null): BatteryWatch {
  const out: BatteryWatch = {};
  try {
    const v = JSON.parse(raw ?? '{}') as Record<string, unknown> | null;
    for (const k of [
      'at',
      'low',
      'lowSoc',
      'lowTold',
      'empty',
      'emptyTold',
      'higher',
      'tried',
      'drained',
      'more',
      'up',
      'gave',
      'topped',
      'brought',
      'missed',
      'told',
      'off',
      'waits',
    ] as const) {
      const x = v?.[k];
      if (typeof x === 'number' && Number.isFinite(x)) out[k] = x;
    }
  } catch {
    // Unreadable: as if nothing was kept.
  }
  return out;
}

/**
 * Until when the battery gets nothing: the first charge of the plan, or the
 * end of what the plan knows. Null: a charge comes in time (within
 * CHARGE_SOON_MS), or the plan knows nothing.
 */
export function noChargeUntil(
  rows: WatchLook['rows'],
  nowMs: number,
  floorPct: number
): NoCharge | null {
  const ahead = rows.filter(r => r.t + 15 * MIN > nowMs);
  if (ahead.length === 0) return null;
  // The sun fills it too: a charge that rises is as good as a block.
  const first = ahead.find(r => r.a.startsWith('G') || r.soc >= floorPct + 3);
  if (first) {
    return first.t - nowMs > CHARGE_SOON_MS
      ? { untilMs: first.t, planned: true }
      : null;
  }
  return {
    untilMs: Math.max(...ahead.map(r => r.t)) + 15 * MIN,
    planned: false,
  };
}

/** Told before, and not long enough ago (a clock set back: tell again). */
const recent = (told: number | undefined, now: number, every: number) =>
  told !== undefined && told <= now && now - told < every;

/** 0.7.1: the charge (%) up to which it counts as empty. */
export const emptyPct = (floorPct: number): number =>
  Math.min(floorPct, EMPTY_TOP_PCT);

/**
 * 0.7.1: since when it counts as empty for the small charge (ms); null: not.
 * What it shows above empty lasts for as long as the battery itself needs for
 * that.
 */
export function emptySince(
  w: BatteryWatch,
  soc: number,
  floorPct: number,
  capKwh: number
): number | null {
  if (w.drained === undefined) return null;
  const more = soc - emptyPct(floorPct);
  const wh = more < RISE_PCT ? 0 : more * 10 * capKwh;
  return Math.max(w.drained + (wh / DRAIN_W) * HOUR, w.gave ?? 0);
}

/**
 * 0.7.1: it was empty, was not really charged since (`CHARGED_PCT`), and gave
 * nothing since: then it may go on giving nothing, with a meter that works.
 */
export const mayRest = (w: BatteryWatch): boolean =>
  w.drained !== undefined && w.gave === undefined;

/**
 * 0.7.1: so long the battery itself can do with what the last small charge
 * brought (ms): the cold or a busy group may have left little of it.
 */
export const broughtMs = (w: BatteryWatch): number =>
  w.brought === undefined ? Infinity : (w.brought / DRAIN_W) * HOUR;

/** 0.7.1: the count for the small charge, after one look. */
function drainedStep(
  s: BatteryWatch,
  now: number,
  soc: number,
  floorPct: number,
  /** It supplies (its cells; its plug alone may be sun it passes on). */
  gives: boolean,
  offMs = -Infinity
): void {
  const top = emptyPct(floorPct);
  // A clock that was wrong for a while (at a start of Homey): from now on.
  const wrong = (t = now): boolean => t > now || now - t > WRONG_MS;
  if (wrong(s.drained)) s.drained = now;
  for (const k of [
    'more',
    'gave',
    'topped',
    'tried',
    'missed',
    'off',
    'waits',
  ] as const) {
    if (wrong(s[k])) delete s[k];
  }
  // It begins like `empty`; an older version kept only that.
  if (floorPct <= EMPTY_TOP_PCT) s.drained ??= s.empty;
  if (soc <= top) s.drained ??= now;
  if (s.drained === undefined || soc < top + RISE_PCT) {
    // The house used what had come in: empty again.
    if (s.up === 1) {
      s.drained = now;
      delete s.waits;
    }
    delete s.up;
    delete s.more;
    delete s.gave;
  } else {
    if (gives) s.gave = now;
    s.more ??= now;
    if (now - s.more >= HIGHER_MS) {
      s.up = 1;
      delete s.tried; // it does take a charge
      delete s.missed;
      if (soc >= top + CHARGED_PCT) delete s.drained;
    }
  }
  if (s.drained === undefined) {
    delete s.more;
    delete s.up;
    delete s.gave;
    delete s.tried;
    delete s.missed;
    delete s.off;
    delete s.waits;
    // Kept for a day: there is never a second one soon after it.
    if (!recent(s.topped, now, EMPTY_EVERY_MS)) delete s.topped;
  } else if (offMs > (s.off ?? s.drained)) {
    s.off = offMs;
    delete s.waits; // nobody waits then: told again once it steers
  }
  if (s.topped === undefined) delete s.brought;
  if (!recent(s.told, now, TOLD_MS)) delete s.told;
}

export function batteryWatchStep(kept: BatteryWatch, l: WatchLook): WatchStep {
  const now = l.nowMs;
  const prev: BatteryWatch = { ...kept };
  // 0.6.9: charged a little: the count starts again, also when that did not
  // bring it above the limit (it was far below). It took nothing: see `tried`.
  if (l.charged === 'took') {
    delete prev.empty;
    delete prev.higher;
    delete prev.tried;
    delete prev.emptyTold;
    delete prev.missed;
    delete prev.waits;
    prev.topped = now;
    if (fin(l.chargedWh)) prev.brought = Math.round(l.chargedWh);
    else delete prev.brought;
  } else if (l.charged === 'nothing') prev.tried = now;
  else if (l.charged === 'missed') prev.missed = now;
  if (!l.fresh || !fin(l.soc)) return { state: prev, low: null, empty: null };
  const s: BatteryWatch = { ...prev, at: now };
  const gap = prev.at === undefined ? Infinity : now - prev.at;
  if (gap < 0 || gap > LOW_GAP_MS) delete s.low;
  if (gap < 0 || gap > EMPTY_GAP_MS) delete s.empty;
  if (s.empty === undefined) delete s.higher;

  // 1. Too low, and nothing goes in. Without a power nothing is known.
  const known = fin(l.socketW) || fin(l.cellsW);
  const charges =
    (fin(l.socketW) && l.socketW > PROTECT_W) ||
    (fin(l.cellsW) && l.cellsW > CELLS_W);
  let low: WatchStep['low'] = null;
  if (l.soc >= PROTECT_SOC || !known || charges) delete s.low;
  else {
    if (s.low === undefined || l.soc >= (s.lowSoc ?? 0) + ROSE_PCT) {
      s.low = now;
      s.lowSoc = l.soc;
    }
    s.lowSoc = Math.min(s.lowSoc ?? l.soc, l.soc);
    if (now - s.low >= LOW_AFTER_MS && !recent(s.lowTold, now, LOW_EVERY_MS)) {
      s.lowTold = now;
      low = { soc: l.soc };
    }
  }
  if (s.low === undefined) delete s.lowSoc;

  // 2. Empty for a day. The shown % may jump 1 up and down.
  let empty: WatchStep['empty'] = null;
  if (!fin(l.floorPct)) delete s.empty;
  else if (l.soc > l.floorPct + (s.empty === undefined ? 0 : 1)) {
    if (s.empty !== undefined) s.higher ??= now;
    if (now - (s.higher ?? 0) >= HIGHER_MS) delete s.empty;
  } else {
    s.empty ??= now;
    delete s.higher;
    // Below PROTECT_SOC the first warning says what matters.
    if (
      l.soc >= PROTECT_SOC &&
      now - s.empty >= EMPTY_AFTER_MS &&
      !recent(s.emptyTold, now, EMPTY_EVERY_MS)
    ) {
      const none = noChargeUntil(l.rows, now, l.floorPct);
      if (none !== null) {
        s.emptyTold = now;
        empty = { sinceMs: s.empty, floorPct: l.floorPct, ...none };
      }
    }
  }
  if (s.empty === undefined) {
    delete s.emptyTold;
    delete s.higher;
  }
  // 3. 0.7.1: for the small charge.
  if (fin(l.floorPct)) {
    const gives = (l.cellsW ?? l.socketW ?? 0) < -CELLS_W;
    drainedStep(s, now, l.soc, l.floorPct, gives, l.offMs);
  }
  // Nothing is counted: nothing to write every five minutes either.
  if (s.low === undefined && s.empty === undefined) delete s.at;
  return { state: s, low, empty };
}

/** May be a fault of the battery: no joke, also in the playful tone. */
export function lowText(hm: string, soc: number, lang: TextLang): string {
  const n = Math.floor(soc);
  return `${messageHead(hm, lang)}${pick(
    lang,
    `De accu staat op ${n} % en laadt al een uur niet. Onder de ${PROTECT_SOC} % hoort hij zichzelf bij te laden. Kijk in de app van de fabrikant of er een storing staat, want deze app kan dat niet zien.`,
    `The battery is at ${n} % and has not charged for an hour. Below ${PROTECT_SOC} % it should top itself up. Check the manufacturer’s app for a fault, because this app cannot see that.`,
    `Let op: de accu staat op ${n} % en laadt al een uur niet, terwijl hij zichzelf onder de ${PROTECT_SOC} % hoort bij te laden. Kijk even in de app van de fabrikant of er een storing staat, want deze app kan dat niet zien. Liever een keer te veel gekeken dan te weinig. ⚠️`,
    `Heads up: the battery is at ${n} % and has not charged for an hour, while below ${PROTECT_SOC} % it should top itself up. Please check the manufacturer’s app for a fault, because this app cannot see that. Better to look once too often than not at all. ⚠️`
  )}`;
}

export function emptyText(
  e: NonNullable<WatchStep['empty']>,
  nowMs: number,
  zone: string,
  lang: TextLang,
  /** 0.6.9: the app will charge it a little by itself (empty-charge.ts). */
  helps = false
): string {
  const from = longWhen(e.sinceMs, zone, lang);
  const until = longWhen(e.untilMs, zone, lang);
  const floor = Math.round(e.floorPct);
  const plan = e.planned;
  const block =
    'Zet op tab Sturing een blok Laden in het weekschema, of kies daar een hogere noodstroomreserve.';
  const blockEn =
    'Add a charge block to the weekly schedule on the Steering tab, or choose a higher backup reserve there.';
  return `${messageHead(localTime(nowMs, zone).hm, lang)}${pick(
    lang,
    `De accu is al leeg sinds ${from} (ondergrens ${floor} %) en het plan laadt ${plan ? `pas vanaf ${until}` : `niet vóór ${until}; verder kijkt het nog niet`}. Een accu verbruikt zelf ook stroom en kan zo verder zakken. ${
      helps
        ? 'De app laadt hem een beetje bij zodra dat kan. Meer laden?'
        : 'Wil je dat voorkomen?'
    } ${block}`,
    `The battery has been empty since ${from} (lower limit ${floor} %) and the plan ${plan ? `only charges from ${until}` : `does not charge before ${until}; it does not look further ahead yet`}. A battery uses some power itself, so it can sink further. ${
      helps
        ? 'The app tops it up a little as soon as it can. Want to charge more?'
        : 'Want to prevent that?'
    } ${blockEn}`,
    `De accu staat al droog sinds ${from} (ondergrens ${floor} %) en krijgt van het plan ${plan ? `pas weer wat vanaf ${until}` : `niets vóór ${until}; verder kijkt het nog niet`}. Zelf lust hij intussen ook een beetje stroom, dus hij kan verder zakken. ${
      helps
        ? 'De app geeft hem een slokje zodra dat kan. Toch liever meer?'
        : 'Liever niet?'
    } ${block} 🔋`,
    `The battery has been running on empty since ${from} (lower limit ${floor} %), and the plan has nothing for it ${plan ? `until ${until}` : `before ${until}; it does not look further ahead yet`}. It nibbles a little power itself too, so it can sink further. ${
      helps
        ? 'The app gives it a little sip as soon as it can. Want to pour more?'
        : 'Not keen?'
    } ${blockEn} 🔋`
  )}`;
}
