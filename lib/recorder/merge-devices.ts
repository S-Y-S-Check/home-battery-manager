import {
  keepsOldId,
  signalKey,
  type MergeCounts,
  type Span,
} from '../db/merge';
import {
  HOUR_S,
  hourStart,
  localDate,
  localDayStart,
  nextLocalDayStart,
  QUARTER_S,
  quarterStart,
} from '../db/time';
import type { SignalRow, Storage } from '../db/types';
import { LAMP_CAP } from '../ems/lamps';
import { newestUpdateMs } from '../ems/stale-devices';
import { replacedAliases, SIGNAL_ALIASES_META } from '../report/alias';
import { reportRange } from '../report/keeper';
import {
  hasRecordableCapability,
  type DeviceSnapshot,
} from '../webapi/devices';
import type { Selection } from './selection';
import { rollupAll } from './summarize';
import { META, SIGNAL_BREAKS_META, withBreaks } from './summarizer';

/**
 * Merging recorded devices (0.2.2, the owner's choice, 03-12: merge for good, no
 * link table). Two cases:
 *  - a capability renamed on the same device (0.2.1: aecc_min_soc →
 *    battery_min_soc), done automatically when the app starts;
 *  - a device replaced by another (the AECC S2400 by this app's S2400),
 *    chosen by the user on the Record tab.
 *
 * 0.6.4: every value of a device that was replaced counts up to one moment
 * (`SignalMove.cutS`), the new device from there on. Before, what the old plug
 * "measured" after it froze was averaged into the new one, and two plugs that
 * both measured counted twice. Where the new one measured before that moment
 * too, it counts.
 *
 * Synchronous on purpose: the service waits until the recorder is idle and
 * then runs one of these without an await in between.
 */

export type Renames = ReadonlyArray<readonly [string, string]>;

export interface OrphanDevice {
  deviceId: string;
  deviceName: string;
  signals: number;
  firstSeen: number;
  lastSeen: number;
  capabilities: string[];
  // The device still exists in Homey, but without capabilities (its app
  // is switched off), as the AECC devices after the switch.
  inHomey: boolean;
  // The one current device with the same name, if there is exactly one.
  suggestedTarget: string | null;
  // 0.6.4: a home battery: only its values can be merged ("Vervangen door…"
  // on tab Apparaten is for plugs and meters).
  battery: boolean;
  /**
   * 0.7.2: it is still in Homey, but the user does not share it with this app:
   * nothing to merge, it goes on by itself once he does. Absent: not so, or not
   * known.
   */
  hidden?: true;
}

export interface MergeSummary {
  from: string;
  to: string;
  toName: string;
  signals: number;
  // 0.6.4: null = not counted (`MergeCounts`).
  raw: number | null;
  quarter: number | null;
  hour: number | null;
  day: number | null;
  context: number;
  insights: number | null;
  overlaps: number;
  // Signal keys whose rows moved or that took a new key: the recorder
  // forgets them (see Recorder.forget).
  keys: string[];
}

function hasCapabilities(device: DeviceSnapshot | undefined): boolean {
  return device !== undefined && hasRecordableCapability(device);
}

/**
 * Devices with recorded values that are no longer usable in Homey: gone,
 * or present without any capability. These can be merged into a device
 * that replaced them.
 */
/** A home battery, also one Homey no longer has (by what was recorded). */
export function isBatteryDevice(
  device: DeviceSnapshot | null | undefined,
  recorded: readonly string[]
): boolean {
  return (
    device?.className === 'battery' ||
    ['measure_battery', 'measure_power'].every(
      c => recorded.includes(c) || device?.capabilities[c] !== undefined
    )
  );
}

