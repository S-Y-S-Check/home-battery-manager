import { existsSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it, vi } from 'vitest';
import type Homey from 'homey';
import type { P1Address, P1ProbeOutcome } from '../../lib/p1meter/client';
import {
  P1_DEFAULT_PHASE_CAPACITY_A,
  P1_EXTRA_CAPABILITIES,
  P1_MAX_PHASE_CAPACITY_A,
  P1_MIN_PHASE_CAPACITY_A,
  P1_PHASE_CAPACITY_SETTING,
} from '../../lib/p1meter/derived';
import {
  P1_READ_INTERVAL_CHOICES,
  P1_READ_INTERVAL_SETTING,
} from '../../lib/p1meter/interval';
import type { PairedMeterLike } from '../../lib/p1meter/identify';
import {
  P1_COUNTERS,
  P1_PHASES,
  P1_POWER_CAPABILITY,
  parseP1Frame,
} from '../../lib/p1meter/reading';
import sample from '../../test/fixtures/p1meter-smeter.json';
import { loadHomeyClass } from '../../test/plug-device';
import {
  addressConflict,
  batteryDisplayName,
  buildMeterPairDevice,
  entryFromDiscovery,
  findBatteryAtHost,
  findPairedMeter,
  listMeterDevices,
  mdnsSerialForHost,
  meterDeviceId,
  meterListAction,
  movedMeterAddress,
  NAME_WITHOUT_ID_FALLBACK,
  parseAddressInput,
  parseManualPayload,
  type DiscoveredMeterEntry,
  type PairedBatteryLike,
  type PairingContext,
} from './driver-pairing';
import {
  addressInputText,
  fillText,
  P1_TEXT,
  probeFailureText,
  unavailableText,
} from './messages';

const LABEL = 'P1-meter';

function mdns(address: string, txt: object): Homey.DiscoveryResultMDNSSD {
  return {
    id: 'id',
    lastSeen: new Date(),
    address,
    port: '80',
    txt,
    name: 'SXD-mDNS-IF',
    fullname: 'SXD-mDNS-IF._http._tcp.local',
    host: 'sxd.local',
  } as unknown as Homey.DiscoveryResultMDNSSD;
}

function battery(name: string, host: string, port = 8080): PairedBatteryLike {
  return { getName: () => name, getSettings: () => ({ host, port }) };
}

function meter(
  name: string,
  id: string,
  host: string,
  port = 80
): PairedMeterLike {
  return {
    getName: () => name,
    getData: () => ({ id }),
    getStore: () => ({ serial: null }),
    getSettings: () => ({ host, port }),
  };
}

function entry(
  host: string,
  serial: string | null,
  deviceType: number | null
): DiscoveredMeterEntry {
  return { host, serial, deviceType };
}

const EMPTY: PairingContext = { batteries: [], meters: [] };

function meterFound(): P1ProbeOutcome {
  const parsed = parseP1Frame(sample);
  if (!parsed.ok) throw new Error('fixture does not parse');
  return { ok: true, frame: parsed.frame };
}

describe('entryFromDiscovery', () => {
  it('takes host, serial and device type from the TXT record', () => {
    expect(
      entryFromDiscovery(
        mdns('192.168.1.20', {
          s_sn: 'MDNS-SN',
          s_ip: '192.168.1.21',
          s_port: '8080',
          s_type: '50',
        })
      )
    ).toEqual({ host: '192.168.1.21', serial: 'MDNS-SN', deviceType: 50 });
  });

  it('falls back to the record address and copes with an empty TXT', () => {
    expect(entryFromDiscovery(mdns('192.168.1.20', {}))).toEqual({
      host: '192.168.1.20',
      serial: null,
      deviceType: null,
    });
  });
});

