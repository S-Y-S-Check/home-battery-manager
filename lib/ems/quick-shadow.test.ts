import { localTime } from './planner';
import { describe, expect, it } from 'vitest';
import { local, quickWorld, type QuickOptions } from '../../test/quick-world';
import { quickDo, quickView, type QuickAnswer, type QuickFacts } from './quick';
import { TILE_UNKNOWN } from './steer';
import type { Tonight } from './tonight';

/** The card "Direct regelen" on the real plan service, minute by minute. */
const good = (a: QuickAnswer) => {
  if (!a.ok) throw new Error(`${a.error}: ${a.why}`);
  return a;
};
const bad = (a: QuickAnswer) => {
  if (a.ok) throw new Error('went well');
  return a;
};
const stored = (a: ReturnType<typeof quickWorld>) =>
  a.x.settings.get('emsTonight') as Tonight | undefined;
/** Hold all night: the battery charges only for the button. */
const HOLD = { emsSchedule: { base: 'hold', blocks: [] } };
const start = async (o: QuickOptions = {}, set: object = HOLD) => {
  const a = quickWorld(o, { ...set });
  await a.minutes(6);
  return a;
};

describe('Laad vannacht on the plan service', () => {
  it('charges in the hours it says, ends as full as it says, and is over', async () => {
    const a = await start();
    const p = good(await a.press({ do: 'charge_preview' })).preview!;
    expect(stored(a)).toBeUndefined(); // looking changes nothing
    const { state } = good(await a.press({ do: 'charge' }));
    expect(state.tonight).toMatchObject({
      from: p.from,
      to: p.to,
      w: 2400,
      works: true,
      why: null,
      now: false,
    });
    expect(a.timers.some(t => t.ms === 1000)).toBe(true); // a run at once
    await a.minutes(7 * 60);
    // Charging from the first run in the block to the first one after it.
    const on = a.log.findIndex(l => l.endsWith('2400 W'));
    expect(a.log[on]!.slice(6, 11) >= p.from).toBe(true);
    expect(a.log[on]!.slice(6, 10)).toBe(p.from.slice(0, 4));
    const off = a.log.slice(on).find(l => l.endsWith(' 0 W'))!;
    expect(off.slice(6, 10)).toBe(p.to.slice(0, 4));
    expect(Math.abs(a.soc() - p.endSoc)).toBeLessThanOrEqual(3);
    expect(stored(a) ?? null).toBeNull(); // cleared once it was over
    expect(a.x.settings.get('emsMode')).toBe('live');
  }, 60_000);

  it('names a charge of the plan only when it is in the night', async () => {
    const day = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
    const plan = async (from: string, to: string) => {
      const block = { days: day, from, to, action: { kind: 'charge', w: 900 } };
      const a = await start(
        {},
        { emsSchedule: { base: 'hold', blocks: [block] } }
      );
      return good(await a.press({ do: 'charge_preview' })).preview!.plan;
    };
    expect(await plan('02:00', '03:00')).toMatchObject({
      from: '02:00',
      to: '03:00',
    });
    // 0.6.9: up to where the battery is full, not the hours after that.
    const { rows, to } = await (async () => {
      const block = {
        days: day,
        from: '22:00',
        to: '07:00',
        action: { kind: 'charge', w: 2400 },
      };
      const a = await start(
        { soc: 60 },
        { emsSchedule: { base: 'hold', blocks: [block] } }
      );
      const p = good(await a.press({ do: 'charge_preview' })).preview!.plan;
      return { rows: a.x.service.quickFacts().plan!.rows, to: p!.to };
    })();
    const full = rows.find(r => r.f === 1)!;
    expect(full.a).toBe('G2400');
    expect(to).toBe(localTime(full.t, 'Europe/Amsterdam').hm);
    expect(to < '05:00' || to > '22:00').toBe(true);
    // Within nine hours of the window, but by day.
    expect(await plan('09:00', '10:00')).toBeNull();
  }, 60_000);

  it('the charge at its end is that of the plan, once that counts with it', async () => {
    const a = await start({ soc: 20 });
    const { state } = good(await a.press({ do: 'charge' }));
    const mine = state.tonight!.endSoc;
    // The plan of before the press charges nothing in these hours, or with
    // the same power for another reason: not the end of this block.
    const t = stored(a)!;
    const before = a.x.service.quickFacts;
    a.x.service.quickFacts = () => {
      const f = before.call(a.x.service);
      const rows = f.plan!.rows.map(r => ({
        ...r,
        a: 'G2400' as never,
        soc: 55,
      }));
      return { ...f, plan: { ...f.plan!, rows } };
    };
    expect((await a.press({ do: 'state' })).state.tonight!.endSoc).toBe(mine);
    const { quickFacts } = a.x.service;
    a.x.service.quickFacts = () => ({ ...quickFacts(), planAt: t.atMs + 1 });
    expect((await a.press({ do: 'state' })).state.tonight!.endSoc).toBe(55);
  });

  it('goes before a block of the week, and names it', async () => {
    const a = await start(
      {},
      {
        emsSchedule: {
          base: 'hold',
          blocks: [
            {
              days: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'],
              from: '00:00',
              to: '08:00',
              action: { kind: 'strategy', strategy: 'hold' },
            },
          ],
        },
      }
    );
    const p = good(await a.press({ do: 'charge_preview' })).preview!;
    expect(p.over).toBe('blok 1 (00:00–08:00, bewaren)');
    const { state } = good(await a.press({ do: 'charge' }));
    expect(state.tonight!.over).toBe(p.over);
    await a.minutes(7 * 60);
    expect(a.log.some(l => l.endsWith('2400 W'))).toBe(true);
    expect(a.soc()).toBeGreaterThan(90);
  }, 60_000);

  it('two presses at the same moment set one block', async () => {
    const a = await start();
    const { nowReading } = a.x.service;
    a.x.service.nowReading = async () => {
      const r = await nowReading.call(a.x.service);
      a.x.w.now += 1000; // each reading takes its time
      return r;
    };
    const [p, q] = await Promise.all([
      a.press({ do: 'charge' }),
      a.press({ do: 'charge' }),
    ]);
    expect(good(p).state.tonight!.id).toBe(good(q).state.tonight!.id);
    const before = stored(a);
    a.x.w.now += 20 * 60_000;
    expect(good(await a.press({ do: 'charge' })).state.tonight!.id).toBe(
      before!.id
    );
    expect(stored(a)).toEqual(before);
  });

  it('Toch niet laden: only this block, also while it charges', async () => {
    const a = await start();
    const { state } = good(await a.press({ do: 'charge' }));
    const { id, startMs } = state.tonight!;
    expect(bad(await a.press({ do: 'charge_undo', id: 'x' })).error).toBe(
      'changed'
    );
    expect(bad(await a.press({ do: 'charge_undo' })).error).toBe('changed');
    expect(stored(a)!.id).toBe(id);
    await a.minutes(Math.round((startMs - a.x.w.now) / 60_000) + 12);
    expect(a.x.w.a.tp).toBe(2400);
    const after = good(await a.press({ do: 'charge_undo', id })).state;
    expect(after.tonight).toBeNull();
    expect(stored(a)).toBeUndefined();
    await a.x.service.runOnce();
    expect(a.x.w.a.tp).toBe(0);
    // Pressed twice: nothing more to undo, and no error.
    good(await a.press({ do: 'charge_undo', id }));
  }, 60_000);

  describe('goes on until the battery is really full', () => {
    /** Up to its last quarter, with a battery that is slow near full. */
    const near = async (takes: (soc: number) => number) => {
      const a = await start({ soc: 60 });
      a.state.takes = takes;
      const { state } = good(await a.press({ do: 'charge' }));
      const { id, endMs, to } = state.tonight!;
      expect(to < '06:00').toBe(true);
      await a.minutes(Math.round((endMs - a.x.w.now) / 60_000) - 10);
      expect(a.x.w.a.tp).toBe(2400);
      return { a, id, endMs, to };
    };
    const end = (a: ReturnType<typeof quickWorld>) =>
      a.log.findLast(l => l.endsWith(' 0 W'))?.slice(6, 11);

    it('per quarter, without a break in the order, until it is full', async () => {
      const { a, id, endMs, to } = await near(s => (s >= 96 ? 120 : 2400));
      const before = a.log.length;
      await a.minutes(20);
      expect(a.x.w.now).toBeGreaterThan(endMs);
      expect(a.log.length).toBe(before); // still the same order
      expect(stored(a)).toMatchObject({ id });
      expect(stored(a)!.block.to > to).toBe(true);
      const v = good(await a.press({ do: 'state' })).state.tonight!;
      expect(v).toMatchObject({ id, now: true, works: true });
      a.state.takes = null; // the pause is over
      await a.minutes(60);
      expect(Math.round(a.soc())).toBe(100);
      expect(stored(a) ?? null).toBeNull();
      expect(end(a)! > to && end(a)! < '07:00').toBe(true);
      expect(a.x.settings.get('emsMode')).toBe('live');
    }, 60_000);

    it('never after 07:00, also when it takes nothing at 97 %', async () => {
      const { a } = await near(s => (s >= 97 ? 0 : 2400));
      await a.minutes(5 * 60);
      expect(Math.round(a.soc())).toBe(97);
      expect(end(a)).toBe('07:01');
      expect(stored(a) ?? null).toBeNull();
      expect(a.x.settings.get('emsMode')).toBe('live');
    }, 60_000);

    it('Toch niet laden and Stop work in those quarters too', async () => {
      for (const body of [{ do: 'charge_undo' }, { do: 'stop' }]) {
        const { a, id } = await near(s => (s >= 96 ? 60 : 2400));
        await a.minutes(25);
        expect(a.x.w.a.tp).toBe(2400);
        good(await a.press({ ...body, id }));
        expect(stored(a) ?? null).toBeNull();
        await a.minutes(6);
        expect(a.x.w.a.mode === 'homey' ? a.x.w.a.tp : 0).toBe(0);
        expect(stored(a) ?? null).toBeNull(); // no run brings it back
      }
    }, 60_000);

    it('pressed in the middle of the run that adds the quarter: gone', async () => {
      const { a, id, endMs } = await near(s => (s >= 96 ? 60 : 2400));
      await a.minutes(Math.round((endMs - a.x.w.now) / 60_000) - 4);
      a.state.during = () => {
        void a.press({ do: 'charge_undo', id });
      };
      await a.minutes(8);
      expect(stored(a) ?? null).toBeNull();
      expect(a.x.w.a.tp).toBe(0);
    }, 60_000);

    it('no plan at its end: it goes on once there is one again', async () => {
      const { a, to } = await near(s => (s >= 96 ? 60 : 2400));
      a.state.noPrices = true;
      await a.minutes(20);
      expect(a.x.w.a.mode).toBe('self');
      const v = good(await a.press({ do: 'state' })).state.tonight!;
      expect(v).toMatchObject({ now: true, works: false });
      a.state.noPrices = false;
      await a.minutes(6);
      // Below 97 % the plan's own rise of the quarter is asked (`exec.ts`).
      expect(a.x.w.a.tp).toBeGreaterThan(500);
      expect(stored(a)!.block.to > to).toBe(true);
      a.state.takes = null;
      await a.minutes(55);
      expect(Math.round(a.soc())).toBe(100);
      expect(stored(a) ?? null).toBeNull();
      expect(end(a)! < '07:00').toBe(true);
    }, 60_000);

    it('after a restart over its end it goes on', async () => {
      const { a, to } = await near(s => (s >= 96 ? 60 : 2400));
      a.x.w.now += 16 * 60_000; // the app was off
      a.restart();
      await a.minutes(12);
      expect(stored(a)!.block.to > to).toBe(true);
      expect(a.x.w.a.tp).toBe(2400);
    }, 60_000);

    it('Live switched off at its end: it does not wait for Live', async () => {
      const { a } = await near(s => (s >= 96 ? 60 : 2400));
      a.x.settings.set('emsMode', 'shadow');
      await a.minutes(16);
      expect(stored(a) ?? null).toBeNull();
    }, 60_000);

    it('takes nothing below 90 % near its end: no quarter more', async () => {
      const a = await start({ soc: 60 });
      a.state.takes = () => 500;
      const { endMs } = good(await a.press({ do: 'charge' })).state.tonight!;
      await a.minutes(Math.round((endMs - a.x.w.now) / 60_000) - 8);
      expect(a.soc()).toBeLessThan(85);
      a.state.takes = () => 0;
      await a.minutes(12);
      expect(stored(a) ?? null).toBeNull();
      expect(a.x.w.a.tp).toBe(0);
      expect(a.x.settings.get('emsMode')).toBe('live');
      // One that takes little there does go on.
      const b = await start({ soc: 60 });
      b.state.takes = () => 500;
      const { to } = good(await b.press({ do: 'charge' })).state.tonight!;
      await b.minutes(Math.round((endMs - b.x.w.now) / 60_000) + 4);
      expect(stored(b)!.block.to > to).toBe(true);
    }, 60_000);

    it('0.7.8: … whatever its plug said before Homey lost it', async () => {
      const a = await start({ soc: 60 });
      a.state.cells = true;
      a.state.takes = () => 500;
      const { endMs } = good(await a.press({ do: 'charge' })).state.tonight!;
      await a.minutes(Math.round((endMs - a.x.w.now) / 60_000) - 8);
      a.state.plugAway = 537;
      a.state.takes = () => 0;
      await a.minutes(12);
      expect(stored(a) ?? null).toBeNull();
      expect(a.x.w.a.tp).toBe(0);
      expect(a.x.settings.get('emsMode')).toBe('live');
    }, 60_000);

    it('nor all night: then the guard ends Live, as before', async () => {
      const a = await start({ soc: 60 });
      a.state.takes = s => (s >= 80 ? 0 : 2400);
      const { endMs } = good(await a.press({ do: 'charge' })).state.tonight!;
      await a.minutes(Math.round((endMs - a.x.w.now) / 60_000) + 10);
      expect(a.x.settings.get('emsMode')).toBe('shadow');
      expect(stored(a) ?? null).toBeNull();
    }, 60_000);
  });

  it('starts from the real charge below the lower limit', async () => {
    const a = await start({ soc: 3 });
    const p = good(await a.press({ do: 'charge_preview' })).preview!;
    expect(p.startSoc).toBe(3);
    expect(p.kwh).toBeGreaterThan(7);
  });

  it('refuses when nothing would happen, in the language of Homey', async () => {
    for (const mode of ['shadow', 'off'] as const) {
      const a = await start();
      a.x.settings.set('emsMode', mode);
      for (const what of ['charge_preview', 'charge']) {
        const r = bad(await a.press({ do: what }));
        expect(r.error).toBe('mode');
        expect(r.why).toContain('zou nu niets doen');
      }
      expect(stored(a)).toBeUndefined();
    }
    const other = await start({ language: 'en' });
    other.x.settings.set('emsNoOther', false);
    (
      other.x.service as unknown as { lastOtherSwitch: boolean }
    ).lastOtherSwitch = true;
    const r = bad(await other.press({ do: 'charge' }));
    expect(r.error).toBe('lock');
    expect(r.why).toMatch(
      /^The app cannot steer the battery now\. The other control system is on/
    );

    const early = quickWorld({}, HOLD); // no plan yet
    expect(bad(await early.press({ do: 'charge' })).error).toBe('starting');
    // The card is there all the same: Live is on, so it can be stopped.
    expect((await early.press({ do: 'state' })).state.ready).toBe(true);
    early.x.settings.set('emsMode', 'shadow');
    expect((await early.press({ do: 'state' })).state.ready).toBe(false);

    const gone = await start();
    gone.state.away = true;
    expect(bad(await gone.press({ do: 'charge' })).error).toBe('battery');

    const old = await start();
    const { nowReading } = old.x.service;
    old.x.service.nowReading = async () => ({
      ...(await nowReading.call(old.x.service))!,
      batteryAway: { old: true, sinceMs: null, chargesW: null },
    });
    expect(bad(await old.press({ do: 'charge' })).error).toBe('battery');
    old.x.service.nowReading = async () => Promise.reject(new Error('503'));
    expect(bad(await old.press({ do: 'charge' })).error).toBe('battery');
    expect(stored(old)).toBeUndefined();
  }, 60_000);

  it('says it when the app stopped steering after the press', async () => {
    const a = await start();
    good(await a.press({ do: 'charge' }));
    a.state.away = true;
    let t = (await a.press({ do: 'state' })).state;
    expect(t).toMatchObject({ steers: false, away: true });
    expect(t.tonight).toMatchObject({ works: false, why: { code: 'away' } });
    a.state.away = false;
    a.x.settings.set('emsMode', 'shadow'); // the guard fell back
    t = (await a.press({ do: 'state' })).state;
    expect(t.tonight).toMatchObject({ works: false, why: { code: 'mode' } });
    // It is kept: Live again tonight, and it charges after all.
    a.x.settings.set('emsMode', 'live');
    expect((await a.press({ do: 'state' })).state.tonight!.works).toBe(true);
  });

  it('a power the app chose stays under the own limit for the grid', async () => {
    const shave = { emsShave: true, emsShaveW: 2500 };
    const a = await start({ houseW: 1200 }, { ...HOLD, ...shave });
    const s = good(await a.press({ do: 'charge' })).state.tonight!;
    await a.minutes(Math.round((s.startMs - a.x.w.now) / 60_000) + 12);
    expect(a.x.w.a.mode).toBe('homey');
    expect(a.x.w.a.tp).toBeGreaterThan(500);
    expect(a.x.w.a.tp).toBeLessThanOrEqual(1100); // 2500 − 200 − 1200
    // A power the user fixed in the week schedule: as before.
    const day = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
    const b = await start(
      { houseW: 1200 },
      {
        ...shave,
        emsSchedule: {
          base: 'hold',
          blocks: [
            {
              days: day,
              from: '01:00',
              to: '04:00',
              action: { kind: 'charge', w: 2400 },
            },
          ],
        },
      }
    );
    await b.minutes(60);
    expect(b.x.w.a.tp).toBe(2400);
  }, 60_000);

  it('no prices while it should charge: said once, and it goes on after', async () => {
    const a = await start();
    const s = good(await a.press({ do: 'charge' })).state.tonight!;
    await a.minutes(Math.round((s.startMs - a.x.w.now) / 60_000) - 8);
    a.state.noPrices = true;
    await a.minutes(75);
    const said = a.x.said.filter(([, text]) => text.includes('Laad vannacht'));
    expect(said).toHaveLength(1);
    expect(said[0]![0]).toBe('problem');
    expect(said[0]![1]).toContain('geen stroomprijzen');
    expect(a.x.w.a.tp).toBe(0);
    const t = (await a.press({ do: 'state' })).state.tonight!;
    expect(t).toMatchObject({ works: false, why: { code: 'plan' }, now: true });
    a.restart(); // the message is kept with the block
    await a.minutes(30);
    a.state.noPrices = false;
    await a.minutes(6);
    expect(a.x.w.a.tp).toBe(2400);
    expect(
      a.x.said.filter(([, text]) => text.includes('Laad vannacht'))
    ).toHaveLength(1);
  }, 60_000);

  it('an empty tile of the charge is not 0 %: refused', async () => {
    const a = await start({ soc: 94 });
    a.state.noSoc = true;
    a.x.w.now += 60_000; // not the reading of just now
    expect((await a.x.service.nowReading())!.socPct).toBeNull();
    for (const what of ['charge_preview', 'charge']) {
      const r = bad(await a.press({ do: what }));
      expect(r.error).toBe('soc_unknown');
    }
    expect(stored(a)).toBeUndefined();
  });

  it('counts with the limit of the battery device when that is lower', async () => {
    const a = await start({ soc: 20 });
    const wide = good(await a.press({ do: 'charge_preview' })).preview!;
    a.state.maxChargeW = 1200;
    const p = good(await a.press({ do: 'charge_preview' })).preview!;
    expect(wide.w).toBe(2400);
    expect(p.w).toBe(1200);
    expect(p.from < wide.from).toBe(true); // it needs longer
    a.state.maxChargeW = 5000; // the plan's own number stays the most
    expect(good(await a.press({ do: 'charge_preview' })).preview!.w).toBe(2400);
  });

  it('says beforehand that there is no plan now, and still lets it be set', async () => {
    const block = {
      days: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'],
      from: '02:00',
      to: '03:00',
      action: { kind: 'charge', w: 900 },
    };
    const a = await start(
      {},
      { emsSchedule: { base: 'hold', blocks: [block] } }
    );
    const before = good(await a.press({ do: 'charge_preview' })).preview!;
    expect(before.noPlan).toBe(null);
    expect(before.plan).toMatchObject({ from: '02:00', to: '03:00' });
    a.state.noPrices = true;
    await a.minutes(6);
    const p = good(await a.press({ do: 'charge_preview' })).preview!;
    expect(p.noPlan).toMatch(/^Er zijn nu geen stroomprijzen\./);
    // 0.7.0: nor what the plan of before charges: that is not carried out.
    expect(p.plan).toBeNull();
    const { state } = good(await a.press({ do: 'charge' }));
    expect(state.tonight).toMatchObject({
      works: false,
      why: { code: 'plan' },
    });
    // No path of a web address on the card.
    expect(state.tonight!.why!.text).not.toMatch(/prijzen:|no prices|app-API/);
  });

  it('"yes" to other hours than it finds now asks again', async () => {
    const a = await start();
    const p = good(await a.press({ do: 'charge_preview' })).preview!;
    const seen = { date: p.date, from: p.from, to: p.to };
    const r = bad(await a.press({ do: 'charge', ...seen, from: '00:15' }));
    expect(r.error).toBe('other_hours');
    expect(r.preview).toMatchObject(seen);
    expect(stored(a)).toBeUndefined();
    good(await a.press({ do: 'charge', ...seen }));
    expect(stored(a)!.block).toMatchObject(seen);
  });

  it('a second press a moment later, both still reading: one block', async () => {
    const a = await start();
    const { nowReading } = a.x.service;
    const open: Array<() => void> = [];
    a.x.service.nowReading = async () => {
      await new Promise<void>(go => open.push(go));
      return nowReading.call(a.x.service);
    };
    const p = a.press({ do: 'charge' });
    const q = a.press({ do: 'charge' });
    open[0]!();
    const first = good(await p).state.tonight!.id;
    a.x.w.now += 7; // another moment, so another id
    open[1]!();
    expect(good(await q).state.tonight!.id).toBe(first);
    expect(stored(a)!.id).toBe(first);
  });

  it('stopped while the battery was read: nothing is set', async () => {
    const a = await start();
    const { nowReading } = a.x.service;
    a.x.service.nowReading = async () => {
      const r = await nowReading.call(a.x.service);
      await a.press({ do: 'stop' });
      return r;
    };
    expect(bad(await a.press({ do: 'charge' })).error).toBe('mode');
    expect(stored(a)).toBeUndefined();
  });

  it('a value that is none changes nothing', async () => {
    const run = async (raw?: unknown) => {
      const a = await start({}, raw === undefined ? {} : { emsTonight: raw });
      await a.minutes(4 * 60);
      return [a.log, a.x.stored(), a.x.said];
    };
    const before = JSON.stringify(await run());
    for (const raw of [7, 'x', {}, { id: 'n', block: {} }]) {
      expect(JSON.stringify(await run(raw))).toBe(before);
    }
  }, 180_000); // 20 hours of plans: over a minute on a busy computer

  it('is in the reasons of the plan by the name of the button', async () => {
    const a = await start();
    good(await a.press({ do: 'charge' }));
    await a.x.service.runOnce();
    const { reasons, plan, last } = a.x.service.status();
    const i = plan!.blocks.findIndex(b => b.a === 'G2400');
    expect(reasons![i]).toMatch(/^Jij koos Laad vannacht: /);
    expect(last!.sch).toBeDefined();
  });
});

