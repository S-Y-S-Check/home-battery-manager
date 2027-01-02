import { APPLIANCES_KEY, readApplianceSettings } from '../ems/appliances';
import { BATTERY_MODEL_KEY, readBatteryModel } from '../ems/battery-models';
import { EMPTY_CHARGE_KEY } from '../ems/empty-charge';
import { FEED_IN_KEY, readFeedIn } from '../ems/feed-in';
import { GROUP_KEY, readGroupSettings } from '../ems/group-guard';
import { LAMPS_KEY, readLampSettings } from '../ems/lamps';
import { MAINS_KEY, mainsAnswer } from '../ems/mains';
import { NOTIFY_KEY, readNotify } from '../ems/messages';
import {
  isOpen,
  keptRows,
  MAX_PEAK_NAMES,
  PEAK_NAMES_KEY,
  type PeakName,
  readPeakRows,
} from '../ems/peak-names';
import {
  SHAVE_HELP_KEY,
  SHAVE_KEY,
  SHAVE_W_KEY,
  shaveLimit,
} from '../ems/peak-shave';
import {
  capacityStored,
  PLAN_SETTINGS_KEY,
  readPlanSettings,
  SETTING_DEFS,
} from '../ems/plan-settings';
import { PLANNED_KEY, readPlanned } from '../ems/planned-runs';
import { PROFILE_KEY } from '../ems/profile-options';
import {
  readReserveKept,
  RESERVE_KEY,
  reserveAlone,
  reserveNow,
  reserveView,
  setReserve,
} from '../ems/reserve';
import { readSchedule, SCHEDULE_KEY } from '../ems/schedule';
import { NO_OTHER_EMS_KEY, readSelfMode, SELF_MODE_KEY } from '../ems/steer';
import { readSteering, STEERING_KEY } from '../ems/steering';
import { SUN_HOLD_KEY } from '../ems/sun-hold';
import { readTone, TONE_KEY } from '../ems/text-lang';
import {
  ENABLED_KEY,
  readSelection,
  RETENTION_KEY,
  SELECTION_KEY,
  selectionSize,
} from '../recorder/selection';
import { clampRetentionDays } from '../recorder/summarizer';
import { readReportSettings, REPORT_SETTINGS_KEY } from '../report/ready';
import {
  applyRoles,
  readCurrent,
  readRoles,
  ROLES_KEY,
  type RoleRef,
} from '../roles/roles';
import { MAX_PLANES, parsePlanes, SOLAR_PLANES_KEY } from '../solar/planes';
import { WEEK_START_KEY } from '../week';
import { ASK_ID, ASKS_LATER_KEY, readAsksLater } from './open-asks';
import { PAGE_THEME_KEY, PAGE_THEMES } from './page-level';

/**
 * 0.7.0 (owner, 24-12-2026: the button Opslaan goes, one tap works at once,
 * with a way back). Until 0.6.11 a sheet of the settings page read a whole
 * setting, changed it on the screen and wrote all of it back, so a page that
 * had stood open put old choices back over newer ones. Now the page names
 * the one place that was tapped, and the app changes only that place, in
 * what is stored at that moment, in one go.
 *
 * What comes in is held to the reader the app has for that setting: what it
 * would not read is refused and nothing is stored. Only the settings in
 * RULES, and in them only the places the page has a control for. Never the
 * mode (Uit, Schaduw, Live): that stays as it was, with its question.
 *
 * A row of a list (a block of the week, a roof plane) and a meter are named
 * by what stood on the screen: is that no longer there, then it was changed
 * elsewhere, nothing happens and the page shows how it is now.
 *
 * "Terug" (`undo`) gives back what was there before that one change. Is the
 * setting still just as the change left it, then it becomes exactly what it
 * was, also "never saved". Did something else in it change meanwhile, then
 * only the own place goes back. And is that place itself no longer what this
 * change made of it, then nothing happens and the page says so.
 *
 * The same request twice (a slow network, a page that asks again) counts
 * once. One the page gave up is refused when it still comes in: after its
 * time (`by`), and from when the page names it (`gone`). The answer to that
 * tells whether it had been stored after all (`known`).
 *
 * The page that closes sends all it still has in one request (`and`).
 *
 * What was asked is remembered as long as the app runs. A request that may
 * have been done before the app started again (`sent`) is not done once
 * more: something newer may stand there. The page then shows how it is now.
 *
 * Pure: the store and the clock come in. No `await` between reading and
 * storing, so two devices cannot come in between each other.
 */

export const PAGE_CHANGE_ROUTE = '/page/change';

/** The backup reserve: `planSettings.reservePct` and what is kept with it. */
export const RESERVE_CHANGE = 'reserve';

/**
 * After a change of the page the plan waits until nothing was tapped for so
 * long: ten taps give one plan run, and who takes a tap back in time leaves
 * the battery alone. As long as the page shows its way back.
 */
export const PAGE_QUIET_MS = 8000;

/** One place of a setting. Without `value`: nothing there any more. */
export interface PagePart {
  path: string[];
  value?: unknown;
  /** What stood there on the screen. */
  was?: unknown;
  /** With a tick to record: the name of the device. */
  name?: string;
  /** The place in the list (only in the way back). */
  at?: number;
}

export type PageError =
  /** Not a request the page makes. */
  | 'bad'
  /** The app would not read it. */
  | 'value'
  /** Changed elsewhere since the screen was drawn. */
  | 'changed'
  /** No room for one more. */
  | 'full'
  /** A plug behind itself. */
  | 'ring'
  /** The page gave it up already. */
  | 'late'
  /** No way back: the app started again, or it was long ago. */
  | 'gone'
  /** Sent before the app started again: done then or not, nobody knows. */
  | 'lost'
  /** Homey could not store it. */
  | 'not_kept';

