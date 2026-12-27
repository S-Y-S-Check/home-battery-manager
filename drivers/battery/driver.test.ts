import { describe, expect, it, vi } from 'vitest';
import {
  applyBrandSettings,
  buildDeviceName,
  buildManualPairDevice,
  extractSelectedDevices,
  extractSelectedIds,
  findHostPortCollision,
  isMdnsSdResult,
  mapDiscoveryResultToPairDevice,
  parseManualConnectPayload,
  parseSetBrandPayload,
  powersWrong,
  planRepair,
  repairFreshnessWindowS,
  resolveHost,
  resolvePort,
  resolveSerial,
  runConnectionProbe,
  runRepair,
  verifyDiscoveredDevices,
  type PairListDevice,
  type PairedDeviceLike,
  type ProbeClientLike,
  type ProbeOutcome,
  type RepairPlanInput,
  type RepairRunner,
  typedWatts,
  withGivenName,
} from './driver-pairing';
import type { DeviceIdentity } from '../../lib/types';
import type Homey from 'homey';

// Cast rather than implement the full EventEmitter surface DiscoveryResult
// inherits, matching the existing fakeSession() pattern in this codebase.
function fakeMdnsResult(
  address: string,
  txt: object
): Homey.DiscoveryResultMDNSSD {
  return {
    id: 'id',
    lastSeen: new Date(),
    address,
    port: '80',
    txt,
    name: 'SXD-mDNS-IF',
    fullname: 'SXD-mDNS-IF._http._tcp.local',
    host: 'aecc.local',
  } as unknown as Homey.DiscoveryResultMDNSSD;
}

function fakeSsdpResult(address: string): Homey.DiscoveryResultSSDP {
  return {
    id: 'id',
    lastSeen: new Date(),
    address,
    port: '80',
    headers: {},
  } as unknown as Homey.DiscoveryResultSSDP;
}

describe('resolvePort', () => {
  it('reads a numeric s_port TXT string', () => {
    expect(resolvePort({ s_port: '8080' })).toBe(8080);
  });

  it('falls back to 8080 when s_port is missing', () => {
    expect(resolvePort({})).toBe(8080);
  });

  it('falls back to 8080 when s_port is not numeric', () => {
    expect(resolvePort({ s_port: 'abc' })).toBe(8080);
  });

  it('accepts a numeric s_port value', () => {
    expect(resolvePort({ s_port: 9000 })).toBe(9000);
  });
});

describe('resolveHost', () => {
  it('prefers s_ip over the discovery address', () => {
    expect(resolveHost({ s_ip: '10.0.0.5' }, '192.168.1.1')).toBe('10.0.0.5');
  });

  it('falls back to the discovery address when s_ip is missing', () => {
    expect(resolveHost({}, '192.168.1.1')).toBe('192.168.1.1');
  });

  it('falls back when s_ip is blank', () => {
    expect(resolveHost({ s_ip: '   ' }, '192.168.1.1')).toBe('192.168.1.1');
  });
});

describe('resolveSerial', () => {
  it('trims a present s_sn', () => {
    expect(resolveSerial({ s_sn: ' AECC123 ' })).toBe('AECC123');
  });

  it('returns null when s_sn is missing', () => {
    expect(resolveSerial({})).toBeNull();
  });

  it('returns null when s_sn is blank', () => {
    expect(resolveSerial({ s_sn: '   ' })).toBeNull();
  });
});

describe('buildDeviceName', () => {
  it('never puts the serial in the name (0.5.0)', () => {
    expect(buildDeviceName('AECC123', '192.168.1.1')).toBe(
      'Home battery 192.168.1.1'
    );
  });

  it('falls back to the address or host when the serial is unknown', () => {
    expect(buildDeviceName(null, '192.168.1.1')).toBe(
      'Home battery 192.168.1.1'
    );
  });

  it('uses the label it is given, so the name follows the language', () => {
    expect(buildDeviceName('AECC123', '192.168.1.1', 'Thuisaccu')).toBe(
      'Thuisaccu 192.168.1.1'
    );
  });
});

