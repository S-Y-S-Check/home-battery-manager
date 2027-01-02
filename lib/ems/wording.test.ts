import { afterEach, describe, expect, it } from 'vitest';
import { switchedText } from './live-say';
import { setTone } from './text-lang';
import {
  nextWording,
  usualWords,
  WORDS_META,
  Wordings,
  type MetaStore,
} from './wording';
import { WORDINGS, type Slot } from './wordings';

/** 0.6.11: a sentence does not come back the same day. */

const memory = (): MetaStore & { map: Map<string, string>; writes: number } => {
  const map = new Map<string, string>();
  return {
    map,
    writes: 0,
    getMeta: k => map.get(k) ?? null,
    setMeta(k, v) {
      this.writes++;
      map.set(k, v);
    },
  };
};

const HOLD = { mode: 'homey', sp: 0 };
const SELF = { mode: 'device', sp: 0 };
const say = (w: Wordings, hm = '14:35'): string =>
  w.message(tell => switchedText(hm, HOLD, SELF, 'Q', 'nl', tell));
const sentences = (t: string): string[] =>
  t.replace(/^\d\d:\d\d – | 🔋$/gu, '').split(/(?<=[.!?]) /);

afterEach(() => setTone('plain'));

describe('which wording is next', () => {
  it('first the ones that were never used, in their order', () => {
    expect(nextWording([], 3)).toBe(0);
    expect(nextWording([0], 3)).toBe(1);
    expect(nextWording([1, 0], 3)).toBe(2);
    expect(nextWording([0, 2], 3)).toBe(1);
  });
  it('then the one used longest ago', () => {
    expect(nextWording([2, 1, 0], 3)).toBe(0);
    expect(nextWording([0, 2, 1], 3)).toBe(1);
  });
  it('numbers of a longer list do not count', () => {
    expect(nextWording([5, 1, 0], 2)).toBe(0);
    expect(nextWording([5, 4], 1)).toBe(0);
  });
  it('one that was not said today goes before the one used longest ago', () => {
    expect(nextWording([3, 2, 1, 0], 4, [0])).toBe(1);
    expect(nextWording([1, 0], 4, [0])).toBe(2);
    expect(nextWording([5, 4, 1, 3, 2, 0], 4, [3, 0, 2])).toBe(1);
  });
  it('all of them said today: the first one of today', () => {
    expect(nextWording([1, 2, 0], 3, [0, 1, 2])).toBe(2);
    expect(nextWording([], 2, [7, 0, 1])).toBe(1);
  });
});