export interface PageAnswer {
  ok: boolean;
  id: string | null;
  /** The clock of the app (ms), for `by` of the next request. */
  at: number;
  key?: string;
  error?: PageError;
  /** What is stored now, as the page reads it. */
  value?: unknown;
  /** What stood at each place just before. */
  was?: unknown[];
  /** It stood like this already: nothing was stored. */
  same?: true;
  /** There is a way back. */
  undo?: true;
  /**
   * Of the requests the page gave up (`gone`): the answer they had, or null:
   * never seen, and never stored from now on.
   */
  known?: Record<string, PageAnswer | null>;
  /** With `known`: only of what was asked after this it is sure (ms). */
  since?: number;
  /** With `known`: how the settings in `look` are now. */
  now?: Record<string, unknown>;
}

type Obj = Record<string, unknown>;
const isObj = (x: unknown): x is Obj =>
  typeof x === 'object' && x !== null && !Array.isArray(x);
const objOf = (x: unknown): Obj => (isObj(x) ? x : {});
const own = (o: Obj, k: string): unknown =>
  Object.hasOwn(o, k) ? o[k] : undefined;
const without = (o: Obj, k: string): Obj => {
  const out = { ...o };
  delete out[k];
  return out;
};
const clone = <T>(x: T): T =>
  x === undefined ? x : (JSON.parse(JSON.stringify(x)) as T);

/** The same value; the order of the fields does not count. */
export function sameValue(a: unknown, b: unknown): boolean {
  if (a === b) return true;
  if (Array.isArray(a) || Array.isArray(b)) {
    return (
      Array.isArray(a) &&
      Array.isArray(b) &&
      a.length === b.length &&
      a.every((x, i) => sameValue(x, b[i]))
    );
  }
  if (!isObj(a) || !isObj(b)) return (a ?? null) === (b ?? null);
  return [...new Set([...Object.keys(a), ...Object.keys(b)])].every(k =>
    sameValue(own(a, k), own(b, k))
  );
}

// --- one place ------------------------------------------------------------

interface Step {
  whole: unknown;
  /** What stood there; undefined = nothing. */
  was: unknown;
  /** It stood like this already. */
  already: boolean;
  /** The way back, for when something else changed too. */
  back: PagePart;
}

/** A value with a place of its own. */
interface Spot {
  get(whole: unknown): unknown;
  /** undefined = take it away. */
  put(whole: unknown, v: unknown): unknown;
  /** What is stored for `v`; undefined = the app would not read it. */
  take(v: unknown): unknown;
  /** It may also be taken away. */
  empty?: boolean;
}

/**
 * `back`: the way back. What it puts there was stored before, so it is not
 * checked again; but the place must still be what the change made of it.
 */
function atSpot(
  whole: unknown,
  part: PagePart,
  spot: Spot,
  back: boolean
): Step | PageError {
  const gives = part.value !== undefined && part.value !== null;
  let v: unknown;
  if (gives) v = back ? part.value : spot.take(part.value);
  if (gives ? v === undefined : !spot.empty && !back) return 'value';
  const was = clone(spot.get(whole));
  if (back && !sameValue(was, part.was)) return 'changed';
  const next = spot.put(whole, v);
  const now = clone(spot.get(next));
  const already = sameValue(was, now);
  return {
    whole: already ? whole : next,
    was,
    already,
    back: { path: part.path, value: was, was: now, name: part.name },
  };
}

/** A row of a list, named by what it was. */
function atRow(
  list: readonly unknown[],
  part: PagePart,
  take: (v: unknown) => unknown,
  max: number,
  back: boolean
): { list: unknown[]; step: Omit<Step, 'whole'> } | PageError {
  const gives = part.value !== undefined && part.value !== null;
  const v = gives ? (back ? part.value : take(part.value)) : undefined;
  if (gives && v === undefined) return 'value';
  const known = part.was !== undefined && part.was !== null;
  if (!gives && !known) return 'bad';
  const at = known ? list.findIndex(x => sameValue(x, part.was)) : -1;
  const there = gives && list.some(x => sameValue(x, v));
  if (known && at < 0 && !there) return 'changed';
  // Done already: the same block twice does nothing, and a request that
  // comes again after a restart of the app is no second block.
  if (there) {
    const done = known && at >= 0 && !sameValue(list[at], v);
    if (!done) {
      return {
        list: [...list],
        step: { was: v, already: true, back: { ...part, value: v, was: v } },
      };
    }
  }
  const next = [...list];
  if (known) {
    const was = clone(list[at]);
    if (gives && !there) next[at] = v;
    else next.splice(at, 1);
    return {
      list: next,
      step: {
        was,
        already: false,
        back: { path: part.path, value: was, was: there ? undefined : v, at },
      },
    };
  }
  if (next.length >= max) return 'full';
  next.splice(
    back ? Math.min(part.at ?? next.length, next.length) : next.length,
    0,
    v
  );
  return {
    list: next,
    step: { was: undefined, already: false, back: { path: part.path, was: v } },
  };
}

// --- the settings the page may change ---------------------------------------

interface Rule {
  /** What the change is made on: as stored, or what the page began with. */
  start(raw: unknown): unknown;
  change(whole: unknown, part: PagePart, back: boolean): Step | PageError;
  /** What is stored in the end (only the meters: with their history). */
  end?(raw: unknown, whole: unknown, nowMs: number): unknown;
  /** As the page reads it; without it: as stored. */
  look?(raw: unknown): unknown;
}

const ID = /^[A-Za-z0-9-]{1,64}$/;
const yesNo = (v: unknown): unknown => (typeof v === 'boolean' ? v : undefined);
const onlyTrue = (v: unknown): unknown => (v === true ? true : undefined);
const oneOf =
  (list: readonly unknown[]) =>
  (v: unknown): unknown =>
    list.includes(v) ? v : undefined;
