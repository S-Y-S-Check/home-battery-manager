import { describe, expect, it } from 'vitest';
import { quickWorld } from '../../test/quick-world';
import { PageChanges } from '../view/page-change';
import { reserveView, startReserve } from './reserve';

/**
 * 0.7.2: the reserve at the start of the app and the plan service itself, with
 * a battery that fills and empties: an update in the middle of a day changes
 * no order of who had the app, and a new installation plans with 0 % until its
 * user says otherwise.
 */

type World = ReturnType<typeof quickWorld>;
const OWN = { capKwh: 7.2, dischargeW: 800 };

/** The first thing the app does at a start (app.ts, keepReserve). */
function start(w: World, ranBefore: boolean): void {
  const get = (k: string): unknown => w.x.settings.get(k);
  const r = startReserve(
    get('planSettings'),
    get('emsReserve'),
    ranBefore,
    w.x.w.now
  );
  if (r?.kept) w.x.settings.set('emsReserve', r.kept);
  if (r) w.x.settings.set('planSettings', r.plan);
}
/** A tap on the page, and the plan that comes of it. */
async function tap(w: World, part: { path: string[]; value: unknown }) {
  const changes = new PageChanges({
    settings: () => w.deps().settings,
    now: () => w.x.w.now,
  });
  expect(changes.do({ id: 'test-1', key: 'reserve', changes: [part] }).ok).toBe(
    true
  );
  await w.x.service.runOnce();
}
const kept = (w: World): number | undefined =>
  w.x.service.status().last?.res ?? undefined;
const lowest = (w: World): number =>
  Math.min(...w.x.service.status().plan!.rows.map(r => r.soc));

describe('the reserve at a start and the plan', () => {
  it('an update in the middle of the day: the same orders, at the same minute', async () => {
    const day = async (update: boolean, plan: object = OWN) => {
      const w = quickWorld({ soc: 62, plan: { ...plan } });
      const plans: string[] = [];
      for (let i = 0; i < 12; i++) {
        await w.minutes(60);
        // Hour 5, 6 and 9: the app starts again, updated or not.
        if ([5, 6, 9].includes(i)) {
          w.restart();
          if (update) start(w, true);
        }
        plans.push(JSON.stringify(w.x.service.status().plan?.rows ?? null));
      }
      return { log: w.log, plans, plan: w.x.settings.get('planSettings') };
    };
    const old = await day(false);
    const now = await day(true);
    expect(old.log.length).toBeGreaterThan(2);
    expect(now.log).toEqual(old.log);
    expect(now.plans).toEqual(old.plans);
    expect(now.plan).toEqual({ ...OWN, reservePct: 30 });
    // Without the 30 % written down, another default gives another day.
    expect((await day(false, { ...OWN, reservePct: 0 })).plans).not.toEqual(
      old.plans
    );
  }, 300_000);

  it('a new installation: 0 % until it is answered, and each answer at once', async () => {
    const w = quickWorld({ mode: 'shadow', soc: 60 });
    start(w, false);
    w.x.settings.set('planSettings', {
      ...(w.x.settings.get('planSettings') as object),
      ...OWN,
    });
    const ask = () =>
      reserveView(
        w.x.settings.get('planSettings'),
        w.x.settings.get('emsReserve')
      ).ask;
    await w.x.service.runOnce();
    expect([ask(), kept(w)]).toEqual(['open', undefined]);
    // Nobody chose that 0 %: it is no setting of his own.
    const own = () => w.x.service.status().last?.set;
    expect(own()).toBeUndefined();
    // The whole battery is in the plan, down to its own lower limit.
    expect(lowest(w)).toBeLessThan(15);
    await tap(w, { path: ['later'], value: true });
    expect([ask(), kept(w)]).toEqual(['later', undefined]);
    // Yes, with the proposal; another number; and no after all.
    for (const pct of [30, 45]) {
      await tap(w, { path: [], value: pct });
      expect([ask(), kept(w)]).toEqual([undefined, pct]);
      expect(own()).toBe(`reservePct=${pct}`);
      expect(lowest(w)).toBeGreaterThanOrEqual(pct - 0.5);
    }
    await tap(w, { path: [], value: 0 });
    expect([ask(), kept(w)]).toEqual([undefined, undefined]);
    expect(lowest(w)).toBeLessThan(15);
  }, 120_000);
});
