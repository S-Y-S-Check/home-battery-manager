import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import { AeccSession, systemScheduler } from '../lib/session';
import { SessionRegistry } from '../lib/session-registry';
import { sessionOptionsFrom } from '../lib/homey/session-factory';
import { settingsFrom, type RawSettings } from '../lib/homey/device-settings';
import { tileMode } from '../lib/homey/ems-command';
import type { AeccFlowDevice } from '../lib/homey/flow';
import type { LiveBattery } from '../lib/ems/live';
import { handleKey, type BatteryHandle } from '../lib/ems/battery-set-read';
import type { LiveCommand } from '../lib/ems/steer';
import type { PacedClock } from './integration/paced-clock';

/**
 * 0.4.27: the real battery device (drivers/battery/device.ts) on a stand-in
 * for Homey, so that a test can follow a command from the steering to the
 * registers of the simulator and back to the tile. Vitest cannot import that
 * file (it has both `export default` and Homey's `module.exports =`), so it
 * is compiled to CommonJS here and run as Homey runs it.
 */

type Listener = (values: Record<string, unknown>) => Promise<void>;

/** What the device uses of Homey.Device. */
class FakeDevice {
  homey!: unknown;
  raw!: RawSettings;
  available = true;
  /** The tile: the capability values as Homey shows them. */
  tile = new Map<string, unknown>([
    ['target_power_mode', 'device'],
    ['target_power', 0],
  ]);
  /** The slider and the mode picker. */
  ems: Listener | null = null;
  log = (): void => undefined;
  error = (): void => undefined;
  getSettings = (): RawSettings => this.raw;
  setSettings = async (patch: RawSettings): Promise<void> =>
    void Object.assign(this.raw, patch);
  /** 0.5.6: the pairing id and the name, to tell two devices apart. */
  dataId = 'sim';
  name = 'S2400';
  getData = (): { id: string } => ({ id: this.dataId });
  getName = (): string => this.name;
  /** 0.6.9: what the device keeps; `startDevice` can begin with it. */
  store = new Map<string, unknown>();
  getStoreValue = (k: string): unknown => this.store.get(k) ?? null;
  setStoreValue = async (k: string, v: unknown): Promise<void> =>
    void this.store.set(k, v);
  getAvailable = (): boolean => this.available;
  setAvailable = async (): Promise<void> => void (this.available = true);
  /** 0.6.8: what Homey shows while it is away. */
  awayText = '';
  setUnavailable = async (text = ''): Promise<void> => {
    this.available = false;
    this.awayText = text;
  };
  getCapabilities = (): string[] => [...this.tile.keys()];
  hasCapability = (id: string): boolean => this.tile.has(id);
  addCapability = async (id: string): Promise<void> =>
    void this.tile.set(id, null);
  removeCapability = async (id: string): Promise<void> =>
    void this.tile.delete(id);
  getCapabilityValue = (id: string): unknown => this.tile.get(id) ?? null;
  setCapabilityValue = async (id: string, v: unknown): Promise<void> =>
    void this.tile.set(id, v);
  /** 0.6.7: the paired batteries, as the driver lists them. */
  driver: { getDevices(): unknown[] } = { getDevices: () => [this] };
  getCapabilityOptions = (): object => ({});
  setCapabilityOptions = async (id: string, o: unknown): Promise<void> =>
    void this.options.set(id, o);
  /** 0.6.9: the listeners of one tile, such as a charge limit. */
  one = new Map<string, (value: unknown) => Promise<void>>();
  registerCapabilityListener = (
    id: string,
    l: (value: unknown) => Promise<void>
  ): void => void this.one.set(id, l);
  options = new Map<string, unknown>();
  registerMultipleCapabilityListener = (_ids: string[], l: Listener): void =>
    void (this.ems = l);
}

export interface TestDevice extends FakeDevice, AeccFlowDevice {
  onInit(): Promise<void>;
  onUninit(): Promise<void>;
  onDeleted(): Promise<void>;
  onSettings(event: {
    oldSettings: RawSettings;
    newSettings: RawSettings;
    changedKeys: string[];
  }): Promise<string | void>;
  controlOff(): boolean;
  orderLost(cmd: LiveCommand): boolean;
  orderUnanswered(): boolean;
  applyLiveCommand(
    cmd: LiveCommand
  ): Promise<{ ok: boolean; ms: number; error?: string }>;
  commandHolds(sinceMs: number): boolean | null;
}

async function deviceClass(): Promise<new () => TestDevice> {
  const file = path.join(__dirname, '../drivers/battery/device.ts');
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const modules = new Map<string, unknown>([
    ['homey', { __esModule: true, default: { Device: FakeDevice } }],
  ]);
  for (const [, id] of outputText.matchAll(/require\("([^"]+)"\)/g)) {
    if (modules.has(id!)) continue;
    const abs = `${path.resolve(path.dirname(file), id!)}.ts`;
    modules.set(id!, await import(pathToFileURL(abs).href));
  }
  const module = { exports: {} };
  const run = vm.runInThisContext(
    `(function (require, module, exports) {${outputText}\n})`,
    { filename: file }
  ) as (r: (id: string) => unknown, m: typeof module, e: object) => void;
  run(id => modules.get(id), module, module.exports);
  return module.exports as new () => TestDevice;
}

