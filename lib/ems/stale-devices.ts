import { messageHead } from '../app-name';
import { OWN_APP } from '../roles/roles';
import type { DeviceSnapshot } from '../webapi/devices';
import { firstCapital, pick, type TextLang } from './text-lang';
import { isPlugLike } from './unrecorded';
import { listText, longWhen } from './words';

/**
 * P20 (devices, A and C): devices that stopped reporting, and plugs that
 * are new in Homey.
 *
 * A. A device "meet niet meer" when Homey has called it unavailable for an
 * hour or more, or when none of its values changed for 48 hours. A plug at
 * 0 W may stay quiet for hours, so not shorter (Homey's `lastUpdated` is
 * the time of the last change). Only the devices that matter: the plugs
 * the app records, the devices with a role on tab Bronnen and the plugs on
 * the battery's group; the last two are "important" (their message is on
 * by default). Shown on Overzicht and tab Apparaten, at most one message
 * per device per episode: an episode ends once the device gives a fresh
 * value again, but not within a day of the last message (TELL_AGAIN_MS),
 * so a plug that drops out and comes back again and again is told about
 * at most once a day. A device that is switched off (onoff false) or
 * measures about 0 W is not "quiet": its values need not change.
 *
 * C. The plugs the app has seen, with the moment it first saw them, so a
 * new plug gives one message, and a plug that appears shortly after an old
 * one stopped can ask "Vervangt dit {oud}?".
 *
 * Read-only towards the devices. Pure: no Homey, no clock, no I/O.
 */

/** Unavailable this long (ms): stopped. */
export const UNAVAILABLE_MS = 3_600_000;
/** No new value on any capability this long (ms): stopped. */
export const QUIET_MS = 48 * 3_600_000;
/** A device is told about again at the soonest this long after (ms). */
export const TELL_AGAIN_MS = 24 * 3_600_000;
/** Up to this power (W) a quiet plug may simply be off. */
export const QUIET_OFF_W = 2;
/** A new plug can replace a device that stopped this long before it. */
export const REPLACE_BEFORE_MS = 7 * 86_400_000;
/** … or that stopped at most this long after it appeared. */
export const REPLACE_AFTER_MS = 86_400_000;

export interface StaleDevice {
  id: string;
  name: string;
  /** Since when (epoch ms): its last value, or when it became unavailable. */
  since: number;
  /** 0.7.1: `gone`: Homey no longer has it for the app (`gone-devices.ts`). */
  why: 'unavailable' | 'quiet' | 'gone';
  /** It has a role or is on the battery's group. */
  important: boolean;
  /** 0.7.1, only with `gone`: the sheet on which another one is chosen. */
  go?: 'sources' | 'fuse';
  /** 0.7.2, only with `gone`: still in Homey, but not shared with this app. */
  hidden?: true;
}

/** The newest `lastUpdated` over all its capabilities (epoch ms), or null. */
export function newestUpdateMs(device: DeviceSnapshot): number | null {
  let best: number | null = null;
  for (const cap of Object.values(device.capabilities)) {
    const at = cap.lastUpdated ? Date.parse(cap.lastUpdated) : NaN;
    if (Number.isFinite(at) && (best === null || at > best)) best = at;
  }
  return best;
}

const isReading = (id: string): boolean => /^(measure|meter)_/.test(id);

/**
 * 0.7.8: when a device last measured something (epoch ms), or null when nothing
 * says so: the newest of its readings. Not its other values: the app of a plug
 * that is pulled out may go on writing there why it cannot reach it, now one
 * reason and then another (HomeWizard: `connection_error`), so that the plug
 * seemed to measure for ever. A device without any reading counts by all it has.
 */
export function lastMeasuredMs(device: DeviceSnapshot): number | null {
  const readings = Object.entries(device.capabilities).filter(([id]) =>
    isReading(id)
  );
  if (readings.length === 0) return newestUpdateMs(device);
  // One that was emptied is no reading. All of them: then since that moment.
  const kept = readings.filter(
    ([, c]) => c.value !== null && c.value !== undefined
  );
  return newestUpdateMs({
    ...device,
    capabilities: Object.fromEntries(kept.length > 0 ? kept : readings),
  });
}

/**
 * A device that is switched off, or measures about 0 W: its values need not
 * change for days (a heater out of season, a dryer off at the wall), so
 * the 48-hour rule does not apply to it.
 */
