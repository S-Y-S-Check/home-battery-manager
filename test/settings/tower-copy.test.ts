import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 0.7.2: the battery upright is drawn by settings/tower.js; the settings page
 * and the widget "Thuisaccu nu" carry an exact copy inside their script, 6
 * spaces in, as the page does of sheet.js. After a change: Prettier, then
 * `node scripts/copy-report.cjs`.
 */

const root = path.join(__dirname, '../..');
const read = (f: string): string => readFileSync(path.join(root, f), 'utf8');
const ORIGINAL = read('settings/tower.js');
const HOMES = ['settings/index.html', 'widgets/battery/public/index.html'];

describe.each(HOMES)('the copy of tower.js in %s', file => {
  const html = read(file);

  it('is the original, once', () => {
    const lines = html.split('\n');
    const from = lines.indexOf('      // tower.js: start of the copy');
    const to = lines.indexOf('      // tower.js: end of the copy');
    expect(from).toBeGreaterThan(0);
    const copy = lines
      .slice(from + 1, to)
      .map(l => (l.startsWith('      ') ? l.slice(6) : l))
      .join('\n');
    expect(`${copy}\n`).toBe(ORIGINAL);
    expect(html.split('root.EmsTower = {')).toHaveLength(2);
  });

  it('nothing loads the file itself, and nothing chooses another version', () => {
    expect(html).not.toMatch(/src="[^"]*tower\.js"/);
    // While the look was chosen, ?bt=… in the address showed the others.
    expect(html).not.toMatch(/TOWER_REAL|\bbt=/);
  });
});

describe('tower.js', () => {
  it('no other page draws a battery with it', () => {
    const others = readdirSync(path.join(root, 'widgets'))
      .map(id => `widgets/${id}/public/index.html`)
      .filter(f => !HOMES.includes(f));
    expect(others.length).toBeGreaterThanOrEqual(8);
    for (const f of others) expect(read(f), f).not.toContain('EmsTower');
  });

  it('Prettier gives the original its own width, so the copy stays equal', () => {
    const cfg = JSON.parse(read('.prettierrc.json')) as {
      printWidth: number;
      overrides: Array<{ files: string[]; options: { printWidth: number } }>;
    };
    const o = cfg.overrides.find(x => x.files.includes('settings/tower.js'));
    expect(o?.options.printWidth).toBe(cfg.printWidth - 6);
  });

  it('is safe inside a script of a page, and plain old JavaScript', () => {
    expect(ORIGINAL.toLowerCase()).not.toContain('</script');
    expect(ORIGINAL).not.toContain('<!--');
    expect(ORIGINAL).not.toMatch(/=>|\blet\s|\bconst\s|`/);
    expect(ORIGINAL).not.toContain('innerHTML');
    // An older phone drops a whole rule of the style for a word it misses.
    expect(ORIGINAL).not.toMatch(/:is\(|:where\(|:has\(|color-mix\(/);
  });
});
