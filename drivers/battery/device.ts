import Homey from 'homey';
import {
  AeccSession,
  type AeccSessionUpdatableOptions,
  type CommandCheck,
  type ConfirmedOrder,
  type Scheduler,
  type SessionEvent,
  type SessionSnapshot,
  type SocLimits,
} from '../../lib/session';
import { registryKeyFor } from '../../lib/session-registry';
import { sessionHost } from '../../lib/homey/session-host';
import { sessionOptionsFrom } from '../../lib/homey/session-factory';
import { SessionLease } from '../../lib/homey/session-lease';
import {
  EnergyIntegrator,
  shouldPersistMeter,
  type EnergyIntegratorState,
} from '../../lib/protocol/energy-meter';
import type { DerivedTelemetry } from '../../lib/protocol/telemetry';
import {
  mapSnapshot,
  optionalCapabilities,
} from '../../lib/homey/capability-map';
import type { DeviceIdentity } from '../../lib/types';
import {
  triggerControlDriftCorrected,
  triggerControlWriteFailed,
  triggerReadingsBecameStale,
  type AeccFlowDevice,
} from '../../lib/homey/flow';
import {
  brandMoved,
  settingsFrom,
  type AeccDeviceSettings,
  type RawSettings,
} from '../../lib/homey/device-settings';
import {
  MODE_HOMEY,
  MODE_SELF_AI,
  MODE_SELF_LOCAL,
  modeOptionsNeedUpdate,
  planEmsCommand,
  targetPowerOptions,
  TARGET_POWER_MODE_VALUES,
  type EmsCommand,
} from '../../lib/homey/ems-command';
import { messageHost } from '../../lib/homey/message-host';
import { steerHost } from '../../lib/homey/steer-host';
import { keptLimits, limitsText } from '../../lib/homey/soc-limits';
import { mayOrderAgain } from '../../lib/ems/order-again';
import { describeError } from '../../lib/logger';
import {
  EMS_MODE_KEY,
  readEmsMode,
  TILE_UNKNOWN,
  type LiveCommand,
} from '../../lib/ems/steer';
import {
  buildDiagnostics,
  formatDiagnosticsLine,
  readDiagnosticsControl,
} from '../../lib/diagnostics';
import { FOLLOWER_DRIVERS, followersAcross } from '../../lib/homey/pv-link';
import {
  migrateRenamedCapabilities,
  RENAMED_CAPABILITIES,
} from '../../lib/homey/capability-rename';
import { BatteryDiagnostics } from '../../lib/diag/battery-diagnostics';
import { diagDisplayName } from '../../lib/diag/diag-export';
import {
  momentFrom,
  readClock,
  readSwitches,
  type SwitchRead,
} from '../../lib/diag/control-moment';
import { NO_ANSWER_PAUSE_MS } from '../../lib/diag/control-watch';
import {
  firmwareText,
  type FirmwareSource,
} from '../../lib/diag/firmware-watch';
import { localTimestamp } from '../../lib/db/time';
import { ADDED_AT } from '../../lib/backup/own';
import type { BackupPowers } from '../../lib/backup/types';
import {
  commandDiffersText,
  selfDiffersText,
} from '../../lib/ems/command-text';
import { baseText } from '../../lib/ems/base-text';
import type { TextLang } from '../../lib/ems/text-lang';
import { verifiedOf } from '../../lib/protocol/named-check';
import { readBaseKept } from '../../lib/protocol/order-base';
import { noteText } from '../../lib/protocol/control-note';
import { deviceDiagKey, diagHost } from '../../lib/diag/diag-store';
import { supportDeskOf } from '../../lib/homey/support-desk';
import { recorderHost } from '../../lib/recorder/service';
import type { RegisterWatchBaseline } from '../../lib/diag/register-watch';

interface OnSettingsEvent {
  oldSettings: RawSettings;
  newSettings: RawSettings;
  changedKeys: string[];
}

// Sub-capabilities added/removed at runtime per optionalCapabilities().
// addCapability/removeCapability are expensive, so the current set is
// tracked to only call them when the desired set actually changes.
const OPTIONAL_CAPABILITY_IDS: readonly string[] = [
  'measure_power.grid',
  'measure_power.backup',
  'battery_wifi_signal',
];

// Capabilities this app used to add and no longer does. PV moved to the
// solar device in 1.2.0, where it also carries a kWh counter and reaches
// the Homey Energy tab, which it never could from a battery-class device.
//
// The sweep is needed because syncOptionalCapabilities only ever removes
// ids it still knows about: dropping them from the list above without this
// would leave them on every existing device, frozen at their last value.
const REMOVED_CAPABILITY_IDS: readonly string[] = [
  'measure_power.pv',
  'measure_power.pv1',
  'measure_power.pv2',
];

// Capabilities added to the driver after release. A device keeps the
// capability list it was paired with, so these are added on init to
// devices paired before them.
const ADDED_CAPABILITY_IDS: readonly string[] = ['button.diagnostics'];
// 0.6.9: the charge limits the battery confirmed last, kept with the device.
const LIMITS_STORE_KEY = 'socLimits';
// 0.6.9: somebody put the battery's own control off (control-off.ts).
const CHOSEN_OFF_STORE_KEY = 'controlChosenOff';
// 0.7.1: what was found of 3020 with an own order (order-base.ts).
const BASE_STORE_KEY = 'orderBase';
// 0.7.1: when orders went out more than once in the last 24 hours.
const AGAIN_STORE_KEY = 'ordersAgain';
// 0.6.9: so long may the last order take while the device is removed.
const REMOVED_MS = 8000;
// 0.6.6: Homey gives up on a flow card after 10 s.
const MEASURE_CARD_MS = 8500;

/** A read without an answer that is too recent to ask again, or null. */
function pausedRead(last: SwitchRead | null): SwitchRead | null {
  return last !== null && Date.now() - Date.parse(last.at) < NO_ANSWER_PAUSE_MS
    ? last
    : null;
}

export default class AeccDevice extends Homey.Device implements AeccFlowDevice {
  private lease!: SessionLease;
  private meter!: EnergyIntegrator;

  private currentOptionalCapabilities = new Set<string>();

  private lastPersistedChargedKwh = 0;
  private lastPersistedDischargedKwh = 0;
  private lastPersistedAtMs = 0;

  // Cached off the latest snapshot, used by isFresh() and the stale trigger's
  // seconds token without waiting on another session round-trip.
  private lastGoodPollAtMs: number | null = null;

  // Read-only diagnostics (field inventory, register watch); null when the
  // app has no diagnostics store, as in the unit tests.
  private diagnostics: BatteryDiagnostics | null = null;

