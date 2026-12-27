import { describe, expect, it } from 'vitest';
import { MIN, USE_A, world, type Options } from '../../test/set-world';
import { SHAVE_META } from './peak-shave-run';

/** Peak shaving in the plan service: its look of every minute, Live and paper. */
const CHARGE = (w: number) => ({
  base: 'ems',
  blocks: [
    {
      days: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'],
      from: '00:00',
      to: '23:45',
      action: { kind: 'charge', w },
    },
  ],
});
const HOLDS = { base: 'no_grid_charge', blocks: [] };

function start(
  o: Options = {},
  set: Record<string, unknown> = { emsShave: true },
  schedule: object = { base: 'ems', blocks: [] },
  house = 330
) {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const x = world({ mode: 'live', ...o, timers });
  x.settings.set('emsSchedule', schedule);
  for (const [k, v] of Object.entries(set)) x.settings.set(k, v);
  x.w.a.soc = 40;
  const over: Array<[number, number]> = [];
  (
    x.service as unknown as {
      deps: { houseOver?: (w: number, limit: number) => void };
    }
  ).deps.houseOver = (w, limit) => void over.push([w, limit]);
  let k = 0;
  const minutes = async (n: number, plan = true): Promise<void> => {
    for (let i = 0; i < n; i++) {
      k++;
      const { mode, tp } = x.w.a;
      const w = mode === 'homey' ? tp : -Math.min(800, house);
      x.w.a.sockW = 37 + w + (k % 3);
      x.w.p1W = house + w - (k % 5);
      x.w.now += MIN;
      if (plan && i % 5 === 0) await x.service.runOnce();
      const due = timers.splice(0).filter(t => t.ms === MIN);
      due.forEach(t => t.fn());
      for (let j = 0; j < 3; j++) {
        await new Promise(resolve => setImmediate(resolve));
      }
    }
  };
  return {
    x,
    over,
    minutes,
    house: (w: number) => void (house = w),
    watts: () => x.w.a.writes.map(c => (c.kind === 'self' ? c.mode : c.watts)),
    view: () => x.service.shaveView(),
    meta: () => x.s.getMeta(SHAVE_META),
  };
}
/** The world's own night has a cheap hour: until the plan charges. */
async function charging(a: ReturnType<typeof start>): Promise<number> {
  for (let i = 0; i < 40; i++) {
    const w = a.watts().at(-1);
    if (typeof w === 'number' && w > 1500) return w;
    await a.minutes(15);
  }
  throw new Error(`never charged: ${JSON.stringify(a.watts())}`);
}

