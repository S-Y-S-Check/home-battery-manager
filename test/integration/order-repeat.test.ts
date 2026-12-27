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
import sunpura from '../fixtures/sunpura-pv-and-ac.json';
import { PacedClock } from './paced-clock';

/**
 * 0.7.1: a battery that confirms an order and does not do it gets the same
 * order again after a minute, and once more after four. Never when somebody
 * else can be the reason (order-repeat.ts). On a simulated S2400 and a clock
 * that waits for it (paced-clock.ts).
 */

type Req = Record<string, unknown>;
const isName = (req: Req): boolean => req.Get === 'EnergycontrolparametersList';

interface Rig {
  sim: AeccSimulator;
  session: AeccSession;
  events: SessionEvent[];
  answers: { now: (req: Req) => ReplyPlan | undefined };
  /** The orders so far, and how long after the first of them (s). */
  orders: () => ControlPayload[];
  at: () => number[];
  /** So many seconds of the app; and until something holds. */
  wait: (appS: number) => Promise<void>;
  until: (holds: () => boolean, maxS: number) => Promise<void>;
}

async function rig(
  t: TestContext,
  over: Partial<AeccSessionOptions> = {}
): Promise<Rig> {
  const answers: Rig['answers'] = { now: () => undefined };
  const clock = new PacedClock();
  const sim = await AeccSimulator.start({
    scenario: sunpura as unknown as Scenario,
    now: clock.now,
    namedRegisters: true,
    registerReads: false,
    replyPlan: req => answers.now(req),
  });
  sim.controlStatus = true;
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
  await session.start();
  await session.readControlList(['EnergyManagement', 'AIEnabled']);
  const sets = () =>
    sim.requests.filter(r => (r.parsed as Req).Set !== undefined);
  return {
    sim,
    session,
    events,
    answers,
    orders: () =>
      sets().map(r => (r.parsed as Req).SetControlInfo as ControlPayload),
    at: () => {
      const all = sets().map(r => r.at);
      return all.map(ms => Math.round((ms - all[0]!) / 1000));
    },
    wait: s => clock.wait(s),
    until: (holds, maxS) => clock.until(holds, maxS),
  };
}

const HOLD = '0,00:00,00:00,0,0,0,0,0,0,100,10';
/** What the panels of the fixture give: the rest is from the house. */
const SUN = 225;
/** The battery's own registers for a power (+ = charging). */
const holds = (r: Rig): string =>
  ['3000', '3021', '3022', '3030', '3003']
    .map(k => r.sim.registers.get(k))
    .join(' ');

/** From this stand, to that one: which order, and what it must hold after it. */
type Step = [
  name: string,
  from: number | 'self',
  to: number | 'self',
  holds: string,
];
const STEPS: Step[] = [
  [
    'self to charge',
    'self',
    1500,
    '1 0 0 1 1,00:00,23:59,-1500,0,6,5,0,0,100,10',
  ],
  ['charge to wait', 1500, 0, `1 0 0 1 ${HOLD}`],
  ['wait to self', 0, 'self', `1 0 1 0 ${HOLD}`],
  ['charge to self', 1500, 'self', `1 0 1 0 ${HOLD}`],
  ['wait to discharge', 0, -800, '1 0 0 1 1,00:00,23:59,800,0,6,5,0,0,100,10'],
];
const give = (r: Rig, what: number | 'self'): Promise<boolean> =>
  what === 'self'
    ? r.session.setWorkMode('self_consumption_local')
    : r.session.setTargetPower(what);
/**
 * The first stand, done and looked at; the orders count from here. `known`: the
 * battery held another order before it, so it showed that it does so in time.
 */
async function stands(
  r: Rig,
  what: number | 'self',
  known = true
): Promise<void> {
  const before = what === 'self' ? 300 : 'self';
  for (const order of known ? [before, what] : [what]) {
    expect(await give(r, order as number | 'self')).toBe(true);
    await r.until(() => r.session.lastCheck?.readAtMs != null, 30);
  }
  r.sim.requests.length = 0;
}

