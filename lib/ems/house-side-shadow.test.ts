import { describe, expect, it } from 'vitest';
import { ID, MIN, world, type Options } from '../../test/set-world';
import { withHouseSide } from '../roles/house-side';
import { HOUSE_SIDE } from '../roles/roles';
import type { DeviceSnapshot } from '../webapi/devices';

/**
 * 0.7.2: a home without a meter at the battery and with panels on the battery
 * itself. Until 0.7.1 the sun on them counted as charging: a battery that did
 * what it was told "did something else", and Live ended on the first sunny day.
 */

const WASH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const power = (deviceId: string) => ({ deviceId, capability: 'measure_power' });
const all = (action: unknown) => ({
  base: 'ems',
  blocks: [
    {
      days: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'],
      from: '00:00',
      to: '23:45',
      action,
    },
  ],
});
const CHARGE = all({ kind: 'charge', w: 2400 });
const HOLD = all({ kind: 'strategy', strategy: 'hold' });
const roles = (plug: boolean, panels: boolean) => ({
  current: {
    grid: [power(ID.p1)],
    ...(plug ? { [`battery_meter:${ID.bat}`]: [power(ID.sock)] } : {}),
    pv_ac: [power(ID.pv)],
    ...(panels ? { pv_dc: [power(ID.pvdc)] } : {}),
  },
  history: [],
});

interface Deps {
  devices: () => Promise<DeviceSnapshot[]>;
  device: (id: string) => Promise<DeviceSnapshot | null>;
  error: (...args: unknown[]) => void;
}

/** `side` false: the app as it was, without the new value. */
function start(
  o: {
    plug?: boolean;
    panels?: boolean;
    side?: false;
    /** Homey has the plug no longer for this app. */
    gone?: true;
    schedule: unknown;
    set?: Record<string, unknown>;
  } & Pick<Options, 'timers'>
) {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const x = world({ mode: 'live', timers });
  x.settings.set('emsSchedule', o.schedule);
  x.settings.set('roles', roles(o.plug === true, o.panels !== false));
  for (const [k, v] of Object.entries(o.set ?? {})) x.settings.set(k, v);
  // The day of before, of a home that never had a plug.
  const FRI = x.s.listSignals()[0]!.firstSeen;
  const own = x.s.ensureSignal(
    {
      key: `${ID.bat}/measure_power`,
      deviceId: ID.bat,
      capability: 'measure_power',
      deviceName: 'Thuisaccu',
      title: 'Vermogen',
      units: 'W',
      kind: 'gauge',
    },
    FRI
  );
  x.s.writeAggregates(
    'quarter',
    Array.from({ length: 96 }, (_, q) => ({
      signalId: own,
      ts: FRI + q * 900,
      n: 15,
      mean: 37,
      min: 37,
      max: 37,
      first: 37,
      last: 37,
      delta: null,
      rise: null,
    }))
  );
  /**
   * `out`: what leaves the socket while it has to hold (W); with `full` that is
   * its own sun, else it comes out of the cells.
   */
  const home = {
    house: 400,
    sun: 0,
    wash: 0,
    out: 0,
    full: false,
    /** Homey cannot reach the battery: it keeps its last values. */
    away: false,
  };
  const errors: string[] = [];
  let side = 0;
  let k = 0;
  const d = (x.service as unknown as { deps: Deps }).deps;
  const devices0 = d.devices;
  const see = async (): Promise<DeviceSnapshot[]> => {
    const all = await devices0();
    const list = o.gone ? all.filter(q => q.id !== ID.sock) : all;
    const grid = home.house + home.wash + side + (k % 7);
    const wash = structuredClone(all.find(q => q.id === ID.sock)!);
    list.push({ ...wash, id: WASH, name: 'Wasmachine' });
    for (const q of list) {
      const w = q.capabilities.measure_power;
      if (!w) continue;
      if (q.id === ID.bat && home.away) q.available = false;
      if (q.id === ID.sock) w.value = side;
      if (q.id === ID.p1) w.value = grid;
      if (q.id === WASH) w.value = home.wash;
      if (q.id === ID.pvdc) w.value = home.sun;
      if (q.id === ID.bat) w.value = side + home.sun;
      if (q.id === ID.bat && home.full) w.value = side + home.out;
    }
    // As app.ts does, with the last answer of the battery.
    return o.side === false
      ? list
      : withHouseSide(list, () => ({
          measurePowerW: side + home.sun,
          pvTotalPowerW: home.sun,
        }));
  };
  d.devices = see;
  d.device = async id => (await see()).find(q => q.id === id) ?? null;
  d.error = (...a) => void errors.push(a.map(String).join(' '));
  /** Minutes as they go by; a plan run at the first of every five. */
  const minutes = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i++) {
      const { mode, tp } = x.w.a;
      side = mode === 'homey' ? tp : -Math.min(800, home.house + home.wash);
      if (mode === 'homey' && tp === 0) side = -home.out;
      x.w.now += MIN;
      if (k++ % 5 === 0) await x.service.runOnce();
      timers
        .splice(0)
        .filter(t => t.ms === MIN)
        .forEach(t => t.fn());
      for (let j = 0; j < 4; j++) await new Promise(r => setImmediate(r));
      // The recorder keeps the plugs; not the new value of the battery.
      await x.service.groupMinute(key =>
        key === `${WASH}/measure_power` ? home.wash : undefined
      );
    }
  };
  return {
    x,
    home,
    errors,
    minutes,
    mode: () => x.settings.get('emsMode'),
    orders: () =>
      x.w.a.writes.map(c => (c.kind === 'self' ? 'self' : `${c.watts}`)),
  };
}