export function findOrphans(
  signals: readonly SignalRow[],
  devices: readonly DeviceSnapshot[]
): OrphanDevice[] {
  const current = new Map(devices.map(d => [d.id, d]));
  const groups = new Map<string, SignalRow[]>();
  for (const signal of signals) {
    if (signal.deviceId === 'app') continue;
    const list = groups.get(signal.deviceId) ?? [];
    list.push(signal);
    groups.set(signal.deviceId, list);
  }
  const orphans: OrphanDevice[] = [];
  for (const [deviceId, list] of groups) {
    const device = current.get(deviceId);
    if (hasCapabilities(device)) continue;
    const newest = list.reduce((a, b) => (b.lastSeen > a.lastSeen ? b : a));
    const name = device?.name ?? newest.deviceName;
    const sameName = devices.filter(
      d => d.id !== deviceId && d.name === name && hasCapabilities(d)
    );
    orphans.push({
      deviceId,
      deviceName: name,
      signals: list.length,
      firstSeen: Math.min(...list.map(s => s.firstSeen)),
      lastSeen: Math.max(...list.map(s => s.lastSeen)),
      capabilities: list.map(s => s.capability).sort(),
      inHomey: device !== undefined,
      suggestedTarget: sameName.length === 1 ? (sameName[0]?.id ?? null) : null,
      battery: isBatteryDevice(
        device,
        list.map(s => s.capability)
      ),
    });
  }
  return orphans.sort((a, b) => a.deviceName.localeCompare(b.deviceName));
}

/**
 * The capability a recorded one becomes on `target`: renamed only when the
 * target has the new id and not the old one, so a device that still uses
 * the old id (the AECC app's own devices) keeps it.
 */
export function capabilityOn(
  capability: string,
  target: DeviceSnapshot,
  renames: Renames
): string {
  for (const [oldId, newId] of renames) {
    if (
      capability === oldId &&
      target.capabilities[newId] !== undefined &&
      target.capabilities[oldId] === undefined
    ) {
      return newId;
    }
  }
  return capability;
}

function emptySummary(from: string, to: string, toName: string): MergeSummary {
  return {
    from,
    to,
    toName,
    signals: 0,
    raw: 0,
    quarter: 0,
    hour: 0,
    day: 0,
    context: 0,
    insights: 0,
    overlaps: 0,
    keys: [],
  };
}

function add(summary: MergeSummary, counts: MergeCounts): void {
  const plus = (a: number | null, b: number | null): number | null =>
    a === null || b === null ? null : a + b;
  summary.signals += 1;
  summary.raw = plus(summary.raw, counts.raw);
  summary.quarter = plus(summary.quarter, counts.quarter);
  summary.hour = plus(summary.hour, counts.hour);
  summary.day = plus(summary.day, counts.day);
  summary.context += counts.context;
  summary.insights = plus(summary.insights, counts.insights);
  summary.overlaps += counts.overlaps;
}

// --- the moment the new device takes over (0.6.4) -----------------------------

const DAY_S = 86_400;
/** Rows are read this many days at a time (memory). */
const READ_DAYS = 14;
/** The new device measures without a break while no gap is longer. */
export const BREAK_S = DAY_S;
/** Exactly the same power for this long, right to the end: it was frozen. */
export const FROZEN_S = 2 * DAY_S;
/** The signals the rows per day of the report name. */
const REPORT_CAPS: readonly string[] = ['measure_power', LAMP_CAP];

/** Quarter rows of one signal from `toS` back, until `see` says stop. */
function backwards(
  storage: Storage,
  id: number,
  fromS: number,
  toS: number,
  see: (row: {
    ts: number;
    n: number;
    min: number | null;
    max: number | null;
    first: number | null;
    last: number | null;
  }) => boolean
): void {
  for (let end = toS; end > fromS; end -= READ_DAYS * DAY_S) {
    const start = Math.max(fromS, end - READ_DAYS * DAY_S);
    const rows = storage.readAggregatesFor('quarter', [id], start, end);
    for (let i = rows.length - 1; i >= 0; i--) {
      if (!see(rows[i]!)) return;
    }
  }
}

/** The signal that tells when a device measured: its power, else the last. */
function mainSignal(signals: readonly SignalRow[]): SignalRow | null {
  return (
    signals.find(s => s.capability === 'measure_power') ??
    signals.reduce<SignalRow | null>(
      (a, b) => (a === null || b.lastSeen > a.lastSeen ? b : a),
      null
    )
  );
}

/**
 * When the old device last really measured (epoch s), or null when nothing
 * says so. In Homey: its last change (a frozen plug keeps its value, and the
 * recorder wrote that every quarter). Gone from Homey, or without values: the
 * last known value, or the start of a last stretch of two days or more with
 * exactly the same power above 0 W. 0.7.8: never before the last moment at
 * which what was recorded still moved (`lastMovedS`), and out of reach: not
 * after the last value that was recorded (the recorder writes none then,
 * whatever the app of the plug still writes in Homey).
 */