describe.concurrent('an order the battery confirms and does not do', () => {
  it.for(STEPS)(
    '%s: the same once more after a minute',
    { timeout: 60_000 },
    async ([, from, to, has], t) => {
      const r = await rig(t);
      await stands(r, from);
      r.sim.ignores = 'all';
      expect(await give(r, to)).toBe(true);
      r.sim.ignores = [];
      await r.wait(330);
      expect(r.orders()).toHaveLength(2);
      expect(r.orders()[1]).toEqual(r.orders()[0]);
      expect(r.at()[1]).toBeGreaterThanOrEqual(60);
      expect(r.at()[1]).toBeLessThan(80);
      expect(holds(r)).toBe(has);
      expect(r.session.lastCheck).toMatchObject({ twice: false });
      expect(r.session.lastCheck!.entries!.some(e => e.match === false)).toBe(
        false
      );
    }
  );

  it('it leaves the slot out, as a part of the message', async t => {
    const r = await rig(t);
    await stands(r, 'self');
    r.sim.ignores = ['3003'];
    await give(r, 1500);
    r.sim.ignores = [];
    await r.wait(90);
    expect(r.orders()).toHaveLength(2);
    expect(holds(r)).toContain('-1500');
  }, 60_000);

  it('it goes on like that: after 1 and after 4 minutes, and never again', async t => {
    const r = await rig(t);
    await stands(r, 1500);
    r.sim.ignores = 'all';
    await give(r, 'self');
    await r.wait(900);
    expect(r.orders()).toHaveLength(3);
    expect(r.at()[1]).toBeGreaterThanOrEqual(60);
    expect(r.at()[1]).toBeLessThan(80);
    expect(r.at()[2]).toBeGreaterThanOrEqual(240);
    expect(r.at()[2]).toBeLessThan(260);
    expect(r.session.lastCheck).toMatchObject({ twice: true });
    // It does not help this battery: the next order goes out once.
    r.sim.requests.length = 0;
    await give(r, 0);
    await r.wait(330);
    expect(r.orders()).toHaveLength(1);
    // Until it is seen to do one.
    r.sim.ignores = [];
    await give(r, 700);
    await r.wait(20);
    r.sim.requests.length = 0;
    r.sim.ignores = 'all';
    await give(r, 'self');
    await r.wait(90);
    expect(r.orders()).toHaveLength(2);
  }, 60_000);

  it('each one leaves a trace: a write of its own, that is no failed one', async t => {
    const r = await rig(t);
    await stands(r, 1500);
    r.events.length = 0;
    r.sim.ignores = 'all';
    await give(r, 'self');
    await r.wait(90);
    const writes = r.events.filter(e => e.type === 'write');
    expect(writes.at(-1)).toMatchObject({
      operation: 'work_mode(self_consumption_local)',
      ok: true,
      attempts: 1,
      again: 1,
    });
    expect(writes.at(-2)).not.toHaveProperty('again');
    expect(r.session.lastCheck).toMatchObject({ again: { times: 1 } });
    expect(r.session.writeHistory.at(-1)).toMatchObject({ again: 1 });
    // The tile hears of the order once.
    expect(
      r.events.filter(
        e => e.type === 'order' && e.order.mode === 'self_consumption_local'
      )
    ).toHaveLength(1);
  }, 60_000);

  it('no answer to it: it counts, and the look after it decides', async t => {
    const r = await rig(t);
    await stands(r, 1500);
    r.sim.ignores = 'all';
    await give(r, 'self');
    r.sim.ignores = [];
    r.sim.writes = 'lost';
    await r.until(() => r.orders().length === 2, 600);
    r.sim.writes = 'ok';
    await r.wait(150);
    expect(r.orders()).toHaveLength(2);
    await r.wait(150);
    expect(r.orders()).toHaveLength(3);
    expect(holds(r)).toContain('1 0 1 0');
  }, 60_000);

  it('a new order while it is on its way comes after it, and is what stays', async t => {
    const r = await rig(t);
    await stands(r, 1500);
    r.sim.ignores = 'all';
    await give(r, 'self');
    let next: Promise<boolean> | null = null;
    r.answers.now = req => {
      if (req.Set !== undefined && next === null) {
        r.sim.ignores = [];
        next = r.session.setTargetPower(-600);
      }
      return undefined;
    };
    await r.until(() => next !== null, 600);
    expect(await next).toBe(true);
    await r.wait(330);
    expect(r.orders()).toHaveLength(3);
    expect(holds(r)).toContain('1,00:00,23:59,600,');
  }, 60_000);

  it('of two batteries only the one that did not do it gets it again', async t => {
    const [a, b] = [await rig(t), await rig(t)];
    for (const r of [a, b]) await stands(r, 1500);
    a.sim.ignores = 'all';
    await Promise.all([give(a, 'self'), give(b, 'self')]);
    a.sim.ignores = [];
    await Promise.all([a.wait(330), b.wait(330)]);
    expect(a.orders()).toHaveLength(2);
    expect(b.orders()).toHaveLength(1);
  }, 60_000);
});

