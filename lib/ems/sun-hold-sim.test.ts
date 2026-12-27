import { beforeAll, describe, expect, it } from 'vitest';
import {
  clear,
  house,
  MIN,
  Q,
  rng,
  runSun,
  type SunWorldOptions,
} from '../../test/sun-world';
import { LiveSteer } from './live';
import { SUN_HOLD_META, SunHoldRun } from './sun-hold-run';

/**
 * 0.6.7 (M8): whole days of "store the sun while holding" under Live, with a
 * battery that is slow, loses commands or answers late (`test/sun-world.ts`).
 * That it takes up a roof surplus at all is an assumption there.
 */
type Out = Awaited<ReturnType<typeof runSun>>;
const D0 = Date.parse('2027-04-10T03:00:00Z');
const D1 = Date.parse('2027-04-10T20:00:00Z');
const at = (hm: string): number => Date.parse(`2027-04-10T${hm}:00Z`);

const roof = (ms: number): number => 2000 * clear(ms);
/** Clouds: every `len` minutes another share of the clear sky. */
const clouds =
  (len: number, most = 1, sky = 0) =>
  (ms: number): number => {
    const r = rng(
      Math.floor((ms - D0) / (len * MIN)) * 7919 + len + sky * 104_729
    );
    return roof(ms) * r() * most;
  };
const BASE = { startMs: D0, endMs: D1, roof, house, soc: 40 };

const day = (over: Partial<SunWorldOptions> = {}, on = true): Promise<Out> =>
  runSun({ ...BASE, on, ...over });

/** What must be true of every day, whatever went wrong. */
function sane(o: Out, evening = true): void {
  expect(o.errors).toEqual([]);
  // Six switches an hour; a command that is asked again comes on top.
  const starts = o.view.rows.map(r => r.on);
  for (const t of starts) {
    const hour = starts.filter(x => x >= t && x < t + 60 * MIN);
    expect(hour.length).toBeLessThanOrEqual(3);
  }
  const ends = o.view.rows.map(r => r.off);
  for (const [i, on] of starts.entries()) {
    const before = ends[i + 1];
    if (before != null) expect(on - before).toBeGreaterThanOrEqual(5 * MIN);
  }
  // In the evening the battery holds again, and Live still steers.
  if (evening) expect(o.phase).toBe('idle');
}

