import Homey from 'homey';
import { AeccClient } from '../../lib/transport/client';
import {
  applyBrandSettings,
  buildManualPairDevice,
  discoveredDeviceType,
  extractSelectedDevices,
  findHostPortCollision,
  isMdnsSdResult,
  mapDiscoveryResultToPairDevice,
  parseManualConnectPayload,
  pairListWithRoles,
  pairPowers,
  pairSupport,
  parseSetBrandPayload,
  repairFreshnessWindowS,
  resolveRole,
  runConnectionProbe,
  runRepair,
  slaveNote,
  verifyDiscoveredDevices,
  NONE_FOUND,
  POWER_WRONG,
  powersWrong,
  withGivenName,
  withoutKnownMeters,
  withSupport,
  type BatteryRole,
  type DiscoveredBatteryCandidate,
  type PairListDevice,
  type SetBrandPayload,
} from './driver-pairing';
import { BATTERY_MODELS, OTHER_MODEL } from '../../lib/ems/battery-models';
import {
  listedSupport,
  supportBadge,
  supportView,
  type Support,
} from '../../lib/ems/battery-support';
import type { TextLang } from '../../lib/ems/text-lang';
import {
  nodeFetch,
  P1_DEFAULT_PORT,
  probeP1Meter,
} from '../../lib/p1meter/client';
import {
  describeDeviceTypes,
  pairedMeterSerials,
  type PairedMeterLike,
} from '../../lib/p1meter/identify';
import {
  settingsFrom,
  type RawSettings,
} from '../../lib/homey/device-settings';
import type AeccDevice from './device';

export default class AeccDriver extends Homey.Driver {
  async onInit(): Promise<void> {
    this.log('Battery driver initialised');
  }

  // Default name of a new device, in the user's language.
  private deviceLabel(): string {
    return this.homey.__({ en: 'Home battery', nl: 'Thuisaccu' });
  }

  // 0.6.7: the language the pairing speaks, as the two the app writes.
  private textLang(): TextLang {
    return this.homey.__({ en: 'en', nl: 'nl' }) === 'nl' ? 'nl' : 'en';
  }

  async onPairListDevices(): Promise<PairListDevice[]> {
    return (await this.discoveredBatteries(true)).devices;
  }

  /**
   * The discovered entries, without the ones that are positively a P1 meter
   * (see withoutKnownMeters). Logs the mDNS device types seen, never a
   * serial or an address, when asked: once per pairing.
   */
  private async discoveredBatteries(
    logTypes: boolean
  ): Promise<{ devices: PairListDevice[]; roles: Map<string, BatteryRole> }> {
    const results = this.getDiscoveryStrategy().getDiscoveryResults();
    const label = this.deviceLabel();
    const candidates: DiscoveredBatteryCandidate[] = [];
    const roles = new Map<string, BatteryRole>();
    for (const result of Object.values(results)) {
      if (!isMdnsSdResult(result)) continue;
      const device = mapDiscoveryResultToPairDevice(result, label);
      candidates.push({ device, deviceType: discoveredDeviceType(result) });
      const role = resolveRole((result.txt ?? {}) as Record<string, unknown>);
      if (role !== null) roles.set(device.data.id, role);
    }
    const { devices, hiddenAsMeter } = await withoutKnownMeters(
      candidates,
      pairedMeterSerials(this.p1MeterDevices()),
      async host =>
        (await probeP1Meter(nodeFetch, { host, port: P1_DEFAULT_PORT })).ok
    );
    if (logTypes) {
      this.log(
        `Pairing: mDNS device types seen: ${describeDeviceTypes(candidates.map(c => c.deviceType))}; ` +
          `${hiddenAsMeter} of ${candidates.length} left out as P1 meter; ` +
          `roles: ${[...roles.values()].join(', ') || 'none'}`
      );
    }
    return { devices, roles };
  }

  private p1MeterDevices(): PairedMeterLike[] {
    try {
      return this.homey.drivers
        .getDriver('p1meter')
        .getDevices() as unknown as PairedMeterLike[];
    } catch {
      return [];
    }
  }

