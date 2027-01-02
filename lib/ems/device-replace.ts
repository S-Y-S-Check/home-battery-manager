import { createHash } from 'node:crypto';
import type { SignalRow } from '../db/types';
import { RENAMED_CAPABILITIES } from '../homey/capability-rename';
import { DONE_META_KEY, NO_LOG_META_KEY } from '../recorder/backfill';
import {
  isBatteryDevice,
  selectionAfterMerge,
} from '../recorder/merge-devices';
import { readSelection, SELECTION_KEY } from '../recorder/selection';
import {
  applyRoles,
  batteriesOf,
  BATTERY_METER,
  HOUSE_SIDE,
  capabilityFor,
  isMirror,
  OWN_APP,
  PLUG,
  readRoles,
  ROLES_KEY,
  type RoleRef,
  type Roles,
} from '../roles/roles';
import { parsePlanes, SOLAR_PLANES_KEY } from '../solar/planes';
import {
  hasRecordableCapability,
  type DeviceSnapshot,
} from '../webapi/devices';
import {
  APPLIANCES_KEY,
  defaultRole,
  readApplianceSettings,
  type ApplianceRole,
  type ApplianceSetting,
} from './appliances';
import { AWAY_KEY } from './away';
import { GRID_FAILOVER_META, readFailover } from './grid-failover';
import { GROUP_KEY, readGroupSettings } from './group-guard';
import { LAMPS_KEY, readLampSettings, type LampSetting } from './lamps';
import { PEAK_NAMES_KEY, readPeakRows } from './peak-names';
import { PLANNED_KEY, readPlanned } from './planned-runs';
import {
  lastMeasuredMs,
  newestUpdateMs,
  QUIET_MS,
  type ReplaceHint,
} from './stale-devices';
import { isNeverPlug, isPlugLike } from './unrecorded';

/**
 * 0.6.4: "Vervangen door…". A plug or meter that replaces another one sits in
 * the same place, so everything the app keeps moves along in one step: the
 * measurements, every setting that names the device, its place in the group
 * of the battery, its task on tab Bronnen, and the small state. This file
 * says whether it may, what moves, and what the settings and the state become;
 * `recorder/replace.ts` carries it out.
 *
 * Some of it feeds the steering (the battery's plug, the group, the grid
 * meter). So the new device must be reachable, fresh and suitable, and must
 * agree with the battery's own reading or a second meter where there is one.
 *
 * Pure: no Homey, no clock, no database.
 */

/** Per appliance the date of its last "good moment" (meta, `shadow.ts`). */
export const GOOD_META = 'applianceGood';
/** The devices told about as "meet niet meer" (meta, `shadow.ts`). */
export const STALE_META = 'staleSent';
/** The plugs seen, with when first (meta, `shadow.ts`). */
export const SEEN_META = 'plugsSeen';
/** Which device was merged into which (meta, `recorder/service.ts`). */
export const DEVICE_MERGES_META_KEY = 'device_merges';
/** {"<old id>": "<new id>"}: for flow cards that name the old plug. */
export const DEVICE_ALIASES_META = 'deviceAliases';

/** The old device gave no new value for this long: it stopped. */
export const SILENT_MS = 10 * 60_000;
/** The new one must have given a value within this time. */
export const FRESH_MS = 5 * 60_000;
/** Longer side by side: the new plug was another appliance's. */
export const BOTH_MAX_QUARTERS = 48 * 4;
/** From here the battery's own reading says something about its plug (W). */
export const OWN_MIN_W = 150;
/**
 * From here a second grid reading says something about a new grid meter (W):
 * with less, one that shows nothing at all falls within the margin.
 */
export const GRID_MIN_W = 400;
/** Up to here the sun on the panels of the batteries changes nothing (W). */
const SUN_NONE_W = 50;

/** How much the battery's plug may differ from its own reading (W). */
export const socketMarginW = (ownW: number): number =>
  Math.max(150, 0.15 * Math.abs(ownW));
/** The same for a grid meter beside another one (W). */
export const gridMarginW = (otherW: number): number =>
  Math.max(200, 0.1 * Math.abs(otherW));

export type OldState =
  'gone' | 'hidden' | 'empty' | 'stopped' | 'silent' | 'alive';

export type ReplaceBlock =
  | 'same'
  | 'busy'
  | 'old_unknown'
  | 'old_battery'
  | 'old_alive'
  // 0.7.2: still in Homey, only not shared with this app; or Homey did not say.
  | 'old_hidden'
  | 'old_unsure'
  | 'new_gone'
  | 'new_away'
  | 'new_own'
  | 'new_role'
  | 'new_no_power'
  | 'new_no_fit'
  | 'new_no_value'
  | 'new_quiet'
  | 'both_measured'
  | 'battery_differs'
  | 'grid_differs';

/**
 * `battery_still`, `grid_still`: cannot be compared now. `no_counters`: of a
 * grid meter.
 */
export type ReplaceWarn = 'battery_still' | 'grid_still' | 'no_counters';