describe('isMdnsSdResult', () => {
  it('is true for a result with a txt property', () => {
    expect(isMdnsSdResult(fakeMdnsResult('192.168.1.50', {}))).toBe(true);
  });

  it('is false for a result without a txt property', () => {
    expect(isMdnsSdResult(fakeSsdpResult('192.168.1.50'))).toBe(false);
  });
});

describe('mapDiscoveryResultToPairDevice', () => {
  it('maps a full mDNS result with serial and s_ip', () => {
    const result = fakeMdnsResult('192.168.1.50', {
      s_sn: 'AECC123',
      s_ip: '10.0.0.5',
      s_port: '8080',
    });

    expect(mapDiscoveryResultToPairDevice(result)).toEqual({
      name: 'Home battery 192.168.1.50',
      data: { id: 'AECC123' },
      store: { serial: 'AECC123' },
      settings: { host: '10.0.0.5', port: 8080, poll_interval: 10 },
    });
  });

  it('falls back to host:port as the id when no serial is present', () => {
    const result = fakeMdnsResult('192.168.1.50', {});

    expect(mapDiscoveryResultToPairDevice(result)).toEqual({
      name: 'Home battery 192.168.1.50',
      data: { id: '192.168.1.50:8080' },
      store: { serial: null },
      settings: { host: '192.168.1.50', port: 8080, poll_interval: 10 },
    });
  });
});

describe('parseManualConnectPayload', () => {
  it('parses a well-formed payload', () => {
    expect(
      parseManualConnectPayload({
        host: ' 192.168.1.50 ',
        port: 8080,
        name: ' My battery ',
      })
    ).toEqual({ host: '192.168.1.50', port: 8080, name: 'My battery' });
  });

  it('defaults the port and blanks the name when missing', () => {
    expect(parseManualConnectPayload({ host: '192.168.1.50' })).toEqual({
      host: '192.168.1.50',
      port: 8080,
      name: '',
    });
  });

  it('does not throw on a malformed payload', () => {
    expect(parseManualConnectPayload(null)).toEqual({
      host: '',
      port: 8080,
      name: '',
    });
  });
});

