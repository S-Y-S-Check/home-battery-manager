// Pure pairing-flow logic for the battery driver, split out of driver.ts so
// it can be unit tested: driver.ts mixes `export default class` with a
// `module.exports =` reassignment for the real Homey CJS loader, and that
// combination crashes under Vitest's ESM transform the moment anything
// imports the file. Keeping this module free of that pattern lets
// driver.test.ts exercise the actual pairing logic instead of skipping it.
import type Homey from 'homey';
import { batteryNameWithoutId } from '../../lib/homey/device-name';
import { NEW_BATTERY_POLL_INTERVAL_S } from '../../lib/homey/device-settings';
import { parseEnergyFrame } from '../../lib/protocol/telemetry';
import {
  BRAND_LABELS,
  brandNamed,
  getBrandMaxPowerW,
} from '../../lib/protocol/brands';
import { MAX_REGISTER_POWER_DEFAULT } from '../../lib/protocol/registers';
import type { BrandId, DeviceIdentity } from '../../lib/types';
import { batteryListAction, parseDeviceType } from '../../lib/p1meter/identify';
import {
  modelById,
  OTHER_MODEL,
  readBatteryModel,
} from '../../lib/ems/battery-models';
import {
  listedSupport,
  riskFor,
  SUPPORT_KEY,
  supportOf,
  type Support,
  type SupportKept,
} from '../../lib/ems/battery-support';

const DEFAULT_PORT = 8080;

const isBrandId = (value: unknown): value is BrandId =>
  typeof value === 'string' && Object.hasOwn(BRAND_LABELS, value);

function asRecord(value: unknown): Record<string, unknown> {
  return value !== null && typeof value === 'object'
    ? (value as Record<string, unknown>)
    : {};
}

function toPositiveInt(value: unknown, fallback: number): number {
  return typeof value === 'number' && Number.isFinite(value) && value > 0
    ? Math.round(value)
    : fallback;
}

/** The least Homey itself takes for these two settings of the device. */
const MIN_POWER_W = 100;

/**
 * 0.7.2: a power as somebody typed it. "2.400" is how 2400 is written in Dutch;
 * the number field of the page made 2.4 of it, and the battery was added with 2 W
 * at most, without a word. Watts are whole here, so a sign with three figures
 * after it stands between thousands. Null: no power of 100 W or more.
 */
export function typedWatts(value: unknown): number | null {
  const text = String(value).replace(/\s/g, '').replace(/W$/i, '');
  const watts = Number(
    /^\d{1,3}([.,]\d{3})+$/.test(text)
      ? text.replace(/[.,]/g, '')
      : text.replace(',', '.')
  );
  return watts >= MIN_POWER_W ? Math.round(watts) : null;
}

/** Something was typed for one of the two powers, and it is none. */
export function powersWrong(data: unknown): boolean {
  const record = asRecord(data);
  return [record.max_charge_power, record.max_discharge_power].some(
    v => v !== undefined && v !== '' && typedWatts(v) === null
  );
}

export const POWER_WRONG: PairText = {
  en: 'Enter both powers in watts, for example 2400. The smallest is 100 W.',
  nl: 'Vul beide vermogens in watt in, bijvoorbeeld 2400. Het kleinste is 100 W.',
};

interface PairListDeviceSettings {
  host: string;
  port: number;
  poll_interval: number;
  brand?: BrandId;
  /** 0.7.2: with the brand `other`: which one, as it was typed. */
  other_brand?: string;
  model?: string;
  firmware?: string;
  max_charge_power?: number;
  max_discharge_power?: number;
}

// The shape handed to Homey's pairing socket, and mirrored back by
// list_devices_selection for the discovery path.
export interface PairListDevice {
  name: string;
  data: { id: string };
  // 0.6.7: and the model with the tick, once they were given.
  store: { serial: string | null; [SUPPORT_KEY]?: SupportKept };
  settings: PairListDeviceSettings;
}

// The default name of a new device; the driver passes the localised label
// ("Thuisaccu" in Dutch). The user can rename the device afterwards.
// 0.7.8: the list of Homey where a device is added has the brand in front
// (driver.compose.json); the device itself not: it stands in many sentences,
// and the battery may be of another brand.
// 0.5.0: the address, never the serial: a serial does not belong in a name
// (it ends up in logs, flows and screenshots).
export const DEFAULT_DEVICE_LABEL = 'Home battery';