describe('Laad vannacht while a run reads the prices', () => {
  it('counts with the last ones until the new ones are in', async () => {
    const Q = 900_000;
    const a = quickWorld({}, HOLD);
    // The cheap hours are 01:00–04:00; tomorrow's prices come at 13:00.
    a.x.w.now = Date.parse('2026-12-05T10:00:30+01:00');
    let wait: Promise<void> | null = null;
    const energy = {
      getDynamicElectricityUserCosts: async () => ({
        mathExpression: '{{ [[price]] }}',
        type: 'tariff_and_tax_math_expression',
      }),
      getDynamicElectricityPrices: async (date: string) => {
        await wait;
        if (date !== '2026-12-05') throw new Error('NotFoundError');
        const from = Date.parse(`${date}T00:00:00+01:00`);
        return {
          zoneId: 'x',
          interval: 15,
          priceUnit: 'EUR',
          measureUnit: 'kWh',
          pricesPerInterval: Array.from({ length: 96 }, (_, i) => ({
            periodStart: new Date(from + i * Q).toISOString(),
            periodEnd: new Date(from + (i + 1) * Q).toISOString(),
            value: i >= 4 && i < 16 ? 0.02 : 0.15,
          })),
        };
      },
    };
    const { deps } = a.x.service as unknown as {
      deps: { energy?: () => unknown };
    };
    deps.energy = () => energy;
    await a.minutes(6);
    expect(a.x.service.status().lastError).toBeNull();
    const quiet = good(await a.press({ do: 'charge_preview' })).preview!;
    expect(quiet).toMatchObject({ prices: 'guessed' });
    // Full within the cheap hours, and the two quarters in hand.
    expect(quiet.from >= '01:00' && quiet.to <= '04:30').toBe(true);
    let open = (): void => undefined;
    wait = new Promise(go => (open = go));
    const run = a.x.service.runOnce();
    for (let i = 0; i < 5; i++) await new Promise(go => setImmediate(go));
    const busy = good(await a.press({ do: 'charge_preview' })).preview!;
    expect(busy).toEqual(quiet);
    open();
    await run;
    // Without an answer the kept ones of today still count; no new day.
    wait = Promise.reject(new Error('HTTP 503'));
    wait.catch(() => undefined);
    await a.x.service.runOnce();
    expect(a.x.service.status().prices!.days).toHaveLength(1);
    expect(a.x.service.status().routes!.price).toContain(
      'Power by the Hour' // it knows tomorrow, the kept ones do not
    );
  });
});

