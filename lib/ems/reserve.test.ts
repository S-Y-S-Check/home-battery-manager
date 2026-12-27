import { describe, expect, it } from 'vitest';
import { capacityStored, changedText, readPlanSettings } from './plan-settings';
import {
  ownChanged,
  readReserveKept,
  reserveAlone,
  reserveNow,
  reserveUnder,
  reserveView,
  savedPlanSettings,
  setReserve,
  startReserve,
  undoReserve,
  type ReserveWrite,
} from './reserve';

/** The two settings, as the app stores them, and what is done to them. */
function world(plan: Record<string, unknown> | null = null) {
  const s = { plan: plan as unknown, kept: null as unknown };
  const put = (w: ReserveWrite | null): boolean => {
    if (w === null) return false;
    s.plan = JSON.parse(JSON.stringify(w.plan)) as unknown;
    s.kept = JSON.parse(JSON.stringify(w.kept)) as unknown;
    return true;
  };
  return {
    s,
    set: (pct: unknown, fixed = false) =>
      put(setReserve(s.plan, s.kept, pct, 1000, fixed)),
    // As the page: with the number that stands on the button.
    undo: (was: unknown = reserveView(s.plan, s.kept).was) =>
      put(undoReserve(s.plan, s.kept, was)),
    view: () => reserveView(s.plan, s.kept),
  };
}