export function buildDeviceName(
  serial: string | null,
  addressOrHost: string,
  label: string = DEFAULT_DEVICE_LABEL
): string {
  void serial;
  return `${label} ${addressOrHost}`;
}

/**
 * 0.7.2: the search found no battery. The button it names is that of the first
 * screen (`pair.start.manual`).
 */
export const NONE_FOUND: PairText = {
  en: 'No battery found. Is it on, and is it on the same home network as Homey? Go back to search again, or choose “Not found? Enter the IP address” there.',
  nl: 'Geen accu gevonden. Staat hij aan, en zit hij op hetzelfde thuisnetwerk als Homey? Ga terug om opnieuw te zoeken, of kies daar “Niet gevonden? Vul het IP-adres in”.',
};

/**
 * 0.7.2: the name of the battery that is really added. The list needs the
 * address to tell two apart; a single one is just "Home battery", as Homey
 * names a new device: that address stood in every sentence of the app. A name
 * the user typed stays, and so does the address while that name is taken.
 */
export function withGivenName(
  devices: readonly PairListDevice[],
  label: string,
  taken: readonly string[]
): PairListDevice[] {
  const [one] = devices;
  if (devices.length !== 1 || one === undefined || taken.includes(label)) {
    return [...devices];
  }
  const rest = one.name.startsWith(`${label} `)
    ? one.name.slice(label.length + 1)
    : '';
  const address =
    rest === one.settings.host || /^\d{1,3}(\.\d{1,3}){3}$/.test(rest);
  return [address ? { ...one, name: label } : one];
}

export function resolvePort(txt: Record<string, unknown>): number {
  // s_port carries the real protocol port (8080). The mDNS record's own
  // port field is the device's web UI on 80 and must never be used.
  const raw = txt.s_port;
  if (typeof raw === 'string' && /^[0-9]+$/.test(raw)) return Number(raw);
  if (typeof raw === 'number' && Number.isInteger(raw) && raw > 0) return raw;
  return DEFAULT_PORT;
}

export function resolveHost(
  txt: Record<string, unknown>,
  address: string
): string {
  const raw = txt.s_ip;
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : address;
}

export function resolveSerial(txt: Record<string, unknown>): string | null {
  const raw = txt.s_sn;
  return typeof raw === 'string' && raw.trim() !== '' ? raw.trim() : null;
}

/**
 * 0.6.7: `s_role` in the mDNS record: of batteries that work together the
 * maker says to use the one with `s_role=master` (integration document of
 * 22-12-2026, page 4); the others follow it. The document names no other
 * value, so only the plain word "slave" reads as one. Null when the field is
 * absent (as in the maker's LAN document of 16-12) or says anything else:
 * then nothing changes.
 */
export type BatteryRole = 'master' | 'slave';

/** The role of each found battery that says one, by its data id. */
export type RoleMap = ReadonlyMap<string, BatteryRole>;

export interface PairText {
  en: string;
  nl: string;
}

const ROLE_TEXT: Record<BatteryRole, PairText> = {
  master: { en: 'Master', nl: 'Master' },
  slave: { en: 'Slave: choose the Master', nl: 'Slave: kies de Master' },
};

/**
 * The list as Homey shows it while pairing: the role behind the name, and a
 * Master before the others (else the order stays). Only the list: the device
 * itself gets its plain name, from the same entry under the same id.
 */
export function pairListWithRoles(
  devices: readonly PairListDevice[],
  roles: RoleMap,
  say: (text: PairText) => string
): PairListDevice[] {
  const roleOf = (d: PairListDevice): BatteryRole | undefined =>
    roles.get(d.data.id);
  const isMaster = (d: PairListDevice): number =>
    roleOf(d) === 'master' ? 0 : 1;
  return devices
    .map(d => {
      const role = roleOf(d);
      return role === undefined
        ? d
        : { ...d, name: `${d.name} (${say(ROLE_TEXT[role])})` };
    })
    .sort((a, b) => isMaster(a) - isMaster(b));
}

