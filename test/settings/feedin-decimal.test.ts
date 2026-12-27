import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 0.6.0 (review): the feed-in sentence of the price calculator shows two
 * numbers. Both follow the language of the page: in English "€ 0.0200" and
 * "2.5 %", not a point in the one and a comma in the other. (The fields you
 * type in keep their comma: fiComma.)
 */
const html = readFileSync(
  path.join(__dirname, '../../settings/index.html'),
  'utf8'
);

describe('feed-in sentence: one decimal sign', () => {
  it('fee and bonus percentage both follow the page language', () => {
    const line = html
      .split('\n')
      .find(l => l.includes('var v = { fee: nlNum(r.fee, 4), pct:'));
    expect(line).toBeDefined();
    expect(line).toContain('pct: numDec(r.bonusPct)');
    expect(line).not.toContain('fiComma');
  });
});