export function lastRealS(
  storage: Storage,
  signals: readonly SignalRow[],
  device: DeviceSnapshot | null,
  nowS: number
): number | null {
  if (device !== null && hasRecordableCapability(device)) {
    const ms = newestUpdateMs(device);
    if (ms !== null) {
      const at = Math.min(nowS, Math.floor(ms / 1000));
      const moved = lastMovedS(storage, signals, at, nowS, !device.available);
      const changed = Math.max(at, moved ?? 0);
      if (device.available) return changed;
      return Math.min(changed, lastValueS(storage, signals, nowS) ?? Infinity);
    }
  }
  const main = mainSignal(signals);
  if (main === null) return null;
  let last: number | null = null;
  let same: number | null = null;
  let since = 0;
  backwards(storage, main.id, main.firstSeen - QUARTER_S, nowS + 1, row => {
    if (row.n === 0) return true;
    if (last === null) {
      last = row.ts + QUARTER_S - 1;
      if (main.capability !== 'measure_power') return false;
      if (row.min === null || row.min !== row.max || row.min <= 0) return false;
      same = row.min;
    } else if (row.min !== same || row.max !== same) return false;
    since = row.ts;
    return true;
  });
  // Minutes that are in no quarter yet.
  const open = Number(storage.getMeta(META.quarterNext) ?? NaN);
  if (Number.isFinite(open) && nowS - open < DAY_S) {
    for (const r of storage.readRaw(open, nowS + 1)) {
      if (r.signalId !== main.id || r.value === null) continue;
      if (last === null || r.ts > last) last = r.ts;
      if (r.value !== same) same = null;
    }
  }
  if (last === null) return null;
  const real = same !== null && last - since >= FROZEN_S ? since : last;
  return Math.max(real, lastMovedS(storage, signals, real, nowS, false) ?? 0);
}

/**
 * 0.7.8: the end of the last recorded quarter, from `fromS` on, in which a
 * reading of the device still moved, or null. Homey keeps only the time of the
 * last change of a value: a plug that stood at 0 W for days, a counter with
 * coarse steps or a power that was emptied since would lose what was really
 * measured after it. `zero`: 0 W counts as measured; only for a device that is
 * out of reach now, as the recorder wrote nothing once it was.
 */
function lastMovedS(
  storage: Storage,
  signals: readonly SignalRow[],
  fromS: number,
  nowS: number,
  zero: boolean
): number | null {
  let best: number | null = null;
  for (const s of signals) {
    if (!/^(measure|meter)_/.test(s.capability)) continue;
    const from = Math.max(s.firstSeen, best ?? 0, fromS) - QUARTER_S;
    // The quarter after the one that is looked at, when there is one.
    const next = { ts: -1, first: null as number | null };
    backwards(storage, s.id, from, nowS + 1, row => {
      if (row.n === 0) return true;
      const idle = zero && s.capability === 'measure_power' && row.max === 0;
      const end =
        row.min !== row.max || idle
          ? row.ts + QUARTER_S - 1
          : next.ts === row.ts + QUARTER_S && next.first !== row.last
            ? next.ts
            : null;
      if (end === null) {
        next.ts = row.ts;
        next.first = row.first;
        return true;
      }
      if (best === null || end > best) best = end;
      return false;
    });
  }
  return best;
}

/**
 * 0.7.8: the last moment (epoch s) at which any value of a device was recorded,
 * or null. Any: its power may have been unticked while its counter went on. And
 * as it was, also when it stood still: that is for Homey's own moment to tell.
 */
function lastValueS(
  storage: Storage,
  signals: readonly SignalRow[],
  nowS: number
): number | null {
  let last: number | null = null;
  const seen = (ts: number): void => {
    if (last === null || ts > last) last = ts;
  };
  for (const s of signals) {
    const fromS = Math.max(s.firstSeen - QUARTER_S, last ?? 0);
    backwards(storage, s.id, fromS, nowS + 1, row => {
      if (row.n === 0) return true;
      seen(row.ts + QUARTER_S - 1);
      return false;
    });
  }
  const open = Number(storage.getMeta(META.quarterNext) ?? NaN);
  if (Number.isFinite(open) && nowS - open < DAY_S) {
    const ids = new Set(signals.map(s => s.id));
    for (const r of storage.readRaw(open, nowS + 1)) {
      if (ids.has(r.signalId) && r.value !== null) seen(r.ts);
    }
  }
  return last;
}