describe('Laad vannacht while the app cannot steer', () => {
  const inBlock = async (o: QuickOptions = {}, set: object = HOLD) => {
    const a = await start(o, set);
    const s = good(await a.press({ do: 'charge' })).state.tonight!;
    await a.minutes(Math.round((s.startMs - a.x.w.now) / 60_000) + 12);
    return { a, s };
  };
  const look = async (a: ReturnType<typeof quickWorld>) =>
    (await a.press({ do: 'state' })).state;
  const said = (a: ReturnType<typeof quickWorld>) =>
    a.x.said.map(([, text]) => text).filter(t => t.includes('Laad vannacht'));

  it('out of reach inside the block: it keeps charging, and so it is said', async () => {
    const { a } = await inBlock();
    expect(stored(a)!.begun).toBe(1);
    expect((await look(a)).tonight).toMatchObject({ works: true, begun: true });
    a.state.away = true;
    await a.minutes(5);
    expect((await look(a)).tonight).toMatchObject({
      works: false,
      still: true,
      why: { code: 'away' },
    });
  }, 60_000);

  it('started again without prices: the last order first, then not any more', async () => {
    const { a } = await inBlock();
    a.state.noPrices = true;
    a.restart();
    a.x.w.now += 90_000;
    // Before its first run: the card, to stop with, and what it does.
    let s = await look(a);
    expect(s).toMatchObject({ ready: true, steers: false, holds: true });
    expect(s.waits).toContain(
      'Tot dan volgt de accu nog zijn laatste opdracht'
    );
    await a.minutes(5);
    expect(a.x.w.a.tp).toBe(2400);
    s = await look(a);
    expect(s.waits).toMatch(/^Er zijn nu geen stroomprijzen\./);
    expect(s.waits).toContain(
      'Tot dan volgt de accu nog zijn laatste opdracht'
    );
    expect(s.tonight).toMatchObject({ works: false, still: true });
    await a.minutes(15); // it handed the battery back meanwhile
    expect(a.x.w.a.mode).not.toBe('homey');
    s = await look(a);
    expect(s.waits).toContain('Tot dan regelt de accu het zelf');
    expect(s.holds).toBe(false);
    expect(s.tonight).toMatchObject({ still: false, begun: true });
    expect(said(a)).toHaveLength(1);
    expect(said(a)[0]).toContain('Laad vannacht is onderbroken:');
    expect(said(a)[0]).toContain('De accu laadt zolang niet uit het net.');
    expect(said(a)[0]).toContain('gaat het laden verder');
  }, 60_000);

  it('the hand-back had no answer: it does not say that nothing charges', async () => {
    let dead = false;
    const { a } = await inBlock({
      apply: async (cmd, go) =>
        dead && cmd.kind === 'self' ? { ok: false, ms: 9000 } : go(),
    });
    dead = true;
    a.state.noPrices = true;
    await a.minutes(25);
    expect(a.x.w.a.tp).toBe(2400);
    expect((await look(a)).tonight).toMatchObject({ still: true });
    expect(said(a)).toHaveLength(1);
    expect(said(a)[0]).not.toMatch(/laadt (nu|zolang) niet/);
    expect(said(a)[0]).toContain('nog niet bevestigd');
  }, 60_000);

  it('says nothing when it is as good as full', async () => {
    const { a } = await inBlock({ soc: 88 });
    await a.minutes(20);
    expect(a.soc()).toBeGreaterThan(97);
    a.state.noPrices = true;
    await a.minutes(45);
    expect(said(a)).toEqual([]);
  }, 60_000);

  it('full hours ago says nothing about now: it is said', async () => {
    const week = { base: 'self', blocks: [] };
    const a = quickWorld({ soc: 100, houseW: 800 }, { emsSchedule: week });
    a.x.w.now = Date.parse('2026-12-05T19:00:30+01:00');
    await a.minutes(6);
    const s = good(await a.press({ do: 'charge' })).state.tonight!;
    expect(s.startMs - a.x.w.now).toBeGreaterThan(2 * 3_600_000);
    a.state.noPrices = true; // from now on, and the house empties it
    await a.minutes(Math.round((s.startMs - a.x.w.now) / 60_000) + 25);
    expect(a.soc()).toBeLessThan(80);
    expect(said(a)).toHaveLength(1);
    expect(said(a)[0]).toContain('Laad vannacht begint nog niet:');
  }, 60_000);

  it('hardly any prices left, on self-consumption: said too, and Live stays on', async () => {
    const a = await start({}, { emsSchedule: { base: 'self', blocks: [] } });
    const s = good(await a.press({ do: 'charge' })).state.tonight!;
    await a.minutes(Math.round((s.startMs - a.x.w.now) / 60_000) - 8);
    a.state.fewPrices = 4;
    await a.minutes(35);
    expect(a.x.settings.get('emsMode')).toBe('live');
    expect(said(a)).toHaveLength(1);
    expect(said(a)[0]).toContain('Laad vannacht begint nog niet:');
    // An empty plan is no good plan, and the app does not steer by it.
    const st = a.x.service.status();
    expect(st.plan!.safe).toBe(true);
    expect(a.x.w.now - st.lastOkAt!).toBeGreaterThan(35 * 60_000);
    expect(st.pricesShort).toBe(true);
    const v = await look(a);
    expect(v.steers).toBe(false);
    expect(v.waits).toMatch(/^Er zijn nu geen stroomprijzen\./);
    expect(v.tonight).toMatchObject({ works: false, why: { code: 'plan' } });
  }, 60_000);

  it('on Uit a block that is over is cleared as well', async () => {
    const a = await start();
    const s = good(await a.press({ do: 'charge' })).state.tonight!;
    a.x.settings.set('emsMode', 'off');
    a.x.w.now = s.endMs + 60_000;
    await a.x.service.runOnce();
    expect(stored(a) ?? null).toBeNull();
  });

  it('a setting that cannot be stored does not stop the plan', async () => {
    const a = await start();
    const s = good(await a.press({ do: 'charge' })).state.tonight!;
    const { set } = a.x.settings;
    a.x.settings.set = (k: string, v: unknown) => {
      if (k === 'emsTonight') throw new Error('full');
      return set.call(a.x.settings, k, v);
    };
    await a.minutes(Math.round((s.startMs - a.x.w.now) / 60_000) + 12);
    expect(a.x.service.status().lastError).toBeNull();
    expect(a.x.w.a.tp).toBe(2400);
  }, 60_000);
});