/** Kept only when the reader of the app gives just the same. */
const heldTo =
  (read: (v: unknown) => unknown) =>
  (v: unknown): unknown =>
    sameValue(read(v), v) ? v : undefined;

/** The field `k` of an object. */
const field = (
  k: string,
  take: Spot['take'],
  more: Partial<Spot> = {}
): Spot => ({
  get: w => own(objOf(w), k),
  put: (w, v) =>
    v === undefined ? without(objOf(w), k) : { ...objOf(w), [k]: v },
  take,
  ...more,
});

/** `spot` inside the object under `k`. */
const inside = (k: string, spot: Spot): Spot => ({
  ...spot,
  get: w => spot.get(own(objOf(w), k)),
  put: (w, v) => ({ ...objOf(w), [k]: spot.put(own(objOf(w), k), v) }),
});

/** One thing in a set (a list where each stands once): there or not. */
const member = (item: string | number, sort = false): Spot => ({
  get: w => (Array.isArray(w) && w.includes(item) ? true : undefined),
  put: (w, v) => {
    const rest = (Array.isArray(w) ? w : []).filter(x => x !== item);
    if (v !== true) return rest;
    // At its old place when it was there already.
    if (Array.isArray(w) && w.includes(item)) return w;
    const all = [...rest, item];
    return sort ? all.sort((a, b) => Number(a) - Number(b)) : all;
  },
  take: onlyTrue,
  empty: true,
});

/** A setting of a few fields, each its own place. */
const places = (
  start: Rule['start'],
  find: (path: readonly string[]) => Spot | null,
  more: Partial<Rule> = {}
): Rule => ({
  start,
  change: (whole, part, back) => {
    const spot = find(part.path);
    return spot === null ? 'bad' : atSpot(whole, part, spot, back);
  },
  ...more,
});

/** A setting that is one value. */
const single = (take: Spot['take']): Rule =>
  places(
    raw => raw ?? undefined,
    path =>
      path.length === 0
        ? { get: w => w ?? undefined, put: (_w, v) => v, take }
        : null
  );

/** A setting that is a list of rows. */
const rows = (
  start: (raw: unknown) => unknown[],
  take: (v: unknown) => unknown,
  max: number,
  more: Partial<Rule> = {}
): Rule => ({
  start,
  change: (whole, part, back) => {
    if (part.path.length > 0) return 'bad';
    const r = atRow(whole as unknown[], part, take, max, back);
    return typeof r === 'string' ? r : { ...r.step, whole: r.list };
  },
  ...more,
});

const PLAN_IDS: ReadonlyMap<string, number | string> = new Map(
  SETTING_DEFS.filter(d => !d.fixed && d.id !== 'reservePct').map(d => [
    d.id,
    d.def,
  ])
);
/** What tab Prices and costs saves: says nothing about the battery. */
const TARIFF: ReadonlySet<string> = new Set(
  SETTING_DEFS.filter(d => d.group === 'tariff').map(d => d.id)
);

/**
 * Only what differs from the default is stored; the capacity always, once it
 * was chosen ("not chosen yet" then stops).
 */
const planSpot = (id: string): Spot | null => {
  const def = PLAN_IDS.get(id);
  if (def === undefined) return null;
  return {
    get: w => own(objOf(w), id),
    put: (w, v) =>
      v === undefined || (v === def && id !== 'capKwh')
        ? without(objOf(w), id)
        : { ...objOf(w), [id]: v },
    take: v => {
      if (typeof v !== typeof def) return undefined;
      const r = readPlanSettings({ [id]: v });
      return r.notes.length === 0 && r.values[id] === v ? v : undefined;
    },
    empty: true,
  };
};

/**
 * The numbers as GET /plan/settings gives them: only those that count, so a
 * stored one that is no number, or out of its range, does not show as if the
 * plan uses it. 0.7.2: a reserve that stands there alone, as in a new
 * installation, is no save of that sheet.
 */
function planAsRead(raw: unknown): unknown {
  if (!isObj(raw) || Object.keys(raw).join() === 'reservePct') return null;
  const { values, changed } = readPlanSettings(raw);
  const own: Obj = Object.fromEntries(changed.map(id => [id, values[id]]));
  return capacityStored(raw) === true ? { ...own, capKwh: values.capKwh } : own;
}

const blockOf = (v: unknown): unknown =>
  readSchedule({ blocks: [v] }).schedule.blocks[0];
const planeOf = (v: unknown): unknown => {
  const r = parsePlanes([v]);
  if (r.planes.length !== 1 || r.notes.length > 0 || !isObj(v))
    return undefined;
  const { kwp, tilt, compass } = v;
  // Numbers, not a text with one in it; 360 stays 360 on the screen.
  return [kwp, tilt, compass].every(x => typeof x === 'number')
    ? { ...r.planes[0], kwp, tilt, compass }
    : undefined;
};
const nameOf = (v: unknown): unknown => readPeakRows([v])[0];

/** Would a plug sit behind itself, also with plugs in between? */
function ring(devices: Obj, id: string): boolean {
  const seen = new Set<string>();
  let p = own(objOf(own(devices, id)), 'parent');
  while (typeof p === 'string' && !seen.has(p)) {
    if (p === id) return true;
    seen.add(p);
    p = own(objOf(own(devices, p)), 'parent');
  }
  return false;
}

/** Per device its fields. */
const devicePlaces = (
  path: readonly string[],
  fields: Record<string, Spot>
): Spot | null => {
  const [devices, id, f] = path;
  if (path.length !== 3 || devices !== 'devices' || !ID.test(id!)) return null;
  const spot = Object.hasOwn(fields, f!) ? fields[f!]! : null;
  return spot === null ? null : inside('devices', inside(id!, spot));
};

