import Homey from 'homey';
import {
  AeccSession,
  type Scheduler,
  type SessionEvent,
} from '../../lib/session';
import { codeOf } from '../../lib/backup/link';
import { sessionHost } from '../../lib/homey/session-host';
import { sessionOptionsFrom } from '../../lib/homey/session-factory';
import { SessionLease } from '../../lib/homey/session-lease';
import {
  settingsFrom,
  type AeccDeviceSettings,
  type RawSettings,
} from '../../lib/homey/device-settings';
import type { PvFollower } from '../../lib/homey/pv-link';
import {
  checkFrozen,
  checkReplacement,
  clockTime,
  judgePlug,
  parseFreezeTrack,
  plugUpdates,
  replacementWarningActive,
  type PlugDownReason,
  type PlugFreezeTrack,
} from '../../lib/homey/plug-state';
import { describeError } from '../../lib/logger';
import {
  nextPlace,
  parseStoredAddress,
  PLUG_DEFAULT_PORT,
  plugAddress,
  sameAddress,
  type PlugAddress,
} from '../../lib/plug-direct/address';
import {
  PlugClient,
  type PlugFailure,
  type PlugProblem,
} from '../../lib/plug-direct/client';
import {
  nextCounter,
  startCounter,
  type CounterTrack,
} from '../../lib/plug-direct/counter';
import {
  PLUG_UNAVAILABLE_AFTER_MS,
  PlugPoller,
} from '../../lib/plug-direct/poller';
import { HttpWatch } from '../../lib/plug-direct/http-watch';
import type { PlugDirectReading } from '../../lib/plug-direct/reading';
import {
  SN_HASH_KEY,
  SN_HASHES_KEY,
  storedHashes,
} from '../../lib/plug-direct/serial';
import {
  checkStill,
  parseStillTrack,
  type StillTrack,
} from '../../lib/plug-direct/still';
import {
  DIRECT_CAPABILITIES,
  HOST_SETTING,
  PORT_SETTING,
  SWITCH_CAPABILITY,
  capabilitiesToRemove,
  directUpdates,
  mayHaveSwitch,
  parsePlugSettings,
  type PlugSettings,
} from '../../lib/plug-direct/settings';
import {
  nextCommandNumber,
  switchPlug,
  type SwitchResult,
} from '../../lib/plug-direct/switch';
import { fillText } from '../p1meter/messages';
import { ADDRESS_KEY } from './direct-pairing';
import { PLUG_TEXT, failureText, switchText, type PlugText } from './messages';
import type PlugDriver from './driver';

const REPLACED_AT_KEY = 'plugReplacedAtMs';
// 0.5.1: the values that stopped moving, kept while the device shows so,
// so a restart does not show them as live for another ten minutes.
const FROZEN_KEY = 'plugFrozen';
// 0.6.7: the same on the direct route.
const STILL_KEY = 'plugStill';
// 0.6.7: the number of the last switch command sent to the plug.
const COMMAND_KEY = 'switchNumber';

/**
 * Every poll brings a snapshot event, but a session that stops polling
 * without saying so brings none; this check catches that from the age of
 * the last frame. It reads memory only, never the battery.
 */
const RECHECK_INTERVAL_MS = 60_000;

// What this device last told Homey about its availability.
type BatteryShown =
  | 'ok'
  | PlugDownReason
  | 'frozen'
  // 0.6.7: the plug is on "http", so the battery repeats old values.
  | 'on_http'
  | 'detached'
  | 'gone'
  | 'broken';
/** 0.6.7: the same on the direct route. */
type DirectShown = PlugFailure | 'not_seen' | 'still';
type Shown = BatteryShown | DirectShown;

interface OnSettingsEvent {
  newSettings: Record<string, unknown>;
  changedKeys: string[];
}

interface BatterySettingsSource {
  getSettings(): unknown;
}

/**
 * 0.5.0: a smart plug coupled to a battery, read-only.
 *
 * Like the solar device it owns no connection: it takes a reference on the
 * session its battery already runs and reads the plug out of the battery's
 * normal poll frame (`PlugInfoList`), so there is no extra request. On that
 * route it never writes: on/off is a read-only capability (`plug_on`).
 *
 * 0.6.7: or the plug itself, over the home network, when the user chooses
 * so (setting "Verbinding"; lib/plug-direct). It then holds no battery
 * session. A plug on the battery's route that announces itself on the network
 * is asked once a minute whether it is on "http" (reading only): the battery
 * then repeats old values, and the device says what to do. Only on the direct
 * route, and only with "Schakelen vanuit Homey" ticked, does
 * it get the button `onoff`; that button is the one way to switch. The plan
 * and the guards of this app have no way to it.
 */
