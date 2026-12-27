import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import sample from '../../test/fixtures/p1meter-smeter.json';
import type { P1Fetch, P1FetchResponse } from './client';
import { P1_PACE_WINDOW_MS } from './interval';
import {
  frameKey,
  nextPollDelayMs,
  P1_MAX_BACKOFF_MS,
  P1_POLL_INTERVAL_MS,
  P1_UNAVAILABLE_AFTER_MS,
  P1Poller,
  pollDelayMs,
  type P1PollerDeps,
  type P1Problem,
} from './poller';
import {
  P1_REBASE_AFTER_FRAMES,
  P1_REBASE_AFTER_MS,
  parseP1Frame,
  type P1Details,
  type P1Reading,
} from './reading';

type Answer =
  | { kind: 'json'; status?: Record<string, unknown> }
  | { kind: 'body'; body: string }
  | { kind: 'down' }
  | { kind: 'hang' };

function body(status: Record<string, unknown> = {}): string {
  const copy = JSON.parse(JSON.stringify(sample)) as {
    device: { status: Record<string, unknown> };
  };
  Object.assign(copy.device.status, status);
  return JSON.stringify(copy);
}

interface Harness {
  deps: P1PollerDeps;
  readings: P1Reading[];
  events: string[];
  logs: string[];
  calls: string[];
  /** What the meter answers from now on (until changed). */
  answer(a: Answer): void;
}

function harness(): Harness {
  let current: Answer = { kind: 'json' };
  const readings: P1Reading[] = [];
  const events: string[] = [];
  const logs: string[] = [];
  const calls: string[] = [];
  const fetchFn: P1Fetch = (url, init) => {
    calls.push(url);
    const a = current;
    if (a.kind === 'down') return Promise.reject(new Error('EHOSTUNREACH'));
    if (a.kind === 'hang') {
      return new Promise((_resolve, reject) => {
        init.signal.addEventListener('abort', () =>
          reject(new Error('aborted'))
        );
      });
    }
    const text = a.kind === 'json' ? body(a.status) : a.body;
    return Promise.resolve<P1FetchResponse>({
      ok: true,
      status: 200,
      text: async () => text,
    });
  };
  const deps: P1PollerDeps = {
    fetch: fetchFn,
    now: () => Date.now(),
    setTimeout: (handler, ms) => setTimeout(handler, ms),
    clearTimeout: handle =>
      clearTimeout(handle as ReturnType<typeof setTimeout>),
    onReading: async r => {
      readings.push(r);
    },
    onAvailable: async () => {
      events.push('available');
    },
    onUnavailable: async (problem: P1Problem) => {
      events.push(`unavailable:${problem}`);
    },
    log: message => logs.push(message),
    error: message => logs.push(`ERROR ${message}`),
  };
  return {
    deps,
    readings,
    events,
    logs,
    calls,
    answer: a => {
      current = a;
    },
  };
}

const ADDRESS = { host: '192.168.1.20', port: 80 };

beforeEach(() => {
  vi.useFakeTimers();
  vi.setSystemTime(Date.UTC(2026, 11, 17, 12, 0, 0));
});

afterEach(() => {
  vi.useRealTimers();
});

describe('nextPollDelayMs', () => {
  it('polls every 10 s, then backs off to at most 60 s', () => {
    expect([0, 1, 2, 3, 4, 5, 6, 50].map(nextPollDelayMs)).toEqual([
      10_000, 10_000, 10_000, 20_000, 40_000, 60_000, 60_000, 60_000,
    ]);
    expect(nextPollDelayMs(1000)).toBe(P1_MAX_BACKOFF_MS);
  });
});

