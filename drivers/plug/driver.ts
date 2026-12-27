import Homey from 'homey';
import {
  parseBatterySelection,
  toBatteryChoices,
  type BatteryChoice,
  type BatteryDeviceLike,
} from '../pv/driver-pairing';
import { sessionHost } from '../../lib/homey/session-host';
import { registryKeyFor } from '../../lib/session-registry';
import {
  settingsFrom,
  type RawSettings,
} from '../../lib/homey/device-settings';
import type { SessionSnapshot } from '../../lib/session';
import { describeError } from '../../lib/logger';
import type { PlugAddress } from '../../lib/plug-direct/address';
import { PlugClient, type PlugReadOutcome } from '../../lib/plug-direct/client';
import { sendToPlug, type PlugSend } from '../../lib/plug-direct/http';
import {
  entryFromDiscovery,
  findBatteryAtHost,
  type DiscoveredMeterEntry,
  type PairedBatteryLike,
} from '../p1meter/driver-pairing';
import { fillText } from '../p1meter/messages';
import {
  buildDirectPairDevice,
  findPlugAddress,
  foundPlugs,
  parseDirectSelection,
  type DirectPairDevice,
  type FoundPlug,
} from './direct-pairing';
import { PLUG_TEXT, failureText, withText, type PlugText } from './messages';
import {
  PLUG_DEVICE_NAME,
  buildPlugPairDevice,
  findAddedPlug,
  findDirectPlug,
  findPlugAtBattery,
  findPlugBySerial,
  parsePlugSelection,
  plugLabel,
  plugOptions,
  type PairedPlugDeviceLike,
  type PlugLabelTexts,
  type PlugPairDevice,
} from './driver-pairing';

interface BatteryDevice extends BatteryDeviceLike {
  getSettings(): unknown;
}

/** One plug in the list of a battery. */
export interface PlugPlace {
  batteryDeviceId: string;
  devAddr: number;
  snHash: string | null;
}

/** What the pair view gets for the plugs found on the home network. */
export interface DirectListReply {
  // `key` is a hash: no address and no serial goes to the view.
  options: { key: string; label: string; disabled: boolean }[];
  message: string | null;
}

/** What the pair view gets for one battery. */
export interface PlugListReply {
  options: { devAddr: number; label: string; disabled: boolean }[];
  // A sentence for the view when there is nothing (new) to add.
  message: string | null;
}

/**
 * 0.5.0: a smart plug coupled to a battery, as its own socket
 * device, read-only (named "Smart Socket" since 0.5.1). It reads only what
 * the battery already sends in every poll, through the battery's own
 * session: no connection of its own and no extra request. Pairing never
 * contacts anything either: it reads the last frame the battery's session
 * already holds.
 *
 * 0.6.7: a plug can also be added without a battery and read directly
 * (lib/plug-direct). That is a choice of its own in the pairing, with what
 * it means for the safety of the plug. Adding one only reads.
 */
export default class PlugDriver extends Homey.Driver {
  /** The one way out to a plug, also for the devices; tests replace it. */
  readonly send: PlugSend = sendToPlug;

  async onInit(): Promise<void> {
    this.log('Plug driver initialised');
  }