describe.concurrent('never again when somebody else can be the reason', () => {
  /** What somebody does in the maker's app. */
  const CHOICES: Array<[string, Record<string, string>]> = [
    ['Standby', { 3000: '0' }],
    ['its AI', { 3021: '1', 3022: '1', 3030: '0', 3003: HOLD }],
    [
      'a schedule of its own',
      { 3030: '1', 3022: '0', 3003: '1,13:00,15:00,-800,0,6,5,0,0,100,10' },
    ],
  ];
  const choose = (r: Rig, regs: Record<string, string>): void => {
    for (const [k, v] of Object.entries(regs)) r.sim.registers.set(k, v);
  };

  it.for(CHOICES)(
    'it was done, and then came %s',
    { timeout: 60_000 },
    async ([, regs], t) => {
      const r = await rig(t);
      await stands(r, 'self');
      await give(r, 1500);
      await r.wait(20);
      choose(r, regs);
      await r.wait(400);
      expect(r.orders()).toHaveLength(1);
    }
  );

  it.for(CHOICES)(
    'it was not done yet, and within the minute came %s',
    { timeout: 60_000 },
    async ([, regs], t) => {
      const r = await rig(t);
      await stands(r, 'self');
      r.sim.ignores = 'all';
      await give(r, 1500);
      r.sim.ignores = [];
      await r.until(() => r.session.lastCheck?.readAtMs != null, 30);
      choose(r, regs);
      await r.wait(400);
      expect(r.orders()).toHaveLength(1);
    }
  );

  it.for(CHOICES)(
    'the first look got no answer, and then came %s',
    { timeout: 60_000 },
    async ([, regs], t) => {
      const r = await rig(t);
      await stands(r, 'self');
      r.answers.now = q => (isName(q) ? { drop: true } : undefined);
      await give(r, 1500);
      await r.wait(20);
      choose(r, regs);
      r.answers.now = () => undefined;
      await r.wait(400);
      expect(r.orders()).toHaveLength(1);
    }
  );

  // Our S2400 showed an order by name within 41 s. How soon another one does is
  // not known, and one that shows it late, or also does it late, did not miss it.
  const shown = (watts: number, own: boolean): Record<string, string> => ({
    PowerControlPeriod1:
      watts === 0
        ? '0,0:0,0:0,0,0,0,100,10'
        : `1,0:0,23:59,${-watts},0,6,100,10`,
    MeterEnabled: own ? '0' : '1',
    ScheduledModeEnabled: own ? '1' : '0',
  });

  it.for([true, false])(
    'every order shown only after 90 s (done at once: %s): none goes out again',
    { timeout: 90_000 },
    async (atOnce, t) => {
      const r = await rig(t);
      const late = async (
        what: number | 'self',
        acW: number,
        before: Record<string, string>
      ): Promise<void> => {
        r.sim.namedOverride = before;
        await give(r, what);
        if (atOnce) r.sim.setPower(acW + SUN);
        await r.wait(90);
        r.sim.namedOverride = {};
        r.sim.setPower(acW + SUN);
        await r.wait(200);
      };
      await stands(r, 'self', false);
      await late(1500, 1500, shown(0, false));
      await late(0, 0, shown(1500, true));
      await late(-800, -800, shown(0, true));
      await late('self', -SUN, shown(-800, true));
      expect(r.orders()).toHaveLength(4);
    }
  );

  it('one it does without showing it: from then on not before 4 minutes', async t => {
    const r = await rig(t);
    await stands(r, 'self');
    r.sim.namedOverride = shown(0, false);
    await give(r, 1500);
    r.sim.setPower(1500 + SUN);
    await r.wait(90);
    r.sim.namedOverride = {};
    await r.wait(200);
    expect(r.orders()).toHaveLength(1);
    // This one it really does not take.
    r.sim.requests.length = 0;
    r.sim.ignores = 'all';
    await give(r, 0);
    r.sim.ignores = [];
    await r.wait(330);
    expect(r.orders()).toHaveLength(2);
    expect(r.at()[1]).toBeGreaterThanOrEqual(240);
    expect(holds(r)).toBe(`1 0 0 1 ${HOLD}`);
    // And this one it shows at once; then a minute says something again.
    await give(r, 'self');
    await r.wait(30);
    r.sim.requests.length = 0;
    r.sim.ignores = 'all';
    await give(r, 900);
    r.sim.ignores = [];
    await r.wait(90);
    expect(r.orders()).toHaveLength(2);
  }, 90_000);

  it('shows everything 90 s late and misses one: once more, no second time, and nothing told', async t => {
    const r = await rig(t);
    await stands(r, 1500, false);
    r.sim.ignores = 'all';
    await give(r, 0);
    r.sim.ignores = [];
    await r.until(() => r.orders().length === 2, 300);
    r.sim.namedOverride = shown(1500, true);
    r.sim.setPower(SUN);
    await r.wait(90);
    r.sim.namedOverride = {};
    await r.wait(400);
    expect(r.orders()).toHaveLength(2);
    // A look before its four minutes says nothing yet (command-check.ts).
    const looks = r.events.flatMap(e => (e.type === 'check' ? [e.check] : []));
    const sure = looks.filter(
      c => c.again !== undefined && c.readAtMs! >= c.again.sureMs
    );
    expect(sure.length).toBeGreaterThan(0);
    expect(sure.some(c => c.twice)).toBe(false);
  }, 60_000);

  it('given again after no answer: that it is in it already proves nothing', async t => {
    const r = await rig(t);
    await stands(r, 0, false);
    // It takes the order, does not answer, and shows it later.
    r.sim.writes = 'unanswered';
    r.sim.namedOverride = shown(0, true);
    expect(await give(r, 1500)).toBe(false);
    r.sim.writes = 'ok';
    r.sim.namedOverride = {};
    await r.wait(300);
    expect(await give(r, 1500)).toBe(true);
    await r.wait(60);
    r.sim.requests.length = 0;
    // The next one it shows after 90 s as well.
    r.sim.namedOverride = shown(1500, true);
    await give(r, 0);
    await r.wait(90);
    r.sim.namedOverride = {};
    await r.wait(200);
    expect(r.orders()).toHaveLength(1);
  }, 60_000);

  it('nothing known of it yet, as after a start: once more after 4 minutes', async t => {
    const r = await rig(t);
    await stands(r, 1500, false);
    r.sim.ignores = 'all';
    await give(r, 'self');
    r.sim.ignores = [];
    await r.wait(200);
    expect(r.orders()).toHaveLength(1);
    await r.wait(130);
    expect(r.orders()).toHaveLength(2);
    expect(r.at()[1]).toBeGreaterThanOrEqual(240);
    expect(holds(r)).toBe(`1 0 1 0 ${HOLD}`);
  }, 60_000);

  it('the AI alone has its own rule', async t => {
    const r = await rig(t);
    await stands(r, 'self');
    r.sim.namedOverride = { AIEnabled: '1' };
    await give(r, 1500);
    await r.wait(400);
    expect(r.orders()).toHaveLength(1);
  }, 60_000);

  it('an order for the maker’s AI: its cloud writes slots of its own', async t => {
    const r = await rig(t);
    await stands(r, 1500);
    r.sim.ignores = 'all';
    await r.session.setWorkMode('self_consumption');
    await r.wait(400);
    expect(r.orders()).toHaveLength(1);
  }, 60_000);

  it.for<[string, Partial<AeccSessionOptions>]>([
    ['another brand', { brand: 'fossibot' }],
    ['the check is switched off (0 s)', { verifyIntervalMs: 0 }],
  ])('%s: as before', { timeout: 60_000 }, async ([, over], t) => {
    const r = await rig(t, over);
    await stands(r, 1500);
    r.sim.ignores = 'all';
    await give(r, 'self');
    await r.wait(400);
    expect(r.orders()).toHaveLength(1);
  });

  it('its own control is off: that has its own rule (control-off.ts)', async t => {
    const r = await rig(t);
    await stands(r, 1500);
    r.sim.registers.set('3000', '0');
    r.sim.ignores = 'all';
    await give(r, 'self');
    await r.wait(400);
    expect(r.orders()).toHaveLength(1);
  }, 60_000);

  it('an order the battery did not confirm: who gave it gives it again', async t => {
    const r = await rig(t);
    await stands(r, 1500);
    r.sim.writes = 'lost';
    expect(await give(r, 'self')).toBe(false);
    r.sim.writes = 'ok';
    const n = r.orders().length;
    await r.wait(400);
    expect(r.orders()).toHaveLength(n);
  }, 60_000);
});