/** What the next screen says when a Slave was picked; null otherwise. */
export function slaveNote(
  picked: readonly PairListDevice[],
  roles: RoleMap
): PairText | null {
  if (!picked.some(d => roles.get(d.data.id) === 'slave')) return null;
  return {
    en: 'This battery says it is a Slave: it works along with another battery, the Master. The manufacturer says to use the Master. Go back and choose the battery with “Master” behind its name. You can still add this one, but a Slave often gives no answer while it belongs to a Master.',
    nl: 'Deze accu zegt dat hij een Slave is: hij werkt samen met een andere accu, de Master. De fabrikant zegt dat je de Master moet gebruiken. Ga terug en kies die met “Master” achter de naam. Je kunt deze toch toevoegen, maar een Slave geeft vaak geen antwoord zolang hij bij een Master hoort.',
  };
}

export function resolveRole(txt: Record<string, unknown>): BatteryRole | null {
  const raw = txt.s_role;
  const role = typeof raw === 'string' ? raw.trim().toLowerCase() : '';
  return role === 'master' || role === 'slave' ? role : null;
}

export function isMdnsSdResult(
  result:
    | Homey.DiscoveryResultMDNSSD
    | Homey.DiscoveryResultSSDP
    | Homey.DiscoveryResultMAC
): result is Homey.DiscoveryResultMDNSSD {
  return 'txt' in result;
}

export function mapDiscoveryResultToPairDevice(
  result: Homey.DiscoveryResultMDNSSD,
  label: string = DEFAULT_DEVICE_LABEL
): PairListDevice {
  const txt = asRecord(result.txt);
  const port = resolvePort(txt);
  const host = resolveHost(txt, result.address);
  const serial = resolveSerial(txt);
  const id = serial ?? `${host}:${port}`;
  return {
    name: buildDeviceName(serial, result.address, label),
    data: { id },
    store: { serial },
    settings: { host, port, poll_interval: NEW_BATTERY_POLL_INTERVAL_S },
  };
}

/**
 * 0.7.2: the highest powers the pairing fills in for a chosen model: what the
 * maker states, as far as this app ever commands. Before, both stood on 800 W
 * for every battery. Whoever left that as it was had a battery that charged at
 * a third of what the plan counts with (2400 W), without a reason in the app.
 * The user sees them, and can change them before he goes on. Null: not stated.
 */
export function pairPowers(m: {
  chargeW: number | null;
  dischargeW: number | null;
}): { chargeW: number | null; dischargeW: number | null } {
  const ceilingW = getBrandMaxPowerW('sunpura');
  const most = (w: number | null): number | null =>
    w === null ? null : Math.min(w, ceilingW);
  return { chargeW: most(m.chargeW), dischargeW: most(m.dischargeW) };
}

export interface ManualConnectPayload {
  host: string;
  port: number;
  name: string;
}

// manual_entry.html already rejects an empty host before emitting, so this
// stays lenient rather than throwing on a malformed payload.
export function parseManualConnectPayload(data: unknown): ManualConnectPayload {
  const record = asRecord(data);
  const host = typeof record.host === 'string' ? record.host.trim() : '';
  const port = toPositiveInt(record.port, DEFAULT_PORT);
  const name = typeof record.name === 'string' ? record.name.trim() : '';
  return { host, port, name };
}

export interface SetBrandPayload {
  /** The brand the app goes by; one it knows by the typed name, too. */
  brand: BrandId;
  /** 0.7.2: which other brand, as it was typed; '' = a Sunpura, or not said. */
  otherBrand: string;
  /** The name for the device setting; empty = nothing said. */
  model: string;
  /** 0.6.7: a model of battery-models.ts, or `other`. */
  modelId: string;
  maxChargePowerW: number;
  maxDischargePowerW: number;
}

// The wizard's two power fields come as they were typed and have no maximum of
// their own, so the brand's ceiling is applied here, against the brand chosen on
// the very same screen.
export function parseSetBrandPayload(data: unknown): SetBrandPayload {
  const record = asRecord(data);
  const chosen: BrandId = isBrandId(record.brand) ? record.brand : 'other';
  const typed =
    typeof record.other_brand === 'string'
      ? record.other_brand.replace(/\s+/g, ' ').trim().slice(0, 60)
      : '';
  // 0.7.2: the page offers Sunpura and another brand; the name typed with the
  // last one tells whether the app has values of its own for it.
  const brand = chosen === 'other' ? (brandNamed(typed) ?? 'other') : chosen;
  const otherBrand =
    brand === 'sunpura'
      ? ''
      : typed || (brand === 'other' ? '' : BRAND_LABELS[brand]);
  const modelId =
    brand === 'sunpura'
      ? (readBatteryModel(record.model_id) ?? OTHER_MODEL)
      : OTHER_MODEL;
  const model = modelById(modelId)?.name ?? '';
  const ceilingW = getBrandMaxPowerW(brand);
  const maxChargePowerW = Math.min(
    typedWatts(record.max_charge_power) ?? MAX_REGISTER_POWER_DEFAULT,
    ceilingW
  );
  const maxDischargePowerW = Math.min(
    typedWatts(record.max_discharge_power) ?? MAX_REGISTER_POWER_DEFAULT,
    ceilingW
  );
  return {
    brand,
    otherBrand,
    model,
    modelId,
    maxChargePowerW,
    maxDischargePowerW,
  };
}