describe('Live without a meter at the battery, the sun on its own panels', () => {
  it.each([
    ['charging', CHARGE, ['2400']],
    ['holding', HOLD, ['0']],
  ])(
    '%s goes on, with the orders of a home with a plug',
    async (_, plan, want) => {
      const plug = start({ schedule: plan, plug: true });
      const none = start({ schedule: plan });
      const blind = start({ schedule: plan, panels: false });
      const before = start({ schedule: plan, side: false });
      for (const a of [plug, none, blind, before]) {
        a.home.sun = 450;
        await a.minutes(30);
        expect(a.errors).toEqual([]);
      }
      for (const a of [plug, none, blind]) {
        expect(a.orders()).toEqual(want);
        expect(a.mode()).toBe('live');
        expect(a.x.said).toEqual(plug.x.said);
      }
      // What happened until 0.7.1.
      expect(before.mode()).toBe('shadow');
      expect(before.x.said.map(m => m[1]).join()).toContain('Live is gestopt');
    }
  );

  it('at its limit the battery passes its sun on: that is holding too', async () => {
    // With a meter at the battery as well: in 0.7.1 Live ended there.
    for (const o of [{ panels: true }, { panels: false }, { plug: true }]) {
      const a = start({ schedule: HOLD, ...o });
      Object.assign(a.home, { sun: 450, out: 450, full: true });
      await a.minutes(30);
      expect(a.orders()).toEqual(['0']);
      expect(a.mode()).toBe('live');
      expect(a.x.said.map(m => m[1]).join()).not.toContain('gestopt');
      // Out of its cells is another matter, also in the sun.
      const b = start({ schedule: HOLD, ...o });
      Object.assign(b.home, { sun: 200, out: 650 });
      await b.minutes(30);
      expect(b.mode()).toBe('shadow');
      expect(b.x.said.map(m => m[1]).join()).toContain('Live is gestopt');
      // And without sun nothing goes out of a battery that holds.
      const c = start({ schedule: HOLD, ...o });
      Object.assign(c.home, { out: 160 });
      await c.minutes(30);
      expect(c.mode()).toBe('shadow');
    }
  });

  it('too much from the grid is seen in the same minute, whatever the sun', async () => {
    for (const panels of [true, false]) {
      const a = start({ schedule: CHARGE, panels });
      a.home.sun = 900;
      await a.minutes(3);
      expect(a.orders()).toEqual(['2400']);
      // 7.337 W from the grid; less the sun it seemed to be 6.437 W.
      a.home.house = 4937;
      await a.minutes(1);
      expect(a.orders()).toEqual(['2400', 'self']);
    }
  });

  it('the circuit in the fuse box counts what goes through its cable', async () => {
    const a = start({
      schedule: CHARGE,
      set: {
        emsGroup: { shared: true, amps: 16, plugs: [WASH], intervene: false },
      },
    });
    a.home.sun = 600;
    await a.minutes(4);
    const seen = a.x.service.groupStatus()!.reading!;
    expect(seen.groupW).toBe(2400);
    expect(a.orders()).toEqual(['2400']);
    a.home.wash = 2300;
    await a.minutes(2);
    expect(a.orders()).toEqual(['2400', '1150']);
  });

  it('"Nu": the house, the battery and its sun add up', async () => {
    const at = async (o: Parameters<typeof start>[0]) => {
      const a = start(o);
      a.home.sun = 450;
      await a.minutes(4);
      const { houseW, socketW, batteryW, pvDcW, p1W } =
        (await a.x.service.nowReading())!;
      return { houseW, socketW, batteryW, pvDcW, p1W };
    };
    const none = await at({ schedule: CHARGE });
    expect(none).toEqual(await at({ schedule: CHARGE, plug: true }));
    expect(none).toMatchObject({
      socketW: 2400,
      batteryW: 2850,
      pvDcW: 450,
      houseW: none.p1W! - 2400,
    });
    // Before: the sun was taken off the use of the house.
    const before = await at({ schedule: CHARGE, side: false });
    expect(before.houseW).toBe(Math.max(0, none.houseW! - 450));
  });
});

