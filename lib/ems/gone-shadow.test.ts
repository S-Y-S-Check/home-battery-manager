import { describe, expect, it, vi } from 'vitest';
import { ID, MIN, world, type Options } from '../../test/set-world';
import { withHouseSide } from '../roles/house-side';
import { DeviceSight } from '../webapi/device-sight';
import type { DeviceSnapshot } from '../webapi/devices';
import { WebApiError } from '../webapi/homey-web-api';
import { FIRST_LOOK_MS } from './after-stop';
import { GONE_META } from './gone-devices';
import { NO_GRID_META } from './no-grid';
import { houseNow, type ShadowSources } from './shadow';
import { readSocketChecks, SOCKET_CHECK_META } from './socket-check';

/**
 * 0.7.1: a plug or a meter that Homey no longer has for the app: removed, or
 * (Homey 13.7.1) not one of the devices the user lets the app see. Homey then
 * answers 404 or 403, for the app: null, and leaves it out of the list. The
 * checks of every minute go on without it, with what is still known.
 */

const CHARGE = {
  base: 'ems',
  blocks: [
    {
      days: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'],
      from: '00:00',
      to: '23:45',
      action: { kind: 'charge', w: 2400 },
    },
  ],
};
const P1B = 'bbbbbbbb-bbbb-4bbb-8bbb-bbbbbbbbbbbb';
const WASH = 'cccccccc-cccc-4ccc-8ccc-cccccccccccc';
const DISH = 'dddddddd-dddd-4ddd-8ddd-dddddddddddd';
const power = (deviceId: string) => ({ deviceId, capability: 'measure_power' });

interface Deps {
  devices: () => Promise<DeviceSnapshot[]>;
  device: (id: string) => Promise<DeviceSnapshot | null>;
  error: (...args: unknown[]) => void;
  sight: () => DeviceSight;
}

function start(o: Options = {}, set: Record<string, unknown> = {}) {
  const timers: Array<{ fn: () => void; ms: number }> = [];
  const x = world({ mode: 'live', ...o, timers });
  x.settings.set('emsSchedule', CHARGE);
  for (const [k, v] of Object.entries(set)) x.settings.set(k, v);
  const home = {
    /** What the house takes (W), the machine on the group with it. */
    house: 400,
    wash: 0,
    /** The sun on the panels of the battery itself (W). */
    sun: 0,
    /** Homey has these no longer for the app. */
    gone: new Set<string>(),
    /** Homey has them, without any value (their app is switched off). */
    bare: new Set<string>(),
    /** Homey cannot reach them: they keep their last value. */
    away: new Set<string>(),
    /** Homey does not say whether it can reach them. */
    vague: new Set<string>(),
    /** Homey itself gives no answer about these. */
    mute: new Set<string>(),
    /** Of what is gone: the user only does not share it with the app. */
    unshared: new Set<string>(),
    /** Every question about one device that is not in the list. */
    asked: [] as string[],
    /** The battery reads a meter of its own. */
    ownGrid: false,
    /** … and that number is so old (ms). */
    ownAge: 0,
    /** Without its plug: what the battery takes at the side of the house. */
    side: false,
    /** Homey gives an empty list. */
    empty: false,
    /** The battery goes on with this (W), whatever it is told. */
    stuck: null as number | null,
    /** They keep giving the number they had, since then (epoch ms). */
    hang: new Map<string, { w: number; at: number }>(),
    /** Read back from the battery: it holds what was asked. */
    holds: null as boolean | null,
    /** The battery does not report its power. */
    mum: false,
  };
  const errors: string[] = [];
  const late: Array<{ fn: () => void; at: number }> = [];
  let ac = 37;
  let k = 0;
  const wrap = (): void => {
    const d = (x.service as unknown as { deps: Deps }).deps;
    const devices0 = d.devices;
    const like = (
      list: readonly DeviceSnapshot[],
      from: string,
      id: string,
      name: string,
      w: number
    ): DeviceSnapshot => {
      const q = structuredClone(list.find(z => z.id === from)!);
      q.capabilities.measure_power!.value = w;
      return { ...q, id, name };
    };
    const see = async (): Promise<DeviceSnapshot[]> => {
      const list = await devices0();
      // A few watts to and fro: a meter that never moves is one that hangs.
      const grid = home.house + home.wash + ac + (k % 7);
      list.push(
        like(list, ID.p1, P1B, 'Tweede meter', grid + ((k * 3) % 5)),
        like(list, ID.sock, WASH, 'Wasmachine', home.wash),
        like(list, ID.sock, DISH, 'Vaatwasser', 1)
      );
      for (const q of list) {
        const c = q.capabilities;
        if (q.id === ID.sock) c.measure_power!.value = ac;
        if (q.id === ID.p1) c.measure_power!.value = grid;
        if (q.id === ID.pvdc) c.measure_power!.value = home.sun;
        if (q.id === ID.bat) {
          // Its own reading: into the cells, so with its own sun.
          c.measure_power!.value = home.mum ? null : ac - 37 + home.sun;
          if (home.ownGrid) {
            c['measure_power.grid'] = {
              ...c.measure_power!,
              id: 'measure_power.grid',
              value: grid - 3,
              lastUpdated: new Date(x.w.now - home.ownAge).toISOString(),
            };
          }
        }
        if (home.away.has(q.id)) {
          q.available = false;
          c.measure_power!.value = 111;
        }
        if (home.vague.has(q.id)) {
          delete (q as Partial<DeviceSnapshot>).available;
        }
        if (home.bare.has(q.id)) q.capabilities = {};
        const still = home.hang.get(q.id);
        if (still !== undefined) {
          c.measure_power!.value = still.w;
          c.measure_power!.lastUpdated = new Date(still.at).toISOString();
        }
      }
      if (home.empty) return [];
      const seen = list.filter(q => !home.gone.has(q.id));
      const reading = {
        measurePowerW: home.mum ? null : ac - 37 + home.sun,
        pvTotalPowerW: home.sun,
      };
      return home.side ? withHouseSide(seen, () => reading) : seen;
    };
    d.devices = see;
    d.device = async id => {
      if (home.mute.has(id)) throw new Error('request failed: timeout');
      return (await see()).find(q => q.id === id) ?? null;
    };
    d.error = (...a) => void errors.push(a.map(String).join(' '));
    const sight = new DeviceSight({
      now: () => x.w.now,
      ask: async id => {
        home.asked.push(id);
        const status = home.mute.has(id)
          ? null
          : home.unshared.has(id)
            ? 403
            : 404;
        throw new WebApiError(`GET x: HTTP ${status}`, status);
      },
    });
    d.sight = () => sight;
  };
  wrap();
  /** What the recorder has of a device: this minute's value, or nothing. */
  const current = (key: string): number | null | undefined => {
    const id = key.split('/')[0]!;
    if (home.gone.has(id) || home.away.has(id) || home.bare.has(id)) {
      return null;
    }
    if (id === ID.sock) return ac;
    if (id === WASH) return home.wash;
    if (id === DISH) return 1;
    if (id === ID.p1) return home.house + home.wash + ac;
    return undefined;
  };
  /** Minutes as they go by; a plan run at the first of every five. */
  const minutes = async (n: number): Promise<void> => {
    for (let i = 0; i < n; i++) {
      const { mode, tp } = x.w.a;
      const does = mode === 'homey' ? tp : -Math.min(800, home.house + 37);
      ac = 37 + (home.stuck ?? does);
      x.w.now += MIN;
      if (k++ % 5 === 0) await x.service.runOnce();
      const set = timers.splice(0);
      const due = set.filter(t => t.ms === MIN);
      // The first look after "Stop de app"; other long ones never come.
      for (const t of set) {
        if (t.ms === FIRST_LOOK_MS) late.push({ fn: t.fn, at: x.w.now + t.ms });
      }
      due.push(
        ...late.filter(t => t.at <= x.w.now).map(t => ({ ...t, ms: 0 }))
      );
      late.splice(0, late.length, ...late.filter(t => t.at > x.w.now));
      due.forEach(t => t.fn());
      for (let j = 0; j < 4; j++) await new Promise(r => setImmediate(r));
      await x.service.groupMinute(current);
    }
  };
  return {
    x,
    home,
    errors,
    minutes,
    /** The orders since the last look. */
    orders: (() => {
      let n = 0;
      return (): string[] => {
        const w = x.w.a.writes.slice(n);
        n = x.w.a.writes.length;
        return w.map(c => (c.kind === 'self' ? 'self' : `${c.watts}`));
      };
    })(),
    restart: (): void => {
      timers.length = 0;
      x.restart();
      wrap();
      k = 0;
    },
    said: (kind?: string): string[] =>
      x.said.filter(m => kind === undefined || m[0] === kind).map(m => m[1]),
  };
}