describe('parseSetBrandPayload', () => {
  it('parses a well-formed payload', () => {
    expect(
      parseSetBrandPayload({
        brand: 'sunpura',
        model_id: 'S4800',
        max_charge_power: 1200,
        max_discharge_power: 1500,
      })
    ).toEqual({
      brand: 'sunpura',
      otherBrand: '',
      model: 'S4800',
      modelId: 'S4800',
      maxChargePowerW: 1200,
      maxDischargePowerW: 1500,
    });
  });

  // 0.7.2: the page offers Sunpura and another brand, with a field beside it.
  it('another brand: the one the app knows by its name, else "other"', () => {
    const of = (other_brand?: unknown) => {
      const p = parseSetBrandPayload({ brand: 'other', other_brand });
      return [p.brand, p.otherBrand];
    };
    expect(of('  aeg   Solarcube ')).toEqual(['aeg', 'aeg Solarcube']);
    expect(of('TSUN PowerTrunk')).toEqual(['tsun', 'TSUN PowerTrunk']);
    expect(of('Merk X')).toEqual(['other', 'Merk X']);
    expect(of('')).toEqual(['other', '']);
    expect(of()).toEqual(['other', '']);
    expect(of(5)).toEqual(['other', '']);
    expect(of('x'.repeat(200))[1]).toHaveLength(60);
  });

  it('falls back to other for an unknown brand', () => {
    expect(parseSetBrandPayload({ brand: 'not-a-brand' }).brand).toBe('other');
  });

  it('falls back to 800W for missing or invalid power limits', () => {
    const parsed = parseSetBrandPayload({
      brand: 'aeg',
      max_charge_power: -5,
    });
    expect(parsed.maxChargePowerW).toBe(800);
    expect(parsed.maxDischargePowerW).toBe(800);
  });

  // The wizard's power inputs carry no maximum of their own.
  it('caps the power limits at the ceiling of the brand chosen alongside them', () => {
    const parsed = parseSetBrandPayload({
      brand: 'jet',
      max_charge_power: 2500,
      max_discharge_power: 5000,
    });
    expect(parsed.maxChargePowerW).toBe(2400);
    expect(parsed.maxDischargePowerW).toBe(2400);
  });

  // Added with 2 W and 1 W: "2.400" and "1.100" in a number field.
  it('a power as it is typed: with or without a sign between the thousands', () => {
    for (const [typed, watts] of [
      ['2400', 2400],
      ['2.400', 2400],
      ['2,400', 2400],
      [' 2 400 W ', 2400],
      ['1.100', 1100],
      ['1100,4', 1100],
      ['12.000', 12000],
      [2400, 2400],
      ['100', 100],
      ['99', null],
      ['2.4', null],
      ['2,4', null],
      ['2.4000', null],
      ['-800', null],
      ['veel', null],
      ['', null],
      [undefined, null],
    ] as const)
      expect([typed, typedWatts(typed)]).toEqual([typed, watts]);
    const parsed = parseSetBrandPayload({
      brand: 'sunpura',
      max_charge_power: '2.400',
      max_discharge_power: '1.100',
    });
    expect(parsed.maxChargePowerW).toBe(2400);
    expect(parsed.maxDischargePowerW).toBe(1100);
  });

  it('typed, and no power: that is said; an empty field is the 800 W of before', () => {
    const wrong = (max_charge_power?: unknown, max_discharge_power?: unknown) =>
      powersWrong({ brand: 'sunpura', max_charge_power, max_discharge_power });
    expect(wrong('2.400', '1.100')).toBe(false);
    expect(wrong('2,4', '1.100')).toBe(true);
    expect(wrong('2.400', '80')).toBe(true);
    expect(wrong('', '')).toBe(false);
    expect(wrong()).toBe(false);
  });

  it('lets TSUN through at 2500W', () => {
    const parsed = parseSetBrandPayload({
      brand: 'tsun',
      max_charge_power: 2500,
      max_discharge_power: 2500,
    });
    expect(parsed.maxChargePowerW).toBe(2500);
    expect(parsed.maxDischargePowerW).toBe(2500);
  });
});

// 0.7.2: the address stood in every sentence of the app.
describe('withGivenName', () => {
  const dev = (name: string, host = '192.168.1.50'): PairListDevice => ({
    name,
    data: { id: name },
    store: { serial: null },
    settings: { host, port: 8080, poll_interval: 10 },
  });
  const names = (list: PairListDevice[], taken: string[] = []): string[] =>
    withGivenName(list, 'Thuisaccu', taken).map(d => d.name);

  it('the only battery is just that', () => {
    expect(names([dev('Thuisaccu 192.168.1.50')])).toEqual(['Thuisaccu']);
    // Found at one address, announcing another.
    expect(names([dev('Thuisaccu 192.168.1.51')])).toEqual(['Thuisaccu']);
    expect(names([dev('Thuisaccu accu.lan', 'accu.lan')])).toEqual([
      'Thuisaccu',
    ]);
  });

  it('two at once, or a second one later: with the address', () => {
    const two = [dev('Thuisaccu 192.168.1.50'), dev('Thuisaccu 192.168.1.51')];
    expect(names(two)).toEqual(two.map(d => d.name));
    expect(names([two[1]!], ['Thuisaccu'])).toEqual(['Thuisaccu 192.168.1.51']);
    expect(names([], [])).toEqual([]);
  });

  it('a name of the user stays', () => {
    for (const name of ['Schuur', 'Thuisaccu schuur', 'Thuisaccu']) {
      expect(names([dev(name)])).toEqual([name]);
    }
  });
});

