import { parseLocalTimestamp } from '../db/time';
import { batteriesOf, batterySide, type Roles } from '../roles/roles';
import type { DeviceSnapshot } from '../webapi/devices';
import {
  setTotals,
  STACK_MAX,
  type MemberWhy,
  type SetMember,
  type SetSplit,
  type SetTotals,
  type SetUnsure,
} from './battery-set';
import type { ExecConfig } from './exec';
import type { LiveBattery } from './live';
import type { PlanSettings } from './plan-settings';
import type { PlannerConfig } from './planner';
import { pick, type TextLang } from './text-lang';

/**
 * 0.5.6: the batteries the app uses, read from the app setting
 * `emsBatteries`, Homey's devices and the roles (`battery-set.ts` does the
 * arithmetic). With exactly one separate battery in use `readSet` gives
 * null and the caller goes on as in 0.5.5.
 *
 * Also here: which of the app's battery devices is the one the plan reads
 * (`matchHandle`), so that Live writes to that one and no other, and why
 * Live is refused with more than one battery (`liveBlock`).
 *
 * Pure: no Homey, no clock, no I/O.
 */

export const BATTERIES_KEY = 'emsBatteries';

export interface BatterySetting {
  use: boolean;
  stack: 1 | 2 | 3;
  /** Per device; absent = the number on tab Instellingen. */
  capKwh?: number;
  chargeW?: number;
  dischargeW?: number;
}

export interface BatterySettings {
  order: string[];
  byId: Record<string, BatterySetting>;
}

/** The same limits as the fields on tab Instellingen (`SETTING_DEFS`). */
export const BATTERY_FIELDS = {
  capKwh: { min: 0.5, max: 100 },
  chargeW: { min: 100, max: 20000 },
  dischargeW: { min: 100, max: 20000 },
} as const;
type Field = keyof typeof BATTERY_FIELDS;
const FIELDS = Object.keys(BATTERY_FIELDS) as Field[];

type Obj = Record<string, unknown>;
const isObj = (v: unknown): v is Obj =>
  typeof v === 'object' && v !== null && !Array.isArray(v);

function stackOf(v: unknown): 1 | 2 | 3 | null {
  return v === 1 || v === 2 || v === 3 ? v : null;
}

function fieldOf(v: unknown, f: Field): number | null {
  const lim = BATTERY_FIELDS[f];
  return typeof v === 'number' &&
    Number.isFinite(v) &&
    v >= lim.min &&
    v <= lim.max
    ? v
    : null;
}

/** One saved battery, or null when it is not a valid one. */
export function readBatterySetting(raw: unknown): BatterySetting | null {
  if (!isObj(raw) || typeof raw.use !== 'boolean') return null;
  const out: BatterySetting = {
    use: raw.use,
    stack: stackOf(raw.stack) ?? 1,
  };
  for (const f of FIELDS) {
    const v = fieldOf(raw[f], f);
    if (v !== null) out[f] = v;
  }
  return out;
}

/**
 * The saved choice for the batteries that are there now (`present`: their
 * Homey device ids, in Homey's order). A battery without a saved choice is
 * not in use, so pairing one changes nothing. Nothing saved for any of
 * them: the first one is in use, as 0.5.5 took the first. The saved one is
 * gone and exactly one battery is there (paired again): that one is in
 * use. With more there and none of them chosen, none is in use: the app
 * does not guess which battery to plan and steer. Review: nor does it
 * take the one that is left when that one was saved as "not in use" beside
 * another that was in use: that was a choice, and it stays.
 */
export function readBatterySettings(
  raw: unknown,
  present: readonly string[]
): BatterySettings {
  const saved = isObj(raw) && isObj(raw.byId) ? raw.byId : {};
  const savedOrder =
    isObj(raw) && Array.isArray(raw.order)
      ? raw.order.filter((x): x is string => typeof x === 'string')
      : [];
  const here = new Set(present);
  const order = [
    ...new Set([...savedOrder.filter(id => here.has(id)), ...present]),
  ];
  const byId: Record<string, BatterySetting> = {};
  let known = 0;
  for (const id of order) {
    const s = readBatterySetting(saved[id]);
    if (s !== null) known++;
    byId[id] = s ?? { use: false, stack: 1 };
  }
  const first = order[0];
  if (first !== undefined && !order.some(id => byId[id]!.use)) {
    const everSaved = Object.values(saved).some(
      s => readBatterySetting(s)?.use === true
    );
    const chosenOff =
      everSaved && readBatterySetting(saved[first])?.use === false;
    if ((known === 0 && !everSaved) || (order.length === 1 && !chosenOff)) {
      byId[first] = { ...byId[first]!, use: true };
    }
  }
  return { order, byId };
}