const TWO_METERS = {
  current: {
    grid: [power(ID.p1), power(P1B)],
    [`battery_meter:${ID.bat}`]: [power(ID.sock)],
    pv_ac: [power(ID.pv)],
    pv_dc: [power(ID.pvdc)],
  },
  history: [],
};
const NEEDS = { emsNoOther: true, roles: TWO_METERS };

describe('the overload check of every minute, without a device', () => {
  it('nothing missing: it stops the charge in the same minute', async () => {
    const a = start({}, NEEDS);
    await a.minutes(3);
    expect(a.orders()).toEqual(['2400']);
    a.home.house = 6000;
    await a.minutes(1);
    expect(a.orders()).toEqual(['self']);
  });

  it('the plug of the battery is gone: what the battery itself says counts', async () => {
    const a = start({}, NEEDS);
    await a.minutes(3);
    expect(a.orders()).toEqual(['2400']);
    a.home.gone.add(ID.sock);
    await a.minutes(1);
    expect(a.orders()).toEqual([]);
    a.home.house = 6000;
    await a.minutes(1);
    expect(a.orders()).toEqual(['self']);
    expect(a.said('problem').join()).toContain('Te veel stroom uit het net');
    // Once per quarter, as always; and no failed check any more.
    await a.minutes(3);
    expect(a.orders()).toEqual([]);
    expect(a.errors).toEqual([]);
  });

  it('… less the sun on its own panels, which never passes the plug', async () => {
    const a = start({}, NEEDS);
    a.home.sun = 900;
    a.home.gone.add(ID.sock);
    await a.minutes(3);
    a.orders();
    // 7.337 W from the grid. With the sun counted as taken it would be 6.437.
    a.home.house = 4900;
    await a.minutes(1);
    expect(a.orders()).toEqual(['self']);
    // Nor does it hide when the app cannot read those panels either.
    const b = start({}, NEEDS);
    b.home.sun = 900;
    b.home.gone.add(ID.sock).add(ID.pvdc);
    await b.minutes(3);
    b.orders();
    b.home.house = 4900;
    await b.minutes(1);
    expect(b.orders()).toEqual(['self']);
  });

  it('… and a house that takes little is no overload', async () => {
    const a = start({}, NEEDS);
    a.home.gone.add(ID.sock);
    await a.minutes(30);
    expect(a.orders()).toEqual(['2400']);
    expect(a.x.settings.get('emsMode')).toBe('live');
  });

  it('the meter in use is gone: the next one counts in the same minute', async () => {
    const a = start({}, NEEDS);
    await a.minutes(3);
    a.orders();
    a.home.gone.add(ID.p1);
    a.home.house = 6000;
    await a.minutes(1);
    expect(a.orders()).toEqual(['self']);
    expect(a.errors).toEqual([]);
  });

  it('every meter is gone: the grid as the battery itself reads it', async () => {
    const a = start({}, NEEDS);
    a.home.ownGrid = true;
    await a.minutes(3);
    a.orders();
    a.home.gone.add(ID.p1).add(P1B);
    a.home.house = 6000;
    await a.minutes(1);
    expect(a.orders()).toEqual(['self']);
  });

  it('no meter and no plug, and the battery reads no grid: nothing is made up', async () => {
    const a = start({}, NEEDS);
    await a.minutes(3);
    a.orders();
    a.home.gone.add(ID.p1).add(P1B).add(ID.sock);
    a.home.house = 6000;
    await a.minutes(8);
    expect(a.orders()).toEqual([]);
    expect(a.errors).toEqual([]);
  });

  it('a plug without any value (its app is off) counts as gone', async () => {
    const a = start({}, NEEDS);
    await a.minutes(3);
    a.orders();
    a.home.bare.add(ID.sock);
    a.home.house = 6000;
    await a.minutes(1);
    expect(a.orders()).toEqual(['self']);
  });

  it('the plug and the battery itself both gone: the grid alone decides', async () => {
    const a = start({}, NEEDS);
    await a.minutes(3);
    a.orders();
    a.home.gone.add(ID.sock).add(ID.bat);
    a.home.house = 6000;
    await a.minutes(1);
    expect(a.orders()).toEqual(['self']);
  });

  it('Homey does not answer: as before, that minute has no check', async () => {
    for (const id of [ID.p1, ID.sock]) {
      const a = start({}, NEEDS);
      await a.minutes(3);
      a.orders();
      a.home.mute.add(id);
      a.home.house = 6000;
      await a.minutes(1);
      expect(a.orders()).toEqual([]);
      expect(a.errors.join()).toMatch(/minute check failed.*timeout/);
      // And with an answer again, in the very next minute.
      a.home.mute.clear();
      await a.minutes(1);
      expect(a.orders()).toEqual(['self']);
    }
  });
});

const GROUP = {
  emsGroup: { shared: true, amps: 16, plugs: [WASH], intervene: false },
};

describe('the circuit in the fuse box, without a device', () => {
  it('nothing missing: less charging beside the washing machine', async () => {
    const a = start({}, { ...NEEDS, ...GROUP });
    await a.minutes(3);
    a.orders();
    a.home.wash = 2300;
    await a.minutes(2);
    expect(a.orders()).toEqual(['1150']);
  });

  it('the plug of the battery is gone: the same, by the battery itself', async () => {
    const a = start({}, { ...NEEDS, ...GROUP });
    await a.minutes(3);
    a.orders();
    a.home.gone.add(ID.sock);
    a.home.wash = 2300;
    await a.minutes(2);
    expect(a.orders()).toEqual(['1150']);
    expect(a.x.service.groupStatus()?.reading).toMatchObject({
      batteryW: 1150,
      othersW: 2300,
    });
    // Also when the app starts again without it.
    a.home.wash = 0;
    a.restart();
    await a.minutes(16);
    expect(a.orders()).toEqual(['2400']);
    a.home.wash = 2300;
    await a.minutes(2);
    expect(a.orders()).toEqual(['1150']);
  });

  it('two devices taken out of Homey are no group that is out', async () => {
    const plugs = [WASH, DISH];
    const a = start(
      {},
      {
        ...NEEDS,
        emsGroup: { shared: true, amps: 16, plugs, intervene: false },
      }
    );
    await a.minutes(3);
    a.home.gone.add(WASH).add(DISH).add(ID.sock);
    await a.minutes(12);
    expect(a.said('group')).toEqual([]);
    expect(a.x.service.groupStatus()?.out).toBeNull();
    // A group that is really out: Homey cannot reach its plugs.
    const b = start(
      {},
      {
        ...NEEDS,
        emsGroup: { shared: true, amps: 16, plugs, intervene: false },
      }
    );
    b.home.house = 100;
    await b.minutes(3);
    b.home.away.add(WASH).add(DISH).add(ID.sock).add(ID.bat);
    await b.minutes(3);
    expect(b.said('group').join()).toMatch(/uitgevallen/);
  });
});

