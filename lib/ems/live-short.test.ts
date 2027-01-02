import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import type { ExecWhy } from './exec';
import {
  chargePowerText,
  fallbackText,
  handBackText,
  overloadText,
  switchedText,
  switchFailedText,
  type Stand,
} from './live-say';
import { shortUntil } from './live-short';
import type { PlanAction, PlanRow } from './planner';
import { setTone, type TextLang } from './text-lang';
import { Wordings } from './wording';

/** Owner, 31-12-2026: the third tone, short. */

const L: Stand = { mode: 'homey', sp: 2400 };
const N: Stand = { mode: 'homey', sp: -800 };
const H: Stand = { mode: 'homey', sp: 0 };
const D: Stand = { mode: 'device', sp: 0 };
const U: Stand = { mode: 'self', sp: 0 };
const WHY = 'Q V W U H S D O F X Z K P R T'.split(' ') as ExecWhy[];
const LANGS: TextLang[] = ['nl', 'en'];

beforeEach(() => void setTone('short'));
afterEach(() => void setTone('plain'));

describe('a switch in the short tone', () => {
  it('what it does and how hard, nothing else', () => {
    const say = (now: Stand, was: Stand): string[] =>
      LANGS.map(l => switchedText('04:46', now, was, 'Q', l));
    expect(say(L, H)).toEqual([
      '04:46 – De accu laadt: 2.400 W uit het net.',
      '04:46 – The battery is charging: 2,400 W from the grid.',
    ]);
    expect(say(D, H)).toEqual([
      '04:46 – De accu helpt het huis (NOM).',
      '04:46 – The battery keeps the meter near zero.',
    ]);
    expect(say(H, L)).toEqual([
      '04:46 – De accu bewaart zijn lading.',
      '04:46 – The battery is holding its charge.',
    ]);
    expect(say(N, D)).toEqual([
      '04:46 – De accu levert 800 W.',
      '04:46 – The battery is supplying 800 W.',
    ]);
    expect(say(U, D)).toEqual([
      '04:46 – De stand van de accu is niet bekend.',
      '04:46 – What the battery does is not known.',
    ]);
  });

  it('a real reason stays, in a few words', () => {
    expect(switchedText('05:46', D, L, 'F', 'nl')).toBe(
      '05:46 – De accu helpt het huis (NOM). Het huis gebruikte te veel stroom; dit blijft zo tot het volgende kwartier.'
    );
    expect(switchedText('05:46', L, H, 'V', 'en')).toBe(
      '05:46 – The battery is charging: 2,400 W from the grid. The plan was adjusted.'
    );
  });

  it('no reason only where there is none to tell', () => {
    for (const lang of LANGS) {
      const bare = switchedText('05:46', H, L, 'Q', lang);
      expect(
        WHY.filter(w => switchedText('05:46', H, L, w, lang) === bare)
      ).toEqual(['Q', 'U', 'H']);
    }
  });

  it('is shorter than plain, whole and without an emoji', () => {
    for (const lang of LANGS) {
      for (const why of WHY) {
        for (const [now, was] of [
          [L, H],
          [D, L],
          [H, D],
          [N, H],
        ] as const) {
          const t = switchedText('14:35', now, was, why, lang);
          setTone('plain');
          const plain = switchedText('14:35', now, was, why, lang);
          setTone('short');
          expect(t.length, t).toBeLessThan(plain.length);
          expect(t).toMatch(/^14:35 – \p{Lu}[^{}]+\.$/u);
          expect(t).not.toMatch(
            /undefined| {2}|\.\.|\p{Extended_Pictographic}/u
          );
        }
      }
    }
  });

  it('the words are fixed, and those of the other tones do not turn on', () => {
    const map = new Map<string, string>();
    const w = new Wordings(() => ({
      getMeta: k => map.get(k) ?? null,
      setMeta: (k, v) => void map.set(k, v),
    }));
    const say = (): string =>
      w.message(tell => switchedText('14:35', H, D, 'V', 'nl', tell));
    expect(say()).toBe(say());
    expect(map.size).toBe(0);
  });
});