describe('a home whose meter at the battery is gone from Homey (0.7.1)', () => {
  it('… counts without the sun, also when Homey has no solar device', async () => {
    for (const panels of [true, false]) {
      const a = start({ schedule: CHARGE, plug: true, panels, gone: true });
      a.home.sun = 900;
      await a.minutes(3);
      expect(a.orders()).toEqual(['2400']);
      a.home.house = 4937;
      await a.minutes(1);
      expect(a.orders()).toEqual(['2400', 'self']);
    }
  });
});

// 0.7.8: a meter at the battery that cannot be reached counts as gone.
describe('a battery without a meter that cannot be reached', () => {
  it('is no such meter: what it said last counts, as before', async () => {
    for (const side of [undefined, false] as const) {
      const a = start({
        schedule: CHARGE,
        ...(side === undefined ? {} : { side }),
      });
      a.home.sun = 900;
      await a.minutes(3);
      a.home.away = true;
      a.home.house = 4937;
      await a.minutes(1);
      // Without the new value the sun is in it, and it was seen later.
      const want = side === false ? ['2400'] : ['2400', 'self'];
      expect(a.orders()).toEqual(want);
    }
  });
});

describe('what the app says and keeps', () => {
  it('names the side it uses, and reads no other key', async () => {
    const a = start({ schedule: HOLD });
    await a.minutes(1);
    const { minuteRefs, sides } = a.x.service as unknown as {
      minuteRefs: { socket: unknown };
      sides: unknown[];
    };
    expect(minuteRefs.socket).toEqual({
      deviceId: ID.bat,
      capability: HOUSE_SIDE,
    });
    expect(sides).toHaveLength(1);
    const notes = (x: typeof a) => x.x.service.status().notes.join(' · ');
    expect(notes(a)).toContain('de app rekent met wat de accu zelf meldt');
    const p = start({ schedule: HOLD, plug: true });
    await p.minutes(1);
    expect((p.x.service as unknown as { sides: unknown[] }).sides).toEqual([]);
    expect(notes(p)).not.toContain('bij de accu');
  });
});