/** Waits in the session are this much shorter than in the app. */
const FASTER = 50;

/**
 * The device, initialised and connected to a battery at this port. `app`
 * adds to the stand-in app (0.5.0: a diagnostics store).
 */
export async function startDevice(
  port: number,
  app: Record<string, unknown> = {},
  // 0.5.6: a second device gets its own pairing id and name; pass
  // `sessions` in `app` to put two devices on one registry, as in the app.
  // 0.6.7: `fastClock`: the session's clock runs as fast as its waits, for
  // what the app does after some seconds or a minute.
  // `verifyS`: the setting verify_interval; without it that check is off.
  o: {
    dataId?: string;
    name?: string;
    fastClock?: boolean;
    verifyS?: number;
    /** 0.6.9: what the device kept, and what its tile shows, from before. */
    store?: Map<string, unknown>;
    tile?: Record<string, unknown>;
    /** 0.7.1: other device settings than the usual ones. */
    raw?: RawSettings;
    /** 0.7.1: instead of `fastClock`: a clock that waits for the battery. */
    clock?: PacedClock;
  } = {}
): Promise<TestDevice> {
  const Device = await deviceClass();
  const device = new Device();
  if (o.dataId !== undefined) device.dataId = o.dataId;
  if (o.name !== undefined) device.name = o.name;
  if (o.store !== undefined) device.store = o.store;
  for (const [k, v] of Object.entries(o.tile ?? {})) device.tile.set(k, v);
  device.raw = {
    host: '127.0.0.1',
    port,
    brand: 'sunpura',
    max_charge_power: 2400,
    max_discharge_power: 800,
    verify_interval: o.verifyS ?? 0,
    ...o.raw,
  };
  const paced = o.clock?.scheduler;
  const setTimer = (fn: () => void, ms: number): unknown =>
    paced ? paced.setTimeout(fn, ms) : setTimeout(fn, ms / FASTER);
  const clearTimer = (h: unknown): void =>
    paced ? paced.clearTimeout(h) : clearTimeout(h as NodeJS.Timeout);
  device.homey = {
    app: { sessions: new SessionRegistry(), ...app },
    // 0.6.7: the app's settings, where the steering mode stands.
    settings: app.settings ?? { get: () => null },
    setTimeout: setTimer,
    clearTimeout: clearTimer,
    clock: { getTimezone: () => 'Europe/Amsterdam' },
    drivers: { getDriver: () => ({ getDevices: () => [] }) },
    flow: { getDeviceTriggerCard: () => ({ trigger: async () => undefined }) },
    __: (text: { nl: string }) => text.nl,
  };
  const t0 = Date.now();
  const now = o.fastClock
    ? (): number => t0 + (Date.now() - t0) * FASTER
    : (paced ?? systemScheduler).now;
  // The same session as the app makes, with short time-outs.
  (device as unknown as { createSession: unknown }).createSession = () =>
    new AeccSession({
      ...sessionOptionsFrom(
        settingsFrom(device.raw),
        { now, setTimeout: setTimer, clearTimeout: clearTimer },
        { log: () => undefined, error: () => undefined }
      ),
      connectTimeoutMs: 200,
      readTimeoutMs: 80,
      deviceManagementTimeoutMs: 80,
      backoffBaseMs: 5,
      backoffMaxMs: 20,
      closeGraceMs: 20,
      ...o.clock?.session,
    });
  await device.onInit();
  return device;
}

/** The battery for the steering, as app.ts hands it over. */
export function liveBatteryOf(device: TestDevice): LiveBattery | null {
  if (!device.getAvailable()) return null;
  return {
    id: 'sim',
    mode: () => tileMode(device),
    targetPower: () => Number(device.getCapabilityValue('target_power')),
    apply: cmd => device.applyLiveCommand(cmd),
    holds: ms => device.commandHolds(ms),
    controlOff: () => device.controlOff(),
    orderLost: cmd => device.orderLost(cmd),
    orderUnanswered: () => device.orderUnanswered(),
  };
}

/** 0.5.6: the same with its pairing id and address, as app.ts. */
export function batteryHandleOf(device: TestDevice): BatteryHandle {
  return {
    id: device.getData().id,
    key: handleKey(device.raw.host, device.raw.port),
    name: device.getName(),
    available: device.getAvailable(),
    mode: () => tileMode(device),
    targetPower: () => {
      const v = Number(device.getCapabilityValue('target_power'));
      return Number.isFinite(v) ? v : null;
    },
    maxDischargeW: () => settingsFrom(device.raw).maxDischargePowerW,
    apply: cmd => device.applyLiveCommand(cmd),
    holds: ms => device.commandHolds(ms),
    controlOff: () => device.controlOff(),
    orderLost: cmd => device.orderLost(cmd),
    orderUnanswered: () => device.orderUnanswered(),
  };
}
