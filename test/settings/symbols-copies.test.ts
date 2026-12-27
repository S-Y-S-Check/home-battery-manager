import { existsSync, readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { FakeEl } from './page-runner';

/**
 * 0.5.0: one set of symbols for the settings page and the
 * widgets. The original is settings/symbols.js; the page carries an exact
 * copy inside its script (6 spaces in, as the rest of the script; Athom
 * documents no other file next to a settings page), a widget a copy in its
 * public/ folder or, like the page, inside its script. No build step: this
 * test keeps every copy the same as the original.
 *
 * To change a symbol: edit settings/symbols.js, run Prettier on it (its
 * own width of 74, .prettierrc.json, so the copy 6 spaces in formats the
 * same), then copy it: into settings/index.html between the comment
 * "an exact copy of settings/symbols.js" and "// Every value is rendered",
 * every line 6 spaces in, and over each widgets/<id>/public/symbols.js.
 */

const root = path.join(__dirname, '../..');
const read = (f: string): string => readFileSync(path.join(root, f), 'utf8');
const ORIGINAL = read('settings/symbols.js');
const LINES = ORIGINAL.replace(/\n$/, '').split('\n');

/** The copy inside an HTML page (6 spaces in), or null when it has none. */
function inlineCopy(html: string): string | null {
  const lines = html.split('\n');
  const at = lines.indexOf(`      ${LINES[0]}`);
  if (at < 0) return null;
  return lines
    .slice(at, at + LINES.length)
    .map(l => (l.startsWith('      ') ? l.slice(6) : l))
    .join('\n')
    .concat('\n');
}

const widgets = readdirSync(path.join(root, 'widgets')).filter(id =>
  existsSync(path.join(root, 'widgets', id, 'public/index.html'))
);

describe('every copy of the symbols is the original', () => {
  it('the settings page carries it inside its script, the same byte for byte', () => {
    const html = read('settings/index.html');
    expect(inlineCopy(html)).toBe(ORIGINAL);
    // Once: two copies would be two sets.
    expect(html.split(`      ${LINES[0]}`).length).toBe(2);
  });

  it('a widget that uses it has the same file or the same copy', () => {
    expect(widgets.length).toBeGreaterThanOrEqual(9);
    for (const id of widgets) {
      const dir = `widgets/${id}/public`;
      const html = read(`${dir}/index.html`);
      const file = path.join(root, dir, 'symbols.js');
      if (existsSync(file)) {
        expect(read(`${dir}/symbols.js`), dir).toBe(ORIGINAL);
        expect(html, dir).toMatch(/<script[^>]+src="symbols\.js"/);
      } else {
        expect(html, dir).not.toMatch(/src="[^"]*symbols\.js"/);
      }
      const inline = inlineCopy(html);
      if (inline !== null) expect(inline, dir).toBe(ORIGINAL);
      // A widget that draws a symbol has the set.
      if (/EmsSymbols\./.test(html)) {
        expect(existsSync(file) || inline !== null, dir).toBe(true);
      }
    }
  });

  it('Prettier gives the original its own width, so the copies stay equal', () => {
    const cfg = JSON.parse(read('.prettierrc.json')) as {
      printWidth: number;
      overrides: Array<{ files: string[]; options: { printWidth: number } }>;
    };
    const o = cfg.overrides.find(x => x.files.includes('settings/symbols.js'));
    expect(o?.options.printWidth).toBe(cfg.printWidth - 6);
    expect(o?.files).toContain('widgets/*/public/symbols.js');
  });

  it('is safe inside a script of a page, and plain old JavaScript', () => {
    expect(ORIGINAL.toLowerCase()).not.toContain('</script');
    expect(ORIGINAL).not.toContain('<!--');
    // No emoji: the drawings are drawn.
    expect(ORIGINAL).not.toMatch(/\p{Extended_Pictographic}/u);
    // ES5 for old web views: no arrows, let, const or template strings.
    expect(ORIGINAL).not.toMatch(/=>|\blet\s|\bconst\s|`/);
  });
});

interface Symbols {
  version: number;
  KINDS: Record<string, Array<string | number>>;
  css: string;
  install: (doc?: unknown) => boolean;
  draw: (kind: string, v: unknown, doc?: unknown) => FakeEl | null;
  pair: (kind: string, v: unknown, word: string, doc?: unknown) => FakeEl;
}

/** The original run on its own, with a document that has a head. */
function load(withHead = true): { sym: Symbols; head: FakeEl } {
  const head = new FakeEl('head');
  const document = {
    head: withHead ? head : undefined,
    getElementById: (id: string) => head.all().find(x => x.id === id) ?? null,
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    createTextNode: (t: string) => t,
  };
  const ctx: Record<string, unknown> = { document };
  vm.createContext(ctx);
  vm.runInContext(ORIGINAL, ctx);
  return { sym: ctx.EmsSymbols as Symbols, head };
}

describe('the drawings', () => {
  it('every kind and value has its own drawing, hidden from screen readers', () => {
    const { sym } = load();
    expect(sym.version).toBe(1);
    expect(sym.KINDS).toEqual({
      wx: [
        'clear',
        'partly',
        'cloudy',
        'fog',
        'rain',
        'snow',
        'storm',
        'night',
      ],
      sun: [1, 2, 3, 4],
      price: [1, 2, 3, 4, 5],
      act: ['self', 'charge', 'hold', 'res', 'dis', 'sell'],
    });
    const drawn: string[] = [];
    for (const [kind, values] of Object.entries(sym.KINDS)) {
      for (const v of values) {
        const svg = sym.draw(kind, v)!;
        expect(svg.tag).toBe('svg');
        expect(svg.getAttribute('class')).toBe(`ds-sym ds-${kind}`);
        expect(svg.getAttribute('viewBox')).toBe('0 0 24 24');
        expect(svg.getAttribute('aria-hidden')).toBe('true');
        // No text inside: the word next to it is the text.
        expect(svg.textContent).toBe('');
        // Colours only by class, so a dark theme can change them.
        for (const part of svg.all()) {
          expect(part.getAttribute('fill')).toBeNull();
          expect(part.getAttribute('stroke')).toBeNull();
        }
        drawn.push(JSON.stringify(svg.all().map(x => [x.tag, x.attrs])));
      }
    }
    expect(new Set(drawn).size).toBe(23);
  });

  it('nothing for what it does not know', () => {
    const { sym } = load();
    expect(sym.draw('wx', 'hail')).toBeNull();
    expect(sym.draw('wx', 'toString')).toBeNull();
    expect(sym.draw('sun', 5)).toBeNull();
    expect(sym.draw('sun', '2')).toBeNull();
    expect(sym.draw('price', 0)).toBeNull();
    expect(sym.draw('act', 'trade')).toBeNull();
    expect(sym.draw('nope', 1)).toBeNull();
    expect(sym.draw('constructor', 1)).toBeNull();
  });

  it('adds its colours to the page once, light and dark', () => {
    const { sym, head } = load();
    sym.draw('sun', 2);
    sym.draw('price', 4);
    const styles = head.all().filter(x => x.tag === 'style');
    expect(styles).toHaveLength(1);
    expect(styles[0]!.textContent).toBe(sym.css);
    expect(sym.css).toContain('@media (prefers-color-scheme: dark)');
    // Every class a drawing uses has a rule.
    for (const cls of ['ds-y', 'ds-cl', 'ds-b', 'ds-g', 'ds-n', 'ds-o']) {
      expect(sym.css).toContain(`.ds-sym .${cls}{`);
    }
    // A page without a head (a test stand-in) still gets its drawings.
    const bare = load(false);
    expect(bare.sym.install()).toBe(false);
    expect(bare.sym.draw('wx', 'rain')).not.toBeNull();
  });

  it('a symbol with its word; an unknown one keeps the word', () => {
    const { sym } = load();
    const p = sym.pair('price', 5, 'heel duur');
    expect(p.className).toBe('ds-pair');
    expect(p.children).toHaveLength(2);
    expect(p.textContent).toBe('heel duur');
    const only = sym.pair('price', 9, 'duur');
    expect(only.children).toEqual(['duur']);
  });
});
