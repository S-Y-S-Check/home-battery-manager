import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 0.6.2: the report is drawn by settings/report.js; the settings page
 * carries an exact copy inside its script, 6 spaces in (Athom documents no
 * other file next to a settings page). After a change of report.js:
 * Prettier, then `node scripts/copy-report.cjs`.
 */

const root = path.join(__dirname, '../..');
const read = (f: string): string => readFileSync(path.join(root, f), 'utf8');
const ORIGINAL = read('settings/report.js');

describe('the copy of report.js in the settings page', () => {
  it('is the original, once', () => {
    const html = read('settings/index.html').split('\n');
    const from = html.indexOf('      // report.js: start of the copy');
    const to = html.indexOf('      // report.js: end of the copy');
    expect(from).toBeGreaterThan(0);
    const copy = html
      .slice(from + 1, to)
      .map(l => (l.startsWith('      ') ? l.slice(6) : l))
      .join('\n');
    expect(`${copy}\n`).toBe(ORIGINAL);
    expect(html.filter(l => l.includes('root.HbmReport = api;'))).toHaveLength(
      1
    );
  });

  it('nothing loads the file itself', () => {
    expect(read('settings/index.html')).not.toMatch(/src="[^"]*report\.js"/);
  });

  it('Prettier gives the original its own width, so the copy stays equal', () => {
    const cfg = JSON.parse(read('.prettierrc.json')) as {
      printWidth: number;
      overrides: Array<{ files: string[]; options: { printWidth: number } }>;
    };
    const o = cfg.overrides.find(x => x.files.includes('settings/report.js'));
    expect(o?.options.printWidth).toBe(cfg.printWidth - 6);
  });

  it('is safe inside a script of a page, and plain old JavaScript', () => {
    expect(ORIGINAL.toLowerCase()).not.toContain('</script');
    expect(ORIGINAL).not.toContain('<!--');
    expect(ORIGINAL).not.toMatch(/=>|\blet\s|\bconst\s|`/);
    expect(ORIGINAL).not.toContain('innerHTML');
  });
});
