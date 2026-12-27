import { afterEach, describe, expect, it } from 'vitest';
import {
  AeccSimulator,
  type ReplyPlan,
  type Scenario,
  type SimulatorOptions,
} from '../sim/aecc-simulator';
import {
  AeccSession,
  systemScheduler,
  type AeccSessionOptions,
  type SessionEvent,
} from '../../lib/session';
import { AeccClient } from '../../lib/transport/client';
import type { Logger } from '../../lib/logger';
import jetSingleUnit from '../fixtures/jet-single-unit.json';
import { FAST_OPTS, freePort, waitFor } from './helpers';

let sim: AeccSimulator | undefined;
let session: AeccSession | undefined;

afterEach(async () => {
  if (session) {
    await session.stop();
    session = undefined;
  }
  if (sim) {
    await sim.stop();
    sim = undefined;
  }
});

function makeSession(
  port: number,
  overrides: Record<string, unknown> = {}
): AeccSession {
  const s = new AeccSession({
    host: '127.0.0.1',
    port,
    brand: 'jet',
    limits: { maxChargeW: 800, maxDischargeW: 800 },
    scheduler: systemScheduler,
    pollIntervalMs: 2000,
    verifyIntervalMs: 0,
    ...FAST_OPTS,
    ...overrides,
  });
  session = s;
  return s;
}

describe('AeccSession writes', () => {
  it('a write whose first attempt fails on a dead connection succeeds on retry once the device comes online', async () => {
    const port = await freePort();
    const s = makeSession(port, { backoffBaseMs: 20, backoffMaxMs: 50 });
    const events: SessionEvent[] = [];
    s.subscribe(e => events.push(e));

    const writePromise = s.setMinSoc(42);
    // Bring the device online well inside the fixed 1000ms write-retry
    // delay, so attempt 1 (connection refused) fails and attempt 2 (device
    // now reachable) succeeds.
    await new Promise(resolve => setTimeout(resolve, 150));
    sim = await AeccSimulator.start({
      scenario: jetSingleUnit as unknown as Scenario,
      port,
    });

    const ok = await writePromise;
    expect(ok).toBe(true);

    // 0.2.8: the caller is answered at the acknowledgement; the write event
    // follows once the read-back check is done.
    const deadline = Date.now() + 5000;
    while (!events.some(e => e.type === 'write') && Date.now() < deadline) {
      await new Promise(resolve => setTimeout(resolve, 20));
    }
    const writeEvent = events.find(
      (e): e is Extract<SessionEvent, { type: 'write' }> => e.type === 'write'
    );
    expect(writeEvent?.attempts).toBe(2);
    expect(sim.registers.get('3023')).toBe('42');
  }, 10000);

  it('a write dropped on every attempt reports ok:false after 3 attempts', async () => {
    sim = await AeccSimulator.start({
      scenario: jetSingleUnit as unknown as Scenario,
      port: 0,
      dropWriteRate: 1,
    });
    const s = makeSession(sim.port);
    const events: SessionEvent[] = [];
    s.subscribe(e => events.push(e));

    const ok = await s.setMinSoc(33);

    expect(ok).toBe(false);
    const writeEvent = events.find(
      (e): e is Extract<SessionEvent, { type: 'write' }> => e.type === 'write'
    );
    expect(writeEvent?.attempts).toBe(3);
    expect(writeEvent?.ok).toBe(false);
    // The write still lands even though the acknowledgement is dropped.
    expect(sim.registers.get('3023')).toBe('33');
  }, 15000);

  it('with 3+ consecutive client failures, a write is attempted only once', async () => {
    const port = await freePort();
    const s = makeSession(port, { backoffBaseMs: 10, backoffMaxMs: 30 });

    // Drive the client's connection-failure streak to 3+ via plain reads
    // against a port nothing is listening on.
    await s.readInitialState();
    await s.readInitialState();
    await s.readInitialState();

    sim = await AeccSimulator.start({
      scenario: jetSingleUnit as unknown as Scenario,
      port,
      dropWriteRate: 1,
    });

    const events: SessionEvent[] = [];
    s.subscribe(e => events.push(e));
    const ok = await s.setMinSoc(50);

    expect(ok).toBe(false);
    const writeEvent = events.find(
      (e): e is Extract<SessionEvent, { type: 'write' }> => e.type === 'write'
    );
    expect(writeEvent?.attempts).toBe(1);
  }, 15000);
});

