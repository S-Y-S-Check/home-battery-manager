/**
 * 0.5.6 ("Begin hier" / "Moet ik iets doen?" on tab Overzicht): the
 * six steps of a first use (P20: plus roof planes, optional, and the
 * first plan, when the caller knows them), each ticked from what the app already has (its
 * settings and the last plan run); nothing is measured or read for it. The
 * page draws them with a jump to the tab where the step is done. Pure.
 */
import { GRID_METER, ownGridOnly } from '../roles/roles';
import { VERDICT_DAYS } from './verdict';

/** A period of "Wie stuurde de accu?", only what the last step needs. */
export interface StartPeriod {
  /** Its start, as the user typed it; '' for the time before the first. */
  from?: string;
  /** The next period's start, or null (still running). */
  to?: string | null;
  /** Complete days of the period. */
  dates?: unknown;
  app?: unknown;
  actual?: unknown;
  /**
   * 0.7.2: of a long period the last 14 days alone, that `criteria` is about
   * (`CHECK_DAYS`, lib/ems/steering.ts).
   */
  recent?: { days?: unknown; app?: unknown; actual?: unknown } | null;
  criteria?: {
    c1?: unknown;
    c2?: unknown;
    c3?: unknown;
    c4?: unknown;
  } | null;
  empty?: unknown;
}

export interface StartInput {
  /** The app's battery devices in Homey. */
  batteries: number;
  /**
   * 0.7.2: Homey does not let the app see them (the user does not share them),
   * as the last plan run found: added, and still nothing can begin.
   */
  batteryHidden?: boolean;
  /** The roles in use (`roles.current`): role → its sources. */
  roles: Record<string, unknown> | null;
  /**
   * 0.7.0: the roles Homey has a device for, by the app's own proposal
   * (`suggestRoles`); null or absent while the app has not looked.
   */
  rolesFit?: readonly string[] | null;
  /** The numbers of tab Instellingen were saved at least once. */
  planSaved: boolean;
  /**
   * 0.7.2: the question about the backup outlet (`ReserveView.ask`), which
   * belongs to that step. Absent: answered, or never asked.
   */
  reserveAsk?: 'open' | 'later';
  /** Homey Energie's price formula as text, or null without one. */
  priceFormula: string | null;
  /** The group of the battery was chosen (saved) at least once. */
  groupSaved: boolean;
  /** Off, Shadow or Live. */
  mode: string | null | undefined;
  /** The periods of "Wie stuurde de accu?", oldest first. */
  periods: readonly StartPeriod[] | null | undefined;
  /**
   * P20: whether prices arrive (the last plan run read them), false when
   * the run found none, null or absent when not known; the step "price"
   * then goes by the formula alone.
   */
  pricesRead?: boolean | null;
  /** P20: roof planes filled in (tab Bronnen); absent: no step for them. */
  planesSet?: number | null;
  /**
   * P20: the plan run waits for the first full day (`profile_wait`);
   * absent: no step "firstplan".
   */
  profileWait?: boolean;
  /**
   * P20: a plan was made since the app started (the shadow status has a
   * last run record). False: the step "firstplan" is not done, whatever
   * stopped the run (no prices, no sources, not run yet). Absent: the step
   * goes by `profileWait` alone.
   */
  firstPlan?: boolean;
}

export type StartStepId =
  | 'battery'
  | 'sources'
  | 'numbers'
  | 'price'
  | 'planes'
  | 'group'
  | 'firstplan'
  | 'shadow';

/**
 * The last step in words the page has a text for: the app is off; it
 * collects days (`days` of `need`); enough days and the criteria are met
 * (Live is possible); enough days but not met (stay in Shadow); the app
 * steers already.
 */
export type ShadowAdvice = 'off' | 'wait' | 'ready' | 'stay' | 'live';

/**
 * Why the advice is "stay in Shadow", the first of the points of "Wie
 * stuurde de accu?" that is not met: the app was dearer in total (C2);
 * one day was much dearer (C3); the model differs too much from the meter
 * (C4); or the model could not be checked, no day has a meter reading.
 */
export type StayReason = 'dearer' | 'day' | 'model' | 'unchecked';

export interface StartStep {
  id: StartStepId;
  done: boolean;
  /** P20: a step that helps but is not needed (roof planes). */
  optional?: boolean;
  /** 0.7.2, only at `battery`: it is added, but not shared with this app. */
  hidden?: true;
  /** 0.7.2, only at `numbers`: they are saved, one question is left. */
  ask?: true;
}

