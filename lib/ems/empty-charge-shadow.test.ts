import { describe, expect, it } from 'vitest';
import { local, quickWorld, type QuickOptions } from '../../test/quick-world';
import { ID } from '../../test/set-world';
import type { DeviceSnapshot } from '../webapi/devices';
import { readEmptyBlock } from './empty-charge';

/**
 * A little for an empty battery, on the real plan service (0.6.9; 0.7.1:
 * within a day, no longer after two).
 */
const MIN = 60_000;
const HOUR = 60 * MIN;
type W = ReturnType<typeof quickWorld>;
const META = 'battery.watch';
const block = (a: W) => readEmptyBlock(a.x.settings.get('emsEmptyBlock'));
/** Self-consumption: nothing of the plan charges the battery. */
const SELF = { emsSchedule: { base: 'self', blocks: [] } };

/** Empty since `hours`, and one plan run later. */
async function start(
  hours: number,
  set: Record<string, unknown> = {},
  o: QuickOptions = {},
  soc = 10
) {
  const a = quickWorld({ soc, houseW: 330, ...o }, { ...SELF, ...set });
  await a.minutes(6);
  const now = a.x.w.now;
  a.x.s.setMeta(META, JSON.stringify(since(now, hours)));
  await a.minutes(5);
  return a;
}
/** What is kept of a battery that is empty for so long. */
const since = (now: number, hours: number) => ({
  at: now - MIN,
  empty: now - hours * HOUR,
  drained: now - hours * HOUR,
});
const said = (a: W): string[] => a.x.said.map(m => m[1] as string);
const watch = (a: W) => JSON.parse(a.x.s.getMeta(META) ?? '{}');

/** As if so many hours went by, and one plan run later. */
async function shift(a: W, hours: number) {
  const { now } = a.x.w;
  const w = watch(a);
  const back = Object.fromEntries(
    ['empty', 'drained', 'topped', 'told']
      .filter(k => k in w)
      .map(k => [k, w[k] - hours * HOUR])
  );
  a.x.s.setMeta(META, JSON.stringify({ ...w, ...back, at: now - MIN }));
  await a.minutes(5);
}