  async onInit(): Promise<void> {
    const settings = settingsFrom(this.getSettings() as RawSettings);
    this.lease = new SessionLease({
      registry: sessionHost(this.homey.app).sessions,
      scheduler: this.scheduler(),
      createSession: s => this.createSession(s),
      onEvent: event => this.handleSessionEvent(event),
      onEventError: (error, event) =>
        this.error(
          `Handling the session's ${event.type} event failed:`,
          describeError(error)
        ),
    });
    await this.lease.acquire(settings);
    this.keptToSession();
    this.startDiagnostics();

    this.restoreMeter();

    await this.setCapabilityOptions(
      'target_power',
      targetPowerOptions(settings)
    );

    // Never leave the setpoint null: a null reads as 0 anyway once a mode
    // switch coerces it, so make that visible in the UI from the start.
    if (this.getCapabilityValue('target_power') === null) {
      await this.setCapabilityValue('target_power', 0);
    }

    // 0.2.1: aecc_* ids become battery_*; must run before the optional set
    // below is read, or a renamed optional id would be missed.
    await migrateRenamedCapabilities(
      this,
      RENAMED_CAPABILITIES,
      (message, error) => this.error(message, describeError(error))
    );
    await this.dropRemovedCapabilities();
    await this.addNewCapabilities();
    await this.updateModeOptions();

    this.currentOptionalCapabilities = new Set(
      this.getCapabilities().filter(id => OPTIONAL_CAPABILITY_IDS.includes(id))
    );

    this.registerMultipleCapabilityListener(
      ['target_power', 'target_power_mode'],
      (values: Record<string, unknown>) => this.handleEmsCapabilities(values),
      500
    );

    this.registerCapabilityListener(
      'battery_min_soc',
      async (value: unknown) => {
        this.assertLimits(Number(value), this.session.snapshot.maxSoc);
        const ok = await this.session.setMinSoc(Number(value));
        await this.assertWriteOk(ok, {
          en: 'The battery did not confirm the new discharge limit.',
          nl: 'De accu heeft de nieuwe ontlaadlimiet niet bevestigd.',
        });
        void this.runningOrderAgain();
      }
    );

    this.registerCapabilityListener(
      'battery_max_soc',
      async (value: unknown) => {
        this.assertLimits(this.session.snapshot.minSoc, Number(value));
        const ok = await this.session.setMaxSoc(Number(value));
        await this.assertWriteOk(ok, {
          en: 'The battery did not confirm the new charge limit.',
          nl: 'De accu heeft de nieuwe laadlimiet niet bevestigd.',
        });
        void this.runningOrderAgain();
      }
    );

    this.registerCapabilityListener('button.reset_meters', async () => {
      this.meter.reset();
      await this.persistMeter();
      await this.setCapabilityValue('meter_power.charged', 0);
      await this.setCapabilityValue('meter_power.discharged', 0);
    });

    // 0.4.29: answers at once. A battery that never returns its registers
    // (the S2400) takes 20 s, and Homey gives up on a button after 10 s.
    this.registerCapabilityListener('button.diagnostics', async () => {
      this.requireDiagnosticsSession();
      this.measure().catch(error =>
        this.error('Writing diagnostics failed:', describeError(error))
      );
    });
    void this.moveBrand();
  }

  /**
   * 0.7.2: the list of brands in Homey is shorter: a brand from before moves to
   * the name beside "another brand" (`brandMoved`). The app goes by the same
   * brand before and after it, and Homey calls no onSettings for it.
   */
  private async moveBrand(): Promise<void> {
    const moved = brandMoved(this.getSettings() as RawSettings);
    if (moved === null) return;
    try {
      await this.setSettings(moved);
    } catch (error) {
      this.error('Brand of the battery not moved:', describeError(error));
    }
  }

  private requireDiagnosticsSession(): AeccSession {
    const session = this.lease.session;
    if (session === null) {
      throw new Error(
        this.homey.__({
          en: 'Not connected to the battery right now, so there is nothing to write.',
          nl: 'Er is nu geen verbinding met de accu, dus er valt niets te schrijven.',
        })
      );
    }
    return session;
  }

  // One line in the app log, in the Home Assistant integration's diagnostics
  // format, which Homey's "Send diagnostic report" then carries to us.
  // 0.5.0: the documented named read first, the register reads only
  // when it gets no answer; what it read is kept for tab Systeem.
  private async writeDiagnostics(): Promise<string> {
    const session = this.requireDiagnosticsSession();
    const settings = settingsFrom(this.getSettings() as RawSettings);
    const { controlSettings, controlRegisters } = await readDiagnosticsControl(
      {
        readList: names => session.readControlList(names),
        readRegisters: addresses => session.readControlRegisters(addresses),
      },
      () => Date.now()
    );
    this.diagnostics?.recordControlSettings(controlSettings);
    // 0.6.6: what the app had set at the moment of these settings; the
    // switches can take 20 s more, and Live may go on meanwhile.
    const mode: unknown = this.getCapabilityValue('target_power_mode');
    const targetW: unknown = this.getCapabilityValue('target_power');
    const lastWrite = session.lastWrite;
    const lastCheck = session.lastCheck;
    const switches =
      controlSettings.status === 'ok' ? await this.askSwitches(session) : null;
    const clock =
      switches?.status === 'ok' ? await this.askClock(session) : null;
    // Another address, or the app stops: the silence was not the battery's.
    if (this.lease.session !== session) {
      throw new Error(
        this.homey.__({
          en: 'The connection to the battery changed during the read. Try again.',
          nl: 'De verbinding met de accu veranderde tijdens het lezen. Probeer het opnieuw.',
        })
      );
    }
    const snapshot = session.snapshot;
    const dump = buildDiagnostics({
      homeyVersion: this.homey.version ?? null,
      appVersion: (this.homey.manifest?.version as string | undefined) ?? null,
      brand: snapshot.brand,
      host: settings.host,
      port: settings.port,
      snapshot,
      state: session.diagnosticsState,
      writeHistory: session.writeHistory,
      controlRegisters,
      controlSettings,
      controlSwitches: switches,
      lastCheck,
      support:
        supportDeskOf(this.homey.app)?.dump(
          String((this.getData() as { id?: unknown }).id ?? '')
        ) ?? null,
    });
    this.log(formatDiagnosticsLine(dump));
    // 0.6.6: this moment for the comparison on tab Systeem.
    const moment = momentFrom({
      atMs: Date.parse(controlSettings.at),
      timeZone: this.homey.clock.getTimezone(),
      appVersion: (this.homey.manifest?.version as string | undefined) ?? null,
      mode: typeof mode === 'string' ? mode : null,
      targetW: typeof targetW === 'number' ? targetW : null,
      settings: controlSettings,
      switches,
      clock,
      frame: session.diagnosticsState.lastRawFrame,
      frameAtMs: snapshot.lastGoodPollAtMs,
      lastWrite,
      lastCheck,
    });
    this.diagnostics?.recordMoment(moment, switches);
    // 0.5.0: the same dump for the export on tab Systeem.
    this.diagnostics?.recordDump(dump, [
      (this.getData() as { id?: unknown }).id,
      snapshot.identity?.serial,
    ]);
    await this.noteFirmware(switches?.fields.FirmwareVersion, 'field');
    return moment.text;
  }