describe('no plan: the card does not claim that the app steers', () => {
  it('a night without prices: the reserve is not held, and that is said', async () => {
    const a = await start({ soc: 60, houseW: 700 }, {});
    good(await a.press({ do: 'reserve', pct: 50 }));
    await a.minutes(5);
    expect((await a.press({ do: 'state' })).state).toMatchObject({
      steers: true,
      holds: false,
    });
    a.state.noPrices = true;
    await a.minutes(4 * 60);
    expect(a.soc()).toBeLessThan(40);
    const { state } = await a.press({ do: 'state' });
    expect(state).toMatchObject({ mode: 'live', steers: false });
    expect(state.waits).toMatch(/^Er zijn nu geen stroomprijzen\./);
    expect(state.reserve).toMatchObject({ planned: false, reachMs: null });
    a.state.noPrices = false;
    await a.minutes(5);
    expect((await a.press({ do: 'state' })).state).toMatchObject({
      steers: true,
      waits: null,
    });
  }, 60_000);

  it('after "Toch niet laden" it tells until when the plan itself charges', async () => {
    const week = {
      base: 'hold',
      blocks: [
        {
          days: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'],
          from: '00:00',
          to: '06:00',
          action: { kind: 'charge', w: 1000 },
        },
      ],
    };
    const a = await start({}, { emsSchedule: week });
    const { state } = await a.press({ do: 'state' });
    // 0.6.9: the block lasts until 06:00, but the battery is full at 05:30.
    expect(state.charging).toEqual({
      to: '05:30',
      planMs: a.x.service.quickFacts().planAt,
    });
    a.x.settings.set('emsMode', 'shadow');
    expect((await a.press({ do: 'state' })).state.charging).toBeNull();
    const b = await start();
    expect((await b.press({ do: 'state' })).state.charging).toBeNull();
  });
});