/** The battery the plan went by: its number in Homey, and its pairing id. */
export interface BatteryUsed {
  id: string;
  dataId: string;
}
type Present = Pick<DeviceSnapshot, 'id' | 'dataId'>;

/** That battery among those that are there now; also when it was added again. */
export const usedIn = <T extends Present>(
  used: BatteryUsed,
  present: readonly T[]
): T | undefined =>
  present.find(d => d.id === used.id) ??
  present.find(d => used.dataId !== '' && d.dataId === used.dataId);

/**
 * 0.7.2 [S]: what is saved; and for who never chose, with more than one battery
 * there: the one that was used until now. Else it is the first of Homey's list,
 * and that can be the one that was added just now. Live then went on with that
 * one: the first battery stayed on its last order, charging as well, and nobody
 * said a word.
 */
export function choiceOf(
  raw: unknown,
  used: BatteryUsed | null | undefined,
  present: readonly Present[]
): unknown {
  const saved = isObj(raw) && isObj(raw.byId) ? Object.values(raw.byId) : [];
  const it = used ? usedIn(used, present) : undefined;
  return it === undefined ||
    present.length < 2 ||
    saved.some(s => readBatterySetting(s) !== null)
    ? raw
    : { order: [it.id], byId: { [it.id]: { use: true, stack: 1 } } };
}

/** The ids in use, in order. */
export function inUse(settings: BatterySettings): string[] {
  return settings.order.filter(id => settings.byId[id]?.use === true);
}

export interface BatterySet {
  members: SetMember[];
  totals: SetTotals;
  idle: Array<{ id: string; name: string }>;
}

export interface SetBase {
  capKwh: number;
  chargeW: number;
  dischargeW: number;
}

const numOf = (v: unknown): number | null => {
  // Number(null) is 0: a capability without a value is no reading.
  if (v === null || v === undefined || v === '') return null;
  const n = Number(v);
  return Number.isFinite(n) ? n : null;
};

/** One battery as a member: its numbers × the devices behind it. */
export function memberOf(
  d: DeviceSnapshot,
  s: BatterySetting,
  roles: Roles | null,
  byId: ReadonlyMap<string, DeviceSnapshot>,
  base: SetBase,
  nowMs: number,
  timeZone: string,
  deviceMaxW?: number | null
): SetMember {
  const c = d.capabilities;
  const poll = c.battery_last_update;
  const pollAt = poll?.lastUpdated
    ? Date.parse(poll.lastUpdated)
    : parseLocalTimestamp(poll?.value, timeZone);
  const side = batterySide(roles, d);
  const acW = numOf(
    (side.deviceId === d.id ? d : byId.get(side.deviceId))?.capabilities[
      side.capability
    ]?.value
  );
  const mode = c.target_power_mode?.value;
  const dis = s.dischargeW ?? base.dischargeW;
  return {
    id: d.id,
    name: d.name,
    stack: s.stack,
    capKwh:
      s.stack === 1
        ? (s.capKwh ?? base.capKwh)
        : // 3 × 7.2 is 21.6, not 21.599999999999998
          Math.round((s.capKwh ?? base.capKwh) * s.stack * 1000) / 1000,
    chargeMaxW: (s.chargeW ?? base.chargeW) * s.stack,
    dischargeMaxW:
      (typeof deviceMaxW === 'number' && Number.isFinite(deviceMaxW)
        ? Math.min(dis, deviceMaxW)
        : dis) * s.stack,
    socPct: numOf(c.measure_battery?.value),
    minSocPct: numOf(c.battery_min_soc?.value),
    maxSocPct: numOf(c.battery_max_soc?.value),
    dataAgeS: Number.isFinite(pollAt)
      ? Math.round((nowMs - pollAt) / 1000)
      : null,
    mode: typeof mode === 'string' ? mode : null,
    targetW: numOf(c.target_power?.value),
    acW,
    available: d.available,
  };
}