export function buildManualPairDevice(
  payload: ManualConnectPayload,
  identity: DeviceIdentity | null,
  label: string = DEFAULT_DEVICE_LABEL
): PairListDevice {
  const serial = identity?.serial ?? null;
  const id = serial ?? `${payload.host}:${payload.port}`;
  const name =
    payload.name !== ''
      ? payload.name
      : buildDeviceName(serial, payload.host, label);
  const settings: PairListDeviceSettings = {
    host: payload.host,
    port: payload.port,
    poll_interval: NEW_BATTERY_POLL_INTERVAL_S,
  };
  if (identity?.model !== undefined) settings.model = identity.model;
  if (identity?.firmware !== undefined) settings.firmware = identity.firmware;
  return { name, data: { id }, store: { serial }, settings };
}

// Applies choose_brand's collected fields onto a pending device. Without a
// model, whatever the identity probe already found stays, if any.
export function applyBrandSettings(
  device: PairListDevice,
  payload: SetBrandPayload
): PairListDevice {
  const settings: PairListDeviceSettings = {
    ...device.settings,
    // The list in Homey has these two; the name beside it says which other.
    brand: payload.brand === 'sunpura' ? 'sunpura' : 'other',
    ...(payload.otherBrand !== '' ? { other_brand: payload.otherBrand } : {}),
    max_charge_power: payload.maxChargePowerW,
    max_discharge_power: payload.maxDischargePowerW,
  };
  if (payload.model !== '') settings.model = payload.model;
  return { ...device, settings };
}

/**
 * 0.6.7: whether the app was tested with the battery that is being added
 * (battery-support.ts). With more than one picked at once the first that
 * was not tested speaks for all: they share the brand and the model.
 */
export function pairSupport(
  devices: readonly PairListDevice[],
  payload: SetBrandPayload,
  roles: RoleMap
): Support {
  const all = devices.map(d =>
    supportOf({
      brand: payload.brand,
      brandSaid: true,
      model: payload.modelId,
      firmware: d.settings.firmware ?? null,
      parallel: worksTogether(d, roles),
    })
  );
  return (
    all.find(s => s.status !== 'tested') ??
    all[0] ??
    listedSupport(payload.brand, payload.modelId)
  );
}

/** A Slave, or a Master while another found battery says it is a Slave. */
function worksTogether(d: PairListDevice, roles: RoleMap): boolean {
  const role = roles.get(d.data.id);
  return (
    role === 'slave' ||
    (role === 'master' && [...roles.values()].includes('slave'))
  );
}

/** Brand, model, and the tick when one was needed, go along in the store. */
export function withSupport(
  device: PairListDevice,
  payload: SetBrandPayload,
  roles: RoleMap,
  accepted: { support: Support; atMs: number; app: string | null } | null
): PairListDevice {
  const kept: SupportKept = {
    model: payload.modelId,
    brand: payload.brand,
    parallel: worksTogether(device, roles),
    risk:
      accepted === null
        ? null
        : riskFor(accepted.support, accepted.atMs, accepted.app),
  };
  return { ...device, store: { ...device.store, [SUPPORT_KEY]: kept } };
}

// list_devices_selection's payload shape is not documented; this accepts
// either full device objects (as returned by our own list_devices handler)
// or bare id strings, single or array.
export function extractSelectedIds(data: unknown): string[] {
  const items = Array.isArray(data) ? data : [data];
  const ids: string[] = [];
  for (const item of items) {
    if (typeof item === 'string') {
      ids.push(item);
      continue;
    }
    const nested = asRecord(asRecord(item).data);
    if (typeof nested.id === 'string') ids.push(nested.id);
  }
  return ids;
}

