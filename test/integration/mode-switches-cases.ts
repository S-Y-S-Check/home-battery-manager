import { afterEach, describe, expect, it } from 'vitest';
import { DiagStore } from '../../lib/diag/diag-store';
import { AeccSession, systemScheduler } from '../../lib/session';
import { startDevice, type TestDevice } from '../battery-device';
import jetSingleUnit from '../fixtures/jet-single-unit.json';
import {
  AeccSimulator,
  type Linkage,
  type ReplyPlan,
  type Scenario,
  type SimulatorOptions,
} from '../sim/aecc-simulator';
import { FAST_OPTS, waitFor } from './helpers';

/**
 * 0.6.10: firmware on which the mode (3030) changes the AI (3021) and the
 * meter (3022) with it, as the maker's page of 21-12-2026 says. Self-consumption
 * without AI must end with the AI off, and a battery that has it right after
 * one message, as the S2400 with 1.4.9.9.9.3.8, must get nothing more.
 */
let sim: AeccSimulator;
let device: TestDevice | undefined;
let session: AeccSession | undefined;
/** Asked for every request before the battery does it. */
let onRequest: (req: Record<string, unknown>) => void = () => undefined;
/** What happens to its answer. */
let replies: (req: Record<string, unknown>) => ReplyPlan | undefined = () =>
  undefined;

afterEach(async () => {
  onRequest = () => undefined;
  replies = () => undefined;
  await device?.onUninit();
  await session?.stop();
  device = undefined;
  session = undefined;
  await sim.stop();
});

const startSim = async (
  linkage: Linkage | undefined,
  over: Partial<SimulatorOptions> = {}
): Promise<void> => {
  sim = await AeccSimulator.start({
    scenario: jetSingleUnit as unknown as Scenario,
    namedRegisters: true,
    registerReads: false,
    linkage,
    replyPlan: req => {
      onRequest(req);
      return replies(req);
    },
    ...over,
  });
};

async function battery(
  linkage: Linkage | undefined,
  known = true,
  firmware = 'new'
) {
  const { last_poll, registers } = jetSingleUnit as unknown as Scenario;
  const scenario = { last_poll, registers: { ...registers, 21: firmware } };
  await startSim(linkage, { scenario });
  const settings = new Map<string, unknown>([['emsMode', 'live']]);
  const store = {
    get: (key: string) => settings.get(key),
    set: (key: string, value: unknown) => void settings.set(key, value),
  };
  const diag = new DiagStore(() => store);
  const messages: string[] = [];
  const dev = await startDevice(
    sim.port,
    {
      diag,
      settings: store,
      deviceMessage: async (_kind: string, text: string) =>
        void messages.push(text),
    },
    { fastClock: true }
  );
  device = dev;
  await waitFor(() => sim.requests.length > 1, 5000, 5);
  if (known) {
    // How the app learns that this battery answers by name.
    await (
      dev as unknown as { measureSettings(): Promise<string> }
    ).measureSettings();
  }
  const command = () => Object.values(diag.devices())[0]?.command ?? null;
  return { dev, messages, command };
}

const SELF = { kind: 'self', mode: 'self' } as const;
const AGAIN = { 3021: '0', 3022: '1' };
/** Some seconds of the app, 50 times shorter here. */
const wait = (appS: number): Promise<void> =>
  new Promise(resolve => setTimeout(resolve, appS * 20));
const sets = (): string[] =>
  sim.requests.flatMap(r => {
    const p = r.parsed as { SetControlInfo?: object };
    return p.SetControlInfo === undefined
      ? []
      : [r.raw.slice(r.raw.indexOf('"SetControlInfo":') + 17, -1)];
  });
const has = (): string =>
  ['3000', '3020', '3021', '3022', '3030']
    .map(k => sim.registers.get(k))
    .join();
const SELF_TEXT =
  '{"3000":"1","3003":"0,00:00,00:00,0,0,0,0,0,0,100,10","3020":"3","3021":"0","3022":"1","3030":"0"}';

