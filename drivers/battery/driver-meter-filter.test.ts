// 0.5.0: the battery list leaves out what is positively a P1 meter.
// Kept apart from driver.test.ts so the existing pairing tests stay as
// they were.
import { describe, expect, it, vi } from 'vitest';
import type Homey from 'homey';
import {
  discoveredDeviceType,
  mapDiscoveryResultToPairDevice,
  withoutKnownMeters,
  type DiscoveredBatteryCandidate,
} from './driver-pairing';

function mdns(address: string, txt: object): Homey.DiscoveryResultMDNSSD {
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

function candidate(
  address: string,
  txt: Record<string, unknown>
): DiscoveredBatteryCandidate {
  const result = mdns(address, { s_port: '8080', ...txt });
  return {
    device: mapDiscoveryResultToPairDevice(result),
    deviceType: discoveredDeviceType(result),
  };
}

const NO_METERS = new Set<string>();

describe('discoveredDeviceType', () => {
  it('reads s_type from the TXT record', () => {
    expect(discoveredDeviceType(mdns('192.168.1.10', { s_type: '131' }))).toBe(
      131
    );
    expect(discoveredDeviceType(mdns('192.168.1.10', {}))).toBeNull();
  });
});

describe('withoutKnownMeters', () => {
  it('offers battery types and entries without a type unchanged, without probing them', async () => {
    const isMeterAt = vi.fn(async () => true);
    const candidates = [
      candidate('192.168.1.10', { s_sn: 'BAT-1', s_type: '131' }),
      candidate('192.168.1.11', { s_sn: 'BAT-2' }),
      candidate('192.168.1.12', { s_sn: 'BAT-3', s_type: 'x' }),
    ];
    const { devices, hiddenAsMeter } = await withoutKnownMeters(
      candidates,
      NO_METERS,
      isMeterAt
    );
    expect(devices).toEqual(candidates.map(c => c.device));
    expect(hiddenAsMeter).toBe(0);
    expect(isMeterAt).not.toHaveBeenCalled();
  });

  it('leaves out another type only when its page answers like a P1 meter', async () => {
    const isMeterAt = vi.fn(async (host: string) => host === '192.168.1.20');
    const meter = candidate('192.168.1.20', { s_sn: 'MDNS-SN', s_type: '50' });
    const other = candidate('192.168.1.30', { s_sn: 'OTHER', s_type: '120' });
    const { devices, hiddenAsMeter } = await withoutKnownMeters(
      [meter, other],
      NO_METERS,
      isMeterAt
    );
    expect(devices).toEqual([other.device]);
    expect(hiddenAsMeter).toBe(1);
    expect(isMeterAt.mock.calls.map(c => c[0])).toEqual([
      '192.168.1.20',
      '192.168.1.30',
    ]);
  });

  it('offers the entry when the probe fails', async () => {
    const entry = candidate('192.168.1.20', { s_sn: 'X', s_type: '50' });
    const { devices } = await withoutKnownMeters(
      [entry],
      NO_METERS,
      async () => {
        throw new Error('boom');
      }
    );
    expect(devices).toEqual([entry.device]);
  });

  it('never offers an entry whose serial belongs to a paired P1 meter', async () => {
    const isMeterAt = vi.fn(async () => false);
    const paired = candidate('192.168.1.20', {
      s_sn: 'MDNS-SN',
      s_type: '131',
    });
    const untyped = candidate('192.168.1.21', { s_sn: 'MDNS-SN' });
    const battery = candidate('192.168.1.10', { s_sn: 'BAT-1', s_type: '131' });
    const { devices, hiddenAsMeter } = await withoutKnownMeters(
      [paired, battery, untyped],
      new Set(['MDNS-SN']),
      isMeterAt
    );
    expect(devices).toEqual([battery.device]);
    expect(hiddenAsMeter).toBe(2);
    expect(isMeterAt).not.toHaveBeenCalled();
  });

  it('keeps the discovery order', async () => {
    const list = [
      candidate('192.168.1.13', { s_sn: 'C', s_type: '50' }),
      candidate('192.168.1.11', { s_sn: 'A' }),
      candidate('192.168.1.12', { s_sn: 'B', s_type: '85' }),
    ];
    // The slowest probe comes first; the result must not be reordered.
    const isMeterAt = async (): Promise<boolean> => {
      await new Promise(resolve => setTimeout(resolve, 5));
      return false;
    };
    const { devices } = await withoutKnownMeters(list, NO_METERS, isMeterAt);
    expect(devices.map(d => d.store.serial)).toEqual(['C', 'A', 'B']);
  });
});