const deviceId = (v: unknown): unknown =>
  typeof v === 'string' && ID.test(v) ? v : undefined;

const watt =
  (name: 'w' | 'off') =>
  (v: unknown): unknown => {
    const one = readLampSettings({ devices: { x: { w: 1, [name]: v } } });
    return one.devices.x?.[name] === v ? v : undefined;
  };

const DAYS_KEPT = single(heldTo(clampRetentionDays));

const RULES: Readonly<Record<string, Rule>> = {
  // Sturing: each by itself.
  [SELF_MODE_KEY]: single(heldTo(readSelfMode)),
  [NO_OTHER_EMS_KEY]: single(yesNo),
  [SUN_HOLD_KEY]: single(yesNo),
  [EMPTY_CHARGE_KEY]: single(yesNo),
  [SHAVE_KEY]: single(yesNo),
  [SHAVE_HELP_KEY]: single(yesNo),
  [SHAVE_W_KEY]: single(heldTo(shaveLimit)),
  [SCHEDULE_KEY]: {
    // An unknown strategy counts as "ems", on the page as in the app.
    start: raw => ({
      ...objOf(raw),
      base: readSchedule(raw).schedule.base,
      blocks: Array.isArray(objOf(raw).blocks) ? objOf(raw).blocks : [],
    }),
    change: (whole, part, back) => {
      if (part.path.length !== 1) return 'bad';
      if (part.path[0] === 'base') {
        const take = heldTo(v => readSchedule({ base: v }).schedule.base);
        return atSpot(whole, part, field('base', take), back);
      }
      if (part.path[0] !== 'blocks') return 'bad';
      const w = whole as { blocks: unknown[] };
      const r = atRow(w.blocks, part, blockOf, 100, back);
      return typeof r === 'string'
        ? r
        : { ...r.step, whole: { ...w, blocks: r.list } };
    },
  },
  // Instellen, Accu and Stroomcontract; the reserve goes along (below).
  [PLAN_SETTINGS_KEY]: places(
    objOf,
    path => (path.length === 1 ? planSpot(path[0]!) : null),
    { look: planAsRead }
  ),
  [BATTERY_MODEL_KEY]: single(heldTo(readBatteryModel)),
  [PROFILE_KEY]: places(objOf, path =>
    path.length === 1 && path[0] === 'smart' ? field('smart', yesNo) : null
  ),
  [FEED_IN_KEY]: single(v =>
    // "Not this supplier any more" is stored as an empty name.
    isObj(v) && v.supplier === ''
      ? { supplier: '' }
      : (readFeedIn(v) ?? undefined)
  ),
  // Instellen, Meterkast.
  [GROUP_KEY]: places(
    readGroupSettings,
    path => {
      const [k, id] = path;
      if (path.length === 2 && k === 'plugs' && ID.test(id!)) {
        return inside('plugs', member(id!));
      }
      if (path.length !== 1) return null;
      if (k === 'shared' || k === 'intervene') return field(k, yesNo);
      return k === 'amps'
        ? field(
            k,
            heldTo(v => readGroupSettings({ amps: v }).amps)
          )
        : null;
    },
    { look: readGroupSettings }
  ),
  [MAINS_KEY]: single(mainsAnswer),
  // Instellen, Meters en zon.
  [SOLAR_PLANES_KEY]: rows(
    raw => (Array.isArray(raw) ? raw : parsePlanes(raw).planes),
    planeOf,
    MAX_PLANES
  ),
  [ROLES_KEY]: {
    start: raw => readRoles(raw)?.current ?? {},
    change: (whole, part, back) => {
      const cur = whole as Record<string, RoleRef[]>;
      const [head, role] = part.path;
      if (head !== 'current') return 'bad';
      if (part.path.length === 1) {
        // The whole proposal: only over what stood on the screen.
        if (!sameValue(cur, readCurrent(part.was))) return 'changed';
        const next = readCurrent(part.value);
        return {
          whole: next,
          was: cur,
          already: sameValue(cur, next),
          back: { path: part.path, value: cur, was: next },
        };
      }
      const one = (v: unknown): unknown =>
        readCurrent({ [role!]: [v] })[role!]?.[0];
      const list = Object.hasOwn(cur, role!) ? cur[role!]! : [];
      const r = atRow(list, part, one, 9, back);
      if (typeof r === 'string') return r;
      const next = { ...cur, [role!]: r.list as RoleRef[] };
      // More meters than this role takes: the reader would leave one out.
      const read = readCurrent(next);
      if ((read[role!] ?? []).length !== r.list.length) return 'full';
      return { ...r.step, whole: read };
    },
    // Which meter from when: past days are counted with it.
    end: (raw, whole, nowMs) =>
      applyRoles(
        readRoles(raw),
        whole as Record<string, RoleRef[]>,
        Math.floor(nowMs / 1000)
      ),
    look: raw => ({ current: readRoles(raw)?.current ?? {} }),
  },
  // Apparaten en lampen, and the lists on Inzicht.
  [APPLIANCES_KEY]: {
    start: readApplianceSettings,
    change: (whole, part, back) => {
      const spot = devicePlaces(part.path, {
        role: field('role', oneOf(['shift', 'fixed', 'off']), { empty: true }),
        parent: field('parent', deviceId, { empty: true }),
        hidden: field('hidden', onlyTrue, { empty: true }),
        noAdvice: field('noAdvice', onlyTrue, { empty: true }),
      });
      if (spot === null) return 'bad';
      const step = atSpot(whole, part, spot, back);
      if (typeof step === 'string' || part.path[2] !== 'parent') return step;
      // Changed on another phone meanwhile: never a circle.
      return ring(objOf(objOf(step.whole).devices), part.path[1]!)
        ? 'ring'
        : step;
    },
    look: readApplianceSettings,
  },
  [LAMPS_KEY]: {
    start: readLampSettings,
    change: (whole, part, back) => {
      const w = field('w', watt('w'), { empty: true });
      const spot = devicePlaces(part.path, {
        // Without its watts "off" says nothing: it goes with them.
        w: {
          ...w,
          put: (x, v) =>
            w.put(v === undefined ? without(objOf(x), 'off') : x, v),
        },
        off: field('off', watt('off'), { empty: true }),
        parent: field('parent', deviceId, { empty: true }),
      });
      if (spot === null) return 'bad';
      return atSpot(whole, part, spot, back);
    },
    // A lamp with nothing left is no lamp any more; "off" alone neither.
    end: (_raw, whole) => readLampSettings(whole),
    look: readLampSettings,
  },
  [PEAK_NAMES_KEY]: rows(readPeakRows, nameOf, 1000, {
    // Of the names that ended the newest twenty stay, as the reader has it:
    // one more is no reason to refuse it. 0.7.2: and so of what was no.
    end: (_raw, whole) => keptRows(whole as PeakName[]),
    look: readPeakRows,
  }),
  [PLANNED_KEY]: {
    start: readPlanned,
    change: (whole, part, back) => {
      const [id] = part.path;
      if (part.path.length !== 1 || !ID.test(id!)) return 'bad';
      const spot: Spot = {
        get: w => (w as Array<{ id: string }>).find(x => x.id === id),
        put: (w, v) => [
          ...(w as Array<{ id: string }>).filter(x => x.id !== id),
          ...(v === undefined ? [] : [v]),
        ],
        take: v => readPlanned([v]).find(x => x.id === id),
        empty: true,
      };
      return atSpot(whole, part, spot, back);
    },
    look: readPlanned,
  },
  // Instellen, Opnemen.
  [SELECTION_KEY]: {
    start: raw => (isObj(raw) && isObj(raw.devices) ? raw : { devices: {} }),
    change: (whole, part, back) => {
      const [head, id, cap] = part.path;
      if (part.path.length === 0) {
        // Every tick away at once; nothing else as a whole.
        const all: Spot = {
          get: w => w,
          put: (_w, v) => v,
          take: v =>
            selectionSize(readSelection(v)) === 0 ? { devices: {} } : undefined,
        };
        return atSpot(whole, part, all, back);
      }
      if (part.path.length !== 3 || head !== 'devices') return 'bad';
      if (!ID.test(id!)) return 'bad';
      const caps = member(cap!);
      const spot: Spot = {
        get: w =>
          caps.get(own(objOf(own(objOf(objOf(w).devices), id!)), 'caps')),
        put: (w, v) => {
          const devices = objOf(objOf(w).devices);
          const d = objOf(own(devices, id!));
          const next = caps.put(own(d, 'caps'), v) as unknown[];
          const name =
            typeof part.name === 'string' && part.name !== ''
              ? part.name.slice(0, 100)
              : (own(d, 'name') ?? id);
          return {
            ...objOf(w),
            devices:
              next.length === 0
                ? without(devices, id!)
                : { ...devices, [id!]: { ...d, name, caps: next } },
          };
        },
        take: onlyTrue,
        empty: true,
      };
      const step = atSpot(whole, part, spot, back);
      if (typeof step === 'string' || part.value !== true) return step;
      // Too many, or no name of a value: the recorder would leave it out.
      const kept = readSelection(step.whole).devices[id!];
      return kept?.caps.includes(cap!) ? step : 'full';
    },
  },
  [ENABLED_KEY]: single(yesNo),
  [RETENTION_KEY]: {
    ...DAYS_KEPT,
    // Fewer days: once a day the app throws away what is older, so the page
    // asks first, about the number on its screen. Was that changed meanwhile
    // on another phone, then the question was about something else.
    change: (whole, part, back) => {
      const now = clampRetentionDays(whole);
      const less = typeof part.value === 'number' && part.value < now;
      if (!back && less && clampRetentionDays(part.was) !== now)
        return 'changed';
      return DAYS_KEPT.change(whole, part, back);
    },
  },
  // Instellen, Meldingen and Weergave; Inzicht, Rapport and Kosten.
  [NOTIFY_KEY]: places(
    readNotify,
    path => {
      const [k, kind, way] = path;
      const kinds = readNotify(null).kinds;
      if (path.length === 0) {
        return { get: w => w, put: (_w, v) => v, take: heldTo(readNotify) };
      }
      if (path.length === 3 && k === 'kinds' && Object.hasOwn(kinds, kind!)) {
        return way === 'timeline' || way === 'flow'
          ? inside('kinds', inside(kind!, field(way, yesNo)))
          : null;
      }
      if (path.length === 2 && k === 'planHours') {
        const hour = /^(\d|1\d|2[0-3])$/.test(kind!) ? Number(kind) : null;
        return hour === null ? null : inside('planHours', member(hour, true));
      }
      if (path.length !== 1) return null;
      if (k === 'staleAll') return field(k, yesNo);
      return k === 'reportHour'
        ? field(
            k,
            heldTo(v => readNotify({ reportHour: v }).reportHour)
          )
        : null;
    },
    { look: readNotify }
  ),
  [TONE_KEY]: single(heldTo(readTone)),
  [STEERING_KEY]: rows(
    raw => (Array.isArray(raw) ? raw : []),
    v => readSteering([v])[0],
    500
  ),
  [WEEK_START_KEY]: single(oneOf(['mon', 'sun'])),
  [PAGE_THEME_KEY]: single(oneOf(PAGE_THEMES)),
  // Vandaag: a question that was put away ("Later").
  [ASKS_LATER_KEY]: places(
    readAsksLater,
    path =>
      path.length === 1 && ASK_ID.test(path[0]!) ? member(path[0]!) : null,
    { look: readAsksLater }
  ),
  [REPORT_SETTINGS_KEY]: places(readReportSettings, path => {
    const all = readReportSettings(null);
    return path.length === 1 && Object.hasOwn(all, path[0]!)
      ? field(path[0]!, yesNo)
      : null;
  }),
};

