import { globSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';

/**
 * 0.6.3: the app is built without comments (tsconfig.json removeComments;
 * V8 keeps the text of the source in memory). tsc keeps only a notice that
 * starts with an exclamation mark at the very top of a file, so the
 * licences must not live in any other comment.
 */
describe('licences in the app as installed', () => {
  it('the file LICENSE, with both licences, goes along', () => {
    const text = readFileSync('LICENSE', 'utf8');
    expect(text).toContain('PolyForm Noncommercial License 1.0.0');
    expect(text).toMatch(/MIT License[\s\S]*StekkerDeal/);
    const left = readFileSync('.homeyignore', 'utf8').split(/\r?\n/);
    expect(left.filter(l => /licen[cs]e/i.test(l))).toEqual([]);
  });

  it('no notice in the code that the build would drop', () => {
    const files = globSync(['*.ts', '{lib,drivers,widgets}/**/*.ts']).filter(
      f => !f.endsWith('.test.ts')
    );
    expect(files.length).toBeGreaterThan(200);
    const lost = files.filter(f => {
      const s = readFileSync(f, 'utf8');
      const rest = s.startsWith('/*!') ? s.slice(s.indexOf('*/') + 2) : s;
      return /\/\*!|@license|@preserve|SPDX-|copyright\s+(\(c\)|©|\d{4})/i.test(
        rest
      );
    });
    expect(lost).toEqual([]);
  });
});