describe('the plan run, without a device', () => {
  it('a battery that does not do what is asked: seen with and without its plug', async () => {
    for (const gone of [[], [ID.sock]]) {
      const a = start({}, { ...NEEDS, emsSchedule: { base: 'hold' } });
      await a.minutes(3);
      expect(a.orders()).toEqual(['0']);
      gone.forEach(id => a.home.gone.add(id));
      a.home.stuck = 1500;
      await a.minutes(25);
      expect(a.x.settings.get('emsMode')).toBe('shadow');
      expect(a.said('problem').join()).toMatch(
        /Live is gestopt.*hij laadt met 1\.5\d\d W/
      );
    }
  });

  it('… and one that does, in the sun on its own panels: Live goes on', async () => {
    const a = start({}, { ...NEEDS, emsSchedule: { base: 'hold' } });
    a.home.sun = 900;
    a.home.gone.add(ID.sock);
    await a.minutes(40);
    expect(a.orders()).toEqual(['0']);
    expect(a.x.settings.get('emsMode')).toBe('live');
    // Nor when it is not known what the panels give: then nobody says.
    a.home.gone.add(ID.pvdc);
    await a.minutes(40);
    expect(a.orders()).toEqual([]);
    expect(a.x.settings.get('emsMode')).toBe('live');
  });
});