describe('Stop de app', () => {
  /** Charging for the button, with a run that begins now. */
  const charging = async (o: QuickOptions = {}) => {
    const a = await start(o);
    const s = good(await a.press({ do: 'charge' })).state.tonight!;
    return { a, s };
  };

  it('hands the battery back at the next run, and cancels the charging', async () => {
    const { a, s } = await charging();
    await a.minutes(Math.round((s.startMs - a.x.w.now) / 60_000) + 12);
    expect(a.x.w.a.tp).toBe(2400);
    const st = good(await a.press({ do: 'stop' })).state;
    expect(st).toMatchObject({
      mode: 'shadow',
      steers: false,
      pending: true,
      tonight: null,
    });
    // At once, not only after the next run (the page reads it).
    expect(a.x.service.status().steer!.mode).toBe('shadow');
    await a.x.service.runOnce();
    expect(a.x.w.a.writes.at(-1)).toEqual({ kind: 'self', mode: 'self' });
    expect((await a.press({ do: 'state' })).state.pending).toBe(false);
    expect(a.x.service.status().steer!.pending).toBeUndefined();
    const n = a.x.w.a.writes.length;
    good(await a.press({ do: 'stop' })); // twice: nothing more
    await a.x.service.runOnce();
    expect(a.x.w.a.writes).toHaveLength(n);
  }, 60_000);

  it('pressed during a run: that run sends no charge any more', async () => {
    // A charge of the week schedule: it stays in the plan after the stop.
    const a = await start(
      {},
      {
        emsSchedule: {
          base: 'hold',
          blocks: [
            {
              days: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'],
              from: '01:00',
              to: '04:00',
              action: { kind: 'charge', w: 2400 },
            },
          ],
        },
      }
    );
    await a.minutes(28);
    expect(local(a.x.w.now)).toBe('12-05 00:59');
    expect(a.x.w.a.tp).toBe(0);
    a.x.w.now += 2.5 * 60_000;
    const n = a.x.w.a.writes.length;
    const pressed: Array<Promise<QuickAnswer>> = [];
    a.state.during = () => void pressed.push(a.press({ do: 'stop' }));
    await a.x.service.runOnce();
    expect(good((await pressed[0])!).state.mode).toBe('shadow');
    // One write only: back to self-consumption, in that same run.
    expect(a.x.w.a.writes.slice(n)).toEqual([{ kind: 'self', mode: 'self' }]);
    const { state } = await a.press({ do: 'state' });
    expect(state).toMatchObject({ pending: false, steers: false });
    await a.x.service.runOnce();
    expect(a.x.w.a.writes).toHaveLength(n + 1);
  }, 60_000);

  it('pressed while the charge command waits for its answer: back right after it', async () => {
    let hold: (() => void) | null = null;
    const { a, s } = await charging({
      apply: async (cmd, go) => {
        if (cmd.kind === 'power' && cmd.watts > 0) {
          await new Promise<void>(resolve => (hold = resolve));
        }
        return go();
      },
    });
    await a.minutes(Math.round((s.startMs - a.x.w.now) / 60_000) - 1);
    a.x.w.now = s.startMs + 90_000;
    const run = a.x.service.runOnce();
    while (hold === null) await new Promise(r => setImmediate(r));
    good(await a.press({ do: 'stop' }));
    expect(good(await a.press({ do: 'state' })).state.pending).toBe(true);
    (hold as () => void)();
    await run;
    expect(a.x.w.a.writes.slice(-2)).toEqual([
      { kind: 'power', watts: 2400 },
      { kind: 'self', mode: 'self' },
    ]);
  }, 60_000);

  it('the battery is away: says so, and hands back once it is there', async () => {
    const { a, s } = await charging();
    await a.minutes(Math.round((s.startMs - a.x.w.now) / 60_000) + 12);
    a.state.away = true;
    good(await a.press({ do: 'stop' }));
    await a.x.service.runOnce();
    let st = (await a.press({ do: 'state' })).state;
    expect(st).toMatchObject({ pending: true, away: true, mode: 'shadow' });
    expect(a.x.service.status().steer!.pending).toBe(true);
    a.state.away = false;
    await a.minutes(5);
    expect(a.x.w.a.writes.at(-1)).toEqual({ kind: 'self', mode: 'self' });
    st = (await a.press({ do: 'state' })).state;
    expect(st.pending).toBe(false);
  }, 60_000);

  it('has stopped once the mode is saved, also when the block stays', async () => {
    const { a } = await charging();
    const d = a.deps();
    d.settings.unset = () => {
      throw new Error('full');
    };
    const r = good(await quickDo(d, { do: 'stop' }));
    expect(r.state).toMatchObject({ mode: 'shadow', steers: false });
    expect(r.state.tonight).toMatchObject({ works: false });
    // On Uit there was nothing else to save: then it is an error.
    a.x.settings.set('emsMode', 'off');
    expect(bad(await quickDo(d, { do: 'stop' })).error).toBe('not_kept');
  });

  it('0.7.0: is remembered, for the way back to Live later on', async () => {
    const a = await start();
    const state = async () => good(await a.press({ do: 'state' })).state;
    expect((await state()).stopped).toBe(false);
    // Not Live: there was nothing to stop.
    a.x.settings.set('emsMode', 'shadow');
    expect(good(await a.press({ do: 'stop' })).state.stopped).toBe(false);
    a.x.settings.set('emsMode', 'live');
    expect(good(await a.press({ do: 'stop' })).state.stopped).toBe(true);
    a.restart();
    await a.minutes(6);
    expect((await state()).stopped).toBe(true);
    a.x.settings.set('emsMode', 'off');
    expect((await state()).stopped).toBe(true);
    // Only told: nothing steers by it.
    expect(a.x.w.a.writes.at(-1)).toEqual({ kind: 'self', mode: 'self' });
    a.x.settings.set('emsMode', 'live');
    expect((await state()).stopped).toBe(false);
  }, 60_000);

  it('0.7.0: has stopped also when that cannot be kept', async () => {
    const a = await start();
    const d = a.deps();
    const set = d.settings.set;
    d.settings.set = (k, v) => {
      if (k === 'emsStopped') throw new Error('full');
      set(k, v);
    };
    const { state } = good(await quickDo(d, { do: 'stop' }));
    expect(state).toMatchObject({ mode: 'shadow', steers: false });
  });

  it('leaves Off as it is, and forgets a block that waits there', async () => {
    const { a } = await charging();
    a.x.settings.set('emsMode', 'off');
    const { state } = good(await a.press({ do: 'stop' }));
    expect(state).toMatchObject({ mode: 'off', tonight: null });
    expect(stored(a)).toBeUndefined();
  });
});

