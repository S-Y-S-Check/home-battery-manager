import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { BATTERY_MODELS, capacityOptions } from '../../lib/ems/battery-models';
import { FakeEl } from './page-runner';

/**
 * 0.7.2 (owner, 26-12: the lying battery looked like an AA cell): the battery
 * as it stands in the house (settings/tower.js). What it shows, for every
 * model and every state, and what the jury and the designer asked of it.
 */

const root = path.join(__dirname, '../..');
const read = (f: string): string => readFileSync(path.join(root, f), 'utf8');

interface Options {
  model?: string | null;
  units?: number | null;
  soc?: number | null;
  min?: number | null;
  res?: number | null;
  does?: string;
  look?: string;
  more?: boolean;
  of?: number;
  w?: number;
  h?: number;
  bare?: boolean;
  label?: string;
}
interface Drawing {
  svg: FakeEl;
  w: number;
  h: number;
  at: (pct: number) => number;
}
const TOWER = (() => {
  const document = {
    head: new FakeEl('head'),
    createElement: (tag: string) => new FakeEl(tag),
    createElementNS: (_ns: string, tag: string) => new FakeEl(tag),
    getElementById: () => null,
  };
  const ctx: Record<string, unknown> = { document };
  vm.createContext(ctx);
  vm.runInContext(read('settings/tower.js'), ctx);
  return ctx.EmsTower as {
    css: string;
    SHAPES: Record<string, { w: number; m: number; head: string }>;
    draw: (o: Options) => Drawing;
  };
})();
const CHRIS: Options = { model: 'S2400', units: 3, min: 10, does: 'hold' };
const draw = (o: Options = {}): Drawing => TOWER.draw({ ...CHRIS, ...o });

/** The parts with this class, in the order they are drawn. */
const parts = (d: Drawing, cls: string): FakeEl[] =>
  d.svg.all().filter(x => (x.attrs.class ?? '').split(' ').includes(cls));
const num = (x: FakeEl, k: string): number => Number(x.attrs[k]);
const sum = (xs: FakeEl[], k: string): number =>
  xs.reduce((a, x) => a + num(x, k), 0);
/** How high a line across the drawing stands, from the top. */
const lineY = (x: FakeEl): number =>
  Number(/^M[\d.]+ ([\d.]+)H/.exec(x.attrs.d!)![1]);

