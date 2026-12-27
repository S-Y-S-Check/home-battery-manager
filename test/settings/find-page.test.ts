import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FakeEl, nl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.7.0 (settings/find.js): the search field on Hulp finds the chapters and
 * every explanation on the sheets, says where it stands, goes there and comes
 * back. The owner, 24-12-2026: no explanation may get lost; one that cannot
 * be found is as good as lost, so a new text without a place fails here.
 */

type Texts = Record<string, unknown>;
type PlaceRow = [string, string, string, string];
interface Item {
  kind: string;
  id: string;
  sheet: string;
  name: string;
  part?: string;
  texts: Array<{ key: string; raw: string }>;
}
interface Hit {
  item: Item;
  text: { key: string; raw: string } | null;
}
interface Find {
  PLACES: Record<string, PlaceRow[]>;
  SAME: string[];
  FEW: number;
  words: (s: string) => string[];
  bare: (s: string) => string;
  keysOf: (texts: Texts) => Record<string, string[]>;
  share: (rows: PlaceRow[], keys: Record<string, string[]>) => string[][];
  index: (o: unknown) => unknown;
  search: (idx: unknown, q: string) => { hits: Hit[]; meant: string | null };
  snippet: (hit: Hit) => Array<[string, boolean]>;
  create: (p: unknown) => {
    draw: (box: FakeEl) => void;
    shown: (sheet: string) => void;
    visit: (sheet: string, from: FakeEl) => void;
  };
}

const LOCALE = Object.fromEntries(
  ['nl', 'en'].map(l => [
    l,
    JSON.parse(readFileSync(`locales/${l}.json`, 'utf8')) as {
      settings: Texts;
    },
  ])
);
const text = (lang: string, key: string): string => {
  const v = key
    .split('.')
    .reduce<unknown>((o, k) => (o as Texts)?.[k], LOCALE[lang]!.settings);
  return typeof v === 'string' ? v : '';
};
/** The page with the texts of a language in its window, as Homey has them. */
const page = (lang = 'nl'): SettingsPage => {
  const s = openSettings({ nested: true });
  // The app is there: one that gives no answer keeps a sheet out of sight.
  s.api['GET /ems/steer'] = () => ({ mode: 'shadow', steers: false });
  s.api['GET /group'] = () => ({ settings: null, plugs: [] });
  s.page.i18nStrings = LOCALE[lang];
  if (lang === 'en')
    (s.homey as { __: (k: string) => string }).__ = k =>
      text('en', k.replace('settings.', ''));
  // What Homey does with the tags of the page itself.
  const all = (s.page.document as { body: FakeEl }).body.all();
  for (const x of all)
    if (x.attrs['data-i18n'])
      x.textContent = text(lang, x.attrs['data-i18n'].replace('settings.', ''));
  return s;
};
const findOf = (s: SettingsPage): Find => s.page.HbmFind as Find;

/** The index of the page itself: what it hands to HbmFind.create. */
const indexOf = (lang = 'nl'): { find: Find; idx: unknown } => {
  const s = page(lang);
  const find = findOf(s);
  let given: Record<string, unknown> = {};
  const create = find.create;
  find.create = p => {
    given = p as Record<string, unknown>;
    return create(p);
  };
  s.page.findStart(s.homey);
  const texts = (given.texts as () => Texts)();
  return { find, idx: find.index({ ...given, texts }) };
};
const NL = indexOf('nl');
const EN = indexOf('en');
const hits = (q: string, at = NL): Hit[] => at.find.search(at.idx, q).hits;
/** What stands on top: "place <sheet> <key>", "chapter <id>", ... */
const ids = (q: string, at = NL, n = 3): string[] =>
  hits(q, at)
    .slice(0, n)
    .map(h => `${h.item.kind} ${h.item.id}`);

