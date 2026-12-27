import { describe, expect, it } from 'vitest';
import { EXEC_CONFIG } from './exec';
import { LiveSteer, type LiveBattery, type LiveRunInput } from './live';
import type { PlanResult } from './planner';
import type { LiveCommand } from './steer';

/**
 * 0.5.9: the battery goes away while Live steers. Live waits as before (no
 * write, `active` and what is still to be handed back unchanged); new is
 * only that the status says since when, and one message after 15 minutes.
 * 0.6.8: once it is back Live goes on, also in a charge or a hold.
 * With a simulated battery, as `live.test.ts`.
 */
const Q = 900_000;
const MIN = 60_000;
const q0 = Date.parse('2026-12-12T14:00:00Z'); // Sat 15:00 local
const CONFIG = { ...EXEC_CONFIG, liveNotBefore: 0 };
const WAIT = 'live wacht: de accu is niet verbonden';

class SimBattery implements LiveBattery {
  id = 'sim';
  m = 'device';
  tp = 0;
  soc = 40;
  writes: LiveCommand[] = [];
  /** The battery does not confirm writes (just after a reconnect). */
  fail = false;
  /** What its plug really shows, when that is not what the app asked (W). */
  real: number | null = null;
  mode(): string | null {
    return this.m;
  }
  targetPower(): number | null {
    return this.tp;
  }
  async apply(cmd: LiveCommand) {
    this.writes.push(cmd);
    if (this.fail) return { ok: false, ms: 30_000 };
    if (cmd.kind === 'power') {
      this.m = 'homey';
      this.tp = cmd.watts;
    } else {
      this.m = cmd.mode;
      this.tp = 0;
    }
    return { ok: true, ms: 1200 };
  }
  socket(houseW: number): number {
    if (this.real !== null) return this.real;
    if (this.m === 'homey') return this.tp + 38;
    return -Math.min(1100, houseW);
  }
}

function plan(from: number, acts: string[], soc0: number): PlanResult {
  let soc = soc0;
  return {
    safe: false,
    reason: null,
    start: from,
    n: acts.length,
    rows: acts.map((a, i) => {
      const x = /^G/.test(a) ? Number(a.slice(1)) : 0;
      soc = Math.min(100, soc + (x * 0.25 * 0.91) / 72);
      return { t: from + i * Q, a: a as never, x, soc, p: 0.3, rw: 0, dw: 0 };
    }),
    blocks: [],
    plan: null,
    ref: null,
    inp: { soc: soc0, socAgeS: 5, houseNow: 400 },
  };
}

function world(language?: () => string) {
  const bat = new SimBattery();
  const said: Array<{ kind: string; text: string }> = [];
  const fell: string[] = [];
  const kept = { due: '', away: false, modeGone: false, shadow: 0 };
  const dueWrites: string[] = [];
  const live = new LiveSteer({
    due: {
      read: () => kept.due,
      write: tile => {
        kept.due = tile;
        dueWrites.push(tile);
      },
    },
    fellBack: r => void fell.push(r),
    battery: () =>
      kept.away
        ? null
        : kept.modeGone
          ? {
              ...bat,
              mode: () => null,
              targetPower: () => null,
              apply: c => bat.apply(c),
            }
          : bat,
    notify: async (text, kind) => {
      said.push({ kind: kind ?? 'steer', text });
    },
    toShadow: () => {
      kept.shadow++;
    },
    ...(language ? { language } : {}),
    log: () => undefined,
    error: () => undefined,
  });
  const run = (
    nowMs: number,
    p: PlanResult,
    over: Partial<LiveRunInput> = {}
  ) => {
    const house = 400;
    const sock = bat.socket(house);
    return live.run({
      nowMs,
      plan: p,
      config: CONFIG,
      selfMode: 'device',
      soc: bat.soc,
      dataAgeS: 5,
      p1W: house + sock,
      socketW: sock,
      pvW: 0,
      otherSwitch: false,
      noOtherEms: false,
      ...over,
    });
  };
  const problems = (): string[] =>
    said.filter(s => s.kind === 'problem').map(s => s.text);
  return { bat, said, fell, live, run, kept, dueWrites, problems };
}