// 0.7.8: Homey has the plug, but cannot reach it (out of the socket, no wifi):
// it then keeps its last value, and only says that the plug is not available.
describe('0.7.8: the plug of the battery cannot be reached', () => {
  /** From now on Homey has only this last value (W) of the plug. */
  function lose(a: ReturnType<typeof start>, w: number): void {
    a.home.away.add(ID.sock);
    a.home.hang.set(ID.sock, { w, at: a.x.w.now });
  }
  const daily = (action: unknown) => ({
    base: 'ems',
    blocks: [{ ...CHARGE.blocks[0]!, action }],
  });
  const live = (a: ReturnType<typeof start>) => a.x.settings.get('emsMode');

  describe('the plan run', () => {
    it('it stopped at 38 W, and the battery charges as asked: Live goes on', async () => {
      const a = start({}, NEEDS);
      await a.minutes(3);
      expect(a.orders()).toEqual(['2400']);
      lose(a, 38);
      await a.minutes(40);
      expect(live(a)).toBe('live');
      expect(a.orders()).toEqual([]);
      expect(a.said('problem')).toEqual([]);
      // For the page and the plan as well: what the battery itself says.
      expect(a.x.service.status().meters?.socketW).toBe(2400);
    });

    it('it stopped at 2.438 W, and the battery does nothing: Live ends', async () => {
      const a = start({}, NEEDS);
      await a.minutes(3);
      a.orders();
      lose(a, 2438);
      a.home.stuck = 0;
      await a.minutes(25);
      expect(live(a)).toBe('shadow');
      expect(a.orders()).toEqual(['self']);
      expect(a.said('problem').join()).toMatch(/Live is gestopt/);
    });

    it('… and a battery that charges by itself in a hold is seen', async () => {
      const a = start({}, { ...NEEDS, emsSchedule: { base: 'hold' } });
      await a.minutes(3);
      expect(a.orders()).toEqual(['0']);
      lose(a, 37);
      a.home.stuck = 1500;
      await a.minutes(25);
      expect(live(a)).toBe('shadow');
      expect(a.said('problem').join()).toMatch(
        /Live is gestopt.*hij laadt met 1\.5\d\d W/
      );
    });

    it('… less the sun on its own panels; not known: then nobody says', async () => {
      const a = start({}, { ...NEEDS, emsSchedule: { base: 'hold' } });
      await a.minutes(3);
      a.orders();
      a.home.sun = 900;
      // From before the hold: with that value Live would end.
      lose(a, 2438);
      await a.minutes(40);
      expect(live(a)).toBe('live');
      a.home.gone.add(ID.pvdc);
      await a.minutes(40);
      expect(live(a)).toBe('live');
      expect(a.orders()).toEqual([]);
    });

    it('its charging is not taken for the house: the plan asks the same', async () => {
      const asked = async (lost: boolean) => {
        const a = start(
          {},
          {
            ...NEEDS,
            emsSchedule: { base: 'ems', blocks: [] },
            emsShave: true,
            emsShaveW: 3500,
          }
        );
        await a.minutes(4);
        if (lost) lose(a, 37);
        await a.minutes(8);
        return { orders: a.orders(), inp: a.x.service.status().plan?.inp };
      };
      const all = await asked(false);
      expect(all.orders).toEqual(['1800']);
      expect(all.inp?.houseNow).toBeGreaterThan(390);
      const lost = await asked(true);
      // It was ['1800', '1050']: a house that seems to take 1.454 W.
      expect(lost.orders).toEqual(['1800']);
      expect(lost.inp?.houseNow).toBeNull();
    });

    it('one missed answer of the plug: the battery itself says it, and the order stays', async () => {
      const seen = async (lost: boolean, batteryToo = false) => {
        const a = start(
          {},
          {
            ...NEEDS,
            emsSchedule: { base: 'ems', blocks: [] },
            emsShave: true,
            emsShaveW: 3500,
          }
        );
        a.home.side = true;
        await a.minutes(4);
        if (lost) lose(a, 37);
        if (batteryToo) a.home.away.add(ID.bat);
        await a.minutes(8);
        return {
          orders: a.orders(),
          house: a.x.service.status().plan?.inp.houseNow ?? null,
        };
      };
      const all = await seen(false);
      const lost = await seen(true);
      expect(all.house).toBeGreaterThan(390);
      // The battery does not count its own use (38 W) in it.
      expect(Math.abs(lost.house! - all.house!)).toBeLessThan(60);
      expect(lost.orders).toEqual(all.orders);
      // Both away: nobody knows what the battery takes.
      expect((await seen(true, true)).house).toBeNull();
    });

    it('… and only for its own plug: another device says nothing about it', async () => {
      const seen = async (...ids: string[]) => {
        const a = start({}, NEEDS);
        await a.minutes(4);
        for (const id of ids) a.home.away.add(id);
        await a.minutes(8);
        return a.x.service.status().plan?.inp.houseNow;
      };
      expect(await seen()).toBeGreaterThan(390);
      for (const id of [WASH, ID.pv, ID.pvdc, ID.bat]) {
        expect(await seen(id), id).toBeGreaterThan(390);
      }
      expect(await seen(ID.sock, WASH)).toBeNull();
    });

    it('… of a set each of its plugs, as with one that is gone', async () => {
      const a = start({}, NEEDS);
      const { devices } = (a.x.service as unknown as { deps: Deps }).deps;
      const list = await devices();
      const keys = {
        grid: power(ID.p1),
        pvAc: [],
        batteryAc: [power(ID.sock), power(DISH)],
      };
      const house = (l: DeviceSnapshot[]) =>
        houseNow({ houseKeys: keys } as unknown as ShadowSources, l);
      expect(house(list)).toBeGreaterThan(390);
      for (const id of [ID.sock, DISH]) {
        expect(house(list.filter(q => q.id !== id))).toBeNull();
        expect(
          house(list.map(q => (q.id === id ? { ...q, available: false } : q)))
        ).toBeNull();
      }
    });

    it('a battery that does not report its power is not at 0 W: Live goes on', async () => {
      for (const side of [false, true]) {
        for (const how of ['away', 'gone'] as const) {
          const a = start({}, NEEDS);
          a.home.side = side;
          a.home.mum = true;
          await a.minutes(3);
          expect(a.orders()).toEqual(['2400']);
          if (how === 'away') lose(a, 2438);
          else a.home.gone.add(ID.sock);
          await a.minutes(40);
          expect(live(a)).toBe('live');
          expect(a.orders()).toEqual([]);
          expect(a.x.service.status().meters?.socketW).toBeNull();
        }
      }
    });
  });

  describe('the overload check of every minute', () => {
    it('an overload does not hide behind its last value', async () => {
      const a = start(
        {},
        { ...NEEDS, emsSchedule: daily({ kind: 'charge', w: 1000 }) }
      );
      await a.minutes(3);
      expect(a.orders()).toEqual(['1000']);
      lose(a, 2438);
      // 7.437 W from the grid; with 2.438 W at the plug it would be 6.036.
      a.home.house = 6400;
      await a.minutes(1);
      expect(a.orders()).toEqual(['self']);
      expect(a.said('problem').join()).toContain('Te veel stroom uit het net');
      expect(a.errors).toEqual([]);
    });

    it('nor is there one that is not: it stopped at rest', async () => {
      const a = start({}, NEEDS);
      await a.minutes(3);
      a.orders();
      lose(a, 37);
      // 5.437 W from the grid; with 37 W at the plug it would be 7.837.
      a.home.house = 3000;
      await a.minutes(1);
      expect(a.orders()).toEqual([]);
      expect(a.said('problem')).toEqual([]);
    });

    it('the battery cannot be reached either: an overload is still seen', async () => {
      const a = start({}, NEEDS);
      await a.minutes(3);
      a.orders();
      lose(a, 2438);
      a.home.away.add(ID.bat);
      a.home.hang.set(ID.bat, { w: 2400, at: a.x.w.now });
      a.home.house = 6000;
      await a.minutes(1);
      expect(a.orders()).toEqual(['self']);
    });

    it('its own panels cannot be reached either: as without the plug', async () => {
      const asked = async (how: 'away' | 'gone') => {
        const a = start({}, NEEDS);
        a.home.sun = 900;
        await a.minutes(3);
        a.orders();
        if (how === 'away') lose(a, 2438);
        else a.home.gone.add(ID.sock);
        // Their last value still counts: what it takes is then 900 W less.
        a.home.away.add(ID.pvdc);
        a.home.hang.set(ID.pvdc, { w: 900, at: a.x.w.now });
        a.home.sun = 0;
        a.home.house = 3900;
        await a.minutes(1);
        return a.orders();
      };
      expect(await asked('gone')).toEqual(['self']);
      expect(await asked('away')).toEqual(['self']);
    });

    it('a battery that does not report its power: at most what was asked', async () => {
      for (const how of ['away', 'gone'] as const) {
        const a = start({}, NEEDS);
        a.home.side = true;
        a.home.mum = true;
        await a.minutes(3);
        a.orders();
        if (how === 'away') lose(a, 2438);
        else a.home.gone.add(ID.sock);
        // 5.437 W from the grid; with 0 W at the plug it would be 7.837.
        a.home.house = 3000;
        await a.minutes(1);
        expect(a.orders()).toEqual([]);
        a.home.house = 6000;
        await a.minutes(1);
        expect(a.orders()).toEqual(['self']);
      }
    });
  });

  describe('the circuit in the fuse box', () => {
    const withPlugs = (plugs: string[]) => ({
      ...NEEDS,
      emsGroup: { shared: true, amps: 16, plugs, intervene: false },
    });
    const key = `${ID.sock}/measure_power`;
    /** The plug was replaced, and has not proved itself. */
    const renew = (a: ReturnType<typeof start>): void =>
      a.x.s.setMeta(
        SOCKET_CHECK_META,
        JSON.stringify({ [key]: { battery: ID.bat } })
      );

    it('the charging still counts beside the washing machine', async () => {
      const a = start({}, withPlugs([WASH]));
      await a.minutes(3);
      a.orders();
      lose(a, 2437);
      a.home.wash = 2300;
      await a.minutes(2);
      expect(a.orders()).toEqual(['1150']);
      expect(a.x.service.groupStatus()?.reading).toMatchObject({
        batteryW: 1150,
        othersW: 2300,
      });
      expect(a.said('group').join()).not.toMatch(/uitgevallen/);
    });

    it('a battery that does not charge proves no power: a circuit that is out is still seen', async () => {
      const a = start({}, withPlugs([WASH, DISH]));
      a.home.house = 100;
      await a.minutes(3);
      // The battery goes on answering: it runs on its own cells.
      a.home.stuck = 0;
      a.home.away.add(WASH).add(DISH);
      lose(a, 2437);
      await a.minutes(3);
      expect(a.x.service.groupStatus()?.reading?.batteryW).toBe(0);
      expect(a.said('group').join()).toMatch(/uitgevallen/);
    });

    it('… but once it charges there is power: the guard goes on', async () => {
      // Also with a new plug that has not proved itself.
      for (const fresh of [false, true]) {
        const a = start(
          {},
          { ...withPlugs([WASH, DISH]), emsSchedule: { base: 'hold' } }
        );
        if (fresh) renew(a);
        await a.minutes(3);
        a.home.wash = 2300;
        await a.minutes(10);
        a.orders();
        // That corner loses its wifi; the circuit itself stays on.
        a.home.away.add(WASH).add(DISH);
        lose(a, 37);
        await a.minutes(3);
        expect(a.said('group').join()).toMatch(/uitgevallen/);
        a.x.settings.set('emsSchedule', CHARGE);
        await a.minutes(8); // a charge begins with a quarter
        // The washing machine counts with its last power.
        expect(a.orders()).toEqual(['2400', '1150']);
        const n = a.said('group').length;
        expect(a.said('group').join()).toMatch(/is weer aan/);
        // The charge ends within 20 minutes: no second outage.
        a.x.settings.set('emsSchedule', { base: 'hold' });
        await a.minutes(7);
        expect(a.orders()).toEqual(['0']);
        expect(a.said('group')).toHaveLength(n);
      }
    });

    it('a charge that ends is no plug that falls silent', async () => {
      const a = start({}, withPlugs([WASH]));
      await a.minutes(3);
      lose(a, 2437);
      await a.minutes(60);
      a.x.settings.set('emsSchedule', { base: 'hold' });
      await a.minutes(10);
      // Ten minutes later somebody pulls out the plug of the machine.
      a.home.away.add(WASH);
      await a.minutes(5);
      expect(a.said('group')).toEqual([]);
      expect(a.x.service.groupStatus()?.out).toBeNull();
    });

    it('not in Live: a ceiling goes once the battery is full', async () => {
      for (const [mode, fresh] of [
        ['shadow', false],
        ['off', false],
        ['shadow', true],
      ] as const) {
        const a = start(
          { mode },
          {
            ...NEEDS,
            emsGroup: {
              shared: true,
              amps: 16,
              plugs: [WASH],
              intervene: true,
            },
          }
        );
        if (fresh) renew(a);
        // On self-consumption it charges by itself.
        a.home.stuck = 2400;
        await a.minutes(3);
        lose(a, 2437);
        a.home.wash = 2000;
        await a.minutes(1);
        expect(a.orders()).toEqual(['1450']);
        a.home.stuck = null;
        await a.minutes(3);
        a.home.stuck = 0;
        await a.minutes(20);
        expect(a.orders()).toEqual(['self']);
        expect(a.x.w.a.mode).toBe('self');
      }
    });

    it('a battery that does not report its power: no reading', async () => {
      const a = start({}, withPlugs([WASH]));
      a.home.side = true;
      a.home.mum = true;
      await a.minutes(3);
      lose(a, 2437);
      await a.minutes(3);
      expect(a.x.service.groupStatus()?.reading?.batteryW).toBeNull();
    });

    it('a new plug does not prove itself while it cannot be reached', async () => {
      const a = start({}, withPlugs([WASH]));
      renew(a);
      const proves = () =>
        key in readSocketChecks(a.x.s.getMeta(SOCKET_CHECK_META));
      lose(a, 37);
      await a.minutes(12);
      expect(a.orders()).toEqual(['2400']);
      expect(proves()).toBe(true);
      // The charging counted all that time, as it did before.
      expect(a.x.service.groupStatus()?.reading?.batteryW).toBe(2400);
      a.home.away.clear();
      a.home.hang.clear();
      await a.minutes(6);
      expect(proves()).toBe(false);
    });
  });

  it('it is back: its own value counts at once, whatever that is', async () => {
    const a = start({}, { ...NEEDS, ...GROUP });
    await a.minutes(3);
    a.orders();
    lose(a, 37);
    a.home.house = 3000;
    await a.minutes(1);
    expect(a.orders()).toEqual([]);
    expect(a.x.service.groupStatus()?.reading?.batteryW).toBe(2400);
    // Homey reaches it again, and it says 37 W: as with any plug.
    a.home.away.clear();
    await a.minutes(1);
    expect(a.orders()).toEqual(['self']);
    a.home.hang.clear();
    await a.minutes(1);
    expect(a.x.service.groupStatus()?.reading?.batteryW).not.toBe(2400);
  });

  it('a plug that can be reached counts itself, also when it stands still', async () => {
    // Homey says that it can, or says nothing about it.
    for (const vague of [false, true]) {
      const a = start({}, { ...NEEDS, ...GROUP });
      if (vague) a.home.vague.add(ID.sock);
      await a.minutes(4);
      expect(a.orders()).toEqual(['2400']);
      // With its own use: the battery itself would say 2.400.
      expect(a.x.service.groupStatus()?.reading?.batteryW).toBe(2437);
      a.home.hang.set(ID.sock, { w: 37, at: a.x.w.now });
      await a.minutes(25);
      expect(live(a)).toBe('shadow');
      expect(a.x.service.status().meters?.socketW).toBe(37);

      const b = start({}, NEEDS);
      if (vague) b.home.vague.add(ID.sock);
      await b.minutes(3);
      b.orders();
      b.home.hang.set(ID.sock, { w: 37, at: b.x.w.now });
      b.home.house = 3000;
      await b.minutes(1);
      expect(b.orders()).toEqual(['self']);
    }
  });
});