export default class PlugDevice extends Homey.Device implements PvFollower {
  private lease!: SessionLease;
  // Serialises attach, detach and every evaluation; a failing task is
  // passed to its caller but does not block the ones after it.
  private chain: Promise<void> = Promise.resolve();
  private badSinceMs: number | null = null;
  private shown: Shown | null = null;
  private warningShown = false;
  private recheckTimer: NodeJS.Timeout | null = null;
  // 0.5.1: the power and energy of the last good frames and since when.
  private freezeTrack: PlugFreezeTrack | null = null;
  // 0.6.9: the battery device this one was last attached to.
  private battery: BatterySettingsSource | null = null;
  // Whether FROZEN_KEY holds a track, so a normal poll reads no store.
  private frozenStored = false;
  // 0.6.7: the direct route.
  private settings: PlugSettings = parsePlugSettings(null);
  private readonly client = new PlugClient((address, request) =>
    this.plugDriver.send(address, request)
  );
  private poller!: PlugPoller;
  // The device is going: nothing may start reading any more.
  private closed = false;
  private still: StillTrack | null = null;
  // 0.6.9: the kWh total Homey has, and an odd one that has to prove itself.
  private counter: CounterTrack | null = null;
  private readonly http = new HttpWatch();
  private listening = false;
  private lastNumber: number | null = null;
  private readonly refusedAdds = new Set<string>();

  /** Empty on the direct route: then no battery takes this device along. */
  get batteryDeviceId(): string {
    if (this.settings.route !== 'battery') return '';
    const stored = this.getStoreValue('batteryDeviceId');
    return typeof stored === 'string' ? stored : '';
  }

  /** The battery repeats old values: the plug is on "http" (for the page). */
  get repeatsOnHttp(): boolean {
    return this.shown === 'on_http';
  }

  /**
   * 0.7.2: which plug this is, for a back-up that is put back: never its number
   * nor its hash (`lib/backup/link.ts`). Only this getter: the app itself has
   * nothing to do with how a plug is read or switched.
   */
  get backupCodes(): string[] {
    return this.snHashes.map(codeOf);
  }

  private get plugDriver(): PlugDriver {
    return this.driver as unknown as PlugDriver;
  }

  private get snHash(): string | null {
    const stored: unknown = this.getStoreValue(SN_HASH_KEY);
    return typeof stored === 'string' && stored !== '' ? stored : null;
  }

  private get snHashes(): string[] {
    return storedHashes(key => this.getStoreValue(key) as unknown);
  }

  private get devAddr(): number | null {
    const stored: unknown = this.getStoreValue('devAddr');
    return typeof stored === 'number' && Number.isInteger(stored) && stored >= 0
      ? stored
      : null;
  }

  async onInit(): Promise<void> {
    this.lease = new SessionLease({
      registry: sessionHost(this.homey.app).sessions,
      scheduler: this.scheduler(),
      createSession: settings => this.createSession(settings),
      onEvent: event => this.handleSessionEvent(event),
      onEventError: (error, event) =>
        this.error(
          `Handling the session's ${event.type} event failed:`,
          describeError(error)
        ),
    });

    this.settings = parsePlugSettings(this.getSettings());
    this.poller = this.createPoller();
    this.freezeTrack = parseFreezeTrack(this.getStoreValue(FROZEN_KEY));
    this.frozenStored = this.freezeTrack !== null;
    this.still = parseStillTrack(this.getStoreValue(STILL_KEY));
    await this.syncWarning(Date.now(), true);
    this.recheckTimer = this.homey.setInterval(() => {
      const failed = (error: unknown): void =>
        this.error('Checking the plug failed:', describeError(error));
      this.askHttp()
        .catch(failed)
        .then(() => this.enqueue(() => this.recheck()))
        .catch(failed);
    }, RECHECK_INTERVAL_MS);

    if (this.settings.route === 'direct') {
      await this.enqueue(async () => {
        await this.syncTiles(this.settings).catch(error =>
          this.error('Setting up the tiles failed:', describeError(error))
        );
        await this.startDirect();
      });
      return;
    }
    await this.attachToBattery();
  }