  async onPair(session: Homey.Driver.PairSession): Promise<void> {
    const discoveryCache = new Map<string, PairListDevice>();
    let pendingDevices: PairListDevice[] = [];
    let finalDevices: PairListDevice[] | null = null;
    // Devices picked from the discovery list have not been connected to yet;
    // the manual path probes in manual_connect already.
    let pendingNeedsProbe = false;
    let typesLogged = false;
    let roles = new Map<string, BatteryRole>();
    // 0.6.7: what waits for the tick on the page accept_risk.
    let waiting: { payload: SetBrandPayload; support: Support } | null = null;
    const finish = (
      payload: SetBrandPayload,
      accepted: Support | null
    ): void => {
      finalDevices = withGivenName(
        pendingDevices,
        this.deviceLabel(),
        this.getDevices().map(d => d.getName())
      ).map(device =>
        withSupport(
          applyBrandSettings(device, payload),
          payload,
          roles,
          accepted === null
            ? null
            : {
                support: accepted,
                atMs: Date.now(),
                app:
                  (this.homey.manifest?.version as string | undefined) ?? null,
              }
        )
      );
    };

    session.setHandler('list_devices', async (): Promise<PairListDevice[]> => {
      const found = await this.discoveredBatteries(!typesLogged);
      typesLogged = true;
      roles = found.roles;
      discoveryCache.clear();
      for (const device of found.devices) {
        discoveryCache.set(device.data.id, device);
      }
      // 0.7.2: Homey shows this instead of its empty list (Athom, system view
      // "devices list"): that one named no way on.
      if (found.devices.length === 0) {
        throw new Error(this.homey.__(NONE_FOUND));
      }
      return pairListWithRoles(found.devices, roles, text =>
        this.homey.__(text)
      );
    });

    // 0.6.7: choose_brand asks this when it opens: what to know about the
    // battery just picked, or null.
    session.setHandler('pick_note', async (): Promise<string | null> => {
      const note = slaveNote(pendingDevices, roles);
      return note === null ? null : this.homey.__(note);
    });

    session.setHandler(
      'list_devices_selection',
      async (data: unknown): Promise<void> => {
        pendingDevices = extractSelectedDevices(data, discoveryCache);
        pendingNeedsProbe = true;
      }
    );

    session.setHandler(
      'manual_connect',
      async (data: unknown): Promise<void> => {
        const payload = parseManualConnectPayload(data);

        const collision = findHostPortCollision(
          this.getDevices(),
          payload.host,
          payload.port
        );
        if (collision !== null) {
          throw new Error(this.collisionMessage(collision));
        }

        const client = new AeccClient({
          host: payload.host,
          port: payload.port,
        });
        const outcome = await runConnectionProbe(client);
        if (!outcome.ok) {
          throw new Error(this.probeFailureMessage(outcome.reason));
        }

        pendingDevices = [
          buildManualPairDevice(payload, outcome.identity, this.deviceLabel()),
        ];
        pendingNeedsProbe = false;
      }
    );

    // 0.6.7: the models of choose_brand, each with "tested" or not behind it.
    session.setHandler('support_choices', async () => {
      const lang = this.textLang();
      const badge = (model: string): string =>
        supportBadge(listedSupport('sunpura', model).status, lang);
      return {
        models: BATTERY_MODELS.map(m => ({
          id: m.id,
          name: m.name,
          badge: badge(m.id),
          ...pairPowers(m),
        })),
        other: { id: OTHER_MODEL, badge: badge(OTHER_MODEL) },
      };
    });

    // 0.6.7: the page accept_risk: what is known about this battery and
    // what is not, and then the tick.
    session.setHandler('risk_info', async () =>
      waiting === null
        ? null
        : supportView(waiting.support, null, this.textLang())
    );
    session.setHandler('accept_risk', async (data: unknown): Promise<void> => {
      if (waiting === null || data !== true) {
        throw new Error(
          this.homey.__({
            en: 'Tick the box first, or go back.',
            nl: 'Zet eerst het vinkje, of ga terug.',
          })
        );
      }
      finish(waiting.payload, waiting.support);
      waiting = null;
    });

    // 0.7.3: what the last page creates itself, with Homey.createDevice, as
    // the other three drivers do. Homey's own page add_devices only adds what
    // was ticked in its list, as it was then: with an address typed by hand
    // it added nothing and closed without a word (owner, 27-12-2026), and the
    // brand and the powers of a found battery did not go along.
    session.setHandler(
      'chosen_devices',
      async (): Promise<PairListDevice[]> => {
        if (finalDevices === null || finalDevices.length === 0) {
          throw new Error(this.homey.__('pair.brand.failed'));
        }
        return finalDevices;
      }
    );

    // Answers what comes next: `accept_risk` for every battery the app was
    // not tested with, else `create`.
    session.setHandler('set_brand', async (data: unknown): Promise<string> => {
      if (powersWrong(data)) throw new Error(this.homey.__(POWER_WRONG));
      const payload = parseSetBrandPayload(data);
      // Gone back to choose something else: an earlier answer is void.
      finalDevices = null;
      waiting = null;
      if (pendingNeedsProbe) {
        // choose_brand shows a thrown message as an alert and stays put.
        // A paired device at the same address holds the battery's only
        // connection, so the probe below would fail for that reason alone.
        for (const device of pendingDevices) {
          const collision = findHostPortCollision(
            this.getDevices(),
            device.settings.host,
            device.settings.port
          );
          if (collision !== null) {
            throw new Error(this.collisionMessage(collision));
          }
        }
        const failure = await verifyDiscoveredDevices(
          pendingDevices,
          (host, port) => runConnectionProbe(new AeccClient({ host, port })),
          (device, firmware) => {
            device.settings.firmware = firmware;
          }
        );
        if (failure !== null) {
          throw new Error(this.notABatteryMessage(failure.host, failure.port));
        }
        pendingNeedsProbe = false;
      }
      const support = pairSupport(pendingDevices, payload, roles);
      if (support.status === 'tested') {
        finish(payload, null);
        return 'create';
      }
      waiting = { payload, support };
      return 'accept_risk';
    });
  }

