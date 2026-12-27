import { describe, expect, it } from 'vitest';
import {
  RENAMED_CAPABILITIES,
  migrateRenamedCapabilities,
  type CapabilityHost,
} from './capability-rename';

class FakeDevice implements CapabilityHost {
  values = new Map<string, unknown>();
  calls: string[] = [];
  failOn: string | null = null;

  constructor(initial: Record<string, unknown>) {
    for (const [id, value] of Object.entries(initial))
      this.values.set(id, value);
  }

  hasCapability(id: string): boolean {
    return this.values.has(id);
  }
  async addCapability(id: string): Promise<void> {
    this.calls.push(`add ${id}`);
    if (this.failOn === `add ${id}`) throw new Error('boom');
    this.values.set(id, null);
  }
  async removeCapability(id: string): Promise<void> {
    this.calls.push(`remove ${id}`);
    this.values.delete(id);
  }
  getCapabilityValue(id: string): unknown {
    return this.values.get(id) ?? null;
  }
  async setCapabilityValue(id: string, value: unknown): Promise<void> {
    this.calls.push(`set ${id}=${String(value)}`);
    this.values.set(id, value);
  }
}

describe('RENAMED_CAPABILITIES', () => {
  it('leaves no new id with the aecc prefix', () => {
    for (const [, newId] of RENAMED_CAPABILITIES) {
      expect(newId.startsWith('aecc')).toBe(false);
    }
  });
});

describe('migrateRenamedCapabilities', () => {
  it('adds the new id, carries the value over, then removes the old id', async () => {
    const device = new FakeDevice({ aecc_min_soc: 10, measure_power: 5 });
    const moved = await migrateRenamedCapabilities(
      device,
      RENAMED_CAPABILITIES,
      () => {}
    );
    expect(moved).toEqual(['aecc_min_soc']);
    expect(device.calls).toEqual([
      'add battery_min_soc',
      'set battery_min_soc=10',
      'remove aecc_min_soc',
    ]);
    expect(device.values.get('battery_min_soc')).toBe(10);
    expect(device.hasCapability('aecc_min_soc')).toBe(false);
    expect(device.values.get('measure_power')).toBe(5);
  });

  it('moves all four on a device paired before 0.2.1', async () => {
    const device = new FakeDevice({
      aecc_min_soc: 10,
      aecc_max_soc: 100,
      aecc_last_update: '2026-12-03 11:13:22',
      aecc_signal_strength: -78,
    });
    const moved = await migrateRenamedCapabilities(
      device,
      RENAMED_CAPABILITIES,
      () => {}
    );
    expect(moved).toHaveLength(4);
    expect([...device.values.keys()].sort()).toEqual([
      'battery_last_update',
      'battery_max_soc',
      'battery_min_soc',
      'battery_wifi_signal',
    ]);
    expect(device.values.get('battery_wifi_signal')).toBe(-78);
  });

  it('does nothing on a device that already has the new ids', async () => {
    const device = new FakeDevice({ battery_min_soc: 15 });
    const moved = await migrateRenamedCapabilities(
      device,
      RENAMED_CAPABILITIES,
      () => {}
    );
    expect(moved).toEqual([]);
    expect(device.calls).toEqual([]);
  });

  it('does not write a null value, but still swaps the id', async () => {
    const device = new FakeDevice({ aecc_last_update: null });
    await migrateRenamedCapabilities(device, RENAMED_CAPABILITIES, () => {});
    expect(device.calls).toEqual([
      'add battery_last_update',
      'remove aecc_last_update',
    ]);
  });

  it('keeps the old id and goes on with the next one when a step fails', async () => {
    const device = new FakeDevice({ aecc_min_soc: 10, aecc_max_soc: 90 });
    device.failOn = 'add battery_min_soc';
    const errors: string[] = [];
    const moved = await migrateRenamedCapabilities(
      device,
      RENAMED_CAPABILITIES,
      message => errors.push(message)
    );
    expect(moved).toEqual(['aecc_max_soc']);
    expect(device.hasCapability('aecc_min_soc')).toBe(true);
    expect(errors).toEqual([
      'Could not rename capability aecc_min_soc to battery_min_soc',
    ]);
  });
});
