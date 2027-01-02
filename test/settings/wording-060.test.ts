import { readFileSync } from 'node:fs';
import { APP_NAME } from '../../lib/app-name';
import { describe, expect, it } from 'vitest';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.6.0 (owner, 20-12-2026): wording.
 * - "de fabrikant" / "the manufacturer" where a text is about who made the
 *   battery, and "de app van de fabrikant" / "the manufacturer's app" for
 *   that app (its name changes). "Sunpura AI" stays: it is the name of a
 *   mode. "Sunpura" also stays where it names the product line or a device.
 * - The cold card no longer explains how the current per pack became watts.
 * - A text does not repeat "Alleen lezen: …" or "Niets … schrijft naar een
 *   accu"; where it matters it says so in an ordinary sentence.
 * - Under the day table of tab Prijzen en kosten no "Gelezen via" and no
 *   formulas: the route stands on tab Plan, the formulas in the calculator.
 * - Every heading of tab Uitleg en hulp is a heading with class help-h.
 */

type Tree = { [k: string]: string | Tree };
const load = (lang: string): Tree =>
  JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as Tree;
const flat = (o: Tree, p = '', out: Record<string, string> = {}) => {
  for (const [k, v] of Object.entries(o)) {
    const q = p ? `${p}.${k}` : k;
    if (typeof v === 'string') out[q] = v;
    else flat(v, q, out);
  }
  return out;
};
const NL = flat(load('nl'));
const EN = flat(load('en'));
const html = readFileSync('settings/index.html', 'utf8');
const NBSP = String.fromCharCode(160);
const read = (s: string): string => s.split(NBSP).join(' ');

describe('the manufacturer, not the brand', () => {
  /** Where "Sunpura" (apart from "Sunpura AI") stays, and why. */
  const KEPT: Record<string, string> = {
    // The name of a device at pairing.
    'pair.p1meter.start.intro': 'Sunpura P1',
    // The product line and its models.
    'settings.plan_settings.capKwh_help': 'Sunpura',
    'settings.help.what_1': 'Sunpura',
    'settings.help.batteries_2': 'Sunpura',
    'settings.batteries.kind_master': 'Sunpura',
    'settings.batteries.intro_one': 'Sunpura',
    // 0.6.7: which brand and model was tested, and which was not.
    'pair.brand.intro': 'Sunpura S2400',
    // 0.7.8: the name of a device in the list of Homey.
    'settings.sources.pv_dc_hint': 'Sunpura',
    'pair.brand.other_hint': 'Sunpura',
    'settings.help.support_1': 'Sunpura S2400',
    'settings.help.support_2': 'Sunpura',
    'settings.help.support_3': 'Sunpura',
    // 0.7.2: what the maker of the app tested, on his website.
    'settings.maker.help_6': 'Sunpura S2400',
  };

  it.each([
    ['nl', NL],
    ['en', EN],
  ] as const)(
    '"Sunpura" only as Sunpura AI or a product name (%s)',
    (_l, t) => {
      const left = Object.keys(t).filter(k =>
        // 0.7.8: the name of the app itself holds the brand.
        t[k]!.split(APP_NAME.en)
          .join('')
          .replace(/Sunpura AI/g, '')
          .includes('Sunpura')
      );
      expect(left.sort()).toEqual(Object.keys(KEPT).sort());
      for (const k of left) expect(t[k]).toContain(KEPT[k]);
    }
  );

  it('no text names the app of the brand, or "de maker"', () => {
    const nlAll = Object.values(NL).join('\n');
    const enAll = Object.values(EN).join('\n');
    expect(nlAll).not.toMatch(/Sunpura Plus|Sunpura-app|Sunpura app/);
    expect(nlAll).not.toMatch(/\bde maker\b|\bDe maker\b/);
    expect(enAll).not.toMatch(/Sunpura Plus|Sunpura app|vendor app/);
    expect(enAll).not.toMatch(/\b[Tt]he maker\b/);
    expect(NL['settings.eff.maker']).toContain(
      'Ter vergelijking, de fabrikant:'
    );
    expect(EN['settings.eff.maker']).toContain(
      'For comparison, the manufacturer:'
    );
    expect(NL['settings.eff.full_advice']).toMatch(/^Volgens de fabrikant /);
    expect(EN['settings.eff.full_advice']).toMatch(
      /^According to the manufacturer /
    );
    expect(NL['settings.overview.live_away']).toContain(
      'in de app van de fabrikant'
    );
    expect(EN['settings.overview.live_away']).toContain(
      "see in the manufacturer's app"
    );
  });

  it('Sunpura AI keeps its name', () => {
    expect(NL['settings.steer.self_device']).toBe('Sunpura AI');
    expect(EN['settings.overview.who_ai']).toBe('Sunpura AI steers');
    expect(NL['settings.steer.sched_foreign']).toContain(
      'Zet Sunpura AI uit in de app van de fabrikant'
    );
  });

  it('the messages of the plug say it the same way', () => {
    for (const f of ['drivers/plug/device.ts', 'drivers/plug/driver.ts']) {
      const src = readFileSync(f, 'utf8');
      expect(src, f).not.toMatch(/Sunpura-app|Sunpura app|Sunpura Plus/);
      expect(src, f).toContain('de app van de fabrikant');
      expect(src, f).toContain("the manufacturer's app");
    }
  });
});