describe('sun-hold: a day in the simulator', () => {
  it('a clear spring day with 2 kW on the roof', async () => {
    const off = await day({}, false);
    const on = await day();
    sane(on);
    expect(off.writes).toEqual([]);
    expect(off.exportKwh).toBeGreaterThan(10);
    // Until the battery is full, nearly everything goes in.
    expect(on.exportKwh).toBeLessThan(off.exportKwh - 4);
    expect(on.storedKwh).toBeGreaterThan(4);
    expect(on.wrongKwh).toBeLessThan(0.15);
    expect(on.soc).toBeGreaterThan(95);
    expect(on.writes.length).toBeLessThanOrEqual(10);
    expect(on.view.rows.some(r => r.why === 'full')).toBe(true);
    expect(on.said).toEqual([]); // no message per switch
    expect(on.active).toBe(true);
    // The page's own count agrees with what flowed.
    const d = on.view.days[0]!;
    expect(d.in / 1000).toBeCloseTo(on.storedKwh, 1);
    expect(d.out / 1000).toBeCloseTo(on.wrongKwh, 1);
    expect(d.exp / 1000).toBeCloseTo(on.exportKwh, 1);
    expect(on.records).toContainEqual(expect.objectContaining({ sun: 1 }));
  });

  it('a grey day: nothing to store, nothing written', async () => {
    const on = await day({ roof: ms => roof(ms) * 0.15 });
    sane(on);
    expect(on.writes).toEqual([]);
    expect(on.view.rows).toEqual([]);
  });

  it.each([1, 3, 6])('fast clouds, another sky every %i minutes', async len => {
    const sky = { roof: clouds(len) };
    const off = await day(sky, false);
    const on = await day(sky);
    sane(on);
    expect(on.exportKwh).toBeLessThan(off.exportKwh * 0.6);
    expect(on.wrongKwh).toBeLessThan(0.5);
    expect(on.storedKwh).toBeGreaterThan(on.wrongKwh * 5);
    expect(on.busiest).toBeLessThanOrEqual(6);
    expect(on.said).toEqual([]);
  });

  it('the evening: back within minutes once the sun is gone', async () => {
    const on = await day({
      startMs: at('15:00'),
      endMs: at('20:00'),
      roof: ms => (ms < at('16:00') ? 900 : 0),
    });
    sane(on);
    const row = on.view.rows[0]!;
    expect(row.why).toBe('short');
    expect(row.off! - at('16:00')).toBeLessThanOrEqual(3 * MIN);
    // Somebody cooks: 2,5 minutes at the 1 100 W of the battery.
    expect(on.wrongKwh).toBeLessThan(0.05);
    expect(on.lowest).toBeGreaterThan(39.5);
  });

  it('at the backup reserve: no flicker, and hardly under it', async () => {
    const on = await day({
      soc: 30,
      reserve: 30,
      roof: clouds(6, 0.6),
    });
    sane(on);
    expect(on.view.rows.length).toBeGreaterThan(2);
    expect(on.lowest).toBeGreaterThan(29.3);
    expect(on.soc).toBeGreaterThan(30);
    expect(on.busiest).toBeLessThanOrEqual(6);
  });

  it('a battery that is nearly full stops at full', async () => {
    const on = await day({ soc: 96 });
    sane(on);
    expect(on.view.rows.at(-1)?.why).toBe('full');
    expect(on.view.rows.length).toBeLessThanOrEqual(3);
  });

  it('lost commands: asked again every minute until the battery holds', async () => {
    // The first two commands back to hold go nowhere, one without a word.
    const evening = {
      startMs: at('15:00'),
      endMs: at('19:00'),
      roof: (ms: number) => (ms < at('16:00') ? 900 : 0),
    };
    const on = await day({
      ...evening,
      fate: n => (n === 1 ? 'silent' : n === 2 ? 'lost' : 'ok'),
    });
    sane(on);
    expect(on.writes.map(w => w.cmd.kind)).toEqual([
      'self',
      'power',
      'power',
      'power',
    ]);
    const [, a, b, c] = on.writes.map(w => w.at);
    expect(b! - a!).toBeLessThanOrEqual(MIN + 1);
    expect(c! - b!).toBeLessThanOrEqual(MIN + 1);
    expect(on.said).toEqual([]);
    expect(on.wrongKwh).toBeLessThan(0.08);
    // Six in a row: said once, and once that it holds after all.
    const bad = await day({
      ...evening,
      fate: n => (n >= 1 && n <= 6 ? 'silent' : 'ok'),
    });
    sane(bad);
    expect(bad.said).toHaveLength(2);
    expect(bad.said[0]).toMatch(
      /moet zijn lading weer bewaren, maar bevestigt dat niet/
    );
    expect(bad.said[1]).toMatch(/de accu bewaart zijn lading weer/);
    expect(bad.active).toBe(true);
    // Without an answer for an hour: the app keeps asking, Live goes on.
    const deaf = await day({
      ...evening,
      fate: n => (n >= 1 && n <= 60 ? 'lost' : 'ok'),
    });
    expect(deaf.active).toBe(true);
    expect(deaf.said).toHaveLength(2);
    expect(deaf.tile).toEqual({ m: 'homey', tp: 0 });
    // It says yes and does not do it: then the guard's own rule wins, as
    // for every hold the battery does not keep.
    const no = await day({
      ...evening,
      fate: n => (n >= 1 && n <= 40 ? 'silent' : 'ok'),
    });
    expect(no.mode).toBe('shadow');
    expect(no.said.at(-1)).toMatch(/^\d\d:\d\d – Live is gestopt: /);
  });

  it('answered but not done, on a battery that cannot be read back: asked twice', async () => {
    // The first hold after the sun goes nowhere; the plug says 0 W just then.
    const on = await day({
      startMs: at('15:00'),
      endMs: at('19:00'),
      roof: ms => (ms < at('16:00') ? 900 : ms < at('16:04') ? 340 : 0),
      house: () => 400,
      fate: n => (n === 1 ? 'unseen' : 'unread'),
    });
    sane(on);
    expect(on.writes.map(w => w.cmd.kind)).toEqual(['self', 'power', 'power']);
    expect(on.mode).toBe('live');
    expect(on.wrongKwh).toBeLessThan(0.04);
    expect(on.said).toEqual([]);
  });

  it('a lost command to store: nothing is stored, and it holds', async () => {
    const on = await day({ fate: n => (n % 3 === 0 ? 'silent' : 'ok') });
    sane(on);
    expect(on.view.rows.some(r => r.why === 'lost')).toBe(true);
    expect(on.said).toEqual([]);
  });

  it('late answers: a command that worked without an answer is undone', async () => {
    const on = await day({ fate: n => (n % 3 === 0 ? 'late' : 'ok') });
    sane(on);
    expect(on.wrongKwh).toBeLessThan(0.2);
    expect(on.tile).toEqual({ m: 'homey', tp: 0 });
  });

  it.each(['ok', 'unread'] as const)(
    'a switch that takes 3,5 minutes (%s)',
    async fate => {
      const sky = { roof: clouds(6), delayS: 210, fate: () => fate };
      const off = await day({ roof: clouds(6) }, false);
      const on = await day(sky);
      sane(on);
      expect(on.exportKwh).toBeLessThan(off.exportKwh * 0.6);
      expect(on.wrongKwh).toBeLessThan(0.7);
      expect(on.said).toEqual([]);
      expect(on.active).toBe(true);
    }
  );

  describe('the plug of the battery hangs', () => {
    /** At the value it has from `hm` on. */
    const from = (hm: string) => {
      let at0: number | null = null;
      return (ms: number, real: number): number => {
        if (ms < at(hm)) return real;
        return (at0 ??= real);
      };
    };
    // Stored since the morning, and in the evening the house needs it.
    const part = {
      startMs: at('08:00'),
      endMs: at('20:00'),
      house: () => 400,
    };

    it('while it stores: it holds within minutes, and gives nothing away', async () => {
      const on = await day({ ...part, plugSeen: from('09:30') });
      const row = on.view.rows[0]!;
      expect(row.why).toBe('data');
      expect(row.off! - at('09:30')).toBeLessThanOrEqual(7 * MIN);
      expect(on.wrongKwh).toBeLessThan(0.03);
      // The hold after it: the old charge on the plug is no deviation.
      expect(on.active).toBe(true);
      expect(on.mode).toBe('live');
      // Said after a quarter of an hour, and no more than every 6 hours.
      expect(on.said).toHaveLength(2);
      for (const t of on.said)
        expect(t).toMatch(/stekker van de accu lijkt te hangen/);
      expect(on.tile).toEqual({ m: 'homey', tp: 0 });
    });

    /** The longest time (minutes) it fed the house, up to the last command. */
    const longest = (o: Out): number => {
      let run = 0;
      const last = o.writes.at(-1)!.at;
      return Math.max(
        ...o.trace
          .filter(x => x.at <= last)
          .map(x => (run = x.w < -50 ? run + 1 : 0))
      );
    };

    it('at its rest value all day: never long at the cost of the battery', async () => {
      const weak = { house: () => 350, roof: clouds(4, 0.35), delayS: 45 };
      for (const seed of [1, 2, 3]) {
        const on = await day({ ...weak, seed, plugSeen: () => 37 });
        sane(on);
        expect(on.view.rows.length).toBeGreaterThan(3);
        expect(longest(on)).toBeLessThanOrEqual(6);
      }
    });

    it('and jumps back to that value now and then: Live goes on', async () => {
      let w: number | null = null;
      const on = await day({
        ...part,
        endMs: at('13:00'),
        // One look in 14 it shows the real value.
        plugSeen: (ms, real) => {
          if (ms < at('09:30')) return real;
          w ??= real;
          return Math.floor(ms / MIN) % 14 === 0 ? real : w;
        },
      });
      expect(on.view.rows.some(r => r.off !== null)).toBe(true);
      expect(on.mode).toBe('live');
      expect(on.said.filter(t => /Live is gestopt/.test(t))).toEqual([]);
    });

    it('and a later hold goes wrong: told, and the guard sees it by the charge', async () => {
      // Hangs since the sun was stored; the hold after a quarter of
      // self-consumption in the evening is answered and never done.
      const late = at('17:00');
      let now = 0;
      const on = await day({
        ...part,
        soc: 60,
        plugSeen: from('09:30'),
        plan: q => (q === late ? 'SELF' : 'HOLD'),
        roof: ms => roof((now = ms)),
        fate: (_n, cmd) =>
          cmd.kind === 'power' && now >= late ? 'unseen' : 'unread',
      });
      expect(
        on.said.some(t => /stekker van de accu lijkt te hangen/.test(t))
      ).toBe(true);
      expect(on.mode).toBe('shadow');
      expect(on.said.at(-1)).toMatch(/^\d\d:\d\d – Live is gestopt: /);
      // Before: until the end of the evening, without a word.
      expect(longest(on)).toBeLessThanOrEqual(45);
      expect(on.writes.at(-1)!.at).toBeLessThan(at('18:00'));
    });

    it('a battery that charges by itself in that hold is still seen', async () => {
      const hung = from('09:30');
      const on = await day({
        ...part,
        endMs: at('12:00'),
        // Moves again 20 minutes later, and shows a charge.
        plugSeen: (ms, real) =>
          ms < at('09:50') ? hung(ms, real) : 1500 + ((ms / MIN) % 7),
      });
      expect(on.mode).toBe('shadow');
      expect(on.said.at(-1)).toMatch(/^\d\d:\d\d – Live is gestopt: /);
    });
  });

  it('at the reserve a slow battery stays within 1,5 % of it', async () => {
    let lowest = 99;
    for (const len of [2, 3, 6]) {
      for (let seed = 1; seed <= 4; seed++) {
        const on = await day({
          seed,
          soc: 30,
          reserve: 30,
          delayS: 210,
          roof: clouds(len, 1, seed),
        });
        lowest = Math.min(lowest, on.lowest);
      }
    }
    expect(lowest).toBeLessThan(30); // it did help the house
    expect(lowest).toBeGreaterThanOrEqual(28.5);
  });

  it('a weak sun with clouds and a slow battery: hardly less charge than holding', async () => {
    let more = 0;
    let wrong = 0;
    for (let seed = 1; seed <= 8; seed++) {
      const on = await day({
        seed,
        delayS: 210,
        roof: clouds(4, 0.35, seed),
        // Something of 600 W now and then.
        house: ms =>
          house(ms) + (rng(Math.floor(ms / (11 * MIN)))() < 0.35 ? 600 : 0),
      });
      more += ((on.soc - 40) / 100) * 7.2;
      wrong += on.wrongKwh;
    }
    // Without `poorSun`: 0,11 kWh less, and 0,24 kWh given away.
    expect(more / 8).toBeGreaterThan(-0.08);
    expect(wrong / 8).toBeLessThan(0.15);
  });

  it('a hold that was done without an answer is no other hand', async () => {
    for (const n0 of [1, 3]) {
      const on = await day({
        roof: clouds(6),
        fate: n => (n % 4 === n0 ? 'unsaid' : 'ok'),
      });
      sane(on);
      expect(on.writes.some(w => w.fate === 'unsaid')).toBe(true);
      expect(on.said).toEqual([]);
      expect(on.tile).toEqual({ m: 'homey', tp: 0 });
    }
  });

  describe('a restart while it stores', () => {
    let first: Out;
    beforeAll(async () => {
      first = await day();
    });

    it('of 4 minutes: it goes on, without a command', async () => {
      const t = first.view.rows.at(-1)!.on + 30 * MIN;
      const on = await day({ restart: [t, t + 4 * MIN] });
      sane(on);
      expect(on.writes.map(w => w.at)).toEqual(first.writes.map(w => w.at));
    });

    it('of 25 minutes: first back to holding, then again', async () => {
      const t = first.view.rows.at(-1)!.on + 30 * MIN;
      const on = await day({ restart: [t, t + 25 * MIN] });
      sane(on);
      expect(on.view.rows.map(r => r.why)).toContain('restart');
      const back = on.writes.find(w => w.at > t)!;
      expect(back.cmd).toEqual({ kind: 'power', watts: 0 });
      expect(back.at - (t + 25 * MIN)).toBeLessThanOrEqual(5 * MIN);
      expect(on.storedKwh).toBeGreaterThan(3);
    });

    it('while it goes back: the app still sees to it', async () => {
      const t = at('16:00');
      const on = await day({
        startMs: at('15:00'),
        endMs: at('18:00'),
        roof: ms => (ms < t ? 900 : 0),
        fate: n => (n >= 1 && n <= 4 ? 'silent' : 'ok'),
        restart: [t + 5 * MIN, t + 8 * MIN],
      });
      sane(on);
      expect(on.writes.at(-1)!.cmd).toEqual({ kind: 'power', watts: 0 });
      expect(on.writes.at(-1)!.at - t).toBeLessThan(20 * MIN);
      expect(on.wrongKwh).toBeLessThan(0.15);
    });
  });

  it('Live off in between: self-consumption, as always, and nothing after it', async () => {
    const on = await day({ liveOffMs: at('10:00') });
    expect(on.active).toBe(false);
    expect(on.phase).toBe('idle');
    expect(on.tile.m).toBe('self');
    expect(on.due).toBe('');
    expect(on.writes.at(-1)!.at).toBeLessThanOrEqual(at('10:05'));
    expect(on.view.rows[0]?.why).toMatch(/live|full/);
  });

  it('the option off in between: back to holding within the minute', async () => {
    const t = at('08:30');
    const on = await day({ on: ms => ms < t, startMs: at('07:00') });
    expect(on.view.rows).toHaveLength(1);
    expect(on.view.rows[0]?.why).toBe('off');
    expect(on.view.rows[0]!.off! - t).toBeLessThanOrEqual(MIN);
    expect(on.writes.map(w => w.cmd.kind)).toEqual(['self', 'power']);
    expect(on.phase).toBe('idle');
  });

  it('another quarter of the plan ends it with its own command', async () => {
    const charge = at('09:00');
    const on = await day({
      startMs: at('08:00'),
      endMs: at('11:00'),
      plan: q => (q >= charge && q < charge + 2 * Q ? 'G1200' : 'HOLD'),
    });
    sane(on, false);
    const kinds = on.writes.map(w =>
      w.cmd.kind === 'self' ? 'self' : w.cmd.watts > 0 ? 'charge' : 'hold'
    );
    // Straight from storing to charging; no hold in between.
    expect(kinds.slice(0, 2)).toEqual(['self', 'charge']);
    const first = on.view.rows.at(-1)!;
    expect(first.why).toBe('plan');
    // Never in a charge quarter.
    for (const r of on.view.rows) {
      expect(r.on < charge || r.on >= charge + 2 * Q).toBe(true);
    }
    expect(on.said.length).toBeGreaterThan(0); // the plan's own switches
  });

  it('data that get old end it, and the guard then does what it always did', async () => {
    const t = at('08:30');
    const on = await day({
      startMs: at('07:30'),
      endMs: at('09:00'),
      dataAgeS: ms => (ms >= t ? 300 : 5),
    });
    expect(on.view.rows[0]?.why).toBe('data');
    expect(on.view.rows[0]!.off! - t).toBeLessThanOrEqual(MIN);
    expect(on.mode).toBe('shadow');
    expect(on.said.at(-1)).toMatch(/^\d\d:\d\d – Live is gestopt: /);
  });

  it('a grid meter that is gone, or hangs, ends it', async () => {
    const t = at('08:30');
    const part = { startMs: at('07:30'), endMs: at('09:30') };
    const gone = await day({
      ...part,
      p1Seen: ms => (ms >= t ? null : undefined),
    });
    expect(gone.view.rows[0]).toMatchObject({ why: 'data' });
    expect(gone.phase).toBe('idle');
    const hung = await day({
      ...part,
      p1Seen: ms => (ms >= t ? -340 : undefined),
    });
    expect(hung.view.rows[0]).toMatchObject({ why: 'meter' });
    expect(hung.view.rows).toHaveLength(1); // it does not begin on it either
  });

  it('without its look of every minute the plan run ends it', async () => {
    const t = at('08:30');
    const on = await day({
      startMs: at('07:30'),
      endMs: at('09:30'),
      blindMs: t,
    });
    expect(on.view.rows[0]?.why).toBe('data');
    expect(on.view.rows[0]!.off! - t).toBeLessThanOrEqual(10 * MIN);
    expect(on.tile).toEqual({ m: 'homey', tp: 0 });
  });

  it('the group nearly full ends it, and it waits for room', async () => {
    const t = at('08:30');
    const on = await day({
      startMs: at('07:30'),
      endMs: at('10:00'),
      // 16 A, 200 W kept free; a machine of 2 900 W for half an hour.
      room: (ms, w) => 3480 - w - (ms >= t && ms < t + 30 * MIN ? 2900 : 0),
    });
    sane(on, false);
    const first = on.view.rows.at(-1)!;
    expect(first.why).toBe('group');
    expect(first.off! - t).toBeLessThanOrEqual(MIN);
    for (const r of on.view.rows) {
      expect(r.on < t || r.on >= t + 30 * MIN || r.w <= 580).toBe(true);
    }
  });

  it('a battery that takes nothing up: tried once an hour, and shown', async () => {
    const on = await day({ deaf: true });
    sane(on);
    expect(new Set(on.view.rows.map(r => r.why))).toEqual(new Set(['nothing']));
    expect(on.view.rows.every(r => r.in < 1 && r.exp > 0)).toBe(true);
    expect(on.busiest).toBeLessThanOrEqual(2);
    expect(on.said).toEqual([]);
  });

  it('Sunpura AI chosen for self-consumption: the sun is stored without AI, and Live gives back with AI', async () => {
    const on = await day({
      selfMode: 'device',
      startMs: at('07:30'),
      endMs: at('09:00'),
      liveOffMs: at('08:30'),
    });
    expect(on.writes.map(w => w.cmd)).toEqual([
      { kind: 'self', mode: 'self' },
      { kind: 'self', mode: 'device' },
    ]);
    expect(on.due).toBe('');
  });
});

