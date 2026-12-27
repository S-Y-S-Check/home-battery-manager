import Homey from 'homey';
import {
  nodeFetch,
  probeP1Meter,
  type P1Address,
} from '../../lib/p1meter/client';
import {
  describeDeviceTypes,
  type PairedMeterLike,
} from '../../lib/p1meter/identify';
import {
  addressConflict,
  buildMeterPairDevice,
  entryFromDiscovery,
  listMeterDevices,
  mdnsSerialForHost,
  meterDeviceId,
  movedMeterAddress,
  parseManualPayload,
  type DiscoveredMeterEntry,
  type P1PairDevice,
  type PairedBatteryLike,
  type PairingContext,
} from './driver-pairing';
import {
  P1_TEXT,
  addressInputText,
  fillText,
  probeFailureText,
  type P1Text,
} from './messages';

/**
 * A P1 meter that shows its readings on its own web page, such as the
 * Sunpura/AECC P1 reader (SMeter). Read only: one GET every 10 s.
 */
export default class P1MeterDriver extends Homey.Driver {
  async onInit(): Promise<void> {
    this.log('P1 meter driver initialised');
  }

  async onPair(session: Homey.Driver.PairSession): Promise<void> {
    session.setHandler('list_devices', async (): Promise<P1PairDevice[]> => {
      const entries = this.discoveredEntries();
      const result = await listMeterDevices(
        entries,
        this.pairingContext(),
        address => probeP1Meter(nodeFetch, address),
        this.text(P1_TEXT.deviceName)
      );
      // Counts and device types only: no address, no serial number.
      const c = result.counts;
      this.log(
        `Pairing: ${entries.length} mDNS entries (types: ${describeDeviceTypes(entries.map(e => e.deviceType))}); ` +
          `probed ${c.probe}, skipped ${c.storage_type} battery type, ${c.plug_type} socket type, ${c.battery_host} battery address, ` +
          `${c.already_paired} already paired; found ${result.devices.length} P1 meter(s)`
      );
      // 0.7.2: shown instead of an empty list, that named no way on.
      if (result.devices.length === 0 && c.already_paired === 0) {
        throw new Error(this.text(P1_TEXT.noneFound));
      }
      return result.devices;
    });

    // The manual view creates the device itself with what this returns, as
    // the PV driver's view does.
    session.setHandler(
      'manual_connect',
      async (data: unknown): Promise<P1PairDevice> => {
        const input = parseManualPayload(data);
        if (!input.ok) {
          throw new Error(this.text(addressInputText(input.reason)));
        }
        const { address } = input;

        const mdnsSerial = mdnsSerialForHost(
          this.discoveredEntries(),
          address.host
        );
        const conflict = addressConflict(
          address,
          this.pairingContext(),
          meterDeviceId(mdnsSerial, address.host)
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

        const outcome = await probeP1Meter(nodeFetch, address);
        if (!outcome.ok) {
          this.log(`Pairing by address: no P1 meter (${outcome.reason})`);
          throw new Error(this.text(probeFailureText(outcome.reason)));
        }
        this.log('Pairing by address: P1 meter found');
        return buildMeterPairDevice(
          { address, mdnsSerial, frameSerial: outcome.frame.serial },
          this.text(P1_TEXT.deviceName)
        );
      }
    );
  }

  /** The batteries and P1 meters already paired, for the address checks. */
  pairingContext(exclude?: Homey.Device): PairingContext {
    return {
      batteries: this.batteryDevices(),
      meters: this.getDevices().filter(
        device => device !== exclude
      ) as unknown as PairedMeterLike[],
    };
  }

  /** 0.6.9: where this meter announces itself now, or null. */
  movedAddress(device: Homey.Device, failed: P1Address): P1Address | null {
    const { id } = device.getData() as { id?: unknown };
    return movedMeterAddress(
      this.discoveredEntries(),
      id,
      failed,
      this.pairingContext(device)
    );
  }

  /** 0.6.9: does this meter itself announce this address? */
  announcedAt(device: Homey.Device, host: string): boolean {
    const { id } = device.getData() as { id?: unknown };
    return mdnsSerialForHost(this.discoveredEntries(), host) === id;
  }

  text(message: P1Text, tokens?: Record<string, string>): string {
    return this.homey.__(fillText(message, tokens));
  }

  private batteryDevices(): PairedBatteryLike[] {
    try {
      return this.homey.drivers
        .getDriver('battery')
        .getDevices() as unknown as PairedBatteryLike[];
    } catch {
      return [];
    }
  }

  // The battery driver declares this discovery; it is read here without
  // declaring it again, so Homey does not tie meter devices to mDNS records.
  private discoveredEntries(): DiscoveredMeterEntry[] {
    try {
      const results = this.homey.discovery
        .getStrategy('sunpura_mdns')
        .getDiscoveryResults();
      const entries: DiscoveredMeterEntry[] = [];
      for (const result of Object.values(results)) {
        if (!('txt' in result)) continue;
        entries.push(entryFromDiscovery(result));
      }
      return entries;
    } catch (error) {
      this.error(
        'Discovery not available:',
        error instanceof Error ? error.message : String(error)
      );
      return [];
    }
  }
}

module.exports = P1MeterDriver;