describe('meterDeviceId and buildMeterPairDevice', () => {
  it('uses the mDNS serial as id, else p1-<host>', () => {
    expect(meterDeviceId('MDNS-SN', '192.168.1.20')).toBe('MDNS-SN');
    expect(meterDeviceId(null, '192.168.1.20')).toBe('p1-192.168.1.20');
  });

  it('never puts the serial in the name', () => {
    const device = buildMeterPairDevice(
      {
        address: { host: '192.168.1.20', port: 80 },
        mdnsSerial: 'MDNS-SN',
        frameSerial: 'PAGE-SN',
      },
      LABEL
    );
    expect(device).toEqual({
      name: 'P1-meter',
      data: { id: 'MDNS-SN' },
      store: { serial: 'MDNS-SN' },
      settings: { host: '192.168.1.20', port: 80 },
    });
  });

  it('remembers the serial of the web page when mDNS gave none', () => {
    const device = buildMeterPairDevice(
      {
        address: { host: '192.168.1.20', port: 80 },
        mdnsSerial: null,
        frameSerial: 'PAGE-SN',
      },
      LABEL
    );
    expect(device.data.id).toBe('p1-192.168.1.20');
    expect(device.store.serial).toBe('PAGE-SN');
    expect(device.name).not.toContain('PAGE-SN');
  });
});

describe('findBatteryAtHost and findPairedMeter', () => {
  it('finds a battery at the host on any port, ignoring case', () => {
    const batteries = [battery('Thuisaccu', 'Accu.local')];
    expect(findBatteryAtHost(batteries, 'accu.local')).toBe('Thuisaccu');
    expect(findBatteryAtHost(batteries, '192.168.1.20')).toBeNull();
  });

  it('finds a meter by address and port, or by id', () => {
    const meters = [meter('Meter A', 'MDNS-SN', '192.168.1.20')];
    expect(findPairedMeter(meters, { host: '192.168.1.20', port: 80 })).toBe(
      'Meter A'
    );
    expect(
      findPairedMeter(meters, { host: '192.168.1.20', port: 8080 })
    ).toBeNull();
    expect(
      findPairedMeter(meters, { host: '192.168.1.30', port: 80 }, 'MDNS-SN')
    ).toBe('Meter A');
  });
});

describe('meterListAction', () => {
  const context: PairingContext = {
    batteries: [battery('Thuisaccu', '192.168.1.10')],
    meters: [meter('P1-meter', 'OLD-SN', '192.168.1.40')],
  };

  it('never probes a battery type', () => {
    for (const t of [85, 90, 99, 131, 174]) {
      expect(meterListAction(entry('192.168.1.99', 'X', t), context)).toBe(
        'storage_type'
      );
    }
  });

  it('0.5.1: never probes a Smart Socket (type 58); a P1 meter type (197) is probed', () => {
    expect(meterListAction(entry('192.168.1.98', 'X', 58), context)).toBe(
      'plug_type'
    );
    expect(meterListAction(entry('192.168.1.97', 'Z', 197), context)).toBe(
      'probe'
    );
  });

  it('never probes the address of a paired battery', () => {
    expect(meterListAction(entry('192.168.1.10', 'X', null), context)).toBe(
      'battery_host'
    );
    expect(meterListAction(entry('192.168.1.10', 'X', 50), context)).toBe(
      'battery_host'
    );
  });

  it('skips a meter that is already paired, by address or by id', () => {
    expect(meterListAction(entry('192.168.1.40', 'Y', 50), context)).toBe(
      'already_paired'
    );
    expect(meterListAction(entry('192.168.1.41', 'OLD-SN', 50), context)).toBe(
      'already_paired'
    );
  });

  it('probes anything else, also an entry without a type', () => {
    expect(meterListAction(entry('192.168.1.20', 'X', 50), context)).toBe(
      'probe'
    );
    expect(meterListAction(entry('192.168.1.21', null, null), context)).toBe(
      'probe'
    );
  });
});