/** A charge block of three hours; Live steers it for two plan runs. */
async function charging(language?: () => string) {
  const w = world(language);
  const charge = plan(q0, Array<string>(12).fill('G2400'), 40);
  await w.run(q0 + 90_000, charge);
  await w.run(q0 + 390_000, charge);
  expect(w.bat.writes).toEqual([{ kind: 'power', watts: 2400 }]);
  expect(w.live.isActive()).toBe(true);
  expect(w.live.view().awaySince).toBeUndefined();
  return { w, charge, T: q0 + 690_000 };
}

describe('the battery goes away while Live steers a charge block', () => {
  it('says since when, writes nothing, and leaves active and what is due as they were', async () => {
    const { w, charge, T } = await charging();
    const before = {
      due: w.kept.due,
      dueWrites: w.dueWrites.length,
      isDue: w.live.isDue(),
      action: w.live.currentAction(40),
      last: w.live.view().last,
      said: w.said.length,
    };
    expect(before.isDue).toBe(true);
    w.kept.away = true;
    const out = await w.run(T, charge);
    expect(out).toEqual({ record: null, note: WAIT });
    const v = w.live.view();
    expect(v.awaySince).toBe(T);
    expect(v.active).toBe(true);
    expect(v.interlock).toEqual({
      ok: false,
      reasons: ['de accu is niet verbonden'],
      // 0.6.0: the lock also says which reason it is; Live now reads that
      // code, not the words.
      codes: ['no_battery'],
    });
    expect(v.last).toEqual(before.last);
    expect(w.live.isActive()).toBe(true);
    expect(w.live.isDue()).toBe(true);
    expect(w.live.owes('homey/2400')).toBe(w.kept.due === 'homey/2400');
    expect(w.kept.due).toBe(before.due);
    expect(w.dueWrites).toHaveLength(before.dueWrites);
    expect(w.live.currentAction(40)).toEqual(before.action);
    expect(w.bat.writes).toHaveLength(1);
    expect(w.said).toHaveLength(before.said);
    expect(w.kept.shadow).toBe(0);
    expect(w.fell).toEqual([]);
    // The minute check does nothing without a battery, as before.
    expect(
      await w.live.minute({
        nowMs: T + MIN,
        p1W: 2838,
        socketW: 2438,
        selfMode: 'device',
        config: CONFIG,
      })
    ).toBeNull();
    expect(w.bat.writes).toHaveLength(1);
    // The later runs keep the first moment.
    await w.run(T + 5 * MIN, charge);
    expect(w.live.view().awaySince).toBe(T);
  });

  it('after 15 minutes exactly one message of kind Problemen, none at 20 and 30', async () => {
    const { w, charge, T } = await charging();
    const steerSaid = w.said.length;
    w.kept.away = true;
    for (const m of [0, 5, 10]) {
      expect((await w.run(T + m * MIN, charge)).note).toBe(WAIT);
      expect(w.problems()).toEqual([]);
    }
    await w.run(T + 15 * MIN, charge);
    // T + 15 min = 14:26:30 UTC = 15:26 local.
    expect(w.problems()).toEqual([
      `15:26 – De accu is al 15 minuten onbereikbaar en volgt nog zijn laatste opdracht: laden uit het net met 2.400 W. Kijk of hij stroom en wifi heeft, en kijk in de app van de fabrikant wat hij doet.`,
    ]);
    for (const m of [20, 25, 30]) {
      expect((await w.run(T + m * MIN, charge)).note).toBe(WAIT);
    }
    expect(w.problems()).toHaveLength(1);
    expect(w.said).toHaveLength(steerSaid + 1);
    expect(w.live.view().awaySince).toBe(T);
    expect(w.live.isActive()).toBe(true);
    expect(w.live.isDue()).toBe(true);
    expect(w.bat.writes).toHaveLength(1);
    expect(w.kept.shadow).toBe(0);
  });

  it('a battery that is listed but gives no mode counts the same', async () => {
    const { w, charge, T } = await charging();
    w.kept.modeGone = true;
    for (const m of [0, 5, 10, 15, 20]) await w.run(T + m * MIN, charge);
    expect(w.live.view().awaySince).toBe(T);
    expect(w.problems()).toHaveLength(1);
    expect(w.bat.writes).toHaveLength(1);
  });

  it('in English on a Homey that is not Dutch', async () => {
    const { w, charge, T } = await charging(() => 'de');
    w.kept.away = true;
    for (const m of [0, 5, 10, 15, 20]) await w.run(T + m * MIN, charge);
    expect(w.problems()).toEqual([
      `15:26 – The battery has been unreachable for 15 minutes and is keeping to its last command: charging from the grid at 2,400 W. Check that it has power and Wi-Fi, and check the manufacturer’s app to see what it is doing.`,
    ]);
  });

  it('an outage shorter than 15 minutes gives no message, and Live goes on as it was', async () => {
    const { w, charge, T } = await charging();
    const steerSaid = w.said.length;
    w.kept.away = true;
    await w.run(T, charge);
    await w.run(T + 5 * MIN, charge);
    expect(w.live.view().awaySince).toBe(T);
    w.kept.away = false;
    const out = await w.run(T + 10 * MIN, charge);
    expect(out.note).toBeNull();
    expect(out.record).toMatchObject({ lv: 1, m: 'H', sp: 2400 });
    expect(w.live.view().awaySince).toBeUndefined();
    expect(w.live.isActive()).toBe(true);
    // Nothing to write (the battery still charges at 2 400 W), no message.
    expect(w.bat.writes).toHaveLength(1);
    expect(w.said).toHaveLength(steerSaid);
    expect(w.kept.shadow).toBe(0);
    // A second short outage starts counting again: two of 10 minutes are
    // not one of 20.
    w.kept.away = true;
    await w.run(T + 15 * MIN, charge);
    expect(w.live.view().awaySince).toBe(T + 15 * MIN);
    await w.run(T + 20 * MIN, charge);
    expect(w.problems()).toEqual([]);
  });

  // Until 0.6.8 this test asked for a fall back: "the app did not steer for 40
  // minutes". But it was waiting; the owner chose that Live goes on.
  it('back after a long outage in a charge block: Live goes on, and says so once', async () => {
    const { w, charge, T } = await charging();
    w.kept.away = true;
    for (const m of [0, 5, 10, 15, 20, 25, 30])
      await w.run(T + m * MIN, charge);
    expect(w.problems()).toHaveLength(1);
    w.kept.away = false;
    const out = await w.run(T + 35 * MIN, charge);
    expect(out.note).toBeNull();
    expect(out.record).toMatchObject({ lv: 1, m: 'H', sp: 2400 });
    // It still charges as asked: nothing to write.
    expect(w.bat.writes).toHaveLength(1);
    expect(w.kept.shadow).toBe(0);
    expect(w.fell).toEqual([]);
    expect(w.live.isActive()).toBe(true);
    expect(w.live.view().awaySince).toBeUndefined();
    const p = w.problems();
    expect(p).toHaveLength(2);
    expect(p[1]).toMatch(/De accu is weer bereikbaar en de app stuurt weer\.$/);
  });

  it('Live stopped during the outage (the other switch): the fact is gone', async () => {
    const { w, charge, T } = await charging();
    w.kept.away = true;
    await w.run(T, charge);
    expect(w.live.view().awaySince).toBe(T);
    const out = await w.run(T + 5 * MIN, charge, { otherSwitch: true });
    expect(out.note).toMatch(/^live geweigerd/);
    expect(w.live.isActive()).toBe(false);
    expect(w.live.view().awaySince).toBeUndefined();
    expect(w.bat.writes).toHaveLength(1);
  });
});