  /**
   * Only on the battery's route, and only a plug that announces itself on the
   * network, which it does on "http" alone. Not through the chain: a plug
   * that does not answer must not hold up the readings.
   */
  private async askHttp(): Promise<void> {
    const { snHash } = this;
    const address =
      this.settings.route !== 'battery' || snHash === null
        ? null
        : this.plugDriver.addressOf(this.snHashes, PLUG_DEFAULT_PORT);
    const outcome =
      address === null ? null : await this.client.read(address, snHash);
    const before = this.http.answers;
    this.http.heard(
      outcome === null || (!outcome.ok && outcome.reason === 'refused')
        ? 'no'
        : outcome.ok
          ? 'yes'
          : 'unclear'
    );
    const { answers } = this.http;
    if (answers !== before) {
      this.log(
        answers
          ? "The plug is set to 'http', but is read through the battery"
          : "The plug no longer answers on 'http'"
      );
    }
  }

  private async recheck(): Promise<void> {
    if (this.settings.route === 'battery') {
      await this.lookForBattery();
      return this.evaluateNow();
    }
    await this.syncWarning(Date.now(), false);
    // Not found on the network at the start: look again.
    if (!this.poller.isRunning) await this.startDirect();
  }

  /**
   * 0.6.9: a battery that was removed and added again is found without a
   * restart of the app. Only when the battery was gone: one that let go for a
   * moment (repair, a new address) is still the same device, and attaches this
   * one itself.
   */
  private async lookForBattery(): Promise<void> {
    if (this.shown !== 'gone' && this.shown !== 'detached') return;
    const battery = await this.findBatteryDevice();
    if (battery === null) await this.show('gone');
    else if (this.shown === 'gone' || battery !== this.battery) {
      await this.attachNow();
    }
  }

  async onUninit(): Promise<void> {
    await this.teardown();
  }

  async onDeleted(): Promise<void> {
    await this.teardown();
  }

  /** See PvFollower: called by the battery before it releases its session. */
  async detachFromBattery(): Promise<void> {
    await this.enqueue(async () => {
      await this.detachNow();
      if (this.shown !== 'gone') return;
      // 0.6.9: it is back, and lets go before this device had found it. Its
      // repair needs the one connection: wait until it attaches this device.
      this.battery = await this.findBatteryDevice();
      if (this.battery !== null) await this.show('detached');
    });
  }

  /** See PvFollower: called by the battery after it acquired again. */
  async attachToBattery(boundSettings?: AeccDeviceSettings): Promise<void> {
    await this.enqueue(() => this.attachNow(boundSettings));
  }