export function withoutAi(): void {
  describe('self-consumption without AI', () => {
    it.each(['text', 'modeLast'] as const)(
      'the mode put the AI on (%s): the switches once more, and it is off',
      async linkage => {
        const { dev, messages, command } = await battery(linkage);
        expect((await dev.applyLiveCommand(SELF)).ok).toBe(true);
        expect(has()).toBe('1,3,1,1,0');
        await waitFor(() => (command()?.readAt ?? null) !== null, 5000, 5);
        expect(has()).toBe('1,3,0,1,0');
        expect(sets()).toEqual([SELF_TEXT, JSON.stringify(AGAIN)]);
        expect(command()).toMatchObject({ differs: [] });
        // Nothing more after it, and nothing to tell.
        await wait(260);
        expect(sets()).toHaveLength(2);
        expect(messages).toEqual([]);
      },
      20_000
    );

    it.each([undefined, 'modeFirst'] as const)(
      'right after one message (%s): the same bytes as 0.6.9 and nothing more',
      async linkage => {
        const { dev, command } = await battery(linkage);
        await dev.applyLiveCommand(SELF);
        await waitFor(() => (command()?.readAt ?? null) !== null, 5000, 5);
        await wait(260);
        expect(sets()).toEqual([SELF_TEXT]);
        expect(has()).toBe('1,3,0,1,0');
      },
      20_000
    );

    it('the second message lost: once more at the next look', async () => {
      const { dev, messages, command } = await battery('text');
      let n = 0;
      onRequest = req => {
        if (req.Set === undefined) return;
        n += 1;
        sim.writes = n === 2 ? 'lost' : 'ok';
      };
      await dev.applyLiveCommand(SELF);
      await waitFor(() => sets().length === 2, 5000, 5);
      expect(has()).toBe('1,3,1,1,0');
      await waitFor(() => sets().length === 3, 5000, 5);
      await waitFor(() => command()?.differs.length === 0, 5000, 5);
      expect(has()).toBe('1,3,0,1,0');
      await wait(260);
      expect(sets()).toHaveLength(3);
      expect(messages).toEqual([]);
    }, 20_000);

    it('a battery that keeps its AI on: the switches once, then it is told', async () => {
      const { dev, messages, command } = await battery('text');
      sim.namedOverride = { AIEnabled: '1' };
      await dev.applyLiveCommand(SELF);
      await waitFor(() => messages.length > 0, 10_000, 5);
      await wait(100);
      expect(sets()).toHaveLength(2);
      expect(messages).toHaveLength(1);
      expect(messages[0]).toContain(
        'Bij “Sunpura AI” vroeg de app uit, maar in de accu staat aan'
      );
      expect(command()!.differs).toHaveLength(1);
    }, 20_000);

    it('a power order right after it goes first and nothing follows it', async () => {
      const { dev } = await battery('text');
      const self = dev.applyLiveCommand(SELF);
      const power = dev.applyLiveCommand({ kind: 'power', watts: 2000 });
      expect([(await self).ok, (await power).ok]).toEqual([true, true]);
      await wait(60);
      expect(sets()).toHaveLength(2);
      expect(has()).toBe('1,3,0,0,1');
    }, 20_000);

    it('a power order while the switches go out comes after them', async () => {
      const { dev } = await battery('text');
      let power: Promise<{ ok: boolean }> | undefined;
      onRequest = req => {
        const info = req.SetControlInfo as Record<string, string> | undefined;
        if (info !== undefined && !('3030' in info)) {
          power ??= dev.applyLiveCommand({ kind: 'power', watts: 2000 });
        }
      };
      await dev.applyLiveCommand(SELF);
      await waitFor(() => power !== undefined, 5000, 5);
      expect((await power)?.ok).toBe(true);
      await wait(60);
      expect(sets()).toHaveLength(3);
      expect(has()).toBe('1,3,0,0,1');
    }, 20_000);

    it('a charge limit right after it does not hide the AI', async () => {
      const { dev } = await battery('text');
      const self = dev.applyLiveCommand(SELF);
      const limit = dev.setSocLimits(20, 90);
      await Promise.all([self, limit]);
      await waitFor(() => has() === '1,3,0,1,0', 5000, 5);
      expect(sets().at(-1)).toBe(JSON.stringify(AGAIN));
    }, 20_000);
  });
}