/** Every setting the page may change this way, for the tests. */
export const PAGE_CHANGE_KEYS: readonly string[] = [
  ...Object.keys(RULES),
  RESERVE_CHANGE,
];

/** A setting as the page reads it. */
const lookAt = (key: string, raw: unknown): unknown => {
  if (key === RESERVE_CHANGE) return reserveNow(raw);
  const { look } = RULES[key]!;
  return clone((look ? look(raw) : raw) ?? null);
};

// --- one change ------------------------------------------------------------

/** What is stored under each setting, before and after. */
interface Stored {
  key: string;
  before: unknown;
  after: unknown;
}
interface Made {
  stored: Stored[];
  back: PagePart[];
  was: unknown[];
  same: boolean;
}

/** `parts` made on what is stored; nothing is stored here. */
function make(
  key: string,
  parts: readonly PagePart[],
  get: (key: string) => unknown,
  nowMs: number,
  isBack: boolean
): Made | PageError {
  const rule = RULES[key]!;
  const before = clone(get(key) ?? null);
  let whole = rule.start(clone(before));
  const back: PagePart[] = [];
  const was: unknown[] = [];
  let same = before !== null;
  for (const part of parts) {
    const step = rule.change(whole, part, isBack);
    if (typeof step === 'string') return step;
    whole = step.whole;
    was.push(step.was ?? null);
    // As it stood; but with nothing stored yet the tap itself is the choice
    // ("eigen groep"), and it is stored.
    if (step.already && before !== null) continue;
    same = false;
    back.unshift(step.back);
  }
  if (same) return { stored: [], back: [], was, same };
  const after = clone(rule.end?.(clone(before), whole, nowMs) ?? whole);
  // The reader left something out: "off" of a lamp without its watts, or one
  // lamp too many.
  if (key === LAMPS_KEY && !isBack && !sameValue(after, dropEmpty(whole))) {
    const devices = objOf(objOf(dropEmpty(whole)).devices);
    const alone = parts.every(({ path: [, id] }) => {
      const one = { devices: { [id!]: own(devices, id!) } };
      return sameValue(readLampSettings(one), dropEmpty(one));
    });
    return alone ? 'full' : 'value';
  }
  if (key === PEAK_NAMES_KEY) {
    const list = after as PeakName[];
    if (readPeakRows(list).length !== list.length) {
      return list.filter(isOpen).length > MAX_PEAK_NAMES ? 'full' : 'value';
    }
  }
  const stored: Stored[] = [{ key, before, after }];
  if (key === PLAN_SETTINGS_KEY && !isBack) {
    const kept = reserveBeside(parts, get);
    if (kept !== null) stored.push(kept);
  }
  return { stored, back, was, same };
}