export interface StartSteps {
  steps: StartStep[];
  /** How many of `steps` are done, and whether that is all of them. */
  done: number;
  all: boolean;
  /**
   * Step "sources": the important roles that are filled, of how many; and
   * (0.7.0) those that are empty while Homey has a device for them.
   */
  sources: {
    filled: number;
    needed: number;
    open?: string[];
    /**
     * 0.7.2: the grid meter is only what the battery itself passes on. That is
     * nothing without a meter linked to it, and it stood there with a tick.
     */
    own?: true;
    /** With `own`: Homey has a real meter for the grid as well. */
    better?: true;
  };
  /** Step "shadow"; 0.7.2: about the last 14 full days at most. */
  shadow: {
    advice: ShadowAdvice;
    /** With advice "stay": which point is not met; otherwise null. */
    reason: StayReason | null;
    days: number;
    need: number;
    /** App minus the real steering over those days (€), or null. */
    diff: number | null;
  };
}

/** C1: this many complete days before the comparison counts. */
export const START_SHADOW_DAYS = VERDICT_DAYS.steering;

/** The roles the card "Wat kan de app nu?" (tab Bronnen) calls important. */
export const START_ROLES = ['grid', 'pv_ac', 'pv_dc', 'temp_battery'] as const;
const BATTERY_METER = 'battery_meter:';

const filled = (v: unknown): boolean => Array.isArray(v) && v.length > 0;

/**
 * The period that runs now: the one without an end that has days (or
 * could have them); null without one.
 *
 * 0.5.7 (owner, 19-12: "0 van de 5 volle dagen" while the card "Wie
 * stuurde de accu?" counted 5): a period the user already entered for
 * later ("de app (Live)" from tomorrow) gives the period of now an end.
 * That end is still to come, so the period runs: its days are the days
 * this step counts, the same ones the card shows.
 */
function runningPeriod(
  periods: readonly StartPeriod[] | null | undefined
): StartPeriod | null {
  if (!Array.isArray(periods)) return null;
  const list = periods.filter(
    (p): p is StartPeriod => !!p && typeof p === 'object'
  );
  // Where the periods begin that are still to come.
  const later = new Set(
    list
      .filter(p => p.empty === 'future' && typeof p.from === 'string')
      .map(p => p.from as string)
  );
  for (let i = list.length - 1; i >= 0; i--) {
    const p = list[i]!;
    if (p.empty === 'future' || p.empty === 'before') continue;
    const open = p.to === null || p.to === undefined;
    if (!open && !later.has(p.to as string)) continue;
    return p;
  }
  return null;
}

const num = (v: unknown): number | null =>
  typeof v === 'number' && Number.isFinite(v) ? v : null;

/**
 * 0.6.9: "Begin hier" is for a new user. The price formula and the first
 * plan are only known from a plan run of this start of the app, so after a
 * restart the card came back to someone who has used the app for weeks, with
 * steps open that were done long ago. True: leave the card out.
 *  - No run since the start: when the numbers and the grid meter are saved.
 *  - Runs without a plan (a fault, or the app on Uit): only when the app
 *    also has worked-out days (`days`), so a first use keeps its card.
 *  - Prices that are missing for a while (also with an earlier plan): with
 *    such days the price formula was set long ago.
 */
export function startHidden(i: {
  planSaved: boolean;
  roles: Record<string, unknown> | null;
  status: {
    lastRunAt: number | null;
    last: unknown;
    errorCode?: string | null;
  } | null;
  days: number;
}): boolean {
  if (!i.planSaved || !filled(i.roles?.grid)) return false;
  if ((i.status?.lastRunAt ?? null) === null) return true;
  const code = i.status?.errorCode ?? null;
  return (
    ((i.status?.last ?? null) === null || code === 'no_prices') &&
    code !== 'profile_wait' &&
    i.days > 0
  );
}

/**
 * 0.7.0: the important meters that are still to choose: Homey has a device
 * for them, and nobody chose one. Without panels or a sensor there is nothing
 * to choose, so nothing is open.
 */
export function openRoles(
  fit: readonly string[],
  roles: Record<string, unknown>
): string[] {
  return fit.filter(
    role =>
      ((START_ROLES as readonly string[]).includes(role) ||
        role.startsWith(BATTERY_METER)) &&
      !filled(roles[role])
  );
}