// 0.7.2: Homey gives an app its own devices always, but its list of all the
// devices only those the user shares; a battery that was just added is not.
describe('the battery itself is not shared with the app', () => {
  it('says so, not “no battery”; the battery is handed back as without a plan', async () => {
    const a = start({}, NEEDS);
    await a.minutes(6);
    expect(a.x.service.status()).toMatchObject({
      errorCode: null,
      batteryHidden: false,
    });
    a.orders();
    a.home.gone.add(ID.bat);
    await a.minutes(16);
    expect(a.x.service.status()).toMatchObject({
      errorCode: 'battery_hidden',
      lastError: 'de accu is niet gedeeld met deze app',
      batteryHidden: true,
    });
    expect(a.orders()).toEqual(['self']);
    expect(a.x.settings.get('emsMode')).toBe('live');
    a.home.gone.delete(ID.bat);
    await a.minutes(16);
    expect(a.x.service.status()).toMatchObject({
      errorCode: null,
      batteryHidden: false,
    });
    expect(a.orders()).toEqual(['2400']);
  });

  it('known before any meter was chosen', async () => {
    const a = start({ mode: 'shadow' }, { ...NEEDS, roles: null });
    a.home.gone.add(ID.bat);
    await a.minutes(1);
    expect(a.x.service.status()).toMatchObject({
      errorCode: 'no_sources',
      batteryHidden: true,
    });
  });

  it('a battery that was removed is no battery, as before', async () => {
    const a = start({ mode: 'shadow', list: false }, NEEDS);
    a.home.gone.add(ID.bat);
    await a.minutes(1);
    expect(a.x.service.status()).toMatchObject({
      errorCode: 'no_battery',
      batteryHidden: false,
    });
  });
});

