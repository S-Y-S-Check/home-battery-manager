import { describe, expect, it } from 'vitest';
import { ID, MIN, world, type Options } from '../../test/set-world';

/**
 * 0.7.2: what is open before Live, in the plan service itself: whoever is in
 * Live stays in Live and gets one message, and the main connection counts
 * within the minute.
 */
type World = ReturnType<typeof world>;
const codes = (x: World): string[] => x.service.liveNeeds().map(n => n.code);
const steerSaid = (x: World): string[] =>
  x.said.filter(([kind]) => kind === 'steer').map(([, text]) => text);

/** `n` plan runs, one every five minutes, in a house that lives. */
async function runs(x: World, n: number, w?: (i: number) => number) {
  for (let i = 0; i < n; i++) {
    x.w.p1W = w ? w(i) : 200 + ((i * 37) % 90);
    x.w.now += 5 * MIN;
    await x.service.runOnce();
  }
}

describe('Live that was on already', () => {
  it('stays on, asks once, and forgets it when it is answered', async () => {
    const x = world({ mode: 'live', mains: null });
    await runs(x, 12);
    expect(x.settings.get('emsMode')).toBe('live');
    const told = steerSaid(x).filter(t => t.includes('hoofdaansluiting'));
    expect(told).toEqual([
      'Welke hoofdaansluiting heeft je huis? Kies hem bij Instellen, Meterkast. Tot dan rekent de app met 1 x 35 A, zoals hij al deed. Live blijft gewoon aan.',
    ]);
    expect(codes(x)).toEqual(['mains']);
    x.settings.set('emsMains', '3x25');
    await runs(x, 3);
    expect(codes(x)).toEqual([]);
    expect(steerSaid(x).filter(t => t.includes('hoofdaansluiting'))).toEqual(
      told
    );
  });

  it('nothing is open: no word about it', async () => {
    const x = world({ mode: 'live' });
    await runs(x, 6);
    expect(codes(x)).toEqual([]);
    expect(steerSaid(x).join(' ')).not.toMatch(/Meterkast|netmeting/);
  });

  it('in Schaduw nothing is told: Live asks when it is switched on', async () => {
    const x = world({ mode: 'shadow', mains: null });
    await runs(x, 6);
    expect(codes(x)).toEqual(['mains']);
    expect(x.said.join(' ')).not.toContain('hoofdaansluiting');
  });
});

describe('the battery’s circuit', () => {
  const shared = (plugs: string[]) => ({ shared: true, amps: 16, plugs });

  it('one ticked device that is there is enough, none is not', async () => {
    const x = world({ group: shared(['ems', 'removed']) });
    // Not looked yet: that says nothing.
    x.settings.set('emsGroup', shared(['removed']));
    expect(codes(x)).not.toContain('group_plugs');
    await runs(x, 3);
    expect(codes(x)).toEqual(['group_plugs']);
    x.settings.set('emsGroup', shared(['ems', 'removed']));
    expect(codes(x)).toEqual([]);
  });

  it('gone while Live is on: Live goes on, and no second message', async () => {
    const x = world({ mode: 'live', group: shared(['removed']) });
    await runs(x, 6);
    expect(x.settings.get('emsMode')).toBe('live');
    expect(steerSaid(x).join(' ')).not.toContain('aangevinkte apparaten');
  });
});

describe('the grid meter', () => {
  const still = (o: Options = {}, w = 0): World => {
    const x = world({ ...o });
    // Yesterday it stood still as well, as every day.
    const id = x.s
      .listSignals()
      .find(s => s.key === `${ID.p1}/measure_power`)!.id;
    const rows = x.s
      .readAggregatesFor('quarter', [id], 0, 4e9)
      .map(a => ({ ...a, mean: w, min: w, max: w, first: w, last: w }));
    x.s.writeAggregates('quarter', rows);
    return x;
  };

  it('always 0 W: Live cannot be switched on', async () => {
    const x = still();
    await runs(x, 3, () => 0);
    expect(x.service.status().lastError).toBeNull(); // there is a plan
    expect(codes(x)).toEqual(['grid']);
  });

  it('no value yet and then always the same: that is no movement', async () => {
    const x = still({}, 230);
    // Homey has no value for a moment (its app starts again, say); read as
    // 0 W the number after it was a movement.
    await runs(x, 2, () => null as unknown as number);
    await runs(x, 4, () => 230);
    expect(codes(x)).toEqual(['grid']);
  });

  it('a kettle: the meter moved, and nothing is open', async () => {
    const x = still();
    await runs(x, 3, i => (i === 1 ? 2100 : 0));
    x.w.now += MIN;
    expect(codes(x)).toEqual([]);
  });

  it('Live that is on stays on; one message', async () => {
    const x = still({ mode: 'live' });
    await runs(x, 8, () => 0);
    expect(x.settings.get('emsMode')).toBe('live');
    const said = steerSaid(x).filter(t => t.includes('netmeting'));
    expect(said).toHaveLength(1);
    expect(said[0]).toMatch(/stil op 0 W\..*Live blijft gewoon aan\.$/);
  });

  it('gives nothing now: Live waits, however much it moved before', async () => {
    const x = world();
    await runs(x, 3);
    expect(codes(x)).toEqual([]);
    x.w.p1Off = true;
    await runs(x, 2);
    expect(codes(x)).toEqual(['grid']);
    expect(x.service.liveNeeds()[0]!.text).toMatch(
      /^De netmeting werkt nu niet/
    );
    x.w.p1Off = false;
    await runs(x, 1);
    expect(codes(x)).toEqual([]);
  });

  it('stopped while Live was on: a fault, and not this question', async () => {
    const x = world({ mode: 'live' });
    await runs(x, 3);
    // As a meter that hangs: the same number for four hours.
    await runs(x, 48, () => 230);
    expect(codes(x)).toEqual(['grid']);
    expect(x.settings.get('emsMode')).toBe('live');
    expect(steerSaid(x).filter(t => t.includes('netmeting'))).toEqual([]);
  });
});

