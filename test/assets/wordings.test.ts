import { afterEach, describe, expect, it } from 'vitest';
import { switchedText, chargePowerText } from '../../lib/ems/live-say';
import type { ExecWhy } from '../../lib/ems/exec';
import { setTone, type TextLang } from '../../lib/ems/text-lang';
import type { Tell } from '../../lib/ems/wording';
import { WORDINGS, type Slot, type Words } from '../../lib/ems/wordings';

/**
 * 0.6.11: the other wordings of the messages. Each says the same as the usual
 * sentence: the same values in it, whole, and in the right place.
 */

const LISTS = ['nl', 'en', 'nlFun', 'enFun'] as const;
const slots = Object.entries(WORDINGS) as unknown as Array<[Slot, Words]>;
const EMOJI = /\p{Extended_Pictographic}/u;
const holes = (t: string): string =>
  (t.match(/\{\w+\}/g) ?? []).sort().join(' ');
/** A part of a sentence: no capital, no full stop. */
const isPart = (slot: string): boolean => /^(why|block)\./.test(slot);

describe('the other wordings', () => {
  it('per part as many in each language and tone, or none', () => {
    for (const [slot, w] of slots) {
      expect(w.nl.length, slot).toBe(w.en.length);
      expect(w.nlFun.length, slot).toBe(w.enFun.length);
      expect(w.nlFun.length, slot).toBeGreaterThanOrEqual(2);
      if (w.nl.length > 0) expect(w.nl.length, slot).toBe(w.nlFun.length);
    }
  });

  it('the same values in every wording of a part', () => {
    for (const [slot, w] of slots) {
      for (const l of LISTS) {
        // Within a list all the same; the other language has the same ones.
        const own = new Set(w[l].map(holes));
        expect(own.size, `${slot}.${l}`).toBeLessThanOrEqual(1);
      }
      if (w.nl.length > 0) expect(holes(w.nl[0]!)).toBe(holes(w.en[0]!));
      expect(holes(w.nlFun[0]!).replace('{he}', '{it}'), slot).toBe(
        holes(w.enFun[0]!)
      );
    }
  });

  it('no sentence twice, also not in another part', () => {
    for (const l of LISTS) {
      const seen = new Map<string, string>();
      for (const [slot, w] of slots) {
        for (const t of w[l]) {
          expect(seen.get(t), `${slot}.${l}: ${t}`).toBeUndefined();
          seen.set(t, slot);
        }
      }
    }
  });

  it('whole sentences, plain without jokes, and the right signs', () => {
    for (const [slot, w] of slots) {
      for (const l of LISTS) {
        for (const t of w[l]) {
          const at = `${slot}.${l}: ${t}`;
          const bare = t.replace(/ ?\p{Extended_Pictographic}\uFE0F?$/u, '');
          expect(/ {2}|\.\.|'|"| \.| ,/.test(t), at).toBe(false);
          expect(/[Vv]asthoud/.test(t), at).toBe(false);
          if (!l.endsWith('Fun'))
            expect(/!/.test(t) || EMOJI.test(t), at).toBe(false);
          expect(/\{why\}(?!\.)/.test(t), at).toBe(false);
          expect(
            isPart(slot) ? !/[.!?]$/.test(bare) : /[.!?]$/.test(bare),
            at
          ).toBe(true);
          // It can be the first sentence of a message (0.7.0).
          expect(isPart(slot) || /^(\{name\}|[\p{Lu}’])/u.test(t), at).toBe(
            true
          );
        }
      }
    }
  });
});

describe('every switch in every wording', () => {
  afterEach(() => setTone('plain'));
  const STANDS = {
    L: { mode: 'homey', sp: 2400 },
    D: { mode: 'device', sp: 0 },
    H: { mode: 'homey', sp: 0 },
    N: { mode: 'homey', sp: -800 },
  };
  const WHY = 'Q V W U H S D O F X Z K P R T'.split(' ') as ExecWhy[];
  /** Always the wording with this number, or the last one there is. */
  const nth =
    (n: number, tone: string): Tell =>
    (slot, lang, usual, values = {}) => {
      const list = WORDINGS[slot][
        (tone === 'fun' ? `${lang}Fun` : lang) as (typeof LISTS)[number]
      ] as readonly string[];
      if (n === 0 || list.length === 0) return usual;
      return list[Math.min(n, list.length) - 1]!.replace(
        /\{(\w+)\}/g,
        (_m, k: string) => values[k] ?? `{${k}}`
      );
    };

  for (const lang of ['nl', 'en'] as TextLang[]) {
    for (const tone of ['plain', 'fun']) {
      it(`says the power, the reason and nothing broken (${lang}, ${tone})`, () => {
        setTone(tone);
        const full = lang === 'en' ? '2,400 W' : '2.400 W';
        for (const [to, now] of Object.entries(STANDS)) {
          for (const [from, before] of Object.entries(STANDS)) {
            if (to === from) continue;
            for (const why of WHY) {
              for (let n = 0; n < 9; n++) {
                const t = switchedText(
                  '14:35',
                  now,
                  before,
                  why,
                  lang,
                  nth(n, tone)
                );
                const at = `${from}>${to} ${why} ${n}: ${t}`;
                expect(/[{}]|undefined| {2}|\.\.|,,| ,/.test(t), at).toBe(
                  false
                );
                expect(
                  t.match(/\p{Extended_Pictographic}/gu)?.length ?? 0,
                  at
                ).toBe(tone === 'fun' ? 1 : 0);
                if (to === 'L') expect(t, at).toContain(full);
                if (to === 'N') expect(t, at).toContain('800 W');
                if (from === 'L') expect(t, at).toContain(full);
                expect(t.length, at).toBeLessThan(420);
              }
            }
          }
        }
        for (const why of WHY) {
          for (let n = 0; n < 9; n++) {
            for (const [w, was] of [
              [2400, 800],
              [800, 2400],
            ] as const) {
              const t = chargePowerText(
                '14:35',
                w,
                was,
                why,
                lang,
                nth(n, tone)
              );
              expect(t).toContain(full);
              expect(t).toContain(' 800 W');
              expect(/[{}]|undefined| {2}|\.\.|,,| ,/.test(t), t).toBe(false);
            }
          }
        }
      });
    }
  }
});
