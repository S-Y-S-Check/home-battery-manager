import { afterEach, describe, expect, it } from 'vitest';
import { ID, MIN, world } from '../../test/set-world';
import { setTone } from './text-lang';
import { usualWords, WORDS_META } from './wording';
import { WORDINGS } from './wordings';

/**
 * 0.6.11: other words for a message never cost an order for the battery. The
 * guard of the group makes its message before the ceiling is written, so its
 * words are kept after that, and a failure in them (the database, the list of
 * words) changes nothing in what the battery gets.
 */

const GROUP = { shared: true, amps: 16, plugs: ['wm'], intervene: true };
const DAYS = ['ma', 'di', 'wo', 'do', 'vr', 'za', 'zo'];

/** The battery charges at 2 400 W next to a washing machine. */
const FULL: Record<string, number> = {
  [`${ID.sock}/measure_power`]: 2400,
  [`${ID.p1}/measure_power`]: 4900,
  'wm/measure_power': 2286,
};
const QUIET: Record<string, number> = {
  [`${ID.sock}/measure_power`]: 1190,
  [`${ID.p1}/measure_power`]: 1500,
  'wm/measure_power': 5,
};

type Fault = 'none' | 'database' | 'words';

/** A plan run, the group over its limit, and back once there is room. */
async function evening(mode: 'shadow' | 'live', fault: Fault) {
  const x = world({ mode, group: GROUP });
  const log: string[] = [];
  const { w, s } = x;
  // Live charges in this quarter: a setpoint of the week schedule.
  x.settings.set('emsSchedule', {
    base: 'ems',
    blocks: [
      {
        days: DAYS,
        from: '00:00',
        to: '06:00',
        action: { kind: 'charge', w: 2400 },
      },
    ],
  });
  await x.run(1);
  const setMeta = s.setMeta.bind(s);
  s.setMeta = (key, value): void => {
    if (key === WORDS_META) {
      log.push('words');
      if (fault === 'database') throw new Error('database or disk is full');
    }
    setMeta(key, value);
  };
  const push = w.a.writes.push.bind(w.a.writes);
  w.a.writes.push = (...cmds): number => {
    log.push(...cmds.map(c => (c.kind === 'power' ? `${c.watts} W` : c.mode)));
    return push(...cmds);
  };
  for (const values of [FULL, QUIET]) {
    for (let m = 0; m < 12; m++) {
      await x.service.groupMinute(key => values[key]);
      w.now += MIN;
    }
  }
  x.service.stop();
  return { writes: [...w.a.writes], log, said: x.said.map(([kind]) => kind) };
}

describe('the guard of the group and the words of its message', () => {
  afterEach(() => setTone('plain'));

  for (const mode of ['shadow', 'live'] as const) {
    for (const tone of ['plain', 'fun']) {
      it(`the ceiling does not wait for the words (${mode}, ${tone})`, async () => {
        setTone(tone);
        const { log } = await evening(mode, 'none');
        const cap = log.indexOf('1150 W');
        expect(cap, log.join(', ')).toBeGreaterThanOrEqual(0);
        expect(log.slice(0, cap)).not.toContain('words');
        expect(log[cap + 1]).toBe('words');
      });

      it(`a failure in the words: the same orders and messages (${mode}, ${tone})`, async () => {
        setTone(tone);
        const good = await evening(mode, 'none');
        const full = await evening(mode, 'database');
        const lists = WORDINGS as unknown as Record<string, unknown>;
        const kept = { ...lists };
        try {
          for (const slot of Object.keys(kept)) delete lists[slot];
          const none = await evening(mode, 'words');
          for (const bad of [full, none]) {
            expect(bad.writes).toEqual(good.writes);
            expect(bad.said).toEqual(good.said);
          }
        } finally {
          Object.assign(lists, kept);
        }
        expect(good.said).toContain('group');
      });
    }
  }
});

describe('a night of Live with other words', () => {
  afterEach(() => setTone('plain'));
  /** Charge, hold, help the house and supply, a quarter or two each. */
  const NIGHT = [
    ['00:15', '00:45', { kind: 'charge', w: 2400 }],
    ['00:45', '01:00', { kind: 'charge', w: 1200 }],
    ['01:00', '01:30', { kind: 'strategy', strategy: 'hold' }],
    ['01:30', '02:00', { kind: 'strategy', strategy: 'self' }],
    ['02:00', '02:15', { kind: 'discharge', w: 600 }],
    ['02:15', '02:45', { kind: 'strategy', strategy: 'hold' }],
    ['02:45', '03:15', { kind: 'charge', w: 2400 }],
    ['03:15', '03:45', { kind: 'discharge', w: 800 }],
    ['03:45', '04:15', { kind: 'strategy', strategy: 'hold' }],
    ['04:15', '05:00', { kind: 'strategy', strategy: 'self' }],
  ] as const;

  async function night(words: 'usual' | 'turning' | 'failing') {
    const x = world({ mode: 'live', group: GROUP });
    x.settings.set('emsSchedule', {
      base: 'ems',
      blocks: NIGHT.map(([from, to, action]) => ({
        days: DAYS,
        from,
        to,
        action,
      })),
    });
    // The words of 0.6.10.
    const usual = (): void => {
      if (words !== 'usual') return;
      x.service.words.message = make => make(usualWords);
    };
    usual();
    const setMeta = x.s.setMeta.bind(x.s);
    x.s.setMeta = (key, value): void => {
      if (key === WORDS_META && words === 'failing') throw new Error('locked');
      setMeta(key, value);
    };
    const orders: unknown[] = [];
    const moments: unknown[] = [];
    for (let m = 0; m < 5 * 60; m++) {
      if (m === 100) setTone('fun');
      if (m === 200) setTone('plain');
      if (m === 150) {
        x.service.stop();
        x.restart();
        usual();
      }
      if (m % 5 === 0) await x.run(0);
      const busy = m >= 25 && m < 40;
      await x.service.groupMinute(key =>
        key === 'wm/measure_power'
          ? busy
            ? 2286
            : 5
          : key === `${ID.sock}/measure_power`
            ? x.w.a.mode === 'homey'
              ? x.w.a.tp
              : x.w.a.sockW
            : 900
      );
      for (const c of x.w.a.writes.splice(0)) orders.push([m, c]);
      for (const [kind] of x.said.slice(moments.length))
        moments.push([m, kind]);
      x.w.now += MIN;
    }
    x.service.stop();
    return { orders, moments, texts: x.said.map(([, t]) => t) };
  }

  it('the same orders and messages at the same moments', async () => {
    const usual = await night('usual');
    const turning = await night('turning');
    const failing = await night('failing');
    for (const x of [turning, failing]) {
      expect(x.orders).toEqual(usual.orders);
      expect(x.moments).toEqual(usual.moments);
    }
    expect(usual.orders.length).toBeGreaterThan(8);
    expect(usual.moments.length).toBeGreaterThan(8);
    // And they did turn.
    expect(turning.texts).not.toEqual(usual.texts);
  });
});
