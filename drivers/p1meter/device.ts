import Homey from 'homey';
import {
  nodeFetch,
  probeP1Meter,
  type P1Address,
} from '../../lib/p1meter/client';
import {
  extraCapabilitiesToAdd,
  extraCapabilityValues,
  initialTariffState,
  nextTariff,
  nextToday,
  P1_PHASE_CAPACITY_SETTING,
  P1_TARIFF_CAPABILITY,
  P1_TODAY_STORE_KEY,
  P1WriteFilter,
  parsePhaseCapacity,
  parseTodayStart,
  type P1TariffState,
  type P1TodayStart,
} from '../../lib/p1meter/derived';
import {
  P1_READ_INTERVAL_SETTING,
  parseReadIntervalChoice,
} from '../../lib/p1meter/interval';
import { P1Poller } from '../../lib/p1meter/poller';
import {
  baselineFromStored,
  capabilityValues,
  phaseCapabilitiesToAdd,
  type P1Details,
  type P1Reading,
} from '../../lib/p1meter/reading';
import { localDate } from '../../lib/db/time';
import { describeError } from '../../lib/logger';
import { addressConflict, parseAddressInput } from './driver-pairing';
import {
  P1_TEXT,
  addressInputText,
  fillText,
  probeFailureText,
  unavailableText,
  type P1Text,
} from './messages';
import type P1MeterDriver from './driver';

interface OnSettingsEvent {
  oldSettings: Record<string, unknown>;
  newSettings: Record<string, unknown>;
  changedKeys: string[];
}

/** 0.6.9: the address was set by hand to another meter: not followed. */
const OTHER_METER_KEY = 'other_meter';

/**
 * Homey honours `excludedByDefault` in driver.compose.json from this
 * version on (Athom docs, Energy page: "available as of Homey v13.6.0").
 */
const EXCLUDED_BY_DEFAULT_SINCE = [13, 6, 0] as const;

/**
 * Whether a Homey version such as "13.5.4" is below `since`. Only the
 * numbers count ("13.6.0-rc.1" is 13.6.0); false when it cannot be read,
 * so an unknown version never gives the line.
 */
function versionBelow(version: unknown, since: readonly number[]): boolean {
  if (typeof version !== 'string') return false;
  const match = /^\s*v?(\d+)\.(\d+)(?:\.(\d+))?/.exec(version);
  if (match === null) return false;
  const parts = [Number(match[1]), Number(match[2]), Number(match[3] ?? 0)];
  for (let i = 0; i < since.length; i += 1) {
    const have = parts[i] ?? 0;
    const need = since[i] ?? 0;
    if (have !== need) return have < need;
  }
  return false;
}

/**
 * A P1 meter read from its own web page, every 1 to 30 s (setting
 * "Leesinterval"; automatic by default). It only reads: there is nothing to
 * switch or set on it. Every decision (what is a good frame, when to say
 * unavailable, how long to wait, what to add and write) is in lib/p1meter,
 * with tests; this class only connects those decisions to Homey.
 */
export default class P1MeterDevice extends Homey.Device {
  private poller: P1Poller | null = null;
  private tariff: P1TariffState = initialTariffState(null);
  private todayStart: P1TodayStart | null = null;
  private capacityA = parsePhaseCapacity(undefined);
  private readonly writes = new P1WriteFilter();
  private readonly refusedAdds = new Set<string>();

  async onInit(): Promise<void> {
    this.capacityA = parsePhaseCapacity(
      this.getSetting(P1_PHASE_CAPACITY_SETTING)
    );
    this.tariff = initialTariffState(
      this.hasCapability(P1_TARIFF_CAPABILITY)
        ? this.getCapabilityValue(P1_TARIFF_CAPABILITY)
        : null
    );
    this.todayStart = parseTodayStart(this.getStoreValue(P1_TODAY_STORE_KEY));
    const input = parseAddressInput(
      this.getSetting('host'),
      this.getSetting('port')
    );
    if (!input.ok) {
      this.error(`No valid address in the settings (${input.reason})`);
      await this.setUnavailable(this.text(addressInputText(input.reason)));
      return;
    }
    this.startPolling(input.address);
  }

  /**
   * Once, right after pairing: an older Homey counts this meter in Homey
   * Energy next to the P1 meter it most likely duplicates. One log line,
   * no notification and no warning on the device.
   */
  onAdded(): void {
    const version: unknown = this.homey.version;
    if (!versionBelow(version, EXCLUDED_BY_DEFAULT_SINCE)) return;
    this.log(
      `Homey ${String(version)} does not exclude this P1 meter from Homey Energy by itself (13.6.0 and newer do): if another meter already measures the grid, exclude this one by hand in its Energy settings, or Homey Energy counts the grid twice`
    );
  }

  async onUninit(): Promise<void> {
    this.poller?.stop();
  }

  async onDeleted(): Promise<void> {
    this.poller?.stop();
  }