export type ReplaceTask =
  | 'grid'
  | 'grid_backup'
  | 'battery'
  | 'solar'
  | 'price'
  | 'forecast'
  | 'temperature'
  | 'switch';

/** One line of "Dit gaat mee". */
export type ReplaceMove =
  | { k: 'data'; untilS: number }
  | { k: 'learned'; n: number }
  | { k: 'role'; role: ApplianceRole; noAdvice: boolean }
  | { k: 'behind'; name: string }
  | { k: 'kids'; n: number }
  | { k: 'lamp' }
  | { k: 'group' }
  | { k: 'task'; task: ReplaceTask }
  | { k: 'plane'; name: string }
  | { k: 'planned' }
  | { k: 'away' }
  | { k: 'flows' };

/** What a check needs of the new device, without its values. */
export interface ReplaceTarget {
  id: string;
  name: string;
  className: string | null;
  driverId: string | null;
  caps: string[];
}

export type SettingsBag = Record<string, unknown>;

/** Every setting that can name a device. */
export const REPLACE_SETTINGS: readonly string[] = [
  APPLIANCES_KEY,
  GROUP_KEY,
  LAMPS_KEY,
  ROLES_KEY,
  SOLAR_PLANES_KEY,
  SELECTION_KEY,
  PLANNED_KEY,
  AWAY_KEY,
  PEAK_NAMES_KEY,
];

/** Every meta row that can name a device, apart from the journal. */
export const REPLACE_METAS: readonly string[] = [
  GRID_FAILOVER_META,
  GOOD_META,
  STALE_META,
  DEVICE_MERGES_META_KEY,
  DEVICE_ALIASES_META,
  DONE_META_KEY,
  NO_LOG_META_KEY,
];

export const targetOf = (d: DeviceSnapshot): ReplaceTarget => ({
  id: d.id,
  name: d.name,
  className: d.className,
  driverId: d.driverId,
  caps: Object.keys(d.capabilities),
});

/** The target as a device without values (a journal needs no Homey). */
export const deviceOfTarget = (t: ReplaceTarget): DeviceSnapshot => ({
  id: t.id,
  name: t.name,
  zoneId: null,
  className: t.className,
  driverId: t.driverId,
  available: true,
  capabilities: Object.fromEntries(
    t.caps.map(id => [
      id,
      {
        id,
        type: 'other' as const,
        title: id,
        units: null,
        value: null,
        getable: true,
        lastUpdated: null,
      },
    ])
  ),
});