describe('P1Poller', () => {
  it('polls right away and then every 10 s', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toEqual(['http://192.168.1.20:80/']);
    expect(h.events).toEqual(['available']);
    expect(h.readings[0]?.powerW).toBe(3);

    await vi.advanceTimersByTimeAsync(P1_POLL_INTERVAL_MS * 3);
    expect(h.calls).toHaveLength(4);
    expect(h.readings).toHaveLength(4);
    // Available is said once, not on every reading.
    expect(h.events).toEqual(['available']);
    poller.stop();
  });

  it('becomes unavailable about a minute after the last good reading', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    h.answer({ kind: 'down' });

    await vi.advanceTimersByTimeAsync(P1_UNAVAILABLE_AFTER_MS - 1);
    expect(h.events).toEqual(['available']);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.events).toEqual(['available', 'unavailable:unreachable']);
    poller.stop();
  });

  it('says unavailable in time even when a poll hangs until its time limit', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    h.answer({ kind: 'hang' });
    await vi.advanceTimersByTimeAsync(P1_UNAVAILABLE_AFTER_MS + 10_000);
    expect(h.events).toContain('unavailable:unreachable');
    poller.stop();
  });

  it('becomes unavailable when no good reading ever came', async () => {
    const h = harness();
    h.answer({ kind: 'down' });
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(P1_UNAVAILABLE_AFTER_MS);
    expect(h.events).toEqual(['unavailable:unreachable']);
    poller.stop();
  });

  it('backs off while the meter does not answer, and recovers on the next good frame', async () => {
    const h = harness();
    h.answer({ kind: 'down' });
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    // 10 minutes of silence: with a 60 s maximum pause that is far fewer
    // than 60 polls.
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.calls.length).toBeLessThan(20);
    expect(h.calls.length).toBeGreaterThan(8);

    h.answer({ kind: 'json' });
    await vi.advanceTimersByTimeAsync(P1_MAX_BACKOFF_MS);
    expect(h.events).toEqual(['unavailable:unreachable', 'available']);
    expect(h.logs).toContain('P1 meter: readings again');

    // Back to every 10 s.
    const before = h.calls.length;
    await vi.advanceTimersByTimeAsync(P1_POLL_INTERVAL_MS * 2);
    expect(h.calls.length - before).toBe(2);
    poller.stop();
  });

  it('ignores a garbage frame and keeps the last good reading', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);

    h.answer({ kind: 'json', status: { Positive_total_electric: 5 } });
    await vi.advanceTimersByTimeAsync(P1_POLL_INTERVAL_MS);
    h.answer({ kind: 'body', body: '<html>busy</html>' });
    await vi.advanceTimersByTimeAsync(P1_POLL_INTERVAL_MS);
    h.answer({ kind: 'json', status: { total_power: 'x' } });
    await vi.advanceTimersByTimeAsync(P1_POLL_INTERVAL_MS);

    expect(h.readings).toHaveLength(1);
    expect(h.events).toEqual(['available']);

    h.answer({ kind: 'json', status: { total_power: -400 } });
    await vi.advanceTimersByTimeAsync(P1_POLL_INTERVAL_MS);
    expect(h.readings.map(r => r.powerW)).toEqual([3, -400]);
    poller.stop();
  });

  it('says "invalid" when the meter keeps sending values that do not add up', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    h.answer({ kind: 'json', status: { Reverse_total_electric: 1 } });
    await vi.advanceTimersByTimeAsync(P1_UNAVAILABLE_AFTER_MS);
    expect(h.events).toEqual(['available', 'unavailable:invalid']);
    // Logged once, not every 10 s.
    expect(
      h.logs.filter(l => l.startsWith('P1 meter: frame ignored'))
    ).toHaveLength(1);
    poller.stop();
  });

  it('updates the message when the reason changes, without repeating it', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    h.answer({ kind: 'body', body: 'not json' });
    await vi.advanceTimersByTimeAsync(P1_UNAVAILABLE_AFTER_MS * 2);
    h.answer({ kind: 'down' });
    await vi.advanceTimersByTimeAsync(P1_UNAVAILABLE_AFTER_MS * 2);
    expect(h.events).toEqual([
      'available',
      'unavailable:invalid',
      'unavailable:unreachable',
    ]);
    poller.stop();
  });

  it('takes new counters after a meter was replaced', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    h.answer({
      kind: 'json',
      status: {
        Positive_total_electric: 1,
        Reverse_total_electric: 0,
        Off_peak_Positive_electric: 0.5,
        Flat_section_Positive_electric: 0.5,
        Off_peak_Reverse_electric: 0,
        Flat_section_Reverse_electric: 0,
      },
    });
    await vi.advanceTimersByTimeAsync(
      P1_POLL_INTERVAL_MS * P1_REBASE_AFTER_FRAMES
    );
    expect(h.readings.at(-1)?.counters.consumed).toBe(1);
    expect(h.events).toEqual(['available', 'unavailable:invalid', 'available']);
    expect(h.logs.some(l => l.includes('meter replaced or reset'))).toBe(true);
    poller.stop();
  });

  it('never writes all-zero counters over the real totals, however long they last', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    h.answer({
      kind: 'json',
      status: {
        total_power: 0,
        la_power: 0,
        Positive_total_electric: 0,
        Reverse_total_electric: 0,
        Off_peak_Positive_electric: 0,
        Flat_section_Positive_electric: 0,
        Off_peak_Reverse_electric: 0,
        Flat_section_Reverse_electric: 0,
      },
    });
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(h.readings).toHaveLength(1);
    expect(h.events).toEqual(['available', 'unavailable:invalid']);

    h.answer({ kind: 'json' });
    await vi.advanceTimersByTimeAsync(P1_POLL_INTERVAL_MS);
    expect(h.readings.at(-1)?.counters.consumed).toBe(26867.448);
    expect(h.events.at(-1)).toBe('available');
    poller.stop();
  });

  it('restored counters catch a garbage first frame after a restart', async () => {
    const h = harness();
    h.answer({ kind: 'json', status: { Positive_total_electric: 2 } });
    const poller = new P1Poller(h.deps, ADDRESS, {
      consumed: { kWh: 26867.448, atMs: null },
    });
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.readings).toHaveLength(0);
    poller.stop();
  });

  it('0.6.9: zeros of a reader that has no telegram yet are not shown', async () => {
    const h = harness();
    const zeros = Object.fromEntries(
      Object.entries(sample.device.status).map(([k, v]) => [
        k,
        typeof v === 'number' ? 0 : v,
      ])
    );
    h.answer({ kind: 'json', status: zeros });
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(2 * 60_000);
    expect(h.readings).toHaveLength(0);
    expect(h.events).toEqual(['unavailable:invalid']);
    h.answer({ kind: 'json' });
    await vi.advanceTimersByTimeAsync(P1_POLL_INTERVAL_MS);
    expect(h.readings.map(r => r.counters.consumed)).toEqual([26867.448]);
    expect(h.events.at(-1)).toBe('available');
    poller.stop();
  });

  it('stops polling on stop() and drops an answer that arrives after it', async () => {
    const h = harness();
    h.answer({ kind: 'hang' });
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    poller.stop();
    await vi.advanceTimersByTimeAsync(10 * 60_000);
    expect(h.calls).toHaveLength(1);
    expect(h.events).toEqual([]);
    expect(poller.isRunning).toBe(false);
  });

  it('moves to a new address at once and forgets the old counters', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);

    // Another meter with lower counters: not a "drop", it is a new meter.
    h.answer({ kind: 'json', status: { Positive_total_electric: 10 } });
    poller.setAddress({ host: '192.168.1.30', port: 8080 });
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls.at(-1)).toBe('http://192.168.1.30:8080/');
    expect(h.readings.at(-1)?.counters.consumed).toBe(10);
    poller.stop();
  });

  it('does not deliver an answer of the old address after a change', async () => {
    const h = harness();
    h.answer({ kind: 'hang' });
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    poller.setAddress({ host: '192.168.1.30', port: 80 });
    h.answer({ kind: 'json' });
    await vi.advanceTimersByTimeAsync(10_000);
    // Only the new address delivered; the hung old poll timed out unseen.
    expect(h.readings.length).toBeGreaterThan(0);
    expect(h.events).toEqual(['available']);
    poller.stop();
  });

  it('keeps polling when handling a reading throws', async () => {
    const h = harness();
    let first = true;
    h.deps.onReading = async () => {
      if (first) {
        first = false;
        throw new Error('capability write failed');
      }
    };
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(P1_POLL_INTERVAL_MS);
    expect(h.calls).toHaveLength(2);
    expect(h.logs.some(l => l.startsWith('ERROR'))).toBe(true);
    poller.stop();
  });

  it('never logs the address or the serial number', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    h.answer({ kind: 'down' });
    await vi.advanceTimersByTimeAsync(P1_UNAVAILABLE_AFTER_MS);
    h.answer({ kind: 'json', status: { Positive_total_electric: 1 } });
    await vi.advanceTimersByTimeAsync(P1_UNAVAILABLE_AFTER_MS * 6);
    expect(h.logs.length).toBeGreaterThan(0);
    for (const line of h.logs) {
      expect(line).not.toContain('192.168');
      expect(line).not.toContain('TEST-SN');
    }
    poller.stop();
  });
});

