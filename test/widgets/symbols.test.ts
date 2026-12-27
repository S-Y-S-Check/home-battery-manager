import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';
import { describe, expect, it } from 'vitest';
import { EXAMPLE_AT, widgetExamples } from '../../lib/widgets/examples';
import {
  WIDGET_KINDS,
  type EnergyWidget,
  type PricesWidget,
  type SunWidget,
  type WidgetKind,
  type WidgetLang,
} from '../../lib/widgets/view';
import { FakeNode, pageHtml, runPage, textsOf } from './page-runner';

/**
 * 0.5.0 (D3b): the symbols of the settings page in the widgets, each next
 * to its word. Thuisaccu nu and Energieplan: what the battery does, in the
 * colour of the action (it was a dot of that colour); Energie nu: what the
 * battery does now; Stroomprijs: the price now in five steps; Zon: the sun
 * in four steps and the weather of today and tomorrow. Each of these pages
 * carries the copy of settings/symbols.js at the top of its script (test
 * symbols-copies keeps it the same), so the drawings here are the real ones.
 */

const root = path.join(__dirname, '../..');
const ORIGINAL = readFileSync(path.join(root, 'settings/symbols.js'), 'utf8');

/** The set of symbols on its own, drawing into the same stand-in. */
function canonical(): {
  draw: (kind: string, v: unknown) => FakeNode | null;
  css: string;
} {
  const ctx: Record<string, unknown> = {
    document: {
      createElement: (tag: string) => new FakeNode(tag),
      createElementNS: (_ns: string, tag: string) => new FakeNode(tag),
      createTextNode: (t: string) => t,
      getElementById: () => null,
    },
  };
  vm.createContext(ctx);
  vm.runInContext(ORIGINAL, ctx);
  return ctx.EmsSymbols as ReturnType<typeof canonical>;
}
const SET = canonical();

/** The parts of a drawing, to compare it with the original. */
function shape(n: FakeNode): unknown {
  return [
    n.tag,
    n.attrs,
    n.children.map(c => (typeof c === 'string' ? c : shape(c))),
  ];
}
const drawn = (kind: string, v: unknown): unknown => shape(SET.draw(kind, v)!);

/** Every symbol in the widget, in order. */
function symbols(n: FakeNode): FakeNode[] {
  const out: FakeNode[] = [];
  const walk = (x: FakeNode): void => {
    if (x.tag === 'svg' && /\bds-sym\b/.test(x.attrs.class ?? '')) out.push(x);
    for (const c of x.children) if (c instanceof FakeNode) walk(c);
  };
  walk(n);
  return out;
}
function byClass(n: FakeNode, cls: string): FakeNode[] {
  const out: FakeNode[] = [];
  const walk = (x: FakeNode): void => {
    if (x.className.split(' ').includes(cls)) out.push(x);
    for (const c of x.children) if (c instanceof FakeNode) walk(c);
  };
  walk(n);
  return out;
}

function example(kind: WidgetKind, lang: WidgetLang = 'nl') {
  return widgetExamples(lang).find(x => x.kind === kind)!;
}

/** The page without its copy of the symbols (an older or broken page). */
function withoutSet(html: string): string {
  const lines = html.split('\n');
  const from = lines.findIndex(l => l.startsWith('      /* EmsSymbols '));
  const to = lines.indexOf('      })(globalThis);', from);
  expect(from).toBeGreaterThan(0);
  lines.splice(from, to - from + 1);
  return lines.join('\n');
}

async function draw(
  kind: WidgetKind,
  data: unknown = example(kind).data,
  o: { lang?: WidgetLang; bare?: boolean } = {}
): Promise<FakeNode> {
  const lang = o.lang ?? 'nl';
  const html = o.bare ? withoutSet(pageHtml(kind)) : pageHtml(kind);
  const run = await runPage(
    html,
    {
      __: k => (k as Record<string, string>)[lang],
      api: () => Promise.resolve(JSON.parse(JSON.stringify(data))),
      getSettings: () => example(kind).settings,
    },
    { nowMs: EXAMPLE_AT }
  );
  return run.root;
}

const SYMBOL_WIDGETS: WidgetKind[] = [
  'battery',
  'cost',
  'energy',
  'plan',
  'prices',
  'sun',
];