/** null = exactly one separate battery in use: the caller takes the old path. */
export function readSet(
  settings: BatterySettings,
  devices: readonly DeviceSnapshot[],
  roles: Roles | null,
  base: SetBase,
  nowMs: number,
  timeZone: string,
  deviceMaxW?: ReadonlyMap<string, number | null>
): BatterySet | null {
  const byId = new Map(devices.map(d => [d.id, d]));
  const own = new Map(batteriesOf(devices).map(d => [d.id, d]));
  const used = inUse(settings).filter(id => own.has(id));
  if (used.length === 0) return null;
  if (used.length === 1 && settings.byId[used[0]!]!.stack === 1) return null;
  const members = used.map(id =>
    memberOf(
      own.get(id)!,
      settings.byId[id]!,
      roles,
      byId,
      base,
      nowMs,
      timeZone,
      deviceMaxW?.get(id)
    )
  );
  return {
    members,
    totals: setTotals(members),
    idle: settings.order
      .filter(id => own.has(id) && !used.includes(id))
      .map(id => ({ id, name: own.get(id)!.name })),
  };
}

const n = (v: PlanSettings, id: string): number => Number(v[id]);

/**
 * The plan's numbers for a set: capacity and charge power of all together;
 * the discharge power of ONE battery, because in self-consumption only the
 * lead regulates; a sale at most that; own use × the devices. Without a
 * set (null) the values themselves, untouched.
 */
export function setValues(v: PlanSettings, t: SetTotals | null): PlanSettings {
  if (t === null) return v;
  const dischargeW = t.selfDischargeW;
  return {
    ...v,
    capKwh: t.capKwh,
    chargeW: t.chargeW,
    dischargeW,
    ...(Number.isFinite(n(v, 'tradeW'))
      ? { tradeW: Math.min(n(v, 'tradeW'), dischargeW) }
      : {}),
    ...(Number.isFinite(n(v, 'ownW'))
      ? { ownW: n(v, 'ownW') * t.devices }
      : {}),
  };
}

/**
 * Review: more than one battery paired and one separate battery in
 * use (no set): the numbers that battery has of its own are the ones the
 * plan and the steering count with, as if they stood on tab Instellingen.
 * The page offers these fields only with two or more paired. Nothing of
 * its own, a set, or one battery paired: the values themselves, untouched.
 */
export function ownValues(
  v: PlanSettings,
  m: {
    set: BatterySet | null;
    paired: number;
    primaryId: string | null;
    settings: BatterySettings;
  }
): PlanSettings {
  if (m.set !== null || m.paired < 2 || m.primaryId === null) return v;
  const s = m.settings.byId[m.primaryId];
  if (s === undefined) return v;
  const own: Partial<Record<Field, number>> = {};
  for (const f of FIELDS) {
    if (s[f] !== undefined) own[f] = s[f];
  }
  return Object.keys(own).length === 0 ? v : { ...v, ...own };
}

/** The ceilings near full are per device: × the devices. */
export function setPlannerConfig(
  config: PlannerConfig,
  t: SetTotals | null
): PlannerConfig {
  if (t === null || config.chgTop === null) return config;
  return {
    ...config,
    chgTop: config.chgTop.map(([soc, w]) => [soc, w * t.devices] as const),
  };
}

/** Never a setpoint above what the set can do. */
export function setExecConfig(
  config: ExecConfig,
  t: SetTotals | null
): ExecConfig {
  if (t === null) return config;
  const disMaxW = Math.min(config.disMaxW ?? Infinity, t.dischargeW);
  return {
    ...config,
    spMaxW: Math.min(config.spMaxW, t.chargeW),
    disMaxW,
    ...(config.tradeMaxW !== undefined
      ? { tradeMaxW: Math.min(config.tradeMaxW, disMaxW) }
      : {}),
  };
}

/**
 * The app's battery device as the steering uses it. `id` is the pairing id
 * (`data.id`), `key` the address `host:port`.
 */
export interface BatteryHandle extends LiveBattery {
  key: string;
  name: string;
  available: boolean;
}

/** The address of a battery device, as both sides write it. */
export function handleKey(host: unknown, port: unknown): string {
  return `${String(host ?? '')}:${Number(port ?? 0)}`;
}