describe('Bewaar stroom voor uitval', () => {
  it('counts in the next plan, and goes back', async () => {
    const a = await start({}, {});
    const st = good(await a.press({ do: 'reserve', pct: 80 })).state;
    expect(st.reserve).toMatchObject({ pct: 80, was: 30, capKwh: 7.2 });
    expect(a.x.settings.get('planSettings')).toEqual({ reservePct: 80 });
    expect(a.timers.some(t => t.ms === 1000)).toBe(true);
    await a.x.service.runOnce();
    expect(a.x.service.status().last!.res).toBe(80);
    // The button of an older card names another number.
    expect(bad(await a.press({ do: 'reserve_undo', was: 20 })).error).toBe(
      'changed'
    );
    expect(bad(await a.press({ do: 'reserve_undo' })).error).toBe('changed');
    expect(a.x.settings.get('planSettings')).toEqual({ reservePct: 80 });
    const back = good(await a.press({ do: 'reserve_undo', was: 30 })).state;
    expect(back.reserve).toMatchObject({ pct: 30, was: null });
    expect(a.x.settings.has('planSettings')).toBe(false);
    expect(a.x.settings.has('emsReserve')).toBe(false);
    expect(bad(await a.press({ do: 'reserve_undo', was: 30 })).error).toBe(
      'changed'
    );
  });

  it('tells what is in the battery, and when the plan has the reserve in it', async () => {
    const a = await start({ soc: 20 }, {});
    const st = good(await a.press({ do: 'reserve', pct: 80 })).state;
    // The plan is still the one from before the press.
    expect(st.reserve).toMatchObject({ planned: false, reachMs: null });
    await a.minutes(5);
    const r = (await a.press({ do: 'state' })).state.reserve;
    expect(r.planned).toBe(true);
    const { rows } = a.x.service.status().plan!;
    const row = rows.find(x => x.soc >= 79.5)!;
    expect(r.reachMs).toBe(row.t + 900_000);
    expect(r.soc).toBe(a.x.service.status().plan!.inp.soc);
  });

  it('may be saved in Schaduw and Off too, and refuses nonsense', async () => {
    const a = await start({}, { emsMode: 'shadow' });
    expect(good(await a.press({ do: 'reserve', pct: 50 })).state).toMatchObject(
      { steers: false, reserve: { pct: 50 } }
    );
    for (const pct of [-5, 101, 12.5, '50', null, undefined]) {
      expect(bad(await a.press({ do: 'reserve', pct })).error).toBe('invalid');
    }
    expect(a.x.settings.get('planSettings')).toEqual({ reservePct: 50 });
  });

  it('says with which strategy it does not count, also for the block of now', async () => {
    const look = async (schedule: object) =>
      (
        await (
          await start({}, { emsSchedule: schedule })
        ).press({ do: 'state' })
      ).state.reserve;
    expect(await look({ base: 'self', blocks: [] })).toMatchObject({
      base: 'self',
      baseDoes: 'ignored',
      blockDoes: null,
    });
    expect(await look({ base: 'no_grid_charge', blocks: [] })).toMatchObject({
      baseDoes: 'holds',
    });
    expect(
      await look({
        base: 'ems',
        blocks: [
          {
            days: ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'],
            from: '00:00',
            to: '06:00',
            action: { kind: 'strategy', strategy: 'self_charge' },
          },
        ],
      })
    ).toMatchObject({ baseDoes: null, blockDoes: 'ignored' });
  });
});