/** Since when the new device measures without a break (epoch s), or null. */
export function measuresSinceS(
  storage: Storage,
  signal: SignalRow | null,
  nowS: number
): number | null {
  if (signal === null) return null;
  let since: number | null = null;
  let stop = false;
  backwards(storage, signal.id, signal.firstSeen - QUARTER_S, nowS + 1, row => {
    if (row.n === 0) return true;
    if ((since ?? nowS) - row.ts > BREAK_S + QUARTER_S) {
      stop = true;
      return false;
    }
    since = row.ts;
    return true;
  });
  if (since !== null || stop) return since;
  // Ticked just now: no quarter yet.
  return nowS - signal.firstSeen <= BREAK_S
    ? quarterStart(signal.firstSeen)
    : null;
}

/** The quarter after the old device stopped (epoch s), never later than now. */
export function stopOf(
  storage: Storage,
  fromId: string,
  device: DeviceSnapshot | null,
  nowS: number
): number {
  const stopped = lastRealS(
    storage,
    storage.listSignals().filter(s => s.deviceId === fromId),
    device,
    nowS
  );
  return Math.min(
    quarterStart(nowS),
    stopped === null ? Infinity : quarterStart(stopped) + QUARTER_S
  );
}

/**
 * From this quarter on (epoch s) only the new device counts for its main
 * value, the power: the quarter after the old one stopped, or the one in which
 * the new one began to measure when that is earlier. Every value has a moment
 * of its own (`signalMoves`); this is the one the user is told.
 */
export function cutOf(
  storage: Storage,
  fromId: string,
  toId: string,
  device: DeviceSnapshot | null,
  nowS: number
): number {
  const began = measuresSinceS(
    storage,
    mainSignal(storage.listSignals().filter(s => s.deviceId === toId)),
    nowS
  );
  return Math.min(stopOf(storage, fromId, device, nowS), began ?? Infinity);
}

/** Quarters before `untilS` in which both signals measured, as spans. */
export function bothMeasured(
  storage: Storage,
  a: SignalRow,
  b: SignalRow,
  untilS: number
): Span[] {
  const out: Array<[number, number]> = [];
  const from = quarterStart(Math.max(a.firstSeen, b.firstSeen));
  for (let start = from; start < untilS; start += READ_DAYS * DAY_S) {
    const end = Math.min(untilS, start + READ_DAYS * DAY_S);
    const seen = new Set<number>();
    for (const r of storage.readAggregatesFor(
      'quarter',
      [a.id, b.id],
      start,
      end
    )) {
      if (r.n === 0) continue;
      if (!seen.has(r.ts)) {
        seen.add(r.ts);
        continue;
      }
      const last = out[out.length - 1];
      if (last && last[1] === r.ts) last[1] = r.ts + QUARTER_S;
      else out.push([r.ts, r.ts + QUARTER_S]);
    }
  }
  return out;
}

/** One value of the old device and where it goes. */
export interface SignalMove {
  from: string;
  to: string;
  fromId: number;
  /** The signal it joins; null: none yet, it only takes the new key. */
  toId: number | null;
  /**
   * From this quarter on (epoch s) only the new device counts for this value.
   * Per value: the new one may not record every value, or some of them only
   * since later. One moment for all of them, that of the power, deleted days
   * of the others that nothing replaced.
   */
  cutS: number;
  /** Before the cut: spans in which the new one measured as well. */
  drop: Span[];
}

/**
 * What a replacement moves, the power first, then the values with a role
 * (`first`), then the rest. `stopS`: the quarter after the old device stopped
 * (`stopOf`). The result is the same after a stop halfway: what has moved
 * already says nothing about the values that have not.
 */