/** Lamps without anything in them left out. */
const dropEmpty = (whole: unknown): unknown => ({
  devices: Object.fromEntries(
    Object.entries(objOf(objOf(whole).devices)).filter(
      ([, v]) => Object.keys(objOf(v)).length > 0
    )
  ),
});

/**
 * The reserve may have been chosen before anything of the sheet Accu was
 * saved: then it says nothing about the battery (`bare`, reserve.ts). From a
 * number of that sheet on it does; the tariff says nothing either.
 */
function reserveBeside(
  parts: readonly PagePart[],
  get: (key: string) => unknown
): Stored | null {
  if (parts.every(p => TARIFF.has(p.path[0]!))) return null;
  const raw = clone(get(RESERVE_KEY) ?? null);
  if (readReserveKept(raw)?.bare !== 1) return null;
  return { key: RESERVE_KEY, before: raw, after: without(objOf(raw), 'bare') };
}

/**
 * 0.7.2: "Later" at the question about the backup outlet. The reserve stays,
 * and only a question that still waits can be put off.
 */
function makeLater(
  part: PagePart,
  get: (key: string) => unknown
): Made | PageError {
  if (part.path.length !== 1 || part.path[0] !== 'later') return 'bad';
  if (part.value !== true) return 'value';
  const plan = get(PLAN_SETTINGS_KEY);
  const kept = clone(get(RESERVE_KEY) ?? null);
  const { ask } = reserveView(plan, kept);
  if (ask === undefined) return 'changed';
  const was = [reserveNow(plan)];
  if (ask === 'later') return { stored: [], back: [], was, same: true };
  const after = { ...objOf(kept), ask: 2 };
  return {
    stored: [{ key: RESERVE_KEY, before: kept, after }],
    back: [],
    was,
    same: false,
  };
}

/** The reserve as it is from now on (tab Sturing): two settings together. */
function makeReserve(
  parts: readonly PagePart[],
  get: (key: string) => unknown,
  nowMs: number
): Made | PageError {
  const [part] = parts;
  if (parts.length !== 1) return 'bad';
  if (part!.path.length > 0) return makeLater(part!, get);
  const plan = clone(get(PLAN_SETTINGS_KEY) ?? null);
  const kept = clone(get(RESERVE_KEY) ?? null);
  const w = setReserve(plan, kept, part!.value, nowMs, true);
  if (w === null) return 'value';
  const was = [reserveNow(plan)];
  // It is this one already, and for good (no way back on tab Vandaag). While
  // the question about the backup outlet waits, the same number answers it.
  const view = reserveView(plan, kept);
  if (view.pct === part!.value && view.was === null && view.ask === undefined)
    return { stored: [], back: [], was, same: true };
  return {
    // First what it was: `keepReserve` in quick.ts says why.
    stored: [
      { key: RESERVE_KEY, before: kept, after: clone(w.kept) },
      { key: PLAN_SETTINGS_KEY, before: plan, after: clone(w.plan) },
    ],
    back: [],
    was,
    same: false,
  };
}