// 0.5.3: late, duplicate and stray replies against the simulator.
// A 1 s time-out here (FAST_OPTS has 400 ms), so every planned reply lands
// at least 300 ms from any edge of the wait it is aimed at.
const T = 1000;

type Req = Record<string, unknown>;

interface Rig {
  sim: AeccSimulator;
  strays: () => string[];
  echoes: () => string[];
  lapses: () => string[];
  session: (overrides?: Partial<AeccSessionOptions>) => AeccSession;
  client: () => AeccClient;
}

// One simulator, its sessions and clients, and one log, cleaned up after.
async function rig(
  options: Partial<SimulatorOptions>,
  fn: (r: Rig) => Promise<void>
): Promise<void> {
  const own = await AeccSimulator.start({
    scenario: jetSingleUnit as unknown as Scenario,
    port: 0,
    ...options,
  });
  const lines: string[] = [];
  const logger: Logger = {
    log: (...args) => lines.push(args.join(' ')),
    error: (...args) => lines.push(args.join(' ')),
  };
  const sessions: AeccSession[] = [];
  const clients: AeccClient[] = [];
  try {
    await fn({
      sim: own,
      strays: () => lines.filter(l => l.includes('stray reply')),
      echoes: () => lines.filter(l => l.startsWith('serial echo seen')),
      lapses: () => lines.filter(l => l.startsWith('serial echo lapsed')),
      session: (overrides = {}) => {
        const s = new AeccSession({
          host: '127.0.0.1',
          port: own.port,
          brand: 'jet',
          limits: { maxChargeW: 800, maxDischargeW: 800 },
          scheduler: systemScheduler,
          pollIntervalMs: 2000,
          verifyIntervalMs: 0,
          ...FAST_OPTS,
          readTimeoutMs: T,
          logger,
          ...overrides,
        });
        sessions.push(s);
        return s;
      },
      client: () => {
        const c = new AeccClient({
          host: '127.0.0.1',
          port: own.port,
          ...FAST_OPTS,
          readTimeoutMs: T,
          logger,
        });
        clients.push(c);
        return c;
      },
    });
  } finally {
    for (const s of sessions) await s.stop();
    for (const c of clients) await c.disconnect();
    await own.stop();
  }
}

function writeEvents(
  s: AeccSession
): Array<Extract<SessionEvent, { type: 'write' }>> {
  const events: Array<Extract<SessionEvent, { type: 'write' }>> = [];
  s.subscribe(e => {
    if (e.type === 'write') events.push(e);
  });
  return events;
}

function failedPolls(s: AeccSession): () => number {
  let failed = 0;
  s.subscribe(e => {
    if (e.type === 'snapshot' && e.snapshot.consecutiveFailedPolls > 0) {
      failed += 1;
    }
  });
  return () => failed;
}

function polls(sim: AeccSimulator): number[] {
  return sim.requests
    .filter(r => (r.parsed as Req).Get === 'EnergyParameter')
    .map(r => r.at);
}

// The value a Set writes to register 3023 (min SOC), if any.
function minSocOf(req: Req): string | undefined {
  return (req.SetControlInfo as Record<string, string> | undefined)?.['3023'];
}

// Only the n-th request (1-based) that matches gets the plan.
function nth(
  n: number,
  match: (req: Req) => boolean,
  plan: ReplyPlan
): (req: Req) => ReplyPlan | undefined {
  let seen = 0;
  return req => (match(req) && ++seen === n ? plan : undefined);
}

const isPoll = (req: Req): boolean => req.Get === 'EnergyParameter';