describe('the list of places (HbmFind.PLACES)', () => {
  const { find } = NL;
  const shell = page().page.HbmShell as { SHEETS: string[] };

  it('stands on sheets of the page, with names in both languages', () => {
    for (const [sheet, rows] of Object.entries(find.PLACES)) {
      expect(shell.SHEETS, sheet).toContain(sheet);
      for (const [name, part, flags] of rows) {
        expect(flags, name).toMatch(/^\??\+?$/);
        for (const keys of [name, part].filter(Boolean))
          for (const l of ['nl', 'en'])
            expect(
              keys.split('|').some(k => find.bare(text(l, k)) !== ''),
              `${l} ${keys}`
            ).toBe(true);
      }
    }
  });

  // 0.7.2: a new user has no card "Stroomprijs" on Meters en zon; the search
  // found it all the same, and a tap led to nothing.
  it('what part K leaves out for a new user may be absent', () => {
    const place = find.PLACES.sources!.find(x => x[0] === 'sources.price')!;
    expect(place[2]).toBe('?');
  });

  it('every pattern in it fits a text', () => {
    const all = Object.values(find.keysOf(LOCALE.nl!.settings)).flat();
    const none: string[] = [];
    for (const rows of Object.values(find.PLACES))
      for (const [name, , , list] of rows)
        for (const p of list.split(' ').filter(Boolean)) {
          const q = p.replace(/^[!-]/, '');
          const fits = q.endsWith('*')
            ? all.some(k => k.startsWith(q.slice(0, -1)))
            : all.includes(q);
          if (!fits) none.push(`${name}: ${p}`);
        }
    expect(none).toEqual([]);
  });

  it('every long text of the page has a place or a chapter', () => {
    const keys = find.keysOf(LOCALE.nl!.settings);
    const placed = new Set<string>();
    for (const rows of Object.values(find.PLACES))
      find.share(rows, keys).forEach(l => l.forEach(k => placed.add(k)));
    for (const item of (NL.idx as { items: Item[] }).items)
      item.texts.forEach(t => placed.add(t.key));
    for (const [name, part] of Object.values(find.PLACES).flat())
      [...name.split('|'), ...part.split('|')].forEach(k => placed.add(k));
    // Not an explanation on a sheet: the search itself, the words in the
    // drawings of Hulp, what a change says (Terug), what a slow Homey does (steady), the bar of the wide window (chapter "Het brede
    // venster"), what a field says when a number is no good, the names of the
    // chapters, the lines that only point to another place, and (0.7.2) the
    // titles inside a long explanation with what is in a fold, and what the
    // chapter about the maker does not say yet, or after a tap.
    const not =
      /^(find|helppic|number|theme|change|steady|calm\.(in|head))\.|^calm\.head_|^wide\.(?!help_)|^maker\.(story|copy)$|^symbols\.help_|^(firstuse\.(sun|price)_cell|pricedays\.help|proftune\.where|prices\.setup_sum_\w+|shell\.full_system|help\.trouble_\w+_t|help\.(colors_example|widgets_ex_\w+)|(\w+)\.(\w+_)?title)$/;
    const lost = Object.values(keys)
      .flat()
      .filter(k => !placed.has(k) && !not.test(k))
      .filter(k => ['nl', 'en'].some(l => text(l, k).split(/\s+/).length >= 8));
    // A new text: say in settings/find.js, PLACES, on which sheet it is.
    expect(lost).toEqual([]);
  });

  it('a text goes to the place that names it best, and one with - nowhere', () => {
    const keys = { a: ['a.one', 'a.one_more', 'a.two', 'a.three'] };
    const row = (list: string): PlaceRow => ['x', '', '', list];
    expect(
      find.share(
        [row('a.*'), row('a.one*'), row('!a.two'), row('-a.th*')],
        keys
      )
    ).toEqual([[], ['a.one', 'a.one_more'], ['a.two'], []]);
  });
});

describe('kWh and watt in plain words (the last round)', () => {
  it.each([
    ['wat is een kWh', NL],
    ['Wat is een kwh?', NL],
    ['wat is een watt', NL],
    ['what is a kWh', EN],
    ['what is a watt', EN],
  ])('"%s": the chapter that says it comes first', (q, at) => {
    expect(ids(q, at)[0]).toBe('chapter units');
  });

  it('the sentence of the report, also in "Hoe lees ik dit?" on Vandaag', () => {
    for (const [l, thousand] of [
      ['nl', '1.000'],
      ['en', '1,000'],
    ] as const) {
      const said = text(l, 'report.kwh').replace(/1[.,]?000/, thousand);
      expect(text(l, 'units.help_1')).toContain(said);
      expect(text(l, 'day.how_kwh')).toBe(said);
      expect(text(l, 'units.help_2')).toContain(text(l, 'day.how_watt'));
    }
  });
});

