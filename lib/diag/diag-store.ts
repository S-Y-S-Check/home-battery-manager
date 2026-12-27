import { createHash } from 'node:crypto';
import type { ControlWatchRecord } from './control-history';
import {
  addMoment,
  type ControlMoment,
  type SwitchRead,
} from './control-moment';
import type { CommandDiag } from './command-check';
import type { ControlSettingsRead } from './control-settings';
import { dumpMeta, type DiagDumpMeta, type StoredDump } from './diag-export';
import type { FieldInventory } from './field-inventory';
import type { FirmwareRecord } from './firmware-watch';
import type { RegisterWatchConfig, RegisterWatchState } from './register-watch';
import type { SelfTestResult } from './self-test';
import type { OrderBase } from '../protocol/brands';
import type { OwnStaleStats } from '../protocol/data-fresh';

/**
 * Diagnostics shown on the app's settings page (tab Data), kept in the app
 * settings. App settings are only readable by signed-in Homey users, unlike
 * /userdata, which is served over HTTP. Sizes stay small and bounded: one
 * self-test result, and per battery the field names, the watched raw
 * values and the last changes of the register watch.
 *
 * Structural like SessionHost: lib/ stays free of the Homey SDK.
 */

export interface SettingsLike {
  get(key: string): unknown;
  set(key: string, value: unknown): void;
}

// Plain names without dots: whether the settings store treats a dot as a
// path separator is not documented, so the keys do not depend on it.
export const DIAG_KEYS = {
  appStart: 'diagAppStart',
  selfTest: 'diagSelfTest',
  devices: 'diagDevices',
  intervalMin: 'diagRegisterIntervalMin',
  readFieldNames: 'diagReadFieldNames',
  // 0.5.0: per battery the text of the last diagnostics dump, for the
  // export on tab Systeem. A key of its own: the page reads diagDevices on
  // every refresh and fetches this only when the user asks for the file.
  dumps: 'diagDumps',
  // 0.5.2: per battery the state of the schedule watch and its last
  // changes (control-history.ts). A key of its own: written after each read
  // (hourly), not with every refresh of diagDevices.
  controlWatch: 'diagControlWatch',
  // 0.6.6: per battery the measuring moments of the diagnostics button
  // (control-moment.ts). A key of its own, as the dumps.
  moments: 'diagMoments',
} as const;

export interface AppStartInfo {
  at: string;
  appVersion: string | null;
}

export const DEFAULT_REGISTER_INTERVAL_MIN = 5;

/**
 * 0.3.2: the register watch is off in this build and gone
 * from the settings page. The owner's S2400 never answered either read,
 * and each try held the battery's only session for 10 s. The code
 * stays (tests keep it working) until a battery is known that answers.
 */
export const REGISTER_WATCH_ENABLED = false;
export const MAX_REGISTER_INTERVAL_MIN = 1440;

export interface DeviceDiag {
  name: string;
  updatedAt: string;
  // 0.5.0: valuesAt is when the list values (plugs, meters) were taken.
  inventory: (FieldInventory & { changedAt: string; valuesAt?: string }) | null;
  registerWatch: RegisterWatchState | null;
  // 0.5.0: the last read of the control settings (diagnostics
  // button); absent until the first press, and in an entry stored before.
  controlSettings?: ControlSettingsRead | null;
  // 0.5.0: time and size of the last dump kept for the export (its text
  // is under DIAG_KEYS.dumps); absent until the first press.
  dump?: DiagDumpMeta | null;
  // 0.6.6: the last read of the switches (AI, meter), and how many
  // measuring moments are kept (under DIAG_KEYS.moments).
  switches?: SwitchRead | null;
  moments?: number;
  // 0.5.6: the serial rule's counters since the app started; absent
  // in an entry stored before.
  serialEcho?: SerialEchoDiag | null;
  // 0.6.7: the last command of the app and whether the battery holds it;
  // absent until the first command, and in an entry stored before.
  command?: CommandDiag | null;
  // 0.6.7: poll answers the battery itself called stale, since the app
  // started, and its firmware; both absent in an entry stored before.
  ownStale?: OwnStaleDiag | null;
  firmware?: FirmwareRecord | null;
  // 0.7.1: an own order that was not followed; absent until there was one.
  base?: BaseDiag | null;
}