describe('buildManualPairDevice', () => {
  it('uses the identity serial as id and keeps model and firmware', () => {
    const identity: DeviceIdentity = {
      serial: 'AECC999',
      model: 'L5000',
      firmware: '1.2.3',
    };
    const device = buildManualPairDevice(
      { host: '192.168.1.50', port: 8080, name: '' },
      identity
    );
    expect(device.data.id).toBe('AECC999');
    expect(device.store.serial).toBe('AECC999');
    expect(device.settings.model).toBe('L5000');
    expect(device.settings.firmware).toBe('1.2.3');
    expect(device.name).toBe('Home battery 192.168.1.50');
    // 0.6.7: the maker's advice, for a battery added by hand as well.
    expect(device.settings.poll_interval).toBe(10);
  });

  it('falls back to host:port as id when identity is null, a Lunergy timeout', () => {
    const device = buildManualPairDevice(
      { host: '192.168.1.50', port: 8080, name: '' },
      null
    );
    expect(device.data.id).toBe('192.168.1.50:8080');
    expect(device.store.serial).toBeNull();
    expect(device.settings.model).toBeUndefined();
  });

  it('prefers the user-entered display name', () => {
    const device = buildManualPairDevice(
      { host: '192.168.1.50', port: 8080, name: 'Kitchen battery' },
      null
    );
    expect(device.name).toBe('Kitchen battery');
  });
});

describe('applyBrandSettings', () => {
  const base: PairListDevice = {
    name: 'Home battery 192.168.1.50',
    data: { id: '192.168.1.50:8080' },
    store: { serial: null },
    settings: { host: '192.168.1.50', port: 8080, poll_interval: 10 },
  };

  it('merges brand and power limits', () => {
    const result = applyBrandSettings(base, {
      brand: 'aeg',
      otherBrand: 'AEG Solarcube',
      model: '',
      modelId: 'other',
      maxChargePowerW: 1200,
      maxDischargePowerW: 1200,
    });
    // 0.7.2: as the list in Homey has it; the app reads the name beside it.
    expect(result.settings).toEqual({
      host: '192.168.1.50',
      port: 8080,
      poll_interval: 10,
      brand: 'other',
      other_brand: 'AEG Solarcube',
      max_charge_power: 1200,
      max_discharge_power: 1200,
    });
  });

  it('keeps an identity-derived model of another brand', () => {
    const withModel: PairListDevice = {
      ...base,
      settings: { ...base.settings, model: 'L5000' },
    };
    const result = applyBrandSettings(withModel, {
      brand: 'lunergy',
      otherBrand: 'Lunergy',
      model: '',
      modelId: 'other',
      maxChargePowerW: 800,
      maxDischargePowerW: 800,
    });
    expect(result.settings.model).toBe('L5000');
  });

  it('of a Sunpura the chosen model, and no other brand', () => {
    const result = applyBrandSettings(base, {
      brand: 'sunpura',
      otherBrand: '',
      model: 'S4800',
      modelId: 'S4800',
      maxChargePowerW: 800,
      maxDischargePowerW: 800,
    });
    expect(result.settings).toMatchObject({ brand: 'sunpura', model: 'S4800' });
    expect(result.settings).not.toHaveProperty('other_brand');
  });
});

describe('extractSelectedIds', () => {
  it('reads ids from an array of full device objects', () => {
    const data = [{ data: { id: 'a' } }, { data: { id: 'b' } }];
    expect(extractSelectedIds(data)).toEqual(['a', 'b']);
  });

  it('reads ids from an array of bare id strings', () => {
    expect(extractSelectedIds(['a', 'b'])).toEqual(['a', 'b']);
  });

  it('reads a single non-array item', () => {
    expect(extractSelectedIds({ data: { id: 'a' } })).toEqual(['a']);
  });

  it('ignores malformed entries', () => {
    expect(extractSelectedIds([{}, null, { data: {} }])).toEqual([]);
  });
});