  /**
   * A changed address is only accepted when a P1 meter answers there; Homey
   * shows the thrown message and keeps the old settings otherwise. The read
   * interval and the phase capacity take effect at once, but only when the
   * settings are kept (so after a good probe when the address changed too).
   */
  async onSettings({
    newSettings,
    changedKeys,
  }: OnSettingsEvent): Promise<string | void> {
    const applyOthers = (): void => {
      if (changedKeys.includes(P1_PHASE_CAPACITY_SETTING)) {
        this.capacityA = parsePhaseCapacity(
          newSettings[P1_PHASE_CAPACITY_SETTING]
        );
      }
      if (changedKeys.includes(P1_READ_INTERVAL_SETTING)) {
        this.poller?.setReadInterval(
          parseReadIntervalChoice(newSettings[P1_READ_INTERVAL_SETTING])
        );
      }
    };
    if (!changedKeys.includes('host') && !changedKeys.includes('port')) {
      applyOthers();
      return;
    }

    const input = parseAddressInput(newSettings.host, newSettings.port);
    if (!input.ok) throw new Error(this.text(addressInputText(input.reason)));

    const driver = this.driver as unknown as P1MeterDriver;
    const conflict = addressConflict(
      input.address,
      driver.pairingContext(this)
    );
    if (conflict !== null) {
      throw new Error(
        this.text(
          conflict.kind === 'battery'
            ? P1_TEXT.batteryAddress
            : P1_TEXT.duplicate,
          { name: conflict.name }
        )
      );
    }

    const outcome = await probeP1Meter(nodeFetch, input.address);
    if (!outcome.ok) {
      this.log(`Settings: no P1 meter at the new address (${outcome.reason})`);
      throw new Error(this.text(probeFailureText(outcome.reason)));
    }
    this.log('Settings: P1 meter found at the new address');

    // Another meter: its counters and tariff are not those of the old one.
    this.tariff = initialTariffState(null);
    this.todayStart = null;
    this.writes.clear();
    if (this.poller === null) {
      this.startPolling(input.address);
    } else {
      this.poller.setAddress(input.address);
    }
    // After the start: getSetting() still gives the old values here.
    applyOthers();
    // The id of this device stays that of the meter it was added with: a new
    // address of that one is not where the meter chosen here went.
    await this.setStoreValue(
      OTHER_METER_KEY,
      !driver.announcedAt(this, input.address.host)
    ).catch((error: unknown) =>
      this.error('Keeping whose address this is failed:', describeError(error))
    );
  }

  private startPolling(address: P1Address): void {
    // The counters Homey still shows: a garbage first frame after a restart
    // is then noticed instead of being written over them.
    const baseline = baselineFromStored(id =>
      this.hasCapability(id) ? this.getCapabilityValue(id) : null
    );
    this.poller = new P1Poller(
      {
        fetch: nodeFetch,
        now: () => Date.now(),
        setTimeout: (handler, ms) => this.homey.setTimeout(handler, ms),
        clearTimeout: handle =>
          this.homey.clearTimeout(handle as NodeJS.Timeout),
        onReading: (reading, details) => this.applyReading(reading, details),
        onAvailable: async () => {
          await this.setAvailable();
        },
        onUnavailable: async problem => {
          await this.setUnavailable(this.text(unavailableText(problem)));
        },
        elsewhere: failed =>
          this.getStoreValue(OTHER_METER_KEY) === true
            ? null
            : (this.driver as unknown as P1MeterDriver).movedAddress(
                this,
                failed
              ),
        // Does not call onSettings: the counters and today go on.
        onMoved: async ({ host }) => {
          await this.setSettings({ host }).catch((error: unknown) =>
            this.error('Keeping the new address failed:', describeError(error))
          );
        },
        log: message => this.log(message),
        error: (message, error) => this.error(message, describeError(error)),
      },
      address,
      baseline,
      parseReadIntervalChoice(this.getSetting(P1_READ_INTERVAL_SETTING))
    );
    this.poller.start();
  }

  private async applyReading(
    reading: P1Reading,
    details: P1Details
  ): Promise<void> {
    const nowMs = Date.now();
    const has = (capabilityId: string): boolean =>
      this.hasCapability(capabilityId);

    this.tariff = nextTariff(this.tariff, reading.counters);
    const day = localDate(
      Math.floor(nowMs / 1000),
      this.homey.clock.getTimezone()
    );
    const today = nextToday(this.todayStart, reading.counters, day);
    this.todayStart = today.start;
    if (today.changed) {
      // Once a day: the counters at midnight survive a restart that day.
      // A failed store write only costs that; the values still go out.
      await this.setStoreValue(P1_TODAY_STORE_KEY, today.start).catch(
        (error: unknown) =>
          this.error(
            'Storing the counters of today failed:',
            describeError(error)
          )
      );
    }

    // Before the values: writing to a capability the device lacks throws.
    for (const id of phaseCapabilitiesToAdd(reading, has)) {
      await this.addOnce(id, 'this phase reports power');
    }
    const extra = {
      reading,
      details,
      tariff: this.tariff.tariff,
      today,
      capacityA: this.capacityA,
    };
    for (const id of extraCapabilitiesToAdd(extra, has)) {
      await this.addOnce(id, 'the meter supplies it');
    }

    for (const { id, value } of [
      ...capabilityValues(reading),
      ...extraCapabilityValues(extra),
    ]) {
      if (!this.hasCapability(id)) continue;
      if (!this.writes.shouldWrite(id, value, nowMs)) continue;
      try {
        await this.setCapabilityValue(id, value);
      } catch (error) {
        // Written again at the next reading, not only after 10 s.
        this.writes.forget(id);
        throw error;
      }
    }
  }

  /**
   * Review 0.5.1 (DPM-2): one extra tile that Homey refuses must not stop the
   * other values; it is logged once and not tried again until a restart
   * (addCapability is expensive). Writing skips tiles the device lacks.
   */
  private async addOnce(id: string, why: string): Promise<void> {
    if (this.refusedAdds.has(id)) return;
    this.log(`Adding ${id}: ${why}`);
    try {
      await this.addCapability(id);
    } catch (error) {
      this.refusedAdds.add(id);
      this.error(
        `Adding ${id} failed; the other values go on:`,
        describeError(error)
      );
    }
  }

  private text(message: P1Text, tokens?: Record<string, string>): string {
    return this.homey.__(fillText(message, tokens));
  }
}

module.exports = P1MeterDevice;