const power = (d: DeviceSnapshot): number | null => {
  const v = d.capabilities.measure_power?.value;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

const numberOf = (
  d: DeviceSnapshot | undefined,
  capability: string
): number | null => {
  const v = d?.capabilities[capability]?.value;
  return typeof v === 'number' && Number.isFinite(v) ? v : null;
};

/** Reachable, a number, and not from longer ago than `FRESH_MS`. */
const freshOf = (
  d: DeviceSnapshot | undefined,
  capability: string,
  nowMs: number
): number | null => {
  const v = numberOf(d, capability);
  if (d === undefined || !d.available || v === null) return null;
  const at = Date.parse(d.capabilities[capability]?.lastUpdated ?? '');
  return Number.isFinite(at) && nowMs - at > FRESH_MS ? null : v;
};

/**
 * `awaySinceMs` (0.7.8): since when Homey cannot reach it, when the app saw
 * that: whatever is still written to it then, it does not measure.
 */
export function oldState(
  device: DeviceSnapshot | null | undefined,
  nowMs: number,
  awaySinceMs: number | null = null
): OldState {
  if (!device) return 'gone';
  if (!hasRecordableCapability(device)) return 'empty';
  const newest = measuredMs(device, awaySinceMs);
  if (newest === null) return device.available ? 'alive' : 'silent';
  const quiet = nowMs - newest;
  if (quiet < SILENT_MS) return 'alive';
  return quiet >= QUIET_MS ? 'stopped' : 'silent';
}

/** When it last measured: not after Homey lost it. */
function measuredMs(
  device: DeviceSnapshot,
  awaySinceMs: number | null
): number | null {
  const at = lastMeasuredMs(device);
  return at === null || device.available || awaySinceMs === null
    ? at
    : Math.min(at, awaySinceMs);
}

/** The roles a device has, with what it fills them with. */
export function rolesOf(
  roles: Roles | null,
  id: string
): Array<{ role: string; slot: number; ref: RoleRef }> {
  return Object.entries(roles?.current ?? {}).flatMap(([role, refs]) =>
    refs.flatMap((ref, slot) =>
      ref.deviceId === id ? [{ role, slot, ref }] : []
    )
  );
}

const taskOf = (role: string, slot: number): ReplaceTask => {
  if (role.startsWith(BATTERY_METER)) return 'battery';
  if (role === 'grid') return slot === 0 ? 'grid' : 'grid_backup';
  if (role === 'pv_ac' || role === 'pv_dc') return 'solar';
  if (role === 'price') return 'price';
  if (role === 'solar_forecast') return 'forecast';
  return role === 'ems_switch' ? 'switch' : 'temperature';
};

/**
 * What the battery itself says it takes at its plug (W, + = charging): its
 * own reading less the sun on its own panels, which never pass the plug.
 * `sure` false: with more batteries it is not known whose sun it is; then the
 * sun is not taken off, which only makes it higher, and `low` is what it is at
 * least. Without sun (at night) there is nothing to divide, and the reading is
 * sure: a new plug is then judged as soon as the battery works in the dark. Not
 * by whether it lies between the two in the sun: on a bright day that says yes
 * to a plug on any lamp.
 *
 * 0.7.2: where the app has the battery without its panels (HOUSE_SIDE), that is
 * the answer, whatever solar devices Homey has.
 */
export function batteryOwnW(
  read: (deviceId: string, capability: string) => number | null,
  roles: Roles | null,
  batteryId: string,
  batteries: number
): { w: number | null; low: number | null; sure: boolean } {
  const side = read(batteryId, HOUSE_SIDE);
  if (side !== null) return { w: side, low: side, sure: true };
  const own = read(batteryId, 'measure_power');
  const sun = roles?.current.pv_dc ?? [];
  if (own === null || sun.length === 0) return { w: own, low: own, sure: true };
  const watts = sun.map(r => read(r.deviceId, r.capability));
  const all = watts.reduce<number>((s, w) => s + Math.max(0, w ?? 0), 0);
  const known = !watts.includes(null);
  if (known && batteries === 1) {
    return { w: own - all, low: own - all, sure: true };
  }
  return { w: own, low: own - all, sure: known && all <= SUN_NONE_W };
}

/** Another reading of the grid: a second meter, else the battery's own. */
function otherGridW(
  devices: readonly DeviceSnapshot[],
  roles: Roles | null,
  from: string,
  to: string,
  nowMs: number
): number | null {
  const byId = new Map(devices.map(d => [d.id, d]));
  const refs = [
    ...(roles?.current.grid ?? []),
    ...batteriesOf(devices).map(b => ({
      deviceId: b.id,
      capability: 'measure_power.grid',
    })),
  ];
  for (const r of refs) {
    if (r.deviceId === from || r.deviceId === to) continue;
    const w = freshOf(byId.get(r.deviceId), r.capability, nowMs);
    if (w !== null) return w;
  }
  return null;
}

/**
 * The task was given to the new device by hand already, on tab Bronnen: the
 * old one has none any more and had each of them before. Then only what is
 * left of the old one moves, and the tasks stay as they are.
 */
export function tookOver(
  roles: Roles | null,
  from: string,
  to: string
): boolean {
  const now = rolesOf(roles, to);
  return (
    now.length > 0 &&
    rolesOf(roles, from).length === 0 &&
    now.every(({ role }) =>
      roles?.history.some(h => h.role === role && h.deviceId === from)
    )
  );
}

/** Why a device can never take over, whatever it measures now. */
function unfit(
  device: DeviceSnapshot,
  needs: {
    id: string;
    power: boolean;
    caps: readonly string[];
    roles: readonly string[];
  },
  roles: Roles | null
): ReplaceBlock | null {
  const driver = device.driverId ?? '';
  const ownPlug = driver === `${OWN_APP}${PLUG}`;
  const own = rolesOf(roles, device.id).map(r => r.role);
  const has = tookOver(roles, needs.id, device.id);
  // Its own meters may only take over the task they are made for.
  const tasks = has ? own : needs.roles;
  const ownMeter =
    tasks.length > 0 && tasks.every(r => capabilityFor(r, device) !== null);
  if (
    isMirror(device) ||
    device.className === 'battery' ||
    (driver.startsWith(OWN_APP) && !ownPlug && !ownMeter)
  ) {
    return 'new_own';
  }
  if (own.length > 0 && !has) return 'new_role';
  if (needs.power && device.capabilities.measure_power === undefined) {
    return 'new_no_power';
  }
  // The app counts in watts: 0.15 kW would be 0.15 W to it.
  const units = device.capabilities.measure_power?.units ?? 'W';
  if (needs.power && !/^\s*w(att)?\s*$/i.test(units)) return 'new_no_fit';
  if (needs.roles.some(r => capabilityFor(r, device) === null)) {
    return 'new_no_fit';
  }
  if (
    !needs.power &&
    needs.roles.length === 0 &&
    !needs.caps.some(c => device.capabilities[c] !== undefined)
  ) {
    return 'new_no_fit';
  }
  return null;
}

/** What the old device was used for. */
function needsOf(
  id: string,
  device: DeviceSnapshot | undefined,
  signals: readonly SignalRow[],
  roles: Roles | null
): { id: string; power: boolean; caps: string[]; roles: string[] } {
  const caps = [
    ...new Set([
      ...signals.filter(s => s.deviceId === id).map(s => s.capability),
      ...Object.keys(device?.capabilities ?? {}),
    ]),
  ];
  return {
    id,
    power: caps.includes('measure_power'),
    caps,
    roles: rolesOf(roles, id).map(r => r.role),
  };
}

export interface ReplaceInput {
  nowMs: number;
  from: string;
  to: string;
  devices: readonly DeviceSnapshot[];
  signals: readonly SignalRow[];
  settings: SettingsBag;
  /** A replacement that did not finish. */
  busy: { from: string; to: string } | null;
  /** From here only the new one counts (`cutOf`). */
  cutS: number;
  /** Quarters in which both measured, up to the cut (`bothMeasured`). */
  bothQuarters: number;
  /** What the app knows of the old plug now, or null. */
  appliance: { role: ApplianceRole; runs: number } | null;
  /**
   * 0.7.2: of an old device that is not in the list: what Homey says of it
   * (`device-sight.ts`). Its past moves for good, so it must be gone; `unsure`:
   * Homey did not answer.
   */
  oldSight?: 'gone' | 'hidden' | 'unsure';
  /** 0.7.8: since when Homey cannot reach the old one, or null. */
  oldAwayMs?: number | null;
}

export interface ReplaceCheck {
  ok: boolean;
  /** Of what was asked and moves: exactly what was confirmed is done. */
  code: string;
  blocks: ReplaceBlock[];
  warns: ReplaceWarn[];
  moves: ReplaceMove[];
  cutS: number;
  /** It feeds the steering of the battery. */
  steers: boolean;
  /** 0.7.8: the old one is ticked, so the new one will be: no "Opnemen". */
  records?: true;
  /**
   * 0.7.8: `lastMs`, `freeMs`: only when Homey cannot reach it and it measured
   * shortly before: when that was, and from when it may be replaced.
   */
  old: {
    id: string;
    name: string;
    state: OldState;
    lastMs?: number;
    freeMs?: number;
  };
  new: { id: string; name: string; w: number | null };
  /** What it was compared with (W): the battery itself, or another meter. */
  otherW: number | null;
}

/**
 * What kind of device a plug is by its class in Homey alone, right after a
 * start, when the app has not looked at the plugs yet: only what stands out.
 */
export function kindOf(device: DeviceSnapshot | undefined): 'shift' | null {
  return device !== undefined && defaultRole(device.className) === 'shift'
    ? 'shift'
    : null;
}

export function checkReplace(i: ReplaceInput): ReplaceCheck {
  const { from, to, nowMs } = i;
  const byId = new Map(i.devices.map(d => [d.id, d]));
  const before = byId.get(from);
  const after = byId.get(to);
  const roles = readRoles(i.settings[ROLES_KEY]);
  const appl = readApplianceSettings(i.settings[APPLIANCES_KEY]);
  const lamps = readLampSettings(i.settings[LAMPS_KEY]);
  const group = readGroupSettings(i.settings[GROUP_KEY]);
  const recorded = i.signals.filter(s => s.deviceId === from);
  const newestName = recorded.reduce<SignalRow | null>(
    (a, b) => (a === null || b.lastSeen > a.lastSeen ? b : a),
    null
  );
  const name = (id: string): string =>
    byId.get(id)?.name ??
    i.signals.find(s => s.deviceId === id)?.deviceName ??
    id;
  const needs = needsOf(from, before, i.signals, roles);
  const tasks = rolesOf(roles, from);
  const blocks: ReplaceBlock[] = [];
  const warns: ReplaceWarn[] = [];
  const sight = before === undefined ? i.oldSight : undefined;
  const away = i.oldAwayMs ?? null;
  const state = sight === 'hidden' ? 'hidden' : oldState(before, nowMs, away);
  const lastMs =
    state === 'alive' && before?.available === false
      ? measuredMs(before, away)
      : null;

  if (from === to) blocks.push('same');
  if (i.busy !== null && (i.busy.from !== from || i.busy.to !== to)) {
    blocks.push('busy');
  }
  if (before === undefined && recorded.length === 0 && tasks.length === 0) {
    blocks.push('old_unknown');
  }
  if (
    isBatteryDevice(
      before,
      recorded.map(s => s.capability)
    )
  ) {
    blocks.push('old_battery');
  } else if (state === 'alive') blocks.push('old_alive');
  if (sight === 'hidden') blocks.push('old_hidden');
  if (sight === 'unsure') blocks.push('old_unsure');

  let otherW: number | null = null;
  let w: number | null = null;
  if (after === undefined) blocks.push('new_gone');
  else {
    const no = unfit(after, needs, roles);
    // What it must show now: its power, else the value of its (first) task.
    const cap = needs.power
      ? 'measure_power'
      : ((tasks[0] && capabilityFor(tasks[0].role, after)) ??
        needs.caps.find(c => after.capabilities[c] !== undefined) ??
        'measure_power');
    w = power(after);
    if (no !== null) blocks.push(no);
    else if (!after.available) blocks.push('new_away');
    else if ((after.capabilities[cap]?.value ?? null) === null) {
      blocks.push('new_no_value');
    } else if (nowMs - (newestUpdateMs(after) ?? 0) > FRESH_MS) {
      blocks.push('new_quiet');
    }
    if (i.bothQuarters > BOTH_MAX_QUARTERS) blocks.push('both_measured');
    for (const { role } of blocks.length === 0 ? tasks : []) {
      if (role.startsWith(BATTERY_METER)) {
        const own = batteryOwnW(
          (id, c) => freshOf(byId.get(id), c, nowMs),
          roles,
          role.slice(BATTERY_METER.length),
          batteriesOf(i.devices).length
        );
        if (own.w === null || !own.sure || Math.abs(own.w) < OWN_MIN_W) {
          warns.push('battery_still');
        } else {
          otherW = Math.round(own.w);
          if (Math.abs((w ?? 0) - own.w) > socketMarginW(own.w)) {
            blocks.push('battery_differs');
          }
        }
      } else if (role === 'grid') {
        const other = otherGridW(i.devices, roles, from, to, nowMs);
        if (other !== null) {
          otherW = Math.round(other);
          if (Math.abs((w ?? 0) - other) > gridMarginW(other)) {
            blocks.push('grid_differs');
          } else if (Math.abs(other) < GRID_MIN_W) warns.push('grid_still');
        }
        if (
          after.capabilities['meter_power.consumed'] === undefined ||
          after.capabilities['meter_power.returned'] === undefined
        ) {
          warns.push('no_counters');
        }
      }
    }
  }

  const moves: ReplaceMove[] = [];
  if (recorded.length > 0) moves.push({ k: 'data', untilS: i.cutS });
  if (i.appliance !== null && i.appliance.runs > 0) {
    moves.push({ k: 'learned', n: i.appliance.runs });
  }
  const set = appl.devices[from];
  // A device with a task is no appliance: its kind says nothing.
  const role =
    tasks.length > 0 || rolesOf(roles, to).length > 0
      ? null
      : (set?.role ?? i.appliance?.role ?? kindOf(before));
  if (role !== null) {
    moves.push({ k: 'role', role, noAdvice: set?.noAdvice === true });
  }
  if (set?.parent && set.parent !== to) {
    moves.push({ k: 'behind', name: name(set.parent) });
  }
  const kids =
    Object.entries(appl.devices).filter(
      ([id, d]) => id !== to && d.parent === from
    ).length +
    Object.entries(lamps.devices).filter(
      ([id, d]) => id !== to && d.parent === from
    ).length;
  if (kids > 0) moves.push({ k: 'kids', n: kids });
  if (lamps.devices[from] !== undefined) moves.push({ k: 'lamp' });
  const inGroup = group.plugs.includes(from);
  if (inGroup) moves.push({ k: 'group' });
  for (const t of tasks) {
    const task = taskOf(t.role, t.slot);
    if (!moves.some(m => m.k === 'task' && m.task === task)) {
      moves.push({ k: 'task', task });
    }
  }
  for (const p of parsePlanes(i.settings[SOLAR_PLANES_KEY]).planes) {
    if (p.measured?.deviceId === from) moves.push({ k: 'plane', name: p.name });
  }
  if (readPlanned(i.settings[PLANNED_KEY]).some(p => p.id === from)) {
    moves.push({ k: 'planned' });
  }
  if (keepOn(i.settings[AWAY_KEY]).includes(from)) moves.push({ k: 'away' });
  if (role === 'shift') moves.push({ k: 'flows' });

  const oldName = before?.name ?? newestName?.deviceName ?? from;
  const newName = after?.name ?? to;
  return {
    ok: blocks.length === 0,
    code: codeOf([
      from,
      to,
      oldName,
      newName,
      warns,
      // Not the numbers: a run that ends meanwhile changes nothing.
      moves.map(m =>
        m.k === 'data' || m.k === 'learned' || m.k === 'kids' ? m.k : m
      ),
    ]),
    blocks,
    warns,
    moves,
    cutS: i.cutS,
    steers:
      (inGroup && group.shared) ||
      tasks.some(t => t.role === 'grid' || t.role.startsWith(BATTERY_METER)),
    ...(readSelection(i.settings[SELECTION_KEY]).devices[from] === undefined
      ? {}
      : { records: true as const }),
    old: {
      id: from,
      name: oldName,
      state,
      ...(lastMs === null ? {} : { lastMs, freeMs: lastMs + SILENT_MS }),
    },
    new: { id: to, name: newName, w: w === null ? null : Math.round(w) },
    otherW,
  };
}

const codeOf = (what: unknown): string =>
  createHash('sha256').update(JSON.stringify(what)).digest('hex').slice(0, 16);

export interface Candidate {
  id: string;
  name: string;
  /** It probably took its place (`replaceHints`), or has its task already. */
  hint: boolean;
}

/** The devices that could take over, the likeliest first. */
export function replaceCandidates(
  from: string,
  i: {
    devices: readonly DeviceSnapshot[];
    signals: readonly SignalRow[];
    settings: SettingsBag;
    /** When each plug was first seen (meta `plugsSeen`). */
    seen: Readonly<Record<string, number>>;
    hints: readonly ReplaceHint[];
  }
): Candidate[] {
  const roles = readRoles(i.settings[ROLES_KEY]);
  const needs = needsOf(
    from,
    i.devices.find(d => d.id === from),
    i.signals,
    roles
  );
  const hinted = new Set(i.hints.filter(h => h.oldId === from).map(h => h.id));
  return i.devices
    .filter(
      d =>
        d.id !== from &&
        d.available &&
        unfit(d, needs, roles) === null &&
        (needs.roles.length > 0 ||
          !needs.power ||
          isPlugLike(d) ||
          tookOver(roles, from, d.id))
    )
    .map(d => ({
      id: d.id,
      name: d.name,
      hint: hinted.has(d.id) || tookOver(roles, from, d.id),
    }))
    .sort(
      (a, b) =>
        Number(b.hint) - Number(a.hint) ||
        (i.seen[b.id] ?? 0) - (i.seen[a.id] ?? 0) ||
        a.name.localeCompare(b.name, 'nl')
    );
}

/** The devices with a task on tab Bronnen that can be replaced there. */
export function devicesWithTask(
  roles: Roles | null,
  devices: readonly DeviceSnapshot[],
  signals: readonly SignalRow[]
): Array<{ id: string; name: string; tasks: ReplaceTask[] }> {
  const out = new Map<string, Set<ReplaceTask>>();
  const own = new Set(
    devices
      .filter(d => d.className === 'battery' || isNeverPlug(d))
      .map(d => d.id)
  );
  for (const [role, refs] of Object.entries(roles?.current ?? {})) {
    refs.forEach((r, slot) => {
      if (own.has(r.deviceId)) return;
      const tasks = out.get(r.deviceId) ?? new Set();
      tasks.add(taskOf(role, slot));
      out.set(r.deviceId, tasks);
    });
  }
  return [...out].map(([id, tasks]) => ({
    id,
    name:
      devices.find(d => d.id === id)?.name ??
      signals.find(s => s.deviceId === id)?.deviceName ??
      id,
    tasks: [...tasks],
  }));
}

// --- the settings afterwards ---------------------------------------------------

const isObj = (x: unknown): x is Record<string, unknown> =>
  typeof x === 'object' && x !== null && !Array.isArray(x);

const keepOn = (raw: unknown): string[] =>
  isObj(raw) && Array.isArray(raw.keepOn)
    ? raw.keepOn.filter((x): x is string => typeof x === 'string')
    : [];

const swapped = (
  ids: readonly string[],
  from: string,
  to: string
): string[] => [...new Set(ids.map(id => (id === from ? to : id)))];

/** `to` in the place of `from`: its kind, its advice, what sits behind it. */
function appliancesAfter(
  raw: unknown,
  from: string,
  target: ReplaceTarget,
  role: ApplianceRole | null,
  paired: boolean
): unknown {
  const to = target.id;
  const { devices } = readApplianceSettings(raw);
  const old = devices[from];
  const out: Record<string, ApplianceSetting> = {};
  for (const [id, d] of Object.entries(devices)) {
    if (id === from || id === to) continue;
    out[id] = d.parent === from ? { ...d, parent: to } : d;
  }
  // Nothing of its own left: moved already, or only hidden. The new plug then
  // keeps what it has.
  const has = old !== undefined && !!(old.role ?? old.parent ?? old.noAdvice);
  const next: ApplianceSetting = {};
  const source = has ? old : (devices[to] ?? {});
  if (source.role) next.role = source.role;
  if (source.parent && source.parent !== from && source.parent !== to) {
    next.parent = source.parent;
  }
  if (source.noAdvice) next.noAdvice = true;
  // "Hidden" does not move: the old one was hidden because it was dead.
  if (
    next.role === undefined &&
    role !== null &&
    role !== defaultRole(target.className)
  ) {
    next.role = role;
  }
  // Never behind itself, also not with plugs in between.
  const seen = new Set<string>();
  for (
    let p = next.parent ?? undefined;
    p && !seen.has(p);
    p = out[p]?.parent ?? undefined
  ) {
    if (out[p]?.parent === to) {
      delete next.parent;
      break;
    }
    seen.add(p);
  }
  if (Object.keys(next).length > 0) out[to] = next;
  if (paired) out[from] = { hidden: true };
  return { devices: out };
}

function lampsAfter(raw: unknown, from: string, target: ReplaceTarget) {
  const to = target.id;
  const { devices } = readLampSettings(raw);
  const out: Record<string, LampSetting> = {};
  for (const [id, d] of Object.entries(devices)) {
    if (id === from || id === to) continue;
    out[id] = d.parent === from ? { ...d, parent: to } : d;
  }
  // A plug that measures needs no estimate.
  const measures = target.caps.includes('measure_power');
  const own = devices[from] ?? devices[to];
  if (own && !measures) {
    const next = { ...own };
    if (next.parent === from || next.parent === to) delete next.parent;
    if (Object.keys(next).length > 0) out[to] = next;
  }
  return { devices: out };
}

function rolesAfter(
  roles: Roles,
  from: string,
  target: ReplaceTarget,
  nowS: number
): Roles {
  const device = deviceOfTarget(target);
  const next: Record<string, RoleRef[]> = {};
  for (const [role, refs] of Object.entries(roles.current)) {
    const list: RoleRef[] = [];
    for (const r of refs) {
      const ref =
        r.deviceId !== from
          ? r
          : {
              deviceId: target.id,
              capability: target.caps.includes(r.capability)
                ? r.capability
                : (capabilityFor(role, device) ?? r.capability),
            };
      if (
        !list.some(
          x => x.deviceId === ref.deviceId && x.capability === ref.capability
        )
      ) {
        list.push(ref);
      }
    }
    next[role] = list;
  }
  return applyRoles(roles, next, nowS);
}

function planesAfter(raw: unknown, from: string, to: string): unknown {
  let list: unknown = raw;
  if (typeof raw === 'string') {
    try {
      list = JSON.parse(raw);
    } catch {
      return raw;
    }
  }
  if (!Array.isArray(list)) return raw;
  const next = (list as unknown[]).map(p =>
    isObj(p) && isObj(p.measured) && p.measured.deviceId === from
      ? { ...p, measured: { ...p.measured, deviceId: to } }
      : p
  );
  return typeof raw === 'string' ? JSON.stringify(next) : next;
}

const holds = (value: unknown, id: string): boolean =>
  (JSON.stringify(value) ?? '').includes(`"${id}"`);

/**
 * The settings that change when `target` takes the place of `from`. Applied
 * twice it gives the same: a stop in between is no harm.
 * `paired`: the old one is still in Homey; it is hidden there, else it would
 * come back as "not recorded yet". `role`: what kind of device the app took
 * the old plug for, when the user never said so.
 */
export function settingsAfterReplace(
  all: SettingsBag,
  from: string,
  target: ReplaceTarget,
  nowS: number,
  o: { paired: boolean; role: ApplianceRole | null }
): SettingsBag {
  const to = target.id;
  const out: SettingsBag = {};
  const put = (key: string, before: unknown, after: unknown): void => {
    if (JSON.stringify(before) !== JSON.stringify(after)) out[key] = after;
  };
  const appl = readApplianceSettings(all[APPLIANCES_KEY]);
  put(
    APPLIANCES_KEY,
    { devices: appl.devices },
    sortedLike(
      appliancesAfter(all[APPLIANCES_KEY], from, target, o.role, o.paired),
      Object.keys(appl.devices)
    )
  );
  const before = readRoles(all[ROLES_KEY]);
  const roles =
    before !== null && rolesOf(before, from).length > 0
      ? rolesAfter(before, from, target, nowS)
      : before;
  // The guard adds the battery's plug to the plugs of the group itself: in
  // the list as well it would count twice.
  const battery = rolesOf(roles, to).some(r =>
    r.role.startsWith(BATTERY_METER)
  );
  const group = readGroupSettings(all[GROUP_KEY]);
  if (group.plugs.includes(from) || (battery && group.plugs.includes(to))) {
    out[GROUP_KEY] = {
      ...group,
      plugs: swapped(group.plugs, from, to).filter(id => !battery || id !== to),
    };
  }
  if (holds(all[LAMPS_KEY], from)) {
    put(LAMPS_KEY, all[LAMPS_KEY], lampsAfter(all[LAMPS_KEY], from, target));
  }
  if (roles !== before) out[ROLES_KEY] = roles;
  put(
    SOLAR_PLANES_KEY,
    all[SOLAR_PLANES_KEY],
    planesAfter(all[SOLAR_PLANES_KEY], from, to)
  );
  const selection = selectionAfterMerge(
    readSelection(all[SELECTION_KEY]),
    from,
    deviceOfTarget(target),
    RENAMED_CAPABILITIES
  );
  if (selection !== null) out[SELECTION_KEY] = selection;
  const planned = readPlanned(all[PLANNED_KEY]);
  if (planned.some(p => p.id === from)) {
    out[PLANNED_KEY] = readPlanned(
      planned.map(p => (p.id === from ? { ...p, id: to } : p))
    );
  }
  const away = all[AWAY_KEY];
  if (isObj(away) && keepOn(away).includes(from)) {
    out[AWAY_KEY] = { ...away, keepOn: swapped(keepOn(away), from, to) };
  }
  // The plug that ended the name of a peak, and those that are not it; 0.7.2:
  // the plug that stopped, of which it is the device, or is not.
  if (holds(all[PEAK_NAMES_KEY], from)) {
    out[PEAK_NAMES_KEY] = readPeakRows(all[PEAK_NAMES_KEY]).map(n => ({
      ...n,
      ...(n.plug === from ? { plug: to } : {}),
      ...(n.no ? { no: swapped(n.no, from, to) } : {}),
      ...(n.lost === from ? { lost: to } : {}),
      ...(n.not === from ? { not: to } : {}),
    }));
  }
  return out;
}

/** The devices in the order they had, so equal settings compare equal. */
function sortedLike(value: unknown, order: readonly string[]): unknown {
  const { devices } = value as { devices: Record<string, unknown> };
  const ids = [
    ...order.filter(id => id in devices),
    ...Object.keys(devices).filter(id => !order.includes(id)),
  ];
  return { devices: Object.fromEntries(ids.map(id => [id, devices[id]])) };
}

// --- the small state afterwards --------------------------------------------------

function parsed(raw: string | null | undefined): unknown {
  try {
    return JSON.parse(raw ?? 'null');
  } catch {
    return null;
  }
}

/** The kept merges with one more: what went to `from` goes on to `to`. */
export function mergesAfter(
  list: ReadonlyArray<{ from: string; to: string }>,
  from: string,
  to: string
): Array<{ from: string; to: string }> {
  const out = new Map<string, { from: string; to: string }>();
  for (const m of [...list, { from, to }]) {
    const next = { from: m.from, to: m.to === from ? to : m.to };
    if (next.from !== next.to) out.set(`${next.from}>${next.to}`, next);
  }
  return [...out.values()];
}

/** Only well-formed entries: {"<old id>": "<new id>"}. */
export function readDeviceAliases(
  raw: string | null | undefined
): Record<string, string> {
  const v = parsed(raw);
  return isObj(v)
    ? Object.fromEntries(
        Object.entries(v).filter(
          (e): e is [string, string] => typeof e[1] === 'string'
        )
      )
    : {};
}

/**
 * The meta rows that change. `keys`: the values that move ("<old>/<value>" to
 * "<new>/<value>"). The new device's own history from Insights is of the
 * place it was in before, so it counts as fetched.
 */
export function metasAfterReplace(
  all: Readonly<Record<string, string | null>>,
  from: string,
  to: string,
  keys: ReadonlyArray<readonly [string, string]>
): Record<string, string> {
  const out: Record<string, string> = {};
  const put = (key: string, value: unknown): void => {
    const text = JSON.stringify(value);
    if (text !== all[key]) out[key] = text;
  };
  const moved = new Map(keys);
  const keyOf = (key: string | null): string | null =>
    key === null || !key.startsWith(`${from}/`)
      ? key
      : (moved.get(key) ?? `${to}/${key.slice(from.length + 1)}`);

  const grid = readFailover(all[GRID_FAILOVER_META]);
  if (grid.active !== null) {
    const next = {
      ...grid,
      active: keyOf(grid.active),
      from: keyOf(grid.from),
    };
    if (JSON.stringify(next) !== JSON.stringify(grid)) {
      out[GRID_FAILOVER_META] = JSON.stringify(next);
    }
  }
  const good = parsed(all[GOOD_META]);
  if (isObj(good) && from in good) {
    const { [from]: date, ...rest } = good;
    put(GOOD_META, { ...rest, [to]: date });
  }
  const told = parsed(all[STALE_META]);
  if (Array.isArray(told) && told.includes(from)) {
    put(
      STALE_META,
      told.filter(id => id !== from)
    );
  } else if (isObj(told) && from in told) {
    put(
      STALE_META,
      Object.fromEntries(Object.entries(told).filter(([id]) => id !== from))
    );
  }
  const merges = parsed(all[DEVICE_MERGES_META_KEY]);
  put(
    DEVICE_MERGES_META_KEY,
    mergesAfter(
      (Array.isArray(merges) ? (merges as unknown[]) : []).filter(
        (m): m is { from: string; to: string } =>
          isObj(m) && typeof m.from === 'string' && typeof m.to === 'string'
      ),
      from,
      to
    )
  );
  const aliases = readDeviceAliases(all[DEVICE_ALIASES_META]);
  delete aliases[to];
  for (const [id, target] of Object.entries(aliases)) {
    if (target === from) aliases[id] = to;
  }
  put(DEVICE_ALIASES_META, { ...aliases, [from]: to });
  const list = (key: string): string[] => {
    const v = parsed(all[key]);
    return Array.isArray(v)
      ? v.filter((x): x is string => typeof x === 'string')
      : [];
  };
  const own = (key: string): boolean => key.startsWith(`${from}/`);
  const done = list(DONE_META_KEY);
  const doneNext = [
    ...new Set([...done.map(k => keyOf(k)!), ...keys.map(k => k[1])]),
  ];
  if (JSON.stringify(done) !== JSON.stringify(doneNext)) {
    put(DONE_META_KEY, doneNext);
  }
  const noLog = list(NO_LOG_META_KEY);
  if (noLog.some(k => own(k) || keys.some(([, t]) => t === k))) {
    put(
      NO_LOG_META_KEY,
      noLog.filter(k => !own(k) && !keys.some(([, t]) => t === k))
    );
  }
  return out;
}