describe('extractSelectedDevices', () => {
  it('resolves selected ids against the discovery cache', () => {
    const deviceA: PairListDevice = {
      name: 'A',
      data: { id: 'a' },
      store: { serial: null },
      settings: { host: '1.1.1.1', port: 8080, poll_interval: 10 },
    };
    const cache = new Map([['a', deviceA]]);
    expect(extractSelectedDevices(['a', 'unknown'], cache)).toEqual([deviceA]);
  });

  it('returns an empty array when nothing matches', () => {
    expect(extractSelectedDevices(['missing'], new Map())).toEqual([]);
  });
});

describe('findHostPortCollision', () => {
  function fakeDevice(name: string, settings: unknown): PairedDeviceLike {
    return { getName: () => name, getSettings: () => settings };
  }

  it('names the existing device using the same host and port', () => {
    const devices = [
      fakeDevice('Kitchen battery', { host: '192.168.1.50', port: 8080 }),
    ];
    expect(findHostPortCollision(devices, '192.168.1.50', 8080)).toBe(
      'Kitchen battery'
    );
  });

  it('returns null when no device matches', () => {
    const devices = [
      fakeDevice('Kitchen battery', { host: '192.168.1.51', port: 8080 }),
    ];
    expect(findHostPortCollision(devices, '192.168.1.50', 8080)).toBeNull();
  });

  it('returns null for an empty device list', () => {
    expect(findHostPortCollision([], '192.168.1.50', 8080)).toBeNull();
  });
});

