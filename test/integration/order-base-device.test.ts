import { afterEach, describe, expect, it } from 'vitest';
import { DiagStore } from '../../lib/diag/diag-store';
import { startDevice, type TestDevice } from '../battery-device';
import sunpura from '../fixtures/sunpura-pv-and-ac.json';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { PacedClock } from './paced-clock';

/**
 * 0.7.1: the battery device from an order that is not followed with 3020 = 3
 * to what it keeps, what is told and what stands at Help, System. On a clock that
 * waits for the battery (paced-clock.ts).
 */

const SUN = 225;
let sim: AeccSimulator;
let clock: PacedClock;
let device: TestDevice | undefined;
/** With this 3020 the battery does nothing; "both": whatever it is. */
let deaf = '3';
const deafTo = (base: string): boolean => deaf === 'both' || base === deaf;

afterEach(async () => {
  await device?.onUninit();
  device = undefined;
  clock.stop();
  await sim.stop();
});

async function start(
  store: Map<string, unknown>,
  raw: Record<string, string | number | boolean> = {}
) {
  clock = new PacedClock();
  sim = await AeccSimulator.start({
    now: clock.now,
    replyPlan: req => {
      if (req.Get === 'EnergyParameter') follow();
      return undefined;
    },
    scenario: {
      ...sunpura,
      registers: { ...sunpura.registers, 21: '1.4.9.9.9.3.8' },
    } as unknown as Scenario,
    namedRegisters: true,
    registerReads: false,
  });
  sim.setSoc(50);
  /** Its power is what its registers ask, at every reading. */
  function follow(): void {
    const reg = (k: string): string => sim.registers.get(k) ?? '';
    const v = reg('3003').split(',');
    const asked = v[0] === '1' ? -Number(v[3]) : 0;
    const ac = reg('3030') !== '1' ? -SUN : deafTo(reg('3020')) ? 0 : asked;
    sim.setPower(ac + SUN);
  }
  const settings = new Map<string, unknown>([['emsMode', 'live']]);
  const app = {
    get: (key: string) => settings.get(key),
    set: (key: string, value: unknown) => void settings.set(key, value),
  };
  const diag = new DiagStore(() => app);
  const messages: Array<[string, string]> = [];
  device = await startDevice(
    sim.port,
    {
      diag,
      settings: app,
      deviceMessage: async (kind: string, text: string) =>
        void messages.push([kind, text.replace(/\u00a0|\u202f/g, ' ')]),
    },
    { clock, store, raw, tile: { target_power_mode: 'self' } }
  );
  await clock.until(() => sim.requests.length > 1, 60);
  const bases = (): string[] =>
    sim.requests.flatMap(r => {
      const p = (r.parsed as { SetControlInfo?: Record<string, string> })
        .SetControlInfo;
      return p?.['3030'] === '1' ? [p['3020']!] : [];
    });
  const record = () => Object.values(diag.devices())[0]?.base ?? null;
  return { dev: device, messages, bases, record };
}

describe('the battery device and an order that is not followed with 3', () => {
  it('goes on with 6, says so once, and does that after a restart too', async () => {
    deaf = '3';
    const store = new Map<string, unknown>();
    const a = await start(store);
    await a.dev.applyLiveCommand({ kind: 'power', watts: 1500 });
    await clock.until(() => a.messages.length > 0, 900);
    expect(a.bases()).toEqual(['3', '6']);
    expect(a.messages).toHaveLength(1);
    expect(a.messages[0]![0]).toBe('problem');
    expect(a.messages[0]![1]).toMatch(
      /^\d\d:\d\d – De accu deed niet wat de app vroeg \(laden uit het net met 1\.500 W\)/
    );
    expect(a.record()).toMatchObject({ said: 'day', choice: '3' });
    expect(store.get('orderBase')).toMatchObject({
      choice: '3',
      firmware: '1.4.9.9.9.3.8',
      found: [expect.any(Number)],
    });
    // It counts for the limit of a day, also after a restart.
    expect(store.get('ordersAgain')).toEqual([expect.any(Number)]);
    // The tile did not move, and Live has nothing to put right.
    expect(a.dev.tile.get('target_power')).toBe(1500);
    expect(a.dev.orderUnanswered()).toBe(false);
    await a.dev.onUninit();
    clock.stop();
    await sim.stop();

    const b = await start(store);
    await b.dev.applyLiveCommand({ kind: 'power', watts: 900 });
    await clock.wait(20);
    expect(b.bases()).toEqual(['6']);
    expect(b.messages).toEqual([]);
  }, 60_000);

  it('neither helps: nothing is told of it, and Help, System shows it', async () => {
    deaf = 'both';
    const store = new Map<string, unknown>();
    const r = await start(store);
    await r.dev.applyLiveCommand({ kind: 'power', watts: 1500 });
    await clock.until(() => r.record()?.said === 'nothing', 900);
    expect(r.bases()).toEqual(['3', '6']);
    expect(r.messages).toEqual([]);
    expect(store.get('orderBase')).toMatchObject({ found: [], trying: null });
  }, 60_000);
});

describe('the limit of a day', () => {
  it('goes over a restart: no more orders again, and the first one as always', async () => {
    deaf = '3';
    const now = Date.now();
    const store = new Map<string, unknown>([
      ['ordersAgain', Array.from({ length: 10 }, (_, i) => now - i * 60_000)],
    ]);
    const r = await start(store);
    await r.dev.applyLiveCommand({ kind: 'power', watts: 1500 });
    await clock.wait(400);
    expect(r.bases()).toEqual(['3']);
    expect(r.record()).toBeNull();
  }, 60_000);
});

describe('the switch for orders again', () => {
  it('the switch is off: one order, as in 0.7.0', async () => {
    deaf = '3';
    const r = await start(new Map(), { order_again: false });
    await r.dev.applyLiveCommand({ kind: 'power', watts: 1500 });
    await clock.wait(400);
    expect(r.bases()).toEqual(['3']);
    expect(r.record()).toBeNull();
  }, 60_000);

  it('switched off while an order runs: nothing goes out, nor after it', async () => {
    deaf = '3';
    const r = await start(new Map());
    await r.dev.applyLiveCommand({ kind: 'power', watts: 1500 });
    const oldSettings = { ...r.dev.raw };
    r.dev.raw = { ...r.dev.raw, order_again: false };
    await r.dev.onSettings({
      oldSettings,
      newSettings: r.dev.raw,
      changedKeys: ['order_again'],
    });
    await clock.wait(400);
    expect(r.bases()).toEqual(['3']);
  }, 60_000);
});