export function signalMoves(
  storage: Storage,
  fromId: string,
  target: DeviceSnapshot,
  renames: Renames,
  when: { stopS: number; nowS: number },
  first: ReadonlySet<string> = new Set()
): SignalMove[] {
  const signals = storage.listSignals();
  const byKey = new Map(signals.map(s => [s.key, s]));
  const rank = (s: SignalRow): number =>
    s.capability === 'measure_power' ? 0 : first.has(s.capability) ? 1 : 2;
  return signals
    .filter(s => s.deviceId === fromId)
    .sort((a, b) => rank(a) - rank(b) || a.id - b.id)
    .map(s => {
      const to = signalKey(
        target.id,
        capabilityOn(s.capability, target, renames)
      );
      const joins = byKey.get(to) ?? null;
      const began = measuresSinceS(storage, joins, when.nowS);
      const cutS = Math.min(when.stopS, began ?? Infinity);
      return {
        from: s.key,
        to,
        fromId: s.id,
        toId: joins?.id ?? null,
        cutS,
        drop: joins === null ? [] : bothMeasured(storage, s, joins, cutS),
      };
    });
}

/**
 * The hours and days a cut runs through, worked out again from their
 * quarters. Only finished ones: the summarizer makes the others. One of which
 * nothing is left goes: its row would still hold what the plug showed after it
 * froze (the app was off for the rest of that hour).
 */
function workOutAgain(
  storage: Storage,
  { id, key }: SignalRow,
  spans: readonly Span[],
  timeZone: string
): void {
  const until = (key: string): number => Number(storage.getMeta(key) ?? 0);
  const hoursDone = until(META.hourNext);
  const daysDone = until(META.dayNext);
  const days = new Set<number>();
  for (const [fromS, toS] of spans) {
    for (let h = hourStart(fromS); h < Math.max(toS, fromS + 1); h += HOUR_S) {
      days.add(localDayStart(h, timeZone));
      if (h + HOUR_S > hoursDone) continue;
      const rows = storage.readAggregatesFor('quarter', [id], h, h + HOUR_S);
      if (rows.length > 0) storage.writeAggregates('hour', rollupAll(h, rows));
      else storage.cutSignal(key, h, h + 1, ['hour']);
    }
  }
  for (const day of days) {
    const end = nextLocalDayStart(day, timeZone);
    if (end > daysDone) continue;
    const rows = storage.readAggregatesFor('hour', [id], day, end);
    if (rows.length > 0) storage.writeAggregates('day', rollupAll(day, rows));
    else storage.cutSignal(key, day, day + 1, ['day']);
  }
}

/**
 * Moves one value and leaves nothing of the old device after the cut. May be
 * done again after a stop: a value that has moved already only gets its hours
 * and days worked out once more. Null: it had moved already.
 */
export function moveSignal(
  storage: Storage,
  move: SignalMove,
  target: { id: string; name: string },
  nowS: number,
  timeZone: string
): MergeCounts | null {
  const { cutS } = move;
  const capability = move.to.slice(target.id.length + 1);
  const signals = storage.listSignals();
  const from = signals.find(s => s.key === move.from);
  const joins = signals.find(s => s.key === move.to);
  // What has to be known of the move, written along with it: when the move
  // fails, none of it may stay.
  const metas: Record<string, string> = {};
  if (from !== undefined && joins?.id !== from.id) {
    const keep = joins === undefined || keepsOldId(from, joins) ? from : joins;
    if (from.kind === 'counter') {
      const next = withBreaks(storage, new Map([[keep.id, cutS]]));
      if (next !== (storage.getMeta(SIGNAL_BREAKS_META) ?? '{}')) {
        metas[SIGNAL_BREAKS_META] = next;
      }
    }
    if (REPORT_CAPS.includes(capability)) {
      const raw = storage.getMeta(SIGNAL_ALIASES_META);
      const next = replacedAliases(raw, {
        oldId: from.id,
        newId: joins?.id ?? null,
        keepId: keep.id,
        cut: localDate(cutS, timeZone),
        today: localDate(nowS, timeZone),
        kept: reportRange(storage)?.to ?? null,
      });
      if (next !== (raw ?? '[]')) metas[SIGNAL_ALIASES_META] = next;
    }
  }
  const counts = storage.mergeSignal(
    move.from,
    {
      key: move.to,
      deviceId: target.id,
      capability,
      deviceName: target.name,
    },
    [...move.drop, [cutS, Number.MAX_SAFE_INTEGER]],
    metas
  );
  const now = storage.listSignals().find(s => s.key === move.to);
  if (now === undefined) return counts;
  workOutAgain(storage, now, [...move.drop, [cutS, cutS]], timeZone);
  return counts;
}