describe('the battery is back after a message, and the guard lets Live go on', () => {
  // On self-consumption the guard does not fall back after a pause.
  for (const [lang, back] of [
    [undefined, 'De accu is weer bereikbaar en de app stuurt weer.'],
    [
      () => 'en',
      'The battery can be reached again and the app is steering again.',
    ],
  ] as const) {
    it(`one message "back" (${lang ? 'English' : 'Dutch'}), and Live continues`, async () => {
      const w = world(lang);
      const self = plan(q0, Array<string>(12).fill('SELF'), 40);
      await w.run(q0 + 90_000, self);
      await w.run(q0 + 390_000, self);
      expect(w.live.isActive()).toBe(true);
      const writes = w.bat.writes.length;
      const T = q0 + 690_000;
      w.kept.away = true;
      for (const m of [0, 5, 10, 15, 20]) await w.run(T + m * MIN, self);
      expect(w.problems()).toHaveLength(1);
      expect(w.problems()[0]).toContain(
        lang
          ? 'its last command: keeping the meter near zero.'
          : 'laatste opdracht: zelf het huis helpen (NOM).'
      );
      w.kept.away = false;
      const out = await w.run(T + 25 * MIN, self);
      expect(out.note).toBeNull();
      expect(out.record).toMatchObject({ lv: 1, m: 'D' });
      expect(w.live.isActive()).toBe(true);
      expect(w.live.view().awaySince).toBeUndefined();
      expect(w.bat.writes).toHaveLength(writes);
      expect(w.kept.shadow).toBe(0);
      // T + 25 min = 14:36:30 UTC = 15:36 local.
      const backs = (): string[] =>
        w.problems().filter(t => /weer bereikbaar|reached again/.test(t));
      expect(backs()).toEqual([`15:36 – ${back}`]);
      // Not again at the next runs.
      await w.run(T + 30 * MIN, self);
      await w.run(T + 35 * MIN, self);
      expect(backs()).toHaveLength(1);
      expect(w.live.isActive()).toBe(true);
    });
  }
});