/** Somebody puts the AI on in the maker's app. */
const choosesAi = (): void => void sim.registers.set('3021', '1');
/** No answer to the read by name, for as long as `lost` is true. */
const losesNames = (): { lost: boolean } => {
  const now = { lost: true };
  replies = req =>
    now.lost && req.Get === 'EnergycontrolparametersList'
      ? { drop: true }
      : undefined;
  return now;
};

export function chosenAi(): void {
  describe('the AI that somebody chose stays on', () => {
    // Seconds after the order.
    it.each([3, 20, 60, 180, 300])(
      'put on %i s after the order, any firmware',
      async after => {
        const { dev, command } = await battery('text');
        // The battery holds one other thing otherwise: it is looked at again
        // after 15 s and after 4 minutes.
        sim.namedOverride = { MeterEnabled: '0' };
        await dev.applyLiveCommand(SELF);
        await waitFor(() => (command()?.readAt ?? null) !== null, 5000, 5);
        expect(has()).toBe('1,3,0,1,0');
        const n = sets().length;
        await wait(after - 2);
        choosesAi();
        await wait(330);
        expect(sets()).toHaveLength(n);
        expect(sim.registers.get('3021')).toBe('1');
      },
      30_000
    );

    it('also when the look after the switches got no answer', async () => {
      const { dev } = await battery('text');
      let names: { lost: boolean } | undefined;
      onRequest = req => {
        const info = req.SetControlInfo as Record<string, string> | undefined;
        if (info !== undefined && !('3030' in info)) names = losesNames();
      };
      await dev.applyLiveCommand(SELF);
      await waitFor(() => names !== undefined, 5000, 5);
      await wait(8);
      expect(has()).toBe('1,3,0,1,0');
      choosesAi();
      names!.lost = false;
      await wait(330);
      expect(sets()).toHaveLength(2);
      expect(sim.registers.get('3021')).toBe('1');
    }, 30_000);

    it('also between the switches and the look after them', async () => {
      const { dev } = await battery('text');
      let gone = false;
      onRequest = req => {
        const info = req.SetControlInfo as Record<string, string> | undefined;
        if (gone && req.Get === 'EnergycontrolparametersList') choosesAi();
        if (info !== undefined && !('3030' in info)) gone = true;
      };
      await dev.applyLiveCommand(SELF);
      await wait(330);
      expect(sets()).toHaveLength(2);
      expect(sim.registers.get('3021')).toBe('1');
    }, 30_000);

    it('also when the app could not look before', async () => {
      const { dev, command } = await battery('modeFirst');
      const names = losesNames();
      await dev.applyLiveCommand(SELF);
      await wait(100);
      choosesAi();
      names.lost = false;
      await waitFor(() => (command()?.readAt ?? null) !== null, 10_000, 5);
      await wait(100);
      expect(sets()).toEqual([SELF_TEXT]);
      expect(sim.registers.get('3021')).toBe('1');
    }, 30_000);
  });
}