export function startSteps(input: StartInput): StartSteps {
  const roles = input.roles ?? {};
  const batteries = Math.max(0, Math.floor(Number(input.batteries) || 0));
  // As "Wat kan de app nu?": the four fixed roles and one extra meter per
  // battery (at least one, so the step asks for it before a battery is in).
  const meters = Object.keys(roles).filter(
    k => k.startsWith(BATTERY_METER) && filled(roles[k])
  ).length;
  const meterSlots = Math.max(1, batteries);
  const sources = {
    filled:
      START_ROLES.filter(r => filled(roles[r])).length +
      Math.min(meters, meterSlots),
    needed: START_ROLES.length + meterSlots,
    ...(input.rolesFit ? { open: openRoles(input.rolesFit, roles) } : {}),
    ...(ownGridOnly(roles) ? { own: true as const } : {}),
    // 0.7.2: who bought a meter since, as he was told to, still has to choose it.
    ...(ownGridOnly(roles) && input.rolesFit?.includes(GRID_METER)
      ? { better: true as const }
      : {}),
  };
  const grid = filled(roles.grid);
  // Enough to begin with, but there is more to choose: that may wait.
  const more = grid && ((sources.open?.length ?? 0) > 0 || !!sources.better);

  const p = runningPeriod(input.periods);
  const last = p?.recent ?? null;
  const days =
    num(last?.days) ?? (p && Array.isArray(p.dates) ? p.dates.length : 0);
  const c = p?.criteria ?? null;
  const app = num((last ?? p)?.app);
  const actual = num((last ?? p)?.actual);
  const mode =
    input.mode === 'live' || input.mode === 'off' ? input.mode : 'shadow';
  let advice: ShadowAdvice;
  let reason: StayReason | null = null;
  if (mode === 'live') advice = 'live';
  else if (mode === 'off') advice = 'off';
  else if (days < START_SHADOW_DAYS || !c || c.c1 !== true) advice = 'wait';
  // All four points, as the card itself shows them: a model that could
  // not be checked against the meter (C4 unknown) is no go-ahead for Live.
  else if (c.c2 === true && c.c3 === true && c.c4 === true) advice = 'ready';
  else {
    advice = 'stay';
    if (c.c2 !== true) reason = 'dearer';
    else if (c.c3 !== true) reason = 'day';
    else if (c.c4 === false) reason = 'model';
    else reason = 'unchecked';
  }

  const steps: StartStep[] = [
    batteries > 0 && input.batteryHidden === true
      ? { id: 'battery', done: false, hidden: true }
      : { id: 'battery', done: batteries > 0 },
    // The grid meter is the one the plan cannot do without. 0.7.0: with the
    // others Homey has as well: the tick stood there at "1 van de 5".
    {
      id: 'sources',
      done: grid && !more,
      ...(more ? { optional: true } : {}),
    },
    // 0.7.2: with an answer about the backup outlet, "Later" too.
    input.planSaved === true && input.reserveAsk === 'open'
      ? { id: 'numbers', done: false, ask: true }
      : { id: 'numbers', done: input.planSaved === true },
    {
      id: 'price',
      done:
        typeof input.priceFormula === 'string' &&
        input.priceFormula.trim().length > 0 &&
        input.pricesRead !== false,
    },
    // P20: the sun in the plan; optional, a house may have no panels.
    ...(typeof input.planesSet === 'number'
      ? [
          {
            id: 'planes' as const,
            done: input.planesSet > 0,
            optional: true,
          },
        ]
      : []),
    { id: 'group', done: input.groupSaved === true },
    // P20: nothing to do; the app learns a full day before its first plan.
    ...(typeof input.profileWait === 'boolean'
      ? [
          {
            id: 'firstplan' as const,
            done: !input.profileWait && input.firstPlan !== false,
          },
        ]
      : []),
    {
      id: 'shadow',
      done: advice === 'live' || advice === 'ready' || advice === 'stay',
    },
  ];
  const done = steps.filter(s => s.done).length;
  return {
    steps,
    done,
    all: steps.every(x => x.done || x.optional === true),
    sources,
    shadow: {
      advice,
      reason,
      days,
      need: START_SHADOW_DAYS,
      diff:
        days > 0 && app !== null && actual !== null
          ? Math.round((app - actual) * 100) / 100
          : null,
    },
  };
}