describe('the one message', () => {
  /** The names the app recorded, as for a real device. */
  function named(a: ReturnType<typeof start>): void {
    for (const [id, deviceName] of [
      [ID.sock, 'S2400 socket'],
      [ID.p1, 'P1-meter'],
      [WASH, 'Wasmachine'],
    ] as const) {
      a.x.s.ensureSignal(
        {
          key: `${id}/measure_power`,
          deviceId: id,
          capability: 'measure_power',
          deviceName,
          title: 'Power',
          units: 'W',
          kind: 'gauge',
        },
        Math.floor(a.x.w.now / 1000)
      );
    }
  }
  const gone = (a: ReturnType<typeof start>): string[] =>
    a.said('problem').filter(t => /niet meer in Homey/.test(t));

  it('what is missing, what the app does meanwhile and where to choose; once', async () => {
    const a = start({}, { ...NEEDS, ...GROUP });
    named(a);
    await a.minutes(20);
    a.home.gone.add(ID.sock).add(ID.p1).add(WASH);
    await a.minutes(60);
    expect(gone(a)).toEqual([
      'De app vindt 3 apparaten niet meer in Homey: P1-meter (netmeter), S2400 socket (stekker van de accu) en Wasmachine (groep van de accu). Tot je iets kiest, rekent de app met wat de accu zelf meldt. Als netmeter telt nu Tweede meter. Wat Wasmachine verbruikt, telt nu niet mee in de groep van de accu. Weg of vervangen? Kies andere bij Instellen, Meters en zon en Instellen, Meterkast.'.replace(
        'P1-meter (netmeter), S2400 socket (stekker van de accu) en',
        'S2400 socket (stekker van de accu), P1-meter (netmeter) en'
      ),
    ]);
    // The switch to the next meter has no message of its own.
    expect(a.said('meter')).toEqual([]);
    expect(a.x.service.gridView().active).toBe(1);
    // The page shows them with the devices that stopped reporting.
    const shown = a.x.service.status().staleDevices ?? [];
    expect(shown.map(d => [d.name, d.why, d.important, d.go])).toEqual([
      ['S2400 socket', 'gone', true, 'sources'],
      ['P1-meter', 'gone', true, 'sources'],
      ['Wasmachine', 'gone', true, 'fuse'],
    ]);
    // The app starts again, and again: said once.
    for (let i = 0; i < 2; i++) {
      a.restart();
      await a.minutes(30);
    }
    expect(gone(a)).toHaveLength(1);
    expect(a.errors.filter(e => /failed/.test(e))).toEqual([]);
  });

  it('not in the first ten minutes after the app started', async () => {
    const a = start({}, NEEDS);
    named(a);
    a.home.gone.add(ID.sock);
    await a.minutes(10);
    expect(gone(a)).toEqual([]);
    await a.minutes(6);
    expect(gone(a)).toHaveLength(1);
    expect(gone(a)[0]).toBe(
      'De app vindt S2400 socket (stekker van de accu) niet meer in Homey. Tot je iets kiest, rekent de app met wat de accu zelf meldt. Weg of vervangen? Kies opnieuw bij Instellen, Meters en zon.'
    );
  });

  // 0.7.2: since Homey 13.7.1 the user chooses which devices an app may see.
  it('only not shared with the app: that is what it says, and no other to choose', async () => {
    const a = start({}, NEEDS);
    named(a);
    await a.minutes(20);
    a.home.gone.add(ID.sock).add(ID.p1);
    a.home.unshared.add(ID.sock);
    await a.minutes(90);
    expect(a.said('problem').filter(t => /Homey/.test(t))).toEqual([
      'De app vindt P1-meter (netmeter) niet meer in Homey. De app mag S2400 socket (stekker van de accu) niet meer zien: je deelt het niet met deze app. Zolang dat zo is, rekent de app met wat de accu zelf meldt. Als netmeter telt nu Tweede meter. Weg of vervangen? Kies opnieuw bij Instellen, Meters en zon. Deel het weer in Homey, bij de instellingen van deze app, onder Apprechten.',
    ]);
    const shown = a.x.service.status().staleDevices ?? [];
    expect(shown.map(d => [d.name, d.why, d.hidden])).toEqual([
      ['S2400 socket', 'gone', true],
      ['P1-meter', 'gone', undefined],
    ]);
    // Asked now and then, not at every run, and only about these two.
    expect(new Set(a.home.asked)).toEqual(new Set([ID.sock, ID.p1]));
    expect(a.home.asked.length).toBeLessThanOrEqual(8);
  });

  it('Homey does not say which: both are named, as before', async () => {
    const a = start({}, NEEDS);
    named(a);
    await a.minutes(20);
    a.home.gone.add(ID.sock);
    a.home.mute.add(ID.sock);
    await a.minutes(10);
    expect(gone(a)[0]).toMatch(
      /Staat het er nog\? Geef deze app dan in Homey weer toegang\.$/
    );
  });

  it('a device that is there again: no message, and off the page', async () => {
    const a = start({}, NEEDS);
    named(a);
    await a.minutes(20);
    a.home.gone.add(ID.p1);
    await a.minutes(10);
    expect(gone(a)).toHaveLength(1);
    a.home.gone.clear();
    await a.minutes(60);
    expect(a.x.service.status().staleDevices).toBeUndefined();
    expect(a.said('meter').join()).toMatch(/werkt sinds .* weer goed/);
    // It comes and goes: told at most once a day.
    a.home.gone.add(ID.p1);
    await a.minutes(30);
    expect(gone(a)).toHaveLength(1);
    expect(a.said('meter')).toHaveLength(1);
  });

  it('one run without it, or an empty list of Homey, is no news', async () => {
    const a = start({}, NEEDS);
    named(a);
    await a.minutes(20);
    a.home.gone.add(ID.sock);
    await a.minutes(4);
    a.home.gone.clear();
    a.home.empty = true;
    await a.minutes(20);
    a.home.empty = false;
    await a.minutes(20);
    expect(gone(a)).toEqual([]);
    expect(a.x.s.getMeta(GONE_META) ?? '').toBe('');
  });

  it('another plug chosen: nothing is missing any more', async () => {
    const a = start({}, NEEDS);
    named(a);
    await a.minutes(20);
    a.home.gone.add(ID.sock);
    await a.minutes(10);
    expect(a.x.service.status().staleDevices).toHaveLength(1);
    a.x.settings.set('roles', {
      ...TWO_METERS,
      current: {
        ...TWO_METERS.current,
        [`battery_meter:${ID.bat}`]: [power(DISH)],
      },
    });
    await a.minutes(6);
    expect(a.x.service.status().staleDevices).toBeUndefined();
  });
});