describe('NOM in plain words (0.7.1)', () => {
  it.each([
    ['NOM', NL],
    ['nom', NL],
    ['wat is nom', NL],
    ['wat is nul op de meter', NL],
    ['NOM', EN],
    ['what is NOM', EN],
  ])('"%s": the chapter that says it comes first', (q, at) => {
    expect(ids(q, at)[0]).toBe('chapter nom');
  });

  it('says what the battery tries, by the name of the strategy', () => {
    for (const l of ['nl', 'en']) {
      const [title, what, , how] = ['title', '1', '2', '3'].map(k =>
        text(l, `nom.help_${k}`)
      );
      expect(title).toContain('(NOM)');
      expect(what).toMatch(l === 'nl' ? /niets van het net/ : /nothing comes/);
      expect(how).toContain(text(l, 'schedule.st_self'));
    }
  });
});

describe('who made it (0.7.2)', () => {
  it.each([
    ['maker', NL],
    ['Wie', NL],
    ['wie is de maker', NL],
    ['wie heeft deze app gemaakt', NL],
    ['SYSCheck', NL],
    ['syserror', NL],
    ['waarom deze app', NL],
    ['maker', EN],
    ['who made this app', EN],
    ['SYSCheck', EN],
  ])('"%s": the chapter that says it comes first', (q, at) => {
    expect(ids(q, at)[0]).toBe('chapter maker');
  });

  it('"waarom" and "why" show it without another tap', () => {
    const { FEW } = NL.find;
    for (const [q, at] of [
      ['waarom', NL],
      ['why', EN],
    ] as const)
      expect(ids(q, at, FEW), q).toContain('chapter maker');
  });

  it('a question that begins with "wie" is still about what it asks', () => {
    for (const q of [
      'wie stuurde de accu',
      'wie stuurt de accu',
      'wie heeft de accu gestuurd',
    ])
      expect(ids(q, NL, 8), q).not.toContain('chapter maker');
    expect(ids('who steered the battery', EN, 8)).not.toContain(
      'chapter maker'
    );
  });
});

describe('the words people use', () => {
  it.each(['nl', 'en'])('%s: a list for every name, with both sides', lang => {
    const same = (LOCALE[lang]!.settings.find as { same: Texts }).same;
    expect(Object.keys(same).sort()).toEqual([...NL.find.SAME].sort());
    for (const [k, v] of Object.entries(same))
      expect(String(v), k).toMatch(/^[^=]*\w[^=]*=[^=]*\w[^=]*$/);
  });

  it.each([
    ['nl', NL],
    ['en', EN],
  ])('%s: what a word is changed into is the name of something', (lang, at) => {
    const same = (LOCALE[lang]!.settings.find as { same: Texts }).same;
    const names = (at.idx as { items: Item[] }).items.map(
      x => ` ${at.find.words(x.name).join(' ')} `
    );
    for (const [k, v] of Object.entries(same)) {
      const to = String(v).split('=')[1]!.split(',');
      expect(
        to.some(t => names.some(n => n.includes(at.find.words(t).join(' ')))),
        `${lang} ${k}: ${to.join()}`
      ).toBe(true);
    }
  });

  it.each([
    ['stroomstoring', 'place schedule plan_settings.reservePct'],
    ['stroom valt uit', 'place schedule plan_settings.reservePct'],
    ['muntje', 'chapter symbols'],
    ['muntjes', 'chapter symbols'],
    ['meterstanden', 'place overview today.more'],
    ['meterstand', 'place overview today.more'],
    ['salderen', 'place prices saldering.title'],
    ['vakantie', 'place schedule away.title'],
    ['ik ga op reis', 'place schedule away.title'],
    ['wasmachine', 'place appliances appl.title'],
    ['stoppenkast', 'place fuse group.title'],
    ['modules', 'place settings plan_settings.capKwh'],
    ['hoeveel modules', 'place settings plan_settings.capKwh'],
    ['hoe zet ik de app uit', 'place overview quick.st_btn'],
    ['waarom wacht de accu', 'chapter why'],
    // Word for word, also with the small words.
    ['nul op de meter', 'place schedule schedule.base_title'],
    // While typing.
    ['vakan', 'place schedule away.title'],
    ['stroomst', 'place schedule plan_settings.reservePct'],
    // A slip of the finger.
    ['meetrstanden', 'place overview today.more'],
    // The tabs of 0.6.11.
  ])('%s finds %s among the first', (q, id) => {
    expect(ids(q)).toContain(id);
  });

  it('muntje also finds the electricity price', () => {
    expect(ids('muntje', NL, 5)).toContain('place prices prices.title');
  });

  it.each([
    ['power cut', 'place schedule plan_settings.reservePct'],
    ['coin', 'chapter symbols'],
    ['meter readings', 'place overview today.more'],
    ['net metering', 'place prices saldering.title'],
    ['holiday', 'place schedule away.title'],
    ['fuse', 'place fuse group.title'],
  ])('in English: %s finds %s among the first', (q, id) => {
    expect(ids(q, EN)).toContain(id);
  });

  it('says what it looked for after a slip of the finger', () => {
    expect(NL.find.search(NL.idx, 'meetrstanden').meant).toBe('meterstanden');
    expect(NL.find.search(NL.idx, 'meterstanden').meant).toBeNull();
  });

  it('finds nothing for nothing, one letter or a word that is nowhere', () => {
    for (const q of ['', ' ', 'a', '?', 'xylofoonkwartet'])
      expect(hits(q), q).toEqual([]);
  });

  it('a place is one result, with the text where the word stands', () => {
    const list = hits('noodstroomuitgang');
    const all = list.map(h => `${h.item.kind} ${h.item.id}`);
    expect(new Set(all).size).toBe(all.length);
    const h = list.find(x => x.item.id === 'overview quick.rs_btn')!;
    expect(h.text!.key).toBe('quick.rs_outlet');
    const bits = NL.find.snippet(h);
    expect(bits.map(b => b[0]).join('')).toContain('noodstroomuitgang');
    expect(bits.filter(b => b[1]).map(b => b[0])).toContain(
      'noodstroomuitgang'
    );
    // A number the page fills in shows as dots, never as {n}.
    for (const x of hits('accu'))
      if (x.text)
        expect(NL.find.snippet(x).join(' '), x.text.key).not.toMatch(/[{}]/);
  });
});