export interface HandlePick {
  dataId?: string;
  ownKey?: string;
  /** The battery's name, when no other battery in Homey's list has it. */
  uniqueName?: string;
  /** How many battery devices Homey's list has. */
  snapshots: number;
}

/**
 * The device handle of a battery from Homey's list: 1 the same pairing id,
 * 2 the same address, 3 exactly one on each side (as 0.5.5), 4 when Homey
 * gives neither id nor address: the same name, if `uniqueName` says no
 * other battery in Homey's list has it and one device here has it. Null
 * when it cannot be told, or when the id and the address point at
 * different ones.
 */
export function matchHandle<
  T extends { id: string; key: string; name?: string },
>(
  snap: { dataId?: string; ownKey?: string; uniqueName?: string },
  handles: readonly T[],
  snapshots: number
): T | null {
  const one = (list: T[]): T | null => (list.length === 1 ? list[0]! : null);
  const byData =
    snap.dataId === undefined || snap.dataId === ''
      ? null
      : one(handles.filter(h => h.id === snap.dataId));
  const byKey =
    snap.ownKey === undefined || snap.ownKey === ''
      ? null
      : one(handles.filter(h => h.key === snap.ownKey));
  if (byData !== null && byKey !== null && byData !== byKey) return null;
  if (byData !== null || byKey !== null) return byData ?? byKey;
  if (snapshots === 1 && handles.length === 1) return handles[0]!;
  const blind =
    (snap.dataId === undefined || snap.dataId === '') &&
    (snap.ownKey === undefined || snap.ownKey === '');
  return blind && snap.uniqueName !== undefined && snap.uniqueName !== ''
    ? one(handles.filter(h => h.name === snap.uniqueName))
    : null;
}

/**
 * What `matchHandle` needs of each battery in Homey's list; the name only
 * where no other battery in that list has the same.
 */
export function picksOf(
  own: readonly DeviceSnapshot[]
): Map<string, { dataId?: string; ownKey?: string; uniqueName?: string }> {
  return new Map(
    own.map(d => [
      d.id,
      {
        ...(d.dataId !== undefined ? { dataId: d.dataId } : {}),
        ...(d.ownKey !== undefined ? { ownKey: d.ownKey } : {}),
        ...(d.name !== '' && own.filter(x => x.name === d.name).length === 1
          ? { uniqueName: d.name }
          : {}),
      },
    ])
  );
}

/** The battery device Live began with: its pairing id and its address. */
export interface SteerPin {
  id: string;
  key: string;
}

/** The pin as it is kept beside "still to hand back", and read again. */
export function pinText(pin: SteerPin): string {
  return JSON.stringify([pin.id, pin.key]);
}
export function pinFrom(text: unknown): SteerPin | null {
  try {
    const v: unknown = typeof text === 'string' ? JSON.parse(text) : null;
    return Array.isArray(v) &&
      v.length === 2 &&
      typeof v[0] === 'string' &&
      typeof v[1] === 'string'
      ? { id: v[0], key: v[1] }
      : null;
  } catch {
    return null;
  }
}

/**
 * The handle the steering writes to. While Live steers, or still has to
 * hand a battery back (`pinned`), that stays the battery it began with
 * (`pin`: by its pairing id, else by its address, so that a new address
 * does not lose it), whatever the settings say meanwhile; `swapped` tells
 * that the plan now reads another one. A pinned battery that is not in the
 * list: wait (null) while the list is incomplete. With a complete list no
 * device is that battery any more (`gone`): still no handle and the pin
 * stays, so that nothing ever goes to another battery in its place
 * (review); the caller ends Live. `paired`: how many batteries Homey lists,
 * for when the plan reads none (`pick` null).
 */
export function steerHandle<
  T extends { id: string; key: string; name?: string },
