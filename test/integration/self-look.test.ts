import { describe, expect, it, type TestContext } from 'vitest';
import { DiagStore } from '../../lib/diag/diag-store';
import {
  AeccSession,
  type AeccSessionOptions,
  type SessionEvent,
} from '../../lib/session';
import { startDevice } from '../battery-device';
import sunpura from '../fixtures/sunpura-pv-and-ac.json';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { PacedClock } from './paced-clock';

/**
 * 0.7.1: on self-consumption without AI no order comes for hours or days. Every
 * ten minutes the battery is asked whether it still stands as its tile says:
 * only read, and told when it does not. On a simulated S2400.
 */

type Req = Record<string, unknown>;
const HOLD = '0,00:00,00:00,0,0,0,0,0,0,100,10';
const isName = (req: Req): boolean => req.Get === 'EnergycontrolparametersList';

/** What somebody does in the maker's app, and what the app calls it. */
const CHANGES: Array<[string, Record<string, string>, string]> = [
  ['the meter off', { 3022: '0' }, 'meter'],
  ['the AI on', { 3021: '1' }, 'ai'],
  [
    'a schedule of its own',
    { 3030: '1', 3003: '1,13:00,15:00,-800,0,6,5,0,0,100,10' },
    'power',
  ],
];

async function battery(clock: PacedClock): Promise<AeccSimulator> {
  return AeccSimulator.start({
    now: clock.now,
    scenario: {
      ...sunpura,
      registers: {
        ...sunpura.registers,
        21: '1.4.9.9.9.3.8',
        3000: '1',
        3021: '0',
        3022: '1',
        3030: '0',
        3003: HOLD,
      },
    } as unknown as Scenario,
    namedRegisters: true,
    registerReads: false,
  });
}

describe.concurrent('the session', () => {
  async function rig(t: TestContext, over: Partial<AeccSessionOptions> = {}) {
    const clock = new PacedClock();
    const sim = await battery(clock);
    const session = new AeccSession({
      host: '127.0.0.1',
      port: sim.port,
      brand: 'sunpura',
      limits: { maxChargeW: 2400, maxDischargeW: 2400 },
      ...clock.session,
      pollIntervalMs: 5000,
      ...over,
    });
    t.onTestFinished(async () => {
      await session.stop();
      clock.stop();
      await sim.stop();
    });
    const events: SessionEvent[] = [];
    session.subscribe(event => events.push(event));
    const begin = async (): Promise<void> => {
      await session.start();
      await session.readControlList(['EnergyManagement']);
    };
    const count = (what: (q: Req) => boolean): number =>
      sim.requests.filter(r => what(r.parsed as Req)).length;
    return {
      sim,
      session,
      clock,
      begin,
      checks: () => events.flatMap(e => (e.type === 'check' ? [e.check] : [])),
      looks: () => count(isName),
      sets: () => count(q => q.Set !== undefined),
    };
  }
  const change = (sim: AeccSimulator, regs: Record<string, string>): void => {
    for (const [k, v] of Object.entries(regs)) sim.registers.set(k, v);
  };

  it.for(CHANGES)(
    'somebody puts %s: seen twice within 11 minutes, and nothing written',
    { timeout: 40_000 },
    async ([, regs], t) => {
      const r = await rig(t);
      await r.begin();
      await r.session.setWorkMode('self_consumption_local');
      const since = r.session.lastCheck!.atMs;
      await r.clock.wait(15 * 60);
      expect(r.session.holdsSince(since)).toBe(true);
      const from = r.clock.now();
      change(r.sim, regs);
      await r.clock.until(() => r.session.lastCheck!.twice, 1200);
      // Ten minutes, and 15 s more for the second look.
      expect((r.clock.now() - from) / 60_000).toBeLessThan(11);
      expect(r.session.lastCheck).toMatchObject({ calm: true });
      await r.clock.wait(20 * 60);
      expect(r.sets()).toBe(1);
      // What the steering goes by is the look right after the order, as before.
      expect(r.session.holdsSince(since)).toBe(true);
    }
  );

  it('all is well: one question in ten minutes', async t => {
    const r = await rig(t);
    await r.begin();
    await r.session.setWorkMode('self_consumption_local');
    await r.clock.wait(30);
    const n = r.looks();
    await r.clock.wait(62 * 60);
    expect(r.looks() - n).toBe(6);
    expect(r.checks().some(c => c.twice)).toBe(false);
  }, 40_000);

  it('after a start of the app: by the tile, without an order', async t => {
    const r = await rig(t);
    r.session.keepSelf();
    await r.begin();
    expect(r.checks()).toEqual([]);
    await r.clock.wait(11 * 60);
    expect(r.session.lastCheck).toMatchObject({ calm: true, kept: true });
    expect(r.session.lastCheck!.entries!.some(e => e.match === false)).toBe(
      false
    );
    change(r.sim, { 3022: '0' });
    await r.clock.until(() => r.session.lastCheck!.twice, 1200);
    expect(r.sets()).toBe(0);
    // The steering knows nothing of it.
    expect(r.session.holdsSince(0)).toBeNull();
  }, 40_000);

  it.for<[string, Partial<AeccSessionOptions>, string]>([
    ['on the maker’s AI, whose cloud writes slots', {}, 'self_consumption'],
    [
      'with the check switched off',
      { verifyIntervalMs: 0 },
      'self_consumption_local',
    ],
    ['another brand', { brand: 'fossibot' }, 'self_consumption_local'],
  ])('no question: %s', { timeout: 40_000 }, async ([, over, mode], t) => {
    const r = await rig(t, over);
    await r.begin();
    await r.session.setWorkMode(
      mode as 'self_consumption' | 'self_consumption_local'
    );
    await r.clock.wait(60);
    const n = r.looks();
    await r.clock.wait(30 * 60);
    expect(r.looks()).toBe(n);
  });

  it('a battery that keeps silent: no message, and one question each time', async t => {
    const r = await rig(t);
    await r.begin();
    await r.session.setWorkMode('self_consumption_local');
    await r.clock.wait(30);
    r.sim.namedOverride = Object.fromEntries(
      [
        'EnergyManagement',
        'PowerControlPeriod1',
        'AIEnabled',
        'MeterEnabled',
        'ScheduledModeEnabled',
      ].map(name => [name, null])
    );
    const n = r.looks();
    await r.clock.wait(31 * 60);
    expect(r.looks() - n).toBeLessThanOrEqual(3);
    expect(r.checks().some(c => c.twice)).toBe(false);
  }, 40_000);
});

