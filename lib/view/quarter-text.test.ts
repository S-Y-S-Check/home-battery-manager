import { describe, expect, it } from 'vitest';
import { durText, quartersDur, rankWords } from './quarter-text';

describe('a number of quarters as a duration (0.6.0)', () => {
  it('hours and minutes, never quarters', () => {
    expect(quartersDur(1)).toBe('15 min');
    expect(quartersDur(3)).toBe('45 min');
    expect(quartersDur(4)).toBe('1 u');
    expect(quartersDur(6)).toBe('1 u 30 min');
    // The owner's example: "35 kwartieren".
    expect(quartersDur(35)).toBe('8 u 45 min');
    expect(quartersDur(120)).toBe('30 u');
  });

  it('in English with "h"', () => {
    expect(quartersDur(3, 'en')).toBe('45 min');
    expect(quartersDur(4, 'en')).toBe('1 h');
    expect(quartersDur(35, 'en')).toBe('8 h 45 min');
  });

  it('minutes as they are; nothing below zero, no garbage', () => {
    expect(durText(75)).toBe('1 u 15 min');
    expect(durText(0)).toBe('0 min');
    expect(durText(-30)).toBe('0 min');
    expect(durText(NaN)).toBe('0 min');
    expect(quartersDur(-2)).toBe('0 min');
    expect(quartersDur(Infinity)).toBe('0 min');
  });
});

describe('the place of the price now in words (0.6.0)', () => {
  it('says how many quarters of today are cheaper', () => {
    // Rank 76 of 96: 75 quarters cost less.
    expect(rankWords(76, 96)).toBe(
      '75 van de 96 kwartieren vandaag zijn goedkoper'
    );
    expect(rankWords(2, 96)).toBe(
      '1 van de 96 kwartieren vandaag is goedkoper'
    );
    expect(rankWords(1, 96)).toBe('geen kwartier vandaag is goedkoper');
    expect(rankWords(96, 96)).toBe(
      'alle andere kwartieren vandaag zijn goedkoper'
    );
  });

  it('short, for under a number and in a widget', () => {
    expect(rankWords(71, 96, 'nl', 'short')).toBe(
      '70 van 96 kwartieren goedkoper'
    );
    expect(rankWords(2, 96, 'nl', 'short')).toBe(
      '1 van 96 kwartieren goedkoper'
    );
    expect(rankWords(1, 96, 'nl', 'short')).toBe('het goedkoopste van vandaag');
    expect(rankWords(96, 96, 'nl', 'short')).toBe('het duurste van vandaag');
  });

  it('in English', () => {
    expect(rankWords(76, 96, 'en')).toBe(
      "75 of today's 96 quarter-hours are cheaper"
    );
    expect(rankWords(2, 96, 'en')).toBe(
      "1 of today's 96 quarter-hours is cheaper"
    );
    expect(rankWords(1, 96, 'en')).toBe('no quarter-hour today is cheaper');
    expect(rankWords(96, 96, 'en')).toBe(
      'all other quarter-hours today are cheaper'
    );
    expect(rankWords(71, 96, 'en', 'short')).toBe(
      '70 of 96 quarter-hours cheaper'
    );
    expect(rankWords(1, 96, 'en', 'short')).toBe('the cheapest of today');
    // 0.6.0: English says "expensive", not "dear" (wording changed on purpose).
    expect(rankWords(96, 96, 'en', 'short')).toBe(
      'the most expensive of today'
    );
  });

  it('a day of 92 or 100 quarters (the clock changes) counts as it is', () => {
    expect(rankWords(50, 92)).toBe(
      '49 van de 92 kwartieren vandaag zijn goedkoper'
    );
    expect(rankWords(100, 100, 'nl', 'short')).toBe('het duurste van vandaag');
  });

  it('prices per hour: hours, not quarters', () => {
    expect(rankWords(13, 24)).toBe('12 van de 24 uren vandaag zijn goedkoper');
    expect(rankWords(1, 24)).toBe('geen uur vandaag is goedkoper');
    expect(rankWords(13, 25, 'en', 'short')).toBe('12 of 25 hours cheaper');
  });

  it('null without a usable rank', () => {
    for (const [r, n] of [
      [0, 96],
      [97, 96],
      [1, 0],
      [NaN, 96],
      [null, 96],
      ['3', 96],
      [3, undefined],
    ] as Array<[unknown, unknown]>) {
      expect(rankWords(r, n)).toBeNull();
    }
  });
});