>(
  pick: HandlePick | null,
  handles: readonly T[],
  pin: SteerPin | null,
  pinned: boolean,
  paired?: number
): {
  handle: T | null;
  pin: SteerPin | null;
  swapped: boolean;
  gone: boolean;
} {
  const match =
    pick === null ? null : matchHandle(pick, handles, pick.snapshots);
  const free = {
    handle: match,
    pin: match === null ? null : { id: match.id, key: match.key },
    swapped: false,
    gone: false,
  };
  if (!pinned || pin === null) return free;
  const one = (list: T[]): T | null => (list.length === 1 ? list[0]! : null);
  const kept =
    (pin.id === '' ? null : one(handles.filter(h => h.id === pin.id))) ??
    one(handles.filter(h => h.key === pin.key));
  if (kept === null) {
    const listed = pick?.snapshots ?? paired;
    return {
      handle: null,
      pin,
      swapped: false,
      // No battery at all is no other battery: wait, as with one battery.
      gone: listed !== undefined && listed >= 1 && handles.length >= listed,
    };
  }
  return {
    handle: kept,
    pin: { id: kept.id, key: kept.key },
    swapped: match !== kept,
    gone: false,
  };
}

export type LiveBlock = 'many' | 'stack' | 'match' | 'gone' | null;

/** Why Live is refused in 0.5.6, or null. */
export function liveBlock(
  settings: BatterySettings,
  set: BatterySet | null,
  matched: boolean
): LiveBlock {
  const used = inUse(settings);
  if (used.length >= 2 || (set !== null && set.members.length >= 2)) {
    return 'many';
  }
  if (used.some(id => settings.byId[id]!.stack > 1)) return 'stack';
  return matched ? null : 'match';
}

/**
 * The reason in the words of the lock (`steer.ts`), for the timeline.
 * 0.6.0: `lang` chooses the words; Dutch without it.
 */
export function liveBlockText(
  block: LiveBlock,
  lang: TextLang = 'nl'
): string | null {
  if (block === 'many') {
    return pick(
      lang,
      'er is meer dan één accu in gebruik; de app laat wel zien wat hij zou doen, maar kan nog maar één accu sturen',
      'more than one battery is in use; the app does show what it would do, but can steer only one battery so far',
      'er is meer dan één accu in gebruik, en de app heeft nog maar één stuur: hij laat wel zien wat hij zou doen',
      'more than one battery is in use, and the app has only one steering wheel so far: it does show what it would do'
    );
  }
  if (block === 'stack') {
    return pick(
      lang,
      'de accu staat ingesteld als Master met Slaves, en de app weet nog niet hoe de Slaves een opdracht volgen',
      'the battery is set as a Master with Slaves, and the app does not know yet how the Slaves follow a command',
      'de accu staat ingesteld als Master met Slaves, en hoe goed die Slaves een opdracht volgen, moet de app nog ontdekken',
      'the battery is set as a Master with Slaves, and how well those Slaves follow a command is something the app still has to find out'
    );
  }
  if (block === 'match') {
    return pick(
      lang,
      'de app kan de accu’s niet uit elkaar houden. Open de apparaatinstellingen van elke accu en sla ze opnieuw op',
      'the app cannot tell the batteries apart. Open the device settings of each battery and save them again',
      'de app ziet door de accu’s het bos niet meer: hij kan ze niet uit elkaar houden. Open de apparaatinstellingen van elke accu en sla ze opnieuw op',
      'the batteries look like twins to the app: it cannot tell them apart. Open the device settings of each battery and save them again'
    );
  }
  if (block === 'gone') {
    return pick(
      lang,
      'de accu die de app stuurde is niet meer gekoppeld in Homey; de app neemt niet vanzelf een andere accu over',
      'the battery the app was steering is no longer paired in Homey; the app does not take over another battery by itself',
      'de accu die de app stuurde is uit Homey vertrokken, en de app gaat niet zomaar met een ander aan de haal',
      'the battery the app was steering has left Homey, and the app does not simply run off with another one'
    );
  }
  return null;
}

/** Everything a plan run needs to know about the batteries. */
export interface MultiRead {
  settings: BatterySettings;
  /** Battery devices in Homey's list. */
  paired: number;
  /** The battery the plan reads: the first one in use. */
  primaryId: string | null;
  set: BatterySet | null;
  /** Every battery that is there, in use or not, as a member. */
  all: SetMember[];
  pick: HandlePick | null;
  /** The batteries in use, to find their devices (`matchHandle`). */
  usePicks: Array<{
    id: string;
    dataId?: string;
    ownKey?: string;
    uniqueName?: string;
  }>;
  matched: boolean;
  block: LiveBlock;
  /** The numbers of tab Instellingen a battery without its own counts with. */
  base: SetBase;
}