describe.concurrent('the battery device', () => {
  async function start(t: TestContext, mode: 'live' | 'shadow', tile: string) {
    const clock = new PacedClock();
    const sim = await battery(clock);
    const settings = new Map<string, unknown>([['emsMode', mode]]);
    const app = {
      get: (key: string) => settings.get(key),
      set: (key: string, value: unknown) => void settings.set(key, value),
    };
    const diag = new DiagStore(() => app);
    const messages: string[] = [];
    const dev = await startDevice(
      sim.port,
      {
        diag,
        settings: app,
        deviceMessage: async (_kind: string, text: string) =>
          void messages.push(text),
      },
      { clock, verifyS: 60, tile: { target_power_mode: tile } }
    );
    t.onTestFinished(async () => {
      await dev.onUninit();
      clock.stop();
      await sim.stop();
    });
    await clock.until(() => sim.requests.length > 1, 60);
    // How the app learns that this battery answers by name.
    await (
      dev as unknown as { measureSettings(): Promise<string> }
    ).measureSettings();
    const record = () => Object.values(diag.devices())[0]?.command ?? null;
    const sets = () =>
      sim.requests.filter(r => (r.parsed as Req).Set !== undefined).length;
    return { sim, clock, messages, record, sets };
  }

  it('the tile says self-consumption after a start: told once, in plain words', async t => {
    const r = await start(t, 'live', 'self');
    r.sim.registers.set('3022', '0');
    await r.clock.until(() => r.messages.length > 0, 1500);
    expect(r.messages[0]!.replace(/^\d\d:\d\d – /, '')).toBe(
      'De accu staat anders dan zijn tegel zegt (Zelfconsumptie). Bij “meter volgen” vroeg de app aan, maar in de accu staat uit. Iets of iemand anders kan dat veranderd hebben, bijvoorbeeld in de app van de fabrikant. Deze app zet het niet terug; bij zijn volgende opdracht zet hij alles weer goed.'
    );
    expect(r.record()).toMatchObject({
      kept: true,
      differs: [{ what: 'meter', asked: '1', found: '0' }],
    });
    await r.clock.wait(660);
    expect(r.messages).toHaveLength(1);
    expect(r.sets()).toBe(0);
  }, 60_000);

  it('Live does not steer: at Help, System only', async t => {
    const r = await start(t, 'shadow', 'self');
    r.sim.registers.set('3021', '1');
    await r.clock.until(() => (r.record()?.differs.length ?? 0) > 0, 1500);
    await r.clock.wait(90);
    expect(r.messages).toEqual([]);
  }, 60_000);

  it.for(['device', 'homey'])(
    'the tile says %s after a start: nothing to compare with',
    { timeout: 60_000 },
    async (tile, t) => {
      const r = await start(t, 'live', tile);
      r.sim.registers.set('3022', '0');
      await r.clock.wait(660);
      expect(r.record()).toBeNull();
      expect(r.messages).toEqual([]);
    }
  );
});