describe('the battery that stands there', () => {
  it('as many rooms as modules, for every number the app knows', () => {
    for (const m of BATTERY_MODELS)
      for (const o of capacityOptions(m)) {
        const d = draw({ model: m.id, units: o.units });
        expect(parts(d, 'bt-room'), `${m.id} ${o.units}`).toHaveLength(o.units);
      }
    // U6000: up to 24 kWh, four of them.
    expect(parts(draw({ model: 'U6000', units: 4 }), 'bt-room')).toHaveLength(
      4
    );
  });

  it('one of a row: every number of modules in the same scale', () => {
    for (const model of ['S2400', 'S2400AC', 'S4800']) {
      const max = model === 'S4800' ? 3 : 4;
      const row = Array.from({ length: max }, (_, i) =>
        draw({ model, units: i + 1, of: max, w: 38, h: 119, bare: true })
      );
      const width = new Set(row.map(d => num(d.svg, 'width')));
      expect(width.size, model).toBe(1);
      // Each module makes it as much higher, and the highest fits.
      const step = row.slice(1).map((d, i) => d.h - row[i]!.h);
      expect(new Set(step).size, model).toBe(1);
      expect(step[0]!, model).toBeGreaterThan(20);
      expect(row.at(-1)!.h, model).toBeLessThanOrEqual(119);
    }
    // Alone it takes the room there is.
    const one = { units: 1, w: 72, h: 146 };
    expect(draw({ ...one, of: 1 }).h).toBe(draw(one).h);
  });

  it('knows every model of the app', () => {
    expect(Object.keys(TOWER.SHAPES).sort()).toEqual(
      BATTERY_MODELS.map(m => m.id).sort()
    );
  });

  it('not known: a plain cabinet, and never a number of modules', () => {
    for (const o of [
      { model: null, units: null },
      { model: 'S2400', units: null },
      { model: 'S9999', units: 3 },
      { model: 'S2400', units: 0 },
    ]) {
      const d = draw(o);
      expect(parts(d, 'bt-room'), JSON.stringify(o)).toHaveLength(1);
      expect(parts(d, 'bt-strip')).toHaveLength(0); // the light of a S model
    }
  });

  it('has the proportions of the device: twice as high as wide, a dark head', () => {
    const d = draw({ soc: 27 });
    const metal = parts(d, 'bt-metal')[0]!;
    // 450 x 780 mm of modules under a head of 148 and a slot of 22.
    expect(num(metal, 'height') / num(metal, 'width')).toBeCloseTo(
      780 / 450,
      1
    );
    expect(d.h / num(metal, 'width')).toBeCloseTo(950 / 450, 0);
  });

  it('its place is as wide for every battery, and while the page waits', () => {
    const wait = TOWER.draw({ look: 'wait', w: 72, h: 146 });
    const sizes = BATTERY_MODELS.flatMap(m =>
      capacityOptions(m).map(o => ({ model: m.id, units: o.units }))
    );
    for (const h of [146, 134])
      for (const o of [...sizes, { model: null, units: null }])
        for (const more of [false, true]) {
          const d = draw({ ...o, more, w: 72, h });
          expect(d.w, JSON.stringify([o, more, h])).toBe(wait.w);
          expect(num(d.svg, 'width')).toBe(72);
          expect(d.h).toBeLessThanOrEqual(h);
        }
    // And the pale cabinet itself is as wide as the S2400 with three modules.
    expect(num(parts(wait, 'bt-metal')[0]!, 'width')).toBe(
      num(parts(draw({ w: 72, h: 146 }), 'bt-metal')[0]!, 'width')
    );
  });

  it('more than one: another one stands behind it, well in sight', () => {
    const one = draw({ bare: true });
    const two = draw({ bare: true, more: true });
    expect(parts(one, 'bt-back')).toHaveLength(0);
    const back = parts(two, 'bt-back')[0]!;
    // 9 px of it could be seen; now 13, next to the white around the first.
    expect(back.attrs.transform).toBe('translate(16 0)');
    expect(two.w - one.w).toBe(16);
    expect(num(parts(two, 'bt-halo')[0]!, 'width')).toBe(one.w + 6);
    const small = draw({ bare: true, more: true, w: 52, h: 110 });
    expect(parts(small, 'bt-back')[0]!.attrs.transform).toBe('translate(12 0)');
  });
});

describe('its charge', () => {
  it('is that of all modules together, from the ground up', () => {
    const all = sum(parts(draw(), 'bt-room'), 'height');
    for (const soc of [5, 27, 33, 50, 81, 99, 100]) {
      const fill = parts(draw({ soc }), 'bt-fill');
      expect(sum(fill, 'height') / all, String(soc)).toBeCloseTo(soc / 100, 1);
      expect(fill).toHaveLength(Math.ceil((soc / 100) * 3 - 0.001));
    }
    expect(parts(draw({ soc: 0 }), 'bt-fill')).toHaveLength(0);
    expect(parts(draw({ soc: null }), 'bt-fill')).toHaveLength(0);
  });

  it('a full one is full: the green reaches the metal of every module', () => {
    const d = draw({ soc: 100 });
    const rooms = parts(d, 'bt-room');
    const fill = parts(d, 'bt-fill');
    expect(fill.map(x => [x.attrs.y, x.attrs.height])).toEqual(
      rooms.map(x => [x.attrs.y, x.attrs.height])
    );
    // Neither a line on top of it, that looks like a bit that is missing.
    expect(parts(d, 'bt-level')).toHaveLength(0);
  });

  it('has a thin line on top of it, where the charge stands', () => {
    for (const soc of [2, 27, 50, 67, 81, 98]) {
      const d = draw({ soc });
      const level = parts(d, 'bt-level');
      expect(level, String(soc)).toHaveLength(1);
      expect(Math.abs(d.h - lineY(level[0]!) - d.at(soc))).toBeLessThan(1.8);
    }
  });

  it('empty at its lower limit: another colour, and that limit is its edge', () => {
    const d = draw({ soc: 10, look: 'empty' });
    expect(d.svg.attrs.class).toContain('bt-empty');
    expect(TOWER.css).toMatch(/\.bt-empty \.bt-fill\{fill:var\(--bt-pale\)\}/);
    expect(parts(d, 'bt-min')).toHaveLength(0);
  });
});