export function extractSelectedDevices(
  data: unknown,
  cache: ReadonlyMap<string, PairListDevice>
): PairListDevice[] {
  const devices: PairListDevice[] = [];
  for (const id of extractSelectedIds(data)) {
    const cached = cache.get(id);
    if (cached) devices.push(cached);
  }
  return devices;
}

export interface PairedDeviceLike {
  getName(): string;
  getSettings(): unknown;
  /** Homey devices have both; optional so a test double may leave them out. */
  getData?(): unknown;
  getStoreValue?(key: string): unknown;
}

// Homey only dedupes pairing on data.id, which misses a serial-based id
// from a discovered pairing colliding with a host:port from a manual one.
// 0.5.1: the name comes back without the battery's serial (its data
// id and stored serial): a battery added from discovery before 0.5.0 is
// named "Thuisaccu <serial>" by default. "…" when nothing else is left.
export function findHostPortCollision(
  devices: readonly PairedDeviceLike[],
  host: string,
  port: number
): string | null {
  for (const device of devices) {
    const settings = asRecord(device.getSettings());
    if (settings.host === host && settings.port === port) {
      let name = device.getName();
      for (const id of [
        asRecord(device.getData?.()).id,
        device.getStoreValue?.('serial'),
      ]) {
        if (typeof id === 'string') name = batteryNameWithoutId(name, id);
      }
      return name === '' ? '…' : name;
    }
  }
  return null;
}

export interface ProbeClientLike {
  connect(): Promise<void>;
  getEnergyParameters(): Promise<Record<string, unknown> | null>;
  getDeviceIdentity(): Promise<DeviceIdentity | null>;
  disconnect(): Promise<void>;
}

export type ProbeOutcome =
  | { ok: true; identity: DeviceIdentity | null }
  | { ok: false; reason: 'connect_failed' | 'no_valid_data' };

// The battery serves one TCP session at a time, so the probe socket is
// always closed here regardless of outcome, never left open for the
// device's first real poll to fight over.
export async function runConnectionProbe(
  client: ProbeClientLike
): Promise<ProbeOutcome> {
  try {
    try {
      await client.connect();
    } catch {
      return { ok: false, reason: 'connect_failed' };
    }

    const raw = await client.getEnergyParameters();
    const frame = raw !== null ? parseEnergyFrame(raw) : null;
    if (frame === null) {
      return { ok: false, reason: 'no_valid_data' };
    }

    // Lunergy has no DeviceManagement support and times out here by
    // design, so identity failure must never block pairing.
    let identity: DeviceIdentity | null = null;
    try {
      identity = await client.getDeviceIdentity();
    } catch {
      identity = null;
    }

    return { ok: true, identity };
  } finally {
    await client.disconnect();
  }
}

export interface PairProbeFailure {
  host: string;
  port: number;
  reason: 'connect_failed' | 'no_valid_data';
}

/**
 * Discovery lists every Sunpura device that announces the local service,
 * the Sunpura P1 meter included (seen 03-12-2026), and never connects.
 * Before such a device is added, one read-only probe per device proves that
 * a battery answers at that address. Returns the first failure, or null
 * when every device answered.
 */
export async function verifyDiscoveredDevices(
  devices: readonly PairListDevice[],
  probe: (host: string, port: number) => Promise<ProbeOutcome>,
  /** 0.6.7: the firmware the battery told, for `pairSupport`. */
  told?: (device: PairListDevice, firmware: string) => void
): Promise<PairProbeFailure | null> {
  for (const device of devices) {
    const { host, port } = device.settings;
    const outcome = await probe(host, port);
    if (!outcome.ok) return { host, port, reason: outcome.reason };
    const firmware = outcome.identity?.firmware;
    if (firmware !== undefined) told?.(device, firmware);
  }
  return null;
}

export type RepairAction = 'probe' | 'skip_probe' | 'release_probe_rebind';

export interface RepairPlanInput {
  currentHost: string;
  currentPort: number;
  submittedHost: string;
  submittedPort: number;
  readingsAreFresh: boolean;
}

function sameAddress(
  currentHost: string,
  currentPort: number,
  submittedHost: string,
  submittedPort: number
): boolean {
  // Case-insensitive and trimmed so a hostname retyped in a different case
  // reads as unchanged; IP addresses are unaffected either way.
  return (
    currentHost.trim().toLowerCase() === submittedHost.trim().toLowerCase() &&
    currentPort === submittedPort
  );
}