describe('the words of a message', () => {
  it('without the rotation: the usual text', () => {
    expect(switchedText('14:35', HOLD, SELF, 'Q', 'nl')).toBe(
      switchedText('14:35', HOLD, SELF, 'Q', 'nl', usualWords)
    );
    expect(say(new Wordings(() => null))).toBe(
      switchedText('14:35', HOLD, SELF, 'Q', 'nl')
    );
  });

  for (const tone of ['plain', 'fun'] as const) {
    it(`the same switch six times on a day: no sentence twice (${tone})`, () => {
      setTone(tone);
      const w = new Wordings(memory);
      const all = Array.from({ length: 6 }, () => sentences(say(w))).flat();
      expect(new Set(all).size).toBe(all.length);
    });
  }

  // Owner, 31-12-2026: his plan went to holding eight times on a day.
  for (const tone of ['plain', 'fun'] as const) {
    it(`eight times charging and holding on a day: no sentence twice (${tone})`, () => {
      setTone(tone);
      const w = new Wordings(memory);
      const L = { mode: 'homey', sp: 2400 };
      const all = Array.from({ length: 8 }, () =>
        [
          [L, HOLD],
          [HOLD, L],
        ].flatMap(([now, was]) =>
          sentences(
            w.message(tell =>
              switchedText('05:01', now!, was!, 'Q', 'nl', tell)
            )
          )
        )
      ).flat();
      expect(new Set(all).size).toBe(all.length);
    });
  }

  it('goes on after a restart of the app', () => {
    const store = memory();
    const first = say(new Wordings(() => store));
    const second = say(new Wordings(() => store));
    expect(second).not.toBe(first);
    for (const s of sentences(second))
      expect(sentences(first)).not.toContain(s);
  });

  it('is kept once per message, not per sentence', () => {
    const store = memory();
    say(new Wordings(() => store));
    expect(store.writes).toBe(1);
    expect(Object.keys(JSON.parse(store.map.get(WORDS_META)!)).sort()).toEqual([
      'live.hold',
      'live.house',
      'live.was_self',
      'today',
    ]);
  });

  it('keeps later when the caller asks so, and only once', () => {
    const store = memory();
    const w = new Wordings(() => store);
    w.message(tell => tell('live.charge', 'nl', 'x', { w: '', why: '' }), true);
    expect(store.writes).toBe(0);
    w.keep();
    w.keep();
    expect(store.writes).toBe(1);
    // Nobody did: the next message takes it along.
    w.message(tell => tell('live.self', 'nl', 'x', { why: '' }), true);
    say(w);
    expect(JSON.parse(store.map.get(WORDS_META)!)['live.self']).toEqual([0]);
  });

  it('what was said before the database opened counts too', () => {
    const store = memory();
    say(new Wordings(() => store)); // yesterday: the usual words
    let open = false;
    const w = new Wordings(() => (open ? store : null));
    const early = say(w); // the usual words again: nothing is known yet
    open = true;
    const next = say(w);
    for (const s of sentences(next)) expect(sentences(early)).not.toContain(s);
    expect(JSON.parse(store.map.get(WORDS_META)!)['live.hold']).toEqual([1, 0]);
  });

  it('a broken value, a database that fails: the message still comes', () => {
    for (const raw of [
      '{',
      '[]',
      'null',
      '{"live.hold":7}',
      '{"live.hold":[-1,"a",99,2.5]}',
      '{"constructor":[1],"__proto__":[2],"live.hold":[0]}',
      '{"today":7}',
      '{"today":{"date":"","said":[[1],2]}}',
      '{"today":{"date":"","said":{"live.hold nl":"x","live.house nl":[0]}}}',
    ]) {
      const store = memory();
      store.map.set(WORDS_META, raw);
      const w = new Wordings(() => store);
      const first = say(w);
      expect(first, raw).toMatch(/^14:35 – .+\.$/);
      expect(say(w), raw).not.toBe(first);
      // What is not a part is not taken along either.
      expect(Object.keys(JSON.parse(store.map.get(WORDS_META)!))).toHaveLength(
        4
      );
    }
    const bad: MetaStore = {
      getMeta: () => {
        throw new Error('closed');
      },
      setMeta: () => {
        throw new Error('closed');
      },
    };
    const w = new Wordings(() => bad);
    expect(say(w)).not.toBe(say(w));
    const gone = new Wordings(() => {
      throw new Error('gone');
    });
    expect(say(gone)).toMatch(/^14:35 – /);
  });

  it('a database that cannot be read for a moment: nothing kept is lost', () => {
    const store = memory();
    const old = new Wordings(() => store);
    for (let i = 0; i < 3; i++) say(old);
    const kept = store.map.get(WORDS_META)!;
    let locked = true;
    const w = new Wordings(() => ({
      getMeta: k => {
        if (locked) throw new Error('database is locked');
        return store.getMeta(k);
      },
      setMeta: (k, v) => store.setMeta(k, v),
    }));
    say(w); // the usual words: nothing is known now
    expect(store.map.get(WORDS_META)).toBe(kept);
    locked = false;
    say(w);
    expect(JSON.parse(store.map.get(WORDS_META)!)['live.hold']).toEqual([
      3, 0, 2, 1,
    ]);
  });

  it('a value that is not given: the usual sentence, never a { }', () => {
    const w = new Wordings(() => null);
    for (let i = 0; i < 8; i++) {
      const t = w.message(tell => tell('live.was_charge', 'nl', 'Klaar.'));
      expect(t).toBe('Klaar.');
    }
  });

  it('the choice itself can never fail: the group guard waits for its words', () => {
    // A part that is not in the list, and a clock that does not work.
    const w = new Wordings(() => null);
    const none = 'group.none' as Slot;
    expect(w.message(tell => tell(none, 'nl', 'Usual.'))).toBe('Usual.');
    const late = new Wordings(
      () => null,
      () => {
        throw new Error('no zone');
      }
    );
    for (let i = 0; i < 3; i++)
      expect(late.message(tell => tell('live.self', 'nl', 'Usual.'))).toBe(
        'Usual.'
      );
  });

  it('an error in the message itself is not hidden, and nothing is lost', () => {
    const w = new Wordings(() => null);
    expect(() =>
      w.message(() => {
        throw new Error('mine');
      })
    ).toThrow('mine');
    expect(say(w)).toMatch(/^14:35 – De accu/);
  });

  it('names and values with a $ or { } come through as they are', () => {
    const w = new Wordings(() => null);
    for (let i = 0; i < 8; i++) {
      const t = w.message(tell =>
        tell('done.run', 'nl', 'x', { name: '$& $1 Was', dur: '1 u', kwh: '1' })
      );
      if (t !== 'x') expect(t).toContain('$& $1 Was');
    }
    // A device called so has other words the next time as well.
    const count = WORDINGS['done.run'].nl.length + 1;
    const said = Array.from({ length: count }, () =>
      w.message(tell =>
        tell('done.run', 'nl', 'x', { name: '{droger}', dur: '1', kwh: '1' })
      )
    );
    expect(new Set(said).size).toBe(count);
    expect(said.filter(t => t.includes('{droger}'))).toHaveLength(count - 1);
  });

  it('parts with the same words turn together', () => {
    const w = new Wordings(() => null);
    w.message(tell => tell('live.self', 'nl', 'a', { why: '' }));
    setTone('fun');
    const t = w.message(tell =>
      tell('live.self_after_hold', 'nl', 'b', { why: '' })
    );
    expect(t).toBe(
      WORDINGS['live.self_after_hold'].nlFun[0]!.replace('{why}', '')
    );
  });
});