  // 0.6.6: the switches (AI, meter) in a question of their own, only when
  // the battery answers such questions at all. A battery that does not know
  // them holds the only connection for 20 s: then not again for six hours.
  private switchesUnknown: SwitchRead | null = null;

  private async askSwitches(session: AeccSession): Promise<SwitchRead> {
    const before = pausedRead(this.switchesUnknown);
    if (before !== null) return before;
    const read = await readSwitches(
      names => session.readControlList(names),
      () => Date.now()
    );
    this.switchesUnknown = read.status === 'no_answer' ? read : null;
    return read;
  }

  // 0.6.9: the same for its clock: one more second, or 10 s when not known.
  private clockUnknown: SwitchRead | null = null;

  private async askClock(session: AeccSession): Promise<SwitchRead> {
    const before = pausedRead(this.clockUnknown);
    if (before !== null) return before;
    const read = await readClock(
      names => session.readControlList(names),
      () => Date.now()
    );
    this.clockUnknown = read.status === 'no_answer' ? read : null;
    return read;
  }

  // The session this device currently holds. Throws rather than handing a
  // null to the transport if something calls a control path while the
  // device is between leases.
  private get session(): AeccSession {
    return this.lease.requireSession();
  }

  private scheduler(): Scheduler {
    return {
      setTimeout: (handler, ms) => this.homey.setTimeout(handler, ms),
      clearTimeout: handle => this.homey.clearTimeout(handle as NodeJS.Timeout),
      now: () => Date.now(),
    };
  }

  // Hands this device's single TCP session slot back so something else can
  // own it, today the repair probe. Only the polling session goes away; the
  // meter, capabilities and settings are untouched. Whatever releases it must
  // pair this with applyConnectionSettings(), which acquires a fresh one:
  // between the two the device has no session, and a control command arriving
  // in that window fails honestly rather than reaching the battery.
  async releaseSession(): Promise<void> {
    // Followers first: a solar device holding a second reference would keep
    // the session polling after this release, and the repair probe would
    // then fight a live socket and report a failure that is not real.
    await this.detachPvFollowers();
    await this.lease.release();
  }

  /** 0.6.9: what the device kept of the battery, for a new session. */
  private keptToSession(): void {
    this.session.keepLimits(keptLimits(this.getStoreValue(LIMITS_STORE_KEY)));
    if (this.getStoreValue(CHOSEN_OFF_STORE_KEY) === true) {
      this.session.keepChosenOff();
    }
    const base = readBaseKept(this.getStoreValue(BASE_STORE_KEY));
    if (base !== null) this.session.keepBase(base);
    this.session.keepOrdersAgain(this.getStoreValue(AGAIN_STORE_KEY));
    if (this.getCapabilityValue('target_power_mode') === MODE_SELF_LOCAL) {
      this.session.keepSelf();
    }
  }

  private async rebindSession(settings: AeccDeviceSettings): Promise<void> {
    await this.releaseSession();
    await this.lease.acquire(settings);
    this.keptToSession();
    // After this device owns the new key, so followers join a session that
    // is already acquired and the decision to start it stays here. They are
    // handed the settings just bound rather than being left to read them
    // back: on the settings-page path Homey has not persisted them yet.
    await this.attachPvFollowers(settings);
  }

  /**
   * The solar devices that follow this battery.
   *
   * Absent PV driver, absent devices and devices that predate the follower
   * contract all resolve to an empty list rather than an error: repair and
   * a settings edit must keep working exactly as they did for the users
   * who have no PV device at all, which today is all of them.
   *
   * 0.5.0: the plug devices share the session the same way and are
   * moved along with the solar device.
   */
  private pvFollowers(): ReturnType<typeof followersAcross> {
    return followersAcross(
      driverId => this.homey.drivers.getDriver(driverId).getDevices(),
      FOLLOWER_DRIVERS,
      this.getData().id,
      (driverId, error) =>
        this.error(
          `Could not look up ${driverId} devices:`,
          describeError(error)
        )
    );
  }

  private async detachPvFollowers(): Promise<void> {
    const followers = this.pvFollowers();
    if (followers.length > 0) {
      this.log(
        `Releasing the session, detaching ${followers.length} PV device(s)`
      );
    }
    for (const follower of followers) {
      try {
        await follower.detachFromBattery();
      } catch (error) {
        this.error('A PV device failed to detach:', describeError(error));
      }
    }
  }

  private async attachPvFollowers(
    settings?: AeccDeviceSettings
  ): Promise<void> {
    const followers = this.pvFollowers();
    if (followers.length > 0 && settings !== undefined) {
      this.log(
        `Reattaching ${followers.length} PV device(s) to the battery session`
      );
    }
    for (const follower of followers) {
      try {
        await follower.attachToBattery(settings);
      } catch (error) {
        this.error('A PV device failed to reattach:', describeError(error));
      }
    }
  }

  // onRepair writes the new address with setSettings, which the SDK
  // explicitly does not route through onSettings, so the repair path has to
  // swap the session itself or it keeps polling the old address.
  async applyConnectionSettings(host: string, port: number): Promise<void> {
    const settings = settingsFrom(this.getSettings() as RawSettings);
    await this.rebindSession({ ...settings, host, port });
  }

  async onSettings({
    newSettings,
    changedKeys,
  }: OnSettingsEvent): Promise<string | void> {
    const settings = settingsFrom(newSettings);

    if (changedKeys.includes('host') || changedKeys.includes('port')) {
      await this.rebindSession(settings);
    } else {
      const patch: AeccSessionUpdatableOptions = {};
      if (changedKeys.includes('poll_interval')) {
        patch.pollIntervalMs = settings.pollIntervalS * 1000;
      }
      if (changedKeys.includes('verify_interval')) {
        patch.verifyIntervalMs = settings.verifyIntervalS * 1000;
      }
      if (
        changedKeys.includes('brand') ||
        changedKeys.includes('other_brand')
      ) {
        patch.brand = settings.brand;
      }
      if (changedKeys.includes('order_base')) {
        patch.orderBase = settings.orderBase;
      }
      if (changedKeys.includes('order_again')) {
        patch.orderAgain = settings.orderAgain;
      }
      if (
        changedKeys.includes('max_charge_power') ||
        changedKeys.includes('max_discharge_power')
      ) {
        patch.limits = {
          maxChargeW: settings.maxChargePowerW,
          maxDischargeW: settings.maxDischargePowerW,
        };
      }
      if (Object.keys(patch).length > 0) {
        this.session.updateOptions(patch);
      }
    }

    if (
      changedKeys.includes('max_charge_power') ||
      changedKeys.includes('max_discharge_power')
    ) {
      await this.setCapabilityOptions(
        'target_power',
        targetPowerOptions(settings)
      );
      // 0.6.9: not awaited: the page with the settings waits for this.
      void this.runningOrderAgain();
    }

    // 0.7.1: words only (tested or not); nothing here waits for it.
    if (changedKeys.includes('brand') || changedKeys.includes('other_brand')) {
      void supportDeskOf(this.homey.app)?.brandChosen(
        String((this.getData() as { id?: unknown }).id ?? ''),
        settings.brand
      );
    }
  }