describe('the cold card: no sentence on packs and volts', () => {
  it('the text is gone in both languages, and the page does not ask it', () => {
    expect(NL['settings.plan_settings.cold_how']).toBeUndefined();
    expect(EN['settings.plan_settings.cold_how']).toBeUndefined();
    expect(html).not.toMatch(/t\('how'/);
    const cold = (t: Record<string, string>) =>
      Object.keys(t)
        .filter(k => k.startsWith('settings.plan_settings.cold'))
        .map(k => t[k])
        .join('\n');
    expect(cold(NL)).not.toMatch(/48 V|stopcontact, met/);
    expect(cold(EN)).not.toMatch(/48 V|at the socket, with/);
    // The why stays.
    expect(NL['settings.plan_settings.cold_why']).toMatch(/^Waarom: /);
  });
});

describe('read only is said once, in an ordinary sentence', () => {
  it('no "Alleen lezen: …" and no "schrijft naar een accu" left', () => {
    const nlAll = Object.values(NL).join('\n');
    const enAll = Object.values(EN).join('\n');
    expect(nlAll).not.toMatch(/Alleen lezen|\(alleen lezen\)/);
    expect(nlAll).not.toMatch(/schrijft naar een accu/);
    expect(enAll).not.toMatch(/Read only|\(read only\)|Read-only/);
    expect(enAll).not.toMatch(/writes to a battery/);
  });

  it('Hulp, Systeem says what it shows, and that the app only reads it', () => {
    expect(NL['settings.data.intro']).toBe(
      'Deze pagina heb je alleen nodig als iets niet klopt, of als iemand je om gegevens vraagt. Je ziet hier of alles werkt, met de database en de export. Je verandert hier niets aan de accu.'
    );
    expect(EN['settings.data.intro']).toBe(
      'You only need this page when something looks wrong, or when someone asks you for data. Here you see whether everything works, with the database and the export. Nothing here changes the battery.'
    );
  });

  it('it stays where a user could fear a change', () => {
    // The battery's own settings.
    expect(NL['settings.ctlread.intro']).toMatch(
      /De app leest deze instellingen alleen uit en verandert ze niet\.$/
    );
    expect(EN['settings.ctlread.intro']).toMatch(
      /The app only reads these settings and does not change them\.$/
    );
    // Other devices.
    expect(NL['settings.record.intro']).toContain(
      'leest alleen: er gaat niets naar de apparaten'
    );
    expect(EN['settings.record.intro']).toContain(
      'only reads: nothing is sent to the devices'
    );
    // 0.6.7: a Smart Socket that is read directly can get a button for its
    // owner; the app itself still switches none, and through the battery
    // there is no switch at all.
    expect(NL['settings.appl.intro']).toMatch(
      /De app leest de stekkers alleen uit en schakelt ze nooit zelf\.$/
    );
    expect(EN['settings.appl.intro']).toMatch(
      /The app only reads the plugs and never switches one by itself\.$/
    );
    expect(NL['pair.plug.intro']).toMatch(
      /Zo kan deze app hem alleen lezen, niet schakelen\.$/
    );
    expect(EN['pair.plug.intro']).toMatch(
      /This way the app only reads it and cannot switch it\.$/
    );
  });

  it('and not twice on one tab', () => {
    expect(NL['settings.schedules.intro']).not.toMatch(/verandert niets/);
    expect(EN['settings.schedules.intro']).not.toMatch(/changes nothing/);
    expect(NL['settings.appl.unrecorded']).not.toMatch(/verandert niets/);
    expect(EN['settings.appl.unrecorded']).not.toMatch(/nothing about/);
  });
});

describe('Inzicht, Kosten: no route and no formulas under the days', () => {
  const at = (h: number, day = 15): number =>
    new Date(2026, 11, day, h, 0).getTime();
  const IMPORT = '{{ (0.1312 + [[price]]) * 1.21 }}';
  const EXPORT = '{{ [[price]] * 1.21 }}';
  const prices = (exportFormula: string | null) => ({
    intervalMin: 15,
    formula: IMPORT,
    exportFormula,
    now: { price: 0.349, rank: 76, of: 96 },
    days: [
      {
        date: '2026-12-15',
        n: 96,
        avg: 0.324,
        min: 0.279,
        minAt: '03:00',
        max: 0.371,
        maxAt: '18:00',
        start: at(0),
        q: Array<number>(96).fill(0.33),
      },
    ],
  });
  const draw = (exportFormula: string | null) => {
    const s = openSettings({ nowMs: at(19) });
    s.page.feedIn = { presets: [], choice: null, unclear: [], checked: '' }; // read
    s.page.renderPrices(
      s.homey,
      {
        prices: prices(exportFormula),
        routes: { price: 'Homey Energie (96 kwartieren)', solar: [] },
      },
      null
    );
    return s;
  };

  it('the card of the prices shows neither', () => {
    const text = read(draw(EXPORT).byId('prices').textContent);
    expect(text).not.toContain('Gelezen via');
    expect(text).not.toContain('Homey Energie (96 kwartieren)');
    expect(text).not.toContain(IMPORT);
    expect(text).not.toContain(EXPORT);
    expect(text).not.toMatch(/Jouw formule in Homey Energie/);
    expect(text).not.toMatch(/Terugleverformule in Homey Energie:/);
    // What the app does with feed-in still stands there.
    expect(text).toContain('De app berekent de teruglevering');
    // The texts of the three lines are gone with them.
    for (const k of ['formula', 'no_formula', 'export']) {
      expect(NL['settings.prices.' + k], k).toBeUndefined();
      expect(EN['settings.prices.' + k], k).toBeUndefined();
    }
  });

  it('the calculator shows both formulas Homey Energie has now', () => {
    const s = draw(EXPORT);
    const help = read(s.byId('priceHelp').textContent);
    expect(help).toContain(IMPORT);
    const line = s.byId('phExportNow');
    expect(line.tag).toBe('p');
    expect(read(line.textContent)).toBe(
      'De terugleverformule die de app nu uit Homey Energie leest: ' + EXPORT
    );
    expect(line.textContent).not.toMatch(/\{formula\}/);
  });

  it('without a feed-in formula the calculator says so', () => {
    const s = draw(null);
    expect(read(s.byId('phExportNow').textContent)).toBe(
      nl('settings.pricehelp.export_now_none')
    );
    expect(EN['settings.pricehelp.export_now']).toContain('{formula}');
  });

  it('the route is still on tab Plan, and here when there are no prices', () => {
    // Tab Plan: "Gelezen via: prijs … · zon …" (renderShadow).
    expect(html).toMatch(/t\('routes'\) \+\s+': ' \+\s+t\('price'\)/);
    const s = openSettings({ nowMs: at(19) });
    s.page.renderPrices(
      s.homey,
      { prices: null, routes: { price: 'geen prijzen', solar: [] } },
      null
    );
    expect(read(s.byId('prices').textContent)).toContain(
      nl('settings.shadow.routes') + ': geen prijzen'
    );
  });
});

describe('tab Hulp: every heading is a heading', () => {
  const open = () => {
    const s = openSettings();
    s.page.renderHelp(s.homey);
    return s;
  };
  const cls = (x: FakeEl): string[] => x.className.split(/\s+/).filter(Boolean);
  const headings = (box: FakeEl): FakeEl[] =>
    box.all().filter(x => /^h[1-6]$/.test(x.tag));

  it('cards and groups are h3, topics and the groups of the contents h4', () => {
    const s = open();
    const body = s.byId('helpBody');
    const kids = body.children.filter(
      (x): x is FakeEl => typeof x !== 'string'
    );
    // "Eerste stappen" and "Inhoud".
    const first = headings(s.byId('help-first'))[0]!;
    expect(first.tag).toBe('h3');
    expect(first.textContent).toBe(nl('settings.help.first_title'));
    const index = body.querySelector('.help-index')!;
    const idxHead = headings(index);
    expect(idxHead[0]!.tag).toBe('h3');
    expect(idxHead[0]!.textContent).toBe(nl('settings.help.idx_title'));
    // "Beginnen", "Instellen" … in the contents.
    const groups = ['idx_start', 'idx_setup', 'idx_cost', 'idx_devices'].map(
      k => nl('settings.help.' + k)
    );
    const idxGroups = idxHead.slice(1);
    expect(idxGroups.map(h => h.textContent)).toEqual(
      expect.arrayContaining(groups)
    );
    expect(idxGroups.every(h => h.tag === 'h4')).toBe(true);
    expect(idxGroups.every(h => cls(h).includes('idx-group'))).toBe(true);
    // The same groups above their topics.
    const groupHeads = kids.filter(x => cls(x).includes('help-group'));
    expect(groupHeads.map(h => h.textContent)).toEqual(
      expect.arrayContaining(groups)
    );
    expect(groupHeads.every(h => h.tag === 'h3')).toBe(true);
    // As "Eerste stappen" and "Inhoud": the same classes for the look.
    expect(groupHeads.every(h => cls(h).includes('title'))).toBe(true);
    expect(cls(first)).toContain('title');
    // Every topic: its title is a h4 in the line that folds it.
    const topics = kids.filter(x => cls(x).includes('ux4-help'));
    expect(topics.length).toBeGreaterThan(20);
    for (const t of topics) {
      const sum = t.children[0] as FakeEl;
      expect(sum.tag, t.id).toBe('summary');
      const h = sum.children[0] as FakeEl;
      expect(h.tag, t.id).toBe('h4');
      expect(cls(h), t.id).toContain('help-topic');
      expect(h.textContent.length, t.id).toBeGreaterThan(2);
    }
  });

  it('every one of them has the class help-h, and nothing else plays heading', () => {
    const s = open();
    const body = s.byId('helpBody');
    const named = body
      .all()
      .filter(x =>
        cls(x).some(c =>
          ['title', 'help-group', 'idx-group', 'help-topic'].includes(c)
        )
      );
    expect(named.length).toBeGreaterThan(30);
    for (const x of named) {
      expect(x.tag, x.textContent).toMatch(/^h[34]$/);
      expect(cls(x), x.textContent).toContain('help-h');
    }
    // A h3 of the tab is always one of these.
    for (const h of headings(body).filter(x => x.tag === 'h3'))
      expect(cls(h), h.textContent).toContain('help-h');
    // No heading of another level sneaks in between cards and groups.
    const kids = body.children.filter(
      (x): x is FakeEl => typeof x !== 'string'
    );
    expect(kids.filter(x => /^h[1-6]$/.test(x.tag)).map(x => x.tag)).toEqual(
      kids.filter(x => cls(x).includes('help-group')).map(() => 'h3')
    );
  });

  it('the style gives each level its size, the same as on the other sheets', () => {
    // The title of the tab: a h2 right under the section.
    expect(html).toMatch(
      /<section id="tab-help" class="sheet" hidden>[\s\S]*?<h2 data-i18n="settings\.help\.title"><\/h2>/
    );
    // 0.7.0: one kind of title on every sheet (sheetCss); Hulp has no rules
    // of its own any more. Bold and larger than the text: never plain text,
    // which is what the owner saw here on 20-12.
    expect(html).not.toMatch(/#tab-help [^{]*\.help-h \{/);
    const from = html.indexOf('<style id="sheetCss">');
    const css = html.slice(from, html.indexOf('</style>', from));
    const rule = (sel: string): string => {
      const i = css.indexOf('\n      ' + sel);
      expect(i, sel).toBeGreaterThan(0);
      return css.slice(i, css.indexOf('}', i));
    };
    // 0.7.2: but not in the report, which has the titles of the paper.
    const all = rule('.sheet :is(h2, h3):where(:not(.hbm-r *)) {');
    expect(all).toContain('font-weight: 700 !important');
    expect(all).toContain('font-size: 16px !important');
    // A group ("Beginnen") as the title of the tab, a topic one step smaller.
    const top = rule('.sheet > :is(h2, h3),');
    expect(top).toContain('.help-group');
    expect(top).toContain('font-size: 18px !important');
    expect(rule('.sheet :is(h4, h5, div.head) {')).toContain(
      'font-size: 15px !important'
    );
  });
});