/** Types in the field and gives the lines that are drawn. */
const type = (s: SettingsPage, q: string): FakeEl[] => {
  const f = s.byId('fiText');
  f.value = q;
  f.fire('input');
  return s
    .byId('fiHits')
    .querySelectorAll('button')
    .filter(b => b.attrs['data-find']);
};
const line = (list: FakeEl[], id: string): FakeEl => {
  const b = list.find(x => x.attrs['data-find'] === id);
  if (!b) throw new Error(`no ${id}: ${list.map(x => x.attrs['data-find'])}`);
  return b;
};
const whereOf = (b: FakeEl): string =>
  b.querySelector('.fi-where')!.textContent;
/** The looks of a landing, one after the other. */
const settle = (s: SettingsPage): void => {
  for (let i = 0; i < 3; i++) s.timeouts();
};
const lit = (s: SettingsPage): FakeEl[] =>
  (s.page.document as { body: FakeEl }).body.querySelectorAll('.fi-lit');

describe('on the page', () => {
  const open = (lang = 'nl'): SettingsPage => {
    const s = page(lang);
    s.page.showTab(s.homey, 'help');
    return s;
  };

  it('the field stands above everything else on Hulp', () => {
    const s = open();
    const first = s
      .byId('tab-help')
      .children.find((x): x is FakeEl => x instanceof FakeEl)!;
    expect(first.id).toBe('helpFind');
    const f = s.byId('fiText');
    expect(f.className).toContain('hy-nostyle');
    expect(f.attrs['aria-label']).toBe(nl('settings.find.label'));
    expect(f.attrs.placeholder).toContain('stroomstoring');
    expect(s.byId('fiHits').hidden).toBe(true);
    // Hulp opened again: still one field, with what was typed.
    f.value = 'accu';
    s.page.showTab(s.homey, 'sun');
    s.page.showTab(s.homey, 'help');
    expect(s.byId('helpFind').querySelectorAll('input')).toHaveLength(1);
    expect(s.byId('fiText').value).toBe('accu');
  });

  it('says how many, where, and all of them after a tap', () => {
    const s = open();
    const few = type(s, 'accu');
    expect(few).toHaveLength(8);
    const n = Number(/^(\d+)/.exec(s.byId('fiSay').textContent)![1]);
    expect(n).toBeGreaterThan(50);
    s.byId('fiHits').press(nl('settings.find.all').replace('{n}', String(n)));
    expect(s.byId('fiHits').querySelectorAll('.fi-hit').length).toBe(n);
    expect(
      whereOf(line(type(s, 'dakvlakken'), 'place sources planes.title'))
    ).toBe('Instellen, Meters en zon');
    expect(type(s, 'xylofoonkwartet')).toEqual([]);
    expect(s.byId('fiSay').textContent).toBe(nl('settings.find.none'));
    type(s, '');
    expect(s.byId('fiSay').textContent).toBe(nl('settings.find.about'));
  });

  it('never promises what is not in the page now', () => {
    const s = open();
    const id = 'place overview today.more';
    // Nothing is drawn on Vandaag here: no data.
    expect(whereOf(line(type(s, 'meterstanden'), id))).toBe(
      'Vandaag, bij Vandaag tot nu (niet altijd te zien)'
    );
    const box = new FakeEl('details');
    const sum = new FakeEl('summary');
    sum.appendChild(nl('settings.today.more'));
    box.appendChild(sum);
    s.byId('tab-overview').appendChild(box);
    type(s, '');
    expect(whereOf(line(type(s, 'meterstanden'), id))).toBe(
      'Vandaag, bij Vandaag tot nu'
    );
  });

  it('a tap opens the sheet and the fold, with a light and the way back', () => {
    const s = open();
    const box = new FakeEl('details');
    const sum = new FakeEl('summary');
    sum.appendChild(nl('settings.today.more'));
    box.appendChild(sum);
    s.byId('tab-overview').appendChild(box);
    const hit = line(type(s, 'meterstanden'), 'place overview today.more');
    hit.fire('click');
    expect(s.page.activeTab).toBe('overview');
    expect(s.byId('fiBar').hidden).toBe(false);
    s.timeouts(); // the first look; later on the light goes out
    expect(box.open).toBe(true);
    expect(lit(s)).toEqual([box]);
    expect(sum.focused).toBe(true);
    s.byId('fiBack').fire('click');
    expect(s.page.activeTab).toBe('help');
    expect(s.byId('fiBar').hidden).toBe(true);
    expect(lit(s)).toEqual([]);
    settle(s);
    expect(s.byId('fiText').value).toBe('meterstanden');
    expect(hit.focused).toBe(true);
  });

  it('an explanation the page folds up after its first sentence', () => {
    const s = open();
    const help = nl('settings.plan_settings.reservePct_help');
    const cut = help.indexOf('. ') + 1;
    const p = (words: string): FakeEl => {
      const x = new FakeEl('p');
      x.appendChild(words);
      return x;
    };
    const fold = new FakeEl('details');
    const sum = new FakeEl('summary');
    sum.appendChild(nl('settings.steer.more'));
    fold.appendChild(sum);
    const rest = p(help.slice(cut + 1));
    fold.appendChild(rest);
    const card = s.byId('rsvCard');
    card.appendChild(p(help.slice(0, cut)));
    card.appendChild(fold);
    // By its name: the name lights up, and the fold is open.
    const id = 'place schedule plan_settings.reservePct';
    line(type(s, 'noodstroomreserve'), id).fire('click');
    s.timeouts();
    expect(fold.open).toBe(true);
    // The part of the reserve, with its name in the line that folds it.
    const part = s.byId('rsvTitle').closest('.sh-part')!;
    expect(lit(s)).toEqual([part, rest]);
    // By a word of the folded part: right there, and it is the text itself.
    s.byId('fiBack').fire('click');
    fold.open = false;
    line(type(s, 'accumodule'), id).fire('click');
    s.timeouts();
    expect(fold.open).toBe(true);
    expect(lit(s)).toEqual([rest]);
    expect(s.byId('fiGone').hidden).toBe(true);
  });

  it('a chapter opens on Hulp itself, at the text that was found', () => {
    const s = open();
    const hit = line(type(s, 'vakantie'), 'chapter away');
    expect(whereOf(hit)).toBe(nl('settings.find.chapter'));
    hit.fire('click');
    settle(s);
    expect(s.page.activeTab).toBe('help');
    expect(s.byId('help-away').open).toBe(true);
    expect(s.byId('fiBar').hidden).toBe(false);
  });

  it('something that is not there: says so, and stays where it belongs', () => {
    const s = open();
    let now = Date.now();
    s.page.Date = class extends Date {
      static override now(): number {
        return now;
      }
    };
    line(type(s, 'meterstanden'), 'place overview today.more').fire('click');
    s.timeouts();
    expect(s.byId('fiGone').hidden).toBe(true);
    // Five seconds without it.
    now += 6000;
    settle(s);
    expect(s.page.activeTab).toBe('overview');
    expect(s.byId('fiGone').hidden).toBe(false);
    expect(s.byId('fiGone').textContent).toBe(nl('settings.find.gone'));
  });

  it('Eenvoudig: what it hides is found, says so, and shows after a tap', () => {
    const s = open();
    s.api['GET /ems/shadow'] = () => ({ status: null, report: null });
    s.page.levelChoose(s.homey, 'simple');
    const hit = line(type(s, 'perfect'), 'place prices perfect.title');
    expect(whereOf(hit)).toBe(
      'Inzicht, Kosten, bij Vergelijken, met Uitgebreid'
    );
    const fold = s.byId('pxPerfectFold');
    expect(fold.attrs['data-needed'] ?? '').toBe('');
    hit.fire('click');
    settle(s);
    expect(fold.open).toBe(true);
    expect(fold.attrs['data-needed']).toBe('1');
    // The level itself stays what the user chose.
    expect(s.settings.pageLevel).toBe('simple');
  });

  it('another tab by hand: the bar goes, the search stays', () => {
    const s = open();
    line(type(s, 'vakantie'), 'place schedule away.title').fire('click');
    s.page.showTab(s.homey, 'sun');
    expect(s.byId('fiBar').hidden).toBe(true);
    settle(s);
    expect(s.page.activeTab).toBe('sun');
    s.page.showTab(s.homey, 'help');
    expect(s.byId('fiText').value).toBe('vakantie');
  });
});

