import { afterEach, describe, expect, it, vi } from 'vitest';
import {
  HomeyMemory,
  MEM_HOMEY_KEEP_MS,
  MEM_HOMEY_REST_MS,
  MEM_HOMEY_WAIT_MS,
  memHomeyId,
  parseMemHomey,
} from './mem-homey';

/**
 * 0.6.3: the app's memory as Homey measures it. The form of the answer is
 * not confirmed on a real Homey: what is not understood gives nothing.
 */

const NOW_MS = Date.parse('2026-12-22T10:02:00Z');
const NOW = NOW_MS / 1000;
const iso = (s: number): string => new Date(s * 1000).toISOString();
const list = (from: number, step: number, values: Array<number | null>) =>
  values.map((v, i) => ({ t: iso(from + i * step), v }));

const DAY = { values: list(NOW - 720, 300, [118.24, 120, 124.04]) };
const WEEK = {
  values: list(NOW - 5 * 3600, 3600, [0, 93.5, 102, null, 106.44]),
};

describe('the two answers of Homey in one', () => {
  it('the last block of 5 minutes, and the hours without a restart (0)', () => {
    expect(parseMemHomey(DAY, WEEK, NOW)).toEqual({
      nowMb: 124,
      nowAtS: NOW - 120,
      nowMin: 5,
      fromS: NOW - 7 * 86_400,
      toS: NOW,
      stepS: 3600,
      points: [
        [NOW - 4 * 3600, 93.5],
        [NOW - 3 * 3600, 102],
        [NOW - 3600, 106.4],
      ],
    });
  });

  it('other likely forms: a bare list, entries, seconds, and bytes', () => {
    const bytes = 124 * 1_048_576;
    const week = [{ time: NOW - 3600, value: bytes }];
    for (const day of [
      [{ time: NOW - 60, value: bytes }],
      { entries: [{ date: NOW_MS - 60_000, value: bytes }] },
    ]) {
      const m = parseMemHomey(day, week, NOW)!;
      expect([m.nowMb, m.nowAtS]).toEqual([124, NOW - 60]);
      expect(m.points).toEqual([[NOW - 3600, 124]]);
    }
  });

  it('one of the two is enough', () => {
    const line = parseMemHomey(null, WEEK, NOW)!;
    expect(line.nowMb).toBeNull();
    expect(line.points).toHaveLength(3);
    const only = parseMemHomey(DAY, 'x', NOW)!;
    expect(only.nowMb).toBe(124);
    expect(only.points).toEqual([]);
  });

  it('a block of an hour ago is not "now", the last one before a 0 is', () => {
    const old = { values: list(NOW - 3600, 300, [120]) };
    expect(parseMemHomey(old, null, NOW)).toBeNull();
    const restart = { values: list(NOW - 720, 300, [118, 121, 0]) };
    expect(parseMemHomey(restart, null, NOW)!.nowMb).toBe(121);
  });

  it('nothing for what it does not understand', () => {
    for (const raw of [
      null,
      undefined,
      'ok',
      7,
      {},
      [],
      { values: {} },
      { values: [null, 3, 'x', {}, { t: 'soon', v: 120 }] },
      { values: [{ t: iso(NOW - 60), v: '120' }] },
      // kilobytes or gigabytes: not a unit it knows
      { values: [{ t: iso(NOW - 60), v: 126_976 }] },
      { values: [{ t: iso(NOW - 60), v: 0.12 }] },
      { values: [{ t: iso(NOW + 86_400), v: 120 }] },
    ]) {
      expect(parseMemHomey(raw, raw, NOW)).toBeNull();
    }
  });
});

describe('asking Homey', () => {
  afterEach(() => vi.useRealTimers());

  function setup(answer: (resolution: string) => Promise<unknown>) {
    let now = NOW_MS;
    let open = 0;
    let most = 0;
    const asked: string[] = [];
    const log = vi.fn();
    const mem = new HomeyMemory({
      read: async resolution => {
        asked.push(resolution);
        most = Math.max(most, ++open);
        try {
          return await answer(resolution);
        } finally {
          open--;
        }
      },
      now: () => now,
      log,
    });
    return {
      mem,
      asked,
      log,
      most: () => most,
      pass: (ms: number) => (now += ms),
    };
  }
  const good = async (r: string) => (r === 'last7Days' ? WEEK : DAY);

  it('two requests, one after the other, then kept for 5 minutes', async () => {
    const t = setup(good);
    const both = await Promise.all([t.mem.get(), t.mem.get()]);
    expect(both.map(m => m?.nowMb)).toEqual([124, 124]);
    expect(t.asked).toEqual(['last24Hours', 'last7Days']);
    expect(t.most()).toBe(1);
    t.pass(MEM_HOMEY_KEEP_MS - 1);
    await t.mem.get();
    expect(t.asked).toHaveLength(2);
    t.pass(1);
    await t.mem.get();
    expect(t.asked).toHaveLength(4);
    expect(t.log).not.toHaveBeenCalled();
  });

  it('refused: nothing, 10 minutes rest, and told once', async () => {
    const t = setup(async () => {
      throw new Error('HTTP 403 at http://192.168.1.5:80');
    });
    expect(await t.mem.get()).toBeNull();
    t.pass(MEM_HOMEY_REST_MS - 1);
    expect(await t.mem.get()).toBeNull();
    expect(t.asked).toHaveLength(2);
    t.pass(1);
    expect(await t.mem.get()).toBeNull();
    expect(t.asked).toHaveLength(4);
    expect(t.log).toHaveBeenCalledTimes(1);
    expect(t.log.mock.calls[0]![0]).toMatch(/HTTP 403/);
    expect(t.log.mock.calls[0]![0]).not.toContain('192.168');
  });

  it('not understood: the names of the fields in the log, no values', async () => {
    const t = setup(async () => ({ series: [120], unit: 'secret' }));
    expect(await t.mem.get()).toBeNull();
    expect(t.log).toHaveBeenCalledTimes(1);
    expect(t.log.mock.calls[0]![0]).toContain('{series, unit}');
    expect(t.log.mock.calls[0]![0]).not.toMatch(/120|secret/);
  });

  it('slow: the page does not wait for it, the next ask has it', async () => {
    vi.useFakeTimers();
    let go = () => {};
    const gate = new Promise<void>(resolve => (go = resolve));
    const t = setup(async r => {
      await gate;
      return good(r);
    });
    const first = t.mem.get();
    await vi.advanceTimersByTimeAsync(MEM_HOMEY_WAIT_MS);
    expect(await first).toBeNull();
    go();
    await vi.advanceTimersByTimeAsync(0);
    expect((await t.mem.get())?.nowMb).toBe(124);
    expect(t.asked).toHaveLength(2);
  });

  it('slow later on: what it just had, never something old', async () => {
    vi.useFakeTimers();
    let slow = false;
    const t = setup(r => (slow ? new Promise(() => {}) : good(r)));
    await t.mem.get();
    slow = true;
    const ask = async () => {
      const p = t.mem.get();
      await vi.advanceTimersByTimeAsync(MEM_HOMEY_WAIT_MS);
      return p;
    };
    t.pass(MEM_HOMEY_KEEP_MS + 60_000);
    expect((await ask())?.nowMb).toBe(124);
    t.pass(3 * 3_600_000);
    expect(await ask()).toBeNull();
    // Still one request in progress, not one per ask.
    expect(t.asked).toHaveLength(3);
  });

  it('the log of this app', () => {
    expect(memHomeyId('nl.syscheck.ems')).toBe(
      'homey:manager:apps:nl.syscheck.ems-mem'
    );
  });
});