  async onRepair(
    session: Homey.Driver.PairSession,
    device: Homey.Device
  ): Promise<void> {
    // The view prefills itself with the address being corrected, so a user
    // fixing a typo does not have to retype an address that is mostly right.
    session.setHandler('current_address', async () => {
      const settings = settingsFrom(device.getSettings() as RawSettings);
      return { host: settings.host, port: settings.port };
    });

    session.setHandler(
      'manual_connect',
      async (data: unknown): Promise<void> => {
        const payload = parseManualConnectPayload(data);

        const otherDevices = this.getDevices().filter(
          candidate => candidate !== device
        );
        const collision = findHostPortCollision(
          otherDevices,
          payload.host,
          payload.port
        );
        if (collision !== null) {
          throw new Error(this.collisionMessage(collision));
        }

        const aeccDevice = device as AeccDevice;
        const settings = settingsFrom(device.getSettings() as RawSettings);
        const outcome = await runRepair(
          {
            currentHost: settings.host,
            currentPort: settings.port,
            submittedHost: payload.host,
            submittedPort: payload.port,
            readingsAreFresh: aeccDevice.isFresh(
              repairFreshnessWindowS(settings.pollIntervalS)
            ),
          },
          {
            releaseSession: () => aeccDevice.releaseSession(),
            probe: (host, port) =>
              runConnectionProbe(new AeccClient({ host, port })),
            rebind: async (host, port) => {
              await device.setSettings({ host, port });
              // setSettings does not fire onSettings, so the running session
              // would keep polling the old address while the settings page
              // shows the new one. The device has to swap it explicitly.
              await aeccDevice.applyConnectionSettings(host, port);
            },
          }
        );

        // null means the probe was skipped because the device's own session is
        // already answering at this address, which is a successful repair.
        if (outcome !== null && !outcome.ok) {
          throw new Error(this.probeFailureMessage(outcome.reason));
        }
      }
    );
  }

  private probeFailureMessage(
    reason: 'connect_failed' | 'no_valid_data'
  ): string {
    if (reason === 'connect_failed') {
      return this.homey.__({
        en: 'Could not connect to the battery. Check that it has power and is on the wifi, and that the address is right. On your home network the battery talks to one app at a time: if that is now Home Assistant, another Homey or another app, switch that off first. Then try again.',
        nl: 'De app krijgt geen verbinding met de accu. Kijk of hij stroom heeft en op de wifi zit, en of het adres klopt. Op je thuisnetwerk praat de accu met één app tegelijk: is dat nu Home Assistant, een andere Homey of een andere app, zet die koppeling dan eerst uit. Probeer het daarna opnieuw.',
      });
    }
    return this.homey.__({
      en: 'Connected to the battery, but it returned no valid data. On your home network it talks to one app at a time, so check whether it is now linked to Home Assistant, another Homey or another app, then try again.',
      nl: 'Er is verbinding met de accu, maar hij geeft geen goede gegevens terug. Op je thuisnetwerk praat de accu met één app tegelijk. Kijk dus of hij nu verbonden is met Home Assistant, een andere Homey of een andere app, en probeer het opnieuw.',
    });
  }

  private notABatteryMessage(host: string, port: number): string {
    return this.homey.__({
      en: `No battery answers at ${host}:${port}. It may be another Sunpura device, such as the Sunpura P1 meter. Pick another device from the list, or add the battery by hand with its IP address. On your home network a battery talks to one app at a time, so also check that no other app is connected to it.`,
      nl: `Op ${host}:${port} antwoordt geen accu. Misschien is het een ander Sunpura-apparaat, zoals de Sunpura P1-meter. Kies een ander apparaat in de lijst, of voeg de accu zelf toe met zijn IP-adres. Op je thuisnetwerk praat een accu met één app tegelijk: kijk ook of er geen andere app mee verbonden is.`,
    });
  }

  private collisionMessage(existingDeviceName: string): string {
    // 0.5.0: the name is filled in here; Homey does not fill {{name}}.
    return this.homey.__({
      en: `This host and port are already used by the paired device “${existingDeviceName}”. The battery accepts only one connection at a time, so remove or repair that device first.`,
      nl: `Dit adres en deze poort zijn al in gebruik bij het gekoppelde apparaat “${existingDeviceName}”. De accu kan maar één verbinding tegelijk aan. Verwijder of herstel dat apparaat dus eerst.`,
    });
  }
}

module.exports = AeccDriver;