describe('peak shaving in the plan service', () => {
  it('Live: a kettle lowers the charging within the minute', async () => {
    const a = start();
    await charging(a);
    await a.minutes(3);
    a.house(2310);
    await a.minutes(2);
    expect(a.watts().at(-1)).toBe(450);
    expect(a.view()).toMatchObject({
      on: true,
      limitW: 3000,
      paper: false,
      cap: { w: 450 },
    });
    expect(a.view()!.cap!.topW).toBeGreaterThan(2300);
    expect(a.view()!.usualW).toBeGreaterThan(0);
    expect(a.x.service.status().steer?.shave?.cap?.w).toBe(450);
    expect(a.over).toEqual([]);
    a.house(330);
    await a.minutes(18);
    expect(a.view()!.cap).toBeNull();
    expect(a.x.settings.get('emsMode')).toBe('live');
  });

  it('a power fixed in the week schedule is left alone', async () => {
    const a = start({}, { emsShave: true, emsShaveW: 1500 }, CHARGE(1800));
    await a.minutes(12);
    expect(a.watts()).toEqual([1800]);
    expect(a.view()!.rows).toEqual([]);
  });

  it('a plan under a low limit tells the power it charges with', async () => {
    const a = start({}, { emsShave: true, emsShaveW: 1500 });
    for (let i = 0; i < 40 && !(Number(a.watts().at(-1)) > 0); i++) {
      await a.minutes(15);
    }
    const last = a.x.service.status().last!;
    expect(last.a0).toMatch(/^G/);
    expect(a.watts().at(-1)).toBe(950);
    expect(Math.abs(last.p0! - 950)).toBeLessThanOrEqual(50);
    expect(last.blocks).toMatch(/ G\d+ \d+% p\d+x\d+/);
    expect(last).not.toHaveProperty('w0');
  });

  it('the house over the limit, for the flow card, also in Schaduw', async () => {
    for (const mode of ['live', 'shadow'] as const) {
      const a = start({ mode }, { emsShave: true, emsShaveW: 2500 }, HOLDS);
      await a.minutes(6);
      expect(a.over, mode).toEqual([]);
      a.house(3400);
      await a.minutes(4);
      expect(a.over, mode).toHaveLength(1);
      expect(a.over[0]![1]).toBe(2500);
      expect(Math.abs(a.over[0]![0] - 3400)).toBeLessThan(60);
    }
  });

  it('helping while holding: counted, never a command', async () => {
    const set = { emsShave: true, emsShaveHelp: true };
    const on = start({}, set, HOLDS);
    const off = start({}, { emsShave: true }, HOLDS);
    for (const a of [on, off]) {
      a.x.w.a.soc = 80;
      await a.minutes(6);
      a.house(4300);
      await a.minutes(12);
    }
    expect(on.watts()).toEqual(off.watts());
    expect(on.x.said).toEqual(off.x.said);
    const held = on.x.w.a.mode === 'homey';
    expect(on.view()!.rows.filter(r => r.k === 'help')).toHaveLength(
      held ? 1 : 0
    );
    expect(held).toBe(true);
    expect(off.view()!.rows).toEqual([]);
  });

  it('Schaduw writes nothing', async () => {
    const a = start({ mode: 'shadow' });
    await a.minutes(120);
    a.house(3400);
    await a.minutes(30);
    expect(a.x.w.a.writes).toEqual([]);
    expect(a.view()!.paper).toBe(true);
    expect(a.meta()).toContain('"rows"');
  });

  it('Uit: nothing at all, and what went on is over', async () => {
    const a = start();
    await charging(a);
    a.house(2310);
    await a.minutes(3);
    expect(a.view()!.cap).not.toBeNull();
    a.x.settings.set('emsMode', 'off');
    await a.minutes(6);
    expect(a.view()!.cap).toBeNull();
    expect(a.view()!.rows[0]?.why).toBe('live');
    const n = a.x.w.a.writes.length;
    a.house(6000);
    await a.minutes(10);
    expect(a.x.w.a.writes).toHaveLength(n);
  });

  it('Uit from Schaduw: what went on there on paper is over', async () => {
    const set = { emsShave: true, emsShaveHelp: true };
    const a = start({ mode: 'shadow' }, set, HOLDS);
    a.x.w.a.soc = 80;
    await a.minutes(6);
    a.house(4300);
    await a.minutes(6);
    expect(a.view()!.helpMs).not.toBeNull();
    a.x.settings.set('emsMode', 'off');
    await a.x.service.runOnce();
    expect(a.view()!.helpMs).toBeNull();
    expect(a.view()!.rows[0]?.why).toBe('live');
  });

  it('switched off while it charges less: the plan goes on', async () => {
    const a = start();
    const w = await charging(a);
    a.house(2310);
    await a.minutes(3);
    expect(a.watts().at(-1)).toBe(450);
    a.x.settings.set('emsShave', false);
    await a.minutes(6);
    expect(Number(a.watts().at(-1))).toBeGreaterThan(w - 700);
    expect(a.view()!.rows[0]?.why).toBe('off');
  });
});

describe('peak shaving is off', () => {
  /** Everything that leaves the service or is kept. */
  const all = async (o: Options, set: Record<string, unknown>) => {
    const a = start(o, set);
    const status: string[] = [];
    for (let i = 0; i < 12; i++) {
      a.house([330, 2310, 330, 4300][i % 4]!);
      await a.minutes(10);
      status.push(JSON.stringify(a.x.service.status()));
      if (i === 6) a.x.restart();
    }
    return {
      writes: a.x.w.a.writes,
      said: a.x.said,
      stored: a.x.stored(),
      status,
      kept: a.meta(),
      over: a.over,
      view: a.view(),
    };
  };
  it.each([
    ['live', {}],
    ['live', { second: true, saved: USE_A }],
    ['shadow', {}],
  ] as const)('%s: all as if it was not there', async (mode, more) => {
    const none = await all({ mode, ...more }, {});
    const off = await all(
      { mode, ...more },
      { emsShave: false, emsShaveW: 1500, emsShaveHelp: true }
    );
    expect(off).toEqual(none);
    expect(off.kept).toBeNull();
    expect(off.view).toBeNull();
    expect(off.over).toEqual([]);
    expect(off.writes.length > 0).toBe(mode === 'live');
  });
});
