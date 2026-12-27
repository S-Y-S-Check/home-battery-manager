import { readFileSync } from 'node:fs';
import path from 'node:path';
import { pathToFileURL } from 'node:url';
import vm from 'node:vm';
import ts from 'typescript';
import type { SessionRegistry } from '../lib/session-registry';
import type { AeccDeviceSettings } from '../lib/homey/device-settings';

/**
 * 0.5.0: the real plug device (drivers/plug/device.ts) on a stand-in
 * for Homey, next to the real battery device of ./battery-device.ts, so a
 * test can follow a plug from the simulator's frame to the tile. Loaded the
 * way ./battery-device.ts loads the battery: Vitest cannot import a file
 * with both `export default` and `module.exports =`.
 */

/** What the plug device uses of Homey.Device, recorded for the test. */
class FakePlugDevice {
  homey!: unknown;
  store = new Map<string, unknown>();
  available = true;
  unavailableMessage: string | null = null;
  warning: string | null = null;
  tile = new Map<string, unknown>([
    ['measure_power', null],
    ['plug_on', null],
  ]);
  /** Every log and error line, to prove no serial is ever in one. */
  lines: string[] = [];
  log = (...args: unknown[]): void => void this.lines.push(args.join(' '));
  error = (...args: unknown[]): void => void this.lines.push(args.join(' '));
  getStoreValue = (key: string): unknown => this.store.get(key) ?? null;
  setStoreValue = async (key: string, value: unknown): Promise<void> =>
    void this.store.set(key, value);
  getAvailable = (): boolean => this.available;
  setAvailable = async (): Promise<void> => {
    this.available = true;
    this.unavailableMessage = null;
  };
  setUnavailable = async (message?: string | null): Promise<void> => {
    this.available = false;
    this.unavailableMessage = message ?? null;
  };
  setWarning = async (message?: string | null): Promise<void> =>
    void (this.warning = message ?? null);
  unsetWarning = async (): Promise<void> => void (this.warning = null);
  hasCapability = (id: string): boolean => this.tile.has(id);
  getCapabilityValue = (id: string): unknown => this.tile.get(id) ?? null;
  setCapabilityValue = async (id: string, value: unknown): Promise<void> => {
    if (!this.tile.has(id)) throw new Error(`Invalid Capability: ${id}`);
    this.tile.set(id, value);
  };
  // 0.6.7: what the direct route uses. A device from before it has no
  // settings at all.
  driver: unknown = null;
  settings: Record<string, unknown> = {};
  getSettings = (): Record<string, unknown> => ({ ...this.settings });
  addCapability = async (id: string): Promise<void> =>
    void this.tile.set(id, null);
  removeCapability = async (id: string): Promise<void> =>
    void this.tile.delete(id);
  /** The listeners by capability; a second one for the same tile is a fault. */
  buttons = new Map<string, (value: unknown) => Promise<void>>();
  registerCapabilityListener = (
    id: string,
    listener: (value: unknown) => Promise<void>
  ): void => {
    if (!this.tile.has(id)) throw new Error(`Invalid Capability: ${id}`);
    if (this.buttons.has(id)) throw new Error(`Second listener: ${id}`);
    this.buttons.set(id, listener);
  };
}

export interface TestPlug extends FakePlugDevice {
  onInit(): Promise<void>;
  onUninit(): Promise<void>;
  detachFromBattery(): Promise<void>;
  attachToBattery(settings?: AeccDeviceSettings): Promise<void>;
  readonly repeatsOnHttp: boolean;
  onSettings(event: {
    oldSettings: Record<string, unknown>;
    newSettings: Record<string, unknown>;
    changedKeys: string[];
  }): Promise<string | void>;
}

/** The settings screen of Homey: kept only when the device accepts them. */
export async function saveSettings(
  plug: TestPlug,
  changes: Record<string, unknown>
): Promise<string | void> {
  const oldSettings = plug.getSettings();
  const newSettings = { ...oldSettings, ...changes };
  const message = await plug.onSettings({
    oldSettings,
    newSettings,
    changedKeys: Object.keys(changes),
  });
  plug.settings = newSettings;
  return message;
}

/** The on/off button of Homey: the asked value shows only after a yes. */
export async function press(plug: TestPlug, on: boolean): Promise<void> {
  const button = plug.buttons.get('onoff');
  if (!plug.tile.has('onoff') || button === undefined) {
    throw new Error('no button');
  }
  await button(on);
  plug.tile.set('onoff', on);
}

/**
 * A class from drivers/ run as Homey runs it, with `homey` replaced by the
 * given stand-in (the `default` export of the SDK).
 */
export async function loadHomeyClass<T>(
  relativeFile: string,
  homeyDefault: Record<string, unknown>
): Promise<new () => T> {
  const file = path.join(__dirname, '..', relativeFile);
  const { outputText } = ts.transpileModule(readFileSync(file, 'utf8'), {
    compilerOptions: {
      module: ts.ModuleKind.CommonJS,
      target: ts.ScriptTarget.ES2022,
      esModuleInterop: true,
    },
  });
  const modules = new Map<string, unknown>([
    ['homey', { __esModule: true, default: homeyDefault }],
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
  return module.exports as new () => T;
}

/** As in ./battery-device.ts: waits are this much shorter than in the app. */
const FASTER = 50;

export interface PlugSetup {
  registry: SessionRegistry;
  // The battery device the plug looks up; null when it is gone.
  battery: { getSettings(): unknown } | null;
  batteryId: string;
  store: Record<string, unknown>;
  // 0.6.7: the device's settings and its driver, for the direct route.
  settings?: Record<string, unknown>;
  driver?: unknown;
}

/** The plug device, initialised against this registry and battery. */
export async function startPlug(setup: PlugSetup): Promise<TestPlug> {
  const Plug = await loadHomeyClass<TestPlug>('drivers/plug/device.ts', {
    Device: FakePlugDevice,
  });
  const plug = new Plug();
  for (const [key, value] of Object.entries(setup.store)) {
    plug.store.set(key, value);
  }
  plug.settings = { ...setup.settings };
  // Without a driver of its own: one that finds no plug on the network.
  plug.driver = setup.driver ?? { addressOf: () => null };
  plug.homey = {
    app: { sessions: setup.registry },
    setTimeout: (fn: () => void, ms: number): unknown =>
      setTimeout(fn, ms / FASTER),
    clearTimeout: (h: unknown): void => clearTimeout(h as NodeJS.Timeout),
    setInterval: (fn: () => void, ms: number): unknown =>
      setInterval(fn, ms / FASTER),
    clearInterval: (h: unknown): void => clearInterval(h as NodeJS.Timeout),
    drivers: {
      getDriver: () => ({
        ready: async (): Promise<void> => undefined,
        getDevice: ({ id }: { id: string }): unknown => {
          if (setup.battery === null || id !== setup.batteryId) {
            throw new Error('Not Found');
          }
          return setup.battery;
        },
      }),
    },
    __: (text: { nl: string }): string => text.nl,
    // 0.5.1: the frozen message names a time on the Homey's clock.
    clock: { getTimezone: (): string => 'Europe/Amsterdam' },
  };
  await plug.onInit();
  return plug;
}