  /**
   * 0.7.2: when it was added: what this battery said before says nothing of now
   * (`lib/ems/battery-on.ts`). Only a new one: for the others nothing changes.
   */
  onAdded(): void {
    this.setStoreValue(ADDED_AT, Date.now()).catch(error =>
      this.error('When it was added is not kept:', describeError(error))
    );
  }

  /**
   * 0.7.2 [S]: the powers of a back-up in the settings of this battery ("Zet
   * goed", `lib/backup/side.ts`). Homey calls no onSettings for it, so what
   * that does is done here. No order: they count from the next one on.
   */
  async setPowers(powers: BackupPowers): Promise<void> {
    await this.setSettings({
      max_charge_power: powers.chargeW,
      max_discharge_power: powers.dischargeW,
    });
    const settings = settingsFrom(this.getSettings() as RawSettings);
    this.session.updateOptions({
      limits: {
        maxChargeW: settings.maxChargePowerW,
        maxDischargeW: settings.maxDischargePowerW,
      },
    });
    await this.setCapabilityOptions(
      'target_power',
      targetPowerOptions(settings)
    );
  }

  /**
   * 0.7.2: the last order of a removed battery, while it is under way. Athom's
   * reference says that onDeleted belongs to a removal and onUninit to the end
   * of a device, not in which order they come, nor that Homey waits for the
   * first. An end that came too early cut that order off, and the battery went
   * on charging with nobody to end it. Null at a stop or an update of the app:
   * then this device ends at once, as always.
   */
  private removing: Promise<void> | null = null;

  async onUninit(): Promise<void> {
    await this.removing;
    await this.teardown();
  }

  async onDeleted(): Promise<void> {
    // 0.6.9: first: it needs the session.
    this.removing = this.handBackRemoved();
    await this.removing;
    // Followers first, and deliberately without a reattach: nothing will
    // point at this battery again. Without this they keep a reference on a
    // session for a device that no longer exists, which keeps it polling
    // until the next app restart, and in the window before a staggered
    // start has fired it leaves them attached to a session nobody ever
    // starts: connected-looking, never updating, and silent.
    await this.detachPvFollowers();
    this.diagnostics?.remove();
    await this.teardown();
  }

  /**
   * 0.6.9: removed while the app still owes this battery something: else it
   * goes on charging with nobody to end it. One order for self-consumption,
   * REMOVED_MS at most. Not at an update or a stop of the app (onUninit): then
   * the app goes on with it after the start.
   */
  private async handBackRemoved(): Promise<void> {
    const host = steerHost(this.homey.app);
    if (host === null) return;
    const settings = settingsFrom(this.getSettings() as RawSettings);
    // 0.7.2: this device ended already: a connection for this one order.
    const sessionNow = async (): Promise<AeccSession> => {
      if (!this.lease.held) {
        await this.lease.acquire(settings);
        this.keptToSession();
      }
      return this.session;
    };
    const tile = (id: string): unknown => this.getCapabilityValue(id);
    const done = host.batteryRemoved(
      {
        id: String((this.getData() as { id?: unknown }).id ?? ''),
        mode: () => {
          const v = tile('target_power_mode');
          // 0.7.2: as the steering reads an empty tile, or an order without
          // an answer would not be found back.
          return typeof v === 'string' ? v : TILE_UNKNOWN;
        },
        targetPower: () => {
          const v = Number(tile('target_power'));
          return Number.isFinite(v) ? v : null;
        },
        // Not through applyLiveCommand: Homey takes no tile any more.
        apply: async cmd => {
          const t0 = Date.now();
          const ok =
            cmd.kind === 'self' &&
            (await (
              await sessionNow()
            ).setWorkMode(
              cmd.mode === 'self'
                ? 'self_consumption_local'
                : 'self_consumption'
            ));
          return { ok, ms: Date.now() - t0 };
        },
      },
      this.lease.key || registryKeyFor(settings.host, settings.port)
    );
    let timer: NodeJS.Timeout | null = null;
    const late = new Promise<void>(resolve => {
      timer = this.homey.setTimeout(() => resolve(), REMOVED_MS);
    });
    try {
      await Promise.race([done, late]);
    } catch (error) {
      this.error('Hand back at removal failed:', describeError(error));
    } finally {
      if (timer !== null) this.homey.clearTimeout(timer);
    }
  }

  // --- AeccFlowDevice -----------------------------------------------------

  async setChargePower(watts: number): Promise<void> {
    const ok = await this.session.setTargetPower(Math.abs(watts));
    await this.assertWriteOk(ok, {
      en: 'The battery did not confirm the charge command.',
      nl: 'De accu heeft de laadopdracht niet bevestigd.',
    });
  }

  async setDischargePower(watts: number): Promise<void> {
    const ok = await this.session.setTargetPower(-Math.abs(watts));
    await this.assertWriteOk(ok, {
      en: 'The battery did not confirm the discharge command.',
      nl: 'De accu heeft de ontlaadopdracht niet bevestigd.',
    });
  }

  async stopBattery(): Promise<void> {
    const ok = await this.session.setTargetPower(0);
    await this.assertWriteOk(ok, {
      en: 'The battery did not confirm the stop command.',
      nl: 'De accu heeft de stopopdracht niet bevestigd.',
    });
  }

  async setSocLimits(minSoc: number, maxSoc: number): Promise<void> {
    this.assertLimits(minSoc, maxSoc);
    const [minOk, maxOk] = await Promise.all([
      this.session.setMinSoc(minSoc),
      this.session.setMaxSoc(maxSoc),
    ]);
    await this.assertWriteOk(minOk && maxOk, {
      en: 'The battery did not confirm the new charge/discharge limits.',
      nl: 'De accu heeft de nieuwe laad-/ontlaadlimieten niet bevestigd.',
    });
    void this.runningOrderAgain();
  }

  // 0.6.9: equal limits leave the battery nothing to do.
  private assertLimits(minSoc: number, maxSoc: number): void {
    if (minSoc < maxSoc) return;
    throw new Error(this.homey.__(limitsText(minSoc, maxSoc)));
  }

  /**
   * 0.6.9: after a change of a limit or of the highest power: a charge or
   * discharge that runs still has the old one in it (measured by an owner:
   * the battery keeps to that), so it is sent once more.
   */
  private async runningOrderAgain(): Promise<void> {
    try {
      const running = (): number =>
        this.getCapabilityValue('target_power_mode') === MODE_HOMEY
          ? Number(this.getCapabilityValue('target_power')) || 0
          : 0;
      const watts = running();
      if (watts === 0 || !(await this.session.orderOutdated(watts))) return;
      // Something else was ordered meanwhile: that has the new limits. The
      // tile can be behind: Homey may still be writing it.
      await this.following;
      if (running() !== watts || this.session.writing) return;
      await this.session.setTargetPower(watts);
    } catch (error) {
      this.error('Running order not sent again:', describeError(error));
    }
  }