/**
 * Decides what a repair should do before probing the submitted address.
 *
 * The device serves one TCP session at a time, so a repair to the address the
 * device already uses would probe against that device's own live socket and
 * typically lose, reporting a failure when nothing is wrong. Handing the slot
 * over is itself a risk (the device only accepts a new client for a short
 * window after it frees one), so the healthy case gives up no handover at all.
 */
export function planRepair(input: RepairPlanInput): RepairAction {
  if (
    !sameAddress(
      input.currentHost,
      input.currentPort,
      input.submittedHost,
      input.submittedPort
    )
  ) {
    // A different address cannot collide with this device's own session.
    return 'probe';
  }
  // A session still delivering fresh readings is itself the proof the address
  // works, so there is nothing a probe could add.
  return input.readingsAreFresh ? 'skip_probe' : 'release_probe_rebind';
}

const REPAIR_FRESH_FLOOR_S = 30;

// How recent the last good poll must be for a repair to trust the running
// session instead of probing. Three poll intervals tolerates a couple of
// missed polls, with a floor so a long poll interval does not make every
// repair look stale.
export function repairFreshnessWindowS(pollIntervalS: number): number {
  return Math.max(REPAIR_FRESH_FLOOR_S, pollIntervalS * 3);
}

export interface RepairRunner {
  /** Stops the device's session so the probe can own its one TCP slot. */
  releaseSession(): Promise<void>;
  /** Opens a throwaway client at this address and closes it again. */
  probe(host: string, port: number): Promise<ProbeOutcome>;
  /** Persists this address and binds a session onto it. */
  rebind(host: string, port: number): Promise<void>;
}

/**
 * Runs one repair against the submitted address, returning null when the
 * probe was skipped because the running session already proves the address
 * works, and the probe outcome otherwise. Translating a failed outcome into a
 * user-facing message stays with the driver, which owns the localiser.
 */
export async function runRepair(
  input: RepairPlanInput,
  runner: RepairRunner
): Promise<ProbeOutcome | null> {
  const action = planRepair(input);
  if (action === 'skip_probe') return null;
  if (action === 'release_probe_rebind') await runner.releaseSession();

  let rebound = false;
  try {
    const outcome = await runner.probe(
      input.submittedHost,
      input.submittedPort
    );
    if (!outcome.ok) return outcome;
    await runner.rebind(input.submittedHost, input.submittedPort);
    rebound = true;
    return outcome;
  } finally {
    // A session handed over for the probe has to come back even when the
    // probe failed or threw, or a failed repair leaves the device with no
    // session at all.
    if (!rebound && action === 'release_probe_rebind') {
      await runner.rebind(input.currentHost, input.currentPort);
    }
  }
}

// ---------------------------------------------------------------------------
// 0.5.0: keep the Sunpura P1 meter out of the battery list. It
// announces the same mDNS service as the battery and was offered as one
// (03-12-2026); it now has a driver of its own.

/** A discovered entry with the mDNS device type (`s_type`) it announced. */
export interface DiscoveredBatteryCandidate {
  device: PairListDevice;
  deviceType: number | null;
}

export function discoveredDeviceType(
  result: Homey.DiscoveryResultMDNSSD
): number | null {
  return parseDeviceType(asRecord(result.txt));
}

/**
 * The discovered entries the battery list offers. An entry is left out only
 * when it is positively a P1 meter: its serial belongs to a paired P1 meter
 * device, or it announces a type that is not a battery AND its web page on
 * port 80 answers like a P1 meter. A battery type, or no type at all, is
 * offered exactly as before and its address is never probed. Order is kept;
 * the probes run side by side and a probe that fails offers the entry.
 */
export async function withoutKnownMeters(
  candidates: readonly DiscoveredBatteryCandidate[],
  meterSerials: ReadonlySet<string>,
  isMeterAt: (host: string) => Promise<boolean>
): Promise<{ devices: PairListDevice[]; hiddenAsMeter: number }> {
  const keep = await Promise.all(
    candidates.map(async candidate => {
      const action = batteryListAction(
        {
          serial: candidate.device.store.serial,
          deviceType: candidate.deviceType,
        },
        meterSerials
      );
      if (action !== 'probe') return action === 'offer';
      try {
        return !(await isMeterAt(candidate.device.settings.host));
      } catch {
        return true;
      }
    })
  );
  const devices = candidates
    .filter((_candidate, index) => keep[index])
    .map(candidate => candidate.device);
  return { devices, hiddenAsMeter: candidates.length - devices.length };
}