describe('Live never steered and the battery is away: as before', () => {
  it('waits without a fact, a message or a write, however long', async () => {
    const w = world();
    w.kept.away = true;
    const charge = plan(q0, Array<string>(12).fill('G2400'), 40);
    for (const m of [0, 5, 10, 15, 20, 30, 60]) {
      const out = await w.run(q0 + 90_000 + m * MIN, charge);
      expect(out).toEqual({ record: null, note: WAIT });
    }
    expect(w.said).toEqual([]);
    expect(w.bat.writes).toEqual([]);
    expect(w.live.isActive()).toBe(false);
    expect(w.live.isDue()).toBe(false);
    expect(w.live.view().awaySince).toBeUndefined();
    expect('awaySince' in w.live.view()).toBe(false);
    expect(w.kept.shadow).toBe(0);
    // Once it is there, Live starts as always.
    w.kept.away = false;
    const out = await w.run(q0 + 90_000 + 65 * MIN, charge);
    expect(out.record).toMatchObject({ lv: 1, m: 'H', sp: 2400 });
    expect(w.problems()).toEqual([]);
  });
});

describe('review of 0.5.9: the fact and the messages stay true', () => {
  it('the status drops the fact once the battery is there, before the next plan run', async () => {
    const { w, charge, T } = await charging();
    w.kept.away = true;
    await w.run(T, charge);
    expect(w.live.view().awaySince).toBe(T);
    w.kept.away = false;
    expect(w.live.view().awaySince).toBeUndefined();
    expect('awaySince' in w.live.view()).toBe(false);
    // Away again before a plan run saw it back: still the same outage.
    w.kept.away = true;
    expect(w.live.view().awaySince).toBe(T);
    w.kept.modeGone = true;
    w.kept.away = false;
    expect(w.live.view().awaySince).toBe(T);
  });

  it('a run without a plan that finds the battery ends the outage; the next one counts anew', async () => {
    const { w, charge, T } = await charging();
    w.kept.away = true;
    await w.run(T, charge);
    w.kept.away = false;
    await w.live.runWithoutPlan(T + 5 * MIN, 'device', CONFIG);
    expect(w.live.view().awaySince).toBeUndefined();
    w.kept.away = true;
    await w.run(T + 10 * MIN, charge);
    expect(w.live.view().awaySince).toBe(T + 10 * MIN);
    await w.run(T + 20 * MIN, charge);
    expect(w.problems().join('\n')).not.toMatch(/onbereikbaar/);
    await w.run(T + 25 * MIN, charge);
    expect(w.problems().filter(t => /onbereikbaar/.test(t))).toHaveLength(1);
  });

  it('back, but the first write is not confirmed: no “steers again” next to "lukte niet"', async () => {
    const w = world();
    const self = plan(q0, Array<string>(12).fill('SELF'), 40);
    await w.run(q0 + 90_000, self);
    await w.run(q0 + 390_000, self);
    const T = q0 + 690_000;
    w.kept.away = true;
    for (const m of [0, 5, 10, 15, 20]) await w.run(T + m * MIN, self);
    expect(w.problems()).toHaveLength(1);
    w.kept.away = false;
    w.bat.fail = true;
    const writes = w.bat.writes.length;
    const at = T + 25 * MIN;
    const charge = plan(at - (at % Q), Array<string>(12).fill('G2400'), 40);
    const out = await w.run(at, charge);
    expect(out.record).toMatchObject({ ok: 0 });
    expect(w.bat.writes).toHaveLength(writes + 1);
    const p = w.problems();
    // The outage and the failed write. Until 0.6.8 also the guard's warning
    // "the app did not steer for 30 minutes": it was waiting, as was said.
    expect(p).toHaveLength(2);
    expect(p[1]).toMatch(/lukte niet/);
    expect(p.join('\n')).not.toMatch(/weer bereikbaar/);
    expect(w.live.isActive()).toBe(true);
  });

  it('plan runs that fail during the outage keep the same books (since when, one message)', async () => {
    const { w, T } = await charging();
    const before = {
      due: w.kept.due,
      dueWrites: w.dueWrites.length,
      action: w.live.currentAction(40),
    };
    w.kept.away = true;
    for (const m of [0, 5, 10]) {
      await w.live.runWithoutPlan(T + m * MIN, 'device', CONFIG);
      expect(w.live.view().awaySince).toBe(T);
      expect(w.problems()).toEqual([]);
    }
    for (const m of [15, 20, 25]) {
      await w.live.runWithoutPlan(T + m * MIN, 'device', CONFIG);
    }
    expect(w.problems()).toEqual([
      `15:26 – De accu is al 15 minuten onbereikbaar en volgt nog zijn laatste opdracht: laden uit het net met 2.400 W. Kijk of hij stroom en wifi heeft, en kijk in de app van de fabrikant wat hij doet.`,
    ]);
    expect(w.live.view().awaySince).toBe(T);
    expect(w.live.isActive()).toBe(true);
    expect(w.live.isDue()).toBe(true);
    expect(w.kept.due).toBe(before.due);
    expect(w.dueWrites).toHaveLength(before.dueWrites);
    expect(w.live.currentAction(40)).toEqual(before.action);
    expect(w.bat.writes).toHaveLength(1);
    expect(w.kept.shadow).toBe(0);
    expect(w.fell).toEqual([]);
    // Back while there is still no plan: the safe state as before 0.5.9,
    // the fact is gone, and "back" is said once.
    w.kept.away = false;
    await w.live.runWithoutPlan(T + 30 * MIN, 'device', CONFIG);
    expect(w.bat.writes).toEqual([
      { kind: 'power', watts: 2400 },
      { kind: 'self', mode: 'device' },
    ]);
    expect(w.live.view().awaySince).toBeUndefined();
    const backs = (): string[] =>
      w.problems().filter(t => /weer bereikbaar/.test(t));
    expect(backs()).toEqual([
      `15:41 – De accu is weer bereikbaar en de app stuurt weer.`,
    ]);
    await w.live.runWithoutPlan(T + 35 * MIN, 'device', CONFIG);
    expect(backs()).toHaveLength(1);
  });

  it('a mix of plan runs that fail and that succeed is one outage', async () => {
    const { w, charge, T } = await charging();
    w.kept.away = true;
    await w.run(T, charge);
    await w.live.runWithoutPlan(T + 5 * MIN, 'device', CONFIG);
    await w.run(T + 10 * MIN, charge);
    expect(w.problems()).toEqual([]);
    await w.live.runWithoutPlan(T + 15 * MIN, 'device', CONFIG);
    await w.run(T + 20 * MIN, charge);
    expect(w.problems()).toHaveLength(1);
    expect(w.live.view().awaySince).toBe(T);
  });

  it('a Live that never steered keeps silent in a run without a plan', async () => {
    const w = world();
    w.kept.away = true;
    for (const m of [0, 15, 30]) {
      await w.live.runWithoutPlan(q0 + m * MIN, 'device', CONFIG);
    }
    expect(w.said).toEqual([]);
    expect(w.live.view().awaySince).toBeUndefined();
  });
});