  // 0.6.9: what the tile shows, once more. The session's own last power is
  // no longer used: that could be a charge of hours before, and 0 after a
  // start of the app.
  async reapplySetpoint(): Promise<void> {
    const mode: unknown = this.getCapabilityValue('target_power_mode');
    const ok = await this.sendOrder(
      planEmsCommand({
        changed: { target_power_mode: mode },
        currentMode: mode,
        currentTargetPower: this.getCapabilityValue('target_power'),
      })
    );
    await this.assertWriteOk(ok, {
      en: 'The battery did not confirm the command.',
      nl: 'De accu heeft de opdracht niet bevestigd.',
    });
  }

  // 0.6.6: a second press or card while one reads gets the same answer: one
  // question at a time to the battery.
  private measuring: Promise<string> | null = null;

  private measure(): Promise<string> {
    this.measuring ??= this.writeDiagnostics().finally(() => {
      this.measuring = null;
    });
    return this.measuring;
  }

  /**
   * 0.6.6: the flow card. Homey gives up on a card after 10 s, and a battery
   * that does not know the switches takes 20 s: then the card says where the
   * result will be, and the read goes on.
   */
  async measureSettings(): Promise<string> {
    let timer: NodeJS.Timeout | null = null;
    const later = new Promise<string>(resolve => {
      timer = this.homey.setTimeout(
        () =>
          resolve(
            this.homey.__({
              en: 'Still reading. The result will be in the app settings, under Help, System.',
              nl: 'Nog aan het lezen. De uitkomst komt in de instellingen van de app, bij Hulp, Systeem.',
            })
          ),
        MEASURE_CARD_MS
      );
    });
    try {
      return await Promise.race([this.measure(), later]);
    } finally {
      if (timer !== null) this.homey.clearTimeout(timer);
    }
  }

  isFresh(seconds: number): boolean {
    if (this.lastGoodPollAtMs === null) return false;
    return Date.now() - this.lastGoodPollAtMs <= seconds * 1000;
  }

  // --- setup helpers --------------------------------------------------------

  private createSession(settings: AeccDeviceSettings): AeccSession {
    return new AeccSession(
      sessionOptionsFrom(settings, this.scheduler(), {
        log: (...args) => this.log(...args),
        error: (...args) => this.error(...args),
      })
    );
  }

  private restoreMeter(): void {
    const stored = this.getStoreValue(
      'energyMeter'
    ) as EnergyIntegratorState | null;
    // Never restore lastSampleAtMs: EnergyIntegratorState never carries it,
    // so a restart cannot integrate energy across its own downtime.
    const state: EnergyIntegratorState = stored ?? {
      chargedKwh:
        (this.getCapabilityValue('meter_power.charged') as number | null) ?? 0,
      dischargedKwh:
        (this.getCapabilityValue('meter_power.discharged') as number | null) ??
        0,
    };
    this.meter = new EnergyIntegrator(state);
    this.lastPersistedChargedKwh = state.chargedKwh;
    this.lastPersistedDischargedKwh = state.dischargedKwh;
    this.lastPersistedAtMs = Date.now();
  }

  // No meter save here: it cannot succeed on either path that gets here. On
  // delete Homey has already removed the device, so the store write fails
  // with "Not Found". On shutdown the SDK destroys its message channel before
  // calling onUninit, so every write fails with "app instance has been
  // destroyed". The meter is saved while running instead, by
  // maybePersistMeter and on unavailable.
  //
  // The SDK calls onUninit after onDeleted, and the lease blanks its own key,
  // so the second release is a no-op rather than dropping the refcount of a
  // session another device is still using.
  private async teardown(): Promise<void> {
    this.diagnostics?.stop();
    await this.lease.release();
  }

  // Read-only: forwards frames to the field inventory and reads the control
  // registers on a timer through the current session's queue. Never writes
  // to the battery; a failure here never stops the device.
  private startDiagnostics(): void {
    const host = diagHost(this.homey.app);
    if (host === null) return;
    try {
      const data = this.getData() as { id?: unknown };
      const key = deviceDiagKey(String(data.id ?? this.getName()));
      this.diagnostics = new BatteryDiagnostics({
        store: host.diag,
        key,
        // 0.5.0: tab Systeem shows this name; without the serial a
        // battery added from discovery before 0.5.0 carries in its name.
        name: () => this.nameWithoutSerial(),
        scheduler: this.scheduler(),
        session: () => this.lease.session,
        loadBaseline: () =>
          (this.getStoreValue('registerWatchBaseline') as
            RegisterWatchBaseline | null | undefined) ?? null,
        saveBaseline: baseline =>
          this.setStoreValue('registerWatchBaseline', baseline),
        log: (...args) => this.log('[diag]', ...args),
        error: (...args) => this.error('[diag]', ...args),
        onChanges: changes =>
          recorderHost(this.homey.app)?.recordRegisterChanges(key, changes),
        // 0.5.2: the battery's schedules into the database (read only).
        controlWatch: {
          session: () => this.lease.session,
          database: () => recorderHost(this.homey.app)?.storageHandle() ?? null,
          timeZone: () => this.homey.clock.getTimezone(),
          // 0.6.1: hourly only on Sunpura AI (control-watch.ts).
          tile: () => {
            const v: unknown = this.getCapabilityValue('target_power_mode');
            return typeof v === 'string' ? v : null;
          },
          // Live sets the tile itself: then hourly, and no "AI switch".
          liveSteers: () => this.liveSteers(),
        },
      });
      this.diagnostics.start();
    } catch (error) {
      this.diagnostics = null;
      this.error('Could not start diagnostics:', describeError(error));
    }
  }

  // 0.2.8: a third mode (self-consumption without AI) and new titles. Done
  // here rather than by re-pairing, which would give the device a new id and
  // break the EMS scripts and flows that point at it. Never throws: a device
  // that keeps the old two values still works as before.
  private async updateModeOptions(): Promise<void> {
    try {
      let current: unknown = null;
      try {
        current = this.getCapabilityOptions('target_power_mode');
      } catch {
        current = null;
      }
      if (!modeOptionsNeedUpdate(current)) return;
      await this.setCapabilityOptions('target_power_mode', {
        values: TARGET_POWER_MODE_VALUES.map(v => ({
          id: v.id,
          title: { ...v.title },
        })),
      });
      this.log('target_power_mode options updated (0.2.8: three modes)');
    } catch (error) {
      this.error('Could not update the mode options:', describeError(error));
    }
  }

  // --- EMS capability listener ---------------------------------------------