/** The text values of a device: modes, states. */
export function moveTexts(
  storage: Storage,
  fromId: string,
  target: DeviceSnapshot,
  renames: Renames
): number {
  // Text values have no signal of their own (modes, last update).
  const textRenames = renames.filter(
    ([oldId]) => capabilityOn(oldId, target, renames) !== oldId
  );
  return storage.moveContext(fromId, target.id, textRenames);
}

/** Every recorded signal of `fromId` into `target`, for good. */
export function mergeDevice(
  storage: Storage,
  fromId: string,
  target: DeviceSnapshot,
  renames: Renames,
  when: { stopS: number; nowS: number; timeZone: string }
): MergeSummary {
  const summary = emptySummary(fromId, target.id, target.name);
  for (const move of signalMoves(storage, fromId, target, renames, when)) {
    const counts = moveSignal(storage, move, target, when.nowS, when.timeZone);
    if (counts === null) continue;
    add(summary, counts);
    summary.keys.push(move.from, move.to);
  }
  summary.context += moveTexts(storage, fromId, target, renames);
  return summary;
}

/**
 * Renamed capabilities on one device: what was recorded under the old id
 * continues under the new one. Only where the device now has the new id
 * and no longer the old one. Null when there was nothing to do.
 */
export function mergeRenamedOnDevice(
  storage: Storage,
  device: DeviceSnapshot,
  renames: Renames
): MergeSummary | null {
  const applicable = renames.filter(
    ([oldId]) => capabilityOn(oldId, device, renames) !== oldId
  );
  if (applicable.length === 0) return null;
  const summary = emptySummary(device.id, device.id, device.name);
  for (const [oldId, newId] of applicable) {
    const oldKey = signalKey(device.id, oldId);
    const newKey = signalKey(device.id, newId);
    const counts = storage.mergeSignal(oldKey, {
      key: newKey,
      deviceId: device.id,
      capability: newId,
      deviceName: device.name,
    });
    if (counts === null) continue;
    add(summary, counts);
    summary.keys.push(oldKey, newKey);
  }
  summary.context += storage.moveContext(device.id, device.id, applicable);
  return summary.signals > 0 || summary.context > 0 ? summary : null;
}

/** Device ids with a recorded or ticked capability that was renamed. */
export function devicesWithRenamed(
  signals: readonly SignalRow[],
  selection: Selection,
  renames: Renames
): string[] {
  const old = new Set(renames.map(([oldId]) => oldId));
  const ids = new Set<string>();
  for (const s of signals) {
    if (s.deviceId !== 'app' && old.has(s.capability)) ids.add(s.deviceId);
  }
  for (const [id, chosen] of Object.entries(selection.devices)) {
    if (chosen.caps.some(c => old.has(c))) ids.add(id);
  }
  return [...ids].sort();
}

/**
 * The ticks after a merge or rename: `fromId`'s ticks move to `target`
 * (renamed where it applies, only capabilities the target has), and
 * `fromId` leaves the selection. Equal ids: only the renames. Null when
 * nothing changes.
 */
export function selectionAfterMerge(
  selection: Selection,
  fromId: string,
  target: DeviceSnapshot,
  renames: Renames
): Selection | null {
  const from = selection.devices[fromId];
  if (!from) return null;
  const devices = { ...selection.devices };
  const mapped = from.caps.map(c => capabilityOn(c, target, renames));
  let caps: string[];
  if (fromId === target.id) {
    // Same device: rename only. A tick for a capability the device lacks
    // right now (optional ones come and go) stays.
    caps = [...new Set(mapped)];
    if (JSON.stringify(caps) === JSON.stringify(from.caps)) return null;
  } else {
    delete devices[fromId];
    const kept = mapped.filter(c => target.capabilities[c] !== undefined);
    caps = [...new Set([...(devices[target.id]?.caps ?? []), ...kept])];
  }
  if (caps.length === 0) {
    delete devices[target.id];
  } else {
    devices[target.id] = { name: target.name, caps };
  }
  return { devices };
}