export function measuredFirmware(): void {
  describe('the firmware that was measured (1.4.9.9.9.3.8)', () => {
    const MEASURED = '1.4.9.9.9.3.8';

    it('is not written either when it never told its firmware', async () => {
      const lost = { drop: true };
      replies = req => (req.Get === 'DeviceManagement' ? lost : undefined);
      const { dev } = await battery(undefined, true, MEASURED);
      await dev.applyLiveCommand(SELF);
      choosesAi();
      await wait(330);
      expect(sets()).toEqual([SELF_TEXT]);
      expect(sim.registers.get('3021')).toBe('1');
    }, 30_000);

    it('from AI to without AI, an old answer for some seconds: one message', async () => {
      const { dev, command } = await battery(undefined, true, MEASURED);
      await dev.applyLiveCommand({ kind: 'self', mode: 'device' });
      await wait(5);
      sim.namedOverride = { AIEnabled: '1' };
      await dev.applyLiveCommand(SELF);
      await wait(8);
      sim.namedOverride = {};
      await waitFor(() => command()?.differs.length === 0, 10_000, 5);
      expect(sets()).toHaveLength(2);
    }, 30_000);

    it('a charge limit during the check of the order: no question more', async () => {
      const { dev } = await battery(undefined, true, MEASURED);
      const n = sim.requests.length;
      await dev.applyLiveCommand(SELF);
      // Half a second later the check would ask; the limits are first.
      await dev.setSocLimits(20, 90);
      await wait(260);
      const names = sim.requests
        .slice(n)
        .filter(r => r.raw.includes('"AIEnabled"'));
      expect(names).toHaveLength(0);
      expect(sets()).toHaveLength(3);
    }, 30_000);

    it('the AI chosen right after a start of the app stays on', async () => {
      const { dev } = await battery(undefined, false, MEASURED);
      await waitFor(() => sim.requests.length > 3, 5000, 5);
      await dev.applyLiveCommand(SELF);
      await wait(30);
      choosesAi();
      await dev.measureSettings();
      await wait(300);
      expect(sets()).toEqual([SELF_TEXT]);
    }, 30_000);
  });
}

export function noAnswer(): void {
  describe('no answer at the worst moment', () => {
    it('the first look lost: again after 15 s, and the AI goes off', async () => {
      const { dev } = await battery('text');
      const names = losesNames();
      await dev.applyLiveCommand(SELF);
      await wait(8);
      names.lost = false;
      await waitFor(() => has() === '1,3,0,1,0', 1200, 5);
      expect(sets()).toHaveLength(2);
    }, 20_000);

    // Two questions lost before the battery ever told its AI: the app then never
    // asks for it again in this session (NAME_SILENCE in check-route.ts).
    it('two looks lost early on: a later order is still put right', async () => {
      const { dev } = await battery('text', false);
      await waitFor(() => sim.requests.length > 3, 5000, 5);
      // As the app reads the settings now and then: without the AI.
      await (
        dev as unknown as { session: AeccSession }
      ).session.readControlList(['EnergyManagement', 'ScheduledModeEnabled']);
      const names = losesNames();
      await dev.applyLiveCommand(SELF);
      await wait(100);
      names.lost = false;
      await dev.applyLiveCommand({ kind: 'power', watts: 0 });
      await wait(40);
      await dev.applyLiveCommand(SELF);
      await wait(330);
      expect(has()).toBe('1,3,0,1,0');
    }, 20_000);

    it('right after a start of the app: at once, not after 2 minutes', async () => {
      const { dev } = await battery('text', false);
      await waitFor(() => sim.requests.length > 3, 5000, 5);
      await dev.applyLiveCommand(SELF);
      await waitFor(() => has() === '1,3,0,1,0', 1200, 5);
      expect(sets()).toHaveLength(2);
    }, 20_000);

    it('the switches without an answer hold an order up 5 s, not 10', async () => {
      await startSim('text');
      session = new AeccSession({
        host: '127.0.0.1',
        port: sim.port,
        brand: 'sunpura',
        limits: { maxChargeW: 800, maxDischargeW: 800 },
        scheduler: systemScheduler,
        ...FAST_OPTS,
        readTimeoutMs: 3000,
        checkTimeoutMs: 1500,
      });
      const s = session;
      await s.start();
      await s.readControlList(['AIEnabled']);
      let sentAt = 0;
      onRequest = req => {
        const info = req.SetControlInfo as Record<string, string> | undefined;
        sim.writes = info !== undefined && !('3030' in info) ? 'lost' : 'ok';
        if (sim.writes === 'lost') sentAt = Date.now();
      };
      await s.setWorkMode('self_consumption_local');
      await waitFor(() => sentAt > 0, 5000, 5);
      expect(await s.setTargetPower(500)).toBe(true);
      expect(Date.now() - sentAt).toBeLessThan(2200);
      expect(has()).toBe('1,6,0,0,1');
    }, 20_000);
  });
}