  private async handleEmsCapabilities(
    capabilityValues: Record<string, unknown>
  ): Promise<void> {
    const command = planEmsCommand({
      changed: capabilityValues,
      currentMode: this.getCapabilityValue('target_power_mode'),
      currentTargetPower: this.getCapabilityValue('target_power'),
    });

    if (command.kind === 'none') return;

    if (command.kind === 'self_consumption') {
      // Clears register 3003: without this the firmware keeps running the
      // previous manual setpoint instead of handing control back to the AI.
      const ok = await this.session.setWorkMode('self_consumption');
      await this.assertWriteOk(ok, {
        en: 'Could not switch to self-consumption mode.',
        nl: 'Overschakelen naar zelfconsumptie is mislukt.',
      });
      return;
    }

    if (command.kind === 'self_consumption_local') {
      // Same clearing of 3003, with the AI off (3021 = 0) and the meter
      // feedback on (3022 = 1): the battery's own meter-based control.
      const ok = await this.session.setWorkMode('self_consumption_local');
      await this.assertWriteOk(ok, {
        en: 'Could not switch to self-consumption without AI.',
        nl: 'Overschakelen naar zelfconsumptie zonder AI is mislukt.',
      });
      return;
    }

    // setTargetPower's payload already includes the full custom-mode register
    // set plus the setpoint in one write, so this call both takes control and
    // applies it. Without it the device stays idle until the next command.
    // 0.6.9: under Homey control the tile follows once the battery confirmed
    // (followOrder), not before: an order that got lost stood on it all the
    // same. On its way there the power is written first, as always: on
    // self-consumption it says nothing about the battery.
    if (this.getCapabilityValue('target_power_mode') !== MODE_HOMEY) {
      await this.setTile('target_power', command.watts);
    }
    const ok = await this.session.setTargetPower(command.watts);
    await this.assertWriteOk(ok, {
      en: 'Could not apply the target power to the battery.',
      nl: 'De accu heeft het doelvermogen niet bevestigd.',
    });
  }

  private sendOrder(command: EmsCommand): Promise<boolean> {
    switch (command.kind) {
      case 'none':
        return Promise.resolve(true);
      case 'self_consumption':
      case 'self_consumption_local':
        return this.session.setWorkMode(command.kind);
      case 'target_power':
        return this.session.setTargetPower(command.watts);
    }
  }

  // The writes of followOrder, one after the other.
  private following: Promise<void> = Promise.resolve();

  /**
   * 0.6.9: the tile follows every order the battery confirmed, whoever gave
   * it: the flow cards too, and one of which the answer came after Homey had
   * given up (10 s). On self-consumption the power stays: Homey keeps it for
   * the next time the tile goes to Homey control.
   */
  private followOrder(order: ConfirmedOrder): Promise<void> {
    const mode =
      order.mode === 'custom'
        ? MODE_HOMEY
        : order.mode === 'self_consumption'
          ? MODE_SELF_AI
          : MODE_SELF_LOCAL;
    const step = this.following.then(async () => {
      if (order.mode === 'custom') {
        await this.setTile('target_power', order.watts);
      }
      await this.setTile('target_power_mode', mode);
    });
    this.following = step.catch(() => undefined);
    return step;
  }

  private async setTile(id: string, value: string | number): Promise<void> {
    if (this.getCapabilityValue(id) !== value) {
      await this.setCapabilityValue(id, value);
    }
  }

  /**
   * 0.4.0: the app's own EMS steers through here, by the same command
   * path as the slider and the mode picker (a capability value set by the
   * device itself does not run its listener). Never throws: the answer says
   * whether the battery confirmed. 0.6.7: without an error when it simply did
   * not; `live.ts` says that in the language of Homey.
   *
   * 0.4.27: the tile follows only after the battery confirmed. The steering
   * reads the tile to know where the battery stands: a tile that ran ahead
   * of a lost write was never corrected, and the write never done again.
   */
  async applyLiveCommand(
    cmd: LiveCommand
  ): Promise<{ ok: boolean; ms: number; error?: string }> {
    const t0 = Date.now();
    // Not when the battery confirmed a newer order while Homey wrote the tile
    // of this one: the tile is of that one by then.
    let mine: Promise<void> | null = null;
    const tile = async (id: string, value: string | number): Promise<void> => {
      if (this.following === mine) await this.setTile(id, value);
    };
    try {
      let ok: boolean;
      if (cmd.kind === 'self') {
        ok = await this.session.setWorkMode(
          cmd.mode === 'self' ? 'self_consumption_local' : 'self_consumption'
        );
        await (mine = this.following);
        if (ok) {
          await tile('target_power_mode', cmd.mode);
          await tile('target_power', 0);
        }
      } else {
        // The full custom-mode register set plus the setpoint in one write.
        ok = await this.session.setTargetPower(cmd.watts);
        await (mine = this.following);
        if (ok) {
          await tile('target_power', cmd.watts);
          await tile('target_power_mode', 'homey');
        }
      }
      return { ok, ms: Date.now() - t0 };
    } catch (error) {
      return { ok: false, ms: Date.now() - t0, error: describeError(error) };
    }
  }

  /**
   * 0.6.7: whether the battery holds the last command, when that was written
   * at or after `sinceMs`: read back from it (`CommandCheck`), else null.
   */
  commandHolds(sinceMs: number): boolean | null {
    return this.session.holdsSince(sinceMs);
  }

  /** 0.6.9: the battery says that its own control is off (control-off.ts). */
  controlOff(): boolean {
    return this.lease.session?.controlOff === true;
  }

  /**
   * 0.6.9: the battery came back with its own control off, and this order may
   * be sent to it again now.
   */
  orderLost(cmd: LiveCommand): boolean {
    const session = this.lease.session;
    if (session?.orderLost !== true) return false;
    const t = session.snapshot.telemetry;
    return t !== null && mayOrderAgain(cmd, t.socPct, t.measurePowerW);
  }

  /**
   * 0.6.9: the last order for mode or power, whoever gave it, got no answer:
   * the battery may do something else than its tile says.
   */
  orderUnanswered(): boolean {
    return this.lease.session?.lastCheck?.answered === false;
  }

  private async assertWriteOk(
    ok: boolean,
    message: { en: string; nl: string }
  ): Promise<void> {
    if (ok) return;
    throw new Error(this.homey.__(message));
  }

  // --- session events -------------------------------------------------------

  private async handleSessionEvent(event: SessionEvent): Promise<void> {
    switch (event.type) {
      case 'snapshot':
        await this.handleSnapshotEvent(event.snapshot);
        return;
      case 'available':
        await this.setAvailable();
        return;
      case 'unavailable':
        await this.handleUnavailableEvent(event.silentMs);
        return;
      case 'order':
        await this.followOrder(event.order);
        return;
      case 'limits':
        await this.keepLimits(event.limits);
        return;
      case 'chosenOff':
        await this.setStoreValue(CHOSEN_OFF_STORE_KEY, event.chosen);
        return;
      case 'base':
        await this.handleBaseEvent(event);
        return;
      case 'ordersAgain':
        await this.setStoreValue(AGAIN_STORE_KEY, event.atMs);
        return;
      case 'controlNote':
        // Into the events (Help, System, export): the log of an installed app
        // cannot be read.
        recorderHost(this.homey.app)?.noteEvent(
          'battery_control',
          noteText(event.note),
          { device: this.diagKey(), ...event.note }
        );
        return;
      case 'write':
        await this.handleWriteEvent(event);
        return;
      case 'drift':
        await this.handleDriftEvent(event);
        return;
      case 'check':
        await this.handleCheckEvent(event.check);
        return;
    }
  }

