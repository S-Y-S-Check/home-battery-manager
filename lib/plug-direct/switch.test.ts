import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import {
  homeNetwork,
  PLUG_SERIAL,
  PlugSimulator,
} from '../../test/sim/plug-simulator';
import { PlugClient } from './client';
import type { PlugSend } from './http';
import { serialHashes } from './reading';
import {
  nextCommandNumber,
  SWITCH_LIMIT_MS,
  switchPlug,
  type SwitchDeps,
} from './switch';

/** The table on page 7 of the manufacturer's document, case by case. */

const HOME = { host: '192.168.1.20', port: 80 };
const PAIRED = serialHashes(PLUG_SERIAL)[0]!;

let sim: PlugSimulator;
let number: number;
let deps: SwitchDeps;

function depsFor(send: PlugSend): SwitchDeps {
  return {
    client: new PlugClient(send),
    now: () => Date.now(),
    // The waits are not what is tested here.
    wait: ms => new Promise(resolve => setTimeout(resolve, ms / 20)),
    nextNumber: async () => (number += 1),
    mayStillSend: () => true,
  };
}

const turn = (on: boolean, d = deps) => switchPlug(d, HOME, PAIRED, on);

/** Requests as GET/POST, in order. */
const order = () => sim.requests.map(r => r.method);

beforeEach(async () => {
  number = 0;
  sim = await PlugSimulator.start();
  deps = depsFor(homeNetwork({ [HOME.host]: sim }));
});
afterEach(() => sim.close());