describe('the main connection counts within the minute', () => {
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
  async function charging(mains: unknown) {
    const timers: Array<{ fn: () => void; ms: number }> = [];
    const x = world({ mode: 'live', mains, timers });
    x.settings.set('emsSchedule', CHARGE);
    await runs(x, 2, () => 300);
    expect(x.w.a.tp).toBe(2400);
    return {
      x,
      /** The look of the next minute, with this at the grid meter. */
      minute: async (p1W: number) => {
        x.w.p1W = p1W;
        x.w.now += MIN;
        for (const t of timers.splice(0)) if (t.ms === MIN) t.fn();
        await new Promise(r => setTimeout(r, 20));
      },
    };
  }

  it('6 kW from the grid is fine at 35 A, and too much at 25 A', async () => {
    const a = await charging(null);
    await a.minute(6000);
    expect(a.x.w.a).toMatchObject({ mode: 'homey', tp: 2400 });
    const b = await charging('1x25');
    await b.minute(6000);
    expect(b.x.w.a.mode).toBe('self');
    expect(b.x.said.map(([, t]) => t).join(' ')).toContain(
      'de grens is 5,2 kW'
    );
  });

  it('three phases: with the sun of the roof, at a run and every minute', async () => {
    // 4 kW in the house on the phase of the battery, 5 kW of sun on another:
    // the meter gives 1.4 kW, and that phase would carry 28 A.
    const a = await charging('3x25');
    a.x.w.pvW = 5000;
    await a.minute(1437);
    expect(a.x.w.a.mode).toBe('self');
    expect(a.x.said.map(([, t]) => t).join(' ')).toContain(
      'Te veel stroom voor één fase'
    );
    const b = await charging('1x25');
    b.x.w.pvW = 5000;
    await b.minute(1437);
    expect(b.x.w.a).toMatchObject({ mode: 'homey', tp: 2400 });
    // An inverter that gives a number every quarter: a cloud is no overload.
    const d = await charging('3x25');
    Object.assign(d.x.w, { pvW: 5000, pvAgeMs: 10 * MIN });
    await d.minute(1437);
    expect(d.x.w.a).toMatchObject({ mode: 'homey', tp: 2400 });
    // A plan run charges as much as that phase can still take, by that number
    // too: there it only charges slower.
    for (const [mains, tp] of [
      ['3x25', 600],
      ['1x25', 2400],
    ] as const) {
      const c = world({ mode: 'live', mains });
      c.settings.set('emsSchedule', CHARGE);
      Object.assign(c.w, { pvW: 5000, pvAgeMs: 10 * MIN });
      await runs(c, 1, () => -1000);
      expect(c.w.a, mains).toMatchObject({ mode: 'homey', tp });
    }
    // A solar meter that hangs all night (Zonneplan did) is no sun.
    const night = world({ mode: 'live', mains: '3x25' });
    Object.assign(night.service, { darkFn: () => () => true });
    night.settings.set('emsSchedule', CHARGE);
    night.w.pvW = 5000;
    await runs(night, 1, () => 300);
    expect(night.w.a).toMatchObject({ mode: 'homey', tp: 2400 });
  });

  it('an answer given while it charges: at the next look', async () => {
    const a = await charging(null);
    await a.minute(6000);
    a.x.settings.set('emsMains', '3x25');
    await a.minute(6000);
    expect(a.x.w.a.mode).toBe('self');
    // And taken back again it is what it was.
    const c = await charging('3x25');
    c.x.settings.set('emsMains', null);
    await c.minute(6000);
    expect(c.x.w.a).toMatchObject({ mode: 'homey', tp: 2400 });
    // Of three phases nothing stays behind either.
    c.x.w.pvW = 5000;
    await c.minute(4000);
    expect(c.x.w.a).toMatchObject({ mode: 'homey', tp: 2400 });
  });
});
