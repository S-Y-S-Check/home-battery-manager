import { describe, expect, it } from 'vitest';
import { read } from './wide-kit';

/**
 * 0.6.4: settings/wide.js links the page to a wide tab of the browser; the
 * settings page carries an exact copy inside its script, 6 spaces in, as of
 * report.js. After a change: Prettier, then `node scripts/copy-report.cjs`.
 */
const ORIGINAL = read('settings/wide.js');

describe('the copy of wide.js in the settings page', () => {
  it('is the original, once', () => {
    const html = read('settings/index.html').split('\n');
    const from = html.indexOf('      // wide.js: start of the copy');
    const to = html.indexOf('      // wide.js: end of the copy');
    expect(from).toBeGreaterThan(0);
    const copy = html
      .slice(from + 1, to)
      .map(l => (l.startsWith('      ') ? l.slice(6) : l))
      .join('\n');
    expect(`${copy}\n`).toBe(ORIGINAL);
    expect(html.filter(l => l.includes('root.HbmWide = api;'))).toHaveLength(1);
    expect(html.join('\n')).not.toMatch(/src="[^"]*wide\.js"/);
  });

  it('Prettier gives the original its own width, so the copy stays equal', () => {
    const cfg = JSON.parse(read('.prettierrc.json')) as {
      printWidth: number;
      overrides: Array<{ files: string[]; options: { printWidth: number } }>;
    };
    const o = cfg.overrides.find(x => x.files.includes('settings/wide.js'));
    expect(o?.options.printWidth).toBe(cfg.printWidth - 6);
  });

  it('is safe inside a script of a page, and plain old JavaScript', () => {
    expect(ORIGINAL.toLowerCase()).not.toContain('</script');
    expect(ORIGINAL).not.toContain('<!--');
    expect(ORIGINAL).not.toMatch(/=>|\blet\s|\bconst\s|`/);
    expect(ORIGINAL).not.toMatch(/innerHTML|eval\(|new Function/);
  });

  it('keeps nothing and asks nobody else', () => {
    // 0.6.7: it only empties what the browser copied into this tab.
    expect(ORIGINAL.match(/sessionStorage\S*/g)).toEqual([
      'sessionStorage.clear();',
    ]);
    expect(ORIGINAL).not.toMatch(
      /localStorage|cookie|indexedDB|XMLHttp|WebSocket|Beacon/
    );
    // 0.6.7: but for one look at the icon of the app, at the https name of
    // this same Homey, without login (wide-home.test.ts).
    expect(ORIGINAL.match(/fetch\(.*/g)).toEqual(['fetch(icon.href, {']);
  });
});