describe('switchPlug', () => {
  it("sends the document's command once, between two reads", async () => {
    expect(await turn(false)).toMatchObject({
      kind: 'done',
      sent: true,
      reading: { on: false, powerW: 0 },
    });
    expect(order()).toEqual(['GET', 'POST', 'GET']);
    expect(sim.switches[0]).toMatchObject({
      url: '/aecc/splug/post',
      body: '{"serial_number":[1],"switch":[false]}',
    });
    expect(await turn(true)).toMatchObject({ kind: 'done', sent: true });
    expect(sim.switches[1]!.body).toBe('{"serial_number":[2],"switch":[true]}');
    expect(sim.switches[1]!.headers.map(h => h.toLowerCase()).sort()).toEqual([
      'connection',
      'content-length',
      'content-type',
      'host',
    ]);
  });

  it('already as asked: nothing is sent', async () => {
    expect(await turn(true)).toMatchObject({ kind: 'done', sent: false });
    expect(sim.switches).toHaveLength(0);
  });

  it('another plug on that address is never switched', async () => {
    sim.serial = 'TESTPLUG02';
    expect(await turn(false)).toMatchObject({
      kind: 'not_sent',
      reason: 'other_plug',
      reading: null,
    });
    expect(sim.switches).toHaveLength(0);
    expect(sim.on).toBe(true);
  });

  it('an unknown model or an unknown state is only read', async () => {
    sim.type = 'Something-1';
    expect(await turn(false)).toMatchObject({
      kind: 'not_sent',
      reason: 'model',
    });
    sim.type = 'SPlug-RC01';
    sim.faults = {
      data: { device: { sn: PLUG_SERIAL, type: 'SPlug-RC01', status: {} } },
    };
    expect(await turn(false)).toMatchObject({
      kind: 'not_sent',
      reason: 'state',
    });
    expect(sim.switches).toHaveLength(0);
  });

  it('turned off while the plug was being read: nothing is sent', async () => {
    let allowed = true;
    sim.faults = { delayMs: 40 };
    const result = turn(false, { ...deps, mayStillSend: () => allowed });
    await new Promise(resolve => setTimeout(resolve, 10));
    allowed = false;
    expect(await result).toMatchObject({
      kind: 'not_sent',
      reason: 'off',
      reading: { on: true },
    });
    expect(sim.switches).toHaveLength(0);
    expect(sim.on).toBe(true);
  });

  it("works with the document's own answers as well", async () => {
    sim.like = 'document';
    expect(await turn(false)).toMatchObject({
      kind: 'done',
      reading: { on: false },
    });
    expect(await turn(true)).toMatchObject({ kind: 'done', sent: true });
  });

  it('refused before anything was sent', async () => {
    await sim.setMode('tcp');
    expect(await turn(false)).toMatchObject({
      kind: 'not_sent',
      reason: 'refused',
    });
  });

  it('"succeed" with another state: shows what the plug says', async () => {
    sim.faults = { post: { applies: false } };
    expect(await turn(false)).toMatchObject({
      kind: 'differs',
      answer: 'succeed',
      reading: { on: true },
    });
    // Looked six times more, switched once.
    expect(order()).toEqual(['GET', 'POST', ...Array<string>(7).fill('GET')]);
  });

  /**
   * A plug on a clock of its own: its relay moves `lateMs` after the command
   * and every answer takes `answerMs`.
   */
  async function late(
    lateMs: number,
    answerMs: number,
    more: { answered?: boolean; dead?: number } = {}
  ) {
    let nowMs = 0;
    let sentAtMs = Infinity;
    const asked: string[] = [];
    const result = await turn(false, {
      ...depsFor(async (_address, request) => {
        asked.push(request.method);
        const dead = asked.length - 2 <= (more.dead ?? 0) && asked.length > 2;
        const silent = request.method === 'POST' && more.answered === false;
        if (request.method === 'POST') sentAtMs = nowMs;
        if (dead || silent || answerMs > request.timeoutMs) {
          nowMs += request.timeoutMs;
          return { ok: false, reason: 'timeout' };
        }
        nowMs += answerMs;
        sim.on = nowMs < sentAtMs + lateMs;
        return {
          ok: true,
          status: 200,
          text: JSON.stringify(
            request.method === 'POST'
              ? { serial_number: 1, result: 'succeed' }
              : sim.answer()
          ),
        };
      }),
      now: () => nowMs,
      wait: async ms => void (nowMs += ms),
    });
    const sent = asked.filter(method => method === 'POST').length;
    return { kind: result.kind, sent, looks: asked.length - 2, nowMs };
  }

  // 0.6.9: with one look after 0.7 s the quick answers after 800 ms or more were
  // all "failed".
  it.each([
    [600, 20],
    [800, 20],
    [1_500, 20],
    [3_000, 20],
    [4_000, 20],
    [800, 300],
    [1_500, 300],
    [3_000, 1_000],
  ])(
    'a relay %i ms late, answers in %i ms: done, sent once',
    async (lateMs, answerMs) => {
      const seen = await late(lateMs, answerMs);
      expect(seen).toMatchObject({ kind: 'done', sent: 1 });
      expect(seen.nowMs).toBeLessThanOrEqual(SWITCH_LIMIT_MS);
    }
  );

  it('one that never moves: at most seven looks, in time, sent once', async () => {
    for (const answerMs of [0, 20, 300, 1_000, 2_000, 2_900]) {
      const seen = await late(Infinity, answerMs);
      expect(seen).toMatchObject({ kind: 'differs', sent: 1 });
      expect(seen.looks).toBeLessThanOrEqual(7);
      expect(seen.nowMs).toBeLessThanOrEqual(SWITCH_LIMIT_MS);
    }
  });

  it('a late relay is also seen without a confirmation, or after a failed look', async () => {
    expect(await late(3_500, 20, { answered: false })).toMatchObject({
      kind: 'done',
      sent: 1,
    });
    expect(await late(1_000, 20, { dead: 1 })).toMatchObject({
      kind: 'done',
      sent: 1,
    });
  });

  // The first look saw the old state; the relay may have moved since.
  it('no answer any more after the first look: unknown, not "still on"', async () => {
    let gets = 0;
    let nowMs = 0;
    const send = homeNetwork({ [HOME.host]: sim });
    sim.faults = { post: { applies: false } };
    const result = await turn(false, {
      ...depsFor(async (address, request) => {
        if (request.method === 'GET') gets++;
        if (gets <= 2) return send(address, request);
        nowMs += request.timeoutMs;
        return { ok: false, reason: 'timeout' };
      }),
      now: () => nowMs,
      wait: async ms => void (nowMs += ms),
    });
    expect(result).toEqual({ kind: 'unknown', answer: 'succeed' });
    expect(sim.switches).toHaveLength(1);
    expect(nowMs).toBeLessThanOrEqual(SWITCH_LIMIT_MS);
  });

  it('a relay that moves a little later is seen at the second look', async () => {
    sim.faults = { post: { appliesAfterMs: 15 } };
    expect(await turn(false)).toMatchObject({ kind: 'done', sent: true });
    expect(sim.switches).toHaveLength(1);
  });

  it('"fail": reported, with the state that was read', async () => {
    sim.faults = { post: { applies: false, result: 'fail' } };
    expect(await turn(false)).toMatchObject({
      kind: 'differs',
      answer: 'fail',
      reading: { on: true },
    });
    expect(order()).toEqual(['GET', 'POST', 'GET']);
  });

  it('a reply with another number is no confirmation; the state decides', async () => {
    sim.faults = { post: { applies: false, number: '999' } };
    expect(await turn(false)).toMatchObject({
      kind: 'differs',
      answer: 'other_number',
    });
    sim.faults = { post: { number: '999' } };
    expect(await turn(false)).toMatchObject({
      kind: 'done',
      reading: { on: false },
    });
  });

  it('no answer after the command: unknown, and never sent again', async () => {
    sim.faults = { post: { silent: true, thenDead: true } };
    const d = depsFor((address, request) =>
      homeNetwork({ [HOME.host]: sim })(address, {
        ...request,
        timeoutMs: Math.min(request.timeoutMs, 200),
      })
    );
    expect(await turn(false, d)).toEqual({
      kind: 'unknown',
      answer: 'no_answer',
    });
    expect(sim.switches).toHaveLength(1);
  });

  it('after a time-out, asking again reads first and does not switch twice', async () => {
    sim.faults = { post: { silent: true } };
    const quick = depsFor((address, request) =>
      homeNetwork({ [HOME.host]: sim })(address, {
        ...request,
        timeoutMs: Math.min(request.timeoutMs, 200),
      })
    );
    expect(await turn(false, quick)).toMatchObject({ kind: 'done' });
    expect(await turn(false, quick)).toMatchObject({
      kind: 'done',
      sent: false,
    });
    expect(sim.switches).toHaveLength(1);
  });

  it('waits its turn, and sends nothing when that took too long', async () => {
    let nowMs = 0;
    let release: () => void = () => undefined;
    const asked: string[] = [];
    const d: SwitchDeps = {
      ...depsFor(async (_address, request) => {
        asked.push(request.method);
        return { ok: false, reason: 'timeout' };
      }),
      now: () => nowMs,
    };
    void d.client.turn(() => new Promise<void>(resolve => (release = resolve)));
    const result = turn(false, d);
    await new Promise(resolve => setImmediate(resolve));
    nowMs = 5_000;
    release();
    expect(await result).toMatchObject({ kind: 'not_sent', reason: 'busy' });
    expect(asked).toEqual([]);
  });

  it('is done within the time Homey waits, also when nothing answers', async () => {
    // Every request uses all the time it gets.
    for (const failing of [1, 2, 3]) {
      let nowMs = 0;
      let count = 0;
      const document = JSON.stringify(sim.answer());
      const d: SwitchDeps = {
        ...depsFor(async (_address, request) => {
          nowMs += request.timeoutMs;
          count += 1;
          return count >= failing || request.method === 'POST'
            ? { ok: false, reason: 'timeout' }
            : { ok: true, status: 200, text: document };
        }),
        now: () => nowMs,
        wait: async ms => void (nowMs += ms),
      };
      await turn(false, d);
      expect(nowMs).toBeLessThanOrEqual(SWITCH_LIMIT_MS);
      expect(count).toBeGreaterThanOrEqual(Math.min(failing, 3));
    }
  });
});

describe('nextCommandNumber', () => {
  // 0.6.9: 1 was used by hand on the owner's plug, and by every device before.
  it('rises, and starts somewhere from 1000 to 30000', () => {
    expect(nextCommandNumber(1)).toBe(2);
    expect(nextCommandNumber(30_000)).toBe(30_001);
    for (const none of [null, '5', -3, 1.5, 999_999_999]) {
      expect(nextCommandNumber(none, () => 0)).toBe(1_000);
      expect(nextCommandNumber(none, () => 0.999_999_9)).toBe(30_000);
    }
    const starts = Array.from({ length: 50 }, () => nextCommandNumber(null));
    expect(starts.every(n => Number.isInteger(n) && n >= 1_000)).toBe(true);
    expect(new Set(starts).size).toBeGreaterThan(1);
  });
});