describe('which widgets carry the symbols', () => {
  it('the six that draw one; the others stay as they were', () => {
    const carry = WIDGET_KINDS.filter(k =>
      pageHtml(k).includes('      /* EmsSymbols ')
    );
    expect([...carry].sort()).toEqual([...SYMBOL_WIDGETS].sort());
  });

  it('a symbol stands in its line: Homey widgets draw every svg as a block', () => {
    for (const k of SYMBOL_WIDGETS) {
      const html = pageHtml(k);
      expect(html, k).toMatch(/\n {6}svg \{\n {8}display: block;/);
      expect(html, k).toMatch(
        /\n {6}svg\.ds-sym \{\n {8}display: inline-block;\n {8}margin-right: 4px;/
      );
    }
  });
});

describe('Thuisaccu nu: what the battery does now and next', () => {
  it('the symbol of the action in its colour, before "Plan" and "Daarna"', async () => {
    const w = await draw('battery');
    const [now, next, ...rest] = symbols(w);
    expect(rest).toHaveLength(0);
    expect(shape(now!)).toEqual(drawn('act', 'self'));
    expect(now!.style.color).toBe('var(--c-self)');
    expect(shape(next!)).toEqual(drawn('act', 'hold'));
    expect(next!.style.color).toBe('var(--c-hold)');
    // The words as pages.test.ts has them (0.5.3: the example is in
    // Schaduw, so "Plan:" instead of "Nu:").
    const lines = byClass(w, 'line').map(l => l.textContent);
    expect(lines).toEqual([
      'Plan: zelfconsumptie tot 19:30',
      'Daarna: bewaren vanaf 19:30',
    ]);
  });

  it('the reserve, charging and discharging; an unknown code as before', async () => {
    const base = example('battery').data as {
      action: { code: string };
      next: { code: string };
    };
    for (const [code, kind, colour] of [
      ['r', 'res', 'var(--c-hold)'],
      ['c', 'charge', 'var(--c-charge)'],
      ['d', 'dis', 'var(--c-dis)'],
      // Before 0.5.0 an unknown code got the dot of self-consumption.
      ['x', 'self', 'var(--c-self)'],
    ] as const) {
      const w = await draw('battery', {
        ...base,
        action: { ...base.action, code },
        next: null,
      });
      const [s] = symbols(w);
      expect(shape(s!), code).toEqual(drawn('act', kind));
      expect(s!.style.color).toBe(colour);
    }
  });
});

describe('Energieplan: the legend', () => {
  it('a symbol in the colour of each action instead of a dot', async () => {
    // 0.6.0: the legend names only what the shown plan holds; the example
    // has no block that discharges, so one quarter of it is made one here.
    const plan = JSON.parse(JSON.stringify(example('plan').data)) as {
      now: number;
      days: Array<{ start: number; cells: Array<Array<unknown>> }>;
    };
    let made = false;
    for (const d of plan.days) {
      d.cells.forEach((c, i) => {
        if (!made && d.start + i * 900_000 >= plan.now && c[0] !== null) {
          c[0] = 'd';
          made = true;
        }
      });
    }
    expect(made).toBe(true);
    const w = await draw('plan', plan);
    const s = symbols(w);
    expect(s.map(shape)).toEqual(
      ['self', 'charge', 'hold', 'dis'].map(k => drawn('act', k))
    );
    expect(s.map(x => x.style.color)).toEqual([
      'var(--c-self)',
      'var(--c-charge)',
      'var(--c-hold)',
      'var(--c-dis)',
    ]);
    expect(byClass(w, 'dot')).toHaveLength(0);
    // Each symbol with its word in one piece that never breaks.
    expect(
      byClass(w, 'key').map(k => [
        (k.children[0] as FakeNode).tag,
        k.children[1],
      ])
    ).toEqual([
      ['svg', 'zelfconsumptie'],
      ['svg', 'laden'],
      ['svg', 'bewaren'],
      ['svg', 'ontladen'],
    ]);
    expect(pageHtml('plan')).toMatch(/\.key \{\n {8}white-space: nowrap;/);
  });

  // 0.6.0: "ontladen" stood in the legend of a plan without discharging.
  it('names only the actions the shown plan holds', async () => {
    const words = async (data?: unknown): Promise<unknown[]> =>
      byClass(await draw('plan', data), 'key').map(k => k.children[1]);
    expect(await words()).toEqual(['zelfconsumptie', 'laden', 'bewaren']);
    const base = example('plan').data as {
      days: Array<{ start: number; cells: Array<Array<unknown>> }>;
    };
    const only = (code: string | null): unknown => {
      const p = JSON.parse(JSON.stringify(base)) as typeof base;
      for (const d of p.days) for (const c of d.cells) c[0] = code;
      return p;
    };
    expect(await words(only('s'))).toEqual(['zelfconsumptie']);
    expect(await words(only('d'))).toEqual(['ontladen']);
    // The reserve is drawn as holding.
    expect(await words(only('r'))).toEqual(['bewaren']);
    expect(await words(only(null))).toEqual([]);
  });

  // 0.6.0: "0,31 – 0,41 €/kWh" lay over the price bars and the line of now.
  it('the price range has a strip of its own above the drawing', async () => {
    const nodes = (n: FakeNode): FakeNode[] =>
      n.children.flatMap(c => (typeof c === 'string' ? [] : [c, ...nodes(c)]));
    const w = await draw('plan');
    const svg = nodes(w).find(x => x.tag === 'svg' && !x.className)!;
    expect(svg.attrs.viewBox).toBe('0 0 320 194');
    const kids = svg.children.filter(
      (c): c is FakeNode => typeof c !== 'string'
    );
    // The drawing is moved down as one piece; the label is not in it.
    expect(kids.map(k => k.tag)).toEqual(['g', 'text']);
    const [plot, label] = kids as [FakeNode, FakeNode];
    expect(plot.attrs.transform).toBe('translate(0,12)');
    expect(label.textContent).toBe('0,31 – 0,41 €/kWh');
    expect(Number(label.attrs.y)).toBeLessThanOrEqual(10);
    // Nothing of the drawing starts above its own top (y 0 = 12 in the
    // picture), so nothing lies under the label.
    const inPlot = nodes(plot);
    expect(inPlot.length).toBeGreaterThan(50);
    for (const x of inPlot) {
      const y = Number(x.attrs.y ?? x.attrs.y1 ?? 0);
      expect(y, x.tag).toBeGreaterThanOrEqual(0);
    }
  });
});

describe('Energie nu: what the battery does now', () => {
  const energy = example('energy').data as EnergyWidget;
  const kindOf = async (over: Partial<EnergyWidget>): Promise<unknown[]> =>
    symbols(await draw('energy', { ...energy, ...over })).map(shape);

  it('as the line under the picture says it', async () => {
    expect(await kindOf({})).toEqual([drawn('act', 'self')]); // levert
    expect(await kindOf({ batteryW: 1500 })).toEqual([drawn('act', 'charge')]);
    expect(await kindOf({ batteryW: 0 })).toEqual([drawn('act', 'hold')]);
    // Stand-by: the battery's own use is all it takes.
    expect(await kindOf({ batteryW: 37, batteryOwnW: 37 })).toEqual([
      drawn('act', 'hold'),
    ]);
    expect(await kindOf({ batteryW: null })).toEqual([]);
    const w = await draw('energy');
    expect(byClass(w, 'line')[0]!.textContent).toBe(
      'de accu levert · Schaduw · de app rekent mee, stuurt niet'
    );
  });

  it('0.6.7: only passing its own sun on is not called delivering', async () => {
    const w = await draw('energy', {
      ...(example('energy').data as object),
      passes: true,
    });
    expect(byClass(w, 'line')[0]!.textContent).toBe(
      'de accu geeft zon door · Schaduw · de app rekent mee, stuurt niet'
    );
  });
});

describe('Stroomprijs: the price now in five steps', () => {
  const prices = example('prices').data as PricesWidget;
  const sub = (w: FakeNode): FakeNode => byClass(w, 'sub')[0]!;

  it('the symbol and word of the step say which way the places count', async () => {
    const w = await draw('prices');
    expect(symbols(w).map(shape)).toEqual([drawn('price', 4)]);
    // 0.6.0: the place in words (was "plek 71 van 96").
    expect(sub(w).textContent).toBe('duur · 70 van 96 kwartieren goedkoper');
    // The symbol and its word in one piece that never breaks.
    const [key] = byClass(sub(w), 'key');
    expect(key!.children.map(c => (typeof c === 'string' ? c : c.tag))).toEqual(
      ['svg', 'duur']
    );
    const en = await draw('prices', example('prices', 'en').data, {
      lang: 'en',
    });
    // 0.6.0: English says "expensive", not "dear" (wording changed on purpose).
    expect(sub(en).textContent).toBe(
      'expensive · 70 of 96 quarter-hours cheaper'
    );
  });

  it('without a step or its word: as before 0.5.0', async () => {
    for (const over of [
      { nowStep: null },
      { nowWord: null },
      { nowStep: undefined, nowWord: undefined },
    ]) {
      const w = await draw('prices', { ...prices, ...over });
      expect(symbols(w)).toHaveLength(0);
      // 0.6.0: the place in words (was "plek 71 van 96 (1 = goedkoopst)").
      expect(sub(w).textContent).toBe('70 van 96 kwartieren goedkoper');
    }
    const none = await draw('prices', { ...prices, now: null });
    expect(symbols(none)).toHaveLength(0);
    expect(sub(none).textContent).toBe('');
  });

  it('0.6.0: the place in words; data of an older app says which way it counts', async () => {
    // The cheapest quarter of the day, as the app words it.
    const first = await draw('prices', {
      ...prices,
      nowRank: 'het goedkoopste van vandaag',
    });
    expect(sub(first).textContent).toBe('duur · het goedkoopste van vandaag');
    // Without the words (an app before 0.6.0): never a bare place.
    for (const over of [{ nowRank: null }, { nowRank: undefined }]) {
      const w = await draw('prices', { ...prices, ...over });
      expect(sub(w).textContent).toBe('duur · plek 71 van 96 (1 = goedkoopst)');
    }
  });
});

describe('Zon: the sun and the weather of today and tomorrow', () => {
  const sun = example('sun').data as SunWidget;

  it('a row per day: the step of the sun and the weather, each with its word', async () => {
    const w = await draw('sun');
    const [days] = byClass(w, 'days');
    expect(textsOf(days!)).toEqual([
      'Vandaag',
      'goed',
      'half bewolkt',
      'Morgen',
      'matig',
      'regen',
    ]);
    expect(symbols(days!).map(shape)).toEqual([
      drawn('sun', 3),
      drawn('wx', 'partly'),
      drawn('sun', 2),
      drawn('wx', 'rain'),
    ]);
  });

  it('what the app does not know stays empty; nothing known: no rows', async () => {
    const onlyWeather = {
      ...sun,
      steps: {
        ...sun.steps,
        today: null,
        tomorrow: null,
        weatherTomorrow: null,
      },
      stepWords: {
        ...sun.stepWords,
        today: null,
        tomorrow: null,
        weatherTomorrow: null,
      },
    };
    const w = await draw('sun', onlyWeather);
    const [days] = byClass(w, 'days');
    expect(textsOf(days!)).toEqual(['Vandaag', 'half bewolkt']);
    expect(days!.children).toHaveLength(3);
    expect(symbols(days!).map(shape)).toEqual([drawn('wx', 'partly')]);
    for (const over of [
      { steps: undefined, stepWords: undefined },
      {
        stepWords: {
          today: null,
          tomorrow: null,
          weatherToday: null,
          weatherTomorrow: null,
          weatherNow: null,
        },
      },
    ]) {
      const bare = await draw('sun', { ...sun, ...over });
      expect(byClass(bare, 'days')).toHaveLength(0);
      expect(symbols(bare)).toHaveLength(0);
    }
  });
});

describe('a page without the set still shows every word', () => {
  it('dots for the actions, the words of the steps alone, no error', async () => {
    const battery = await draw('battery', undefined, { bare: true });
    expect(symbols(battery)).toHaveLength(0);
    expect(byClass(battery, 'dot').map(d => d.style.background)).toEqual([
      'var(--c-self)',
      'var(--c-hold)',
    ]);
    const plan = await draw('plan', undefined, { bare: true });
    // 0.6.0: three, the example plan has no discharging.
    expect(byClass(plan, 'dot')).toHaveLength(3);
    const prices = await draw('prices', undefined, { bare: true });
    expect(symbols(prices)).toHaveLength(0);
    expect(byClass(prices, 'sub')[0]!.textContent).toBe(
      'duur · 70 van 96 kwartieren goedkoper'
    );
    const sun = await draw('sun', undefined, { bare: true });
    expect(symbols(sun)).toHaveLength(0);
    expect(textsOf(byClass(sun, 'days')[0]!)).toEqual([
      'Vandaag',
      'goed',
      'half bewolkt',
      'Morgen',
      'matig',
      'regen',
    ]);
    const energy = await draw('energy', undefined, { bare: true });
    expect(byClass(energy, 'dot')).toHaveLength(1);
  });
});

describe('dark: the settings page by the phone, a widget by Homey', () => {
  it('every dark colour twice: for the page and under homey-dark-mode', () => {
    const css = SET.css;
    const media = css.indexOf('@media (prefers-color-scheme: dark){');
    const close = css.indexOf('\n}', media);
    expect(media).toBeGreaterThan(0);
    const inMedia = css.slice(media, close).split('\n').slice(1);
    const after = css
      .slice(close + 2)
      .split('\n')
      .filter(Boolean);
    expect(inMedia.length).toBeGreaterThanOrEqual(8);
    for (const r of inMedia) {
      // The phone's theme never reaches a widget: its dashboard may be light.
      expect(r).toMatch(/^body:not\(\.homey-widget\) \.ds-sym \.ds-\w+\{/);
      expect(after).toContain(
        r.replace('body:not(.homey-widget) ', '.homey-dark-mode ')
      );
    }
    expect(after).toHaveLength(inMedia.length);
    // The widgets carry the class Homey's rule looks for.
    for (const k of SYMBOL_WIDGETS) {
      expect(pageHtml(k)).toContain('<body class="homey-widget">');
    }
  });
});

describe('0.5.0: a sale to the grid in the widgets', () => {
  /** Every node under n, in order. */
  const nodes = (n: FakeNode): FakeNode[] =>
    n.children
      .filter((c): c is FakeNode => c instanceof FakeNode)
      .flatMap(c => [c, ...nodes(c)]);

  it('Thuisaccu nu: “verkopen aan het net” with its own symbol, purple', async () => {
    const base = example('battery').data as {
      action: { code: string; text: string };
      next: { code: string; text: string };
    };
    const w = await draw('battery', {
      ...base,
      action: {
        ...base.action,
        code: 't',
        text: 'verkopen aan het net (800 W)',
      },
      next: { ...base.next, code: 'd', text: 'ontladen (800 W)' },
    });
    const [now, next] = symbols(w);
    expect(shape(now!)).toEqual(drawn('act', 'sell'));
    expect(now!.style.color).toBe('var(--c-dis)');
    expect(shape(next!)).toEqual(drawn('act', 'dis'));
    expect(byClass(w, 'line')[0]!.textContent.replace(/\u00a0/g, ' ')).toBe(
      'Plan: verkopen aan het net (800 W) tot 19:30'
    );
    // 0.7.2: the charge in the battery is green, whatever the plan does with
    // it: the colour of the sale is that of its sign.
    const bat = nodes(w).find(x => x.attrs.class?.startsWith('bt'))!;
    expect(nodes(bat).some(x => x.attrs.class === 'bt-fill')).toBe(true);
    expect(nodes(bat).filter(x => x.attrs.fill || x.style.color)).toEqual([]);
  });

  it('Energieplan: the quarters that sell are purple, and the legend names them', async () => {
    const plan = example('plan').data as {
      now: number;
      days: Array<{ start: number; cells: Array<Array<unknown>> }>;
    };
    const sold = JSON.parse(JSON.stringify(plan)) as typeof plan;
    // Four planned quarters after now (the example shows the next 24 h).
    let n = 0;
    for (const d of sold.days) {
      d.cells.forEach((c, i) => {
        if (d.start + i * 900_000 >= sold.now && c[0] !== null && n < 4) {
          c[0] = 't';
          n++;
        }
      });
    }
    expect(n).toBe(4);
    const w = await draw('plan', sold);
    const keys = byClass(w, 'key').map(k => [
      shape((k.children[0] as FakeNode)!),
      k.children[1],
    ]);
    expect(keys.at(-1)).toEqual([drawn('act', 'sell'), 'verkopen aan het net']);
    // 0.6.0: was 5; the example plan has no discharging, which the legend
    // no longer names.
    expect(keys).toHaveLength(4);
    const purple = nodes(w).filter(
      x => x.tag === 'rect' && x.attrs.fill === 'var(--c-dis)'
    );
    expect(purple.length).toBeGreaterThanOrEqual(4);
    // In English.
    const en = await draw('plan', sold, { lang: 'en' });
    expect(byClass(en, 'key').at(-1)!.children[1]).toBe('selling to the grid');
    // Without a sale the legend is as before (0.6.0: three keys, the
    // example plan has no discharging).
    expect(byClass(await draw('plan'), 'key')).toHaveLength(3);
  });

  it('without the set of drawings a sale keeps its purple dot', async () => {
    const base = example('battery').data as { action: { code: string } };
    const w = await draw(
      'battery',
      { ...base, action: { ...base.action, code: 't' }, next: null },
      { bare: true }
    );
    expect(symbols(w)).toHaveLength(0);
    const dot = byClass(w, 'dot')[0]!;
    expect(dot.style.background).toBe('var(--c-dis)');
  });
});