describe('what comes in', () => {
  it('an unknown question is refused in words and changes nothing', async () => {
    const a = await start();
    const before = JSON.stringify([...a.x.settings]);
    for (const body of [null, undefined, 7, 'stop', [], {}, { do: 'live' }]) {
      const r = bad(await a.press(body));
      expect(r.error).toBe('invalid');
      expect(r.why).not.toBe('');
    }
    expect(JSON.stringify([...a.x.settings])).toBe(before);
    expect(local(a.x.w.now)).toBe('12-05 00:31');
  });
});

// 0.7.2: what it does is known only once it confirmed an order.
describe('a battery that was just added: nothing is said that is not known', () => {
  const waits = (facts: Partial<QuickFacts>, lang: 'nl' | 'en' = 'nl') =>
    quickView({
      settings: { get: k => (k === 'emsMode' ? 'live' : null), set: () => {} },
      host: {
        quickFacts: () => ({
          plan: null,
          planAt: null,
          lastError: 'x',
          errorCode: 'profile_wait',
          prices: null,
          capKwh: 7.2,
          minSocPct: 10,
          maxSocPct: 100,
          etaC: 0.91,
          chargeW: 2400,
          room: null,
          lock: { ok: true, reasons: [] },
          active: false,
          due: false,
          away: false,
          unknown: true,
          heldW: null,
          groupMayAct: false,
          groupShared: false,
          ...facts,
        }),
        nowReading: async () => null,
        kick: () => undefined,
      },
      zone: 'Europe/Amsterdam',
      lang,
      now: () => Date.parse('2026-12-05T15:00:00Z'),
    }).waits;

  it('no plan yet: not "de accu regelt zelf"', () => {
    expect(waits({})).toMatch(/Tot dan blijft de accu doen wat hij nu doet\.$/);
    expect(waits({}, 'en')).toMatch(/goes on with what it does now\.$/);
    expect(waits({ unknown: false })).toMatch(
      /Tot dan regelt de accu het zelf\.$/
    );
  });

  it('the plan service tells it, and that it is there', async () => {
    const a = await start({}, { emsMode: 'shadow', ...HOLD });
    const seen = () => {
      const { unknown, away, lock } = a.x.service.quickFacts();
      return { unknown, away, lock: lock.ok };
    };
    expect(seen()).toEqual({ unknown: false, away: false, lock: true });
    a.x.w.a.mode = TILE_UNKNOWN;
    expect(seen()).toEqual({ unknown: true, away: false, lock: true });
  });

  it('"niet verbonden" is about a battery that is in Homey', () => {
    const none = {
      errorCode: 'no_battery',
      away: true,
      unknown: false,
    } as const;
    expect(waits(none)).toMatch(/^De app vindt geen accu in Homey/);
    expect(waits({ away: true, unknown: false })).toBe(
      'De accu is nu niet verbonden.'
    );
  });
});
