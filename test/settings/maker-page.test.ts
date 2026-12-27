import { readdirSync, readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FakeEl, nl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.7.2 (owner, 26-12-2026: "een stukje over mij, de maker SYSCheck en waarom
 * ik deze app wilde maken"): "Waarom deze app bestaat", the last chapter of
 * "Verdieping" on Hulp. He read and approved the Dutch text; it stays word for
 * word as it is here. His first name and the address of his website may stand
 * in this chapter, and nowhere else in the app.
 */
const PARAGRAPHS = [
  'Hoi, ik ben Chris, online bekend als SYSCheck. Die naam groeide met me mee. Ooit was het Syserror, omdat ik van alles verkeerd deed, met computers én daarbuiten. Later draaide ik muziek als DJ SYSCheck. Nu staat hij voor System Check: kijken hoe iets werkt, en of het klopt.',
  'In september 2026 begon het klein: een paar scripts in Homey die mijn thuisaccu lieten laden als stroom goedkoop was. Dat werkte, maar het riep vooral vragen op. Waarom gebruikt mijn huis zoveel op dit uur? Waarom laadt de accu juist nu?',
  'De meeste apps laten een mooie grafiek zien en houden dan op. Ik wilde ook de uitleg. Zo groeiden de scripts uit tot een app.',
  'Dit vind ik belangrijk:',
  'Stroom is duur en de prijs verandert de hele dag. Wie snapt hoe dat werkt, kan er slim mee omgaan. Ik hoop dat deze app je daarbij helpt, ook als je net begint.',
  'Meer van mij lees je op syscheck.nl, zoals mijn praktijktests van de Sunpura S2400.',
  'De verbinding met de accu bouwt voort op de open app van StekkerDeal. Dank je wel!',
];
const GOOD: Array<[string, string]> = [
  ['Begrijpen.', ' Bij elk besluit staat waarom, in gewone woorden.'],
  [
    'Precies op maat.',
    ' De app leert hoe jouw huis stroom gebruikt en stemt de accu daarop af, kwartier voor kwartier.',
  ],
  [
    'Verder kijken dan deze week.',
    ' Je gegevens blijven bewaard. Volgend jaar weet de app dus nog beter wat jouw huis nodig heeft.',
  ],
  [
    'Alles in één app.',
    ' Homey kan heel veel. Hier komt het samen, zonder losse scripts.',
  ],
  [
    'Mooi om te bewaren.',
    ' Een week, maand of jaar als rapport met grafieken, en niet alleen als tabel.',
  ],
];
const SITE = 'https://syscheck.nl/';
const STORY = 'https://example.org/verhaal';

const plain = (x: string): string => x.replace(/\u00a0/g, ' ');
const open = (first?: (s: SettingsPage) => void): SettingsPage => {
  const s = openSettings({ nested: true });
  first?.(s);
  s.page.showTab(s.homey, 'help');
  return s;
};
const lines = (s: SettingsPage): FakeEl[] =>
  s
    .byId('help-maker')
    .querySelectorAll('p')
    .filter(p => !p.hidden);
const links = (s: SettingsPage): FakeEl[] =>
  s
    .byId('help-maker')
    .querySelectorAll('a')
    .filter(a => !a.className.includes('idx-up'));
/** A tap on a link: whether the page kept the browser from following it. */
const tap = (a: FakeEl): boolean => {
  let kept = false;
  for (const f of a.listeners.click ?? [])
    (f as (ev: unknown) => void)({
      target: a,
      preventDefault: () => (kept = true),
    });
  return kept;
};
/** What the browser goes by. */
const attr = (a: FakeEl, k: string): unknown =>
  (a as unknown as Record<string, unknown>)[k];
/** What the page asks Homey to open. */
const opened = (s: SettingsPage): string[] => {
  const urls: string[] = [];
  (s.homey as { openURL?: (u: string) => void }).openURL = u => urls.push(u);
  return urls;
};

describe('the text', () => {
  it('stands as he approved it, word for word', () => {
    const s = open();
    expect(lines(s).map(p => plain(p.textContent))).toEqual(PARAGRAPHS);
    const list = s.byId('help-maker').querySelectorAll('li');
    expect(
      list.map(li => {
        const b = li.querySelector('b')!.textContent;
        return [b, plain(li.textContent.slice(b.length))];
      })
    ).toEqual(GOOD);
    // The list right under "Dit vind ik belangrijk:".
    const kids = s.byId('help-maker').children as FakeEl[];
    const at = kids.findIndex(x => x.textContent === PARAGRAPHS[3]);
    expect(kids[at + 1]!.tag).toBe('ul');
  });

  it('is all there in English too, with the same five names', () => {
    const en = (
      JSON.parse(readFileSync('locales/en.json', 'utf8')) as {
        settings: { maker: Record<string, string>; find: object };
      }
    ).settings.maker;
    expect(en.help_title).toBe('Why this app exists');
    for (let i = 1; i <= 5; i++) expect(en[`good_${i}`]).toMatch(/^[^.]+\. ./);
    for (const k of ['help_6', 'story'])
      expect(en[k]!.split('{site}')).toHaveLength(2);
    expect(en.help_1).toContain('SYSCheck');
  });
});

describe('the place', () => {
  it.each(['simple', 'full'])('%s: last of "Verdieping", closed', level => {
    const s = open(x => (x.settings.pageLevel = level));
    const body = s.byId('helpBody');
    const groups = body.children.filter(
      (x): x is FakeEl =>
        x instanceof FakeEl && /help-group|ux4-help/.test(x.className)
    );
    const card = s.byId('help-maker');
    expect(groups.at(-1)).toBe(card);
    const heads = groups.filter(x => x.className.includes('help-group'));
    expect(heads.at(-1)!.textContent).toBe(nl('settings.help.idx_deep'));
    expect(card.tag).toBe('details');
    expect(card.open).toBe(false);
    expect(card.hidden).toBe(false);
    // And in the contents.
    const list = body.querySelector('.help-index')!.querySelectorAll('li');
    expect(list.at(-1)!.textContent).toBe('Waarom deze app bestaat');
  });
});

describe('the link', () => {
  it('goes to his website in a new tab, and gives nothing along', () => {
    const [a, ...more] = links(open());
    expect(more).toEqual([]);
    expect(a!.textContent).toBe('syscheck.nl');
    expect(['href', 'target', 'rel'].map(k => attr(a!, k))).toEqual([
      SITE,
      '_blank',
      'noopener noreferrer',
    ]);
  });

  it('is opened by Homey: this page stands in a frame that may not', () => {
    const s = open();
    const urls = opened(s);
    expect(tap(links(s)[0]!)).toBe(true);
    expect(urls).toEqual([SITE]);
  });

  it('works by itself where Homey opens nothing: the wide window, an old Homey', () => {
    const wide = open();
    const urls = opened(wide);
    wide.page.WIDE = 'tab';
    expect(tap(links(wide)[0]!)).toBe(false);
    expect(urls).toEqual([]);
    const old = open();
    expect(tap(links(old)[0]!)).toBe(false);
  });

  it('after a tap the address stands under it, to copy', () => {
    const s = open();
    opened(s);
    const url = s.byId('help-maker').querySelector('.mk-url')!;
    const line = url.parent!;
    expect(line.hidden).toBe(true);
    const a = links(s)[0]!;
    tap(a);
    tap(a);
    expect(line.hidden).toBe(false);
    expect(plain(line.textContent)).toBe(
      `${nl('settings.maker.copy')} ${SITE}`
    );
    // Right under the sentence with the link.
    const kids = s.byId('help-maker').children as FakeEl[];
    expect(kids[kids.indexOf(a.parent!) + 1]).toBe(line);
    // Homey keeps its pages from being selected; this may be.
    const css = readFileSync('settings/index.html', 'utf8');
    const rule = /\.mk-url \{([^}]*)\}/.exec(css)![1]!;
    expect(rule).toMatch(/\s-webkit-user-select: all;/);
    expect(rule).toMatch(/\suser-select: all;/);
  });
});

describe('the page with the whole story', () => {
  it('is not there yet: no line, no link, and the search does not know it', () => {
    const s = open();
    expect(s.page.MAKER_STORY).toBe('');
    expect(s.byId('help-maker').textContent).not.toMatch(/hele verhaal/);
    expect(links(s)).toHaveLength(1);
  });

  it('once its address is filled in, it stands under his website', () => {
    const s = open(x => (x.page.MAKER_STORY = STORY));
    const urls = opened(s);
    const at = lines(s).map(p => plain(p.textContent));
    expect(at[6]).toBe(
      'Het hele verhaal, van het eerste script tot nu, lees je op mijn website.'
    );
    const a = links(s)[1]!;
    expect([a.textContent, attr(a, 'href')]).toEqual(['mijn website', STORY]);
    tap(a);
    expect(urls).toEqual([STORY]);
  });
});

describe('his name and his address', () => {
  /** Every text file of the app and its documents, but this test. */
  const skip = /^(node_modules|coverage|\.git|\.homeybuild)$/;
  const walk = (dir: string): string[] =>
    readdirSync(dir || '.', { withFileTypes: true }).flatMap(e =>
      skip.test(e.name)
        ? []
        : e.isDirectory()
          ? walk(`${dir}${e.name}/`)
          : [dir + e.name]
    );
  const files = walk('')
    .filter(f => !/\.(png|jpe?g|webp|ico|svg)$/.test(f))
    .filter(f => f !== 'test/settings/maker-page.test.ts');
  const having = (re: RegExp): string[] =>
    files.flatMap(f =>
      readFileSync(f, 'utf8')
        .split('\n')
        .filter(l => re.test(l))
        .map(l => `${f}: ${l.trim().slice(0, 30)}`)
    );

  it('his first name stands in the first line of the chapter only', () => {
    expect(having(/\bChris\b/)).toEqual([
      'locales/en.json: "help_1": "Hi, I’m Chris, know',
      'locales/nl.json: "help_1": "Hoi, ik ben Chris, ',
    ]);
  });

  it('each address stands on one place in the code', () => {
    // 0.7.5 (owner, 27-12-2026): and with the app in the store: how to reach him.
    const code = having(/syscheck\.nl/i).filter(
      l => !/^(README|CHANGELOG|\.homeychangelog)/.test(l)
    );
    const store = [
      '"support": "mailto:info@syscheck.nl",',
      '"homepage": "https://syscheck.nl",',
    ];
    expect(code.sort()).toEqual(
      [
        `settings/index.html: var MAKER_SITE = 'https://sysc`,
        ...['.homeycompose/app.json', 'app.json'].flatMap(f =>
          store.map(l => `${f}: ${l.slice(0, 30)}`)
        ),
      ].sort()
    );
    const page = readFileSync('settings/index.html', 'utf8');
    expect(page.match(/var MAKER_STORY = /g)).toHaveLength(1);
  });

  // The owner, 26-12: "écht klein, daar moet absoluut geen aandacht naar toe".
  it('the thanks are really small and in the middle', () => {
    const page = readFileSync('settings/index.html', 'utf8');
    const rule = /\.sheet \.mk-thanks \{([^}]*)\}/.exec(page)?.[1] ?? '';
    expect(Number(/font-size: ([\d.]+)px/.exec(rule)?.[1])).toBeLessThanOrEqual(
      9
    );
    expect(rule).toContain('text-align: center');
  });
});