describe('pollDelayMs (0.5.1)', () => {
  it('waits the read interval while the meter answers', () => {
    for (const ms of [1_000, 2_000, 5_000, 10_000, 30_000]) {
      expect([0, 1, 2].map(f => pollDelayMs(f, ms))).toEqual([ms, ms, ms]);
    }
  });

  it('backs off from 20 s up to 60 s once it does not, also at 1 s', () => {
    expect([3, 4, 5, 9].map(f => pollDelayMs(f, 1_000))).toEqual([
      20_000, 40_000, 60_000, 60_000,
    ]);
    // Never faster than the interval chosen.
    expect([3, 4, 5].map(f => pollDelayMs(f, 30_000))).toEqual([
      30_000, 40_000, 60_000,
    ]);
    expect(nextPollDelayMs(4)).toBe(pollDelayMs(4, P1_POLL_INTERVAL_MS));
  });
});

describe('P1Poller: read interval (0.5.1)', () => {
  const NEW_METER = {
    Positive_total_electric: 1,
    Reverse_total_electric: 0,
    Off_peak_Positive_electric: 0.5,
    Flat_section_Positive_electric: 0.5,
    Off_peak_Reverse_electric: 0,
    Flat_section_Reverse_electric: 0,
  };

  it('automatic: looks for a minute at a DSMR 4.2 meter, then reads every 10 s', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS, {}, 'auto');
    poller.start();
    await vi.advanceTimersByTimeAsync(P1_PACE_WINDOW_MS);
    expect(h.calls.length).toBeGreaterThanOrEqual(60);
    expect(poller.intervalMs).toBe(10_000);
    const before = h.calls.length;
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.calls.length - before).toBe(6);
    expect(h.logs).toContain('P1 meter: reading every 1 s (looking), DSMR 4.2');
    expect(h.logs).toContain('P1 meter: reading every 10 s (slow), DSMR 4.2');
    poller.stop();
  });

  it('automatic: reads every second for a DSMR 5 meter', async () => {
    const h = harness();
    h.answer({ kind: 'json', status: { Meter_version: '5.0' } });
    const poller = new P1Poller(h.deps, ADDRESS, {}, 'auto');
    poller.start();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(h.calls.length).toBe(301);
    expect(h.logs).toContain(
      'P1 meter: reading every 1 s (meter_version), DSMR 5.0'
    );
    poller.stop();
  });

  it('at a read every second, still unavailable one minute after the last good reading', async () => {
    const h = harness();
    h.answer({ kind: 'json', status: { Meter_version: '5.0' } });
    const poller = new P1Poller(h.deps, ADDRESS, {}, 'auto');
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    h.answer({ kind: 'down' });
    const before = h.calls.length;
    await vi.advanceTimersByTimeAsync(P1_UNAVAILABLE_AFTER_MS - 1);
    expect(h.events).toEqual(['available']);
    // Not asked every second while it does not answer.
    expect(h.calls.length - before).toBeLessThan(8);
    await vi.advanceTimersByTimeAsync(1);
    expect(h.events).toEqual(['available', 'unavailable:unreachable']);
    poller.stop();
  });

  it('takes a changed setting at once', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(h.calls).toHaveLength(1);
    poller.setReadInterval('1');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.calls).toHaveLength(2);
    await vi.advanceTimersByTimeAsync(5_000);
    expect(h.calls).toHaveLength(7);
    poller.setReadInterval('30');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.calls).toHaveLength(8);
    await vi.advanceTimersByTimeAsync(29_000);
    expect(h.calls).toHaveLength(8);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.calls).toHaveLength(9);
    // The same setting again changes nothing.
    poller.setReadInterval('30');
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.calls).toHaveLength(9);
    poller.stop();
  });

  it('hands the currents, voltages and DSMR version to the device', async () => {
    const h = harness();
    const details: P1Details[] = [];
    h.deps.onReading = async (_reading, d) => {
      details.push(d);
    };
    h.answer({ kind: 'json', status: { la_current: 7, la_voltage: 231 } });
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    expect(details).toEqual([
      {
        meterVersion: '4.2',
        currentsA: [7, 0, 0],
        voltagesV: [231, null, null],
      },
    ]);
    poller.stop();
  });

  it('at a read every second, takes a replaced meter after about 5 minutes, not after 30 reads', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS, {}, '1');
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    h.answer({ kind: 'json', status: NEW_METER });
    await vi.advanceTimersByTimeAsync(60_000);
    expect(h.readings.at(-1)?.counters.consumed).toBe(26867.448);
    expect(h.events).toEqual(['available', 'unavailable:invalid']);
    // The first read of the new values came 1 s after the change.
    await vi.advanceTimersByTimeAsync(P1_REBASE_AFTER_MS - 60_000);
    expect(h.readings.at(-1)?.counters.consumed).toBe(26867.448);
    await vi.advanceTimersByTimeAsync(1_000);
    expect(h.readings.at(-1)?.counters.consumed).toBe(1);
    expect(h.events).toEqual(['available', 'unavailable:invalid', 'available']);
    poller.stop();
  });

  it('never has two reads in flight, also at 1 s with a slow meter and setting changes', async () => {
    // A meter that takes 3 s to answer while the app reads every second:
    // the next read waits for the answer, and a changed setting during a
    // read does not start a second one next to it.
    const h = harness();
    let inFlight = 0;
    let most = 0;
    let n = 0;
    h.deps.fetch = () => {
      inFlight += 1;
      most = Math.max(most, inFlight);
      const text = body({ total_power: (n += 1) });
      return new Promise<P1FetchResponse>(resolve => {
        setTimeout(() => {
          inFlight -= 1;
          resolve({ ok: true, status: 200, text: async () => text });
        }, 3_000);
      });
    };
    const poller = new P1Poller(h.deps, ADDRESS, {}, '1');
    poller.start();
    for (let i = 0; i < 40; i += 1) {
      await vi.advanceTimersByTimeAsync(700);
      if (i % 5 === 0) poller.setReadInterval(i % 10 === 0 ? '2' : '1');
      if (i === 17) poller.setReadInterval('auto');
    }
    expect(n).toBeGreaterThan(5);
    expect(most).toBe(1);
    poller.stop();
  });

  it('looks at the pace afresh after a change of address', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS, {}, 'auto');
    poller.start();
    await vi.advanceTimersByTimeAsync(P1_PACE_WINDOW_MS + 10_000);
    expect(poller.intervalMs).toBe(10_000);
    poller.setAddress({ host: '192.168.1.21', port: 80 });
    await vi.advanceTimersByTimeAsync(0);
    expect(poller.intervalMs).toBe(1_000);
    poller.stop();
  });

  it('knows when two frames are the same telegram', () => {
    const a = parseP1Frame(sample);
    const b = parseP1Frame(JSON.parse(JSON.stringify(sample)));
    if (!a.ok || !b.ok) throw new Error('fixture does not parse');
    expect(frameKey(a.frame)).toBe(frameKey(b.frame));
    const c = parseP1Frame(
      JSON.parse(
        JSON.stringify(sample).replace('"la_current":1', '"la_current":2')
      )
    );
    if (!c.ok) throw new Error('fixture does not parse');
    expect(frameKey(c.frame)).not.toBe(frameKey(a.frame));
    // The serial is not part of it (the key is never logged, but still).
    expect(frameKey(a.frame)).not.toContain('TEST-SN');
  });
});