describe('its lines', () => {
  it('the lower limit and the reserve stand at their own height', () => {
    const d = draw({ soc: 52, res: 30 });
    const [min, minOut] = parts(d, 'bt-min');
    const [res, resOut] = parts(d, 'bt-res');
    expect(d.h - lineY(min!)).toBeCloseTo(d.at(10), 0);
    expect(d.h - lineY(res!)).toBeCloseTo(d.at(30), 0);
    // And out to the right, to the words beside it.
    expect(lineY(minOut!)).toBe(lineY(min!));
    expect(lineY(resOut!)).toBe(lineY(res!));
    expect(minOut!.attrs.d).toMatch(/H81$/);
  });

  it('both at one height: only the reserve; empty: only its words', () => {
    const same = draw({ soc: 52, min: 30, res: 30 });
    expect(parts(same, 'bt-min')).toHaveLength(0);
    expect(parts(same, 'bt-res')).toHaveLength(2);
    // At the limit no words of it stand beside it, those of the reserve do.
    const empty = draw({ soc: 10, res: 30, look: 'empty' });
    expect(parts(empty, 'bt-out').map(x => x.attrs.class)).toEqual([
      'bt-res bt-out',
    ]);
  });

  it('bare: no marks beside it, and as wide as the battery', () => {
    const d = draw({ soc: 52, res: 30, bare: true });
    expect(parts(d, 'bt-out')).toHaveLength(0);
    expect(d.w).toBe(num(parts(d, 'bt-metal')[0]!, 'width'));
  });

  it('the lower limit is weaker than the level of the charge', () => {
    const width = (cls: string): number =>
      Number(
        new RegExp(`\\.bt \\.${cls}\\{[^}]*stroke-width:([\\d.]+)`).exec(
          TOWER.css
        )![1]
      );
    expect(width('bt-min')).toBeLessThan(width('bt-level'));
    expect(TOWER.css).toMatch(/\.bt-min\.bt-on\{[^}]*opacity:0\.7\}/);
  });

  it('the dashes of the reserve are whole ones', () => {
    for (const units of [1, 2, 3, 4]) {
      const d = draw({ units, soc: 52, res: 30 });
      const len = num(parts(d, 'bt-res')[0]!, 'pathLength');
      expect((len + 3.4) / 8.4).toBeCloseTo(Math.round((len + 3.4) / 8.4), 6);
    }
  });
});

