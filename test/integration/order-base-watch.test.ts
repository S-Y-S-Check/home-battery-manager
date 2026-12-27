import { describe, expect, it, type TestContext } from 'vitest';
import {
  AeccSimulator,
  type ReplyPlan,
  type Scenario,
} from '../sim/aecc-simulator';
import {
  AeccSession,
  type AeccSessionOptions,
  type SessionEvent,
} from '../../lib/session';
import type { ControlPayload } from '../../lib/protocol/control';
import type { BaseKept } from '../../lib/protocol/order-base';
import sunpura from '../fixtures/sunpura-pv-and-ac.json';
import { PacedClock } from './paced-clock';

/**
 * 0.7.1: a Sunpura that does not follow an own order with the 3020 that was
 * chosen gets the same order once with the other value (order-base.ts). On a
 * simulated S2400 whose power follows its registers, on a clock that waits for
 * it (paced-clock.ts).
 */

type Req = Record<string, unknown>;
const isName = (req: Req): boolean => req.Get === 'EnergycontrolparametersList';
/** Its own panels in the fixture (W). */
const SUN = 225;

/** What the battery takes from the house (W) with these registers. */
type Does = (asked: number, base: string) => number;
const deaf =
  (value: string, instead = 0): Does =>
  (asked, base) =>
    base === value ? instead : asked;

interface Rig {
  sim: AeccSimulator;
  session: AeccSession;
  events: SessionEvent[];
  answers: { now: (req: Req) => ReplyPlan | undefined };
  does: { now: Does };
  /** The own orders so far: W and 3020, and how long after the first (s). */
  orders: () => string[];
  at: () => number[];
  /** So many seconds of the app; and until something holds. */
  wait: (appS: number) => Promise<void>;
  until: (holds: () => boolean, maxS: number) => Promise<void>;
  base: () => Array<Extract<SessionEvent, { type: 'base' }>>;
}