export function restsOff(device: DeviceSnapshot): boolean {
  if (device.capabilities.onoff?.value === false) return true;
  const w = device.capabilities.measure_power?.value;
  return typeof w === 'number' && Math.abs(w) <= QUIET_OFF_W;
}

/**
 * Since when each device is unavailable (id → epoch ms), from the list of
 * the run before. A device that is reachable again, or no longer in Homey,
 * leaves the list. Kept in memory only: after a restart the hour starts
 * again.
 */
export function trackUnavailable(
  prev: Readonly<Record<string, number>>,
  devices: readonly DeviceSnapshot[],
  nowMs: number
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const d of devices) {
    if (d.available) continue;
    const was = prev[d.id];
    out[d.id] = typeof was === 'number' && was <= nowMs ? was : nowMs;
  }
  return out;
}

/** This app's own battery and panels: their own checks say more. */
function ownSource(d: DeviceSnapshot): boolean {
  const driver = d.driverId ?? '';
  return driver === `${OWN_APP}battery` || driver === `${OWN_APP}pv`;
}

export interface StaleScopeInput {
  /** Device ids of the plugs the app records (power ticked). */
  recorded: Iterable<string>;
  /** Device ids with a role on tab Bronnen. */
  roles: Iterable<string>;
  /** Device ids on the battery's group (only when a group is set up). */
  group: Iterable<string>;
  /** Device ids the user hid, or put on "Niet gebruiken". */
  skip: ReadonlySet<string>;
  /** The battery the plan reads: it has its own warnings. */
  batteryId?: string | null;
}

/** id → important, for the devices that are watched. */
export function staleScope(i: StaleScopeInput): Map<string, boolean> {
  const out = new Map<string, boolean>();
  for (const id of i.recorded) out.set(id, false);
  for (const id of [...i.roles, ...i.group]) out.set(id, true);
  for (const id of i.skip) out.delete(id);
  if (i.batteryId) out.delete(i.batteryId);
  return out;
}

/** The watched devices that stopped reporting, by name. */
export function staleDevices(
  devices: readonly DeviceSnapshot[],
  scope: ReadonlyMap<string, boolean>,
  unavailableSince: Readonly<Record<string, number>>,
  nowMs: number
): StaleDevice[] {
  const out: StaleDevice[] = [];
  for (const d of devices) {
    const important = scope.get(d.id);
    if (important === undefined || ownSource(d)) continue;
    const off = d.available ? undefined : unavailableSince[d.id];
    if (off !== undefined && nowMs - off >= UNAVAILABLE_MS) {
      out.push({
        id: d.id,
        name: d.name,
        since: off,
        why: 'unavailable',
        important,
      });
      continue;
    }
    const newest = newestUpdateMs(d);
    if (newest !== null && nowMs - newest >= QUIET_MS && !restsOff(d)) {
      out.push({
        id: d.id,
        name: d.name,
        since: newest,
        why: 'quiet',
        important,
      });
    }
  }
  return out.sort(
    (a, b) => a.name.localeCompare(b.name, 'nl') || a.id.localeCompare(b.id)
  );
}

/**
 * One message per device per episode. `notified`: the devices already told
 * about, with when (id → epoch ms, kept in the database). Returns what to
 * send now and the new list: a device stays on it while it is stopped, or
 * unavailable for less than the hour (after a restart that hour starts
 * again), so it is not told twice; a device that gives fresh values again
 * leaves it, but only a day (TELL_AGAIN_MS) after its message. Devices
 * that are not important are told only with `all` (tab Meldingen); without
 * it they are not put on the list either, so ticking it later still tells.
 */
export function staleEpisodes(
  notified: Readonly<Record<string, number>>,
  stale: readonly StaleDevice[],
  devices: readonly DeviceSnapshot[],
  all: boolean,
  nowMs: number
): { send: StaleDevice[]; notified: Record<string, number> } {
  const unavailable = new Set(devices.filter(d => !d.available).map(d => d.id));
  const keep: Record<string, number> = {};
  for (const [id, at] of Object.entries(notified)) {
    if (unavailable.has(id) || nowMs - at < TELL_AGAIN_MS) keep[id] = at;
  }
  const send: StaleDevice[] = [];
  for (const d of stale) {
    const at = notified[d.id];
    if (typeof at === 'number') {
      keep[d.id] = at;
      continue;
    }
    if (!d.important && !all) continue;
    send.push(d);
    keep[d.id] = nowMs;
  }
  const sorted: Record<string, number> = {};
  for (const id of Object.keys(keep).sort()) sorted[id] = keep[id]!;
  return { send, notified: sorted };
}