describe('0.7.2: not one grid meter gives a number while Live steers', () => {
  const ONE = {
    emsNoOther: true,
    roles: {
      ...TWO_METERS,
      current: { ...TWO_METERS.current, grid: [power(ID.p1)] },
    },
  };
  const none = (a: ReturnType<typeof start>): string[] =>
    a.said('problem').filter(t => /geen netmeting/.test(t));
  const back = (a: ReturnType<typeof start>): string[] =>
    a.said('problem').filter(t => /netmeting is er weer/.test(t));
  /** Every message about a device or a meter. */
  const about = (a: ReturnType<typeof start>): string[] =>
    a.said().filter(t => /P1|meter|Homey vindt|vindt/.test(t));

  it('one message within ten minutes, one when it is back; Live goes on', async () => {
    const ways: Array<[string, (a: ReturnType<typeof start>) => void]> = [
      [
        'P1 meter staat niet meer in Homey, of deze app mag hem niet meer zien.',
        a => a.home.gone.add(ID.p1),
      ],
      ['P1 meter is niet bereikbaar.', a => a.home.away.add(ID.p1)],
      ['P1 meter geeft geen waarde.', a => a.home.bare.add(ID.p1)],
      [
        'P1 meter geeft steeds dezelfde waarde (2.837 W).',
        a => a.home.hang.set(ID.p1, { w: 2837, at: a.x.w.now - 5 * MIN }),
      ],
    ];
    for (const [why, breaks] of ways) {
      const a = start({}, ONE);
      a.x.s.ensureSignal(
        {
          key: `${ID.p1}/measure_power`,
          deviceId: ID.p1,
          capability: 'measure_power',
          deviceName: 'P1 meter',
          title: 'Power',
          units: 'W',
          kind: 'gauge',
        },
        1
      );
      await a.minutes(20);
      expect(a.orders()).toEqual(['2400']);
      breaks(a);
      await a.minutes(10);
      expect(none(a), why).toHaveLength(1);
      expect(none(a)[0]).toContain(`geen netmeting. ${why} De app gaat`);
      expect(none(a)[0]).toContain(
        'De app gaat gewoon door met het plan voor de accu, maar ziet nu niet of er te veel stroom uit het net komt.'
      );
      // Hours later nothing more is said about it, and nothing was asked.
      await a.minutes(240);
      expect(about(a)).toEqual(none(a));
      expect(none(a)).toHaveLength(1);
      expect(a.orders()).toEqual([]);
      expect(a.x.settings.get('emsMode')).toBe('live');
      expect(a.x.service.status().noGrid).toMatchObject({
        own: false,
        meters: [{ id: ID.p1, name: 'P1 meter' }],
      });
      // Back: said after ten minutes, and off the page at the next run.
      a.home.gone.clear();
      a.home.away.clear();
      a.home.bare.clear();
      a.home.hang.clear();
      await a.minutes(6);
      expect(a.x.service.status().noGrid).toBeUndefined();
      expect(back(a)).toEqual([]);
      await a.minutes(12);
      expect(back(a)).toHaveLength(1);
      expect(back(a)[0]).toMatch(
        /^De netmeting is er weer: P1 meter meet sinds \d\d:\d\d\. De app let weer op te veel stroom uit het net\.$/
      );
      expect(a.x.settings.get('emsMode')).toBe('live');
      expect(a.errors.filter(e => /Grid/.test(e))).toEqual([]);
    }
  });

  it('a short drop is no news, and one that comes and goes is told once', async () => {
    const a = start({}, ONE);
    await a.minutes(20);
    // Gone for four minutes: one plan run at most sees it.
    a.home.away.add(ID.p1);
    await a.minutes(4);
    a.home.away.clear();
    await a.minutes(30);
    expect(none(a)).toEqual([]);
    expect(a.x.s.getMeta(NO_GRID_META) ?? '').toBe('');
    // Twenty minutes away, half an hour back, for four hours.
    for (let i = 0; i < 5; i++) {
      a.home.away.add(ID.p1);
      await a.minutes(20);
      expect(a.x.service.status().noGrid).toBeDefined();
      a.home.away.clear();
      await a.minutes(30);
    }
    expect(none(a)).toHaveLength(1);
    expect(back(a)).toHaveLength(1);
    // Now it lasts: said again after half an hour, and next after two hours.
    for (const [quiet, n] of [
      [24, 2],
      [110, 3],
    ] as const) {
      a.home.away.add(ID.p1);
      await a.minutes(quiet);
      expect(none(a)).toHaveLength(n - 1);
      await a.minutes(20);
      expect(none(a)).toHaveLength(n);
      a.home.away.clear();
      await a.minutes(30);
      expect(back(a)).toHaveLength(n);
    }
  });

  it('one number with a new time from Homey: told, and over when it moves', async () => {
    const a = start({}, ONE);
    await a.minutes(20);
    expect(a.orders()).toEqual(['2400']);
    // Every look a time of just now, and the number of then.
    for (let m = 0; m < 60; m++) {
      a.home.hang.set(ID.p1, { w: 2837, at: a.x.w.now + 30_000 });
      await a.minutes(1);
    }
    expect(none(a)).toHaveLength(1);
    expect(none(a)[0]).toContain('geeft steeds dezelfde waarde (2.837 W).');
    expect(back(a)).toEqual([]);
    a.home.hang.clear();
    await a.minutes(18);
    expect(back(a)).toHaveLength(1);
    expect(a.orders()).toEqual([]);
  });

  it('the same value at every plan run, but not in between: it moves', async () => {
    const a = start({}, ONE);
    await a.minutes(20);
    // A plan run at the first of every five minutes.
    for (let m = 0; m < 60; m++) {
      const w = m % 5 === 0 ? 2837 : 2850 + m;
      a.home.hang.set(ID.p1, { w, at: a.x.w.now + 30_000 });
      await a.minutes(1);
    }
    expect(none(a)).toEqual([]);
    expect(a.errors.filter(e => /minute check/.test(e))).toEqual([]);
  });

  it('Schaduw meanwhile: not told once more, and no promise to watch', async () => {
    const a = start({}, ONE);
    await a.minutes(20);
    a.home.away.add(ID.p1);
    await a.minutes(10);
    expect(none(a)).toHaveLength(1);
    a.x.settings.set('emsMode', 'shadow');
    await a.minutes(120);
    // "… meet sinds 12:34 niets meer" was said an hour later.
    expect(a.said('stale')).toEqual([]);
    a.home.away.clear();
    await a.minutes(20);
    expect(back(a)).toHaveLength(1);
    expect(back(a)[0]).toMatch(/ meet sinds \d\d:\d\d\.$/);
  });

  it('two meters: only when both are away; a restart does not say it again', async () => {
    const a = start({}, NEEDS);
    await a.minutes(20);
    a.home.away.add(ID.p1);
    await a.minutes(20);
    expect(none(a)).toEqual([]);
    expect(a.said('meter')).toHaveLength(1);
    a.home.away.add(P1B);
    await a.minutes(10);
    expect(none(a)).toHaveLength(1);
    expect(none(a)[0]).toMatch(
      /is niet bereikbaar en Tweede meter is niet bereikbaar\./
    );
    a.restart();
    await a.minutes(90);
    expect(none(a)).toHaveLength(1);
    // Not once more as a device that is silent, an hour later.
    expect(a.said('stale')).toEqual([]);
    // Off: the app does not look at the meter, so the page says nothing.
    expect(a.x.service.status().noGrid).toBeDefined();
    a.x.settings.set('emsMode', 'off');
    await a.minutes(6);
    expect(a.x.service.status().noGrid).toBeUndefined();
    // Live again the next day, with both of them there for hours: no news.
    a.home.away.clear();
    await a.minutes(120);
    a.x.settings.set('emsMode', 'live');
    await a.minutes(40);
    expect(back(a)).toEqual([]);
  });

  it('the battery reads the grid itself: said, for that is watched then', async () => {
    const a = start({}, ONE);
    a.home.ownGrid = true;
    await a.minutes(20);
    a.home.away.add(ID.p1);
    await a.minutes(10);
    expect(none(a)).toHaveLength(1);
    expect(none(a)[0]).toContain(
      'De app gaat gewoon door met het plan voor de accu en kijkt zolang naar wat de accu zelf van de slimme meter leest.'
    );
    expect(a.x.service.status().noGrid!.own).toBe(true);
    // It reads the same meter: a number that stands still is none either.
    a.home.ownAge = 5 * MIN;
    await a.minutes(6);
    expect(a.x.service.status().noGrid!.own).toBe(false);
    expect(none(a)).toHaveLength(1);
  });

  it('a meter that stands still proves nothing about the battery', async () => {
    const a = start({}, { ...ONE, emsSchedule: { base: 'self' } });
    await a.minutes(20);
    a.home.hang.set(ID.p1, { w: 900, at: a.x.w.now });
    await a.minutes(120);
    expect(none(a)).toHaveLength(1);
    // Before: "De accu volgt de slimme meter niet goed: … haalt het huis 900 W
    // uit het net". The house takes 400 W, and the battery gives that.
    expect(a.said('problem').join(' ')).not.toMatch(/900 W uit het net/);
    expect(a.x.service.status().steer!.live!.guard!.warnings).toEqual([]);
    expect(a.x.settings.get('emsMode')).toBe('live');
  });

  it('only not shared with the app: it says so, and where to switch it on', async () => {
    const a = start({}, ONE);
    await a.minutes(20);
    a.home.gone.add(ID.p1);
    a.home.unshared.add(ID.p1);
    await a.minutes(90);
    expect(none(a)).toHaveLength(1);
    expect(none(a)[0]).toContain(
      'De app mag de netmeter niet meer zien, want je deelt hem niet met deze app.'
    );
    expect(none(a)[0]).toContain(
      'Deel hem weer in Homey, bij de instellingen van deze app, onder Apprechten.'
    );
    expect(none(a)[0]).not.toContain('Weg of vervangen');
    expect(about(a)).toEqual(none(a));
    expect(a.x.service.status().noGrid!.meters[0]!.why).toBe('hidden');
    // And so does the question of Live, for who steers no longer.
    a.x.settings.set('emsMode', 'shadow');
    await a.minutes(6);
    const [grid] = a.x.service.liveNeeds().filter(n => n.code === 'grid');
    expect(grid!.text).toContain('want je deelt hem niet met deze app');
    // Shared again: nothing is open any more.
    a.home.gone.clear();
    await a.minutes(6);
    expect(a.x.service.liveNeeds()).toEqual([]);
  });

  // Live asks for a grid meter that moves since 0.7.2, and tells who is in Live
  // already when it does not. While the battery charges that is this message.
  it('a meter that always was at 0 W is told in one way, once', async () => {
    const a = start({}, ONE);
    const { id } = a.x.s
      .listSignals()
      .find(s => s.key === `${ID.p1}/measure_power`)!;
    const w = 0;
    a.x.s.writeAggregates(
      'quarter',
      a.x.s
        .readAggregatesFor('quarter', [id], 0, 4e9)
        .map(q => ({ ...q, mean: w, min: w, max: w, first: w, last: w }))
    );
    a.home.hang.set(ID.p1, { w, at: a.x.w.now - 180 * MIN });
    const still = (): string[] =>
      a.said().filter(t => /staat al langer dan een uur stil/.test(t));
    await a.minutes(60);
    expect(none(a)).toHaveLength(1);
    expect(still()).toEqual([]);
    expect(a.x.service.liveNeeds()).toMatchObject([
      { code: 'grid', soon: true },
    ]);
    // Nor when the charge is over, and 0 W may be right again.
    a.x.settings.set('emsSchedule', { base: 'self' });
    await a.minutes(120);
    expect(still()).toEqual([]);
    // Who does not charge hears it that way.
    const b = start({}, { ...ONE, emsSchedule: { base: 'self' } });
    b.x.s.writeAggregates(
      'quarter',
      a.x.s.readAggregatesFor('quarter', [id], 0, 4e9)
    );
    b.home.hang.set(ID.p1, { w, at: b.x.w.now - 180 * MIN });
    await b.minutes(60);
    expect(none(b)).toEqual([]);
    expect(
      b.said().filter(t => /staat al langer dan een uur stil/.test(t))
    ).toHaveLength(1);
  });

  it('the sun on its own panels charges it: 0 W on the meter may be right', async () => {
    for (const side of [true, false]) {
      const a = start({}, { ...ONE, emsNoOther: true });
      a.home.side = side;
      a.home.gone.add(ID.sock);
      a.home.stuck = 0; // nothing from the house
      a.home.sun = 900;
      a.home.hang.set(ID.p1, { w: 0, at: a.x.w.now });
      await a.minutes(60);
      // Without that number of its own the app cannot tell the two apart.
      expect(none(a)).toHaveLength(side ? 0 : 1);
    }
  });

  it('a day without any use is no second message about that meter', async () => {
    const a = start({}, ONE);
    const { away } = a.x.service as unknown as {
      away: {
        messages: (i: {
          send: (text: string, kind?: string) => unknown;
        }) => Promise<void>;
      };
    };
    vi.spyOn(away, 'messages').mockImplementation(async i => {
      await i.send('dead meter', 'problem');
      await i.send('empty house');
    });
    await a.minutes(5);
    const said = (): number =>
      a.said('problem').filter(t => t === 'dead meter').length;
    expect(said()).toBe(1);
    await a.minutes(15);
    a.home.away.add(ID.p1);
    await a.minutes(10);
    const n = said();
    await a.minutes(30);
    expect(none(a)).toHaveLength(1);
    expect(said()).toBe(n);
    expect(a.said('away').length).toBeGreaterThan(n);
  });

  // Safety net 3 holds a battery that delivers to the grid by itself until the
  // next full hour. With the last number of a dead meter it did so to one that
  // only helped the house, every hour again (0.7.1 as well).
  it('the battery goes on helping the house, whatever that last number was', async () => {
    const breaks: Array<(a: ReturnType<typeof start>) => void> = [
      a => a.home.hang.set(ID.p1, { w: -1100, at: a.x.w.now + MIN }),
      a => a.home.hang.set(ID.p1, { w: -1100, at: a.x.w.now }),
      a => a.home.hang.set(ID.p1, { w: -1100, at: a.x.w.now - 4 * MIN }),
    ];
    for (const dies of breaks) {
      const a = start({}, { ...ONE, emsSchedule: { base: 'self' } });
      a.home.house = 800;
      await a.minutes(20);
      a.orders();
      dies(a);
      await a.minutes(150);
      expect(a.orders()).toEqual([]);
      expect(none(a)).toHaveLength(1);
    }
    // One that works: it does deliver to the grid, and is told to hold.
    const b = start({}, { ...ONE, emsSchedule: { base: 'self' } });
    await b.minutes(20);
    b.orders();
    b.home.stuck = -1500;
    await b.minutes(15);
    expect(b.orders()).toEqual(['0']);
  });

  it('not in Schaduw: there a silent device is told as before', async () => {
    const a = start({ mode: 'shadow' }, ONE);
    await a.minutes(20);
    a.home.away.add(ID.p1);
    await a.minutes(90);
    expect(none(a)).toEqual([]);
    expect(a.x.service.status().noGrid).toBeUndefined();
    expect(a.said('stale')).toHaveLength(1);
  });
});