async function rig(
  t: TestContext,
  does: Does,
  over: Partial<AeccSessionOptions> = {},
  o: { soc?: number; kept?: BaseKept; known?: boolean; byNumber?: true } = {}
): Promise<Rig> {
  const answers: Rig['answers'] = { now: () => undefined };
  const clock = new PacedClock();
  const now: Rig['does'] = { now: does };
  const sim = await AeccSimulator.start({
    scenario: {
      ...sunpura,
      registers: { ...sunpura.registers, 21: '1.4.9.9.9.3.8' },
    } as unknown as Scenario,
    now: clock.now,
    namedRegisters: o.byNumber !== true,
    registerReads: o.byNumber === true,
    replyPlan: req => {
      if (req.Get === 'EnergyParameter') follow();
      return answers.now(req);
    },
  });
  sim.setSoc(o.soc ?? 50);
  /** Its power is what its registers ask, at every reading. */
  function follow(): void {
    const reg = (k: string): string => sim.registers.get(k) ?? '';
    const v = reg('3003').split(',');
    const asked = v[0] === '1' ? -Number(v[3]) : 0;
    const ac = reg('3030') === '1' ? now.now(asked, reg('3020')) : -SUN;
    sim.setPower(ac + SUN);
  }
  sim.controlStatus = true;
  const session = new AeccSession({
    host: '127.0.0.1',
    port: sim.port,
    brand: 'sunpura',
    orderBase: '3',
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
  if (o.kept !== undefined) session.keepBase(o.kept);
  await session.start();
  if (o.known !== false) await session.readControlList(['EnergyManagement']);
  const sets = () =>
    sim.requests.filter(r => (r.parsed as Req).Set !== undefined);
  return {
    sim,
    session,
    events,
    answers,
    does: now,
    orders: () =>
      sets().map(r => {
        const p = (r.parsed as Req).SetControlInfo as ControlPayload;
        const v = p['3003']!.split(',');
        return p['3030'] === '1'
          ? `${v[0] === '1' ? -Number(v[3]) : 0} W with ${p['3020']}`
          : 'self';
      }),
    at: () => {
      const all = sets().map(r => r.at);
      return all.map(ms => Math.round((ms - all[0]!) / 1000));
    },
    wait: s => clock.wait(s),
    until: (holds, maxS) => clock.until(holds, maxS),
    base: () => events.filter(e => e.type === 'base'),
  };
}

describe.concurrent('3 is chosen and the battery does not follow it', () => {
  it.for<[string, number, Does]>([
    ['charge, it stands still', 1500, deaf('3')],
    ['charge, it helps the house', 1500, deaf('3', -550)],
    ['wait, it helps the house', 0, deaf('3', -550)],
    ['discharge, it stands still', -800, deaf('3')],
  ])(
    '%s: the same once with 6',
    { timeout: 40_000 },
    async ([, w, does], t) => {
      const r = await rig(t, does);
      await r.session.setTargetPower(w);
      await r.wait(700);
      expect(r.orders()).toEqual([`${w} W with 3`, `${w} W with 6`]);
      expect(r.at()[1]).toBeGreaterThanOrEqual(315);
      expect(r.at()[1]).toBeLessThan(330);
      expect(r.base().map(e => [e.said, e.watts])).toEqual([
        ['try', w],
        ['day', w],
      ]);
      // The rest of the day 6, for every order.
      await r.session.setTargetPower(700);
      await r.session.setTargetPower(0);
      await r.session.setWorkMode('self_consumption_local');
      expect(r.orders().slice(2)).toEqual([
        '700 W with 6',
        '0 W with 6',
        'self',
      ]);
    }
  );

  // sun-hold.ts gives the order to wait again every 4 minutes until the battery
  // stands still: with a count that starts anew each time 6 never got its turn.
  it('the same order given again every 4 minutes: the time goes on', async t => {
    const r = await rig(t, deaf('3', -550));
    await r.session.setTargetPower(0);
    for (let i = 0; i < 3; i += 1) {
      await r.wait(241);
      await r.session.setTargetPower(0);
    }
    expect(r.orders().slice(0, 3)).toEqual([
      '0 W with 3',
      '0 W with 3',
      '0 W with 6',
    ]);
    expect(r.at()[2]).toBeGreaterThanOrEqual(315);
    expect(r.at()[2]).toBeLessThan(330);
    expect(new Set(r.orders().slice(2))).toEqual(new Set(['0 W with 6']));
  }, 60_000);

  // The plan does that near the end of a charge.
  it('another power every 100 s, and nothing is done: once with 6', async t => {
    const r = await rig(t, deaf('3', -330));
    for (const w of [1100, 1640, 2270, 1770]) {
      await r.session.setTargetPower(w);
      await r.wait(100);
    }
    expect(r.orders()).toEqual([
      '1100 W with 3',
      '1640 W with 3',
      '2270 W with 3',
      '1770 W with 3',
      '1770 W with 6',
    ]);
    expect(r.at()[4]).toBeGreaterThanOrEqual(315);
    expect(r.at()[4]).toBeLessThan(335);
  }, 40_000);

  // Night after night, charged to full and waiting for the dear hours.
  it('full and told to wait, it helps the house: once with 6', async t => {
    const r = await rig(t, deaf('3', -550), {}, { soc: 98 });
    await r.session.setTargetPower(0);
    await r.wait(700);
    expect(r.orders()).toEqual(['0 W with 3', '0 W with 6']);
    expect(r.base().map(e => e.said)).toEqual(['try', 'day']);
  }, 40_000);

  it('told to wait, it gives a little for minutes: once with 6', async t => {
    const r = await rig(t, deaf('3', -SUN - 110));
    await r.session.setTargetPower(0);
    await r.wait(500);
    expect(r.orders()).toEqual(['0 W with 3']);
    await r.wait(500);
    expect(r.orders()).toEqual(['0 W with 3', '0 W with 6']);
    expect(r.at()[1]).toBeGreaterThanOrEqual(570);
    expect(r.at()[1]).toBeLessThan(590);
  }, 60_000);

  it('it did it with 3 before: after such a try 3 again', async t => {
    const r = await rig(t, deaf('6'));
    await r.session.setTargetPower(1500);
    await r.wait(400);
    expect(r.base().map(e => [e.said, e.kept.did])).toEqual([
      [null, ['charge']],
    ]);
    r.does.now = () => 0;
    await r.wait(1000);
    r.does.now = deaf('6');
    await r.session.setTargetPower(1200);
    await r.wait(400);
    expect(r.orders()).toEqual([
      '1500 W with 3',
      '1500 W with 6',
      '1200 W with 3',
    ]);
    expect(r.base().map(e => e.said)).toEqual([null, 'try', 'nothing']);
  }, 60_000);

  it('it follows 3: no order more, however long it runs', async t => {
    const r = await rig(t, deaf('6'));
    for (const w of [1500, 0, -800]) {
      await r.session.setTargetPower(w);
      await r.wait(500);
    }
    expect(r.orders()).toEqual([
      '1500 W with 3',
      '0 W with 3',
      '-800 W with 3',
    ]);
    // Only kept that it does.
    expect(r.base().map(e => e.said)).toEqual([null, null, null]);
  }, 40_000);

  it('nor with 6: nothing is kept, and no second try', async t => {
    const r = await rig(t, () => 0);
    await r.session.setTargetPower(1500);
    await r.wait(800);
    await r.session.setTargetPower(1200);
    await r.wait(600);
    expect(r.orders()).toEqual([
      '1500 W with 3',
      '1500 W with 6',
      '1200 W with 6',
    ]);
    expect(r.base().map(e => e.said)).toEqual(['try', 'nothing']);
    expect(r.base().at(-1)!.kept.found).toEqual([]);
  }, 60_000);

  it('the trace: a write that says with which value, as any other order', async t => {
    const r = await rig(t, deaf('3'));
    await r.session.setTargetPower(1500);
    await r.wait(400);
    const writes = r.events.filter(e => e.type === 'write');
    expect(writes.map(e => e.operation)).toEqual([
      'battery_control(charge, 1500W)',
      'battery_control(charge, 1500W), 3020=6',
    ]);
    expect(r.session.lastCheck).toMatchObject({ answered: true });
  }, 40_000);

  it('found on a second day: told as such, and kept over a restart', async t => {
    const day = 24 * 60 * 60_000;
    const kept: BaseKept = {
      choice: '3',
      firmware: null,
      found: [Date.now() - 2 * day],
      triedMs: Date.now() - 2 * day,
      trying: null,
    };
    const r = await rig(t, deaf('3'), {}, { kept });
    await r.session.setTargetPower(1500);
    await r.wait(700);
    // First its firmware, which was not known then: only to keep.
    expect(r.base().map(e => e.said)).toEqual([null, 'try', 'stays']);
    const last = r.base().at(-1)!.kept;
    expect(last.firmware).toBe('1.4.9.9.9.3.8');
    const next = await rig(t, deaf('3'), {}, { kept: last });
    await next.session.setTargetPower(0);
    expect(next.orders()).toEqual(['0 W with 6']);
  }, 60_000);

  it('also when the app just started and does not know yet how it answers', async t => {
    const r = await rig(t, deaf('3'), {}, { known: false });
    await r.session.setTargetPower(1500);
    await r.wait(450);
    expect(r.orders()).toEqual(['1500 W with 3', '1500 W with 6']);
  }, 40_000);
});

describe.concurrent('a battery that answers by number only', () => {
  it('it does not follow 3: once with 6 there too', async t => {
    const r = await rig(t, deaf('3'), {}, { known: false, byNumber: true });
    await r.session.setTargetPower(1500);
    await r.wait(700);
    expect(r.orders()).toEqual(['1500 W with 3', '1500 W with 6']);
    expect(r.base().map(e => e.said)).toEqual(['try', 'day']);
  }, 40_000);

  it('the order is not in it, and it is not put right: not asked again', async t => {
    const r = await rig(
      t,
      () => 0,
      { verifyIntervalMs: 0 },
      { known: false, byNumber: true }
    );
    await r.session.setTargetPower(1500);
    await r.wait(30);
    r.sim.registers.set('3003', '1,10:00,11:00,500,0,6,5,0,0,100,10');
    await r.wait(600);
    expect(r.orders()).toEqual(['1500 W with 3']);
  }, 40_000);
});

describe.concurrent('it is not asked again', () => {
  const none = async (
    r: Rig,
    during?: (r: Rig) => void,
    w = 1500
  ): Promise<void> => {
    await r.session.setTargetPower(w);
    await r.wait(30);
    during?.(r);
    await r.wait(600);
    expect(r.orders()).toEqual([`${w} W with 3`]);
    expect(r.base()).toEqual([]);
  };

  it.for<[string, number, Does, number]>([
    ['nearly full', 1500, () => 0, 92],
    ['nearly empty', -800, () => 0, 30],
    ['cold: it takes less', 2400, () => 1450, 50],
    ['full, and its own sun goes through', 0, () => -SUN, 100],
    ['after a power cut it charges itself', 0, () => 2480, 15],
  ])('%s', { timeout: 40_000 }, async ([, w, does, soc], t) => {
    await none(await rig(t, does, {}, { soc }), undefined, w);
  });

  it('the order is not in the battery: somebody changed it', async t => {
    const r = await rig(t, () => 0);
    await none(r, () =>
      r.sim.registers.set('3003', '1,10:00,11:00,500,0,6,5,0,0,100,10')
    );
  }, 40_000);

  it('its AI is on: somebody chose that', async t => {
    const r = await rig(t, () => 0);
    await none(r, () => r.sim.registers.set('3021', '1'));
  }, 40_000);

  it('its own control is off', async t => {
    const r = await rig(t, () => 0);
    await none(r, () => r.sim.registers.set('3000', '0'));
  }, 40_000);

  it('the battery does not say what it holds: three questions, no order', async t => {
    const r = await rig(t, () => 0, { verifyIntervalMs: 0 });
    r.answers.now = q => (isName(q) ? { drop: true } : undefined);
    const n = r.sim.requests.length;
    await none(r);
    await r.wait(300);
    const asked = r.sim.requests.slice(n).filter(q => isName(q.parsed as Req));
    // One right after the order, as always.
    expect(asked.length).toBeLessThanOrEqual(4);
  }, 60_000);

  it.for<[string, Partial<AeccSessionOptions>]>([
    ['another brand', { brand: 'fossibot' }],
    ['giving orders again is switched off', { orderAgain: false }],
  ])('%s', { timeout: 40_000 }, async ([, over], t) => {
    const r = await rig(t, () => 0, over);
    await r.session.setTargetPower(1500);
    await r.wait(600);
    expect(r.orders()).toHaveLength(1);
    expect(r.base()).toEqual([]);
  });

  it('on self-consumption', async t => {
    const r = await rig(t, () => 0);
    await r.session.setWorkMode('self_consumption_local');
    await r.wait(600);
    expect(r.orders()).toEqual(['self']);
  }, 40_000);

  it('a new order just before, and it takes too much: the time counts anew', async t => {
    const r = await rig(t, () => 2400);
    await r.session.setTargetPower(1500);
    await r.wait(280);
    await r.session.setTargetPower(1400);
    await r.wait(250);
    expect(r.orders()).toEqual(['1500 W with 3', '1400 W with 3']);
  }, 40_000);

  it('the same order again, but somebody changed it in between: anew', async t => {
    const r = await rig(t, () => 0);
    await r.session.setTargetPower(1500);
    await r.wait(130);
    r.sim.registers.set('3003', '1,10:00,11:00,500,0,6,5,0,0,100,10');
    await r.wait(80);
    await r.session.setTargetPower(1500);
    await r.wait(250);
    expect(r.orders()).toEqual(['1500 W with 3', '1500 W with 3']);
  }, 40_000);

  it('the connection was gone for a while: the time counts anew', async t => {
    const r = await rig(t, () => 0);
    await r.session.setTargetPower(1500);
    await r.wait(200);
    r.sim.setOffline(true);
    await r.wait(60);
    r.sim.setOffline(false);
    await r.wait(200);
    expect(r.orders()).toEqual(['1500 W with 3']);
  }, 40_000);
});

describe.concurrent('6 is chosen', () => {
  it('followed: 6, always', async t => {
    const r = await rig(t, deaf('3'), { orderBase: '6' });
    await r.session.setTargetPower(1500);
    await r.wait(600);
    expect(r.orders()).toEqual(['1500 W with 6']);
  }, 40_000);

  it('new firmware does not follow it: once with 3', async t => {
    const r = await rig(t, deaf('6'), { orderBase: '6' });
    await r.session.setTargetPower(1500);
    await r.wait(700);
    expect(r.orders()).toEqual(['1500 W with 6', '1500 W with 3']);
    expect(r.base().map(e => e.said)).toEqual(['try', 'day']);
  }, 40_000);
});

describe.concurrent(
  'what was found is about this firmware and this choice',
  () => {
    const stays = (firmware: string | null): BaseKept => ({
      choice: '3',
      firmware,
      found: [1, 2],
      triedMs: 2,
      trying: null,
    });

    it('other firmware: 3 again', async t => {
      const r = await rig(t, deaf('6'), {}, { kept: stays('1.0.0') });
      await r.until(() => r.session.snapshot.identity !== null, 600);
      await r.session.setTargetPower(1500);
      expect(r.orders()).toEqual(['1500 W with 3']);
      expect(r.base().map(e => [e.said, e.kept.found])).toEqual([
        ['reset', []],
      ]);
    }, 20_000);

    it('other firmware: what 3 was seen to do counts no more, also not after a start', async t => {
      const kept: BaseKept = {
        choice: '3',
        firmware: '1.0.0',
        found: [],
        triedMs: null,
        trying: null,
        did: ['charge', 'hold'],
      };
      const r = await rig(t, deaf('6'), {}, { kept });
      await r.until(() => r.session.snapshot.identity !== null, 600);
      expect(r.base().map(e => [e.said, e.kept.did, e.kept.firmware])).toEqual([
        ['reset', undefined, '1.4.9.9.9.3.8'],
      ]);
    }, 20_000);

    it('another choice: that one', async t => {
      const r = await rig(t, deaf('6'), {}, { kept: stays(null) });
      await r.session.setTargetPower(1500);
      r.session.updateOptions({ orderBase: '6' });
      await r.session.setTargetPower(1400);
      r.session.updateOptions({ orderBase: '3' });
      await r.session.setTargetPower(1300);
      expect(r.orders()).toEqual([
        '1500 W with 6',
        '1400 W with 6',
        '1300 W with 3',
      ]);
    }, 20_000);
  }
);

describe.concurrent('together with an order that was not taken', () => {
  /** It confirms a message with this 3020 and leaves it at that. */
  const drops = (r: Rig, value: string): void => {
    r.answers.now = req => {
      const p = req.SetControlInfo as Record<string, string> | undefined;
      if (p !== undefined) r.sim.ignores = p['3020'] === value ? 'all' : [];
      return undefined;
    };
  };

  // A battery that just started may miss one: that says nothing of 3.
  it('nothing known of it yet, and it misses one: the one time more is with 3', async t => {
    const r = await rig(t, w => w);
    r.sim.ignores = 'all';
    await r.session.setTargetPower(1500);
    r.sim.ignores = [];
    await r.wait(700);
    expect(r.orders()).toEqual(['1500 W with 3', '1500 W with 3']);
    expect(r.base().filter(e => e.said !== null)).toEqual([]);
  }, 60_000);

  it('it never took one with 3, and left out the one before too: once more with 6', async t => {
    const r = await rig(t, w => w);
    drops(r, '3');
    await r.session.setTargetPower(1500);
    await r.wait(400);
    // Live gives up; its order for self-consumption is another message.
    r.answers.now = () => undefined;
    r.sim.ignores = [];
    await r.session.setWorkMode('self_consumption_local');
    await r.wait(30);
    drops(r, '3');
    await r.session.setTargetPower(1200);
    await r.wait(700);
    expect(r.orders()).toEqual([
      '1500 W with 3',
      '1500 W with 3',
      'self',
      '1200 W with 3',
      '1200 W with 6',
    ]);
    expect(r.at()[4]! - r.at()[3]!).toBeGreaterThanOrEqual(240);
    expect(r.at()[4]! - r.at()[3]!).toBeLessThan(270);
    expect(r.base().map(e => e.said)).toEqual(['try', 'day']);
    // The rest of the day 6, so none is dropped any more.
    await r.session.setTargetPower(0);
    await r.wait(400);
    expect(r.orders().slice(5)).toEqual(['0 W with 6']);
  }, 60_000);

  it('6 is chosen, and one is missed: once more with 6, never with 3 for that', async t => {
    const r = await rig(t, w => w, { orderBase: '6' });
    r.sim.ignores = 'all';
    await r.session.setTargetPower(1500);
    r.sim.ignores = [];
    await r.wait(700);
    expect(r.orders()).toEqual(['1500 W with 6', '1500 W with 6']);
    expect(r.base().filter(e => e.said !== null)).toEqual([]);
  }, 60_000);

  it('it took an order with 3 before, and misses this one: the one time more is with 3', async t => {
    const r = await rig(t, w => w);
    await r.session.setTargetPower(300);
    await r.wait(20);
    r.sim.ignores = 'all';
    await r.session.setTargetPower(1500);
    r.sim.ignores = [];
    await r.wait(700);
    expect(r.orders()).toEqual([
      '300 W with 3',
      '1500 W with 3',
      '1500 W with 3',
    ]);
    expect(r.at()[2]).toBeGreaterThanOrEqual(260);
    expect(r.base().filter(e => e.said !== null)).toEqual([]);
  }, 60_000);

  it('nor is the one with 6 taken: that says nothing of 3020', async t => {
    const r = await rig(t, w => w);
    // It showed an order in time before, so an order gets two times more.
    await r.session.setWorkMode('self_consumption_local');
    await r.wait(20);
    await r.session.setTargetPower(300);
    await r.wait(20);
    r.sim.requests.length = 0;
    r.sim.ignores = 'all';
    await r.session.setTargetPower(1500);
    await r.wait(1200);
    expect(r.orders()).toEqual([
      '1500 W with 3',
      '1500 W with 3',
      '1500 W with 6',
    ]);
    expect(r.base().map(e => e.said)).toEqual(['try']);
    // Still open, so the next one is with 6 as well: that one it does.
    r.sim.ignores = [];
    await r.session.setTargetPower(1200);
    await r.wait(400);
    expect(r.orders().slice(3)).toEqual(['1200 W with 6']);
    expect(r.base().map(e => e.said)).toEqual(['try', 'day']);
  }, 60_000);

  it('twice not taken with 3: the second time more it goes with 6', async t => {
    const r = await rig(t, (w, base) => (base === '3' ? 0 : w));
    // It showed an order in time before (order-repeat.ts).
    await r.session.setWorkMode('self_consumption_local');
    await r.wait(20);
    await r.session.setTargetPower(300);
    await r.wait(20);
    await r.session.setWorkMode('self_consumption_local');
    await r.wait(20);
    r.sim.requests.length = 0;
    drops(r, '3');
    await r.session.setTargetPower(1500);
    await r.wait(700);
    expect(r.orders()).toEqual([
      '1500 W with 3',
      '1500 W with 3',
      '1500 W with 6',
    ]);
    expect(r.at()[2]).toBeGreaterThanOrEqual(240);
    expect(r.at()[2]).toBeLessThan(330);
    expect(r.base().map(e => e.said)).toEqual(['try', 'day']);
  }, 60_000);
});
