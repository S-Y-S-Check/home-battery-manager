import { afterEach, describe, expect, it } from 'vitest';
import {
  firstCapital,
  inPlain,
  pick,
  readTone,
  setTone,
  textTone,
  toned,
} from './text-lang';

afterEach(() => void setTone('plain'));

describe('the tone of the texts (0.6.10)', () => {
  it('is plain unless "fun" or "short" is stored', () => {
    expect(textTone()).toBe('plain');
    for (const raw of [
      undefined,
      null,
      '',
      'plain',
      'FUN',
      true,
      1,
      ['fun'],
      ['short'],
    ])
      expect(readTone(raw)).toBe('plain');
    expect(readTone('fun')).toBe('fun');
    expect(readTone('short')).toBe('short');
  });

  it('says whether it is another one now', () => {
    expect(setTone(undefined)).toBe(false);
    expect(setTone('fun')).toBe(true);
    expect(setTone('fun')).toBe(false);
    expect(textTone()).toBe('fun');
    expect(setTone('nonsense')).toBe(true);
    expect(textTone()).toBe('plain');
  });

  it('pick: the playful text of that language, only in that tone', () => {
    const say = (lang: 'nl' | 'en'): string =>
      pick(lang, 'nl', 'en', 'nl fun', 'en fun');
    expect([say('nl'), say('en')]).toEqual(['nl', 'en']);
    setTone('fun');
    expect([say('nl'), say('en')]).toEqual(['nl fun', 'en fun']);
  });

  it('short: the plain text, for all that has no short words of its own', () => {
    setTone('short');
    expect(textTone()).toBe('short');
    expect(pick('nl', 'nl', 'en', 'nl fun', 'en fun')).toBe('nl');
    expect(toned('a', 'b')).toBe('a');
    expect(inPlain(textTone)).toBe('plain');
    expect(textTone()).toBe('short');
  });

  it('without a playful text: the plain one of the same language', () => {
    setTone('fun');
    expect([pick('nl', 'nl', 'en'), pick('en', 'nl', 'en')]).toEqual([
      'nl',
      'en',
    ]);
    expect(pick('en', 'nl', 'en', 'nl fun')).toBe('en');
    expect(pick('nl', 'nl', 'en', undefined, 'en fun')).toBe('nl');
    // A part of a sentence may be left out on purpose.
    expect(pick('nl', 'nl', 'en', '')).toBe('');
    expect(toned('a')).toBe('a');
    expect(toned('a', 'b')).toBe('b');
  });

  it('inPlain: plain within, the chosen tone after it, also after an error', () => {
    setTone('fun');
    expect(inPlain(() => toned('a', 'b'))).toBe('a');
    expect(textTone()).toBe('fun');
    expect(() =>
      inPlain(() => {
        throw new Error('x');
      })
    ).toThrow('x');
    expect(toned('a', 'b')).toBe('b');
  });
});

describe('the first letter of a message (0.7.0)', () => {
  it('gets its capital, unless a name has letters of its own', () => {
    expect(
      ['droger is klaar', 'ijskast', 'e-bike', 'émile', 'tv'].map(firstCapital)
    ).toEqual(['Droger is klaar', 'IJskast', 'E-bike', 'Émile', 'Tv']);
    for (const t of ['iRobot', 'eBike', 'Droger', 'P1', '2 lampen', '’s', ''])
      expect(firstCapital(t)).toBe(t);
  });
});
