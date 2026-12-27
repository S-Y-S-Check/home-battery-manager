import { readControlWatch } from '../diag/control-history';
import { deviceDiagKey, DIAG_KEYS } from '../diag/diag-store';
import type { TileNow } from '../ems/battery-on';
import type { ControlWatchRecord } from '../diag/control-history';
import type { LiveCommand } from '../ems/steer';
import { settingsFrom, type RawSettings } from '../homey/device-settings';
import type { OwnDevice, SettingsStore } from './inside';
import { codeOf } from './link';
import type { BackupOwn, BackupPowers } from './types';

/**
 * 0.7.2: the devices of this app that are in Homey now (M177): what tells each
 * of them apart, and its number in Homey. The device itself does not know that
 * number: the SDK gives none. It is looked up in the list of Homey, by the id
 * the device was paired with, and without that by its name.
 *
 * `list` answers at once, from what is known; it asks Homey again beside that
 * when a device has no number yet (just added) or the list is old.
 */

type Kind = BackupOwn['kind'];
const KINDS: readonly Kind[] = ['battery', 'pv', 'p1meter', 'plug'];
const DRIVER = 'homey:app:nl.syscheck.ems:';
/** Known for so long before Homey is asked again; and when one is missing. */
const FRESH_MS = 30_000;
const AGAIN_MS = 3_000;

/**
 * What can be chosen at a device in Homey beside its address, its brand and its
 * powers, with what it is when nobody did. It goes with the device: added again
 * it is as new.
 */
export const SETS: Partial<Record<Kind, Readonly<Record<string, string>>>> = {
  battery: {
    poll_interval: '5',
    verify_interval: '60',
    order_base: '3',
    order_again: 'true',
  },
  p1meter: { read_interval: 'auto', phase_capacity: '25' },
};
/**
 * It was so without anybody choosing it, also when it is another now: a battery
 * was added with 5 seconds between two readings, and later with 10.
 */
export const unchosen = (kind: Kind, key: string, value: string): boolean =>
  SETS[kind]?.[key] === value || (key === 'poll_interval' && value === '10');

/** What a battery keeps itself: when it was added. */
export const ADDED_AT = 'addedMs';
/** And that its message about an old order was given. */
const ORDER_TOLD = 'orderAloneTold';

/** What this needs of a device of the SDK. */
export interface PairedDevice {
  getName(): string;
  getData(): { id?: unknown };
  getSettings(): unknown;
  getStoreValue(key: string): unknown;
}
/** And of a plug: it says itself which one it is (`drivers/plug/device.ts`). */
export interface PairedPlug extends PairedDevice {
  readonly backupCodes: string[];
}
/** And of a battery. */
export interface PairedBattery extends PairedDevice {
  getCapabilityValue(id: string): unknown;
  setStoreValue(key: string, value: unknown): Promise<unknown>;
  applyLiveCommand(cmd: LiveCommand): Promise<{ ok: boolean }>;
  setPowers(powers: BackupPowers): Promise<void>;
}

interface Listed {
  id: string;
  kind: Kind;
  name: string;
  /** The id it was paired with; empty: Homey does not say. */
  dataId: string;
}

const textOf = (v: unknown): string =>
  typeof v === 'string' || typeof v === 'number' ? String(v) : '';

/** This app's own devices in the list of Homey, as its Web API gives it. */
export function listedOwn(raw: unknown): Listed[] {
  return Object.values(raw ?? {}).flatMap(v => {
    const d = v as Record<string, unknown> | null;
    const kind = KINDS.find(k => d?.driverId === DRIVER + k);
    if (kind === undefined || typeof d?.id !== 'string') return [];
    const data = d.data as { id?: unknown } | undefined;
    return [{ id: d.id, kind, name: textOf(d.name), dataId: textOf(data?.id) }];
  });
}

const dataIdOf = (d: PairedDevice): string => textOf(d.getData().id);

/**
 * A battery or a P1 meter that did not say its number when it was paired has its
 * address for an id, and panels that of their battery. Another one can have that
 * address by now, so it is no code of the thing itself (`link.ts`) [S].
 */
const isAddress = (id: string): boolean => /^p1-|:\d{1,5}$/.test(id);

/**
 * The number of this device; null: Homey does not say. `same`: all devices of
 * this app of that kind, for whom a name has to be the only one.
 */
export function numberOf(
  device: PairedDevice,
  same: readonly PairedDevice[],
  listed: readonly Listed[]
): string | null {
  const id = dataIdOf(device);
  const by = listed.filter(l => l.dataId === id && id !== '');
  if (by.length === 1) return by[0]!.id;
  const open = listed.filter(l => l.dataId === '');
  const name = device.getName();
  const like = open.filter(l => l.name === name);
  if (like.length === 1 && same.filter(d => d.getName() === name).length === 1)
    return like[0]!.id;
  return open.length === 1 && same.length === 1 ? open[0]!.id : null;
}