  private enqueue<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task);
    this.chain = run.then(
      () => undefined,
      () => undefined
    );
    return run;
  }

  private async detachNow(): Promise<void> {
    if (!this.lease.held) return;
    this.log("Detaching from the battery's session");
    await this.lease.release();
    await this.show('detached');
  }

  private async attachNow(boundSettings?: AeccDeviceSettings): Promise<void> {
    await this.detachNow();
    if (this.settings.route !== 'battery') return;

    if (this.devAddr === null) {
      await this.show('broken');
      return;
    }
    const battery = await this.findBatteryDevice();
    if (battery === null) {
      await this.show('gone');
      return;
    }
    this.battery = battery;

    // As on the solar device: during a rebind the battery hands over the
    // settings it just bound to; only on this device's own start are the
    // battery's stored settings the current ones.
    const settings =
      boundSettings ?? settingsFrom(battery.getSettings() as RawSettings);
    const { created } = await this.lease.acquire(settings);
    this.log(
      created
        ? "Attached to the battery's session, which this device started"
        : "Attached to the battery's session, sharing it with the battery"
    );

    // subscribe() has no replay: read what the session holds now.
    this.badSinceMs = null;
    await this.evaluateNow();
  }

  private async handleSessionEvent(event: SessionEvent): Promise<void> {
    switch (event.type) {
      case 'snapshot':
      case 'available':
      case 'unavailable':
        await this.enqueue(() => this.evaluateNow());
        break;
      // write and drift are the battery's business.
      default:
        break;
    }
  }

  /** Judges the session's current snapshot and shows the result. */
  private async evaluateNow(): Promise<void> {
    const session = this.lease.session;
    const devAddr = this.devAddr;
    // Not attached: attachNow or detachNow already said why.
    if (session === null || devAddr === null) return;

    const nowMs = Date.now();
    const verdict = judgePlug({
      snapshot: session.snapshot,
      devAddr,
      nowMs,
      pollIntervalMs: session.diagnosticsState.pollIntervalMs,
      badSinceMs: this.badSinceMs,
    });
    this.badSinceMs = verdict.badSinceMs;
    if (verdict.kind === 'wait') return;
    if (verdict.kind === 'down') {
      // The battery's own trouble goes first; else "http" is the cause.
      await this.show(
        this.http.answers && verdict.reason !== 'battery'
          ? 'on_http'
          : verdict.reason
      );
      return;
    }

    await this.noticeReplacement(verdict.plug.snHash, nowMs);
    this.http.saw(verdict.plug, nowMs);
    const freeze = checkFrozen(this.freezeTrack, verdict.plug, nowMs);
    this.freezeTrack = freeze.track;
    if (freeze.frozen) await this.keepFrozen(freeze.track);
    else await this.forgetFrozen();
    if (this.http.repeats(nowMs)) {
      await this.show('on_http');
      return;
    }
    if (freeze.frozen) {
      await this.show('frozen');
      return;
    }
    for (const update of plugUpdates(verdict.plug)) {
      if (!this.hasCapability(update.id)) continue;
      if (this.getCapabilityValue(update.id) === update.value) continue;
      await this.setCapabilityValue(update.id, update.value);
    }
    await this.show('ok');
  }

  // --- 0.6.7: the direct route ---------------------------------------------

  /**
   * "Rechtstreeks" is only accepted when this plug answers there: Homey shows
   * the thrown sentence and keeps the old settings otherwise.
   */
  async onSettings({
    newSettings,
    changedKeys,
  }: OnSettingsEvent): Promise<string | void> {
    const next = parsePlugSettings(newSettings);
    return this.enqueue(() => this.changeSettings(next, changedKeys));
  }

  private async changeSettings(
    next: PlugSettings,
    changedKeys: readonly string[]
  ): Promise<string | void> {
    const wasDirect = this.settings.route === 'direct';
    if (next.route === 'direct') {
      const address =
        !wasDirect ||
        changedKeys.includes(HOST_SETTING) ||
        changedKeys.includes(PORT_SETTING)
          ? await this.testDirect(next)
          : null;
      // The last step that may still be refused.
      await this.syncTiles(next);
      this.settings = next;
      if (address === null) return;
      // The new route is accepted from here on: nothing below may refuse it.
      if (!wasDirect) {
        await this.leaveBattery().catch(error =>
          this.error('Leaving the battery failed:', describeError(error))
        );
      }
      this.shown = null;
      this.startPoller(address);
      return;
    }

    if (wasDirect) {
      const oldBattery: unknown = this.getStoreValue('batteryDeviceId');
      const place = this.plugDriver.placeAtBattery(this.snHashes, {
        batteryDeviceId: typeof oldBattery === 'string' ? oldBattery : '',
        devAddr: this.devAddr,
      });
      // Not on its old place all the same: another plug may be there now.
      if (place === null) throw new Error(this.text(PLUG_TEXT.noBattery));
      const other = this.plugDriver.batteryUserOf(place, this);
      if (other !== null) {
        throw new Error(
          this.text(fillText(PLUG_TEXT.alreadyAtBattery, { name: other }))
        );
      }
      await this.setStoreValue('batteryDeviceId', place.batteryDeviceId);
      await this.setStoreValue('devAddr', place.devAddr);
      this.poller.stop();
      this.settings = next;
      this.shown = null;
      this.http.answers = false;
      await this.keepStill(null);
      await this.syncTiles(next);
      try {
        await this.attachNow();
      } catch (error) {
        this.error('Attaching to the battery failed:', describeError(error));
        await this.show('battery');
      }
    }
    this.settings = next;
    if (next.switchable) return this.text(PLUG_TEXT.switchNeedsDirect);
  }

  /** Reads the plug once at the new address, or throws why that failed. */
  private async testDirect(next: PlugSettings): Promise<PlugAddress> {
    const address = this.addressFor(next);
    if (address === null) {
      throw new Error(
        this.text(failureText(next.host === '' ? 'not_seen' : 'bad_address'))
      );
    }
    const battery = this.plugDriver.batteryAt(address.host);
    if (battery !== null) {
      throw new Error(
        this.text(fillText(PLUG_TEXT.batteryAddress, { name: battery }))
      );
    }
    const paired = this.snHash;
    const outcome = await this.client.read(address, paired);
    if (!outcome.ok) {
      this.log(`Settings: not read directly, ${outcome.detail}`);
      throw new Error(this.text(failureText(outcome.reason, outcome.status)));
    }
    if (outcome.reading.powerW === null) {
      this.log('Settings: not read directly, no usable power');
      throw new Error(this.text(PLUG_TEXT.notAPlug));
    }
    const { snHashes } = outcome.reading;
    const other = this.plugDriver.directUserOf(snHashes, this);
    if (other !== null) {
      throw new Error(
        this.text(fillText(PLUG_TEXT.alreadyDirect, { name: other }))
      );
    }
    // A battery that never gave a serial: the plug at the typed address is it.
    if (paired === null) await this.setStoreValue(SN_HASH_KEY, snHashes[0]);
    this.log('Settings: the plug answers directly');
    return address;
  }

  /** The typed address; without one where the plug is found, or was last. */
  private addressFor(settings: PlugSettings): PlugAddress | null {
    return settings.host === ''
      ? (this.placesOf(settings)[0] ?? null)
      : plugAddress(settings.host, settings.port);
  }

  /** Where the plug announces itself now, and where it answered last. */
  private placesOf(settings: PlugSettings): PlugAddress[] {
    const { snHashes } = this;
    if (snHashes.length === 0) return [];
    const last = parseStoredAddress(this.getStoreValue(ADDRESS_KEY));
    return [
      this.plugDriver.addressOf(snHashes, settings.port),
      last === null ? null : plugAddress(last.host, settings.port),
    ].filter(place => place !== null);
  }

  private async leaveBattery(): Promise<void> {
    await this.lease.release();
    this.badSinceMs = null;
    this.freezeTrack = null;
    if (this.frozenStored) await this.setStoreValue(FROZEN_KEY, null);
    this.frozenStored = false;
  }

  private async startDirect(): Promise<void> {
    const address = this.addressFor(this.settings);
    if (address === null) {
      await this.show(this.settings.host === '' ? 'not_seen' : 'bad_address');
      return;
    }
    this.startPoller(address);
  }

  /** The one place a poller starts: never for a device that is going. */
  private startPoller(address: PlugAddress): void {
    if (!this.closed) this.poller.start(address);
  }

  private createPoller(): PlugPoller {
    return new PlugPoller({
      // '' matches no plug: without a stored serial nothing is shown.
      read: address => this.client.read(address, this.snHash ?? ''),
      ...this.scheduler(),
      onReading: (reading, address) =>
        this.enqueue(() => this.showReading(reading, address)),
      onProblem: problem => this.enqueue(() => this.showProblem(problem)),
      elsewhere: (failed, silentMs) => this.elsewhere(failed, silentMs),
      log: message => this.log(message),
      error: (message, error) => this.error(message, describeError(error)),
    });
  }

  /**
   * Where to look after a failed read. 0.6.9: for a typed address too, but
   * only after a minute without a reading; then the found places and the typed
   * one in turn. What answers there must have this plug's serial number.
   */
  private elsewhere(failed: PlugAddress, silentMs: number): PlugAddress | null {
    const { host, port } = this.settings;
    const typed = plugAddress(host, port);
    if (host !== '' && silentMs < PLUG_UNAVAILABLE_AFTER_MS) return null;
    return nextPlace(
      [...this.placesOf(this.settings), ...(typed === null ? [] : [typed])],
      failed
    );
  }

  private async showReading(
    reading: PlugDirectReading,
    address: PlugAddress
  ): Promise<void> {
    if (this.settings.route !== 'direct') return;
    const stored = parseStoredAddress(this.getStoreValue(ADDRESS_KEY));
    if (!sameAddress(address, stored)) {
      this.log('The plug answers at another address than before');
      await this.setStoreValue(ADDRESS_KEY, address);
    }
    // For the way back to the battery, which may write the serial otherwise.
    const known = this.snHashes;
    if (!reading.snHashes.every(hash => known.includes(hash))) {
      await this.setStoreValue(SN_HASHES_KEY, [...reading.snHashes]);
    }
    await this.keepStill(checkStill(this.still, reading, Date.now()));
    if (this.still?.still === true) {
      await this.show('still');
      return;
    }
    await this.writeTiles(reading);
    await this.show('ok');
  }

  /** Logged and stored only when the values start or stop to hang. */
  private async keepStill(track: StillTrack | null): Promise<void> {
    const before = this.still?.still === true;
    const now = track?.still === true;
    this.still = track;
    if (before === now) return;
    this.log(
      now
        ? 'The plug answers, but its measured values have not changed for 10 minutes'
        : 'The measured values of the plug move again'
    );
    await this.setStoreValue(STILL_KEY, now ? track : null);
  }

  private async showProblem(problem: PlugProblem): Promise<void> {
    if (this.settings.route !== 'direct') return;
    await this.show(problem.reason, problem.status);
  }

  /** Power at every reading, so its age in Homey is the age of the reading. */
  private async writeTiles(
    reading: PlugDirectReading,
    only: readonly string[] | null = null
  ): Promise<void> {
    for (const { id, value: read } of directUpdates(reading)) {
      if (only !== null && !only.includes(id)) continue;
      const value =
        id === 'meter_power' && reading.energyKwh !== null
          ? this.believedTotal(reading.energyKwh)
          : read;
      if (!this.hasCapability(id) && value !== null) await this.addOnce(id);
      if (!this.hasCapability(id)) continue;
      if (id !== 'measure_power' && this.getCapabilityValue(id) === value) {
        continue;
      }
      await this.setCapabilityValue(id, value);
    }
  }

  /** The total to show: an odd one has to stay for a while. */
  private believedTotal(kWh: number): number | null {
    const shown = this.hasCapability('meter_power')
      ? (this.counter ?? startCounter(this.getCapabilityValue('meter_power')))
      : startCounter(null);
    this.counter = nextCounter(shown, kWh, Date.now());
    if (shown.odd === null && this.counter.odd !== null) {
      this.log(
        'The kWh total of the plug does not follow the last one: not taken yet'
      );
    }
    return this.counter.kWh;
  }

  /** A tile Homey refuses is logged once and does not stop the others. */
  private async addOnce(id: string): Promise<void> {
    if (!(DIRECT_CAPABILITIES as readonly string[]).includes(id)) return;
    if (this.refusedAdds.has(id)) return;
    try {
      await this.addCapability(id);
    } catch (error) {
      this.refusedAdds.add(id);
      this.error(`Adding ${id} failed:`, describeError(error));
    }
  }

  /**
   * The tiles that go with these settings. Throws only when the switch was
   * asked for and Homey does not add it.
   */
  private async syncTiles(settings: PlugSettings): Promise<void> {
    for (const id of capabilitiesToRemove(settings, c =>
      this.hasCapability(c)
    )) {
      try {
        await this.removeCapability(id);
      } catch (error) {
        // The switch refuses by itself as long as it is not allowed.
        this.error(`Removing ${id} failed:`, describeError(error));
      }
    }
    if (!mayHaveSwitch(settings)) return;
    if (!this.hasCapability(SWITCH_CAPABILITY)) {
      await this.addCapability(SWITCH_CAPABILITY);
      // As last read; the next reading follows within 10 s.
      await this.setCapabilityValue(
        SWITCH_CAPABILITY,
        this.getCapabilityValue('plug_on') ?? null
      );
    }
    if (this.listening) return;
    this.listening = true;
    // The only caller: a person on the tile, or a flow of their own.
    this.registerCapabilityListener(SWITCH_CAPABILITY, value =>
      this.onSwitch(value)
    );
  }

  /**
   * Homey shows the thrown sentence with the button. The tile gets what the
   * plug itself said afterwards, never what was asked.
   */
  private async onSwitch(value: unknown): Promise<void> {
    if (typeof value !== 'boolean' || !mayHaveSwitch(this.settings)) {
      throw new Error(this.text(PLUG_TEXT.switchOff));
    }
    const address = this.poller.current;
    if (address === null) throw new Error(this.text(PLUG_TEXT.notSeen));

    const result = await switchPlug(
      {
        client: this.client,
        now: () => Date.now(),
        wait: ms => new Promise(resolve => this.homey.setTimeout(resolve, ms)),
        nextNumber: () => this.nextNumber(),
        mayStillSend: () => !this.closed && mayHaveSwitch(this.settings),
      },
      address,
      this.snHash ?? '',
      value
    );
    this.log(
      `Switch ${value ? 'on' : 'off'}: ${result.kind}${
        'reason' in result ? ` (${result.reason})` : ''
      }${'answer' in result ? ` (${result.answer})` : ''}`
    );
    await this.enqueue(() => this.showSwitched(result));
    const text = switchText(result);
    if (text !== null) throw new Error(this.text(text));
  }

  private async showSwitched(result: SwitchResult): Promise<void> {
    if (this.settings.route !== 'direct') return;
    if (result.kind !== 'unknown') {
      if (result.reading === null) return;
      // Its meter hangs: what it says of the switch is still true.
      await this.writeTiles(
        result.reading,
        this.shown === 'still' ? ['plug_on', SWITCH_CAPABILITY] : null
      );
      return;
    }
    for (const id of ['plug_on', SWITCH_CAPABILITY]) {
      if (this.hasCapability(id)) await this.setCapabilityValue(id, null);
    }
  }

  /** Rising, also over a restart; a store that fails does not repeat one. */
  private async nextNumber(): Promise<number> {
    this.lastNumber = nextCommandNumber(
      this.lastNumber ?? this.getStoreValue(COMMAND_KEY)
    );
    await this.setStoreValue(COMMAND_KEY, this.lastNumber).catch(
      (error: unknown) =>
        this.error('Storing the command number failed:', describeError(error))
    );
    return this.lastNumber;
  }

  private text(message: PlugText): string {
    return this.homey.__(message);
  }

  // --- Both routes ----------------------------------------------------------

  /** Tells Homey only when the state changes, not on every poll. */
  private async show(
    state: Shown,
    status: number | null = null
  ): Promise<void> {
    if (this.shown === state) return;
    if (state === 'ok') {
      await this.setAvailable();
    } else {
      await this.setUnavailable(this.messageFor(state, status));
    }
    this.shown = state;
  }

  /**
   * The battery repeats values the plug no longer sends: unavailable, so
   * neither Homey Energy nor this app counts a stuck power as use. Logged
   * once, without serial or address.
   */
  private async keepFrozen(track: PlugFreezeTrack): Promise<void> {
    if (this.frozenStored && this.shown !== null) return;
    this.log(
      `The plug's power and energy have not changed for 10 minutes; its age field ${
        track.ageMoved ? 'did change' : 'stayed the same'
      } meanwhile`
    );
    await this.setStoreValue(FROZEN_KEY, track);
    this.frozenStored = true;
  }

  /** Clears the stored frozen values once the plug reports new ones. */
  private async forgetFrozen(): Promise<void> {
    if (!this.frozenStored) return;
    this.log('The plug reports new values again');
    await this.setStoreValue(FROZEN_KEY, null);
    this.frozenStored = false;
  }

  private async noticeReplacement(
    seen: string | null,
    nowMs: number
  ): Promise<void> {
    const check = checkReplacement(this.getStoreValue(SN_HASH_KEY), seen);
    // 0.6.7: the same serial, which the battery writes in other capitals.
    const same =
      check.kind === 'replaced' && this.snHashes.includes(check.hash);
    if (check.kind !== 'same') {
      await this.setStoreValue(SN_HASH_KEY, check.hash);
    }
    if (check.kind === 'replaced' && !same) {
      // No serial and no address in the log.
      this.log('Another plug now reports at this place of the battery');
      if (this.getStoreValue(SN_HASHES_KEY) !== null) {
        await this.setStoreValue(SN_HASHES_KEY, null);
      }
      await this.setStoreValue(REPLACED_AT_KEY, nowMs);
    }
    await this.syncWarning(nowMs, false);
  }

  /**
   * Shows the "another plug" warning for a day after a replacement and
   * clears it afterwards. At start it always sets or clears once, as a
   * warning from before the restart may still be on the device.
   */
  private async syncWarning(nowMs: number, atStart: boolean): Promise<void> {
    const active = replacementWarningActive(
      this.getStoreValue(REPLACED_AT_KEY),
      nowMs
    );
    if (active && (atStart || !this.warningShown)) {
      await this.setWarning(
        this.homey.__({
          en: 'Another plug recently took this place at the battery. Check that the name of this device still fits.',
          nl: 'Op deze plek bij de accu zit sinds kort een andere stekker. Kijk of de naam van dit apparaat nog klopt.',
        })
      );
      this.warningShown = true;
    } else if (!active && (atStart || this.warningShown)) {
      await this.unsetWarning();
      this.warningShown = false;
    }
  }

  private messageFor(
    state: Exclude<Shown, 'ok'>,
    status: number | null
  ): string {
    switch (state) {
      case 'battery':
        return this.homey.__({
          en: 'No data from the battery this plug belongs to.',
          nl: 'Geen gegevens van de accu waar deze stekker bij hoort.',
        });
      case 'missing':
        return this.homey.__({
          en: 'The battery no longer reports this plug. Is it plugged in and still linked to the battery?',
          nl: 'De accu meldt deze stekker niet meer. Zit hij in het stopcontact en is hij nog aan de accu gekoppeld?',
        });
      case 'stale':
        return this.homey.__({
          en: 'The battery has not heard from this plug for a while.',
          nl: 'De accu heeft al even niets van deze stekker gehoord.',
        });
      case 'frozen': {
        // Filled in here: Homey does not fill {{tags}} in a text object.
        const since = clockTime(
          this.freezeTrack?.sinceMs ?? Date.now(),
          this.homey.clock.getTimezone()
        );
        return this.homey.__({
          en: `No new values from the plug through the battery since ${since}. Is the plug set to “http” in the manufacturer's app? Then choose “directly” at Connection in the settings of this device, or set the plug back to “tcp”.`,
          nl: `Geen nieuwe waarden van de stekker via de accu sinds ${since}. Staat de stekker in de app van de fabrikant op “http”? Kies dan “rechtstreeks” bij Verbinding in de instellingen van dit apparaat, of zet de stekker terug op “tcp”.`,
        });
      }
      case 'on_http':
        return this.text(PLUG_TEXT.onHttp);
      case 'still':
        return this.text(
          fillText(PLUG_TEXT.still, {
            time: clockTime(
              this.still?.sinceMs ?? Date.now(),
              this.homey.clock.getTimezone()
            ),
          })
        );
      case 'detached':
        return this.homey.__({
          en: 'Not connected to the battery this plug belongs to.',
          nl: 'Geen verbinding met de accu waar deze stekker bij hoort.',
        });
      case 'gone':
        return this.homey.__({
          en: 'The battery this plug belongs to is gone. Remove this device and add it again after pairing the battery.',
          nl: 'De accu waar deze stekker bij hoort, bestaat niet meer. Verwijder dit apparaat en voeg het opnieuw toe nadat de accu is gekoppeld.',
        });
      case 'broken':
        return this.homey.__({
          en: 'This device does not know which plug of the battery it is. Remove it and add it again.',
          nl: 'Dit apparaat weet niet welke stekker van de accu het is. Verwijder het en voeg het opnieuw toe.',
        });
      default:
        return this.text(failureText(state, status));
    }
  }

  private scheduler(): Scheduler {
    return {
      setTimeout: (handler, ms) => this.homey.setTimeout(handler, ms),
      clearTimeout: handle => this.homey.clearTimeout(handle as NodeJS.Timeout),
      now: () => Date.now(),
    };
  }

  // Only reached when this device wins the race to the battery: normally
  // the battery device has already created the session and this one joins.
  private createSession(settings: AeccDeviceSettings): AeccSession {
    return new AeccSession(
      sessionOptionsFrom(settings, this.scheduler(), {
        log: (...args) => this.log(...args),
        error: (...args) => this.error(...args),
      })
    );
  }

  private async findBatteryDevice(): Promise<BatterySettingsSource | null> {
    const id = this.batteryDeviceId;
    if (id === '') return null;
    try {
      const driver = this.homey.drivers.getDriver('battery');
      await driver.ready();
      const device = driver.getDevice({ id });
      return device as unknown as BatterySettingsSource;
    } catch {
      // getDevice throws for an id Homey does not know: the battery was
      // deleted or re-paired.
      return null;
    }
  }

  private async teardown(): Promise<void> {
    if (this.recheckTimer !== null) {
      this.homey.clearInterval(this.recheckTimer);
      this.recheckTimer = null;
    }
    // A test of the settings may still be running and end after this.
    this.closed = true;
    this.poller.stop();
    // Through the chain, so a teardown landing while the battery is mid
    // repair cannot release a reference the reattach is still taking.
    await this.enqueue(() => this.lease.release());
  }
}

module.exports = PlugDevice;
