import { expect, it, type TestContext } from 'vitest';
import { SessionRegistry } from '../../lib/session-registry';
import { startDevice, type TestDevice } from '../battery-device';
import sunpura from '../fixtures/sunpura-pv-and-ac.json';
import { AeccSimulator, type Scenario } from '../sim/aecc-simulator';
import { PacedClock } from './paced-clock';

/**
 * 0.7.1: two Sunpura batteries on one registry, as in the app. What goes out
 * again for one, or with the other 3020, never reaches the other battery, and
 * what is found of one is not used for the other.
 */

const SUN = 225;
interface One {
  sim: AeccSimulator;
  device: TestDevice;
  store: Map<string, unknown>;
  messages: string[];
  /** Every order: "1500 W with 3" or "self". */
  orders: () => string[];
}

async function two(t: TestContext, clock: PacedClock): Promise<[One, One]> {
  const sessions = new SessionRegistry();
  const make = async (id: string, name: string, deaf: string): Promise<One> => {
    const sim = await AeccSimulator.start({
      scenario: sunpura as unknown as Scenario,
      now: clock.now,
      namedRegisters: true,
      registerReads: false,
      replyPlan: req => {
        if (req.Get === 'EnergyParameter') follow();
        return undefined;
      },
    });
    sim.setSoc(50);
    /** Its power is what its registers ask, at every reading. */
    function follow(): void {
      const reg = (k: string): string => sim.registers.get(k) ?? '';
      const v = reg('3003').split(',');
      const asked = v[0] === '1' ? -Number(v[3]) : 0;
      const ac = reg('3030') !== '1' ? -SUN : reg('3020') === deaf ? 0 : asked;
      sim.setPower(ac + SUN);
    }
    const store = new Map<string, unknown>();
    const messages: string[] = [];
    const device = await startDevice(
      sim.port,
      {
        sessions,
        deviceMessage: async (_kind: string, text: string) =>
          void messages.push(text),
      },
      {
        dataId: id,
        name,
        clock,
        verifyS: 60,
        store,
        tile: { target_power_mode: 'homey' },
      }
    );
    t.onTestFinished(async () => {
      await device.onUninit();
      await sim.stop();
    });
    await clock.until(() => sim.requests.length > 1, 60);
    await (
      device as unknown as { measureSettings(): Promise<string> }
    ).measureSettings();
    const orders = (): string[] =>
      sim.requests.flatMap(r => {
        const p = (r.parsed as { SetControlInfo?: Record<string, string> })
          .SetControlInfo;
        if (p?.['3003'] === undefined) return [];
        const v = p['3003'].split(',');
        return p['3030'] === '1'
          ? [`${v[0] === '1' ? -Number(v[3]) : 0} W with ${p['3020']}`]
          : ['self'];
      });
    return { sim, device, store, messages, orders };
  };
  const a = await make('pair-a', 'Schuur', '3');
  const b = await make('pair-b', 'Zolder', 'none');
  for (const one of [a, b]) {
    one.device.driver = { getDevices: () => [a.device, b.device] };
  }
  return [a, b];
}

it('only the battery that does not follow gets another 3020, or an order again', async t => {
  const clock = new PacedClock();
  const [a, b] = await two(t, clock);
  await Promise.all(
    [a, b].map(one =>
      one.device.applyLiveCommand({ kind: 'power', watts: 1500 })
    )
  );
  await clock.until(() => a.messages.length > 0, 900);
  expect(a.orders()).toEqual(['1500 W with 3', '1500 W with 6']);
  expect(b.orders()).toEqual(['1500 W with 3']);
  // With two batteries the message says which one.
  expect(a.messages[0]).toContain('De accu “Schuur” deed niet');
  expect(b.messages).toEqual([]);
  // Of the other only that it did charge with 3.
  expect(b.store.get('orderBase')).toMatchObject({
    choice: '3',
    found: [],
    triedMs: null,
    did: ['charge'],
  });

  // The first does not do the next order at all, the second does.
  a.sim.ignores = 'all';
  await Promise.all(
    [a, b].map(one =>
      one.device.applyLiveCommand({ kind: 'self', mode: 'self' })
    )
  );
  a.sim.ignores = [];
  await clock.until(() => a.orders().length === 4, 300);
  expect(a.orders().slice(2)).toEqual(['self', 'self']);
  expect(b.orders().slice(1)).toEqual(['self']);
  await b.device.applyLiveCommand({ kind: 'power', watts: 0 });
  await a.device.applyLiveCommand({ kind: 'power', watts: 0 });
  expect([a.orders().at(-1), b.orders().at(-1)]).toEqual([
    '0 W with 6',
    '0 W with 3',
  ]);
  clock.stop();
}, 60_000);