/**
 * The devices told about (id → epoch ms). The list of ids of before
 * (no times) counts as told now, so nobody is told twice after an update.
 * Anything else is empty.
 */
export function readTold(
  raw: string | null,
  nowMs: number
): Record<string, number> {
  const out: Record<string, number> = {};
  for (const id of readIds(raw)) out[id] = nowMs;
  const seen = readSeen(raw);
  if (seen !== null) Object.assign(out, seen);
  return out;
}

/** The timeline message of a device that stopped reporting. */
export function staleMessageText(
  d: StaleDevice,
  zone: string,
  lang: TextLang = 'nl'
): string {
  const when = longWhen(d.since, zone, lang);
  return `${messageHead(null, lang)}${pick(
    lang,
    `${firstCapital(d.name)} meet sinds ${when} niets meer. Staat de stekker uit of is hij buiten bereik?`,
    `There has been no reading from ${d.name} since ${when}. Is the plug switched off or out of range?`,
    `Het is wel erg stil aan de kant van ${d.name}: sinds ${when} komt er geen meting meer. Staat de stekker uit, of is hij buiten bereik? 🔌`,
    `It has gone awfully quiet over at ${d.name}: no reading since ${when}. Is the plug switched off, or out of range? 🔌`
  )}`;
}

// --- C. new plugs ------------------------------------------------------------

/**
 * The plugs seen before (id → first seen, epoch ms; 0 = already there when
 * the app started counting). The first time (`seen` null) every plug of
 * now is taken as known, so nothing counts as new. `added`: the plugs first
 * seen now. An empty device list (Homey did not answer) changes nothing.
 *
 * 0.7.1: a plug that Homey does not have now stays on the list (it left it
 * before): the app says that a plug is gone, and that the user can give it
 * access again; then "New plug in Homey" is not true. One that is added to
 * Homey anew has another id, so that one is new.
 */
export function seenStep(
  seen: Readonly<Record<string, number>> | null,
  devices: readonly DeviceSnapshot[],
  nowMs: number
): { seen: Record<string, number>; added: string[] } {
  if (devices.length === 0) return { seen: { ...(seen ?? {}) }, added: [] };
  const plugs = devices.filter(isPlugLike);
  const out: Record<string, number> = { ...(seen ?? {}) };
  const added: string[] = [];
  for (const d of plugs) {
    const was = seen?.[d.id];
    if (typeof was === 'number') out[d.id] = was;
    else if (seen === null) out[d.id] = 0;
    else {
      out[d.id] = nowMs;
      added.push(d.id);
    }
  }
  return { seen: out, added };
}

/** Only well-formed entries; anything else is "nothing seen yet" (null). */
export function readSeen(raw: string | null): Record<string, number> | null {
  if (raw === null) return null;
  try {
    const v = JSON.parse(raw) as unknown;
    if (typeof v !== 'object' || v === null || Array.isArray(v)) return null;
    const out: Record<string, number> = {};
    for (const [k, n] of Object.entries(v as Record<string, unknown>)) {
      if (typeof n === 'number' && Number.isFinite(n)) out[k] = n;
    }
    return out;
  } catch {
    return null;
  }
}

/** A list of ids, kept as JSON; anything else is empty. */
export function readIds(raw: string | null): string[] {
  try {
    const v = JSON.parse(raw ?? '[]') as unknown;
    return Array.isArray(v)
      ? v.filter((x): x is string => typeof x === 'string')
      : [];
  } catch {
    return [];
  }
}

