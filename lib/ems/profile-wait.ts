/**
 * P20 (first use): the plan run's errors as codes the page has words for,
 * and the wait for the first plan. Until the database holds one full local
 * day (`learner.ts`, `minCoverage` quarters), the plan run throws
 * PROFILE_WAIT_MESSAGE and the app makes no plan; the battery then keeps
 * its own regulation (`exec.ts`: no plan → SELF, device mode). This module
 * only describes that wait for the page (status `wait`); the plan run, its
 * throw and what is written to the battery stay as they are. Pure, except
 * `quartersToday`, which reads a few rows.
 */
import type { Aggregate, Storage } from '../db/types';
import { localDayStart, nextLocalDayStart } from '../db/time';
import { LEARN_B_CONFIG, quarterHouseW, type LearnKeys } from './learner';
import { TextError, type TextLang } from './text-lang';

/** The plan run's text while the profile has no full day (shadow.ts). */
export const PROFILE_WAIT_MESSAGE =
  'nog geen volledige dag in de database voor het verbruiksprofiel';
/** `pickSources` without saved roles. */
export const NO_SOURCES_MESSAGE =
  'geen bronnen opgeslagen (Instellen, Meters en zon)';
/**
 * 0.6.9: no meter of the grid, so no day will ever count: that is no wait.
 * Until 0.6.8 the page said "the first plan comes tomorrow", every day.
 */
export const NO_GRID_MESSAGE =
  'geen netmeting gekozen (Instellen, Meters en zon)';
/** `pickSources` without a battery (device, or the one in use of a set). */
export const NO_BATTERY_MESSAGES: readonly string[] = [
  'geen accu-apparaat',
  'geen accu in gebruik (Instellen, Accu, Meer dan één accu)',
];
/**
 * 0.7.2: the battery is added to this app, but Homey does not let the app see
 * it: since Homey 13.7.1 the user chooses which devices an app may see, and a
 * new one is not switched on by itself (Athom, Permissions). It said "no battery
 * found, add it" to someone who had just added it.
 */
export const BATTERY_HIDDEN_MESSAGE = 'de accu is niet gedeeld met deze app';
/**
 * 0.6.7: these texts in English, for the page. The Dutch ones stay what the
 * code is read from (`statusCodeOf`), whatever the language of Homey.
 */
const IN_ENGLISH: Readonly<Record<string, string>> = {
  [PROFILE_WAIT_MESSAGE]:
    'no full day in the database yet for the consumption profile',
  [NO_SOURCES_MESSAGE]: 'no sources saved (Set up, Meters and sun)',
  [NO_GRID_MESSAGE]: 'no grid meter chosen (Set up, Meters and sun)',
  [NO_BATTERY_MESSAGES[0]!]: 'no battery device',
  [NO_BATTERY_MESSAGES[1]!]:
    'no battery in use (Set up, Battery, More than one battery)',
  [BATTERY_HIDDEN_MESSAGE]: 'the battery is not shared with this app',
};

/** One of the texts above as the error of a plan run, in both languages. */
export const noPlanError = (message: string): TextError =>
  new TextError(message, IN_ENGLISH[message] ?? message);

/** Why no price route gave prices: per route, in both languages. */
export const noPricesError = (
  routes: ReadonlyArray<Readonly<Record<TextLang, string>>>
): TextError =>
  new TextError(
    NO_PRICES_PREFIX + routes.map(r => r.nl).join(' · '),
    'prices: ' + routes.map(r => r.en).join(' · ')
  );

/** The start of the plan run's text when no price route gave prices. */
export const NO_PRICES_PREFIX = 'prijzen: ';

/**
 * A known reason why the plan run made no plan. `profile_wait` is a wait
 * (the app learns), the others ask the user to do something.
 */
export type StatusCode =
  | 'profile_wait'
  | 'no_sources'
  | 'no_grid'
  | 'no_battery'
  | 'battery_hidden'
  | 'no_prices';

/** The code of a plan run's error text; null for any other text. */
export function statusCodeOf(
  message: string | null | undefined
): StatusCode | null {
  if (typeof message !== 'string') return null;
  if (message === PROFILE_WAIT_MESSAGE) return 'profile_wait';
  if (message === NO_SOURCES_MESSAGE) return 'no_sources';
  if (message === NO_GRID_MESSAGE) return 'no_grid';
  if (NO_BATTERY_MESSAGES.includes(message)) return 'no_battery';
  if (message === BATTERY_HIDDEN_MESSAGE) return 'battery_hidden';
  if (message.startsWith(NO_PRICES_PREFIX)) return 'no_prices';
  return null;
}

/** The Insights catch-up, as far as the wait needs it. */
export interface WaitBackfill {
  state: string;
  done: number;
  total: number;
}

/** Status `wait`: the first plan is still to come. */
export interface ProfileWait {
  code: 'profile_wait';
  /** When the first plan is expected (ms), an estimate. */
  firstPlanMs: number;
  /** The end of the first local day that can be a full day (ms). */
  dayEndMs: number;
  /** Quarters of today with a reading of the grid and the battery so far. */
  quartersToday: number;
  /** Quarters a full day needs. */
  need: number;
  /** The Insights catch-up (added by the API from the recorder). */
  backfill?: WaitBackfill | null;
}