export interface OwnDeps {
  /** The paired devices of a driver; throws while it is not there yet. */
  devices: (kind: Kind) => PairedDevice[];
  /** Every device, as the Web API of Homey gives them. */
  listed: () => Promise<unknown>;
  /** What the battery of the plan was paired with; null: there is no plan. */
  inUse: () => string | null;
  now: () => number;
  error: (...args: unknown[]) => void;
}

export class OwnDevices {
  private listed: Listed[] | null = null;
  private askedMs = -Infinity;
  private asking: Promise<void> | null = null;

  constructor(private readonly deps: OwnDeps) {}

  /** Homey told which numbers there are. */
  known(): boolean {
    return this.listed !== null;
  }

  /** Is there any device of this app? */
  any(): boolean {
    return KINDS.some(kind => this.paired(kind).length > 0);
  }

  private paired(kind: Kind): PairedDevice[] {
    try {
      return this.deps.devices(kind);
    } catch {
      return []; // the driver is not there yet
    }
  }

  /** Asks Homey for the numbers; never throws, one question at a time. */
  look(): Promise<void> {
    this.asking ??= (async () => {
      this.askedMs = this.deps.now();
      try {
        this.listed = listedOwn(await this.deps.listed());
      } catch (error) {
        this.deps.error('Own devices not looked up:', error);
      } finally {
        this.asking = null;
      }
    })();
    return this.asking;
  }

  /** The battery of the plan comes first of its kind: a back-up tells it so. */
  list(): OwnDevice[] {
    const out: OwnDevice[] = [];
    const used = this.deps.inUse();
    const isUsed = (d: PairedDevice): number => Number(dataIdOf(d) === used);
    let missing = this.listed === null;
    for (const kind of KINDS) {
      const all = this.paired(kind);
      const listed = (this.listed ?? []).filter(l => l.kind === kind);
      for (const d of [...all].sort((a, b) => isUsed(b) - isUsed(a))) {
        const id = numberOf(d, all, listed);
        if (id === null) missing = true;
        else out.push({ id, kind, name: d.getName(), ...about(kind, d) });
      }
    }
    const age = this.deps.now() - this.askedMs;
    if (age < 0 || age >= (missing ? AGAIN_MS : FRESH_MS)) void this.look();
    return out;
  }

  /** What this battery may charge and supply now, as set in Homey. */
  powers(b: PairedBattery): BackupPowers {
    return powersOf(b);
  }

  batteries(): PairedBattery[] {
    return this.paired('battery') as PairedBattery[];
  }

  /** The battery with this number in Homey. */
  battery(id: string): PairedBattery | null {
    const all = this.batteries();
    const listed = (this.listed ?? []).filter(l => l.kind === 'battery');
    return all.find(d => numberOf(d, all, listed) === id) ?? null;
  }

  /** Added with this version or later, and its message was not given yet. */
  untold(b: PairedBattery): boolean {
    return (
      typeof b.getStoreValue(ADDED_AT) === 'number' &&
      b.getStoreValue(ORDER_TOLD) !== true
    );
  }

  told(b: PairedBattery): Promise<unknown> {
    return b.setStoreValue(ORDER_TOLD, true);
  }
}

function about(
  kind: Kind,
  d: PairedDevice
): Pick<OwnDevice, 'codes' | 'powers' | 'sets'> {
  if (kind === 'plug') {
    return { codes: (d as PairedPlug).backupCodes };
  }
  const id = dataIdOf(d);
  const std = SETS[kind];
  return {
    codes: id === '' || isAddress(id) ? [] : [codeOf(id)],
    ...(kind === 'battery' ? { powers: powersOf(d) } : {}),
    ...(std === undefined ? {} : { sets: setsOf(d, std) }),
  };
}

function setsOf(
  d: PairedDevice,
  std: Readonly<Record<string, string>>
): Record<string, string> {
  const is = d.getSettings() as Record<string, unknown>;
  return Object.fromEntries(
    Object.entries(std).map(([k, x]) => [k, String(is[k] ?? x)])
  );
}

/** What the battery may charge and supply, as set in Homey. */
function powersOf(d: Pick<PairedDevice, 'getSettings'>): BackupPowers {
  const s = settingsFrom(d.getSettings() as RawSettings);
  return { chargeW: s.maxChargePowerW, dischargeW: s.maxDischargePowerW };
}

/** The tile, the last answer of the battery itself, and when it was added. */
export function batteryNow(
  d: PairedBattery,
  settings: Pick<SettingsStore, 'get'>
): {
  tile: TileNow;
  record: ControlWatchRecord | null;
  addedMs: number | null;
} {
  const all = settings.get(DIAG_KEYS.controlWatch);
  const key = deviceDiagKey(dataIdOf(d) || d.getName());
  const raw = (all as Record<string, unknown> | null)?.[key];
  const added = d.getStoreValue(ADDED_AT);
  return {
    tile: {
      mode: d.getCapabilityValue('target_power_mode'),
      watts: d.getCapabilityValue('target_power'),
    },
    record: raw === undefined ? null : readControlWatch(raw),
    addedMs: typeof added === 'number' ? added : null,
  };
}