describe('sun-hold: switched off, Live is as it was', () => {
  it('the same commands, records, messages and kept texts as without it', async () => {
    // LiveSteer without the option at all, on the same days.
    const proto = LiveSteer.prototype as unknown as {
      sunSeen: (...a: unknown[]) => boolean;
      sunMinute: (...a: unknown[]) => Promise<void>;
    };
    const { sunSeen, sunMinute } = proto;
    const runs = SunHoldRun.prototype as unknown as {
      oldPlug: (...a: unknown[]) => boolean;
    };
    const { oldPlug } = runs;
    let fell = 0;
    const acts = ['HOLD', 'SELF', 'G600', 'G2400', 'D800'];
    for (let seed = 1; seed <= 6; seed++) {
      const over: Partial<SunWorldOptions> = {
        seed,
        roof: clouds(seed),
        plan: q => {
          const r = rng(q / Q + seed);
          return acts[Math.floor(r() ** 2 * acts.length)]!;
        },
        fate: n => (n % 5 === seed % 5 ? 'late' : n % 7 === 3 ? 'lost' : 'ok'),
        restart: [at('09:10'), at('09:10') + seed * 3 * MIN],
        selfMode: seed % 2 ? 'self' : 'device',
        // A plug that hangs at a charge: the guard acts on it as always.
        ...(seed > 3
          ? { plugSeen: (ms: number) => (ms > at('12:00') ? 843 : undefined) }
          : {}),
      };
      const off = await day(over, false);
      proto.sunSeen = () => false;
      proto.sunMinute = async () => undefined;
      runs.oldPlug = () => false;
      let without: Out;
      try {
        without = await day(over, false);
      } finally {
        proto.sunSeen = sunSeen;
        proto.sunMinute = sunMinute;
        runs.oldPlug = oldPlug;
      }
      fell += off.mode === 'shadow' ? 1 : 0;
      expect(off.writes.length).toBeGreaterThan(5);
      expect(JSON.stringify(off)).toBe(JSON.stringify(without));
      expect(off.metaWrites.filter(([k]) => k === SUN_HOLD_META)).toEqual([]);
    }
    expect(fell).toBeGreaterThan(0);
  });
});