/**
 * `handles`: the app's battery devices (null when the app does not give
 * them: then nothing is matched and nothing is refused for it).
 */
export function readMulti(
  raw: unknown,
  devices: readonly DeviceSnapshot[],
  roles: Roles | null,
  base: SetBase,
  nowMs: number,
  timeZone: string,
  handles: ReadonlyArray<{
    id: string;
    key: string;
    name?: string;
    maxDischargeW?(): number | null;
  }> | null
): MultiRead {
  const own = batteriesOf(devices);
  const settings = readBatterySettings(
    raw,
    own.map(d => d.id)
  );
  const byId = new Map(devices.map(d => [d.id, d]));
  const picks = picksOf(own);
  const handleOf = (d: DeviceSnapshot) =>
    handles === null
      ? null
      : matchHandle(picks.get(d.id)!, handles, own.length);
  const deviceMaxW = new Map(
    own.map(d => [d.id, handleOf(d)?.maxDischargeW?.() ?? null] as const)
  );
  const set = readSet(
    settings,
    devices,
    roles,
    base,
    nowMs,
    timeZone,
    deviceMaxW
  );
  const primaryId = inUse(settings)[0] ?? null;
  const primary = own.find(d => d.id === primaryId) ?? null;
  const pick: HandlePick | null =
    primary === null
      ? null
      : { ...picks.get(primary.id)!, snapshots: own.length };
  // Not known which is which: the app has as many battery devices as
  // Homey's list and the one in use is not found among them, or Homey's
  // list misses a battery the app has. Fewer devices than batteries (the
  // app just started, a device briefly away) is no such doubt: then the
  // steering finds no battery and waits, as with one battery.
  const matched =
    handles === null ||
    (own.length <= 1 && handles.length <= 1) ||
    handles.length < own.length ||
    (handles.length === own.length &&
      primary !== null &&
      handleOf(primary) !== null);
  return {
    settings,
    paired: own.length,
    primaryId,
    set,
    all: settings.order
      .map(id => own.find(d => d.id === id))
      .filter((d): d is DeviceSnapshot => d !== undefined)
      .map(d =>
        memberOf(
          d,
          settings.byId[d.id]!,
          roles,
          byId,
          base,
          nowMs,
          timeZone,
          deviceMaxW.get(d.id)
        )
      ),
    pick,
    usePicks: inUse(settings)
      .map(id => own.find(d => d.id === id))
      .filter((d): d is DeviceSnapshot => d !== undefined)
      .map(d => ({ id: d.id, ...picks.get(d.id)! })),
    matched,
    block: liveBlock(settings, set, matched),
    base,
  };
}

/** The readings of a set in the form the plan run keeps them. */
export function setReadings(
  set: BatterySet | null,
  nowMs: number
): { socV: number; pollAt: number; devMin: number; devMax: number } | null {
  if (set === null) return null;
  const t = set.totals;
  return {
    socV: t.socPct ?? NaN,
    pollAt: t.dataAgeS === null ? NaN : nowMs - t.dataAgeS * 1000,
    devMin: t.minSocPct ?? NaN,
    devMax: t.maxSocPct ?? NaN,
  };
}

/** What "Nu" needs of a set: who, and how much each counts. */
export interface NowSetRef {
  id: string;
  name: string;
  capKwh: number;
}

export interface NowBattery {
  id: string;
  name: string;
  socPct: number | null;
  /** The battery's own power (W; + = charging). */
  w: number | null;
}

/** "Nu" for a set: the charge weighted by energy, the powers added up. */
export function nowOfSet(
  refs: readonly NowSetRef[],
  byId: ReadonlyMap<string, DeviceSnapshot>
): { socPct: number | null; batteryW: number | null; batteries: NowBattery[] } {
  const batteries = refs.map(r => {
    const c = byId.get(r.id)?.capabilities;
    return {
      id: r.id,
      name: r.name,
      socPct: numOf(c?.measure_battery?.value),
      w: numOf(c?.measure_power?.value),
    };
  });
  const cap = refs.reduce((s, r) => s + r.capKwh, 0);
  const known = batteries.every(b => b.socPct !== null) && cap > 0;
  return {
    socPct: known
      ? Math.round(
          (refs.reduce((s, r, i) => s + r.capKwh * batteries[i]!.socPct!, 0) /
            cap) *
            10
        ) / 10
      : null,
    batteryW: batteries.some(b => b.w === null)
      ? null
      : batteries.reduce((s, b) => s + b.w!, 0),
    batteries,
  };
}