describe('another charging power in the short tone', () => {
  it('the new power and the old one', () => {
    expect(LANGS.map(l => chargePowerText('09:31', 600, 2400, 'U', l))).toEqual(
      [
        '09:31 – De accu laadt langzamer: 600 W (was 2.400 W).',
        '09:31 – The battery is charging more slowly: 600 W (was 2,400 W).',
      ]
    );
    expect(chargePowerText('09:46', 2400, 600, 'Q', 'nl')).toBe(
      '09:46 – De accu laadt sneller: 2.400 W (was 600 W).'
    );
  });

  it('a limit: another sentence when it charges faster all the same', () => {
    expect(chargePowerText('09:31', 1200, 2400, 'K', 'nl')).toBe(
      '09:31 – De accu laadt langzamer: 1.200 W (was 2.400 W). De groep in de meterkast zit aan zijn grens.'
    );
    for (const why of ['K', 'P', 'O'] as const) {
      expect(chargePowerText('09:31', 1200, 600, why, 'nl')).toContain(
        ' (was 600 W). Meer kan niet'
      );
      expect(chargePowerText('09:31', 1200, 600, why, 'en')).toContain(
        ' (was 600 W). No more than that'
      );
    }
  });
});

it('a problem is told in full, as in the plain tone', () => {
  const all = (): string[] =>
    LANGS.flatMap(l => [
      switchFailedText('01:00', L, null, l),
      overloadText('01:07', 7600, true, l),
      fallbackText('01:07', ['x'], l)('failed', true),
      handBackText('away', 'self', false, l),
    ]);
  const short = all();
  setTone('plain');
  expect(short).toEqual(all());
});

describe('until when, by the plan (M194)', () => {
  const Q = 900_000;
  const T = 1_798_855_200_000; // on a quarter
  const rows = (...a: PlanAction[]): PlanRow[] =>
    a.map((x, i) => ({
      t: T + i * Q,
      a: x,
      x: 0,
      soc: 50 + 7 * i,
      p: 0.2,
      rw: 0,
      dw: 0,
    }));
  const plan = rows('G1800', 'G2400', 'HOLD', 'SELF', 'D600', 'SELF');

  it('ends where the plan asks for another stand, whatever the power', () => {
    expect(shortUntil(plan, T + 90_000, L, 'Q')).toBe(T + 2 * Q);
    expect(shortUntil(plan, T + Q, L, 'V')).toBe(T + 2 * Q);
    expect(shortUntil(plan, T + 2 * Q, H, 'U')).toBe(T + 3 * Q);
    expect(shortUntil(plan, T + 3 * Q, D, 'Q')).toBe(T + 4 * Q);
    expect(shortUntil(plan, T + 4 * Q, N, 'Q')).toBe(T + 5 * Q);
  });

  it('a charge ends where the battery is full', () => {
    const full = rows('G2400', 'G2400', 'G2400', 'SELF');
    full[0]!.soc = 99.7;
    full[1]!.soc = 100;
    full[2]!.soc = 100;
    expect(shortUntil(full, T, L, 'Q')).toBe(T + 2 * Q);
    // Full and still: the plan does not say until when.
    full[1]!.soc = 99.7;
    expect(shortUntil(full, T, L, 'Q')).toBe(T + Q);
  });

  it('says nothing when the plan does not say it', () => {
    // The plan ends first.
    expect(shortUntil(plan, T + 5 * Q, D, 'Q')).toBeNull();
    // Before or after the plan, or a hole in it.
    expect(shortUntil(plan, T - Q, L, 'Q')).toBeNull();
    expect(shortUntil(plan, T + 9 * Q, L, 'Q')).toBeNull();
    expect(shortUntil([plan[0]!, plan[2]!], T, L, 'Q')).toBeNull();
    // The battery does something else than the plan asks.
    expect(shortUntil(plan, T, H, 'Q')).toBeNull();
    // Not the plan but a fuse, a limit or a hand decides.
    for (const why of ['F', 'K', 'P', 'O', 'X', 'Z', 'S', 'D'] as ExecWhy[])
      expect(shortUntil(plan, T, L, why), why).toBeNull();
  });

  it('stands in the sentence, in the short tone only', () => {
    const say = (now: Stand, l: TextLang): string =>
      switchedText('02:00', now, U, 'Q', l, undefined, '05:00');
    expect(LANGS.map(l => say(L, l))).toEqual([
      '02:00 – De accu laadt tot 05:00: 2.400 W uit het net.',
      '02:00 – The battery is charging until 05:00: 2,400 W from the grid.',
    ]);
    expect(say(D, 'nl')).toBe(
      '02:00 – De accu helpt het huis tot 05:00 (NOM).'
    );
    expect(say(H, 'nl')).toBe('02:00 – De accu bewaart zijn lading tot 05:00.');
    expect(say(N, 'nl')).toBe('02:00 – De accu levert 800 W tot 05:00.');
    expect(
      chargePowerText('02:45', 2400, 1600, 'Q', 'nl', undefined, '05:00')
    ).toBe('02:45 – De accu laadt sneller, tot 05:00: 2.400 W (was 1.600 W).');
    setTone('plain');
    expect(say(L, 'nl')).not.toContain('05:00');
  });
});