// --- the desk --------------------------------------------------------------

export interface PageStore {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}
export interface PageChangeDeps {
  settings: () => PageStore;
  now: () => number;
  /**
   * A change was stored, or taken back: its key and what is stored under it
   * now (app.ts: other meters go among the events, the reserve asks for a
   * plan).
   */
  changed?: (key: string, value: unknown) => void;
}

interface Kept {
  answer: PageAnswer;
  /** For the way back; null = nothing was stored. */
  made: { key: string; stored: Stored[]; back: PagePart[] } | null;
  at: number;
}

/**
 * So many answers are kept, and so long. The page takes "no longer known" for
 * "the app started again", so not a few: seven phones and a page that closes
 * with thirty taps come to more than forty in the half minute that counts.
 */
const KEEP = 300;
const KEEP_MS = 10 * 60_000;
/** With what is needed for a way back (whole settings): only the last ones. */
const KEEP_BACK = 40;
/** Homey tells the app of a stored setting within this. */
const FROM_PAGE_MS = 2000;
const MAX_PARTS = 5000;
const MAX_AND = 30;
const REQUEST_ID = /^[\w-]{4,60}$/;

export class PageChanges {
  private readonly kept = new Map<string, Kept>();
  /** Of those the ones with a way back, the last one last. */
  private readonly backs: Kept[] = [];
  /** When the page last stored something under a setting (ms). */
  private readonly from = new Map<string, number>();
  /** From when every request is remembered (ms). */
  private since: number;

  constructor(private readonly deps: PageChangeDeps) {
    this.since = deps.now();
  }

  /** This setting was just stored by a tap on the page. */
  fromPage(key: string): boolean {
    const at = this.from.get(key);
    return at !== undefined && this.deps.now() - at < FROM_PAGE_MS;
  }

  /** POST /page/change. Never throws. */
  do(body: unknown): PageAnswer {
    try {
      const { gone, look, and } = objOf(body);
      const known = this.giveUp(gone);
      const answer = this.doIt(body);
      // The page closes: the taps that waited behind this one, in their
      // order. Nobody hears of them now; should the page go on after all, it
      // asks each by its own name.
      for (const one of Array.isArray(and) ? and.slice(0, MAX_AND) : [])
        this.doIt(one);
      if (known === null) return answer;
      const now: Record<string, unknown> = {};
      for (const key of Array.isArray(look) ? look.slice(0, 20) : []) {
        if (PAGE_CHANGE_KEYS.includes(key as string)) {
          now[key as string] = this.look(key as string);
        }
      }
      return { ...answer, known, since: this.since, now };
    } catch {
      return { ok: false, id: null, at: this.deps.now(), error: 'not_kept' };
    }
  }

  /** What the page gave up: stored already, or never any more. */
  private giveUp(raw: unknown): PageAnswer['known'] | null {
    if (!Array.isArray(raw)) return null;
    const at = this.deps.now();
    const known: Record<string, PageAnswer | null> = {};
    for (const id of raw.slice(0, 20) as unknown[]) {
      if (typeof id !== 'string' || !REQUEST_ID.test(id)) continue;
      const kept = this.kept.get(id);
      // Asked about it before ('late'): still never seen.
      if (kept && kept.answer.error !== 'late') known[id] = this.tell(kept, at);
      else {
        if (!kept) {
          this.keep(id, { ok: false, id, at, error: 'late' }, null, at);
        }
        known[id] = null;
      }
    }
    return known;
  }

  private doIt(body: unknown): PageAnswer {
    const at = this.deps.now();
    const b = objOf(body);
    const id = typeof b.id === 'string' && REQUEST_ID.test(b.id) ? b.id : null;
    const no = (error: PageError, key?: string): PageAnswer => ({
      ok: false,
      id,
      at,
      error,
      ...(key === undefined ? {} : { key, value: this.look(key) }),
    });
    if (id === null) return no('bad');
    // Asked again: the answer of then, with how it is now.
    const before = this.kept.get(id);
    if (before) return this.tell(before, at);
    // Before "too late": that would say that it was never stored.
    if (typeof b.sent === 'number' && b.sent < this.since) {
      const key = PAGE_CHANGE_KEYS.includes(b.key as string) ? b.key : null;
      return no('lost', (key as string | null) ?? undefined);
    }
    if (typeof b.by === 'number' && at > b.by) return no('late');
    // Only to hear of what was given up.
    if (b.gone !== undefined && b.key === undefined && b.undo === undefined) {
      return { ok: true, id, at };
    }
    let answer: PageAnswer;
    let made: Kept['made'] = null;
    if (b.undo !== undefined) {
      answer = this.back(String(b.undo), id, at, no);
    } else {
      const key = typeof b.key === 'string' ? b.key : '';
      const parts = partsOf(b.changes);
      if (!PAGE_CHANGE_KEYS.includes(key) || parts === null) return no('bad');
      const get = (k: string): unknown => this.deps.settings().get(k);
      const r =
        key === RESERVE_CHANGE
          ? makeReserve(parts, get, at)
          : make(key, parts, get, at, false);
      if (typeof r === 'string') answer = no(r, key);
      else if (!this.store(key, r.stored)) answer = no('not_kept', key);
      else {
        if (!r.same) made = { key, stored: r.stored, back: r.back };
        const same = r.same ? { same: true as const } : {};
        answer = { ok: true, id, at, key, was: r.was, ...same };
      }
    }
    return this.tell(this.keep(id, answer, made, at), at);
  }