/** The timeline message for one or more new plugs. */
export function newPlugMessageText(
  names: readonly string[],
  lang: TextLang = 'nl'
): string {
  const list = listText(names, lang);
  return `${messageHead(null, lang)}${
    names.length === 1
      ? pick(
          lang,
          `Nieuwe stekker in Homey: ${list}. Kies bij Inzicht, Apparaten voor Opnemen, dan leert de app wat dit apparaat gebruikt en wanneer het draait. Zit hij op de plek van een andere stekker? Kies daar dan “Vervangt hij een andere?”, niet Opnemen.`,
          `New plug in Homey: ${list}. Choose Record under Insight, Devices, and the app learns what this device uses and when it runs. Is it in the place of another plug? Then choose “Does it replace another one?” there, not Record.`,
          `Welkom, ${list}! Er is een nieuwe stekker in Homey. Kies bij Inzicht, Apparaten voor Opnemen, dan leert de app hem kennen: wat hij gebruikt en wanneer hij draait. Neemt hij de plek van een andere stekker over? Kies daar dan “Vervangt hij een andere?”, niet Opnemen. 🔌`,
          `Welcome, ${list}! There is a new plug in Homey. Choose Record under Insight, Devices and the app will get to know it: what it uses and when it runs. Is it taking over from another plug? Then choose “Does it replace another one?” there, not Record. 🔌`
        )
      : pick(
          lang,
          `Nieuwe stekkers in Homey: ${list}. Kies bij Inzicht, Apparaten voor Opnemen, dan leert de app wat ze gebruiken en wanneer ze draaien. Zit er een op de plek van een andere stekker? Kies daar dan “Vervangt hij een andere?”, niet Opnemen.`,
          `New plugs in Homey: ${list}. Choose Record under Insight, Devices, and the app learns what they use and when they run. Is one of them in the place of another plug? Then choose “Does it replace another one?” there, not Record.`,
          `Nieuwe gezichten in Homey: de stekkers ${list}! Kies bij Inzicht, Apparaten voor Opnemen, dan leert de app ze kennen: wat ze gebruiken en wanneer ze draaien. Neemt er een de plek van een andere stekker over? Kies daar dan “Vervangt hij een andere?”, niet Opnemen. 🔌`,
          `New faces in Homey: the plugs ${list}! Choose Record under Insight, Devices and the app will get to know them: what they use and when they run. Is one of them taking over from another plug? Then choose “Does it replace another one?” there, not Record. 🔌`
        )
  }`;
}

/** Out of reach this long (ms): a new plug may have taken its place. */
export const AWAY_HINT_MS = 10 * 60_000;
/** … when that began at most this long after the new plug was first seen. */
export const SWAP_MS = 30 * 60_000;

/**
 * 0.7.8: the watched devices that are out of reach, but not for long enough to
 * be told about: who swaps a plug opens the app within that hour. Only for the
 * question whether a new plug replaces one of them.
 */
export function awayDevices(
  devices: readonly DeviceSnapshot[],
  scope: ReadonlyMap<string, boolean>,
  unavailableSince: Readonly<Record<string, number>>,
  nowMs: number
): StaleDevice[] {
  return devices.flatMap(d => {
    const important = scope.get(d.id);
    const since = unavailableSince[d.id];
    if (important === undefined || ownSource(d)) return [];
    if (d.available || since === undefined) return [];
    if (nowMs - since < AWAY_HINT_MS || nowMs - since >= UNAVAILABLE_MS) {
      return [];
    }
    const { id, name } = d;
    return [{ id, name, since, why: 'unavailable' as const, important }];
  });
}

export interface ReplaceHint {
  /** The new plug. */
  id: string;
  /** The device that stopped, which it may replace. */
  oldId: string;
  oldName: string;
}

/**
 * For each new plug (first seen at `seen[id]`, not 0): the stopped device
 * it may replace, when that one stopped at most 7 days before the plug
 * appeared or at most a day after. The closest in time; none without one.
 * 0.7.2: a device that is only not shared with this app is not replaced.
 */
export function replaceHints(
  plugIds: readonly string[],
  seen: Readonly<Record<string, number>>,
  stale: readonly StaleDevice[]
): ReplaceHint[] {
  const out: ReplaceHint[] = [];
  for (const id of plugIds) {
    const first = seen[id];
    if (typeof first !== 'number' || first <= 0) continue;
    let best: StaleDevice | null = null;
    for (const s of stale) {
      if (s.id === id || s.hidden === true) continue;
      const d = first - s.since;
      if (d > REPLACE_BEFORE_MS || d < -REPLACE_AFTER_MS) continue;
      if (best === null || Math.abs(d) < Math.abs(first - best.since)) best = s;
    }
    if (best !== null) out.push({ id, oldId: best.id, oldName: best.name });
  }
  return out;
}

/**
 * 0.7.8: the same with the devices that are out of reach for less than an hour
 * (`awayDevices`). Those count only when they went before the new plug came, or
 * shortly after: a grid meter that drops out for a while is not replaced by the
 * plug that was bought for the washing machine.
 */
export function swapHints(
  plugIds: readonly string[],
  seen: Readonly<Record<string, number>>,
  stale: readonly StaleDevice[],
  away: readonly StaleDevice[]
): ReplaceHint[] {
  return plugIds.flatMap(id => {
    const until = (seen[id] ?? 0) + SWAP_MS;
    const out = away.filter(a => a.since <= until);
    return replaceHints([id], seen, [...stale, ...out]);
  });
}