/** One battery on the page. */
export interface BatteryView {
  id: string;
  name: string;
  use: boolean;
  /** 1 = a separate device, 2-3 = a Master with 1-2 Slaves. */
  stack: number;
  /** What the app counts with for this battery (× stack). */
  capKwh: number;
  chargeW: number;
  dischargeW: number;
  socPct: number | null;
  /** Socket meter, else its own power (W; + = charging). */
  acW: number | null;
  /** `device` (Sunpura AI), `self` or `homey`, as its tile says. */
  mode: string | null;
  targetW: number | null;
  available: boolean;
  /**
   * What the app would have it do now, on paper; null when it is not in
   * use or there is no set. `self`: it regulates to zero on the meter;
   * `power` with 0 W: it stands still; else charge (+) or discharge (-).
   */
  paper: { kind: 'self' | 'power'; watts: number; why: MemberWhy } | null;
}

export type BatteriesNote = SetUnsure | 'rest' | 'eval_not_yet' | 'self_one';

/** `ShadowStatus.batteries`: only with more than one battery or a Master. */
export interface BatteriesView {
  at: number;
  /** The plan counts a set: two or more in use, or a Master. */
  set: boolean;
  paired: number;
  inUse: number;
  /** Devices counted in the plan (a Master with 2 Slaves is 3). */
  devices: number;
  totals: {
    capKwh: number;
    chargeW: number;
    dischargeW: number;
    /** What the one regulating battery can take and give. */
    selfChargeW: number;
    selfDischargeW: number;
    socPct: number | null;
    minSocPct: number | null;
    maxSocPct: number | null;
    acW: number | null;
  } | null;
  list: BatteryView[];
  /** The battery that would regulate, or null. */
  leadId: string | null;
  /** What of the order on paper fits nowhere (W). */
  restW: number;
  /** False: a battery is away or its data is old; the paper shows the safe state. */
  sure: boolean;
  /** `why` is a code for the page: many, stack or match. */
  live: { ok: boolean; why: LiveBlock };
  /** Codes for the page. */
  notes: BatteriesNote[];
}

/** For the page; null with one separate battery (then nothing is new). */
export function batteriesView(
  m: MultiRead,
  split: SetSplit | null,
  nowMs: number,
  block: LiveBlock = m.block
): BatteriesView | null {
  if (m.set === null && m.paired <= 1) return null;
  const used = m.all.filter(x => m.settings.byId[x.id]?.use === true);
  const t = m.set?.totals ?? (used.length === 1 ? setTotals(used) : null);
  const targets = new Map((split?.targets ?? []).map(x => [x.id, x]));
  const notes: BatteriesNote[] = [...(t?.unsure ?? [])];
  if (block === 'match') notes.push('match');
  if (split !== null && split.restW > 0) notes.push('rest');
  if (m.set !== null) notes.push('eval_not_yet');
  if (m.set !== null && m.set.members.length >= 2) notes.push('self_one');
  return {
    at: nowMs,
    set: m.set !== null,
    paired: m.paired,
    inUse: used.length,
    devices: used.reduce((s, x) => s + x.stack, 0),
    totals:
      t === null
        ? null
        : {
            capKwh: t.capKwh,
            chargeW: t.chargeW,
            dischargeW: t.dischargeW,
            selfChargeW: t.selfChargeW,
            selfDischargeW: t.selfDischargeW,
            socPct: t.socPct,
            minSocPct: t.minSocPct,
            maxSocPct: t.maxSocPct,
            acW: t.acW,
          },
    list: m.all.map(x => {
      const target = targets.get(x.id);
      return {
        id: x.id,
        name: x.name,
        use: m.settings.byId[x.id]?.use === true,
        stack: x.stack,
        capKwh: x.capKwh,
        chargeW: x.chargeMaxW,
        dischargeW: x.dischargeMaxW,
        socPct: x.socPct,
        acW: x.acW,
        mode: x.mode,
        targetW: x.targetW,
        available: x.available,
        paper:
          target === undefined
            ? null
            : {
                kind: target.cmd.kind,
                watts: target.cmd.kind === 'power' ? target.cmd.watts : 0,
                why: target.why,
              },
      };
    }),
    leadId: split?.memory.leadId ?? null,
    restW: split?.restW ?? 0,
    sure: split?.sure ?? (t?.unsure.length ?? 0) === 0,
    live: { ok: block === null, why: block },
    notes,
  };
}