describe('0.6.8: the battery is back, and Live looks at what it does', () => {
  const rows = (a: string, from = q0, n = 140): PlanResult =>
    plan(from, Array<string>(n).fill(a), 40);

  /** Live steers `act` for two runs; then the battery is away for `min`. */
  async function backAfter(
    act: string,
    min: number,
    before?: (w: ReturnType<typeof world>) => void
  ) {
    const w = world();
    const p = rows(act);
    await w.run(q0 + 90_000, p);
    await w.run(q0 + 390_000, p);
    const T = q0 + 690_000;
    const writes = w.bat.writes.length;
    w.kept.away = true;
    for (let m = 0; m < min; m += 5) await w.run(T + m * MIN, p);
    w.kept.away = false;
    before?.(w);
    const R = T + min * MIN;
    /** One look, `m` minutes after its return. */
    const look = (m: number, over: Partial<LiveRunInput> = {}) => {
      const at = R + m * MIN;
      // As the app does: a new plan every run, from the charge it reads.
      return w.run(at, rows(act, at - (at % Q)), over);
    };
    return { w, R, look, writes };
  }

  for (const act of ['G2400', 'HOLD'] as const) {
    for (const min of [15, 40, 230, 23 * 60]) {
      it(`${act}, away for ${min} minutes: goes on, writes nothing, at most one message`, async () => {
        const { w, look, writes } = await backAfter(act, min);
        const said = w.problems().length;
        for (const m of [0, 5, 10, 15]) {
          expect((await look(m)).note).toBeNull();
        }
        expect(w.live.isActive()).toBe(true);
        expect(w.fell).toEqual([]);
        expect(w.bat.writes).toHaveLength(writes);
        // Only after the message that it was away.
        expect(w.problems()).toHaveLength(said * 2);
      });
    }
  }

  it('away for more than a day in a hold: falls back as before', async () => {
    const { w, look } = await backAfter('HOLD', 24 * 60 + 10);
    expect((await look(0)).note).toMatch(/^terugval: de app heeft/);
    expect(w.live.isActive()).toBe(false);
    expect(w.problems().join('\n')).not.toMatch(/weer bereikbaar/);
  });

  it('more than a day on self-consumption: goes on, as it always did', async () => {
    const { w, look } = await backAfter('SELF', 24 * 60 + 10);
    expect((await look(0)).note).toBeNull();
    expect(w.live.isActive()).toBe(true);
    expect(w.problems()).toHaveLength(2);
  });

  it('the app itself did not look for 20 minutes: that still counts', async () => {
    for (const late of ['before', 'after'] as const) {
      const w = world();
      const p = rows('G2400');
      await w.run(q0 + 90_000, p);
      const T = q0 + 90_000 + (late === 'before' ? 20 : 5) * MIN;
      w.kept.away = true;
      await w.run(T, p);
      w.kept.away = false;
      const out = await w.run(T + (late === 'after' ? 20 : 5) * MIN, p);
      expect(out.note).toMatch(
        /^terugval: de app heeft de accu al 20 minuten niet aangestuurd/
      );
    }
  });

  for (const [act, real, why] of [
    ['G2400', -400, 'it delivers to the house'],
    ['G2400', 38, 'it does nothing'],
    ['HOLD', -400, 'it delivers to the house'],
  ] as const) {
    it(`${act}, but it lost its order in a power cycle (${why}): falls back after 10 minutes`, async () => {
      const { w, look, writes } = await backAfter(act, 40, x => {
        x.bat.real = real;
      });
      expect((await look(0)).note).toBeNull();
      expect((await look(5)).note).toBeNull();
      // Not sent again: the guard says what is wrong.
      expect(w.bat.writes).toHaveLength(writes);
      expect((await look(10)).note).toMatch(
        /^terugval: sinds \d\d:\d\d doet de accu iets anders/
      );
      expect(w.bat.writes.at(-1)).toEqual({ kind: 'self', mode: 'device' });
    });
  }

  it('a battery without its order that comes and goes is caught too', async () => {
    const w = world();
    const p = rows('HOLD');
    await w.run(q0 + 90_000, p);
    await w.run(q0 + 390_000, p);
    w.bat.real = -400;
    let k = 0;
    // Two looks, then away for one run, again and again.
    for (; k < 12 && w.live.isActive(); k++) {
      w.kept.away = k % 3 === 0;
      await w.run(q0 + 690_000 + k * 5 * MIN, p);
    }
    expect(w.live.isActive()).toBe(false);
    expect(k).toBeLessThanOrEqual(6);
  });

  for (const [act, real, away] of [
    ['HOLD', -400, 1],
    ['HOLD', 1538, 1],
    ['G800', -400, 1],
    ['HOLD', -400, 2],
    ['HOLD', -400, 3],
  ] as const) {
    it(`${act}, does ${real} W, seen for one run and away for ${away}, again and again: caught at the third look`, async () => {
      const w = world();
      const p = rows(act);
      await w.run(q0 + 90_000, p);
      await w.run(q0 + 390_000, p);
      w.bat.real = real;
      let looks = 0;
      for (let k = 0; k < 40 && w.live.isActive(); k++) {
        w.kept.away = k % (away + 1) !== away;
        if (!w.kept.away) looks++;
        await w.run(q0 + 690_000 + k * 5 * MIN, p);
      }
      expect(w.live.isActive()).toBe(false);
      expect(looks).toBe(3);
    });
  }

  it('what was seen before it went away does not count the time it was away', async () => {
    const w = world();
    const p = rows('G2400');
    await w.run(q0 + 90_000, p);
    // The plug already shows nothing (its power went), then it is away.
    w.bat.real = 0;
    await w.run(q0 + 390_000, p);
    w.kept.away = true;
    for (const m of [0, 5, 10, 15]) await w.run(q0 + 690_000 + m * MIN, p);
    w.kept.away = false;
    // Back, still starting up; five minutes later... it charges.
    expect((await w.run(q0 + 690_000 + 20 * MIN, p)).note).toBeNull();
    w.bat.real = null;
    expect((await w.run(q0 + 690_000 + 25 * MIN, p)).note).toBeNull();
    expect(w.live.isActive()).toBe(true);
  });

  it('back halfway a run, whose data are from before: looks at the next run', async () => {
    const { w, look, writes } = await backAfter('G2400', 40);
    const said = w.problems().length;
    const old = { dataAgeS: 2400 };
    const out = await look(0, old);
    expect(out).toEqual({
      record: null,
      note: 'live wacht: de accu is terug, maar zijn gegevens zijn nog oud',
    });
    expect(w.live.view().awaySince).toBeUndefined();
    expect(w.problems()).toHaveLength(said);
    expect((await look(5)).note).toBeNull();
    expect(w.live.isActive()).toBe(true);
    expect(w.bat.writes).toHaveLength(writes);
    expect(w.problems()).toHaveLength(said + 1);
  });

  it('its data stay old: waits once, then the guard falls back', async () => {
    const { w, look } = await backAfter('G2400', 40);
    await look(0, { dataAgeS: 2400 });
    const out = await look(5, { dataAgeS: 2700 });
    expect(out.note).toMatch(/^terugval: /);
    expect(w.live.isActive()).toBe(false);
  });

  it('the charge block ended while it was away: told to hold at once', async () => {
    const { w, R } = await backAfter('G2400', 40);
    const hold = rows('HOLD', R - (R % Q));
    const out = await w.run(R, hold);
    expect(out.record).toMatchObject({ m: 'H', sp: 0 });
    expect(w.bat.writes.at(-1)).toEqual({ kind: 'power', watts: 0 });
    expect(w.live.isActive()).toBe(true);
  });

  for (const act of ['SELF', 'HOLD'] as const) {
    it(`${act}, an empty battery that sleeps: no order, no fault`, async () => {
      const { w, look, writes } = await backAfter(act, 40, x => {
        x.bat.soc = 0;
        x.bat.real = 38;
      });
      for (let m = 0; m <= 60; m += 5) {
        expect((await look(m)).note).toBeNull();
      }
      expect(w.bat.writes).toHaveLength(writes);
      expect(w.problems()).toHaveLength(2);
    });

    // On self-consumption safety net 3 looks from 20 % on (`exec.ts`).
    const top = act === 'SELF' ? 19 : 23;
    for (const first of [2, 12]) {
      it(`${act}, it charges itself from ${first} % to ${top} % after a power cycle: left alone, no fault`, async () => {
        // 23-12-2026: 2 480 W for 39 minutes, some 2.6 % per 5 minutes.
        const { w, look, writes } = await backAfter(act, 40, x => {
          x.bat.real = 2480;
        });
        let m = 0;
        for (let soc = first; soc < top; soc += 2.6, m += 5) {
          w.bat.soc = Math.round(soc);
          expect((await look(m)).note).toBeNull();
        }
        w.bat.real = act === 'SELF' ? -400 : 38;
        for (const k of [0, 5, 10]) {
          expect((await look(m + k)).note).toBeNull();
        }
        expect(w.bat.writes).toHaveLength(writes);
        expect(w.live.isActive()).toBe(true);
        // Away and back; nothing about the charge.
        expect(w.problems()).toHaveLength(2);
      });
    }

    it(`${act}, that charge goes on above 25 %: not left alone any more`, async () => {
      const { w, look, writes } = await backAfter(act, 40, x => {
        x.bat.real = 2480;
      });
      for (let m = 0; m <= 45 && w.live.isActive(); m += 5) {
        w.bat.soc = 12 + Math.round(m * 0.52);
        await look(m);
      }
      // A hold: the guard falls back. Self-consumption: told to hold first.
      expect(w.bat.writes[writes]).toEqual(
        act === 'HOLD'
          ? { kind: 'self', mode: 'device' }
          : { kind: 'power', watts: 0 }
      );
    });
  }

  it('SELF, a charge by itself that passes 20 %: told to hold, as without an outage', async () => {
    const { w, look, writes } = await backAfter('SELF', 40, x => {
      x.bat.real = 2480;
      x.bat.soc = 17;
    });
    expect((await look(0)).note).toBeNull();
    expect(w.bat.writes).toHaveLength(writes);
    for (const m of [5, 10, 15]) {
      w.bat.soc = 20 + (m - 5) / 2;
      await look(m);
    }
    expect(w.bat.soc).toBeLessThanOrEqual(25);
    expect(w.bat.writes[writes]).toEqual({ kind: 'power', watts: 0 });
  });

  it('HOLD after a charge of the app that goes on: no protection charge', async () => {
    const { w, R } = await backAfter('G600', 15, x => {
      x.bat.soc = 11;
    });
    const at = (m: number, act: string) =>
      w.run(R + m * MIN, rows(act, R + m * MIN - ((R + m * MIN) % Q)));
    await at(0, 'G600');
    // It confirms the hold, but charges on.
    w.bat.real = 638;
    await at(5, 'HOLD');
    expect(w.bat.writes.at(-1)).toEqual({ kind: 'power', watts: 0 });
    await at(10, 'HOLD');
    await at(15, 'HOLD');
    expect(w.live.isActive()).toBe(true);
    expect((await at(20, 'HOLD')).note).toMatch(
      /^terugval: sinds \d\d:\d\d doet de accu iets anders/
    );
  });

  it('a hold that was lost, storing the sun at 20 %: no protection charge', async () => {
    const { w, look } = await backAfter('HOLD', 40, x => {
      x.bat.soc = 20;
      x.bat.real = 900;
    });
    for (const m of [0, 5, 10]) await look(m, { p1W: 0 });
    expect(w.live.isActive()).toBe(false);
  });

  it('long after its return, a charge by itself at 12 % is a deviation', async () => {
    const { w, look } = await backAfter('HOLD', 40);
    for (let m = 0; m <= 30; m += 5) await look(m);
    w.bat.soc = 12;
    w.bat.real = 2480;
    for (const m of [35, 40, 45]) await look(m);
    expect(w.live.isActive()).toBe(false);
  });
});