describe('runConnectionProbe', () => {
  function fakeClient(overrides: Partial<ProbeClientLike> = {}): {
    client: ProbeClientLike;
    disconnect: ReturnType<typeof vi.fn>;
  } {
    const disconnect = vi.fn().mockResolvedValue(undefined);
    const client: ProbeClientLike = {
      connect: vi.fn().mockResolvedValue(undefined),
      getEnergyParameters: vi
        .fn()
        .mockResolvedValue({ SSumInfoList: { TotalPVPower: 100 } }),
      getDeviceIdentity: vi.fn().mockResolvedValue(null),
      disconnect,
      ...overrides,
    };
    return { client, disconnect };
  }

  it('reports connect_failed and still disconnects when connect throws', async () => {
    const { client, disconnect } = fakeClient({
      connect: vi.fn().mockRejectedValue(new Error('timeout')),
    });

    const outcome = await runConnectionProbe(client);

    expect(outcome).toEqual({ ok: false, reason: 'connect_failed' });
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('reports no_valid_data when getEnergyParameters returns null', async () => {
    const { client, disconnect } = fakeClient({
      getEnergyParameters: vi.fn().mockResolvedValue(null),
    });

    const outcome = await runConnectionProbe(client);

    expect(outcome).toEqual({ ok: false, reason: 'no_valid_data' });
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('reports no_valid_data when the frame does not parse', async () => {
    const { client, disconnect } = fakeClient({
      getEnergyParameters: vi.fn().mockResolvedValue({}),
    });

    const outcome = await runConnectionProbe(client);

    expect(outcome).toEqual({ ok: false, reason: 'no_valid_data' });
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('succeeds with the identity when everything responds', async () => {
    const identity: DeviceIdentity = { serial: 'AECC1' };
    const { client, disconnect } = fakeClient({
      getDeviceIdentity: vi.fn().mockResolvedValue(identity),
    });

    const outcome = await runConnectionProbe(client);

    expect(outcome).toEqual({ ok: true, identity });
    expect(disconnect).toHaveBeenCalledTimes(1);
  });

  it('succeeds with a null identity when getDeviceIdentity fails, a Lunergy timeout', async () => {
    const { client, disconnect } = fakeClient({
      getDeviceIdentity: vi.fn().mockRejectedValue(new Error('timeout')),
    });

    const outcome = await runConnectionProbe(client);

    expect(outcome).toEqual({ ok: true, identity: null });
    expect(disconnect).toHaveBeenCalledTimes(1);
  });
});

describe('verifyDiscoveredDevices', () => {
  function pairDevice(host: string, port = 8080): PairListDevice {
    return {
      name: `Home battery ${host}`,
      data: { id: `${host}:${port}` },
      store: { serial: null },
      settings: { host, port, poll_interval: 10 },
    };
  }

  it('returns null when every picked device answers as a battery', async () => {
    const probe = vi.fn(async (): Promise<ProbeOutcome> => ({
      ok: true,
      identity: null,
    }));

    const failure = await verifyDiscoveredDevices(
      [pairDevice('192.168.1.240')],
      probe
    );

    expect(failure).toBeNull();
    expect(probe).toHaveBeenCalledWith('192.168.1.240', 8080);
  });

  it('reports the device that gives no valid data, such as a P1 meter', async () => {
    const probe = vi.fn(async (host: string): Promise<ProbeOutcome> =>
      host === '192.168.1.241'
        ? { ok: false, reason: 'no_valid_data' }
        : { ok: true, identity: null }
    );

    const failure = await verifyDiscoveredDevices(
      [pairDevice('192.168.1.240'), pairDevice('192.168.1.241')],
      probe
    );

    expect(failure).toEqual({
      host: '192.168.1.241',
      port: 8080,
      reason: 'no_valid_data',
    });
  });

  it('stops at the first failure and probes nothing after it', async () => {
    const probe = vi.fn(async (): Promise<ProbeOutcome> => ({
      ok: false,
      reason: 'connect_failed',
    }));

    const failure = await verifyDiscoveredDevices(
      [pairDevice('192.168.1.241'), pairDevice('192.168.1.240')],
      probe
    );

    expect(failure?.reason).toBe('connect_failed');
    expect(probe).toHaveBeenCalledTimes(1);
  });

  it('returns null for an empty selection without probing', async () => {
    const probe = vi.fn(async (): Promise<ProbeOutcome> => ({
      ok: true,
      identity: null,
    }));
    expect(await verifyDiscoveredDevices([], probe)).toBeNull();
    expect(probe).not.toHaveBeenCalled();
  });
});

describe('planRepair', () => {
  function input(overrides: Partial<RepairPlanInput> = {}): RepairPlanInput {
    return {
      currentHost: '192.168.1.50',
      currentPort: 8080,
      submittedHost: '192.168.1.50',
      submittedPort: 8080,
      readingsAreFresh: true,
      ...overrides,
    };
  }

  it('probes when the host changed', () => {
    expect(planRepair(input({ submittedHost: '192.168.1.51' }))).toBe('probe');
  });

  it('probes when only the port changed', () => {
    expect(planRepair(input({ submittedPort: 8081 }))).toBe('probe');
  });

  it('probes a changed address even while the current session is stale', () => {
    expect(
      planRepair(
        input({ submittedHost: '192.168.1.51', readingsAreFresh: false })
      )
    ).toBe('probe');
  });

  // The regression: the device's own running session answers at this address,
  // and a probe would only take its one session slot away to learn that.
  it('skips the probe when the address is unchanged and readings are fresh', () => {
    expect(planRepair(input())).toBe('skip_probe');
  });

  it('hands the session over first when the address is unchanged and readings are stale', () => {
    expect(planRepair(input({ readingsAreFresh: false }))).toBe(
      'release_probe_rebind'
    );
  });

  it('treats a retyped hostname as unchanged despite case and whitespace', () => {
    expect(
      planRepair(
        input({ currentHost: 'Aecc.local', submittedHost: ' aecc.LOCAL ' })
      )
    ).toBe('skip_probe');
  });
});

describe('repairFreshnessWindowS', () => {
  it('allows three poll intervals', () => {
    expect(repairFreshnessWindowS(20)).toBe(60);
  });

  it('never drops below a 30 second floor', () => {
    expect(repairFreshnessWindowS(5)).toBe(30);
  });
});

describe('runRepair', () => {
  const ok: ProbeOutcome = { ok: true, identity: null };

  function fakeRunner(outcome: ProbeOutcome = ok): {
    runner: RepairRunner;
    releaseSession: ReturnType<typeof vi.fn>;
    probe: ReturnType<typeof vi.fn>;
    rebind: ReturnType<typeof vi.fn>;
  } {
    const releaseSession = vi.fn().mockResolvedValue(undefined);
    const probe = vi.fn().mockResolvedValue(outcome);
    const rebind = vi.fn().mockResolvedValue(undefined);
    return {
      runner: { releaseSession, probe, rebind },
      releaseSession,
      probe,
      rebind,
    };
  }

  function input(overrides: Partial<RepairPlanInput> = {}): RepairPlanInput {
    return {
      currentHost: '192.168.1.50',
      currentPort: 8080,
      submittedHost: '192.168.1.50',
      submittedPort: 8080,
      readingsAreFresh: true,
      ...overrides,
    };
  }

  // The defect: repairing a healthy device to the address it already polls
  // used to probe against that device's own live socket, lose the fight for
  // the single session slot, and report a failure with nothing wrong.
  it('never touches the session when a healthy device is repaired to its own address', async () => {
    const { runner, releaseSession, probe, rebind } = fakeRunner();

    await expect(runRepair(input(), runner)).resolves.toBeNull();

    expect(probe).not.toHaveBeenCalled();
    expect(releaseSession).not.toHaveBeenCalled();
    expect(rebind).not.toHaveBeenCalled();
  });

  it('probes a changed address without handing the old session over', async () => {
    const { runner, releaseSession, probe, rebind } = fakeRunner();

    await expect(
      runRepair(input({ submittedHost: '192.168.1.51' }), runner)
    ).resolves.toEqual(ok);

    expect(releaseSession).not.toHaveBeenCalled();
    expect(probe).toHaveBeenCalledWith('192.168.1.51', 8080);
    expect(rebind).toHaveBeenCalledWith('192.168.1.51', 8080);
  });

  it('hands the session over before probing a stale device at its own address', async () => {
    const { runner, releaseSession, probe, rebind } = fakeRunner();

    await expect(
      runRepair(input({ readingsAreFresh: false }), runner)
    ).resolves.toEqual(ok);

    expect(releaseSession).toHaveBeenCalledTimes(1);
    expect(probe).toHaveBeenCalledWith('192.168.1.50', 8080);
    expect(rebind).toHaveBeenCalledTimes(1);
  });

  it('restores the session at the old address when the probe fails', async () => {
    const failure: ProbeOutcome = { ok: false, reason: 'connect_failed' };
    const { runner, rebind } = fakeRunner(failure);

    await expect(
      runRepair(input({ readingsAreFresh: false, submittedPort: 8080 }), runner)
    ).resolves.toEqual(failure);

    expect(rebind).toHaveBeenCalledTimes(1);
    expect(rebind).toHaveBeenCalledWith('192.168.1.50', 8080);
  });

  it('restores the session at the old address when the probe throws', async () => {
    const { runner, rebind } = fakeRunner();
    runner.probe = vi.fn().mockRejectedValue(new Error('boom'));

    await expect(
      runRepair(input({ readingsAreFresh: false }), runner)
    ).rejects.toThrow('boom');

    expect(rebind).toHaveBeenCalledWith('192.168.1.50', 8080);
  });

  it('leaves a failed probe of a changed address alone, the old session is untouched', async () => {
    const failure: ProbeOutcome = { ok: false, reason: 'no_valid_data' };
    const { runner, releaseSession, rebind } = fakeRunner(failure);

    await expect(
      runRepair(input({ submittedHost: '192.168.1.51' }), runner)
    ).resolves.toEqual(failure);

    expect(releaseSession).not.toHaveBeenCalled();
    expect(rebind).not.toHaveBeenCalled();
  });
});