  async onPair(session: Homey.Driver.PairSession): Promise<void> {
    session.setHandler('list_batteries', async (): Promise<BatteryChoice[]> =>
      toBatteryChoices(this.batteryDevices())
    );

    session.setHandler(
      'list_plugs',
      async (data: unknown): Promise<PlugListReply> => {
        const batteryId = parseBatterySelection(data);
        const battery = this.batteryDevice(batteryId);
        if (battery === null) throw new Error(this.missingBatteryMessage());

        const snapshot = this.snapshotOf(battery);
        if (snapshot?.plugs === undefined) {
          return { options: [], message: this.noDataMessage() };
        }
        const options = plugOptions(
          snapshot.plugs,
          this.pairedPlugs(),
          batteryId
        );
        // Counts only: no address, no serial.
        this.log(`Pairing: the battery reports ${options.length} plug(s)`);
        if (options.length === 0) {
          return { options: [], message: this.noPlugMessage() };
        }
        const texts = this.labelTexts();
        return {
          options: options.map(option => ({
            devAddr: option.devAddr,
            label: plugLabel(option, texts),
            disabled: option.addedAs !== null,
          })),
          message: options.every(option => option.addedAs !== null)
            ? this.allAddedMessage()
            : null,
        };
      }
    );

    // Returns the device for the view to create with Homey.createDevice,
    // as the solar driver does.
    session.setHandler(
      'plug_selected',
      async (data: unknown): Promise<PlugPairDevice> => {
        const { batteryId, devAddr } = parsePlugSelection(data);
        const battery = this.batteryDevice(batteryId);
        const choice =
          battery === null ? undefined : toBatteryChoices([battery])[0];
        if (battery === null || choice === undefined) {
          throw new Error(this.missingBatteryMessage());
        }

        const plugs = this.snapshotOf(battery)?.plugs ?? [];
        const index = plugs.findIndex(plug => plug.devAddr === devAddr);
        const plug = plugs[index];
        const existing = findAddedPlug(
          this.pairedPlugs(),
          batteryId,
          plug ?? { devAddr, snHash: null }
        );
        if (existing !== null) {
          throw new Error(this.duplicateMessage(existing));
        }

        if (plug === undefined) throw new Error(this.plugGoneMessage());

        this.log('Pairing: plug selected');
        return buildPlugPairDevice({
          battery: choice,
          plug,
          number: index + 1,
          count: plugs.length,
          batteryCount: this.batteryDevices().length,
        });
      }
    );

    this.onPairDirect(session);
  }

  private onPairDirect(session: Homey.Driver.PairSession): void {
    // Where the offered plugs answered, by the key the view got.
    const offered = new Map<string, PlugAddress>();

    session.setHandler('list_direct', async (): Promise<DirectListReply> => {
      offered.clear();
      const found = this.discoveredPlugs().filter(
        plug => this.batteryAt(plug.address.host) === null
      );
      const paired = this.pairedPlugs();
      const texts = this.labelTexts();
      const options: DirectListReply['options'] = [];
      let why: PlugText | null = null;
      const rows = await Promise.all(
        found.map(async plug => {
          const addedAs = findPlugBySerial(paired, plug.snHashes);
          // One that is in use is not asked again next to its own device.
          const outcome =
            addedAs === null ? await this.readFound(plug.address) : null;
          return { plug, addedAs, outcome };
        })
      );
      for (const { plug, addedAs, outcome } of rows) {
        if (outcome !== null && !outcome.ok) {
          this.log(`Pairing directly: a plug was found, ${outcome.detail}`);
          why = failureText(outcome.reason, outcome.status);
          continue;
        }
        if (outcome !== null && outcome.reading.powerW === null) {
          this.log('Pairing directly: a plug was found, no usable power');
          why = PLUG_TEXT.notAPlug;
          continue;
        }
        const reading = outcome === null ? null : outcome.reading;
        const [key] = reading?.snHashes ?? plug.snHashes;
        const name =
          reading === null
            ? addedAs
            : findPlugBySerial(paired, reading.snHashes);
        if (name === null) offered.set(key, plug.address);
        options.push({
          key,
          label: plugLabel(
            {
              number: options.length + 1,
              powerW: reading?.powerW ?? null,
              on: reading?.on ?? null,
              addedAs: name,
            },
            texts
          ),
          disabled: name !== null,
        });
      }
      // Counts only: no address, no serial.
      this.log(
        `Pairing directly: ${found.length} plug(s) found, ${offered.size} to add`
      );
      return { options, message: this.directListMessage(options, why) };
    });

    // Reads the plug once more and returns the device for the view to add.
    session.setHandler(
      'direct_selected',
      async (data: unknown): Promise<DirectPairDevice> => {
        const choice = parseDirectSelection(data);
        if (choice.kind === 'bad_address') {
          throw new Error(this.text(PLUG_TEXT.badAddress));
        }
        const address =
          choice.kind === 'typed'
            ? choice.address
            : choice.kind === 'found'
              ? offered.get(choice.key)
              : undefined;
        if (address === undefined) {
          throw new Error(this.text(PLUG_TEXT.noChoice));
        }
        const battery = this.batteryAt(address.host);
        if (battery !== null) {
          throw new Error(
            this.text(fillText(PLUG_TEXT.batteryAddress, { name: battery }))
          );
        }
        const outcome = await new PlugClient(this.send).read(
          address,
          choice.kind === 'found' ? choice.key : null
        );
        if (!outcome.ok) {
          this.log(`Pairing directly: not added, ${outcome.detail}`);
          throw new Error(
            this.text(failureText(outcome.reason, outcome.status))
          );
        }
        // 0.6.9: as in the settings; the device would never show a value.
        if (outcome.reading.powerW === null) {
          this.log('Pairing directly: not added, no usable power');
          throw new Error(this.text(PLUG_TEXT.notAPlug));
        }
        const existing = findPlugBySerial(
          this.pairedPlugs(),
          outcome.reading.snHashes
        );
        if (existing !== null) {
          throw new Error(
            this.text(fillText(PLUG_TEXT.duplicate, { name: existing }))
          );
        }
        this.log('Pairing directly: plug read');
        return buildDirectPairDevice(
          outcome.reading,
          address,
          choice.kind === 'typed'
        );
      }
    );
  }