describe('0.7.2: a look at the battery after “Stop de app”', () => {
  const still = (a: ReturnType<typeof start>): string[] =>
    a.said('problem').filter(t => /doet niet wat de app vroeg/.test(t));
  const stopped = async (
    set: Partial<ReturnType<typeof start>['home']> = {},
    mode = 'shadow'
  ) => {
    const a = start({}, NEEDS);
    await a.minutes(21);
    a.orders();
    Object.assign(a.home, set);
    a.x.settings.set('emsMode', mode);
    await a.x.service.runOnce();
    return a;
  };

  it('keeps charging from the grid: one message after eight minutes', async () => {
    const a = await stopped({ stuck: 2400 });
    expect(a.orders()).toEqual(['self']);
    await a.minutes(7);
    expect(still(a)).toEqual([]);
    await a.minutes(2);
    expect(still(a)).toHaveLength(1);
    expect(still(a)[0]).toMatch(
      /^Let op: de accu doet niet wat de app vroeg\. Om \d\d:\d\d stopte de app en vroeg hij de accu om zelf het huis te helpen \(NOM\), maar hij laadt nog met 2\.4\d0 W, ook uit het net\./
    );
    // Only told: nothing more is written, and nothing more is said.
    await a.minutes(90);
    expect(a.orders()).toEqual([]);
    expect(still(a)).toHaveLength(1);
  });

  it('a battery that does as asked: nothing', async () => {
    const a = await stopped();
    await a.minutes(40);
    expect(a.orders()).toEqual(['self']);
    expect(still(a)).toEqual([]);
    expect(a.errors).toEqual([]);
  });

  it('not when it only came later, or the user chose something else', async () => {
    const a = await stopped({ stuck: 2400 });
    await a.minutes(5);
    a.home.stuck = null;
    await a.minutes(40);
    expect(still(a)).toEqual([]);
    // Live again.
    const b = await stopped({ stuck: 2400 });
    await b.minutes(3);
    b.x.settings.set('emsMode', 'live');
    await b.minutes(10);
    expect(still(b)).toEqual([]);
    // Another mode on the tile.
    const c = await stopped({ stuck: 2400 });
    c.x.w.a.mode = 'homey';
    await c.minutes(20);
    expect(still(c)).toEqual([]);
  });

  it('a grid meter that stands still says nothing about the battery', async () => {
    const a = start({}, NEEDS);
    await a.minutes(21);
    // The sun charges the battery now; the meter kept what it had before.
    a.home.stuck = 800;
    for (const id of [ID.p1, P1B]) {
      a.home.hang.set(id, { w: 2837, at: a.x.w.now - 20 * MIN });
    }
    a.x.settings.set('emsMode', 'shadow');
    await a.x.service.runOnce();
    await a.minutes(40);
    expect(still(a)).toEqual([]);
  });

  it('with Sunpura AI as its own stand the app does not know better', async () => {
    const a = start({}, { ...NEEDS, emsSelfMode: 'device' });
    await a.minutes(21);
    a.home.stuck = 2400;
    a.x.settings.set('emsMode', 'off');
    await a.x.service.runOnce();
    await a.minutes(40);
    expect(still(a)).toEqual([]);
  });
});
