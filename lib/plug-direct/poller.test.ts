import { beforeEach, describe, expect, it } from 'vitest';
import type { PlugAddress } from './address';
import type { PlugProblem, PlugReadOutcome } from './client';
import { plugReading } from '../../test/sim/plug-simulator';
import { PLUG_UNAVAILABLE_AFTER_MS, PlugPoller } from './poller';

const A: PlugAddress = { host: '192.168.1.20', port: 80 };
const B: PlugAddress = { host: '192.168.1.30', port: 80 };

const READING = plugReading();
const good: PlugReadOutcome = { ok: true, reading: READING };
const bad = (reason: PlugProblem['reason']): PlugReadOutcome => ({
  ok: false,
  reason,
  status: null,
  detail: reason,
});

let nowMs: number;
let timer: { at: number; run: () => void } | null;
let answer: (address: PlugAddress) => PlugReadOutcome;
let elsewhere: PlugAddress | null;
let events: string[];
let asked: { at: number; host: string }[];
let lines: string[];
let poller: PlugPoller;

const settle = () => new Promise(resolve => setImmediate(resolve));

/** Lets the clock run, firing the poller's timer when it is due. */
async function run(ms: number): Promise<void> {
  const until = nowMs + ms;
  while (timer !== null && timer.at <= until) {
    const { at, run: fire } = timer;
    timer = null;
    nowMs = Math.max(nowMs, at);
    fire();
    await settle();
  }
  nowMs = until;
}

beforeEach(() => {
  nowMs = 1_000_000;
  timer = null;
  answer = () => good;
  elsewhere = null;
  events = [];
  asked = [];
  lines = [];
  poller = new PlugPoller({
    read: async address => {
      asked.push({ at: nowMs, host: address.host });
      return answer(address);
    },
    now: () => nowMs,
    setTimeout: (handler, ms) => {
      timer = { at: nowMs + ms, run: handler };
      return timer;
    },
    clearTimeout: () => void (timer = null),
    onReading: async (reading, address) =>
      void events.push(`${reading.powerW} W ${address.host}`),
    onProblem: async problem => void events.push(problem.reason),
    elsewhere: () => elsewhere,
    log: line => void lines.push(line),
    error: line => void lines.push(line),
  });
});

describe('PlugPoller', () => {
  it('reads at once and then every 10 s', async () => {
    poller.start(A);
    await run(30_000);
    expect(asked.map(a => a.at - 1_000_000)).toEqual([
      0, 10_000, 20_000, 30_000,
    ]);
    expect(events).toHaveLength(4);
  });

  it('says so after a minute, once, and asks less often', async () => {
    poller.start(A);
    await run(5_000);
    answer = () => bad('refused');
    await run(50_000);
    expect(events).toEqual(['35 W 192.168.1.20']);
    await run(10_000);
    expect(events.at(-1)).toBe('refused');
    await run(600_000);
    expect(events.filter(e => e === 'refused')).toHaveLength(1);
    // Once a minute instead of six times.
    expect(asked.length).toBeLessThan(20);
    // One line per cause.
    expect(lines).toEqual(['Smart Socket: no reading (refused)']);

    answer = () => good;
    await run(60_000);
    expect(events.at(-1)).toBe('35 W 192.168.1.20');
    expect(lines.at(-1)).toBe('Smart Socket: readings again');
  });

  it('is on time with it, also when the pause had grown', async () => {
    poller.start(A);
    await run(0);
    answer = () => bad('no_answer');
    await run(PLUG_UNAVAILABLE_AFTER_MS);
    expect(events.at(-1)).toBe('no_answer');
  });

  it('says so at once when another plug answers', async () => {
    poller.start(A);
    await run(0);
    answer = () => bad('other_plug');
    await run(10_000);
    expect(events.at(-1)).toBe('other_plug');
  });

  it('an answer without a power is no reading', async () => {
    answer = () => ({ ok: true, reading: { ...READING, powerW: null } });
    poller.start(A);
    await run(PLUG_UNAVAILABLE_AFTER_MS);
    expect(events).toEqual(['not_a_plug']);
  });

  it('follows the plug to its new address, and back', async () => {
    poller.start(A);
    await run(0);
    elsewhere = B;
    answer = ({ host }) => (host === B.host ? good : bad('other_plug'));
    await run(20_000);
    // Not shown as another plug: there was a second place to look.
    expect(events).toEqual(['35 W 192.168.1.20', '35 W 192.168.1.30']);
    expect(poller.current).toEqual(B);
  });

  // 0.6.9: a typed address is looked for elsewhere too. Each place has its own
  // reason, so the text in Homey swapped at every read.
  it('tells the reason of its own place, once, while it looks around', async () => {
    poller.start(A);
    await run(0);
    answer = ({ host }) => bad(host === A.host ? 'no_answer' : 'refused');
    await run(55_000);
    const hosts = [A, B];
    Object.defineProperty(poller['deps'], 'elsewhere', {
      value: (failed: PlugAddress) => hosts.find(h => h.host !== failed.host)!,
    });
    await run(3 * 3_600_000);
    expect(new Set(asked.map(a => a.host)).size).toBe(2);
    expect(events).toEqual(['35 W 192.168.1.20', 'no_answer']);
    expect(lines).toHaveLength(2);
    // Another reason at its own place is news.
    answer = () => bad('refused');
    await run(180_000);
    expect(events.slice(2)).toEqual(['refused']);
    // Where it answers again is its place from then on.
    answer = ({ host }) => (host === B.host ? good : bad('no_answer'));
    await run(180_000);
    expect(events.at(-1)).toBe('35 W 192.168.1.30');
  });

  it('an answer from before a stop or a new start is dropped', async () => {
    let release: (outcome: PlugReadOutcome) => void = () => undefined;
    const slow = new PlugPoller({
      read: () => new Promise(resolve => (release = resolve)),
      now: () => nowMs,
      setTimeout: handler => setTimeout(handler, 0),
      clearTimeout: handle => clearTimeout(handle as NodeJS.Timeout),
      onReading: async () => void events.push('late'),
      onProblem: async () => void events.push('late'),
      elsewhere: () => null,
      log: () => undefined,
      error: () => undefined,
    });
    slow.start(A);
    await new Promise(resolve => setTimeout(resolve, 5));
    slow.stop();
    release(good);
    await settle();
    expect(events).toEqual([]);
    expect(slow.isRunning).toBe(false);
  });

  it('goes on after a reading Homey did not take', async () => {
    let first = true;
    const odd = new PlugPoller({
      read: async () => good,
      now: () => nowMs,
      setTimeout: (handler, ms) => {
        timer = { at: nowMs + ms, run: handler };
        return timer;
      },
      clearTimeout: () => void (timer = null),
      onReading: async () => {
        if (first) {
          first = false;
          throw new Error('no such tile');
        }
        events.push('taken');
      },
      onProblem: async () => undefined,
      elsewhere: () => null,
      log: () => undefined,
      error: line => void lines.push(line),
    });
    odd.start(A);
    await run(10_000);
    expect(events).toEqual(['taken']);
    expect(lines).toEqual(['Smart Socket: handling a reading failed:']);
  });
});