describe('listMeterDevices', () => {
  it('offers only the entries whose page answers like a meter', async () => {
    const probe = vi.fn(async (address: P1Address): Promise<P1ProbeOutcome> =>
      address.host === '192.168.1.20'
        ? meterFound()
        : { ok: false, reason: 'not_a_meter' }
    );
    const result = await listMeterDevices(
      [
        entry('192.168.1.10', 'BAT-SN', 131),
        entry('192.168.1.20', 'MDNS-SN', 50),
        entry('192.168.1.30', 'PLUG-SN', 120),
        entry('192.168.1.20', 'MDNS-SN', 50),
      ],
      EMPTY,
      probe,
      LABEL
    );
    expect(result.devices).toEqual([
      {
        name: 'P1-meter',
        data: { id: 'MDNS-SN' },
        store: { serial: 'MDNS-SN' },
        settings: { host: '192.168.1.20', port: 80 },
      },
    ]);
    // The battery type is never probed, the duplicate entry only once,
    // and always on port 80.
    expect(probe.mock.calls.map(c => c[0])).toEqual([
      { host: '192.168.1.20', port: 80 },
      { host: '192.168.1.30', port: 80 },
    ]);
    expect(result.counts).toEqual({
      probe: 2,
      storage_type: 1,
      plug_type: 0,
      battery_host: 0,
      already_paired: 0,
      not_a_meter: 1,
    });
  });

  it('treats a probe that throws as "not a meter"', async () => {
    const result = await listMeterDevices(
      [entry('192.168.1.20', 'MDNS-SN', 50)],
      EMPTY,
      async () => {
        throw new Error('boom');
      },
      LABEL
    );
    expect(result.devices).toEqual([]);
    expect(result.counts.not_a_meter).toBe(1);
  });

  it('returns nothing, without probing, when discovery found nothing', async () => {
    const probe = vi.fn();
    const result = await listMeterDevices([], EMPTY, probe, LABEL);
    expect(result.devices).toEqual([]);
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('mdnsSerialForHost', () => {
  it('finds the serial a non-battery entry announced for this host', () => {
    const entries = [
      entry('192.168.1.10', 'BAT-SN', 131),
      entry('192.168.1.20', 'MDNS-SN', 50),
    ];
    expect(mdnsSerialForHost(entries, '192.168.1.20')).toBe('MDNS-SN');
    expect(mdnsSerialForHost(entries, '192.168.1.10')).toBeNull();
    expect(mdnsSerialForHost(entries, '192.168.1.99')).toBeNull();
  });
});

describe('parseAddressInput and parseManualPayload', () => {
  it('reads host and port, with 80 for an empty port', () => {
    expect(parseManualPayload({ host: ' 192.168.1.20 ', port: '' })).toEqual({
      ok: true,
      address: { host: '192.168.1.20', port: 80 },
    });
    expect(parseManualPayload({ host: '192.168.1.20', port: '8080' })).toEqual({
      ok: true,
      address: { host: '192.168.1.20', port: 8080 },
    });
    expect(parseAddressInput('192.168.1.20', undefined)).toEqual({
      ok: true,
      address: { host: '192.168.1.20', port: 80 },
    });
  });

  it('says which part is wrong', () => {
    expect(parseManualPayload({ host: '', port: 80 })).toEqual({
      ok: false,
      reason: 'host',
    });
    expect(parseManualPayload({ host: '192.168.1.20/x', port: 80 })).toEqual({
      ok: false,
      reason: 'host',
    });
    expect(parseManualPayload({ host: '192.168.1.20', port: 0 })).toEqual({
      ok: false,
      reason: 'port',
    });
    expect(parseManualPayload(null)).toEqual({ ok: false, reason: 'host' });
  });
});

describe('addressConflict', () => {
  const context: PairingContext = {
    batteries: [battery('Thuisaccu', '192.168.1.10')],
    meters: [meter('P1-meter', 'MDNS-SN', '192.168.1.20')],
  };

  it('refuses the address of a battery', () => {
    expect(
      addressConflict({ host: '192.168.1.10', port: 80 }, context)
    ).toEqual({ kind: 'battery', name: 'Thuisaccu' });
  });

  it('refuses a meter that is already there', () => {
    expect(
      addressConflict({ host: '192.168.1.20', port: 80 }, context)
    ).toEqual({ kind: 'meter', name: 'P1-meter' });
    expect(
      addressConflict({ host: '192.168.1.21', port: 80 }, context, 'MDNS-SN')
    ).toEqual({ kind: 'meter', name: 'P1-meter' });
  });

  it('accepts a free address', () => {
    expect(
      addressConflict({ host: '192.168.1.30', port: 80 }, context)
    ).toBeNull();
  });
});

describe('movedMeterAddress (0.6.9)', () => {
  const FAILED = { host: '192.168.1.20', port: 80 };
  const entry = (
    host: string,
    serial: string | null = 'SER1',
    deviceType: number | null = 197
  ): DiscoveredMeterEntry => ({ host, serial, deviceType });
  const none: PairingContext = { batteries: [], meters: [] };
  const look = (
    entries: DiscoveredMeterEntry[],
    id: unknown = 'SER1',
    context = none
  ) => movedMeterAddress(entries, id, FAILED, context);

  it('is the new address of the same serial, with the port of the device', () => {
    const entries = [entry('192.168.1.20'), entry('192.168.1.77')];
    expect(look(entries)).toEqual({ host: '192.168.1.77', port: 80 });
  });

  it('is nothing for another device, or a place the app must not ask', () => {
    const at = '192.168.1.77';
    expect(look([entry('192.168.1.20')])).toBeNull();
    expect(look([entry(at, 'SER2'), entry(at, null)])).toBeNull();
    for (const type of [174, 58, null]) {
      expect(look([entry(at, 'SER1', type)])).toBeNull();
    }
    for (const host of [
      '8.8.8.8',
      '172.32.0.1',
      'meter.example',
      '192.168.1.77/x',
    ]) {
      expect(look([entry(host)])).toBeNull();
    }
    for (const context of [
      { batteries: [battery('Accu', at)], meters: [] },
      { batteries: [], meters: [meter('P1', 'x', at)] },
    ]) {
      expect(look([entry(at)], 'SER1', context)).toBeNull();
    }
  });

  // Homey keeps an old announcement: after new addresses for everything it
  // may name the place where the battery or another smart meter is now.
  it('is nothing while something else announces that address too', () => {
    const at = '192.168.1.77';
    for (const type of [174, 58, 197, null]) {
      const other = entry(at, 'SER2', type);
      expect(look([entry(at), other]), String(type)).toBeNull();
      expect(look([other, entry(at)]), String(type)).toBeNull();
    }
    // What came at the old address is no reason to stay away.
    const old = entry('192.168.1.20', 'SER2', 174);
    expect(look([old, entry(at)])).toEqual({ host: at, port: 80 });
  });

  it('leaves a device without a serial alone', () => {
    const id = meterDeviceId(null, FAILED.host);
    expect(look([entry('192.168.1.77', id)], id)).toBeNull();
    expect(look([entry('192.168.1.77')], null)).toBeNull();
  });
});

describe('messages', () => {
  it('has Dutch and English for every text, without an address or serial', () => {
    for (const [key, text] of Object.entries(P1_TEXT)) {
      expect(text.en, key).not.toBe('');
      expect(text.nl, key).not.toBe('');
      // A name is the same in both languages (0.5.1: "P1 meter").
      if (key !== 'deviceName') expect(text.en, key).not.toBe(text.nl);
      for (const s of [text.en, text.nl]) {
        expect(s).not.toMatch(/\bSN\b|serial|serienummer|\{\{host/i);
      }
    }
  });

  it('writes tags the way Homey fills them in (__name__), the same in both languages', () => {
    // homey.__(text, { name }) replaces __name__ (Athom docs,
    // ManagerI18n#__); a {{name}} would reach the user as typed.
    const tags = (s: string): string[] =>
      [...s.matchAll(/__([A-Za-z]+)__/g)].map(m => m[1] as string).sort();
    for (const [key, text] of Object.entries(P1_TEXT)) {
      for (const s of [text.en, text.nl]) {
        expect(s, key).not.toMatch(/\{\{|\}\}/);
      }
      expect(tags(text.nl), key).toEqual(tags(text.en));
    }
    expect(tags(P1_TEXT.batteryAddress.en)).toEqual(['name']);
    expect(tags(P1_TEXT.duplicate.en)).toEqual(['name']);
  });

  it('fills in the device name in both languages before Homey sees it', () => {
    expect(fillText(P1_TEXT.duplicate, { name: 'Meter hal' })).toEqual({
      en: 'This P1 meter has already been added as “Meter hal”.',
      nl: 'Deze P1-meter is al toegevoegd als “Meter hal”.',
    });
    // A name with replacement patterns or tag-like text is taken as is.
    expect(
      fillText(P1_TEXT.batteryAddress, { name: '$& __name__ $1' }).nl
    ).toBe(
      'Dit adres hoort bij je thuisaccu “$& __name__ $1”. Vul het adres van de P1-meter in.'
    );
    // Without tags the text is unchanged; a missing tag is left alone.
    expect(fillText(P1_TEXT.unreachable)).toEqual(P1_TEXT.unreachable);
    expect(fillText(P1_TEXT.duplicate, {}).en).toContain('__name__');
  });

  it('picks the right text per reason', () => {
    expect(probeFailureText('unreachable')).toBe(P1_TEXT.unreachable);
    expect(probeFailureText('not_a_meter')).toBe(P1_TEXT.notAMeter);
    expect(addressInputText('host')).toBe(P1_TEXT.invalidHost);
    expect(addressInputText('port')).toBe(P1_TEXT.invalidPort);
    expect(unavailableText('unreachable')).toBe(P1_TEXT.unavailableUnreachable);
    expect(unavailableText('invalid')).toBe(P1_TEXT.unavailableInvalid);
    expect(unavailableText('still')).toBe(P1_TEXT.unavailableStill);
  });
});

// The manifest is plain JSON beside this file; these checks keep it in step
// with the code that writes the capabilities and with the pairing views.
describe('driver manifest', () => {
  const compose = JSON.parse(
    readFileSync('drivers/p1meter/driver.compose.json', 'utf8')
  ) as {
    class: string;
    capabilities: string[];
    capabilitiesOptions: Record<
      string,
      { title?: { en?: string; nl?: string } }
    >;
    energy: Record<string, unknown>;
    pair: { id: string; template?: string }[];
    images: Record<string, string>;
  };

  it('has exactly the capabilities the reading writes, phases added later', () => {
    expect(compose.class).toBe('sensor');
    expect(compose.capabilities).toEqual([
      P1_POWER_CAPABILITY,
      ...P1_COUNTERS.map(c => c.capability),
    ]);
    for (const phase of P1_PHASES) {
      expect(compose.capabilities).not.toContain(phase.capability);
    }
  });

  it('titles every capability in both languages', () => {
    for (const id of [
      ...compose.capabilities,
      ...P1_PHASES.map(p => p.capability),
    ]) {
      const title = compose.capabilitiesOptions[id]?.title;
      expect(title?.en, id).toBeTruthy();
      expect(title?.nl, id).toBeTruthy();
    }
  });

  it('is a cumulative meter in Homey Energy, excluded by default', () => {
    expect(compose.energy).toEqual({
      cumulative: true,
      cumulativeImportedCapability: 'meter_power.consumed',
      cumulativeExportedCapability: 'meter_power.returned',
      excludedByDefault: true,
    });
  });

  it('has a page and its texts for every custom pairing view', () => {
    const nl = JSON.parse(readFileSync('locales/nl.json', 'utf8')) as object;
    const en = JSON.parse(readFileSync('locales/en.json', 'utf8')) as object;
    const lookup = (root: object, key: string): unknown =>
      key
        .split('.')
        .reduce<unknown>(
          (node, part) =>
            node !== null && typeof node === 'object'
              ? (node as Record<string, unknown>)[part]
              : undefined,
          root
        );
    for (const view of compose.pair.filter(v => v.template === undefined)) {
      const file = `drivers/p1meter/pair/${view.id}.html`;
      expect(existsSync(file), file).toBe(true);
      const html = readFileSync(file, 'utf8');
      const keys = [
        ...html.matchAll(/data-i18n="([^"]+)"/g),
        ...html.matchAll(/Homey\.__\('([^']+)'\)/g),
      ].map(m => m[1] as string);
      expect(keys.length).toBeGreaterThan(0);
      for (const key of keys) {
        expect(typeof lookup(nl, key), `nl ${key}`).toBe('string');
        expect(typeof lookup(en, key), `en ${key}`).toBe('string');
      }
    }
  });

  it('has its images and icon', () => {
    for (const path of Object.values(compose.images)) {
      expect(existsSync(path.slice(1)), path).toBe(true);
    }
    expect(existsSync('drivers/p1meter/assets/icon.svg')).toBe(true);
  });
});

describe('0.5.1: name, settings and extra capabilities', () => {
  const compose = JSON.parse(
    readFileSync('drivers/p1meter/driver.compose.json', 'utf8')
  ) as {
    name: { en: string; nl: string };
    capabilities: string[];
    capabilitiesOptions: Record<
      string,
      { title?: { en?: string; nl?: string } }
    >;
  };
  type Setting = {
    id?: string;
    type: string;
    value?: unknown;
    min?: number;
    max?: number;
    values?: { id: string; label: { en: string; nl: string } }[];
    hint?: { en: string; nl: string };
    children?: Setting[];
  };
  const settings = (
    JSON.parse(
      readFileSync('drivers/p1meter/driver.settings.compose.json', 'utf8')
    ) as Setting[]
  ).flatMap(group => group.children ?? []);
  const setting = (id: string): Setting => {
    const found = settings.find(s => s.id === id);
    if (found === undefined) throw new Error(`no setting ${id}`);
    return found;
  };

  it('is called “P1 meter” in both languages, in the list with the brand', () => {
    // 0.7.8: the brand only where a device is added (and in the store).
    expect(compose.name).toEqual({
      en: 'Sunpura P1 meter',
      nl: 'Sunpura P1-meter',
    });
    expect(P1_TEXT.deviceName).toEqual({ en: 'P1 meter', nl: 'P1-meter' });
  });

  it('adds every extra capability later, each with a title in both languages', () => {
    for (const id of P1_EXTRA_CAPABILITIES) {
      expect(compose.capabilities).not.toContain(id);
      const title = compose.capabilitiesOptions[id]?.title;
      expect(title?.en, id).toBeTruthy();
      expect(title?.nl, id).toBeTruthy();
    }
  });

  it("defines this app's own capabilities, read only, with nl and en titles", () => {
    const own = new Set(
      P1_EXTRA_CAPABILITIES.filter(id => id.startsWith('p1_')).map(
        id => id.split('.')[0] as string
      )
    );
    expect([...own].sort()).toEqual([
      'p1_energy_today',
      'p1_phase_load',
      'p1_tariff',
    ]);
    for (const id of own) {
      const cap = JSON.parse(
        readFileSync(`.homeycompose/capabilities/${id}.json`, 'utf8')
      ) as Record<string, unknown>;
      expect(cap.type, id).toBe('number');
      expect(cap.getable, id).toBe(true);
      expect(cap.setable, id).toBe(false);
      expect(cap.uiComponent, id).toBe('sensor');
      const title = cap.title as { en?: string; nl?: string };
      expect(title.en && title.nl, id).toBeTruthy();
    }
    // A percentage gets no unit: Homey multiplies a custom "%" by 100 on a
    // slider (skill homey-app-dev); the title says "(%)" instead.
    const load = JSON.parse(
      readFileSync('.homeycompose/capabilities/p1_phase_load.json', 'utf8')
    ) as Record<string, unknown>;
    expect(load.units).toBeUndefined();
    expect(
      compose.capabilitiesOptions['p1_phase_load.l1']?.title?.nl
    ).toContain('(%)');
  });

  it('offers the read intervals the code knows, automatic by default', () => {
    const s = setting(P1_READ_INTERVAL_SETTING);
    expect(s.type).toBe('dropdown');
    expect(s.value).toBe('auto');
    expect(s.values?.map(v => v.id)).toEqual([...P1_READ_INTERVAL_CHOICES]);
    for (const v of s.values ?? []) {
      expect(v.label.en && v.label.nl, v.id).toBeTruthy();
    }
    expect(s.hint?.nl).toContain('DSMR 5');
  });

  it('has the phase capacity with the same default and limits as the code', () => {
    const s = setting(P1_PHASE_CAPACITY_SETTING);
    expect(s.type).toBe('number');
    expect(s.value).toBe(P1_DEFAULT_PHASE_CAPACITY_A);
    expect(s.min).toBe(P1_MIN_PHASE_CAPACITY_A);
    expect(s.max).toBe(P1_MAX_PHASE_CAPACITY_A);
  });
});

describe('a battery is named without its serial', () => {
  function oldBattery(serial: string, host: string): PairedBatteryLike {
    return {
      getName: () => `Thuisaccu ${serial}`,
      getSettings: () => ({ host, port: 8080 }),
      getData: () => ({ id: serial }),
      getStoreValue: (key: string) => (key === 'serial' ? serial : null),
    };
  }

  it('leaves the serial out of the name in the address check', () => {
    const batteries = [oldBattery('SN0042TEST', '192.168.1.40')];
    expect(findBatteryAtHost(batteries, '192.168.1.40')).toBe('Thuisaccu');
    const conflict = addressConflict(
      { host: '192.168.1.40', port: 80 },
      { batteries, meters: [] }
    );
    expect(conflict).toEqual({ kind: 'battery', name: 'Thuisaccu' });
    const text = fillText(P1_TEXT.batteryAddress, { name: conflict!.name });
    expect(text.nl).not.toContain('SN0042TEST');
    expect(text.en).not.toContain('SN0042TEST');
  });

  it('also leaves out a stored serial that differs from the data id', () => {
    const battery: PairedBatteryLike = {
      getName: () => 'Accu ABCD1234XYZ zolder',
      getSettings: () => ({ host: 'a.local' }),
      getData: () => ({ id: 'p1-like-id' }),
      getStoreValue: () => 'ABCD1234XYZ',
    };
    expect(batteryDisplayName(battery)).toBe('Accu zolder');
  });

  it('says "…" when the name held nothing but the serial', () => {
    const battery: PairedBatteryLike = {
      getName: () => 'SN0042TEST',
      getSettings: () => ({ host: 'a.local' }),
      getData: () => ({ id: 'SN0042TEST' }),
    };
    expect(batteryDisplayName(battery)).toBe(NAME_WITHOUT_ID_FALLBACK);
  });

  it('keeps a name of the user as it is', () => {
    expect(
      batteryDisplayName({
        getName: () => 'Accu garage',
        getSettings: () => ({}),
        getData: () => ({ id: 'SN0042TEST' }),
      })
    ).toBe('Accu garage');
    // A test double without data or store, as before 0.5.1.
    expect(batteryDisplayName(battery('Accu', 'a.local'))).toBe('Accu');
  });
});

// 0.7.2: the real driver: Homey's own empty list named no way on.
describe('the search finds nothing', () => {
  async function search(paired: boolean): Promise<unknown> {
    const meter = {
      getData: () => ({ id: 'P1SIM0001' }),
      getSettings: () => ({ host: '192.0.2.24', port: 80 }),
      getName: () => 'P1 meter',
      getStore: () => ({}),
    };
    class FakeDriver {
      log = (): void => undefined;
      error = this.log;
      getDevices = (): unknown[] => (paired ? [meter] : []);
    }
    const Driver = await loadHomeyClass<{
      homey: unknown;
      onPair(session: {
        setHandler(name: string, fn: () => Promise<unknown>): void;
      }): Promise<void>;
    }>('drivers/p1meter/driver.ts', { Driver: FakeDriver });
    const driver = new Driver();
    driver.homey = {
      drivers: { getDriver: () => ({ getDevices: () => [] }) },
      discovery: {
        getStrategy: () => ({
          getDiscoveryResults: () =>
            paired
              ? {
                  p1: {
                    address: '192.0.2.24',
                    txt: { s_sn: 'P1SIM0001', s_ip: '192.0.2.24' },
                  },
                }
              : {},
        }),
      },
      __: (text: { nl: string }) => text.nl,
    };
    const handlers: Record<string, () => Promise<unknown>> = {};
    await driver.onPair({
      setHandler: (name, fn) => void (handlers[name] = fn),
    });
    return handlers.list_devices!();
  }

  it('says so, with the app of the reader itself and the address as ways on', async () => {
    await expect(search(false)).rejects.toThrow(P1_TEXT.noneFound.nl);
    const { nl } = P1_TEXT.noneFound;
    expect(nl).toContain('eigen app voor Homey');
    for (const [lang, text] of [
      ['nl', nl],
      ['en', P1_TEXT.noneFound.en],
    ]) {
      const { pair } = JSON.parse(
        readFileSync(path.join(__dirname, `../../locales/${lang}.json`), 'utf8')
      ) as { pair: { p1meter: { start: { manual: string } } } };
      expect(text).toContain(`“${pair.p1meter.start.manual}”`);
    }
  });

  it('the only one is added already: an empty list, as Homey words it', async () => {
    expect(await search(true)).toEqual([]);
  });
});