const Q_MS = 900_000;

export interface FirstPlanInput {
  nowMs: number;
  timeZone: string;
  /** Quarters of today already measured. */
  quartersToday: number;
  /** 0.7.1: and those of yesterday. */
  quartersYesterday?: number;
  /** Quarters a day needs to count (`minCoverage`, 90). */
  need: number;
  /** When the learner last ran (ms); it runs again `learnEveryMs` later. */
  learnedAtMs: number | null;
  learnEveryMs: number;
  /** Time between plan runs (ms). */
  runEveryMs: number;
}

/**
 * When the first plan comes, at the earliest: today ends as a full day when
 * the quarters measured plus the quarters still to come reach `need`;
 * otherwise tomorrow is the first full day. The learner looks again at most
 * once per `learnEveryMs`, and the plan comes in the run after that.
 *
 * 0.7.1: so after midnight it takes up to an hour before the full day of
 * yesterday is seen. Until then the plan is near; it said "tomorrow", at the
 * very moment somebody looks who read that it comes just after midnight.
 */
export function firstPlanAt(input: FirstPlanInput): {
  firstPlanMs: number;
  dayEndMs: number;
} {
  const nowS = Math.floor(input.nowMs / 1000);
  const tonightS = nextLocalDayStart(nowS, input.timeZone);
  const todayMs = localDayStart(nowS, input.timeZone) * 1000;
  const from = input.learnedAtMs ?? input.nowMs;
  const near = (input.quartersYesterday ?? 0) >= input.need && from < todayMs;
  const q0 = input.nowMs - (input.nowMs % Q_MS);
  // The quarter running now counts once it is done.
  const left = Math.max(0, Math.round((tonightS * 1000 - q0) / Q_MS));
  const measured = Math.max(0, Math.floor(input.quartersToday || 0));
  const dayEndS =
    measured + left >= input.need
      ? tonightS
      : nextLocalDayStart(tonightS + 3600, input.timeZone);
  const dayEndMs = near ? todayMs : dayEndS * 1000;
  const every = Math.max(1, input.learnEveryMs);
  const learnMs =
    from >= dayEndMs
      ? from
      : from + Math.ceil((dayEndMs - from) / every) * every;
  return {
    firstPlanMs: Math.max(learnMs, dayEndMs) + Math.max(0, input.runEveryMs),
    dayEndMs,
  };
}

/**
 * Quarters of today (local) with a grid reading: the grid power, or else
 * the meter of taken energy. 0 when neither is recorded. 0.6.9: not a
 * quarter the learner refuses as a wrong measurement (`measure-limits.ts`):
 * counting it promised a first plan that did not come. 0.7.1: nor one without
 * a value of the battery (its meter, or itself): the learner takes none of
 * those. A solar source may be silent, it is so every night.
 */
export function quartersToday(
  storage: Pick<Storage, 'listSignals' | 'readAggregatesFor'>,
  keys: Pick<LearnKeys, 'gridPower' | 'consumed'> & Partial<LearnKeys>,
  nowS: number,
  timeZone: string,
  roofMaxW: number = LEARN_B_CONFIG.roofMaxW
): number {
  const byKey = new Map(storage.listSignals().map(s => [s.key, s.id]));
  const idOf = (k: string | null | undefined): number | undefined =>
    k === null || k === undefined ? undefined : byKey.get(k);
  const id = idOf(keys.gridPower ?? keys.consumed);
  if (id === undefined) return 0;
  const ids = {
    consumed: idOf(keys.consumed),
    returned: idOf(keys.returned),
    grid: idOf(keys.gridPower),
    pv: (keys.pvAc ?? []).map(idOf),
    bat: (keys.batteryAc ?? []).map(idOf),
  };
  const quarters = new Map<number, Map<number, Aggregate>>();
  const wanted = [ids.consumed, ids.returned, ids.grid, ...ids.pv, ...ids.bat];
  for (const a of storage.readAggregatesFor(
    'quarter',
    [...new Set(wanted.filter((x): x is number => x !== undefined))],
    localDayStart(nowS, timeZone),
    nowS + 1
  )) {
    if (a.ts % 900 !== 0) continue;
    const q = quarters.get(a.ts) ?? new Map<number, Aggregate>();
    q.set(a.signalId, a);
    quarters.set(a.ts, q);
  }
  let n = 0;
  for (const q of quarters.values()) {
    if (!((q.get(id)?.n ?? 0) > 0)) continue;
    if (ids.bat.some(b => !((q.get(b ?? -1)?.n ?? 0) > 0))) continue;
    const get = (x: number | undefined): Aggregate | undefined =>
      x === undefined ? undefined : q.get(x);
    const h = quarterHouseW({
      consumed: get(ids.consumed),
      returned: get(ids.returned),
      grid: get(ids.grid),
      pv: ids.pv.map(get),
      bat: ids.bat.map(get),
    });
    const wrong =
      h !== null && (h.roofW > roofMaxW || h.houseW > LEARN_B_CONFIG.houseMaxW);
    if (!wrong) n += 1;
  }
  return n;
}