/** 0.7.1: what became of such an order (protocol/order-base.ts), and when. */
export interface BaseDiag {
  said: 'try' | 'day' | 'stays' | 'nothing';
  /** The 3020 that was chosen; the app then used the other one, 3 or 6. */
  choice: OrderBase;
  at: string;
}

/** 0.6.7: OwnStaleStats (data-fresh.ts) as tab Systeem shows it. */
export interface OwnStaleDiag {
  // Whether this battery says so at all.
  reported: boolean;
  // The newest answer was one of them.
  now: boolean;
  total: number;
  lastAt: string | null;
  lastReason: OwnStaleStats['lastReason'];
  maxAgeMs: number | null;
  since: string;
}

/** 0.5.6: SerialEchoStatus with when it began and last changed. */
export interface SerialEchoDiag {
  seen: string[];
  strays: number;
  lapses: number;
  echoing: boolean;
  since: string;
  at: string;
}

export type DeviceDiagMap = Record<string, DeviceDiag>;

/**
 * The register-watch settings. Interval in whole minutes, 0 switches the
 * watch off; anything unreadable falls back to the default. The named-field
 * read is off unless switched on explicitly.
 */
export function readDiagConfig(settings: SettingsLike): RegisterWatchConfig {
  const rawInterval = settings.get(DIAG_KEYS.intervalMin);
  let minutes = DEFAULT_REGISTER_INTERVAL_MIN;
  if (rawInterval !== null && rawInterval !== undefined && rawInterval !== '') {
    const parsed = Number(rawInterval);
    if (Number.isFinite(parsed)) {
      minutes = Math.min(
        Math.max(0, Math.round(parsed)),
        MAX_REGISTER_INTERVAL_MIN
      );
    }
  }
  return {
    intervalMs: minutes * 60_000,
    readFieldNames: settings.get(DIAG_KEYS.readFieldNames) === true,
  };
}

/**
 * Settings key for one device. A short hash of the device's data id rather
 * than the id itself, which is the battery's serial number.
 */
export function deviceDiagKey(dataId: string): string {
  return `bat-${createHash('sha256').update(dataId).digest('hex').slice(0, 8)}`;
}

export class DiagStore {
  private readonly settings: () => SettingsLike;
  private readonly configListeners = new Set<() => void>();

  // A getter, not the settings object itself: a device may reach for the
  // store before the app's own onInit has run.
  constructor(
    settings: () => SettingsLike,
    private readonly registerWatch = REGISTER_WATCH_ENABLED
  ) {
    this.settings = settings;
  }

  config(): RegisterWatchConfig {
    if (!this.registerWatch) return { intervalMs: 0, readFieldNames: false };
    return readDiagConfig(this.settings());
  }

  // First thing the app writes on start, before anything that can fail: if
  // the Data page shows this but no self test, the app started and the self
  // test is what failed.
  setAppStart(info: AppStartInfo): void {
    this.settings().set(DIAG_KEYS.appStart, info);
  }

  /** What setAppStart stored last (the previous start, until it runs). */
  appStartRaw(): unknown {
    return this.settings().get(DIAG_KEYS.appStart);
  }

  setSelfTest(result: SelfTestResult): void {
    this.settings().set(DIAG_KEYS.selfTest, result);
  }

