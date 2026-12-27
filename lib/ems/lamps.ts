import type { Selection } from '../recorder/selection';
import type { DeviceSnapshot } from '../webapi/devices';

/**
 * 0.4.29: lamps without a meter. The user fills in what a
 * lamp draws at full brightness; while it is on the app counts that times
 * its brightness, per minute, next to the plugs. An estimate, and the app
 * says so ("geschat"). Without a number nothing is counted: the app never
 * guesses, also not with Homey's own estimate, which it only shows.
 *
 * A lamp behind a plug that measures is in that plug already: it is not
 * counted ("Zit achter"). The estimate is for the list of devices only: the
 * consumption profile, the plan and the guard of the group in the fuse box
 * read measured values and stay out of it. It never takes more than what
 * the plugs leave of the house (`capEstimates`).
 *
 * Reads only: no lamp is switched. Pure, apart from the small memory of
 * `LampReader`.
 */

/** App setting: per device id the watts (on, off) and the plug it is behind. */
export const LAMPS_KEY = 'lamps';
/** The value the recorder keeps: "<device id>/lamp_w", W per minute. */
export const LAMP_CAP = 'lamp_w';

export const MAX_LAMP_W = 1000;
/** A lamp that is switched off draws little: its radio. */
export const MAX_LAMP_OFF_W = 20;
const MAX_LAMPS = 60;
const ID_RE = /^[A-Za-z0-9-]{1,64}$/;

export interface LampSetting {
  /** At full brightness, W. */
  w?: number;
  /** While switched off, W; left out = 0. Counts only with `w`. */
  off?: number;
  /** The measuring plug it sits behind: then it does not count. */
  parent?: string;
}

export interface LampSettings {
  devices: Record<string, LampSetting>;
}

/** Only well-formed entries; anything else is left out. */
export function readLampSettings(raw: unknown): LampSettings {
  const out: LampSettings = { devices: {} };
  const devices = (raw as { devices?: unknown } | null | undefined)?.devices;
  if (typeof devices !== 'object' || devices === null) return out;
  for (const [id, v] of Object.entries(devices as Record<string, unknown>)) {
    if (Object.keys(out.devices).length >= MAX_LAMPS) break;
    if (!ID_RE.test(id) || typeof v !== 'object' || v === null) continue;
    const { w, off, parent } = v as Record<string, unknown>;
    const entry: LampSetting = {};
    if (typeof w === 'number' && w > 0 && w <= MAX_LAMP_W) {
      entry.w = w;
      if (typeof off === 'number' && off > 0 && off <= MAX_LAMP_OFF_W) {
        entry.off = off;
      }
    }
    if (typeof parent === 'string' && ID_RE.test(parent) && parent !== id) {
      entry.parent = parent;
    }
    if (entry.w !== undefined || entry.parent) out.devices[id] = entry;
  }
  return out;
}

/** The watts that count, or null: no number, or it sits behind a plug. */
export function countedWatts(set: LampSetting | undefined): number | null {
  return set?.w === undefined || set.parent !== undefined ? null : set.w;
}

const hasMeter = (d: DeviceSnapshot): boolean =>
  Object.keys(d.capabilities).some(
    id => id === 'measure_power' || id.startsWith('measure_power.')
  );

/** A light (or a plug the user calls a light) that does not measure. */
export function isLamp(d: DeviceSnapshot): boolean {
  return (
    (d.className === 'light' || d.virtualClass === 'light') &&
    d.capabilities.onoff !== undefined &&
    !hasMeter(d)
  );
}

/**
 * What a lamp of `fullW` draws now, or null when that is not known. With
 * `offW` (what it draws while switched off) as Homey counts it: off + dim ×
 * (on − off). Checked on a lamp of the owner (16-12): 16,5 W on, 0,4 W off, at
 * 64 % Homey said 10,704 W.
 */
export function lampPower(
  d: DeviceSnapshot,
  fullW: number,
  offW = 0
): number | null {
  if (!d.available || !isLamp(d)) return null;
  const on = d.capabilities.onoff?.value;
  if (typeof on !== 'boolean') return null;
  const dim = d.capabilities.dim?.value;
  const part = !on
    ? 0
    : typeof dim === 'number' && Number.isFinite(dim)
      ? Math.min(1, Math.max(0, dim))
      : 1;
  const w = Math.max(0, offW + part * (fullW - offW));
  // Finer with a stand-by: 0,25 W is not 0,3 W.
  const step = offW > 0 ? 100 : 10;
  return Math.round(w * step) / step;
}

// --- for the page ---------------------------------------------------------

export interface LampView {
  id: string;
  name: string;
  /** What Homey itself says the lamp draws now (◐), W; null = nothing. */
  homeyW: number | null;
  /**
   * The watts in the device's own settings in Homey, to take over: only what
   * fits this setting, and not of a lamp Homey leaves out of energy.
   */
  homeySet?: { w: number; off?: number };
  /** Left out of energy in Homey: it may be behind a plug that measures. */
  excluded?: true;
}

export interface LampsView {
  list: LampView[];
  /** The names Homey uses in `energyObj` of these lamps (tab Systeem). */
  energyKeys: string[];
  /** Of how many lamps Homey gave both watts (on and off). */
  bothSet: number;
}

