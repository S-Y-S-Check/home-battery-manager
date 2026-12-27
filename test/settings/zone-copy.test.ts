import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';

/**
 * 0.7.0: settings/zone.js is the clock of the Homey. The settings page and
 * every widget carry an exact copy inside their script, 6 spaces in. After a
 * change: Prettier, then `node scripts/copy-report.cjs`.
 */

const root = path.join(__dirname, '../..');
const read = (f: string): string => readFileSync(path.join(root, f), 'utf8');
const ORIGINAL = read('settings/zone.js');
const WIDGETS = readdirSync(path.join(root, 'widgets')).map(
  id => `widgets/${id}/public/index.html`
);
const PAGES = ['settings/index.html', ...WIDGETS];
const START = '      // zone.js: start of the copy\n';
const END = '      // zone.js: end of the copy\n';

describe('the copies of zone.js', () => {
  it('are the original, once in the page and in every widget', () => {
    expect(WIDGETS).toHaveLength(9);
    for (const file of PAGES) {
      const html = read(file);
      const from = html.indexOf(START) + START.length;
      expect(from, file).toBeGreaterThan(START.length);
      const copy = html.slice(from, html.indexOf(END));
      expect(copy.replace(/^ {6}/gm, ''), file).toBe(ORIGINAL);
      expect(html.split('root.HbmZone = {'), file).toHaveLength(2);
      expect(html, file).not.toMatch(/src="[^"]*zone\.js"/);
    }
  });

  it('Prettier gives the original its own width, so the copies stay equal', () => {
    const cfg = JSON.parse(read('.prettierrc.json')) as {
      printWidth: number;
      overrides: Array<{ files: string[]; options: { printWidth: number } }>;
    };
    const o = cfg.overrides.find(x => x.files.includes('settings/zone.js'));
    expect(o?.options.printWidth).toBe(cfg.printWidth - 6);
  });

  it('is safe inside a script of a page, and plain old JavaScript', () => {
    expect(ORIGINAL.toLowerCase()).not.toContain('</script');
    expect(ORIGINAL).not.toContain('<!--');
    expect(ORIGINAL).not.toMatch(/=>|\blet\s|\bconst\s|`/);
  });

  it('a widget knows the zone before it draws', () => {
    for (const file of WIDGETS) {
      expect(read(file), file).toContain(
        `.then(function (data) {
              HbmZone.set(data && data.timeZone);
              root.innerHTML = '';`
      );
    }
  });
});

/**
 * No clock but that of the Homey. A date that is asked for its hour or its
 * day has to come from HbmZone.date(...): on a device in another zone
 * new Date(...) gives another hour, and nobody at home ever sees it.
 */
describe('nothing on the page reads the clock of the device', () => {
  const FIELD =
    'Hours|Minutes|Seconds|Milliseconds|Date|Day|Month|FullYear|Year';
  const CLOCK = `(?:[gs]et(?:${FIELD})|to(?:Date|Time)String|toLocale(?:Date|Time)?String)\\(`;
  const others = readdirSync(path.join(root, 'settings'))
    .filter(f => f.endsWith('.js') && f !== 'zone.js')
    .map(f => `settings/${f}`);

  /** The places that do, as [line, code]. */
  function loose(source: string): Array<[number, string]> {
    const out: Array<[number, string]> = [];
    const code = source.replace(
      /\/\/ zone\.js: start of the copy[\s\S]*?zone\.js: end of the copy/,
      s => s.replace(/[^\n]/g, '')
    );
    const say = (at: number) =>
      out.push([
        code.slice(0, at).split('\n').length,
        code.slice(at, at + 60).replace(/\s+/g, ' '),
      ]);
    // new Date(2027, 2, 28): midnight on the clock of the device.
    for (const m of code.matchAll(
      /new Date\((?!Date\.UTC\()[^()]*(?:\([^()]*\)[^()]*)*,/g
    ))
      say(m.index);
    // new Date(ms).getHours()
    for (const m of code.matchAll(
      new RegExp(`new Date\\((?:[^()]|\\([^()]*\\))*\\)\\s*\\.${CLOCK}`, 'g')
    ))
      if (!/timeZone:/.test(code.slice(m.index, m.index + 300))) say(m.index);
    // var d = new Date(ms); ... d.getHours(). What a function is given is not
    // followed here: the page drawn elsewhere shows it (zone-page.test.ts).
    for (const m of code.matchAll(
      new RegExp(`\\b(\\w+)\\s*\\.${CLOCK}`, 'g')
    )) {
      const name = `\\b${m[1]}\\b`;
      const made = [
        ...code
          .slice(0, m.index)
          .matchAll(
            new RegExp(
              `\\bfunction\\b[^()]*\\([^()]*${name}|${name}\\s*=\\s*(new Date\\b)?`,
              'g'
            )
          ),
      ].at(-1);
      if (made?.[1]) say(m.index);
    }
    return out;
  }

  it('the page, its files and the widgets', () => {
    for (const file of [...PAGES, ...others]) {
      expect(loose(read(file)), file).toEqual([]);
    }
  });

  it('and it would be seen', () => {
    for (const bad of [
      'var d = new Date(ms);\nreturn d.getHours();',
      'if (new Date(a.b(c)).getDay() === 0) x();',
      'var d = HbmZone.date(ms);\nd = new Date(ms - 60000);\nd.getDate();',
      "p.textContent = 'x ' + new Date(s.at).toLocaleString();",
      'var m = new Date(+m[1], +m[2] - 1, 1).getTime();',
      'var d = new Date();\nd.setHours(0, 0, 0, 0);',
    ])
      expect(loose(bad), bad).not.toEqual([]);
    for (const good of [
      'var d = HbmZone.date(ms);\nreturn d.getHours();',
      'var w = new Date(Date.UTC(+m[1], +m[2] - 1, 1)).getUTCDay();',
      'new Date(p + "T12:00:00Z").toLocaleDateString("nl", { timeZone: "UTC" });',
      'var ms = new Date(st.at).getTime();',
      'var d = new Date(x + "Z");\nfunction iso(d) {\n  return d.getDate();\n}',
    ])
      expect(loose(good), good).toEqual([]);
  });
});