describe('the backup reserve by itself', () => {
  it('changes only the reserve, and back gives exactly what was stored', () => {
    const before = { capKwh: 9.6, chargeW: 2000, reservePct: 0, other: 'x' };
    const w = world({ ...before });
    expect(w.view()).toEqual({ pct: 0, was: null });
    expect(w.set(50)).toBe(true);
    expect(w.s.plan).toEqual({ ...before, reservePct: 50 });
    expect(w.view()).toEqual({ pct: 50, was: 0 });
    expect(w.undo()).toBe(true);
    expect(w.s.plan).toEqual(before);
    expect(w.s.kept).toBeNull();
    expect(w.undo()).toBe(false);
  });

  it('a second press keeps what it was before the first', () => {
    const w = world({ capKwh: 7.2, reservePct: 10 });
    w.set(50);
    w.set(80);
    expect(w.view()).toEqual({ pct: 80, was: 10 });
    w.set(80); // the same button twice
    expect(w.view()).toEqual({ pct: 80, was: 10 });
    w.undo();
    expect(w.s.plan).toEqual({ capKwh: 7.2, reservePct: 10 });
  });

  it('the default is not stored', () => {
    const w = world({ capKwh: 7.2 });
    expect(w.view().pct).toBe(30);
    w.set(50);
    expect(w.view()).toEqual({ pct: 50, was: 30 });
    w.set(30);
    expect(w.s).toEqual({ plan: { capKwh: 7.2 }, kept: null });
  });

  it('restores "nothing stored" when nothing was', () => {
    const w = world();
    w.set(50);
    expect(w.s.plan).toEqual({ reservePct: 50 });
    w.set(80);
    expect(w.undo()).toBe(true);
    expect(w.s).toEqual({ plan: null, kept: null });
    w.set(80);
    w.set(30);
    expect(w.s).toEqual({ plan: null, kept: null });
  });

  it('goes back only to the number that stands on the button', () => {
    const w = world({ capKwh: 7.2, reservePct: 20 });
    w.set(50);
    expect(w.view().was).toBe(20);
    // On another page: 40 for good, then 60 for a while.
    w.set(40, true);
    w.set(60);
    expect(w.undo(20)).toBe(false);
    expect(w.undo(null)).toBe(false);
    expect(w.s.plan).toMatchObject({ reservePct: 60 });
    expect(w.undo(40)).toBe(true);
    expect(w.s.plan).toMatchObject({ reservePct: 40 });
  });

  it('a chosen 0 % is kept as the way back, also when 30 % is the default', () => {
    const w = world();
    w.set(0, true);
    w.set(30);
    expect(w.view()).toEqual({ pct: 30, was: 0 });
    // Still only the reserve: it says nothing about the battery.
    expect(reserveAlone(w.s.plan, w.s.kept)).toBe(true);
    expect(w.undo()).toBe(true);
    expect(w.view()).toEqual({ pct: 0, was: null });
  });

  it('no way back once it was changed elsewhere', () => {
    const w = world({ capKwh: 7.2, reservePct: 0 });
    w.set(50);
    w.s.plan = { capKwh: 7.2, reservePct: 20 };
    expect(w.view()).toEqual({ pct: 20, was: null });
    expect(w.undo()).toBe(false);
    w.set(80); // from there the first press counts anew
    expect(w.view()).toEqual({ pct: 80, was: 20 });
  });

  it('chosen on tab Steering it is how it is: nothing to go back to', () => {
    const w = world({ reservePct: 10, capKwh: 7.2 });
    w.set(50);
    w.set(60, true);
    expect(w.view()).toEqual({ pct: 60, was: null });
    expect(w.undo()).toBe(false);
    w.set(100);
    expect(w.view()).toEqual({ pct: 100, was: 60 });
  });

  it('refuses what is no reserve, and changes nothing then', () => {
    const w = world({ reservePct: 10 });
    for (const x of [-1, 101, 50.5, NaN, Infinity, '50', null, undefined, {}]) {
      expect(w.set(x)).toBe(false);
    }
    expect(w.s).toEqual({ plan: { reservePct: 10 }, kept: null });
  });

  it('reads a broken memory as none', () => {
    for (const x of [
      null,
      7,
      [],
      {},
      { prev: 0, set: 'x', atMs: 1 },
      { prev: 'x', set: 50, atMs: 1 },
      { prev: 0, set: 50 },
    ]) {
      expect(readReserveKept(x)).toBeNull();
    }
    expect(reserveView('x', 'y')).toEqual({ pct: 30, was: null });
    expect(reserveNow({ reservePct: '40' })).toBe(40);
    // A text of an old page: back gives the number it stood for.
    const w = world({ reservePct: '40' });
    w.set(80);
    expect(w.view().was).toBe(40);
  });

  it('the reserve alone says nothing about the battery', () => {
    const w = world();
    const saved = () =>
      savedPlanSettings(k => (k === 'planSettings' ? w.s.plan : w.s.kept));
    expect(saved()).toBeNull();
    w.set(50, true);
    expect(reserveAlone(w.s.plan, w.s.kept)).toBe(true);
    expect(saved()).toBeNull();
    // The tariff on its own tab next to it.
    w.s.plan = { ...(w.s.plan as object), exportEur: 0.08 };
    expect(saved()).toEqual({ exportEur: 0.08 });
    w.set(70);
    expect(saved()).toEqual({ exportEur: 0.08 });
    // Tab Settings saved as well: now it does.
    w.s.plan = { ...(w.s.plan as object), chargeW: 2000 };
    expect(saved()).toEqual(w.s.plan);
    // Only the tariff was there first.
    const tariff = world({ exportEur: 0.08 });
    tariff.set(50);
    expect(reserveAlone(tariff.s.plan, tariff.s.kept)).toBe(true);
    tariff.undo();
    expect(tariff.s.plan).toEqual({ exportEur: 0.08 });
    // All numbers put back to default on tab Settings: that is a save of it.
    const reset = world({});
    reset.set(50);
    expect(reserveAlone(reset.s.plan, reset.s.kept)).toBe(false);
    reset.undo();
    expect(reset.s.plan).toEqual({});
    // A save of tab Settings before 0.6.9 with only the reserve in it.
    const old = world({ reservePct: 50 });
    expect(reserveAlone(old.s.plan, old.s.kept)).toBe(false);
    old.set(80);
    expect(reserveAlone(old.s.plan, old.s.kept)).toBe(false);
  });

  it('a number that is chosen for good is stored, also 30 %', () => {
    const w = world({ capKwh: 7.2 });
    w.set(50);
    w.set(30, true);
    expect(w.s.plan).toEqual({ capKwh: 7.2, reservePct: 30 });
    expect(w.view()).toEqual({ pct: 30, was: null });
    const none = world();
    none.set(0, true);
    none.set(30, true);
    expect(none.s.plan).toEqual({ reservePct: 30 });
    expect(reserveAlone(none.s.plan, none.s.kept)).toBe(true);
  });

  it('knows the strategies it does not count with', () => {
    expect(reserveUnder('self')).toBe('ignored');
    expect(reserveUnder('self_charge')).toBe('ignored');
    expect(reserveUnder('no_grid_charge')).toBe('holds');
    expect(reserveUnder('ems')).toBeNull();
    expect(reserveUnder('trade')).toBeNull();
  });
});