describe('an empty battery on the plan service', () => {
  it('12 hours empty: one charge of about half a kWh, over before the 24 are', async () => {
    const a = await start(12);
    const b = block(a)!;
    expect(b).toMatchObject({ w: 1200, soc0: 10, was: 10 });
    const told = a.x.said.filter(m => /beetje bij/.test(m[1] as string));
    // A message about the steering, no longer one about a fault.
    expect(told.map(m => m[0])).toEqual(['steer']);
    expect(told[0]![1]).toContain('Uitzetten kan op tab Sturing');
    expect(said(a).filter(t => /ondergrens/.test(t))).toHaveLength(0);
    const { fromMs, toMs } = a.x.service.status().steer!.emptyCharge!;
    expect(toMs).toBeLessThanOrEqual(watch(a).drained + 24 * HOUR);
    await a.minutes(5);
    // The plan holds it, with the reason.
    const st = a.x.service.status();
    const k = st.plan!.blocks.findIndex(x => x.a === 'G1200');
    expect(st.reasons![k]).toContain(
      'De accu is al meer dan 12 uur (bijna) leeg en laadt daarom een beetje bij'
    );
    const n = a.log.length;
    await a.minutes(Math.ceil((fromMs - a.x.w.now) / MIN) + 45);
    const on = a.log.slice(n).filter(l => l.endsWith(' W'));
    // The first run in it.
    expect(on[0]!.slice(0, 10)).toBe(local(fromMs).slice(0, 10));
    expect(on[0]).toContain('1200 W');
    expect(block(a)).toBeNull();
    // 0.6 kWh from the grid: ± 0.55 in the cells, 7.6 %.
    expect(a.log.slice(n).at(-1)).toContain('self');
    expect(watch(a).topped).toBeGreaterThan(fromMs);
    expect(a.x.settings.get('emsMode')).toBe('live');
    // The house used it: empty again, and nothing new for the time being.
    const many = said(a).length;
    await a.minutes(5 * 60);
    expect(a.soc()).toBeLessThanOrEqual(10.01);
    expect(watch(a).drained).toBeGreaterThan(watch(a).topped);
    expect(block(a)).toBeNull();
    expect(
      said(a).filter((_t, i) => i >= many && /beetje bij/.test(_t))
    ).toEqual([]);
  }, 120_000);

  it('never two within 20 hours; the message is short the second time', async () => {
    const a = await start(12);
    const from = a.x.service.status().steer!.emptyCharge!.fromMs;
    await a.minutes(Math.ceil((from - a.x.w.now) / MIN) + 45);
    await a.minutes(120);
    expect(a.soc()).toBeLessThanOrEqual(10.01);
    await shift(a, 15);
    expect(block(a)).toBeNull(); // empty for 15 hours, 17 after the last one
    await shift(a, 4);
    const b = block(a)!;
    expect(b).not.toBeNull();
    const span = a.x.service.status().steer!.emptyCharge!;
    expect(span.toMs).toBeLessThanOrEqual(watch(a).drained + 24 * HOUR);
    const told = said(a).filter(t => /beetje bij/.test(t));
    expect(told).toHaveLength(2);
    expect(told[1]).toContain('weer een beetje bij');
    expect(told[1]).not.toContain('Uitzetten');
  }, 120_000);

  it('one that brought little lasts not as long: the next one is sooner', async () => {
    const a = await start(12);
    a.state.takes = () => 340; // the cold, or other devices on its group
    const from = a.x.service.status().steer!.emptyCharge!.fromMs;
    await a.minutes(Math.ceil((from - a.x.w.now) / MIN) + 45);
    const { topped, brought } = watch(a);
    expect(topped).toBeGreaterThan(from);
    expect(brought).toBeGreaterThan(110);
    expect(brought).toBeLessThan(180);
    const lasts = (brought / 15) * HOUR; // 8 to 12 hours, no 20
    const gone = a.x.w.now - topped;
    await shift(a, (lasts - gone) / HOUR - 0.5);
    expect(block(a)).toBeNull();
    await shift(a, 0.5);
    expect(block(a)).not.toBeNull();
    // The usual one lasts longer than the 20 hours.
    const b = await start(12);
    const to = b.x.service.status().steer!.emptyCharge!.fromMs;
    await b.minutes(Math.ceil((to - b.x.w.now) / MIN) + 45);
    expect(watch(b).brought).toBeGreaterThan(400);
  }, 120_000);

  it('a battery that keeps it: no word about its meter, and in time the next', async () => {
    // 21-11-2026: at 17 % the S2400 gave the house nothing, at 33 % it did.
    const a = await start(12, {}, { houseW: 900 });
    a.state.keeps = 33;
    const from = a.x.service.status().steer!.emptyCharge!.fromMs;
    await a.minutes(Math.ceil((from - a.x.w.now) / MIN) + 45);
    expect(a.log.at(-1)).toContain('self');
    await a.minutes(4 * 60);
    expect(a.soc()).toBeGreaterThan(17);
    expect(said(a).filter(t => /P1/.test(t))).toEqual([]);
    expect(watch(a)).toMatchObject({ up: 1 });
    // Nothing is written while nothing changes.
    const meta = a.x.s.getMeta(META);
    await a.minutes(30);
    expect(a.x.s.getMeta(META)).toBe(meta);
    // 38 hours at 15 W, and then 12 hours more.
    const w = watch(a);
    const { now } = a.x.w;
    const at = async (hours: number) => {
      const drained = now - hours * HOUR;
      a.x.s.setMeta(
        META,
        JSON.stringify({ ...w, drained, topped: drained + 14 * HOUR })
      );
      await a.minutes(5);
      return block(a);
    };
    expect(await at(49)).toBeNull();
    expect(await at(51)).not.toBeNull();
    expect(said(a).at(-1)).toMatch(/kreeg .* een beetje lading en is daarna/);
  }, 120_000);

  it('nor before any small charge, unless its own control is off', async () => {
    // A bit of sun to 13 %, and it gives nothing to a house that asks 900 W.
    const p1 = /slimme meter/;
    const run = async (off: boolean) => {
      const a = quickWorld({ soc: 10, houseW: 900 }, SELF);
      a.state.keeps = 33;
      await a.minutes(6);
      a.state.shows = () => 13;
      const d = (a.x.service as unknown as { deps: Record<string, unknown> })
        .deps as { batteries: () => object[] };
      const real = d.batteries;
      d.batteries = () => real().map(b => ({ ...b, controlOff: () => off }));
      await a.minutes(60);
      return said(a).filter(t => p1.test(t) || /eigen regeling/.test(t));
    };
    expect(await run(false)).toEqual([]);
    expect((await run(true)).length).toBeGreaterThan(0);
  }, 60_000);

  it('even with a strategy that otherwise takes nothing from the grid', async () => {
    for (const base of ['self', 'hold', 'no_grid_charge']) {
      const a = await start(12, { emsSchedule: { base, blocks: [] } });
      const span = a.x.service.status().steer!.emptyCharge;
      expect(span, base).toBeDefined();
      const n = a.log.length;
      await a.minutes(Math.ceil((span!.fromMs - a.x.w.now) / MIN) + 10);
      expect(a.log.slice(n).join(), base).toContain('1200 W');
    }
  }, 120_000);

  it('stays under the user’s own limit for the grid', async () => {
    // 1500 W, 200 W in hand, and a house of 330 W.
    const a = await start(14, { emsShave: true, emsShaveW: 1500 });
    const { fromMs, toMs } = a.x.service.status().steer!.emptyCharge!;
    expect(toMs - fromMs).toBe(45 * MIN); // slower, so longer
    const n = a.log.length;
    await a.minutes(Math.ceil((toMs - a.x.w.now) / MIN) + 10);
    const asked = a.log.slice(n).flatMap(l => {
      const m = / (\d+) W$/.exec(l);
      return m === null ? [] : [Number(m[1])];
    });
    expect(Math.max(...asked)).toBeGreaterThan(700);
    expect(Math.max(...asked)).toBeLessThanOrEqual(1500 - 200 - 330);
    expect(watch(a).topped).toBeGreaterThan(fromMs);
  }, 120_000);

  it('the app could not ask it: again after two hours, without a word', async () => {
    const a = await start(14);
    const { fromMs, toMs } = a.x.service.status().steer!.emptyCharge!;
    await a.minutes(Math.ceil((fromMs - a.x.w.now) / MIN) - 8);
    a.state.away = true; // out of reach in that half hour
    await a.minutes(Math.ceil((toMs - a.x.w.now) / MIN) + 6);
    expect(a.log.filter(l => l.endsWith('1200 W'))).toEqual([]);
    a.state.away = false;
    await a.minutes(10);
    expect(block(a)).toBeNull();
    const { missed, drained } = watch(a);
    expect(missed).toBeGreaterThan(toMs);
    expect(drained).toBeLessThan(fromMs - 14 * HOUR);
    const told = () => said(a).filter(t => /beetje bij/.test(t));
    expect(told()).toHaveLength(1);
    await a.minutes(100);
    expect(block(a)).toBeNull();
    for (let i = 0; i < 6 && block(a) === null; i++) await a.minutes(5);
    const { emptyCharge } = a.x.service.status().steer!;
    expect(emptyCharge!.fromMs - missed).toBeGreaterThan(2 * HOUR);
    await a.minutes(Math.ceil((emptyCharge!.toMs - a.x.w.now) / MIN) + 10);
    expect(a.log.filter(l => l.endsWith('1200 W'))).toHaveLength(1);
    expect(watch(a).topped).toBeGreaterThan(emptyCharge!.fromMs);
    expect(watch(a).missed).toBeUndefined();
    expect(told()).toHaveLength(1);
  }, 120_000);

  it('chooses by the guess of the plan where no price is known', async () => {
    const at = async (cheap: number) => {
      const a = quickWorld({ soc: 10, houseW: 330 }, { ...SELF });
      a.state.fewPrices = 12;
      const from = Math.floor(a.x.w.now / 900_000) * 900_000;
      (a.x.service as unknown as { guessViews: () => unknown }).guessViews =
        () => [
          {
            start: from,
            q: Array.from({ length: 96 }, (_, i) =>
              i >= cheap && i < cheap + 2 ? 0.01 : 0.9
            ),
          },
        ];
      await a.minutes(6);
      const { now } = a.x.w;
      a.x.s.setMeta(META, JSON.stringify(since(now, 12)));
      await a.minutes(5);
      const { emptyCharge } = a.x.service.status().steer!;
      return (emptyCharge!.fromMs - from) / 900_000;
    };
    expect(await at(30)).toBe(30);
    expect(await at(40)).toBe(40);
  }, 60_000);

  it('not at 11 hours, not in Shadow, not when switched off', async () => {
    expect(block(await start(11))).toBeNull();
    const off = await start(20, { emsEmptyCharge: false });
    expect(block(off)).toBeNull();
    const shadow = await start(20, {}, { mode: 'shadow' });
    expect(block(shadow)).toBeNull();
    expect(shadow.x.w.a.writes).toEqual([]);
  }, 60_000);

  it('not while the week schedule charges in time', async () => {
    const days = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
    const action = { kind: 'charge', w: 900 };
    const blocks = [{ days, from: '03:00', to: '04:00', action }];
    const week = { emsSchedule: { base: 'self', blocks } };
    // It is 00:36: that is 2.5 hours away.
    const inTime = await start(21, week);
    expect(block(inTime)).toBeNull();
    expect(said(inTime).filter(t => /leeg/.test(t))).toEqual([]);
    // Too late: the small charge comes first.
    const late = await start(40, week);
    expect(block(late)).not.toBeNull();
    expect(late.x.service.status().steer!.emptyWait).toBeUndefined();
    expect(said(late).filter(t => /beetje bij/.test(t))[0]).toContain(
      'en het laden uit het plan laat te lang op zich wachten. Daarom'
    );
  }, 60_000);

  it('not of a battery with a lower limit of 20 %', async () => {
    const a = quickWorld({ soc: 20, houseW: 330 }, SELF);
    a.state.minSoc = 20;
    await a.minutes(6);
    const { at, empty } = since(a.x.w.now, 50);
    a.x.s.setMeta(META, JSON.stringify({ at, empty })); // as 0.7.0 kept it
    await a.minutes(10);
    expect(watch(a).empty).toBe(empty);
    expect(watch(a).drained).toBeUndefined();
    expect(block(a)).toBeNull();
  }, 60_000);

  it('the end of its own charge below 8 % is not the protection of the battery', async () => {
    const own = /beveiliging/;
    const a = await start(14, {}, { capKwh: 20 }, 4);
    const from = a.x.service.status().steer!.emptyCharge!.fromMs;
    await a.minutes(Math.ceil((from - a.x.w.now) / MIN) + 60);
    expect(a.log.some(l => l.endsWith('1200 W'))).toBe(true);
    expect(block(a)).toBeNull();
    expect(a.soc()).toBeLessThan(8);
    expect(said(a).filter(t => own.test(t))).toEqual([]);
    // Stopped while it charges.
    const b = await start(14, {}, { capKwh: 20 }, 4);
    await b.minutes(Math.ceil((from - b.x.w.now) / MIN) + 14);
    expect(b.x.w.a.tp).toBe(1200);
    expect((await b.press({ do: 'stop' })).ok).toBe(true);
    await b.x.service.runOnce(); // its plug still shows the charge
    await b.minutes(20);
    expect(said(b).filter(t => own.test(t))).toEqual([]);
    expect(b.x.service.status().steer!.protect).toBeNull();
  }, 120_000);

  it('one that is set is not set again when the plan does not reach it', async () => {
    const a = quickWorld({ soc: 10, houseW: 330 }, { ...SELF });
    a.state.fewPrices = 12; // three hours
    const from = Math.floor(a.x.w.now / 900_000) * 900_000;
    (a.x.service as unknown as { guessViews: () => unknown }).guessViews =
      () => [
        {
          start: from,
          q: Array.from({ length: 96 }, (_, i) =>
            i >= 30 && i < 32 ? 0.01 : 0.9
          ),
        },
      ];
    await a.minutes(6);
    a.x.s.setMeta(META, JSON.stringify(since(a.x.w.now, 14)));
    await a.minutes(5);
    const first = block(a)!;
    expect(first).not.toBeNull();
    await a.minutes(20);
    expect(block(a)!.id).toBe(first.id);
    expect(said(a).filter(t => /beetje bij/.test(t))).toHaveLength(1);
  }, 60_000);

  it('not while the battery is out of reach of the steering', async () => {
    const a = await start(11);
    // Homey still has its last numbers; the app's own device has no mode.
    const d = (a.x.service as unknown as { deps: Record<string, unknown> })
      .deps as { batteries: () => Array<{ mode: () => string | null }> };
    const real = d.batteries;
    d.batteries = () => real().map(b => ({ ...b, mode: () => null }));
    await a.minutes(5);
    a.x.s.setMeta(META, JSON.stringify(since(a.x.w.now, 13)));
    await a.minutes(10);
    expect(block(a)).toBeNull();
    d.batteries = real;
    await a.minutes(10);
    expect(block(a)).not.toBeNull();
  }, 60_000);

  it('switched off, or the app stopped, before it begins: it is gone', async () => {
    const off = await start(14);
    expect(block(off)).not.toBeNull();
    off.x.settings.set('emsEmptyCharge', false);
    await off.minutes(5);
    expect(block(off)).toBeNull();
    const stop = await start(14);
    await stop.press({ do: 'stop' });
    await stop.minutes(5);
    expect(block(stop)).toBeNull();
    expect(stop.x.service.status().steer!.emptyCharge).toBeUndefined();
  }, 60_000);

  it('“Laad vannacht” goes before it', async () => {
    const a = await start(14);
    const r = await a.press({ do: 'charge' });
    expect(r.ok).toBe(true);
    await a.minutes(5);
    expect(block(a)).toBeNull();
    expect(a.x.settings.get('emsTonight')).toBeTruthy();
    // 0.7.1: not when it only begins after the 24 hours: 22:15, and the
    // battery is empty since half past ten the day before.
    const far = a.x.settings.get('emsTonight') as { block: object };
    a.x.settings.set('emsTonight', {
      ...far,
      block: { ...far.block, date: '2026-12-05', from: '22:15', to: '23:45' },
    });
    await a.minutes(15);
    expect(block(a)).not.toBeNull();
    await a.minutes(10);
    expect(block(a)).not.toBeNull();
    expect(a.x.settings.get('emsTonight')).toBeTruthy();
  }, 60_000);

  it('the plan after it does not go on with the charge it did not take', async () => {
    const a = await start(14);
    const from = a.x.service.status().steer!.emptyCharge!.fromMs;
    a.dead(true);
    await a.minutes(Math.ceil((from - a.x.w.now) / MIN) + 8);
    const st = () => a.x.service.status().plan!.inp.st;
    expect(st()).toBe('G1200');
    for (let i = 0; i < 20 && block(a) !== null; i++) await a.minutes(1);
    expect(block(a)).toBeNull();
    expect(st()).toBeUndefined();
  }, 60_000);

  it('it takes nothing: over in the block, Live stays, one message, a day of rest', async () => {
    const a = await start(14);
    const from = a.x.service.status().steer!.emptyCharge!.fromMs;
    // The device says it does it, the battery does nothing.
    a.dead(true);
    await a.minutes(Math.ceil((from - a.x.w.now) / MIN) + 90);
    expect(a.x.settings.get('emsMode')).toBe('live');
    expect(a.log.filter(l => l.endsWith('1200 W'))).toHaveLength(1);
    const at = a.log.findIndex(l => l.endsWith('1200 W'));
    expect(a.log[at + 1]).toContain('self');
    const m = (l: string) => Date.parse(`2026-${l.slice(0, 11)}:00Z`);
    const took = (m(a.log[at + 1]!) - m(a.log[at]!)) / MIN;
    expect(took).toBeLessThanOrEqual(15);
    const lines = said(a).filter(t => /nam \(bijna\) niets op/.test(t));
    expect(lines).toHaveLength(1);
    expect(lines[0]).toContain('app van de fabrikant');
    expect(watch(a)).toHaveProperty('tried');
    expect(block(a)).toBeNull();
    // Hours later, also after a restart: no new try.
    a.restart();
    await a.minutes(6 * 60);
    expect(block(a)).toBeNull();
    // A day after it: again.
    const s = watch(a);
    a.x.s.setMeta(META, JSON.stringify({ ...s, tried: s.tried - 18 * HOUR }));
    await a.minutes(5);
    expect(block(a)).not.toBeNull();
  }, 120_000);

  it('0.7.8: … also when its plug cannot be reached, whatever that said last', async () => {
    for (const available of [true, false]) {
      const a = await start(14);
      const from = a.x.service.status().steer!.emptyCharge!.fromMs;
      a.dead(true);
      type Read<A extends unknown[], T> = (...x: A) => Promise<T>;
      const d = (
        a.x.service as unknown as {
          deps: {
            devices: Read<[], DeviceSnapshot[]>;
            device: Read<[string], DeviceSnapshot | null>;
          };
        }
      ).deps;
      const { devices, device } = d;
      const stuck = <T extends DeviceSnapshot | null>(q: T): T => {
        if (q?.id === ID.sock) {
          q.available = available;
          q.capabilities.measure_power!.value = 1238;
        }
        return q;
      };
      d.devices = async () => (await devices()).map(stuck);
      d.device = async id => stuck(await device(id));
      await a.minutes(Math.ceil((from - a.x.w.now) / MIN) + 90);
      const lines = said(a).filter(t => /nam \(bijna\) niets op/.test(t));
      // A plug that can be reached is believed, as before.
      expect(lines).toHaveLength(available ? 0 : 1);
      expect(a.x.settings.get('emsMode')).toBe('live');
    }
  }, 120_000);

  it('a restart in between changes nothing', async () => {
    const a = await start(14);
    const b = block(a);
    a.restart();
    await a.minutes(6);
    expect(block(a)).toEqual(b);
    const from = a.x.service.status().steer!.emptyCharge!.fromMs;
    await a.minutes(Math.ceil((from - a.x.w.now) / MIN) + 8);
    a.restart(); // while it charges
    await a.minutes(37);
    expect(a.log.filter(l => l.endsWith('1200 W')).length).toBeGreaterThan(0);
    expect(block(a)).toBeNull();
    expect(watch(a).tried).toBeUndefined();
  }, 120_000);
});