describe('0.6.9: a page that keeps the same values', () => {
  it('no reading any more, unavailable a minute later, and back at the next change', async () => {
    const h = harness();
    h.answer({ kind: 'json', status: { total_power: 500 } });
    const poller = new P1Poller(h.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(h.events).toEqual(['available', 'unavailable:still']);
    // 500 W is 20 Wh in 2.4 minutes: 15 readings at every 10 s.
    expect(h.readings).toHaveLength(15);
    await vi.advanceTimersByTimeAsync(60 * 60_000);
    expect(h.readings).toHaveLength(15);
    expect(h.logs.filter(l => l.includes('keeps the same'))).toHaveLength(1);
    // Asked at the usual pace all the time.
    h.answer({ kind: 'json', status: { total_power: 510 } });
    await vi.advanceTimersByTimeAsync(P1_POLL_INTERVAL_MS);
    expect(h.readings.at(-1)?.powerW).toBe(510);
    expect(h.events.at(-1)).toBe('available');
    poller.stop();
  });

  it('a constant 500 W with a counter that moves stays available', async () => {
    const h = harness();
    const poller = new P1Poller(h.deps, ADDRESS);
    const start = Date.now();
    poller.start();
    for (let s = 0; s < 3_600; s += 10) {
      const kWh = 26867.448 + (0.5 * (Date.now() - start)) / 3_600_000;
      h.answer({
        kind: 'json',
        status: {
          total_power: 500,
          Positive_total_electric: Math.floor(kWh * 1000) / 1000,
        },
      });
      await vi.advanceTimersByTimeAsync(P1_POLL_INTERVAL_MS);
    }
    expect(h.events).toEqual(['available']);
    poller.stop();
  });
});

describe('0.6.9: a new address from the router', () => {
  const NEW = { host: '192.168.1.77', port: 80 };

  function moving(answerAtNew: () => string | null) {
    const h = harness();
    const moved: string[] = [];
    const asked: string[] = [];
    let gone = false;
    const deps: P1PollerDeps = {
      ...h.deps,
      fetch: (url, init) => {
        const at = new URL(url).hostname;
        asked.push(at);
        if (at === ADDRESS.host) {
          return gone
            ? Promise.reject(new Error('gone'))
            : h.deps.fetch(url, init);
        }
        const text = answerAtNew();
        return text === null
          ? Promise.reject(new Error('nothing there'))
          : Promise.resolve({ ok: true, status: 200, text: async () => text });
      },
      elsewhere: failed => (failed.host === NEW.host ? null : NEW),
      onMoved: async address => void moved.push(address.host),
    };
    return { h, moved, asked, deps, away: () => void (gone = true) };
  }

  it('is followed after three failures, with the counters it had', async () => {
    const w = moving(() => body({ Positive_total_electric: 26867.5 }));
    const poller = new P1Poller(w.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(w.asked).not.toContain(NEW.host);
    w.away();
    await vi.advanceTimersByTimeAsync(2 * P1_POLL_INTERVAL_MS);
    expect(w.asked).not.toContain(NEW.host);
    await vi.advanceTimersByTimeAsync(P1_POLL_INTERVAL_MS);
    expect(w.moved).toEqual([NEW.host]);
    expect(w.h.readings.at(-1)?.counters.consumed).toBe(26867.5);
    // Never unavailable, and from now on only the new address.
    expect(w.h.events).toEqual(['available']);
    const n = w.asked.length;
    await vi.advanceTimersByTimeAsync(3 * P1_POLL_INTERVAL_MS);
    expect(w.asked.slice(n)).toEqual([NEW.host, NEW.host, NEW.host]);
    expect(w.h.logs.join()).not.toContain('192.168');
    poller.stop();
  });

  it.each([
    ['nothing answers', () => null],
    ['no meter', () => '{"ok":true}'],
    ['another serial', () => body().replace('TEST-SN-0001', 'OTHER')],
    ['other counters', () => body({ Positive_total_electric: 12 })],
  ])('is not taken when there: %s', async (_name, answer) => {
    const w = moving(answer);
    const poller = new P1Poller(w.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    w.away();
    await vi.advanceTimersByTimeAsync(30 * 60_000);
    expect(w.moved).toEqual([]);
    expect(w.h.readings).toHaveLength(1);
    expect(w.h.events).toEqual(['available', 'unavailable:unreachable']);
    poller.stop();
  });

  it('still says unavailable when looking for it fails', async () => {
    const w = moving(() => null);
    w.deps.elsewhere = () => {
      throw new Error('no discovery');
    };
    const poller = new P1Poller(w.deps, ADDRESS);
    poller.start();
    await vi.advanceTimersByTimeAsync(0);
    w.away();
    await vi.advanceTimersByTimeAsync(5 * 60_000);
    expect(w.h.events).toEqual(['available', 'unavailable:unreachable']);
    poller.stop();
  });
});