export function otherOrders(): void {
  describe('the other orders are one message on every firmware', () => {
    it.each([undefined, 'text', 'modeFirst', 'modeLast'] as const)(
      'power, wait and the maker’s AI (%s)',
      async linkage => {
        const { dev } = await battery(linkage);
        for (const watts of [2000, -800, 0]) {
          const n = sets().length;
          await dev.applyLiveCommand({ kind: 'power', watts });
          await wait(40);
          expect(sets()).toHaveLength(n + 1);
          expect(has()).toBe('1,3,0,0,1');
        }
        const n = sets().length;
        await dev.applyLiveCommand({ kind: 'self', mode: 'device' });
        await wait(40);
        expect(sets()).toHaveLength(n + 1);
        expect(has()).toBe('1,3,1,1,0');
      },
      20_000
    );
  });
}

export function byRegister(): void {
  describe('a battery that answers by register number', () => {
    const start = async (brand: 'sunpura' | 'aeg'): Promise<AeccSession> => {
      await startSim('text', { namedRegisters: false, registerReads: true });
      session = new AeccSession({
        host: '127.0.0.1',
        port: sim.port,
        brand,
        limits: { maxChargeW: 800, maxDischargeW: 800 },
        scheduler: systemScheduler,
        ...FAST_OPTS,
      });
      await session.start();
      return session;
    };

    it('is put right too, also when the first try gets lost', async () => {
      const s = await start('sunpura');
      let n = 0;
      onRequest = req => {
        if (req.Set === undefined) return;
        n += 1;
        sim.writes = n === 2 ? 'lost' : 'ok';
      };
      expect(await s.setWorkMode('self_consumption_local')).toBe(true);
      await waitFor(() => s.lastCheck?.readAtMs != null, 10_000, 10);
      expect(has()).toBe('1,3,0,1,0');
      expect(sets()).toHaveLength(3);
      expect(s.lastCheck!.entries!.some(e => e.match === false)).toBe(false);
    }, 20_000);

    it('of two batteries only the one whose AI went on is written', async () => {
      const s = await start('sunpura');
      const other = await AeccSimulator.start({
        scenario: jetSingleUnit as unknown as Scenario,
      });
      const second = new AeccSession({
        host: '127.0.0.1',
        port: other.port,
        brand: 'sunpura',
        limits: { maxChargeW: 800, maxDischargeW: 800 },
        scheduler: systemScheduler,
        ...FAST_OPTS,
      });
      try {
        await second.start();
        await Promise.all(
          [s, second].map(one => one.setWorkMode('self_consumption_local'))
        );
        await waitFor(() => s.lastCheck?.readAtMs != null, 10_000, 10);
        await waitFor(() => second.lastCheck?.readAtMs != null, 10_000, 10);
        expect(sets()).toHaveLength(2);
        const writes = other.requests.filter(r => r.raw.includes('"Set"'));
        expect(writes).toHaveLength(1);
      } finally {
        await second.stop();
        await other.stop();
      }
    }, 20_000);

    it('another brand is written as before', async () => {
      const s = await start('aeg');
      expect(await s.setWorkMode('self_consumption_local')).toBe(true);
      await waitFor(() => s.lastCheck?.readAtMs != null, 10_000, 10);
      expect(sets()).toEqual([SELF_TEXT]);
    }, 20_000);
  });
}