/** What the page offers to take over from Homey. */
function fromHomey(d: DeviceSnapshot): Pick<LampView, 'homeySet' | 'excluded'> {
  if (d.energyExcluded) return { excluded: true };
  const w = d.energyOnW;
  if (w === undefined || w <= 0 || w > MAX_LAMP_W) return {};
  const off = d.energyOffW;
  return {
    homeySet: {
      w,
      ...(off !== undefined && off <= MAX_LAMP_OFF_W ? { off } : {}),
    },
  };
}

/** The lamps the user can fill in, by name. */
export function lampsView(devices: readonly DeviceSnapshot[]): LampsView {
  const lamps = devices.filter(isLamp);
  return {
    list: lamps
      .map(d => ({
        id: d.id,
        name: d.name,
        homeyW: d.energyW ?? null,
        ...fromHomey(d),
      }))
      .sort((a, b) => a.name.localeCompare(b.name, 'nl')),
    energyKeys: [...new Set(lamps.flatMap(d => d.energyKeys ?? []))].sort(),
    bothSet: lamps.filter(
      d => d.energyOnW !== undefined && d.energyOffW !== undefined
    ).length,
  };
}

/** The recorded lamps that count, for the use per device. */
export function countedLamps(
  signals: ReadonlyArray<{
    id: number;
    deviceId: string;
    capability: string;
    deviceName: string;
  }>,
  settings: LampSettings
): Array<{ id: string; name: string; signalId: number }> {
  return signals
    .filter(
      s =>
        s.capability === LAMP_CAP &&
        countedWatts(settings.devices[s.deviceId]) !== null
    )
    .map(s => ({ id: s.deviceId, name: s.deviceName, signalId: s.id }));
}

type Quarters = ReadonlyArray<number | null>;

/**
 * The estimates (W per quarter) so that they fit in what the plugs leave of
 * the house: per quarter, and over the whole period too (a plug that reports
 * late can make a quarter negative). A quarter without a house value has no
 * estimate either.
 */
export function capEstimates(
  house: Quarters,
  plugs: readonly Quarters[],
  lamps: readonly Quarters[]
): Array<Array<number | null>> {
  if (lamps.length === 0) return [];
  let room = 0;
  let used = 0;
  const factor = house.map((h, q) => {
    if (h === null) return null;
    const rest = plugs.reduce((s, p) => s - Math.max(0, p[q] ?? 0), h);
    const want = lamps.reduce((s, l) => s + (l[q] ?? 0), 0);
    room += rest;
    used += Math.min(want, Math.max(0, rest));
    return want > 0 && want > rest ? Math.max(0, rest) / want : 1;
  });
  const all = used > 0 && used > room ? Math.max(0, room) / used : 1;
  return lamps.map(l =>
    house.map((_, q) => {
      const f = factor[q];
      const v = l[q] ?? null;
      return v === null || f === null || f === undefined ? null : v * f * all;
    })
  );
}

// --- for the recorder ----------------------------------------------------

/** Minutes before a lamp that Homey no longer has is asked for again. */
const GONE_MINUTES = 60;

/**
 * Lets the recorder take the lamps along: they join its choice for the
 * minute with the value `LAMP_CAP`, which is worked out from the lamp itself
 * (on or off, brightness). A lamp that is gone from Homey is left out
 * without an error.
 */
export class LampReader {
  private settings: LampSettings = { devices: {} };
  /** Lamps of which nothing else is recorded. */
  private readonly alone = new Set<string>();
  private readonly gone = new Map<string, number>();
  /** The names as last read, for an error text. */
  private readonly names = new Map<string, string>();

  /** What is recorded this minute; `raw` is the app setting. */
  selection(chosen: Selection, raw: unknown): Selection {
    this.settings = readLampSettings(raw);
    this.alone.clear();
    const devices = { ...chosen.devices };
    for (const [id, set] of Object.entries(this.settings.devices)) {
      if (countedWatts(set) === null) continue;
      const left = this.gone.get(id) ?? 0;
      if (left > 0) {
        this.gone.set(id, left - 1);
        continue;
      }
      const own = chosen.devices[id];
      if (!own) this.alone.add(id);
      devices[id] = {
        name: own?.name ?? this.names.get(id) ?? id,
        caps: [...(own?.caps ?? []), LAMP_CAP],
      };
    }
    return { devices };
  }

  /** The device as read from Homey, with its watts when it is a lamp. */
  device(id: string, read: DeviceSnapshot | null): DeviceSnapshot | null {
    if (read === null) {
      if (!this.alone.has(id)) return null;
      this.gone.set(id, GONE_MINUTES);
      return {
        id,
        name: this.names.get(id) ?? id,
        zoneId: null,
        className: null,
        driverId: null,
        available: false,
        capabilities: {},
      };
    }
    this.gone.delete(id);
    const set = this.settings.devices[id];
    const full = countedWatts(set);
    if (full === null || !isLamp(read)) return read;
    this.names.set(id, read.name);
    return {
      ...read,
      capabilities: {
        ...read.capabilities,
        [LAMP_CAP]: {
          id: LAMP_CAP,
          type: 'number',
          title: 'Estimated power (lamp)',
          units: 'W',
          value: lampPower(read, full, set?.off),
          getable: true,
          lastUpdated: null,
        },
      },
    };
  }
}