  private async handleSnapshotEvent(snapshot: SessionSnapshot): Promise<void> {
    // First, and never throwing: which fields the battery sends.
    this.diagnostics?.observeFrame(
      this.lease.session?.diagnosticsState.lastRawFrame ?? null
    );
    // 0.5.6: the serial rule's counters to tab Systeem (read-only).
    this.diagnostics?.observeSerialEcho(this.lease.session?.serialEcho ?? null);
    this.diagnostics?.observeOwnStale(snapshot.ownStale ?? null);

    // Optional capabilities must exist before anything writes to them. A
    // write to a missing capability throws and aborts the rest of this
    // handler, so the capability would never be added and every later poll
    // would fail the same way.
    if (snapshot.telemetry) {
      await this.syncOptionalCapabilities(
        snapshot.telemetry,
        snapshot.identity ?? {}
      );
    }

    this.lastGoodPollAtMs = snapshot.lastGoodPollAtMs;
    // The session says `available` only after it said `unavailable`: Homey may
    // still call the device unavailable from before a restart of the app.
    if (
      snapshot.available &&
      snapshot.lastGoodPollAtMs !== null &&
      !this.getAvailable()
    ) {
      await this.setAvailable();
    }

    // Absent readings are null, never 0: skip the sample rather than
    // integrating a fabricated zero-power period.
    if (snapshot.telemetry && snapshot.telemetry.measurePowerW !== null) {
      const nowMs = snapshot.lastGoodPollAtMs ?? Date.now();
      this.meter.sample(nowMs, snapshot.telemetry.measurePowerW);
    }
    this.meter.followPoll(this.lease.session?.pollEveryMs);

    for (const update of mapSnapshot(
      snapshot,
      this.meter,
      this.homey.clock.getTimezone()
    )) {
      // Skip unknown ids rather than throwing: one unexpected capability
      // must not take down the whole snapshot path.
      if (!this.hasCapability(update.id)) continue;
      await this.setCapabilityValue(update.id, update.value);
    }

    if (snapshot.identity) {
      await this.syncIdentitySettings(snapshot.identity);
      await this.noteFirmware(snapshot.identity.firmware, 'identity');
    }

    await this.maybePersistMeter(snapshot.lastPollAtMs ?? Date.now());
  }

  private nameWithoutSerial(): string {
    return diagDisplayName(
      this.getName(),
      [
        String((this.getData() as { id?: unknown }).id ?? ''),
        this.lease.session?.snapshot.identity?.serial,
      ],
      this.homey.__({ en: 'Battery', nl: 'Accu' })
    );
  }

  // 0.6.7: one message when the battery has other firmware than before
  // (firmware-watch.ts). Never throws: `message` itself does not.
  private async noteFirmware(
    version: unknown,
    source: FirmwareSource
  ): Promise<void> {
    const change = this.diagnostics?.observeFirmware(version, source) ?? null;
    if (change === null) return;
    this.log(`firmware of the battery: ${change.from} -> ${change.to}`);
    // With more than one battery the message says which; never its serial.
    const name =
      this.driver.getDevices().length > 1 ? this.nameWithoutSerial() : null;
    await messageHost(this.homey.app)?.deviceMessage(
      'start',
      this.homey.__({
        en: firmwareText(change, 'en', name),
        nl: firmwareText(change, 'nl', name),
      })
    );
  }

  // The settings page carries read-only serial, firmware and model labels
  // that pairing cannot fill: discovery never probes identity and the serial
  // only reaches the store. Programmatic setSettings does not re-enter
  // onSettings, so writing them back here cannot loop.
  private async syncIdentitySettings(identity: DeviceIdentity): Promise<void> {
    const current = this.getSettings() as RawSettings;
    const patch: RawSettings = {};
    if (identity.serial !== undefined && current.serial !== identity.serial) {
      patch.serial = identity.serial;
      // 0.6.9: another battery at the address: the kept limits are not its.
      if (typeof current.serial === 'string' && current.serial !== '') {
        const known = this.lease.session?.dropKeptLimits();
        await this.setStoreValue(LIMITS_STORE_KEY, known ?? null);
      }
    }
    if (
      identity.firmware !== undefined &&
      current.firmware !== identity.firmware
    ) {
      patch.firmware = identity.firmware;
    }
    if (identity.model !== undefined && current.model !== identity.model) {
      patch.model = identity.model;
    }
    if (Object.keys(patch).length === 0) return;
    await this.setSettings(patch);
  }

  // 0.6.9: for the next start of the app (keepLimits in session.ts).
  private async keepLimits(limits: SocLimits): Promise<void> {
    const before = keptLimits(this.getStoreValue(LIMITS_STORE_KEY));
    const now: SocLimits = {
      minSoc: limits.minSoc ?? before.minSoc,
      maxSoc: limits.maxSoc ?? before.maxSoc,
    };
    if (now.minSoc === before.minSoc && now.maxSoc === before.maxSoc) return;
    await this.setStoreValue(LIMITS_STORE_KEY, now);
  }

  private async handleUnavailableEvent(silentMs: number): Promise<void> {
    await this.persistMeter();

    const settings = settingsFrom(this.getSettings() as RawSettings);
    // 0.6.9: never one since the start: since then, not "0 seconds".
    const seconds =
      this.lastGoodPollAtMs === null
        ? Math.round(silentMs / 1000)
        : Math.max(0, Math.round((Date.now() - this.lastGoodPollAtMs) / 1000));
    await triggerReadingsBecameStale(this.homey, this, { seconds });

    await this.setUnavailable(
      this.homey.__({
        en: `Cannot reach the battery at ${settings.host}:${settings.port}. First check whether the battery has power and is on the wifi, and whether your router still shows it at this address (after a restart it can get another one). If that is right: the battery accepts only one local connection at a time, so no other app, Home Assistant integration or other Homey may be connected to it.`,
        nl: `Kan de accu op ${settings.host}:${settings.port} niet bereiken. Kijk eerst of de accu stroom heeft en op de wifi zit, en of je router hem nog op dit adres toont (na een herstart kan dat een ander adres zijn). Klopt dat, kijk dan of er een andere app, Home Assistant-integratie of andere Homey mee verbonden is. De accu staat maar één lokale verbinding tegelijk toe.`,
      })
    );
  }