/**
 * 0.7.2 (owner, 26-12-2026): who had the app keeps the 30 % he never chose, a
 * new installation begins with 0 % and a question.
 */
describe('the reserve at the start of the app', () => {
  /** The settings after a start, the same start again, and what they say. */
  function started(
    plan: unknown,
    kept: unknown,
    ranBefore: boolean
  ): { plan: unknown; kept: unknown } {
    const s = { plan, kept };
    for (const nowMs of [5000, 6000]) {
      const w = startReserve(s.plan, s.kept, ranBefore || nowMs > 5000, nowMs);
      if (nowMs > 5000) expect(w).toBeNull();
      if (w?.kept) s.kept = w.kept;
      if (w) s.plan = w.plan;
    }
    return s;
  }
  const saved = (s: { plan: unknown; kept: unknown }) =>
    savedPlanSettings(k => (k === 'planSettings' ? s.plan : s.kept));

  const EARLIER: Array<[string, unknown, unknown]> = [
    ['nothing was ever saved', null, null],
    ['no plan yet, only the tariff', { exportEur: 0.08 }, null],
    ['the numbers of his battery', { capKwh: 7.2, dischargeW: 1100 }, null],
    ['all numbers back to default', {}, null],
    [
      '50 % and back to 30 % for good, which stored nothing',
      { capKwh: 7.2 },
      { prev: 50, set: 30, atMs: 1, fixed: 1 },
    ],
    [
      'the same without the numbers of his battery',
      {},
      { prev: 50, set: 30, atMs: 1, fixed: 1, bare: 1 },
    ],
    ['an empty field of an old page', { capKwh: 7.2, reservePct: '' }, null],
    ['null', { reservePct: null }, null],
  ];
  it.each(EARLIER)(
    'who had the app keeps 30 %, without a question: %s',
    (_, plan, kept) => {
      const s = started(plan, kept, true);
      expect(s.plan).toMatchObject({ reservePct: 30 });
      expect(reserveView(s.plan, s.kept)).toEqual({ pct: 30, was: null });
      // Every number of the plan is what it was, and nothing says that one
      // was changed or saved.
      expect(readPlanSettings(s.plan)).toEqual(readPlanSettings(plan));
      const was = saved({ plan, kept });
      expect(capacityStored(saved(s))).toBe(capacityStored(was));
      expect(saved(s) === null).toBe(was === null);
    }
  );

  it.each([0, 10, 30, 50, 100, '40'])('a chosen %s stays', pct => {
    const plan = { capKwh: 7.2, reservePct: pct };
    for (const kept of [null, { prev: null, set: 50, atMs: 1 }])
      expect(startReserve(plan, kept, true, 5000)).toBeNull();
  });

  it('a reserve for a while keeps its way back to 30 %', () => {
    // "Direct regelen" before the update: 50 %, and 30 % was never stored.
    const kept = { prev: null, set: 50, atMs: 1 };
    const s = started({ capKwh: 7.2, reservePct: 50 }, kept, true);
    expect(reserveView(s.plan, s.kept)).toEqual({ pct: 50, was: 30 });
    const w = undoReserve(s.plan, s.kept, 30)!;
    expect(reserveNow(w.plan)).toBe(30);
    // And the other way round: 30 % for a while, back to a chosen 0 %.
    const back = { prev: 0, set: 30, atMs: 1, bare: 1 };
    const t = started({}, back, true);
    expect(reserveView(t.plan, t.kept)).toEqual({ pct: 30, was: 0 });
  });

  it('a new installation: 0 %, and the question waits', () => {
    const s = started(null, null, false);
    expect(s.plan).toEqual({ reservePct: 0 });
    expect(reserveView(s.plan, s.kept)).toEqual({
      pct: 0,
      was: null,
      ask: 'open',
    });
    // It says nothing about the battery: "Begin hier" still asks for it.
    expect(saved(s)).toBeNull();
    // The numbers of the battery leave the question as it is.
    const plan = { ...(s.plan as object), capKwh: 7.2 };
    expect(reserveView(plan, s.kept).ask).toBe('open');
  });

  it('every choice of a reserve is the answer, the same 0 % too', () => {
    for (const fixed of [true, false])
      for (const pct of [0, 30, 45]) {
        const s = started(null, null, false);
        const w = setReserve(s.plan, s.kept, pct, 9000, fixed)!;
        expect(w.plan).toEqual({ reservePct: pct });
        expect(reserveView(w.plan, w.kept).ask).toBeUndefined();
        // And nothing of it at the next start.
        expect(startReserve(w.plan, w.kept, true, 9999)).toBeNull();
      }
  });

  it('what the plan calls "own settings" goes by the standard of this installation', () => {
    const own = (plan: unknown, kept: unknown) =>
      changedText(ownChanged(readPlanSettings(plan), kept));
    let s = started(null, null, false);
    const plan = { ...(s.plan as object), dischargeW: 1100, exportEur: 0.03 };
    s = { ...s, plan };
    // 0 % is no choice of somebody who was only asked; 30 % is one.
    expect(own(s.plan, s.kept)).toBe('dischargeW=1100 · exportEur=0.03');
    const set = (pct: number, fixed: boolean) => {
      const w = setReserve(s.plan, s.kept, pct, 9000, fixed)!;
      s = { plan: w.plan, kept: w.kept };
    };
    set(30, true);
    expect(own(s.plan, s.kept)).toBe(
      'dischargeW=1100 · reservePct=30 · exportEur=0.03'
    );
    // For a while on tab Vandaag, and back: it still knows its standard.
    set(80, false);
    const w = undoReserve(s.plan, s.kept, 30)!;
    s = { plan: w.plan, kept: w.kept };
    set(0, true);
    expect(own(s.plan, s.kept)).toBe('dischargeW=1100 · exportEur=0.03');
    // Who had the app: as ever, against 30 %.
    expect(own({ reservePct: 0 }, null)).toBe('reservePct=0');
    expect(own({ reservePct: 30 }, null)).toBe('');
    expect(own(null, null)).toBe('');
  });

  it('an open question about another number than the stored one is none', () => {
    // A backup of an earlier installation was put back over a new one.
    const { kept } = started(null, null, false);
    for (const plan of [{ capKwh: 7.2, reservePct: 30 }, { capKwh: 7.2 }]) {
      expect(reserveView(plan, kept)).toEqual({ pct: 30, was: null });
      const s = started(plan, kept, true);
      expect(reserveView(s.plan, s.kept)).toEqual({ pct: 30, was: null });
      expect(saved(s)).toEqual(s.plan);
    }
  });

  it('in every doubt the battery keeps more, not less', () => {
    const { kept } = started(null, null, false);
    // Stopped between the two settings, or one of them lost.
    expect(reserveNow(null)).toBe(30);
    expect(reserveView(null, kept)).toEqual({ pct: 30, was: null });
    expect(started(null, kept, true).plan).toEqual({ reservePct: 30 });
    // A number the app cannot read stays as it stands: it counts as 30 %.
    const odd = { capKwh: 7.2, reservePct: 150 };
    expect(startReserve(odd, null, true, 1)).toBeNull();
    expect(reserveNow(odd)).toBe(30);
  });
});
