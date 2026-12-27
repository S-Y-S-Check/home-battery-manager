import {
  PLAN_SETTINGS_KEY,
  type ReadSettings,
  readPlanSettings,
  SETTING_DEFS,
} from './plan-settings';
import type { Strategy } from './schedule';

/**
 * 0.6.9: the backup reserve changed by itself: from the card "Direct
 * regelen" on tab Overview (for a while, with a way back) and from its own
 * card on tab Steering (as it is from now on). Only `reservePct` in the
 * stored plan settings changes; every other number stays as it is stored.
 *
 * What it was is kept beside it (`emsReserve`), so that "back" gives exactly
 * that: also "nothing stored" when nothing was.
 *
 * 0.7.2 (owner, 26-12-2026: "0 % met vraag"): a new installation begins with
 * 0 % and one question, what is on the backup outlet of the battery
 * (`startReserve`). "Nothing stored" keeps meaning 30 %, as in every version
 * before: a number that gets lost makes the battery keep more, never less.
 *
 * Pure: no Homey, no clock.
 */

export const RESERVE_KEY = 'emsReserve';
const ID = 'reservePct';
const DEF = Number(SETTING_DEFS.find(d => d.id === ID)!.def);

/** 0.7.2: the reserve (%) of a new installation, until its user chooses. */
export const RESERVE_NEW = 0;

export interface ReserveKept {
  /** What was stored before; null = nothing, so the default. */
  prev: number | null;
  /** What this set. "Back" is offered only while that still counts. */
  set: number;
  atMs: number;
  /** 1: chosen on tab Steering, as it is from now on: nothing to go back to. */
  fixed?: 1;
  /**
   * 1: before the reserve no plan settings were stored, or only the tariff
   * of tab Prices and costs (`reserveAlone`).
   */
  bare?: 1;
  /**
   * 0.7.2: the app wrote this number itself, at the first start of a new
   * installation, and what is on the backup outlet is not answered: 1 = not
   * yet, 2 = put off ("Later"). Choosing a reserve is the answer, wherever
   * that is done: what is kept then has no `ask`.
   */
  ask?: 1 | 2;
  /** 1: a new installation, that began with 0 %: that is its standard. */
  fresh?: 1;
}

type Stored = Record<string, unknown>;

const stored = (raw: unknown): Stored | null =>
  typeof raw === 'object' && raw !== null && !Array.isArray(raw)
    ? (raw as Stored)
    : null;

const isPct = (v: unknown): v is number =>
  typeof v === 'number' && v >= 0 && v <= 100;

export function readReserveKept(raw: unknown): ReserveKept | null {
  const r = stored(raw);
  if (r === null || !isPct(r.set)) return null;
  if (r.prev !== null && !isPct(r.prev)) return null;
  if (typeof r.atMs !== 'number' || !Number.isFinite(r.atMs)) return null;
  return {
    prev: r.prev,
    set: r.set,
    atMs: r.atMs,
    ...(r.fixed === 1 ? { fixed: 1 as const } : {}),
    ...(r.bare === 1 ? { bare: 1 as const } : {}),
    ...(r.ask === 1 || r.ask === 2 ? { ask: r.ask } : {}),
    ...(r.fresh === 1 ? { fresh: 1 as const } : {}),
  };
}

/** The reserve that counts now (%). */
export const reserveNow = (raw: unknown): number =>
  Number(readPlanSettings(raw).values[ID]);

export interface ReserveView {
  pct: number;
  /** What "back" gives (%), or null: there is no way back. */
  was: number | null;
  /** 0.7.2: the question about the backup outlet: not answered, or put off. */
  ask?: 'open' | 'later';
}

/** For the page. */
export function reserveView(raw: unknown, keptRaw: unknown): ReserveView {
  const pct = reserveNow(raw);
  const kept = readReserveKept(keptRaw);
  // Another number than the one that was kept: it was chosen elsewhere.
  const same = kept !== null && kept.set === pct;
  const was = !same || kept.fixed === 1 ? null : (kept.prev ?? DEF);
  return {
    pct,
    was: was === pct ? null : was,
    ...(same && kept.ask !== undefined
      ? { ask: kept.ask === 2 ? ('later' as const) : ('open' as const) }
      : {}),
  };
}

export interface ReserveWrite {
  /** The plan settings to store; null = store nothing (remove them). */
  plan: Stored | null;
  kept: ReserveKept | null;
}

const withPct = (raw: unknown, pct: number | null): Stored => {
  const out = { ...(stored(raw) ?? {}) };
  if (pct === null) delete out[ID];
  else out[ID] = pct;
  return out;
};

/**
 * Set the reserve to `pct`; null when that is no reserve (0–100, whole).
 * A second change keeps what it was before the first one.
 */