/**
 * 0.7.2 (owner, 27-12-2026): the plan itself charges within 6 hours after the
 * small charge: then that stays away, but never for longer than 30 hours after
 * the battery was empty.
 */
describe('an empty battery that waits for the plan', () => {
  const days = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];
  /** Local time, `h` hours after `t`, on a quarter. */
  const hm = (t: number, h = 0): string =>
    local(Math.ceil((t + h * HOUR) / (15 * MIN)) * 15 * MIN).slice(6);
  /** The week charges from `from` on for an hour, and nothing else does. */
  const week = (from: string, to: string) => ({
    base: 'self',
    blocks: [{ days, from, to, action: { kind: 'charge', w: 900 } }],
  });
  const NONE = { base: 'self', blocks: [] };
  const wait = (a: W) => a.x.service.status().steer!.emptyWait;
  const waits = (a: W) => said(a).filter(t => /nu niet apart bij/.test(t));
  const tops = (a: W) => said(a).filter(t => /een beetje bij[,:]/.test(t));
  const charges = (a: W, from = 0) =>
    a.log.slice(from).filter(l => l.endsWith(' W'));

  it('says when the plan charges, once, and that is all it does', async () => {
    // It is 00:36, 22 hours after it was empty: the plan comes at 24.4.
    const a = await start(22, { emsSchedule: week('03:00', '04:00') });
    a.state.cells = true;
    expect(block(a)).toBeNull();
    expect(local(wait(a)!)).toBe('12-05 03:00');
    expect(waits(a)).toHaveLength(1);
    expect(waits(a)[0]).toContain('zaterdag 05-12 rond 03:00 uit het net');
    expect(a.x.said.find(m => m[1] === waits(a)[0])![0]).toBe('steer');
    // Not once more, also not after a restart or an hour without the app.
    a.restart();
    await a.minutes(60);
    a.restart();
    await a.minutes(75);
    expect(waits(a)).toHaveLength(1);
    expect(charges(a)).toEqual([]);
    await a.minutes(75);
    // The charge of the plan, and no small one before or after it.
    expect(charges(a).map(l => l.slice(6, 10))).toEqual(['03:0']);
    expect(charges(a)[0]).toContain('900 W');
    expect(wait(a)).toBeUndefined();
    await a.minutes(4 * 60);
    expect(charges(a)).toHaveLength(1);
    expect(tops(a)).toEqual([]);
    // The house used that: a new count, and a new word when it comes to that.
    expect(watch(a).drained).toBeGreaterThan(watch(a).at - 5 * HOUR);
    expect(watch(a).waits).toBeUndefined();
  }, 120_000);

  it('Live that is switched on with a battery that is empty for long', async () => {
    // As a new user did after a week in Shadow: 38 hours, the plan in four.
    const set = { emsSchedule: week('05:00', '06:00') };
    const a = await start(38, set, { mode: 'shadow' });
    expect(said(a).filter(t => /plan laadt hem|laadt de app/.test(t))).toEqual(
      []
    );
    expect(wait(a)).toBeUndefined();
    a.x.settings.set('emsMode', 'live');
    await a.minutes(6);
    expect(block(a)).toBeNull();
    expect(waits(a)).toHaveLength(1);
    expect(local(wait(a)!)).toBe('12-05 05:00');
    // The plan drops it: charged as soon as it can, and it says so.
    a.x.settings.set('emsSchedule', NONE);
    await a.minutes(6);
    expect(wait(a)).toBeUndefined();
    expect(tops(a)).toHaveLength(1);
    expect(tops(a)[0]).toContain(
      'en het plan laadt de komende uren toch niet. Daarom'
    );
    expect(block(a)).not.toBeNull();
    await a.minutes(25);
    expect(charges(a)).toHaveLength(1);
    expect(charges(a)[0]).toContain('1200 W');
  }, 120_000);

  it('told that it does not wait any more: not again after a miss', async () => {
    const a = await start(25, { emsSchedule: week('03:00', '04:00') });
    expect(waits(a)).toHaveLength(1);
    a.x.settings.set('emsSchedule', NONE);
    await a.minutes(6);
    expect(tops(a)).toHaveLength(1);
    // No plan during that half hour: the app could not ask it.
    a.state.noPrices = true;
    await a.minutes(50);
    a.state.noPrices = false;
    await a.minutes(5);
    expect(watch(a)).toHaveProperty('missed');
    expect(charges(a)).toEqual([]);
    await a.minutes(150);
    expect(charges(a)).toHaveLength(1);
    expect(tops(a)).toHaveLength(1);
  }, 120_000);

  it('a plan that puts it off every time: charged within 30 hours', async () => {
    const a = await start(22);
    const { drained } = watch(a);
    a.x.settings.set('emsEmptyBlock', null);
    let n = 0;
    while (charges(a).length === 0 && n++ < 60) {
      // Two hours from now, every quarter again.
      const { now } = a.x.w;
      a.x.settings.set('emsSchedule', week(hm(now, 2), hm(now, 3)));
      await a.minutes(15);
    }
    const on = charges(a)[0]!;
    expect(on).toContain('1200 W');
    const at = Date.parse(`2026-${on.slice(0, 5)}T${on.slice(6, 11)}:00+01:00`);
    expect((at - drained) / HOUR).toBeGreaterThan(27);
    expect((at - drained) / HOUR).toBeLessThanOrEqual(30);
    expect(waits(a)).toHaveLength(1);
    expect(tops(a).at(-1)).toContain('laat te lang op zich wachten');
  }, 240_000);

  it('set already, and the plan charges after it by now: off, once', async () => {
    const a = await start(13);
    const first = block(a)!;
    const { fromMs } = a.x.service.status().steer!.emptyCharge!;
    const after = week(hm(fromMs, 2), hm(fromMs, 3));
    a.x.settings.set('emsSchedule', after);
    await a.minutes(5);
    expect(block(a)).toBeNull();
    expect(local(wait(a)!)).toBe(local(fromMs + 2 * HOUR));
    expect(waits(a)).toEqual([]);
    const off = said(a).filter(t => /zelf uit het net/.test(t));
    expect(off).toHaveLength(1);
    expect(off[0]).toContain(
      `het beetje bijladen van zaterdag 05-12 om ${first.block.from} niet door`
    );
    // To and fro: the second time it stays set.
    a.x.settings.set('emsSchedule', NONE);
    await a.minutes(5);
    const second = block(a)!;
    expect(second.block.from).toBe('01:00');
    expect(tops(a).at(-1)).toContain('laadt de komende uren toch niet');
    a.x.settings.set('emsSchedule', after);
    await a.minutes(10);
    expect(block(a)!.id).toBe(second.id);
    expect(said(a).filter(t => /zelf uit het net/.test(t))).toHaveLength(1);
  }, 120_000);

  it('from Off to Live: the plan has its 6 hours as well', async () => {
    const set = { emsSchedule: week('05:00', '06:00') };
    const a = await start(38, set, { mode: 'off' });
    a.x.settings.set('emsMode', 'live');
    await a.minutes(6);
    expect(block(a)).toBeNull();
    expect(local(wait(a)!)).toBe('12-05 05:00');
    // No prices, so no plan any more: nothing says that it waits.
    a.state.noPrices = true;
    await a.minutes(5);
    expect(wait(a)).toBeUndefined();
  }, 60_000);

  it('at the end of the 30 hours it charges already: nothing on top', async () => {
    // At 03:00 just not 29 hours and a quarter, at 03:01 just over it.
    const at = (dead: boolean) => async () => {
      const a = await start(26.77, { emsSchedule: week('03:00', '04:00') });
      expect(waits(a)).toHaveLength(1);
      a.dead(dead);
      await a.minutes(150);
      return a;
    };
    const a = await at(false)();
    expect(charges(a)).toHaveLength(1);
    expect(block(a)).toBeNull();
    await a.minutes(50);
    expect(tops(a)).toEqual([]);
    expect(charges(a)).toHaveLength(1);
    // Told to charge, and it takes nothing: that is no charge.
    const none = await at(true)();
    expect(charges(none)[0]).toContain('900 W');
    expect(block(none)).not.toBeNull();
    expect(tops(none)[0]).toContain('laat te lang op zich wachten');
  }, 120_000);

  it('one that charges is not stopped for a plan that comes later', async () => {
    const a = await start(14);
    const { fromMs } = a.x.service.status().steer!.emptyCharge!;
    await a.minutes(Math.ceil((fromMs - a.x.w.now) / MIN) + 7);
    expect(charges(a)).toHaveLength(1);
    a.x.settings.set('emsSchedule', week(hm(fromMs, 3), hm(fromMs, 4)));
    await a.minutes(10);
    expect(block(a)).not.toBeNull();
    await a.minutes(20);
    expect(watch(a)).toHaveProperty('topped');
    expect(waits(a)).toEqual([]);
  }, 60_000);

  it('a database that keeps nothing: no message every five minutes', async () => {
    const a = quickWorld(
      { soc: 10, houseW: 330 },
      { emsSchedule: week('03:00', '04:00') }
    );
    const real = a.x.s.setMeta.bind(a.x.s);
    a.x.s.setMeta = (k, v) => {
      if (k === META && String(v).includes('waits')) throw new Error('full');
      real(k, v);
    };
    await a.minutes(6);
    a.x.s.setMeta(META, JSON.stringify(since(a.x.w.now, 22)));
    await a.minutes(30);
    expect(local(wait(a)!)).toBe('12-05 03:00');
    expect(waits(a)).toEqual([]);
    expect(block(a)).toBeNull();
  }, 60_000);

  it('sinks below 8 %, or is switched off: it does not wait', async () => {
    const set = { emsSchedule: week('03:00', '04:00') };
    const low = await start(22, set, {}, 7);
    expect(block(low)).not.toBeNull();
    expect(waits(low)).toEqual([]);
    const off = await start(22, { ...set, emsEmptyCharge: false });
    expect(block(off)).toBeNull();
    expect(wait(off)).toBeUndefined();
    expect(said(off).filter(t => /leeg/.test(t))).toEqual([]);
  }, 60_000);
});