describe.concurrent(
  '0.5.3: a late or stray reply never confirms a write (simulator)',
  () => {
    it('SLOW: a write ack at 0.8 of the time-out still confirms it, as in 0.5.2', async () => {
      await rig(
        { replyPlan: req => (req.Set ? { delayMs: 0.8 * T } : undefined) },
        async r => {
          const s = r.session();
          const writes = writeEvents(s);
          expect(await s.setMinSoc(42)).toBe(true);
          await waitFor(() => writes.length > 0);
          expect(writes[0]?.attempts).toBe(1);
          expect(r.sim.registers.get('3023')).toBe('42');
          // The request bytes, as in 0.5.2.
          expect(r.sim.requests[0]?.raw).toBe(
            '{"Set":"Energycontrolparameters","SerialNumber":1,"CommandSource":"Homey","SetControlInfo":{"3023":"42"}}'
          );
          expect(r.strays()).toEqual([]);
          expect(r.echoes()).toContain(
            'serial echo seen: SET Energycontrolparameters'
          );
          expect(r.sim.connections).toBe(1);
          expect(r.sim.refusedConnections).toBe(0);
        }
      );
    });

    it('SLOW: every answer at 0.8 of the time-out with polls running: one write, every request once, nothing set aside', async () => {
      await rig({ responseDelayMs: 0.8 * T }, async r => {
        // Every time-out T, so every answer is on time (with FAST_OPTS' 400 ms
        // DeviceManagement time-out that answer came late, into the write).
        const s = r.session({ deviceManagementTimeoutMs: T });
        const failed = failedPolls(s);
        const writes = writeEvents(s);
        await s.start();
        expect(await s.setMinSoc(42)).toBe(true);
        await waitFor(() => writes.length > 0 && polls(r.sim).length >= 3);
        expect(writes[0]?.attempts).toBe(1);
        expect(failed()).toBe(0);
        const sent = r.sim.requests.map(q => q.parsed as Req);
        expect(sent.filter(q => q.Set)).toHaveLength(1);
        // Serials 1, 2, 3 ...: no request sent twice, none skipped.
        expect(sent.map(q => q.SerialNumber)).toEqual(
          sent.map((_q, i) => i + 1)
        );
        expect(r.strays()).toEqual([]);
        expect(r.sim.connections).toBe(1);
        expect(r.sim.refusedConnections).toBe(0);
      });
    });

    it('LOST write + LATE schedule answer: no longer confirmed by that answer', async () => {
      await rig(
        { controlList: { EnergyManagement: '1' }, controlListDelayMs: T + 300 },
        async r => {
          r.sim.writes = 'lost';
          const before = r.sim.registers.get('3023');
          const s = r.session();
          const writes = writeEvents(s);
          const read = s.readControlList(['EnergyManagement']);
          const ok = s.setMinSoc(42);
          expect(await read).toBeNull();
          expect(await ok).toBe(false);
          expect(writes[0]?.attempts).toBe(3);
          expect(r.sim.registers.get('3023')).toBe(before);
          expect(r.strays()).toHaveLength(1);
        }
      );
    });

    it('LATE schedule answer, then the own ack: the write is confirmed by its own ack', async () => {
      await rig(
        {
          controlList: { EnergyManagement: '1' },
          controlListDelayMs: T + 300,
          replyPlan: req => (req.Set ? { delayMs: 600 } : undefined),
        },
        async r => {
          const s = r.session();
          const writes = writeEvents(s);
          const read = s.readControlList(['EnergyManagement']);
          const ok = s.setMinSoc(42);
          expect(await read).toBeNull();
          expect(await ok).toBe(true);
          await waitFor(() => writes.length > 0);
          expect(writes[0]?.attempts).toBe(1);
          expect(r.sim.registers.get('3023')).toBe('42');
          expect(r.strays()).toHaveLength(1);
        }
      );
    });

    it('LATE schedule answer, then the own ack: the client resolves the ack, not the schedule answer', async () => {
      await rig(
        {
          controlList: { EnergyManagement: '1' },
          controlListDelayMs: T + 300,
          replyPlan: req => (req.Set ? { delayMs: 600 } : undefined),
        },
        async r => {
          const c = r.client();
          const list = c.getControlParametersList(['EnergyManagement']);
          const write = c.setControlParameters({ '3023': '42' });
          expect(await list).toBeNull();
          const ack = await write;
          expect(ack).toMatchObject({ ControlState: 'success' });
          expect(ack).not.toHaveProperty('ControlInfoField');
        }
      );
    });

    it('LOST write + LATE poll answer: not confirmed', async () => {
      await rig(
        { replyPlan: nth(1, isPoll, { delayMs: T + 300 }) },
        async r => {
          r.sim.writes = 'lost';
          const s = r.session();
          const writes = writeEvents(s);
          const started = s.start();
          expect(await s.setMinSoc(42)).toBe(false);
          await started;
          expect(writes[0]?.attempts).toBe(3);
          expect(r.strays()).toHaveLength(1);
        }
      );
    });

    it('LOST write + LATE DeviceManagement answer: not confirmed', async () => {
      await rig(
        {
          replyPlan: req =>
            req.Get === 'DeviceManagement' ? { delayMs: 700 } : undefined,
        },
        async r => {
          r.sim.writes = 'lost';
          const s = r.session({ deviceManagementTimeoutMs: 400 });
          const writes = writeEvents(s);
          const probe = s.probeIdentity();
          expect(await s.setMinSoc(42)).toBe(false);
          await probe;
          expect(writes[0]?.attempts).toBe(3);
          expect(r.strays()).toHaveLength(1);
        }
      );
    });

    it.each(['echo', 'no echo'] as const)(
      'LATE ack of an earlier, different write (%s)',
      async mode => {
        const serial = mode === 'echo' ? {} : { serial: null };
        await rig(
          {
            replyPlan: req => {
              const v = minSocOf(req);
              if (v === '41') return { ...serial, delayMs: T + 300 };
              if (v === '42') return { drop: true };
              return mode === 'echo' ? undefined : { serial: null };
            },
          },
          async r => {
            const c = r.client();
            expect(
              await c.setControlParameters({ '3023': '40' })
            ).not.toBeNull();
            expect(await c.setControlParameters({ '3023': '41' })).toBeNull();
            const third = await c.setControlParameters({ '3023': '42' });
            if (mode === 'echo') {
              expect(third).toBeNull();
              expect(r.strays()).toHaveLength(1);
              expect(r.echoes()).toEqual([
                'serial echo seen: SET Energycontrolparameters',
              ]);
            } else {
              // Documented residual: without an echo the rule never arms and
              // this reply is taken as in 0.5.2.
              expect(third).toMatchObject({ ControlState: 'success' });
              expect(r.strays()).toEqual([]);
              expect(r.echoes()).toEqual([]);
            }
          }
        );
      }
    );

    it('LATE ack of an earlier attempt of the same write still confirms it (as in 0.5.2)', async () => {
      let attempt = 0;
      await rig(
        {
          replyPlan: req => {
            if (minSocOf(req) !== '42') return undefined;
            attempt += 1;
            // Attempt 1's ack lands about 400 ms into attempt 2.
            return { delayMs: attempt === 1 ? T + 1000 + 400 : 700 };
          },
        },
        async r => {
          const s = r.session();
          const writes = writeEvents(s);
          // Arms the serial rule with a different write first.
          expect(await s.setMaxSoc(90)).toBe(true);
          await waitFor(() => writes.length === 1);
          expect(await s.setMinSoc(42)).toBe(true);
          await waitFor(() => writes.length === 2);
          expect(writes[1]?.attempts).toBe(2);
          expect(r.sim.registers.get('3023')).toBe('42');
          expect(r.strays()).toEqual([]);
          expect(r.echoes()).toContain(
            'serial echo seen: SET Energycontrolparameters'
          );
        }
      );
    });

    it('LOST write + DUPLICATE poll answer: not confirmed', async () => {
      await rig(
        { replyPlan: nth(1, isPoll, { copies: 2, gapMs: 300 }) },
        async r => {
          r.sim.writes = 'lost';
          const s = r.session();
          const writes = writeEvents(s);
          const started = s.start();
          expect(await s.setMinSoc(42)).toBe(false);
          await started;
          expect(writes[0]?.attempts).toBe(3);
          expect(r.strays()).toHaveLength(1);
        }
      );
    });

    it('DUPLICATE poll answer while nothing waits: dropped, polls keep their rhythm, none fails', async () => {
      await rig(
        { replyPlan: nth(2, isPoll, { copies: 2, gapMs: 300 }) },
        async r => {
          const s = r.session();
          const failed = failedPolls(s);
          await s.start();
          await waitFor(() => polls(r.sim).length >= 4);
          const at = polls(r.sim);
          for (let i = 1; i < at.length; i += 1) {
            expect(at[i]! - at[i - 1]!).toBeLessThan(2000 + T);
          }
          expect(failed()).toBe(0);
          const second = r.sim.requests.findIndex(
            (q, i) => isPoll(q.parsed as Req) && i > 0
          );
          expect(
            r.sim.sentReplies.filter(sent => sent.request === second)
          ).toHaveLength(2);
          expect(r.strays()).toEqual([]);
          expect(r.sim.connections).toBe(1);
        }
      );
    });

    it.each(['echo', 'no echo'] as const)(
      'DUPLICATE write ack into the next, different write (%s)',
      async mode => {
        await rig(
          {
            replyPlan: req => {
              const serial = mode === 'echo' ? {} : { serial: null };
              const v = minSocOf(req);
              if (v === '40') return { ...serial, copies: 2, gapMs: 300 };
              if (v === '41') return { drop: true };
              return mode === 'echo' ? undefined : { serial: null };
            },
          },
          async r => {
            const c = r.client();
            const a = await c.setControlParameters({ '3023': '40' });
            expect(a).toMatchObject({ ControlState: 'success' });
            const b = await c.setControlParameters({ '3023': '41' });
            if (mode === 'echo') {
              expect(b).toBeNull();
              expect(r.strays()).toHaveLength(1);
            } else {
              // Documented residual, as in 0.5.2.
              expect(b).toEqual(a);
              expect(r.echoes()).toEqual([]);
            }
          }
        );
      }
    );

    it('LOST write + STALE DUPLICATE of an older identical ack, a different write between: not confirmed (review)', async () => {
      await rig(
        {
          // The first hand-back's ack goes out twice, 300 ms apart.
          replyPlan: nth(1, req => minSocOf(req) === '42', {
            copies: 2,
            gapMs: 300,
          }),
        },
        async r => {
          const c = r.client();
          expect(await c.setControlParameters({ '3023': '42' })).not.toBeNull();
          expect(await c.setControlParameters({ '3023': '41' })).not.toBeNull();
          r.sim.writes = 'lost';
          // The same hand-back again, lost; the copy lands in its wait.
          expect(await c.setControlParameters({ '3023': '42' })).toBeNull();
          expect(r.sim.registers.get('3023')).toBe('41');
          expect(r.strays()).toHaveLength(1);
          expect(r.echoes()).toEqual([
            'serial echo seen: SET Energycontrolparameters',
          ]);
        }
      );
    });

    it('OWN REPLY COUNTER (matches first, then lags): every write the battery applied is confirmed (review)', async () => {
      let counter = 0;
      await rig(
        {
          replyPlan: req => {
            // As the S2400: the read-back after a write gets no answer, so
            // the battery's own counter falls one behind per write.
            if (req.Get === 'Energycontrolparameters') return { drop: true };
            counter += 1;
            return { serial: counter };
          },
        },
        async r => {
          const s = r.session();
          const writes = writeEvents(s);
          const results: Array<[boolean, number | undefined, string?]> = [];
          for (const value of [40, 41, 42, 43, 44]) {
            const ok = await s.setMinSoc(value);
            await waitFor(() => writes.length === results.length + 1);
            results.push([
              ok,
              writes.at(-1)?.attempts,
              r.sim.registers.get('3023'),
            ]);
          }
          expect(results).toEqual([
            [true, 1, '40'],
            // Its on-time ack carries the unanswered read-back's serial and
            // is set aside once; the retry's ack lapses the rule.
            [true, 2, '41'],
            // Review: that retry was confirmed by the number of its first
            // attempt, so the next number is held as its ack in flight. This
            // battery gives that number to the next answer, this write's own:
            // set aside once more, the cost of that rule on such a battery.
            [true, 2, '42'],
            [true, 1, '43'],
            [true, 1, '44'],
          ]);
          expect(r.echoes()).toEqual([
            'serial echo seen: SET Energycontrolparameters',
          ]);
          expect(r.strays()).toHaveLength(2);
          expect(r.lapses()).toHaveLength(1);
        }
      );
    });

    it('OWN REPLY COUNTER with polls running (matches first, then lags): every write the battery applied is confirmed', async () => {
      let counter = 0;
      let written = false;
      await rig(
        {
          replyPlan: req => {
            // Control reads are answered until the first write, so the
            // counter still matches then; the read-backs after it are not.
            if (req.Set !== undefined) written = true;
            if (req.Get === 'Energycontrolparameters' && written) {
              return { drop: true };
            }
            counter += 1;
            return { serial: counter };
          },
        },
        async r => {
          const s = r.session();
          const writes = writeEvents(s);
          await s.start();
          const results: Array<[boolean, string?]> = [];
          for (const value of [40, 41, 42, 43, 44]) {
            const ok = await s.setMinSoc(value);
            await waitFor(() => writes.length === results.length + 1);
            results.push([ok, r.sim.registers.get('3023')]);
          }
          expect(results).toEqual([
            [true, '40'],
            [true, '41'],
            [true, '42'],
            [true, '43'],
            [true, '44'],
          ]);
          for (const w of writes) expect(w.attempts).toBeLessThanOrEqual(2);
          expect(r.echoes()).toContain(
            'serial echo seen: SET Energycontrolparameters'
          );
        }
      );
    }, 60_000);

    it.each([false, true])(
      'review: min and max SOC at once, the min retry confirmed by its first late ack, the max write lost: not confirmed by the retry own ack (polls %s)',
      async polling => {
        let minAttempt = 0;
        let simRef: AeccSimulator | undefined;
        await rig(
          {
            replyPlan: req => {
              if (minSocOf(req) === '42') {
                minAttempt += 1;
                // Attempt 1's ack lands about 400 ms into attempt 2; attempt
                // 2's own ack 700 ms after it went out, after the late one.
                return { delayMs: minAttempt === 1 ? T + 1000 + 400 : 700 };
              }
              const set = req.SetControlInfo as Record<string, string> | null;
              // The max SOC write behind it is lost on the battery.
              if (set?.['3024'] === '90' && simRef) simRef.writes = 'lost';
              return undefined;
            },
          },
          async r => {
            simRef = r.sim;
            const s = r.session();
            const writes = writeEvents(s);
            if (polling) await s.start();
            // Arms the serial rule.
            expect(await s.setMaxSoc(95)).toBe(true);
            await waitFor(() => writes.length === 1);
            // As setSocLimits: both at once, max waits in the write lock.
            const [minOk, maxOk] = await Promise.all([
              s.setMinSoc(42),
              s.setMaxSoc(90),
            ]);
            expect(minOk).toBe(true);
            expect(maxOk).toBe(false);
            await waitFor(() => writes.length === 3);
            const byOperation = Object.fromEntries(
              writes.slice(1).map(w => [w.operation, [w.ok, w.attempts]])
            );
            expect(byOperation).toEqual({
              'min_soc(42%)': [true, 2],
              'max_soc(90%)': [false, 3],
            });
            expect(r.sim.registers.get('3023')).toBe('42');
            expect(r.sim.registers.get('3024')).toBe('95');
            expect(r.strays().length).toBeGreaterThanOrEqual(1);
          }
        );
      },
      60_000
    );

    it('NO SERIAL ECHO: the rule never arms, and the shape rule still stops a late schedule answer', async () => {
      await rig(
        {
          controlList: { EnergyManagement: '1' },
          controlListDelayMs: T + 300,
          replyPlan: () => ({ serial: null }),
        },
        async r => {
          r.sim.writes = 'lost';
          const s = r.session();
          const writes = writeEvents(s);
          const read = s.readControlList(['EnergyManagement']);
          expect(await s.setMinSoc(42)).toBe(false);
          expect(await read).toBeNull();
          expect(writes[0]?.attempts).toBe(3);
          expect(r.strays()).toHaveLength(1);
          expect(r.echoes()).toEqual([]);
        }
      );
    });

    it('WRONG ECHO (each reply carries the serial before): never armed, polls and writes as in 0.5.2', async () => {
      await rig(
        { replyPlan: req => ({ serial: Number(req.SerialNumber) - 1 }) },
        async r => {
          const s = r.session();
          const failed = failedPolls(s);
          const writes = writeEvents(s);
          await s.start();
          expect(await s.setMinSoc(42)).toBe(true);
          await waitFor(() => writes.length > 0 && polls(r.sim).length >= 2);
          expect(writes[0]?.attempts).toBe(1);
          expect(r.sim.registers.get('3023')).toBe('42');
          expect(failed()).toBe(0);
          expect(r.strays()).toEqual([]);
          expect(r.echoes()).toEqual([]);
          expect(r.sim.connections).toBe(1);
        }
      );
    });
  }
);