describe('what it does, and when nobody knows', () => {
  const sign = (o: Options): FakeEl =>
    draw(o)
      .svg.all()
      .filter(x => x.tag === 'g' && /scale/.test(x.attrs.transform ?? ''))[0]!;
  const shape = (g: FakeEl): string =>
    JSON.stringify(g.all().map(x => x.attrs));

  it('each its own sign in the head, not only a colour', () => {
    const all = [
      { does: 'charge' },
      { does: 'self' },
      { does: 'hold' },
      { look: 'old' },
      { look: 'wait' },
    ].map(o => shape(sign(o)));
    expect(new Set(all).size).toBe(5);
  });

  it('not known what it does: no sign, not that it stands still', () => {
    expect(sign({ does: undefined, soc: 40 })).toBeUndefined();
    expect(sign({ does: 'hold', soc: 40 })).toBeDefined();
  });

  // The jury: not to be told apart at arm's length; it was 11 px in the widget.
  it('the sign is at least 17 px high, in the widget too', () => {
    for (const o of [{}, { w: 52, h: 110, bare: true }]) {
      const s = sign({ ...o, does: 'self' });
      const scale = Number(/scale\(([\d.]+)\)/.exec(s.attrs.transform!)![1]);
      expect(scale * 16).toBeGreaterThanOrEqual(16.9);
    }
  });

  it('no contact: stripes for the charge, dashed, its lines still there', () => {
    const d = draw({ soc: 81, res: 30, look: 'old', does: 'self' });
    expect(parts(d, 'bt-fill')).toHaveLength(0);
    expect(parts(d, 'bt-level')).toHaveLength(0);
    expect(parts(d, 'bt-hatch').length).toBeGreaterThan(10);
    // Nothing of what it did then as if it does it now.
    expect(d.svg.attrs.class).toBe('bt bt-old');
    expect(parts(d, 'bt-min')).toHaveLength(2);
    expect(parts(d, 'bt-res')).toHaveLength(2);
    // The dashes as clear as the letters; the line of the reserve grey.
    expect(TOWER.css).toMatch(
      /\.bt-old \.bt-rim\{stroke:var\(--bt-ink\);stroke-width:2;\nstroke-dasharray/
    );
    expect(TOWER.css).toMatch(/\.bt-old \.bt-res\{stroke:var\(--bt-dim\)\}/);
  });

  it('nothing read yet: an empty cabinet without lines', () => {
    const d = draw({ soc: 40, res: 30, look: 'wait', does: 'charge' });
    for (const cls of ['bt-fill', 'bt-hatch', 'bt-min', 'bt-res', 'bt-level'])
      expect(parts(d, cls), cls).toHaveLength(0);
    expect(d.svg.attrs.class).toBe('bt bt-wait');
  });

  it('for a screen reader: its words, or nothing at all', () => {
    expect(
      draw({ label: 'S2400 met 3 modules, 27 % vol' }).svg.attrs
    ).toMatchObject({
      role: 'img',
      'aria-label': 'S2400 met 3 modules, 27 % vol',
    });
    expect(draw().svg.attrs['aria-hidden']).toBe('true');
  });
});

describe('small, as in the widget and on Inzicht, Accu', () => {
  it('one line between two modules, without the edges of the metal', () => {
    const d = draw({ soc: 27, w: 52, h: 110, bare: true });
    const rooms = parts(d, 'bt-room');
    const gaps = rooms
      .slice(1)
      .map((x, i) => num(rooms[i]!, 'y') - num(x, 'y') - num(x, 'height'));
    expect(gaps).toEqual([2, 2]);
    expect(parts(d, 'bt-low')).toHaveLength(0);
    // Large: the metal of both, and one line where they meet.
    const large = draw({ soc: 27 });
    expect(parts(large, 'bt-low')).toHaveLength(3);
    expect(parts(large, 'bt-rim')).toHaveLength(3); // around, and two between
    expect(parts(d, 'bt-rim')).toHaveLength(1);
  });
});

describe('its colours, in both themes', () => {
  const css = TOWER.css;
  const light = css.slice(0, css.indexOf('@media'));
  const dark = css.slice(css.indexOf('@media'));
  const colour = (block: string, name: string): string =>
    new RegExp(`--bt-${name}:(#[0-9a-f]{3,6})`).exec(block)![1]!;
  const lum = (hex: string): number => {
    const h = hex.length === 4 ? hex.replace(/[0-9a-f]/g, x => x + x) : hex;
    const [r, g, b] = [1, 3, 5].map(i => {
      const c = parseInt(h.slice(i, i + 2), 16) / 255;
      return c <= 0.04045 ? c / 12.92 : ((c + 0.055) / 1.055) ** 2.4;
    });
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b!;
  };
  const contrast = (a: string, b: string): number => {
    const [x, y] = [lum(a), lum(b)].sort((p, q) => q - p);
    return (x! + 0.05) / (y! + 0.05);
  };

  it('the charge has the green of the battery in “Vandaag tot nu”', () => {
    const html = read('settings/index.html');
    const mix = [
      ...html.matchAll(/\.mix-battery \{\s*background: (#[0-9a-f]{6});/g),
    ].map(m => m[1]);
    expect(mix).toHaveLength(2);
    expect([colour(light, 'fill'), colour(dark, 'fill')]).toEqual(mix);
  });

  it('the charge stands out against an empty module', () => {
    expect(
      contrast(colour(light, 'fill'), colour(light, 'room'))
    ).toBeGreaterThan(4);
    expect(
      contrast(colour(dark, 'fill'), colour(dark, 'room'))
    ).toBeGreaterThan(4);
  });

  it('dark: the head and the empty modules are lighter than the card', () => {
    const card = /--sh-page: (#[0-9a-f]{6});/g;
    const cards = [...read('settings/index.html').matchAll(card)].map(
      m => m[1]!
    );
    expect(cards).toContain('#111722');
    for (const page of [...cards.filter(c => lum(c) < 0.05), '#1c1c1e'])
      for (const part of ['head', 'room'])
        expect(
          contrast(colour(dark, part), page),
          `${part} on ${page}`
        ).toBeGreaterThan(1.25);
    // And the head has an edge all around, that shows.
    expect(contrast(colour(dark, 'edge'), '#111722')).toBeGreaterThan(3);
  });

  it('the widget gets the dark ones by the class of the dashboard', () => {
    expect(dark).toContain('body:not(.homey-widget) .bt{');
    const [page, widget] = [
      /body:not\(\.homey-widget\) \.bt(\{[^}]*\})/,
      /\.homey-dark-mode \.bt(\{[^}]*\})/,
    ].map(r => r.exec(dark)![1]);
    expect(widget).toBe(page);
  });
});