/** What the page sends to save (`putBatteries`). */
export type SaveError = 'invalid' | 'unknown' | 'one_needed' | 'live' | 'owed';

/**
 * The choice from the page, checked. The order stays the app's own: the
 * batteries that are there in their saved order, new ones behind. `live`:
 * the app steers now, so the battery it steers (the first in use) may not
 * become another one; first to Schaduw. Review: with a hand-back owed
 * and no battery in use now (the one in use left Homey), choosing one is
 * allowed, or nothing could ever be chosen again.
 */
export function checkBatteries(
  body: unknown,
  current: BatterySettings,
  live: boolean,
  /** Live ended, but its battery is still to be handed back. */
  owed = false
): { ok: true; settings: BatterySettings } | { ok: false; error: SaveError } {
  if (!isObj(body) || !isObj(body.byId)) return { ok: false, error: 'invalid' };
  const byId: Record<string, BatterySetting> = {};
  for (const [id, raw] of Object.entries(body.byId)) {
    if (!current.order.includes(id)) return { ok: false, error: 'unknown' };
    if (!isObj(raw) || typeof raw.use !== 'boolean') {
      return { ok: false, error: 'invalid' };
    }
    const stack = raw.stack === undefined ? 1 : stackOf(raw.stack);
    if (stack === null || stack > STACK_MAX) {
      return { ok: false, error: 'invalid' };
    }
    const s: BatterySetting = { use: raw.use, stack };
    for (const f of FIELDS) {
      if (raw[f] === undefined || raw[f] === null) continue;
      const v = fieldOf(raw[f], f);
      if (v === null) return { ok: false, error: 'invalid' };
      s[f] = v;
    }
    byId[id] = s;
  }
  // A battery the page did not send keeps what it had.
  const next: BatterySettings = {
    order: current.order,
    byId: Object.fromEntries(
      current.order.map(id => [id, byId[id] ?? current.byId[id]!])
    ),
  };
  if (inUse(next).length === 0) return { ok: false, error: 'one_needed' };
  const was = inUse(current)[0];
  if ((live || (owed && was !== undefined)) && inUse(next)[0] !== was) {
    return { ok: false, error: live ? 'live' : 'owed' };
  }
  return { ok: true, settings: next };
}

/** `getBatteries` and `putBatteries`: what tab Instellingen shows. */
export interface BatteriesPage {
  ok: true;
  /** Most devices in one parallel system (a Master with 2 Slaves). */
  stackMax: number;
  /** The numbers of tab Instellingen, for a battery without its own. */
  base: SetBase;
  /** The allowed range of each own number. */
  fields: typeof BATTERY_FIELDS;
  list: Array<{
    id: string;
    name: string;
    use: boolean;
    stack: 1 | 2 | 3;
    /** Its own number per device, or null: the one of tab Instellingen. */
    capKwh: number | null;
    chargeW: number | null;
    dischargeW: number | null;
    available: boolean;
    socPct: number | null;
  }>;
  /** As `status.batteries`, read now and without the paper execution. */
  view: BatteriesView | null;
  live: { ok: boolean; why: LiveBlock };
}

export function batteriesPage(m: MultiRead, nowMs: number): BatteriesPage {
  return {
    ok: true,
    stackMax: STACK_MAX,
    base: m.base,
    fields: BATTERY_FIELDS,
    list: m.all.map(x => {
      const s = m.settings.byId[x.id]!;
      return {
        id: x.id,
        name: x.name,
        use: s.use,
        stack: s.stack,
        capKwh: s.capKwh ?? null,
        chargeW: s.chargeW ?? null,
        dischargeW: s.dischargeW ?? null,
        available: x.available,
        socPct: x.socPct,
      };
    }),
    view: batteriesView(m, null, nowMs),
    live: { ok: m.block === null, why: m.block },
  };
}
