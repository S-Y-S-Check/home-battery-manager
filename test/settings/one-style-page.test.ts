import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { braceDepth } from './style-braces.test';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, second round (three people looked at the page, 25-12-2026): Vandaag
 * was calm and large, every other sheet still the look of before: letters
 * down to 8 px, twelve kinds of lines that fold, eleven kinds of titles, 570
 * places too small for a thumb, 41 lists and fields without a name. One block
 * of style (sheetCss) gives them the look of Vandaag. What it comes to on the
 * screen is measured in a browser (tools of the owner: stijl.cjs); here what
 * keeps it so when something new is made.
 */

const html = readFileSync('settings/index.html', 'utf8');
const MAIN = html.slice(html.indexOf('<style>') + 7, html.indexOf('</style>'));
const at = html.indexOf('<style id="sheetCss">');
const SHEET = html.slice(at + 21, html.indexOf('</style>', at));

interface Rule {
  media: string;
  selectors: string[];
  body: Record<string, string>;
}
/** The selectors of a list, also one with commas inside :is(). */
function split(list: string): string[] {
  const out: string[] = [];
  let depth = 0;
  let from = 0;
  [...list].forEach((ch, i) => {
    if (ch === '(') depth++;
    if (ch === ')') depth--;
    if (ch === ',' && depth === 0) {
      out.push(list.slice(from, i));
      from = i + 1;
    }
  });
  return [...out, list.slice(from)].map(x => x.replace(/\s+/g, ' ').trim());
}
/** Every rule of a block, with the @media it stands in. */
function rules(css: string): Rule[] {
  const bare = css.replace(/\/\*[\s\S]*?\*\//g, '');
  const out: Rule[] = [];
  let media = '';
  let from = 0;
  for (let i = 0; i < bare.length; i++) {
    if (bare[i] === '{') {
      const head = bare.slice(from, i).trim();
      from = i + 1;
      if (head.startsWith('@')) {
        media = head;
        continue;
      }
      const end = bare.indexOf('}', i);
      const body: Record<string, string> = {};
      for (const d of bare.slice(i + 1, end).split(/;(?![^(]*\))/)) {
        const k = d.indexOf(':');
        if (k > 0) body[d.slice(0, k).trim()] = d.slice(k + 1).trim();
      }
      out.push({ media, selectors: split(head), body });
      i = end;
      from = end + 1;
    } else if (bare[i] === '}') {
      media = '';
      from = i + 1;
    }
  }
  return out;
}
/** `a :is(b, c) d` as `a b d` and `a c d`. */
function spread(selector: string): string[] {
  const m = /^(.*?):is\(((?:[^()]|\([^()]*\))*)\)(.*)$/.exec(selector);
  if (!m) return [selector.replace(/\s+/g, ' ').trim()];
  return split(m[2]!).flatMap(x => spread(`${m[1]}${x}${m[3]}`));
}
/** [ids, classes and attributes, tags] of a selector without :is. */
function weight(selector: string): [number, number, number] {
  const s = selector.replace(/:not\(([^)]*)\)/g, ' $1 ');
  const n = (re: RegExp): number => [...s.matchAll(re)].length;
  return [
    n(/#[\w-]+/g),
    n(/\.[\w-]+|\[[^\]]+\]|(?<!:):(?!:)[\w-]+/g),
    n(/(?<![\w.#:[-])[a-z][\w-]*(?![\w-]*[(\]=])|::[\w-]+/g),
  ];
}
const heavier = (a: number[], b: number[]): boolean => {
  for (let i = 0; i < 3; i++) if (a[i] !== b[i]) return a[i]! > b[i]!;
  return false;
};
const main = rules(MAIN);
const sheet = rules(SHEET);
/** What a selector is about: the last part of it. */
const last = (selector: string): string =>
  selector.split(/\s*[ >+~]\s*(?![^[(]*[\])])/).pop()!;

describe('one style on every sheet', () => {
  it('every sheet but Vandaag, which has its own, takes part', () => {
    const tags = [...html.matchAll(/<section id="tab-(\w+)"([^>]*)>/g)];
    expect(tags.length).toBe(20);
    for (const [, name, rest] of tags)
      expect(/class="sheet"/.test(rest!), name).toBe(
        name !== 'overview' && name !== 'plan'
      );
  });

  it('the block closes every rule, after the first and before the wide one', () => {
    expect(at).toBeGreaterThan(html.indexOf('</style>'));
    expect(at).toBeLessThan(html.indexOf('<style id="wideCss"'));
    expect(braceDepth(SHEET)).toEqual({ end: 0, min: 0 });
    expect(sheet.length).toBeGreaterThan(40);
  });

  // 15 px is the text; 0.93 of it is 14. In em, so one inside another shrinks
  // twice: that is how the letters of 10.8 px came about.
  it('nothing that is smaller than 14 px is left out of it', () => {
    const lifted = new Set(
      sheet
        .filter(r => /^1[4-9]px|^inherit/.test(r.body['font-size'] ?? ''))
        .flatMap(r => r.selectors.flatMap(spread).map(last))
        .map(x => x.replace(/::?[\w-]+.*$/, '').replace(/^\w+(?=[.#])/, ''))
    );
    // Not text: the letters in the bars and the marks of Vandaag, which that
    // sheet sizes itself, and what stands outside the sheets.
    const other = [
      '.mix-big', // Vandaag: 15 px there
      '.mix-p', // idem, 14 px
      '.ds-more', // a line that folds
      '.es-tech',
      '.ux1-mode-why',
      '.ux1-who',
      '.ux1-quiet',
      '.ux1-go', // a button
      '.wide-bar', // the line about the link
      'textarea',
    ];
    const small: string[] = [];
    for (const r of main) {
      const size = /^([\d.]+)(em|px)/.exec(r.body['font-size'] ?? '');
      if (!size) continue;
      const px = Number(size[1]) * (size[2] === 'em' ? 15 : 1);
      if (px >= 13.95 || r.media.includes('prefers')) continue;
      for (const s of r.selectors) {
        if (/^(\.td|\.hbm-tab|\.tabs|\.sh-|\.fi-)/.test(s)) continue;
        const whole = last(s).replace(/::?[\w-]+.*$/, '');
        const names = [
          whole,
          whole.replace(/^\w+(?=[.#])/, ''),
          // summary, span: by the class around it.
          ...(s.match(/\.[\w-]+/g) ?? []),
        ];
        // Those have a rule for all of their kind.
        const sum = /^(summary|button|input|td)\b/.test(whole);
        if (sum || names.some(n => lifted.has(n) || other.includes(n)))
          continue;
        small.push(`${s} ${r.body['font-size']}`);
      }
    }
    expect(small).toEqual([]);
  });

  it('the line that folds is one kind: no other rule wins from it', () => {
    const own = sheet.find(r =>
      r.selectors.includes('.sheet details > summary')
    )!;
    expect(own.body['min-height']).toBe('44px');
    expect(own.body['font-size']).toBe('15px');
    expect(own.body['font-weight']).toBe('700');
    expect(own.body['list-style']).toBe('none');
    const mine = weight('.sheet details > summary');
    const wins = main
      .filter(r => Object.keys(own.body).some(k => k in r.body))
      .flatMap(r => r.selectors)
      .filter(s => last(s) === 'summary' && !/^\.(td|ux1)/.test(s))
      .filter(s => heavier(weight(s), mine));
    expect(wins).toEqual([]);
    // The triangle is the same as on Vandaag, drawn and not the browser's.
    expect(SHEET).toMatch(/details > summary::-webkit-details-marker \{/);
    expect(SHEET).toMatch(/details\[open\] > summary::before \{/);
  });

  // The owner (26-12-2026): the title of a topic navy with a navy line; see
  // titles.test.ts. Orange stays for "now" and for what is still to be done.
  it('one kind of title: a line under it is navy, never orange', () => {
    for (const r of [...main, ...sheet])
      if (r.selectors.some(s => /^(section|\.sheet|\.title|#tab)/.test(s)))
        if (r.selectors.some(s => /(^|[ >])(h[2-5]|\.title)$/.test(s))) {
          expect(r.body['border-image'] ?? '', r.selectors.join()).not.toMatch(
            /brand-hi/
          );
          expect(r.body['color'] ?? 'inherit').toMatch(
            /^(inherit|var\(--accent\))/
          );
        }
  });

  it('a button, a list, a field and a tick have room for a thumb: 44 px', () => {
    const high = (selector: string): string | undefined =>
      sheet.find(r => r.selectors.flatMap(spread).includes(selector))?.body[
        'min-height'
      ];
    for (const s of [
      '.sheet button',
      '.sheet .btn',
      '.sheet select',
      '.sheet label.pill',
      '.sheet label.ux3-choice',
      '.sheet label.grp-plug',
      '.sheet label.rep-tick',
      '.sheet label.dv-tick',
      '.sheet .nt-hours label',
      '.sheet #recDevices label',
      ".sheet input[type='range']",
    ])
      expect(high(s), s).toBe('44px');
    // The same outside the sheets: the line at the bottom ("Terug"), a
    // question under the tabs, "Uitgebreid aanzetten", the wide window.
    for (const s of ['.ux3-bar', '.ask-box', '.sh-more', '.wide-door'])
      expect(high(`${s} button`), s).toBe('44px');
    // The words stand 32 px beside the box, and the box is taken out of the
    // line: no rule of the wide window may take that room away again.
    const from = html.indexOf('<style id="wideCss"');
    const wide = rules(html.slice(from, html.indexOf('</style>', from)));
    for (const r of wide)
      if (r.selectors.some(s => /label/.test(last(s))))
        expect(r.body.padding, r.selectors.join()).toBeUndefined();
    const tick = sheet.find(r =>
      r.selectors.includes(".sheet .nt-check > input[type='checkbox']")
    )!;
    expect(tick.body.width).toBe('44px !important');
    expect(tick.body.height).toBe('44px !important');
  });

  it('a tablet gets one column that reads well, no drawings of a meter wide', () => {
    const page = sheet.find(r =>
      r.selectors.includes('html:not(.hbm-tab) > body')
    )!;
    expect(page.media).toBe('@media (min-width: 700px)');
    expect(page.body['max-width']).toBe('600px');
    const draw = sheet.find(r =>
      r.selectors.flatMap(spread).includes('section .chart svg')
    )!;
    expect(draw).toBeDefined();
    const wide = sheet.filter(r =>
      r.selectors.flatMap(spread).includes('section .chart svg')
    );
    expect(wide.some(r => r.body['max-width'] === '486px')).toBe(true);
  });

  // 63 times the width of a 0 is some 84 letters of this text; measured.
  it('a line of text has some 84 letters at the most, on a tablet and wide', () => {
    const text = sheet.find(r =>
      r.selectors.flatMap(spread).includes('section .muted')
    )!;
    expect(text.media).toBe('@media (min-width: 700px)');
    expect(text.body['max-width']).toBe('63ch');
    const from = html.indexOf('<style id="wideCss"');
    const wide = rules(html.slice(from, html.indexOf('</style>', from)));
    const long = wide.filter(r => /^\d+ch$/.test(r.body['max-width'] ?? ''));
    expect(long.length).toBeGreaterThan(0);
    for (const r of long)
      expect(parseInt(r.body['max-width']!, 10), r.selectors.join()).toBe(63);
  });

  it('the seven days of a block stand side by side on a narrow phone', () => {
    const row = sheet.find(r =>
      r.selectors.includes('.sheet #schBlocks .pills.inline')
    )!;
    expect(row.body['flex-wrap']).toBe('nowrap');
    const day = sheet.find(r => r.selectors.includes('.sheet label.pill.day'))!;
    expect(day.body.flex).toBe('1 1 0');
    expect(day.body['min-width']).toBe('0');
  });

  it('on Meldingen the names of the two ticks stay in sight', () => {
    const head = sheet.find(r => r.selectors.includes('.sheet .nt-kinds th'))!;
    expect(head.body.position).toBe('sticky');
    // Right under the tabs, which are 48 px high.
    expect(head.body.top).toBe('48px');
    expect(MAIN).toMatch(/\.tabs button \{[^}]*min-height: 48px;/);
    expect(head.body.background).toBe('var(--sh-page)');
    // The way back to a search stands under the tabs as well.
    const under = sheet.find(r =>
      r.selectors.includes('.fi-bar:not([hidden]) ~ .sheet .nt-kinds th')
    )!;
    expect(parseInt(under.body.top!, 10)).toBeGreaterThan(48 + 44);
    // The wide window has the line about the link there, 36 px, not the tabs.
    const wide = sheet.find(r =>
      r.selectors.includes('.hbm-tab .sheet .nt-kinds th')
    )!;
    expect(wide.media).toBe('@media (min-width: 900px)');
    expect(wide.body.top).toBe('36px');
  });
});

/** The contrast of two colours (WCAG 2). */
function contrast(a: string, b: string): number {
  const light = (hex: string): number => {
    const [r, g, b2] = [1, 3, 5]
      .map(i => parseInt(hex.slice(i, i + 2), 16) / 255)
      .map(x => (x <= 0.03928 ? x / 12.92 : ((x + 0.055) / 1.055) ** 2.4));
    return 0.2126 * r! + 0.7152 * g! + 0.0722 * b2!;
  };
  const [x, y] = [light(a), light(b)].sort((p, q) => q - p);
  return (x! + 0.05) / (y! + 0.05);
}

describe('it can be read: contrast of 4.5 and more', () => {
  const light = MAIN.slice(0, MAIN.indexOf('color-scheme: dark'));
  const dark = MAIN.slice(MAIN.indexOf('color-scheme: dark'));
  const token = (css: string, name: string): string =>
    new RegExp(`--${name}:\\s*(#[0-9a-fA-F]{6})`).exec(css)![1]!;

  it('the button that is chosen, whatever it is of', () => {
    expect(MAIN).not.toContain('--pc');
    expect(MAIN).toMatch(
      /label\.pill\.on \{\s*border-color: var\(--brand-fill-edge\);\s*background: var\(--brand-fill\);\s*color: #fff !important;/
    );
    for (const css of [light, dark])
      expect(contrast(token(css, 'brand-fill'), '#ffffff')).toBeGreaterThan(
        4.5
      );
  });

  it('the quiet text, on the page and on a card, light and dark', () => {
    // The example in an empty field is quiet text as well.
    expect(
      sheet.find(r => r.selectors.includes('.sheet ::placeholder'))!.body
    ).toEqual({ color: 'var(--sh-dim)', opacity: '1' });
    for (const css of [light, dark]) {
      const dim = token(css, 'sh-dim');
      expect(contrast(dim, token(css, 'sh-soft'))).toBeGreaterThan(4.5);
      if (css === light) expect(contrast(dim, '#ffffff')).toBeGreaterThan(4.5);
      else expect(contrast(dim, token(css, 'sh-page'))).toBeGreaterThan(4.5);
    }
  });
});

describe('who hears the page', () => {
  const body = (s: SettingsPage): FakeEl =>
    (s.page.document as { body: FakeEl }).body;
  const page = (): SettingsPage => openSettings({ nested: true });
  /** The name of a field: its own, or the words of its label. */
  const name = (x: FakeEl): string => {
    if (x.attrs['aria-label']) return x.attrs['aria-label'];
    const lab = x.closest('label');
    if (!lab) return '';
    const first = lab.all().find(y => /^(input|select|textarea)$/.test(y.tag));
    return first === x ? lab.textContent.trim() : '';
  };
  const fields = (box: FakeEl): FakeEl[] =>
    box.all().filter(x => /^(input|select|textarea)$/.test(x.tag));

  it('hears it in its own language', () => {
    const s = page();
    const root = (s.page.document as { documentElement: FakeEl })
      .documentElement;
    expect(root.attrs.lang).toBe('nl');
  });

  it('Meters en zon: every list says what it is for and which one it is', () => {
    const s = page();
    s.api['GET /roles'] = () => ({
      current: { grid: [{ deviceId: 'a', capability: 'measure_power' }] },
      suggested: {},
      candidates: {
        grid: [
          { deviceId: 'a', capability: 'measure_power', name: 'P1', value: 5 },
        ],
      },
      meters: {},
      batteries: [],
    });
    s.page.showTab(s.homey, 'sources');
    s.page.sheetRun();
    const lists = fields(s.byId('srcRoles')).filter(x => x.tag === 'select');
    expect(lists.length).toBeGreaterThan(15);
    expect(lists.map(name).filter(n => !n)).toEqual([]);
    // And in one card no two have the same name.
    for (const card of s.byId('srcRoles').querySelectorAll('.device')) {
      const names = fields(card).map(name);
      expect(new Set(names).size, names.join(' | ')).toBe(names.length);
    }
    // The place, and what stands alone.
    expect(name(s.byId('locInput'))).toBe(nl('settings.location.title'));
  });

  /** Two cards with a title and lists, each in a label or not. */
  const cards = (s: SettingsPage, own: string[]): FakeEl[] => {
    const el = s.page.el as (...a: unknown[]) => FakeEl;
    const box = el('div');
    for (const title of ['Netmeting', 'Zonnepanelen']) {
      const card = el('div', null, 'device');
      card.appendChild(el('div', title, 'head'));
      for (const x of own) {
        const sel = el('select');
        sel.appendChild(el('option', 'P1'));
        const lab = x ? el('label', x) : card;
        lab.appendChild(sel);
        if (x) card.appendChild(lab);
      }
      box.appendChild(card);
    }
    (s.page.HbmSheet as { name: (n: FakeEl, f: unknown) => void }).name(
      box,
      (n: string, i: number, m: number) => `${n}, ${i} van ${m}`
    );
    return fields(box);
  };
  it('lists under one title: which one, or their own label with the title', () => {
    const s = page();
    const said = (own: string[]): string[] =>
      cards(s, own).map(x => x.attrs['aria-label'] ?? '-');
    expect(said(['', ''])).toEqual([
      'Netmeting, 1 van 2',
      'Netmeting, 2 van 2',
      'Zonnepanelen, 1 van 2',
      'Zonnepanelen, 2 van 2',
    ]);
    expect(said([''])).toEqual(['Netmeting', 'Zonnepanelen']);
    // "Meter 1" in two cards says not of what.
    expect(said(['Meter 1', 'Meter 2'])).toEqual([
      'Netmeting, Meter 1',
      'Netmeting, Meter 2',
      'Zonnepanelen, Meter 1',
      'Zonnepanelen, Meter 2',
    ]);
  });

  it('Weekschema: each field says of which block it is, and what it sets', () => {
    const s = page();
    s.page.schedule = {
      base: 'ems',
      blocks: [
        {
          days: [1],
          from: '02:00',
          to: '05:00',
          action: { kind: 'charge', w: 2000 },
        },
        {
          days: [6],
          from: '17:00',
          to: '21:00',
          action: { kind: 'strategy', strategy: 'hold' },
        },
      ],
    };
    (s.page.renderSchedule as (h: unknown) => void)(s.homey);
    const blocks = s.byId('schBlocks').querySelectorAll('.device');
    expect(blocks).toHaveLength(2);
    const block = nl('settings.schedule.block');
    blocks.forEach((b, i) => {
      expect(b.attrs.role).toBe('group');
      expect(b.attrs['aria-label']).toBe(`${block} ${i + 1}`);
      const own = fields(b).map(x => x.attrs['aria-label']);
      expect(own.filter(Boolean)).toEqual(
        ['schedule.from', 'schedule.to', 'schedule.action', 'sheet.power'].map(
          k => `${block} ${i + 1}: ${nl(`settings.${k}`)}`
        )
      );
    });
  });

  it('Accu: the powers and the numbers are called what stands above them', () => {
    const s = page();
    const card = s.byId('psGroups');
    const el = s.page.el as (...a: unknown[]) => FakeEl;
    const one = el('div', null, 'device');
    one.appendChild(el('div', 'Laadvermogen (W)', 'head'));
    const input = el('input');
    input.id = 'ps-chargeW';
    s.page.numField(input);
    one.appendChild(s.page.sliderWith(input) as FakeEl);
    card.appendChild(one);
    s.page.showTab(s.homey, 'settings');
    s.page.sheetRun();
    expect(fields(one).map(name)).toEqual([
      'Laadvermogen (W)',
      'Laadvermogen (W)',
    ]);
  });

  it('a second field in one label is not without a name either', () => {
    const s = page();
    const el = s.page.el as (...a: unknown[]) => FakeEl;
    const box = el('div');
    const lab = el('label');
    lab.appendChild(el('span', 'Opslag per kWh'));
    const one = el('input');
    const two = el('select');
    two.appendChild(el('option', 'met btw'));
    lab.appendChild(one);
    lab.appendChild(two);
    box.appendChild(lab);
    (s.page.HbmSheet as { name: (n: FakeEl, f: () => string) => void }).name(
      box,
      () => ''
    );
    expect(one.attrs['aria-label']).toBeUndefined();
    expect(two.attrs['aria-label']).toBe('Opslag per kWh');
  });

  it('the three fields of the export', () => {
    const s = page();
    expect(
      ['exportTable', 'exportFrom', 'exportTo'].map(id => name(s.byId(id)))
    ).toEqual([
      nl('settings.sheet.export_table'),
      nl('settings.sheet.export_from'),
      nl('settings.sheet.export_to'),
    ]);
  });

  it('every field on every sheet, as the page is written', () => {
    const s = page();
    const shell = s.page.HbmShell as { SHEETS: string[] };
    const none: string[] = [];
    for (const x of shell.SHEETS) {
      s.page.showTab(s.homey, x);
      s.page.sheetRun();
      for (const sec of body(s).querySelectorAll('section'))
        if (!sec.hidden)
          none.push(
            ...fields(sec)
              .filter(f => !name(f) && f.type !== 'hidden')
              // A label with "for" stands beside it.
              .filter(f => !f.id || !html.includes(`for="${f.id}"`))
              .map(f => `${x} #${f.id}`)
          );
    }
    expect([...new Set(none)]).toEqual([]);
  });
});