  /**
   * Not compared with the announced serial yet: whether the plug writes it
   * the same way in both places was not measured.
   */
  private readFound(address: PlugAddress): Promise<PlugReadOutcome> {
    return new PlugClient(this.send).read(address, null);
  }

  private directListMessage(
    options: DirectListReply['options'],
    why: PlugText | null
  ): string | null {
    if (options.some(option => !option.disabled)) return null;
    if (why !== null) {
      return this.text(withText(PLUG_TEXT.noneUsable, 'why', why));
    }
    return this.text(
      options.length === 0 ? PLUG_TEXT.noneFound : PLUG_TEXT.allAdded
    );
  }

  /** Where the plug with this serial announces itself now, or null. */
  addressOf(snHashes: readonly string[], port: unknown): PlugAddress | null {
    return findPlugAddress(this.discoveredPlugs(), snHashes, port);
  }

  /** The name of another device that reads this plug directly, or null. */
  directUserOf(
    snHashes: readonly string[],
    except: Homey.Device
  ): string | null {
    return findDirectPlug(
      this.getDevices().filter(
        device => device !== except
      ) as unknown as PairedPlugDeviceLike[],
      snHashes
    );
  }

  /** The name of another device that reads this place of a battery, or null. */
  batteryUserOf(place: PlugPlace, except: Homey.Device): string | null {
    return findPlugAtBattery(
      this.getDevices().filter(
        device => device !== except
      ) as unknown as PairedPlugDeviceLike[],
      place.batteryDeviceId,
      place.devAddr
    );
  }

  /** The name of a paired battery at this address, or null. */
  batteryAt(host: string): string | null {
    return findBatteryAtHost(
      this.batteryDevices() as unknown as PairedBatteryLike[],
      host
    );
  }

  /**
   * Where a battery reports the plug with this serial now, or null. `old`:
   * where it was before it was read directly. By then another plug can have
   * that number, or this one another, so the old place counts only when the
   * battery reports a plug there without any serial number.
   */
  placeAtBattery(
    snHashes: readonly string[],
    old: { batteryDeviceId: string; devAddr: number | null }
  ): PlugPlace | null {
    const places = this.batteryDevices().flatMap(battery => {
      const id = toBatteryChoices([battery])[0]?.id;
      const plugs = this.snapshotOf(battery)?.plugs;
      return id === undefined || plugs === undefined
        ? []
        : plugs.map(({ devAddr, snHash }) => ({
            batteryDeviceId: id,
            devAddr,
            snHash,
          }));
    });
    return (
      places.find(
        ({ snHash }) => snHash !== null && snHashes.includes(snHash)
      ) ??
      places.find(
        place =>
          place.snHash === null &&
          place.batteryDeviceId === old.batteryDeviceId &&
          place.devAddr === old.devAddr
      ) ??
      null
    );
  }

  // The battery driver declares this discovery; it is read here without
  // declaring it again, as the P1 meter driver does.
  private discoveredPlugs(): FoundPlug[] {
    try {
      const results = this.homey.discovery
        .getStrategy('sunpura_mdns')
        .getDiscoveryResults();
      const entries: DiscoveredMeterEntry[] = [];
      for (const result of Object.values(results)) {
        if ('txt' in result) entries.push(entryFromDiscovery(result));
      }
      return foundPlugs(entries);
    } catch (error) {
      this.error(
        'Looking for plugs on the network failed:',
        describeError(error)
      );
      return [];
    }
  }