describe('Back of the browser or the phone', () => {
  /** HbmFind.create with a history of its own. */
  const setUp = (state: Texts | null = null) => {
    const s = page();
    const doc = s.page.document as object;
    let sheet = 'help';
    let onPop: ((ev: { state: unknown }) => void) | null = null;
    const states: unknown[] = [state];
    const went: string[] = [];
    const win = {
      setTimeout: s.page.setTimeout as unknown,
      clearTimeout: s.page.clearTimeout as unknown,
      addEventListener: (k: string, f: typeof onPop) => {
        if (k === 'popstate') onPop = f;
      },
      removeEventListener: () => undefined,
      history: {
        get state() {
          return states[states.length - 1];
        },
        pushState: (x: unknown) => void states.push(x),
        back: () => {
          states.pop();
          onPop!({ state: states[states.length - 1] });
        },
      },
    };
    const find = findOf(s).create({
      doc,
      win,
      el: s.page.el as unknown,
      t: (k: string) => k,
      texts: () => LOCALE.nl!.settings,
      sheets: [],
      where: (x: string) => x,
      chapters: [],
      simple: () => false,
      sheet: () => sheet,
      go: (x: string) => {
        went.push(x);
        sheet = x;
        find.shown(x);
      },
      sections: () => [],
      reveal: () => undefined,
    });
    return { s, find, states, went, win, sheet: () => sheet };
  };

  it('a jump is one step in the history, and Back leads to Hulp again', () => {
    const t = setUp({ wide: 'number for F5' });
    const from = new FakeEl('button');
    t.find.visit('sun', from);
    expect(t.states).toEqual([
      { wide: 'number for F5' },
      { hbmFind: 1, wide: 'number for F5' },
    ]);
    expect(t.sheet()).toBe('sun');
    t.win.history.back();
    expect(t.went).toEqual(['sun', 'help']);
    settle(t.s);
    expect(from.focused).toBe(true);
    // The next jump is a step again.
    t.find.visit('prices', from);
    expect(t.states).toHaveLength(2);
  });

  it('gone elsewhere by hand: Back still leads to Hulp', () => {
    const t = setUp();
    t.find.visit('sun', new FakeEl('button'));
    t.find.shown('prices');
    t.win.history.back();
    expect(t.went).toEqual(['sun', 'help']);
  });

  it('Hulp opened by hand: the step is taken out again, nothing else', () => {
    const t = setUp();
    t.find.visit('sun', new FakeEl('button'));
    t.find.shown('help');
    expect(t.states).toEqual([null]);
    expect(t.went).toEqual(['sun']);
  });

  it('a browser that keeps no history: the bar is the way back', () => {
    const t = setUp();
    t.win.history.pushState = () => {
      throw new Error('not allowed');
    };
    t.find.visit('sun', new FakeEl('button'));
    t.s.byId('fiBack').fire('click');
    // Two bars were made here (the page has its own); ours is the last.
    t.s
      .byId('fiBar')
      .querySelectorAll('button')
      .forEach(b => b.fire('click'));
    expect(t.went).toEqual(['sun', 'help']);
  });
});