  devices(): DeviceDiagMap {
    const raw = this.settings().get(DIAG_KEYS.devices);
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as DeviceDiagMap)
      : {};
  }

  updateDevice(
    key: string,
    name: string,
    patch: Partial<
      Pick<
        DeviceDiag,
        | 'inventory'
        | 'registerWatch'
        | 'controlSettings'
        | 'dump'
        | 'switches'
        | 'moments'
        | 'serialEcho'
        | 'ownStale'
        | 'firmware'
        | 'command'
        | 'base'
      >
    >,
    now: () => number = Date.now
  ): void {
    const all = this.devices();
    const current: DeviceDiag = all[key] ?? {
      name,
      updatedAt: '',
      inventory: null,
      registerWatch: null,
    };
    all[key] = {
      ...current,
      ...patch,
      name,
      updatedAt: new Date(now()).toISOString(),
    };
    this.settings().set(DIAG_KEYS.devices, all);
  }

  removeDevice(key: string): void {
    const all = this.devices();
    if (key in all) {
      delete all[key];
      this.settings().set(DIAG_KEYS.devices, all);
    }
    const dumps = this.dumps();
    if (key in dumps) {
      delete dumps[key];
      this.settings().set(DIAG_KEYS.dumps, dumps);
    }
    const moments = this.moments();
    if (key in moments) {
      delete moments[key];
      this.settings().set(DIAG_KEYS.moments, moments);
    }
    const watches = this.controlWatches();
    if (key in watches) {
      delete watches[key];
      this.settings().set(DIAG_KEYS.controlWatch, watches);
    }
  }

  /** 0.5.2: the schedule-watch records per device key (old install: none). */
  controlWatches(): Record<string, unknown> {
    const raw = this.settings().get(DIAG_KEYS.controlWatch);
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  }

  /** The record of one battery as stored, or undefined; parse it first. */
  controlWatch(key: string): unknown {
    return this.controlWatches()[key];
  }

  setControlWatch(key: string, record: ControlWatchRecord): void {
    const all = this.controlWatches();
    all[key] = record;
    this.settings().set(DIAG_KEYS.controlWatch, all);
  }

  /** The kept dumps per device key, as stored (an old install: none). */
  dumps(): Record<string, unknown> {
    const raw = this.settings().get(DIAG_KEYS.dumps);
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  }

  /**
   * 0.5.0: keeps the dump of the last press for the export, replacing
   * the one before; its time and size also go beside the device's other
   * diagnostics, so tab Systeem can show them without the text.
   */
  setDump(
    key: string,
    name: string,
    dump: StoredDump,
    now: () => number = Date.now
  ): void {
    const dumps = this.dumps();
    dumps[key] = dump;
    this.settings().set(DIAG_KEYS.dumps, dumps);
    this.updateDevice(key, name, { dump: dumpMeta(dump) }, now);
  }

  /** 0.6.6: the measuring moments per device key, as stored. */
  moments(): Record<string, unknown> {
    const raw = this.settings().get(DIAG_KEYS.moments);
    return raw && typeof raw === 'object' && !Array.isArray(raw)
      ? (raw as Record<string, unknown>)
      : {};
  }

  /** One moment more, and what tab Systeem shows of it. */
  addMoment(
    key: string,
    name: string,
    moment: ControlMoment,
    switches: SwitchRead | null,
    now: () => number = Date.now
  ): void {
    const all = this.moments();
    const list = addMoment(all[key], moment);
    all[key] = list;
    this.settings().set(DIAG_KEYS.moments, all);
    this.updateDevice(key, name, { switches, moments: list.length }, now);
  }

  onConfigChange(listener: () => void): () => void {
    this.configListeners.add(listener);
    return () => {
      this.configListeners.delete(listener);
    };
  }

  /** Wired to the settings 'set' event; ignores keys that are not config. */
  handleSettingSet(key: string): void {
    if (key !== DIAG_KEYS.intervalMin && key !== DIAG_KEYS.readFieldNames) {
      return;
    }
    for (const listener of this.configListeners) listener();
  }
}

export interface DiagHost {
  readonly diag: DiagStore;
}

/** The app's DiagStore, or null when the app has none (unit tests). */
export function diagHost(app: unknown): DiagHost | null {
  if (typeof app !== 'object' || app === null) return null;
  const diag = (app as { diag?: unknown }).diag;
  return diag instanceof DiagStore ? (app as DiagHost) : null;
}