  /** An answer with how it is now, and whether there is a way back now. */
  private tell({ answer, made }: Kept, at: number): PageAnswer {
    const { key } = answer;
    return {
      ...answer,
      at,
      ...(key === undefined ? {} : { value: this.look(key) }),
      ...(made === null ? {} : { undo: true as const }),
    };
  }

  /** What the change `of` made, back to what it was. */
  private back(
    of: string,
    id: string,
    at: number,
    no: (error: PageError, key?: string) => PageAnswer
  ): PageAnswer {
    const { made } = this.kept.get(of) ?? { made: null };
    if (made === null) return no('gone');
    const { key } = made;
    const settings = this.deps.settings();
    let next: Stored[];
    if (made.stored.every(s => sameValue(settings.get(s.key), s.after))) {
      next = made.stored.map(s => ({
        key: s.key,
        before: s.after,
        after: s.before,
      }));
    } else {
      const r = this.backAlone(made, at);
      if (typeof r === 'string') return no(r, key);
      next = r;
    }
    if (!this.store(key, next)) return no('not_kept', key);
    this.kept.get(of)!.made = null; // once
    return { ok: true, id, at, key };
  }

  /** Something else changed too: only the own places go back. */
  private backAlone(
    made: NonNullable<Kept['made']>,
    at: number
  ): Stored[] | PageError {
    const get = (k: string): unknown => this.deps.settings().get(k);
    if (made.key !== RESERVE_CHANGE) {
      const r = make(made.key, made.back, get, at, true);
      if (typeof r === 'string') return r;
      const [first] = r.stored;
      return first ? [first, ...this.bareAgain(made, first.after)] : [];
    }
    const [kept, plan] = made.stored as [Stored, Stored | undefined];
    // Chosen again since, here or on tab Vandaag. (`bare` alone: a number of
    // the sheet Accu was saved, and that stays so.)
    const beside = clone(get(RESERVE_KEY) ?? null);
    const plain = (raw: unknown): unknown =>
      isObj(raw) ? without(raw, 'bare') : raw;
    if (!sameValue(plain(beside), plain(kept.after))) return 'changed';
    const bare = own(objOf(beside), 'bare') === 1;
    const first: Stored = {
      key: RESERVE_KEY,
      before: beside,
      after: bare ? kept.before : plain(kept.before),
    };
    if (plan === undefined) return [first]; // "Later": the reserve stayed
    const now = clone(get(PLAN_SETTINGS_KEY) ?? null);
    const pct = (raw: unknown): unknown => own(objOf(raw), 'reservePct');
    if (!sameValue(pct(now), pct(plan.after))) return 'changed';
    const was = pct(plan.before);
    const next =
      was === undefined
        ? without(objOf(now), 'reservePct')
        : { ...objOf(now), reservePct: was };
    return [first, { key: PLAN_SETTINGS_KEY, before: now, after: next }];
  }

  /**
   * The number of the sheet Accu is gone again and only the reserve (and the
   * tariff) is left: then those say nothing about the battery, as before.
   */
  private bareAgain(made: NonNullable<Kept['made']>, plan: unknown): Stored[] {
    const was = made.stored.find(s => s.key === RESERVE_KEY);
    const now = clone(this.deps.settings().get(RESERVE_KEY) ?? null);
    if (was === undefined || readReserveKept(now) === null) return [];
    const bare = { ...objOf(now), bare: 1 };
    return reserveAlone(plan, bare)
      ? [{ key: RESERVE_KEY, before: now, after: bare }]
      : [];
  }

  private look(key: string): unknown {
    const at = key === RESERVE_CHANGE ? PLAN_SETTINGS_KEY : key;
    return lookAt(key, this.deps.settings().get(at));
  }

  /** All or nothing; false when Homey did not take it. */
  private store(key: string, list: readonly Stored[]): boolean {
    const settings = this.deps.settings();
    const done: Stored[] = [];
    try {
      for (const s of list) {
        this.from.set(s.key, this.deps.now());
        settings.set(s.key, clone(s.after ?? null));
        done.push(s);
      }
    } catch {
      for (const s of done) {
        try {
          settings.set(s.key, clone(s.before ?? null));
        } catch {
          // Homey takes nothing now: the page is told that it failed.
        }
      }
      return false;
    }
    try {
      // Not for "Later": only what is kept beside the reserve is another.
      if (list.some(s => s.key !== RESERVE_KEY)) {
        this.deps.changed?.(key, clone(list[0]!.after ?? null));
      }
    } catch {
      // It is stored: what the app does with it comes at the next run.
    }
    return true;
  }

  private keep(
    id: string,
    answer: PageAnswer,
    made: Kept['made'],
    at: number
  ): Kept {
    const one: Kept = { answer, made, at };
    this.kept.set(id, one);
    if (made !== null) this.backs.push(one);
    if (this.backs.length > KEEP_BACK) this.backs.shift()!.made = null;
    for (const [k, v] of this.kept) {
      if (this.kept.size <= KEEP && at - v.at <= KEEP_MS) break;
      this.kept.delete(k);
      this.since = Math.max(this.since, v.at);
    }
    return one;
  }
}

function partsOf(raw: unknown): PagePart[] | null {
  if (!Array.isArray(raw) || raw.length === 0 || raw.length > MAX_PARTS) {
    return null;
  }
  const out: PagePart[] = [];
  for (const x of raw) {
    if (!isObj(x) || !Array.isArray(x.path) || x.path.length > 4) return null;
    if (!x.path.every(p => typeof p === 'string' && p.length <= 100)) {
      return null;
    }
    out.push({
      path: x.path as string[],
      value: clone(x.value),
      was: clone(x.was),
      ...(typeof x.name === 'string' ? { name: x.name } : {}),
    });
  }
  return out;
}