export function setReserve(
  raw: unknown,
  keptRaw: unknown,
  pct: unknown,
  nowMs: number,
  fixed = false
): ReserveWrite | null {
  if (!isPct(pct) || !Number.isInteger(pct)) return null;
  const old = readReserveKept(keptRaw);
  const view = reserveView(raw, keptRaw);
  const src = stored(raw);
  const prev =
    view.was !== null
      ? old!.prev
      : src !== null && ID in src
        ? reserveNow(raw)
        : null;
  const bare = src === null || onlyTariff(src) || reserveAlone(raw, keptRaw);
  const back = !fixed && (prev ?? DEF) === pct;
  // Not after another number was chosen first (0 %, say): that one is what
  // "back" gives. 0.7.2: nor for a number that is chosen for good: that one
  // is stored, also when it is what counts without.
  const plan = withPct(raw, back && prev === null ? null : pct);
  if (Object.keys(plan).length === 0 && bare) {
    return { plan: null, kept: null }; // as it was before the reserve
  }
  const fresh = old?.fresh === 1;
  return {
    plan,
    kept:
      back && !bare && !fresh
        ? null
        : {
            prev,
            set: pct,
            atMs: nowMs,
            ...(fixed || back ? { fixed: 1 as const } : {}),
            ...(bare ? { bare: 1 as const } : {}),
            ...(fresh ? { fresh: 1 as const } : {}),
          },
  };
}

/**
 * Back to what it was; null when there is nothing (any more) to go back to,
 * or when that is not `shown`: the number on the button that was pressed.
 */
export function undoReserve(
  raw: unknown,
  keptRaw: unknown,
  shown: unknown
): ReserveWrite | null {
  const { was } = reserveView(raw, keptRaw);
  if (was === null || was !== shown) return null;
  const kept = readReserveKept(keptRaw)!;
  const src = { ...(stored(raw) ?? {}) };
  if (kept.prev === null) delete src[ID];
  else src[ID] = kept.prev;
  if (Object.keys(src).length === 0 && kept.bare === 1) {
    return { plan: null, kept: null };
  }
  return {
    plan: src,
    kept:
      kept.bare === 1 || kept.fresh === 1
        ? { ...kept, set: kept.prev ?? DEF, fixed: 1 as const }
        : null,
  };
}

/**
 * The plan settings are there only because the reserve was set by itself
 * (and perhaps the tariff on its own tab): they say nothing about which
 * battery it is, as a save of tab Settings does. Without this the reserve
 * alone would make the app think of the default battery, a tested one.
 */
export function reserveAlone(raw: unknown, keptRaw: unknown): boolean {
  const src = stored(raw);
  if (src === null || readReserveKept(keptRaw)?.bare !== 1) return false;
  return Object.keys(src).every(k => k === ID || ALONE.has(k));
}

/** Saved from tab Prices and costs: says nothing about the battery either. */
const ALONE: ReadonlySet<string> = new Set(
  SETTING_DEFS.filter(d => d.group === 'tariff').map(d => d.id)
);

function onlyTariff(src: Stored): boolean {
  const keys = Object.keys(src);
  return keys.length > 0 && keys.every(k => ALONE.has(k));
}

export interface ReserveStart {
  plan: Stored;
  /** Absent: what is kept beside it stays as it is. */
  kept?: ReserveKept;
}

/**
 * 0.7.2: at every start of the app, before anything counts with it: the
 * reserve stands there as a number. Null: it does already.
 *
 *  - The app ran here before (`ranBefore`), and nobody chose a reserve: the
 *    30 % it always counted with is written down. No question and no message;
 *    it is the same number, so the plan and every order stay the same.
 *  - A new installation: 0 %, and the question waits.
 *
 * No mark that this was done: what counts is whether there is a number. So it
 * is right as well after a start that broke off, after a while on an older
 * version and after a backup was put back. In every doubt it is 30 %.
 */
export function startReserve(
  raw: unknown,
  keptRaw: unknown,
  ranBefore: boolean,
  nowMs: number
): ReserveStart | null {
  const src = stored(raw);
  if (((src?.[ID] as unknown) ?? '') !== '') return null;
  const pct = ranBefore ? DEF : RESERVE_NEW;
  const plan = withPct(raw, pct);
  const kept = readReserveKept(keptRaw);
  const made = { prev: null, set: pct, atMs: nowMs, fixed: 1 as const };
  if (!ranBefore) return { plan, kept: { ...made, bare: 1, ask: 1, fresh: 1 } };
  // Nothing about the battery was saved, and that must not seem so now.
  const bare = src === null || onlyTariff(src);
  return bare && kept?.bare !== 1
    ? { plan, kept: { ...(kept ?? made), bare: 1 } }
    : { plan };
}

/**
 * 0.7.2: which settings are the user's own, for the record of a plan run: the
 * reserve by the standard of this installation. Its 0 % was never chosen in a
 * new one, and stood there as what makes the plan differ on purpose.
 */
export function ownChanged(r: ReadSettings, keptRaw: unknown): ReadSettings {
  if (readReserveKept(keptRaw)?.fresh !== 1) return r;
  const changed = SETTING_DEFS.map(d => d.id).filter(id =>
    id === ID ? r.values[ID] !== RESERVE_NEW : r.changed.includes(id)
  );
  return { ...r, changed };
}

/** The stored plan settings, without a reserve that stands there alone. */
export const savedPlanSettings = (get: (key: string) => unknown): unknown => {
  const raw = get(PLAN_SETTINGS_KEY);
  if (!reserveAlone(raw, get(RESERVE_KEY))) return raw;
  const rest = withPct(raw, null);
  return Object.keys(rest).length === 0 ? null : rest;
};

/**
 * What a strategy does with the reserve: `ignored` (it does not count at
 * all), `holds` (nothing below it, but never filled from the grid), or null.
 */
export function reserveUnder(strategy: Strategy): 'ignored' | 'holds' | null {
  if (strategy === 'self' || strategy === 'self_charge') return 'ignored';
  return strategy === 'no_grid_charge' ? 'holds' : null;
}