  /** How this battery is called in the records; never its serial. */
  private diagKey(): string {
    const { id } = this.getData() as { id?: unknown };
    return deviceDiagKey(String(id ?? this.getName()));
  }

  private async handleWriteEvent(
    event: Extract<SessionEvent, { type: 'write' }>
  ): Promise<void> {
    // 0.2.8: every write with its timing, in the app log and the database
    // (event `write`), so a slow reply can be told apart from a lost one.
    // 0.6.7: an answer in which nothing could be compared is no "ok".
    const verified = verifiedOf(event.verify);
    this.log(
      `control write ${event.ok ? 'ok' : 'failed'}: ${event.operation}${event.again === undefined ? '' : `, again (${event.again})`} in ${event.writeMs} ms (waited ${event.waitMs} ms, ${event.attempts} attempt(s))`
    );
    try {
      recorderHost(this.homey.app)?.recordControlWrite(this.diagKey(), {
        operation: event.operation,
        ok: event.ok,
        attempts: event.attempts,
        waitMs: event.waitMs,
        writeMs: event.writeMs,
        verified,
        ...(event.again === undefined ? {} : { again: event.again }),
      });
    } catch (error) {
      this.error('Could not record the write:', describeError(error));
    }
    // 0.7.1: of an order that went out again the first one was confirmed.
    if (!event.ok && event.again === undefined) {
      // Logged as well as triggered: a flow card only helps users who already
      // built a flow, and a bug report needs the failure in the app log.
      this.error(
        `control write failed: ${event.operation} after ${event.attempts} attempts`
      );
      await triggerControlWriteFailed(this.homey, this, {
        operation: event.operation,
        attempts: event.attempts,
      });
    }
  }

  private async handleDriftEvent(
    event: Extract<SessionEvent, { type: 'drift' }>
  ): Promise<void> {
    this.log(
      `drift corrected: expected ${event.expectedPowerW}W, found ${event.foundPowerW}W`
    );
    await triggerControlDriftCorrected(this.homey, this, {
      expected: event.expectedPowerW,
      found: event.foundPowerW,
    });
  }

  // 0.6.7: whether the last command is in the battery, for tab Systeem; a
  // message when it was not, twice in a row, while Live steers.
  private async handleCheckEvent(check: CommandCheck): Promise<void> {
    const told = this.diagnostics?.observeCommand(check, this.liveSteers());
    if (!told) return;
    this.log(
      `the battery holds something else than asked (${check.operation}): ${told.differs.map(d => d.register).join(', ')}`
    );
    const zone = this.homey.clock.getTimezone();
    const hm = (ms: number): string =>
      localTimestamp(Math.floor(ms / 1000), zone).slice(11, 16);
    const text = (lang: TextLang): string =>
      check.calm === true
        ? selfDiffersText(hm(Date.now()), told.differs, lang)
        : commandDiffersText(
            hm(Date.now()),
            hm(check.atMs),
            told.differs,
            lang,
            { again: told.again?.times ?? 0 }
          );
    await messageHost(this.homey.app)?.deviceMessage(
      'problem',
      this.homey.__({ en: text('en'), nl: text('nl') })
    );
  }

  // 0.7.1: an own order that was only followed with the other 3020, or with
  // neither (order-base.ts). Told when the app goes on with the other one:
  // at most twice per firmware. Kept first: that may not hang on a message.
  private async handleBaseEvent(
    event: Extract<SessionEvent, { type: 'base' }>
  ): Promise<void> {
    const { said, kept, watts } = event;
    await this.setStoreValue(BASE_STORE_KEY, kept);
    if (said === null || said === 'reset') {
      if (kept.triedMs === null) this.diagnostics?.observeBase(null);
      return;
    }
    this.diagnostics?.observeBase({ said, choice: kept.choice });
    this.log(`3020 with an own order, chosen ${kept.choice}: ${said}`);
    if (said !== 'day' && said !== 'stays') return;
    const hm = localTimestamp(
      Math.floor(Date.now() / 1000),
      this.homey.clock.getTimezone()
    ).slice(11, 16);
    const name =
      this.driver.getDevices().length > 1 ? this.nameWithoutSerial() : null;
    const text = (lang: TextLang): string =>
      baseText(hm, said, watts, kept.choice, lang, name);
    await messageHost(this.homey.app)?.deviceMessage(
      'problem',
      this.homey.__({ en: text('en'), nl: text('nl') })
    );
  }

  private liveSteers(): boolean {
    return readEmsMode(this.homey.settings.get(EMS_MODE_KEY)) === 'live';
  }

  // Runs on every boot, which costs a hasCapability lookup per id once the
  // sweep has nothing left to do. Kept for exactly that reason: a device
  // that was offline during the upgrade still gets cleaned up whenever it
  // comes back.
  private async dropRemovedCapabilities(): Promise<void> {
    for (const id of REMOVED_CAPABILITY_IDS) {
      if (!this.hasCapability(id)) continue;
      try {
        await this.removeCapability(id);
      } catch (error) {
        this.error(`Could not remove the retired capability ${id}`, error);
      }
    }
  }

  private async addNewCapabilities(): Promise<void> {
    for (const id of ADDED_CAPABILITY_IDS) {
      if (this.hasCapability(id)) continue;
      try {
        await this.addCapability(id);
      } catch (error) {
        this.error(`Could not add the capability ${id}`, error);
      }
    }
  }

  private async syncOptionalCapabilities(
    derived: DerivedTelemetry,
    identity: DeviceIdentity
  ): Promise<void> {
    const desired = new Set(optionalCapabilities(derived, identity));
    const toAdd = [...desired].filter(
      id => !this.currentOptionalCapabilities.has(id)
    );
    const toRemove = [...this.currentOptionalCapabilities].filter(
      id => !desired.has(id)
    );
    if (toAdd.length === 0 && toRemove.length === 0) return;

    for (const id of toAdd) await this.addCapability(id);
    for (const id of toRemove) await this.removeCapability(id);
    this.currentOptionalCapabilities = desired;
  }

  // --- energy meter persistence ----------------------------------------------

  private async maybePersistMeter(nowMs: number): Promise<void> {
    const due = shouldPersistMeter({
      currentChargedKwh: this.meter.chargedKwh,
      currentDischargedKwh: this.meter.dischargedKwh,
      lastPersistedChargedKwh: this.lastPersistedChargedKwh,
      lastPersistedDischargedKwh: this.lastPersistedDischargedKwh,
      nowMs,
      lastPersistedAtMs: this.lastPersistedAtMs,
    });
    if (due) {
      await this.persistMeter();
    }
  }

  private async persistMeter(): Promise<void> {
    const state = this.meter.serialize();
    await this.setStoreValue('energyMeter', state);
    this.lastPersistedChargedKwh = state.chargedKwh;
    this.lastPersistedDischargedKwh = state.dischargedKwh;
    this.lastPersistedAtMs = Date.now();
  }
}

module.exports = AeccDevice;