  private text(message: PlugText): string {
    return this.homey.__(message);
  }

  private batteryDevices(): BatteryDevice[] {
    return this.homey.drivers
      .getDriver('battery')
      .getDevices() as unknown as BatteryDevice[];
  }

  private batteryDevice(batteryId: string): BatteryDevice | null {
    return (
      this.batteryDevices().find(
        device => toBatteryChoices([device])[0]?.id === batteryId
      ) ?? null
    );
  }

  private pairedPlugs(): PairedPlugDeviceLike[] {
    return this.getDevices() as unknown as PairedPlugDeviceLike[];
  }

  /**
   * The last reading of the battery's session, by the same key the battery
   * device uses, without taking a reference: pairing must not start or keep
   * a session of its own. Null when no session runs for that address.
   */
  private snapshotOf(battery: BatteryDevice): SessionSnapshot | null {
    const settings = settingsFrom(battery.getSettings() as RawSettings);
    return sessionHost(this.homey.app).sessions.snapshotFor(
      registryKeyFor(settings.host, settings.port)
    );
  }

  private labelTexts(): PlugLabelTexts {
    return {
      // The product's name, the same in both languages.
      plug: PLUG_DEVICE_NAME,
      now: this.homey.__({ en: 'now', nl: 'nu' }),
      on: this.homey.__({ en: 'on', nl: 'aan' }),
      off: this.homey.__({ en: 'off', nl: 'uit' }),
      added: this.homey.__({
        en: 'already added as “{name}”',
        nl: 'al toegevoegd als “{name}”',
      }),
      lang: this.homey.__({ en: 'en', nl: 'nl' }) === 'nl' ? 'nl' : 'en',
    };
  }

  private missingBatteryMessage(): string {
    return this.homey.__({
      en: 'That battery is no longer available. Go back and pick one from the list.',
      nl: 'Die accu is niet meer beschikbaar. Ga terug en kies er een uit de lijst.',
    });
  }

  private noDataMessage(): string {
    return this.homey.__({
      en: 'The battery has not sent any data yet. Check that the battery device works, wait a minute and try again.',
      nl: 'De accu heeft nog geen gegevens gestuurd. Kijk of het accu-apparaat werkt, wacht een minuut en probeer het opnieuw.',
    });
  }

  private noPlugMessage(): string {
    return this.homey.__({
      // 0.5.2 (18-12): seen after switching the plug to 'http' and back:
      // the battery stopped passing it on until it was coupled again.
      en: "This battery reports no plug. Link the Smart Socket to the battery in the manufacturer's app, with its communication set to “tcp”. Was it set to “http” and back? Then remove it there and link it again. The app settings, under Help, System, Batteries (with Extended), show a line PlugInfoList when the battery passes the plug on. Then wait a minute and try again.",
      nl: "Deze accu meldt geen stekker. Koppel de Smart Socket in de app van de fabrikant aan de accu, met de communicatie op “tcp”. Stond hij op “http” en toen weer op “tcp”? Haal hem daar weg en koppel hem opnieuw. In de app-instellingen, bij Hulp, Systeem, Accu's (met Uitgebreid), staat een regel PlugInfoList zodra de accu de stekker doorgeeft. Wacht dan een minuut en probeer het opnieuw.",
    });
  }

  private allAddedMessage(): string {
    return this.homey.__({
      en: 'Every plug of this battery has already been added.',
      nl: 'Alle stekkers van deze accu zijn al toegevoegd.',
    });
  }

  private plugGoneMessage(): string {
    return this.homey.__({
      en: 'The battery no longer reports this plug. Go back and try again.',
      nl: 'De accu meldt deze stekker niet meer. Ga terug en probeer het opnieuw.',
    });
  }

  private duplicateMessage(existingDeviceName: string): string {
    // 0.5.0: the name is filled in here; Homey does not fill {{name}}.
    return this.homey.__({
      en: `This plug has already been added, as “${existingDeviceName}”.`,
      nl: `Deze stekker is al toegevoegd, als “${existingDeviceName}”.`,
    });
  }
}

module.exports = PlugDriver;