/**
 * Owner, 24-12: no sentence twice on a day. The parts that turn together have
 * lists of 4 and of 6, and the tone can change: counted together only, the
 * fifth message of a day could be the first one again with others left.
 */
describe('a sentence comes back only when its list has no other left', () => {
  const VALUES = Object.fromEntries(
    'w old why a by gap name cost hm worst gain dear dur kwh soc res since he it end upto level pct downto kw max to'
      .split(' ')
      .map(k => [k, `<${k}>`])
  );
  type Said = [slot: Slot, tone: string, lang: 'nl' | 'en'];

  /** The days of `moves`; `null` = the app starts again. */
  function play(days: Array<Array<Said | null>>): void {
    const store = memory();
    let date = '';
    const start = (): Wordings =>
      new Wordings(
        () => store,
        () => date
      );
    let w = start();
    for (const [d, moves] of days.entries()) {
      date = `2026-12-${String(d + 1).padStart(2, '0')}`;
      const today = new Map<string, Set<string>>();
      for (const m of moves) {
        if (m === null) {
          w = start();
          continue;
        }
        const [slot, tone, lang] = m;
        setTone(tone);
        const list = tone === 'fun' ? (`${lang}Fun` as const) : lang;
        const count = WORDINGS[slot][list].length + 1;
        if (count === 1) continue; // always the usual sentence
        const at = m.join(' ');
        const said = today.get(at) ?? new Set<string>();
        today.set(at, said);
        const t = w.message(tell => tell(slot, lang, 'Usual.', VALUES));
        if (said.size < count) expect(said, `${date} ${at}`).not.toContain(t);
        said.add(t);
      }
    }
  }

  const fun = (...slots: string[]): Said[] =>
    slots.map(s => [`live.${s}` as Slot, 'fun', 'nl']);

  it('the days that went wrong', () => {
    play([
      fun('hold_after_sale', 'hold', 'hold', 'hold', 'hold_after_sale'),
      fun('pause_charge', 'was_charge', 'was_charge', 'was_charge'),
      fun('hold_short', 'hold', 'hold_after_sale', 'hold', 'hold_short'),
      [
        ...fun('self', 'self', 'self', 'self', 'self', 'self_after_hold'),
        ...fun('self', 'self_after_hold', 'self_after_hold'),
      ],
      [
        ['plan.live', 'plain', 'nl'],
        ...Array<Said>(5).fill(['plan.live', 'fun', 'nl']),
        ['plan.live', 'plain', 'nl'],
      ],
    ]);
  });

  it('forty days of messages at random, with restarts and other tones', () => {
    let a = 611;
    const r = (n: number): number => {
      a = (a * 1103515245 + 12345) % 2147483648;
      return Math.floor((a / 2147483648) * n);
    };
    const slots = Object.keys(WORDINGS) as Slot[];
    let tone = 'fun';
    let lang: 'nl' | 'en' = 'nl';
    play(
      Array.from({ length: 40 }, (_, d) => {
        // Few parts on a day, each of them often.
        const few = Array.from({ length: 6 }, () => slots[r(slots.length)]!);
        if (d % 2 === 0)
          few.push('live.hold', 'live.hold_short', 'live.hold_after_sale');
        return Array.from({ length: 60 }, () => {
          if (r(25) === 0) return null;
          if (r(15) === 0) tone = tone === 'fun' ? 'plain' : 'fun';
          if (r(30) === 0) lang = lang === 'nl' ? 'en' : 'nl';
          return [few[r(few.length)]!, tone, lang] as Said;
        });
      })
    );
  });

  it('a new day starts again, with the words used longest ago', () => {
    let date = '2026-12-24';
    const store = memory();
    const w = new Wordings(
      () => store,
      () => date
    );
    const one = (): string =>
      w.message(tell => tell('done.run', 'nl', 'x', VALUES));
    const length = WORDINGS['done.run'].nl.length + 1;
    const all = Array.from({ length }, one);
    expect(new Set(all).size).toBe(length);
    date = '2026-12-25';
    expect(Array.from({ length }, one)).toEqual(all);
    expect(JSON.parse(store.map.get(WORDS_META)!).today.date).toBe(date);
  });
});
