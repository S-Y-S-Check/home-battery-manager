import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { quartersDur, rankWords } from '../../lib/view/quarter-text';
import { openSettings, type FakeEl } from './page-runner';

/**
 * 0.6.0: quarters and places in words. The owner could not read "35
 * kwartieren vast" or "plek 76 van 96": a duration is now said in hours
 * and minutes and the place of a price as how many quarters of today are
 * cheaper. The page cannot load a module, so `quartersDur` and `rankWords`
 * there are copies of lib/view/quarter-text.ts with the words from the
 * locale; this file keeps them equal, in both languages.
 */

const NBSP = String.fromCharCode(160);
const NBH = String.fromCharCode(8209);
const read = (s: string): string =>
  s.split(NBSP).join(' ').split(NBH).join('-');

const locale = (lang: 'nl' | 'en'): { __: (key: string) => string } => {
  const texts = JSON.parse(
    readFileSync(
      path.join(__dirname, '..', '..', 'locales', `${lang}.json`),
      'utf8'
    )
  ) as Record<string, unknown>;
  return {
    __: (key: string): string => {
      const v = key
        .split('.')
        .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], texts);
      if (typeof v !== 'string') throw new Error(`no text for ${key}`);
      return v;
    },
  };
};

describe('the copies on the page say what the app says', () => {
  const s = openSettings();

  for (const lang of ['nl', 'en'] as const) {
    it(`durations (${lang})`, () => {
      for (const q of [0, 1, 2, 3, 4, 5, 35, 96, 120, 143]) {
        expect(s.page.quartersDur(locale(lang), q)).toBe(quartersDur(q, lang));
      }
      expect(s.page.quartersDur(locale(lang), undefined)).toBe(
        quartersDur(0, lang)
      );
      expect(s.page.quartersDur(locale(lang), -3)).toBe(quartersDur(0, lang));
    });

    it(`the place of the price now (${lang})`, () => {
      for (const of of [24, 25, 92, 96, 100]) {
        for (const rank of [1, 2, 3, Math.round(of / 2), of - 1, of]) {
          for (const short of [false, true]) {
            expect(s.page.rankWords(locale(lang), rank, of, short)).toBe(
              rankWords(rank, of, lang, short ? 'short' : 'full')
            );
          }
        }
      }
    });
  }

  it('no words without a usable rank', () => {
    for (const [r, n] of [
      [0, 96],
      [97, 96],
      [NaN, 96],
      [undefined, 96],
      [3, null],
    ]) {
      expect(s.page.rankWords(s.homey, r, n, false)).toBe('');
    }
  });
});

describe('on the page', () => {
  const NOW = new Date(2026, 11, 15, 19, 5).getTime();
  const prices = (rank: number): unknown => ({
    intervalMin: 15,
    formula: null,
    exportFormula: null,
    now: { price: 0.349, rank, of: 96 },
    days: [],
  });
  const nowLine = (rank: number): FakeEl => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderPrices(s.homey, { prices: prices(rank) }, null);
    return s.byId('prices').querySelector('p')!;
  };

  it('Inzicht, Kosten: never a bare place', () => {
    expect(read(nowLine(76).textContent)).toBe(
      'Nu: € 0,3490 · 75 van de 96 kwartieren vandaag zijn goedkoper'
    );
    expect(read(nowLine(1).textContent)).toBe(
      'Nu: € 0,3490 · geen kwartier vandaag is goedkoper'
    );
    expect(read(nowLine(96).textContent)).toBe(
      'Nu: € 0,3490 · alle andere kwartieren vandaag zijn goedkoper'
    );
    expect(read(nowLine(76).textContent)).not.toMatch(/plek/);
  });

  it('tab Plan: charging slower on the group, as a duration', () => {
    const s = openSettings();
    expect(read(s.page.capText(s.homey, 1100, 2))).toBe(
      '30 min lang minder: op zijn laagst 1.100 W (apparaat op dezelfde groep)'
    );
    expect(read(s.page.capText(s.homey, 0, 5))).toMatch(
      /^1 u 15 min lang minder: /
    );
  });
});
