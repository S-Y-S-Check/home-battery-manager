import { describe, expect, it } from 'vitest';
import type { DeviceSnapshot } from '../webapi/devices';
import { EXEC_CONFIG, fastCheck, type ExecState } from './exec';
import { minuteGridW, minuteMeters } from './minute-grid';

/** 0.6.9: the grid power of the minute check while a meter is away (P1-2). */

const NOW = Date.parse('2026-12-24T08:02:00Z');
const ref = (deviceId: string) => ({ deviceId, capability: 'measure_power' });
const A = ref('a');
const METERS = [A, ref('b'), ref('c')];

function meter(
  id: string,
  value: unknown,
  available = true,
  ageMs = 2_000
): DeviceSnapshot {
  return {
    id,
    name: id,
    available,
    capabilities: {
      measure_power: {
        id: 'measure_power',
        type: 'number',
        value,
        lastUpdated: new Date(NOW - ageMs).toISOString(),
      },
    },
  } as unknown as DeviceSnapshot;
}

async function look(
  devices: Record<string, DeviceSnapshot | null | Error>,
  inUse = A
): Promise<{ w: number | null; asked: string[] }> {
  const asked: string[] = [];
  const w = await minuteGridW(
    inUse,
    () => METERS,
    async id => {
      asked.push(id);
      const d = devices[id] ?? null;
      if (d instanceof Error) throw d;
      return d;
    },
    () => NOW
  );
  return { w, asked };
}

describe('minuteGridW', () => {
  it('a healthy meter: its value, and no other meter is asked', async () => {
    for (const w of [3000, 0, -450]) {
      expect(await look({ a: meter('a', w), b: meter('b', 1) })).toEqual({
        w,
        asked: ['a'],
      });
    }
    // Old but available: the failover decides about that (10 minutes).
    const old = { a: meter('a', 3000, true, 3_600_000), b: meter('b', 1) };
    expect(await look(old)).toEqual({ w: 3000, asked: ['a'] });
  });

  it('away: the first meter that is all right, in the command of the user', async () => {
    const a = meter('a', 3000, false);
    const b = meter('b', 8000);
    const c = meter('c', 7990);
    expect((await look({ a, b, c })).w).toBe(8000);
    expect((await look({ a, b: meter('b', 5, false), c })).w).toBe(7990);
    expect((await look({ a, b: meter('b', null), c })).w).toBe(7990);
    expect((await look({ a, b: meter('b', 5, true, 660_000), c })).w).toBe(
      7990
    );
    expect((await look({ a, b: new Error('gone'), c })).w).toBe(7990);
    expect((await look({ a: null, b, c })).w).toBe(8000);
    expect((await look({ a: meter('a', null), b, c })).w).toBe(8000);
    // The backup was in use and is away now: back to the first.
    const back = { a: meter('a', 7000), b: meter('b', 5, false), c };
    expect((await look(back, METERS[1])).w).toBe(7000);
  });

  it('none: no reading, never the last value of a meter that is gone', async () => {
    expect((await look({ a: meter('a', 3000, false) })).w).toBeNull();
  });

  it('0.7.1: the battery’s own reading of the grid comes last, once', () => {
    const own = { deviceId: 'bat', capability: 'measure_power.grid' };
    expect(minuteMeters(METERS, 'bat')).toEqual([...METERS, own]);
    expect(minuteMeters([own, ...METERS], 'bat')).toEqual([own, ...METERS]);
    expect(minuteMeters(METERS, null)).toEqual(METERS);
    expect(minuteMeters([], 'bat')).toEqual([own]);
  });

  it('Homey does not answer: fails as before, no other meter is taken', async () => {
    await expect(
      look({ a: new Error('timeout'), b: meter('b', 8000) })
    ).rejects.toThrow('timeout');
  });

  it('the overload check sees 8000 W behind a meter that kept 3000 W', async () => {
    const state = { mode: 'homey', sp: 2400, a: 'CHARGE_MAX' } as ExecState;
    const check = (p1W: number | null) =>
      fastCheck(
        { nowMs: NOW, p1W, socketW: 2430, emsOn: true, mode: 'homey' },
        state,
        null,
        EXEC_CONFIG
      ).result;
    const devices = { a: meter('a', 3000, false), b: meter('b', 8000) };
    expect(check(3000)).toBe('ok');
    expect(check((await look(devices)).w)).toBe('overload');
    expect(check((await look({ a: devices.a })).w)).toBe('missing');
  });
});
