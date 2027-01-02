import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import en from '../../locales/en.json';
import dutch from '../../locales/nl.json';
import {
  flat,
  folds,
  inSight,
  MOMENTS,
  open,
  type Opened,
  outline,
  pieces,
  sentences,
  sheetOf,
  SHEETS,
  type When,
  words,
} from './calm-kit';
import { FakeEl, nl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.7.2: in Eenvoudig a part shows its name, its answer in one short sentence,
 * its chart and its buttons; all that explains stands behind one line, "Meer
 * uitleg · waarom anders?". Nothing is lost and nothing is deeper than one tap
 * (owner, 24-12 and 26-12-2026), and Uitgebreid is word for word what it was.
 * The guard of it: no open sentence of more than 20 words, one such line per
 * part, and each says what is in it. A new text that is too long shows here.
 */

type Make = (tag: string, text?: string | null, cls?: string) => FakeEl;
type Head = [FakeEl, string, number];
interface Rule {
  pick?: string | ((box: FakeEl) => unknown);
  say?: (x: FakeEl, at: FakeEl) => string | FakeEl | null;
  add?: (box: FakeEl) => string | FakeEl | null;
  [more: string]: unknown;
}
interface Part {
  key: string;
  name: string;
  about?: string;
  box: FakeEl;
  before?: (box: FakeEl) => FakeEl | null;
  heads?: (x: FakeEl) => Head[];
  rules: Rule[];
}
type Calm = (p: Part[], sheet: FakeEl[], kept: object, el: Make) => void;

const root = path.join(__dirname, '../..');
/**
 * Longer than 20 words, and yet in sight: what one must have read before a
 * tick or a question of the app can be answered.
 */
const MAY = [/^Dit weten we/, /^Ons advies: laat de app eerst/];

const none = (): object => ({ open: {}, asks: {}, why: {} });
describe('one fold for all that explains (HbmSheet.calm)', () => {
  const made = () => {
    const s = openSettings({ nested: true });
    const el = s.page.el as Make;
    const calm = (s.page.HbmSheet as { calm: Calm }).calm;
    const sheet = el('section');
    const card = el('div', null, 'device');
    sheet.appendChild(card);
    for (const [tag, text, cls] of [
      ['h3', 'Laden'],
      ['p', 'De lange zin met 12 kWh.', 'long'],
      ['div', 'De som.', 'muted'],
      ['button', 'Doe het'],
    ] as const)
      card.appendChild(el(tag, text, cls));
    const kept = none();
    const run = (rules: Rule[], more: Partial<Part> = {}): void =>
      calm(
        [
          {
            key: 'a',
            name: 'Meer uitleg',
            about: 'waarom?',
            box: card,
            rules,
            ...more,
          },
        ],
        [sheet],
        kept,
        el
      );
    const back = (): void => calm([], [sheet], kept, el);
    const kid = (i: number): FakeEl => card.children[i] as FakeEl;
    return { s, el, sheet, card, run, back, kid };
  };
  const RULES: Rule[] = [
    { pick: '.long', say: () => 'Kort.' },
    { pick: ':scope > .muted' },
  ];

  it('the short sentence stays, the rest is behind one line that says what it is', () => {
    const { card, run, back } = made();
    const before = outline(card);
    run(RULES);
    const fold = card.querySelector('.sh-why')!;
    expect(
      flat(fold.children.map(x => (x as FakeEl).textContent).join('|'))
    ).toBe('Meer uitlegwaarom?|De lange zin met 12 kWh.|De som.');
    expect(pieces(card).map(x => x[1])).toEqual(['Kort.']);
    // Under what it is about, and closed.
    expect(card.children.at(-1)).toBe(fold);
    expect(fold.open).toBe(false);
    // Once more: nothing moves. And Uitgebreid has it as it was.
    const once = outline(card);
    run(RULES);
    expect(outline(card)).toBe(once);
    back();
    expect(outline(card)).toBe(before);
  });

  it('what asks something stays as it is, also when that comes later', () => {
    const { card, run, kid } = made();
    let wrong = false;
    const rules: Rule[] = [
      { pick: '.long', say: () => (wrong ? null : 'Alles goed.') },
      { pick: ':scope > .muted' },
    ];
    run(rules);
    expect(pieces(card).map(x => x[1])).toEqual(['Alles goed.']);
    wrong = true;
    run(rules);
    expect(pieces(card).map(x => x[1])).toEqual(['De lange zin met 12 kWh.']);
    expect(kid(1).className).toBe('long');
    wrong = false;
    run(rules);
    expect(pieces(card).map(x => x[1])).toEqual(['Alles goed.']);
  });

  it('the answer of a chart that had none: said anew, and gone in Uitgebreid', () => {
    const { card, run, back, el, kid } = made();
    const before = outline(card);
    let says: string | null = 'Vandaag 2 kWh.';
    const rules: Rule[] = [
      { add: () => says, to: (box: FakeEl) => box.querySelector('.long') },
      { add: () => el('span', 'aan het eind'), last: (box: FakeEl) => box },
    ];
    run(rules, { about: '' });
    expect(kid(1).textContent).toBe('Vandaag 2 kWh.');
    // Only words: no line to open.
    expect(card.querySelector('.sh-why')!.hidden).toBe(true);
    const node = kid(1);
    run(rules, { about: '' });
    expect(kid(1)).toBe(node);
    says = 'Vandaag 3 kWh.';
    run(rules, { about: '' });
    expect(card.querySelectorAll('.sh-short').map(x => x.textContent)).toEqual([
      'Vandaag 3 kWh.',
      'aan het eind',
    ]);
    says = null;
    run(rules, { about: '' });
    expect(kid(1).className).toBe('long');
    back();
    expect(outline(card)).toBe(before);
  });

  it('a long explanation gets titles, and has the same words after it', () => {
    const { card, run, back, el } = made();
    const long = el('p', 'Eerst dit. Dan dat. En tot slot nog iets.', 'muted');
    card.appendChild(long);
    const before = outline(card);
    const heads = (x: FakeEl): Head[] =>
      x === long
        ? [
            [long, 'Het begin', 0],
            [long, 'Het vervolg', long.textContent.indexOf('Dan')],
            [long, 'Het slot', long.textContent.indexOf('En tot')],
          ]
        : [];
    run(RULES, { heads });
    const fold = card.querySelector('.sh-why')!;
    expect(fold.querySelector('.sh-flat-t')!.textContent).toBe('Het begin');
    expect(long.children.map(c => (c as FakeEl).textContent)).toEqual([
      'Eerst dit. ',
      'Het vervolg',
      'Dan dat. ',
      'Het slot',
      'En tot slot nog iets.',
    ]);
    const once = outline(card);
    run(RULES, { heads });
    run(RULES, { heads });
    expect(outline(card)).toBe(once);
    // Drawn anew by the page while it stands in there.
    long.textContent = 'Eerst dit. Dan iets anders. En tot slot nog iets.';
    run(RULES, { heads });
    expect(long.querySelectorAll('.sh-in')).toHaveLength(2);
    back();
    expect(outline(card)).toBe(before.replace('Dan dat.', 'Dan iets anders.'));
  });

  it('a line keeps its outcome short until it is open; a whole row can move in it', () => {
    const { card, run, back, el } = made();
    const line = el('details');
    line.appendChild(el('summary'));
    (line.children[0] as FakeEl).appendChild(
      el('span', '1.234 W · 95 %', 'sum')
    );
    line.appendChild(el('p', 'inhoud', 'list'));
    card.appendChild(line);
    const before = outline(card);
    const rules: Rule[] = [
      { pick: '.sum', only: true, say: () => '95 %' },
      { pick: 'button', into: () => line.querySelector('.list') },
    ];
    run(rules, { about: '' });
    const sum = line.querySelector('.sum.sh-long')!;
    expect(inSight(sum)).toBe(false);
    // Drawn anew by the page, with its own classes: still not both.
    sum.className = 'sum';
    run(rules, { about: '' });
    expect(inSight(sum)).toBe(false);
    expect(line.querySelectorAll('.sh-short')).toHaveLength(1);
    line.open = true;
    expect(inSight(sum)).toBe(true);
    expect(line.children.map(x => (x as FakeEl).tag)).toEqual([
      'summary',
      'button',
      'p',
    ]);
    back();
    expect(outline(card)).toBe(before);
  });

  it('a line says how it stands in fewer words until it is open', () => {
    const { s, el, sheet, card } = made();
    const { fold } = s.page.HbmSheet as {
      fold: (p: object[], kept: object, el: Make) => void;
    };
    const kept = none();
    const sum = (): string => sheet.querySelector('.sh-sum')!.textContent;
    const run = (more: object): void =>
      fold([{ key: 'x', at: card, card: true, ...more }], kept, el);
    run({ sum: 'morgen: te weinig prijsverschil', brief: 'morgen te klein' });
    expect(sum()).toBe('morgen te klein');
    // At once, not after the next look.
    const line = sheet.querySelector('.sh-part')!;
    line.open = true;
    line.fire('toggle');
    expect(sum()).toBe('morgen: te weinig prijsverschil');
    run({ sum: 'morgen: genoeg prijsverschil', brief: 'morgen groot genoeg' });
    expect(sum()).toBe('morgen: genoeg prijsverschil');
    line.open = false;
    line.fire('toggle');
    expect(sum()).toBe('morgen groot genoeg');
    // Nothing shorter (Uitgebreid): the same words, open or not.
    run({ sum: 'uit' });
    expect(sum()).toBe('uit');
  });

  it('a line the user opened himself says all of it', () => {
    const { s, el, sheet, card, run } = made();
    const helper = s.page.HbmSheet as {
      fold: (p: object[], kept: object, el: Make) => void;
    };
    helper.fold([{ key: 'x', at: card, card: true, sum: '' }], none(), el);
    const line = sheet.querySelector('.sh-part')!;
    run(RULES);
    expect(card.querySelectorAll('.sh-why')).toHaveLength(1);
    // A tap: first the click, then it opens.
    (line.children[0] as FakeEl).fire('click');
    line.open = true;
    run(RULES);
    expect(card.querySelectorAll('.sh-why')).toHaveLength(0);
    expect(card.querySelector('.long')!.textContent).toContain('12 kWh');
  });
});

describe('the guard: Eenvoudig stays calm', () => {
  const cases = (['charges', 'away', 'empty', null] as const).flatMap(when =>
    SHEETS.map(sheet => [when, sheet] as const)
  );

  it.each(cases)(
    '%s, %s: no long sentence in sight, one line per part, and it has a name',
    (when, name) => {
      const s = open(when, name);
      const sheet = sheetOf(s, name);
      const long = pieces(sheet, true).flatMap(([at, text]) =>
        sentences(text)
          .filter(x => words(x) > 20 && !MAY.some(m => m.test(x)))
          .map(x => `${at}: ${x}`)
      );
      // Too long? Give it a short sentence in CALM (settings/index.html).
      expect(long).toEqual([]);
      const lines = folds(sheet);
      expect(
        lines.filter(
          x => flat(x.textContent) === nl('settings.plan_settings.more')
        )
      ).toEqual([]);
      for (const x of lines) {
        // Its words are of this part alone.
        const part = x.parent!.parent!;
        expect(
          part.children.filter(
            c =>
              c instanceof FakeEl && c.classList.contains('sh-why') && !c.hidden
          ).length,
          `${name}: ${part.id || part.className}`
        ).toBeLessThanOrEqual(part.tag === 'section' ? 9 : 1);
      }
      // It looks after every drawing: that changes nothing.
      const once = outline(sheet);
      s.page.sheetRun();
      expect(outline(sheet)).toBe(once);
      // One tap shows all of it.
      for (const x of lines) {
        const fold = x.parent!;
        fold.open = true;
        const shut = fold
          .all()
          .filter(d => d.tag === 'details' && !d.open && inSight(d))
          .map(d => flat((d.children[0] as FakeEl).textContent));
        expect(shut, flat(x.textContent)).toEqual([]);
        fold.open = false;
      }
      // A long explanation has titles.
      for (const fold of sheet.querySelectorAll('.sh-why')) {
        const n = (fold.children as FakeEl[])
          .slice(1)
          .reduce((sum, x) => sum + words(x.textContent), 0);
        if (n > 120)
          expect(
            fold.querySelectorAll('.sh-flat-t, .sh-in, .sh-lead').length,
            fold.attrs['data-why']
          ).toBeGreaterThan(0);
      }
    }
  );

  it('sees a sentence that is too long', () => {
    const s = open('charges', 'view');
    const sheet = sheetOf(s, 'view');
    const long = Array.from({ length: 21 }, (_, i) => `woord${i}`).join(' ');
    sheet.appendChild((s.page.el as Make)('p', `${long}.`));
    expect(pieces(sheet).some(x => words(x[1]) > 20)).toBe(true);
    // Also in a card you can tap.
    const other = open('charges', 'view');
    const card = (other.page.el as Make)('button');
    card.appendChild((other.page.el as Make)('span', `${long}.`));
    sheetOf(other, 'view').appendChild(card);
    const seen = (cards: boolean): boolean =>
      pieces(sheetOf(other, 'view'), cards).some(x => words(x[1]) > 20);
    expect([seen(false), seen(true)]).toEqual([false, true]);
  });

  it.each(cases)(
    '%s, %s: nothing is lost, and back is as it was',
    (when, name) => {
      const s = open(when, name, { level: 'full' });
      const sheet = sheetOf(s, name);
      const before = outline(sheet);
      const said = pieces(sheet)
        .map(x => x[1])
        // In Eenvoudig without the seconds.
        .filter(x => !x.startsWith('Bijgewerkt om '));
      (s.page.levelChoose as (h: unknown, l: string) => void)(
        s.homey,
        'simple'
      );
      const now = flat(
        sheet
          .all()
          .filter(x => !x.classList.contains('sh-in'))
          .map(x => x.children.filter(c => typeof c === 'string').join(''))
          .join(' ')
      );
      for (const x of said) {
        // Piece by piece: a long text may stand there with titles in between.
        for (const one of sentences(x))
          if (!now.includes(one))
            expect(
              one.split(' ').filter(w => w.length > 3 && !now.includes(w)),
              one
            ).toEqual([]);
      }
      (s.page.levelChoose as (h: unknown, l: string) => void)(s.homey, 'full');
      const kept = s.byId('lvMsg'); // "Opgeslagen."
      kept.textContent = '';
      kept.hidden = true;
      expect(outline(sheet)).toBe(before);
    }
  );
});

/** The texts by their key, for both languages. */
const TEXTS = { nl: dutch.settings.calm, en: en.settings.calm } as Record<
  string,
  Record<string, unknown>
>;
const all = (o: unknown, at = ''): Array<[string, string]> =>
  Object.entries(o as Record<string, unknown>).flatMap(([k, v]) =>
    typeof v === 'string' ? [[at + k, v]] : all(v, `${at + k}.`)
  );

describe('the short sentences', () => {
  it('are short in both languages', () => {
    for (const [lang, t] of Object.entries(TEXTS))
      for (const [k, v] of all(t))
        if (!k.startsWith('head.'))
          for (const x of sentences(v))
            expect(words(x), `${lang} ${k}: ${x}`).toBeLessThanOrEqual(20);
  });

  it('are all used', () => {
    const code = ['index.html', 'shell.js', 'today.js']
      .map(f => readFileSync(path.join(root, 'settings', f), 'utf8'))
      .join('');
    const used = (k: string): boolean =>
      code.includes(`'${k}'`) ||
      code.includes(`calm.${k}'`) ||
      code.includes(`'${k.replace(/_none$/, '')}'`) ||
      // Made of two: 'sd_' + the strategy.
      [...k.matchAll(/[._]/g)].some(
        m =>
          code.includes(`'${k.slice(0, m.index + 1)}'`) ||
          code.includes(`calm.${k.slice(0, m.index + 1)}'`)
      );
    expect(
      all(TEXTS.nl)
        .map(x => x[0])
        .filter(k => !used(k.replace(/^head\./, '')))
    ).toEqual([]);
  });

  it('the titles stand at words that are really there', () => {
    for (const [lang, file] of [
      ['nl', dutch],
      ['en', en],
    ] as const) {
      const texts = all(file.settings).map(x => flat(x[1]));
      for (const [k, v] of all(TEXTS[lang]!.head)) {
        const [at, title, more] = v.split(' > ');
        expect(more, k).toBeUndefined();
        expect(title, k).toBeTruthy();
        expect(
          texts.some(x => x !== flat(v) && x.includes(at!)),
          `${lang} ${k}: ${at}`
        ).toBe(true);
      }
    }
  });

  it('what is in a fold fits on its line', () => {
    for (const [lang, name] of [
      ['nl', dutch.settings.plan_settings.more],
      ['en', en.settings.plan_settings.more],
    ] as const)
      for (const [k, v] of all(TEXTS[lang]!.in))
        expect(`${name} · ${v}`.length, `${lang} ${k}`).toBeLessThanOrEqual(48);
  });
});

describe('the search on Hulp', () => {
  interface Find {
    words(x: string): string[];
    textsIn(roots: FakeEl[]): unknown[];
    spot(
      bits: unknown[],
      place: object,
      text: { raw: string },
      main: null,
      ok: (word: string) => boolean
    ): { to: FakeEl; exact: boolean } | null;
  }
  it('finds every sentence of a long explanation under its own title', () => {
    let n = 0;
    for (const name of SHEETS) {
      const s = open('charges', name);
      const F = s.page.HbmFind as Find;
      const sheet = sheetOf(s, name);
      for (const long of sheet
        .all()
        .filter(x =>
          x.children.some(c => (c as FakeEl).className === 'sh-in')
        )) {
        const pieces = (long.children as FakeEl[]).filter(
          c => c.className !== 'sh-in'
        );
        const raw = pieces.map(c => c.textContent).join('');
        for (const piece of pieces) {
          const says = sentences(piece.textContent)[0]!;
          if (words(says) < 6) continue;
          const sought = F.words(says).filter(w => w.length > 3);
          const at = F.spot(
            F.textsIn([sheet]),
            { name: '' },
            { raw },
            null,
            w => sought.includes(w)
          );
          expect(at?.exact, says).toBe(true);
          expect(flat(at!.to.textContent), says).toContain(says.slice(0, -1));
          expect(at!.to.closest('.sh-why'), says).not.toBeNull();
          n++;
        }
      }
    }
    expect(n).toBeGreaterThan(12);
  });

  it('does not lead to words that Eenvoudig says shorter', () => {
    const s = open('charges', 'overview');
    const F = s.page.HbmFind as Find;
    const long = s.byId('tdJumps').querySelector('.td-earn-t.sh-long')!;
    const raw = flat(long.textContent);
    const at = F.spot(
      F.textsIn([sheetOf(s, 'overview')]),
      { name: '' },
      { raw },
      null,
      w => F.words(raw).includes(w)
    );
    expect(at === null || !long.contains(at.to)).toBe(true);
  });
});

describe('the sentence about the money', () => {
  type Report = {
    recent: Record<string, Record<string, unknown>>;
    evaluation: Array<Record<string, unknown>>;
  };
  const report = (api: Record<string, unknown>): Report =>
    (api['GET /ems/shadow'] as { report: Report }).report;
  const counted = (d7: object, d14: object = {}) => ({
    change: (api: Record<string, unknown>) => {
      const { recent } = report(api);
      Object.assign(recent.d7!, d7);
      Object.assign(recent.d14!, d14);
    },
  });
  const top = (s: SettingsPage): string =>
    flat(s.byId('tdJumps').querySelector('.td-earn-t.sh-short')!.textContent);
  /** What is in sight under "Bespaart de accu geld?". */
  const answer = (s: SettingsPage): string =>
    flat(
      s.byId('pxAnswer').querySelectorAll('.ux2-ans-text').find(inSight)!
        .textContent
    );
  const dear = { split: null, measured: 11.86, none: 10 };

  // "6 van de 7 dagen: € 1,86 duurder" was read as dearer on six days.
  it('never reads as a number of dear days', () => {
    const o = counted({ ...dear, days: 6, span: 7 });
    const says = 'Laatste 7 dagen: € 1,86 duurder dan zonder accu';
    expect(top(open('charges', 'overview', o))).toBe(
      `${says} (6 dagen geteld).`
    );
    expect(answer(open('charges', 'prices', o))).toBe(
      `${says} (6 dagen geteld).`
    );
    const whole = counted({ ...dear, days: 7, span: 7 });
    expect(top(open('charges', 'overview', whole))).toBe(`${says}.`);
    // Nor behind a tap: there it counts "Over 6 getelde dagen kostte …".
    const split = { standby: 1.91, loss: 1.29, shift: 1.34, sun: 0 };
    for (const name of ['overview', 'prices']) {
      const s = open(
        'charges',
        name,
        counted({ ...dear, split, days: 6, span: 7 })
      );
      const sheet = sheetOf(s, name);
      for (const d of sheet.all()) if (d.tag === 'details') d.open = true;
      const all = pieces(sheet).map(x => x[1]);
      expect(
        all.filter(x => /van de (afgelopen )?\d+ dagen: /.test(x))
      ).toEqual([]);
      expect(all.join(' ')).toMatch(/Over 6 getelde dagen kostte .* € 1,86/);
    }
  });

  it('with the choice of the days above it: "Samen", and what weighed most', () => {
    const s = open(
      'charges',
      'overview',
      counted({
        days: 6,
        span: 7,
        measured: 11.86,
        none: 10,
        split: { standby: 1.91, loss: 1.29, shift: 1.34, sun: 0 },
      })
    );
    expect(
      flat(
        s.byId('ovCostCard').querySelector('.ux1-verdict.sh-short')!.textContent
      )
    ).toBe(
      'Samen € 1,86 duurder dan zonder accu (6 dagen geteld), vooral door de stand-by.'
    );
  });

  it('too early, or the same: that is said', () => {
    const few = counted({ ...dear, days: 2 });
    const says = 'Nog te vroeg: 2 van de 3 volle dagen geteld.';
    expect(answer(open('charges', 'prices', few))).toBe(says);
    const card = open('charges', 'overview', few).byId('ovCostCard');
    expect(flat(card.querySelector('.ux1-verdict.sh-short')!.textContent)).toBe(
      says
    );
    // What it is so far is behind the line, with the rest.
    expect(flat(card.querySelector('.sh-why')!.textContent)).toContain(
      '€ 1,86'
    );
    const same = counted({ split: null, measured: 10, none: 10, days: 7 });
    expect(answer(open('charges', 'prices', same))).toBe(
      'Laatste 7 dagen: even duur als zonder accu.'
    );
  });

  it('per day: all counted days are named, and the pale bars as well', () => {
    const s = open(
      'charges',
      'prices',
      counted({}, { days: 8, span: 14, cheaper: 2, dearer: 5, split: null })
    );
    const costs = s.byId('costs');
    expect(flat(costs.querySelector('.br-verdict.sh-short')!.textContent)).toBe(
      'Laatste 14 dagen: op 2 goedkoper, op 5 duurder, op 1 gelijk.'
    );
    // All of them the same way: not "op 0 duurder".
    for (const [cheaper, dearer, says] of [
      [6, 0, 'Laatste 14 dagen: alle 6 getelde dagen goedkoper.'],
      [0, 6, 'Laatste 14 dagen: alle 6 getelde dagen duurder.'],
      [5, 0, 'Laatste 14 dagen: op 5 goedkoper, op 0 duurder, op 1 gelijk.'],
    ] as const) {
      const one = open(
        'charges',
        'prices',
        counted({}, { days: 6, span: 14, cheaper, dearer, split: null })
      );
      const line = one.byId('costs').querySelector('.br-verdict.sh-short')!;
      expect(flat(line.textContent)).toBe(says);
    }
    const { evaluation } = report(
      MOMENTS.charges.api as Record<string, unknown>
    );
    const pale = evaluation.some(
      d =>
        d.measured &&
        !(
          (d.quarters as number) >= 88 &&
          (d.planned as number) >= (d.quarters as number) * 0.9
        )
    );
    const said = costs
      .querySelectorAll('.ov-legend > span')
      .some(x => flat(x.textContent) === nl('settings.calm.pale'));
    expect(said).toBe(pale);
    const gone = open('charges', 'prices', {
      change: api => {
        for (const d of report(api).evaluation)
          Object.assign(d, { quarters: 60 });
      },
    });
    expect(gone.byId('costs').textContent).toContain(nl('settings.calm.pale'));
  });
});

describe('a chart has its answer above it', () => {
  const first = (s: SettingsPage, id: string): string =>
    flat(s.byId(id).querySelector('.calm-answer')?.textContent ?? '');

  it('what the power cost: of the newest full day, or per kWh', () => {
    const s = open('charges', 'prices');
    const line = /^Gisteren € [\d,]+, zonder accu € [\d,]+\.$/;
    expect(first(s, 'costs')).toMatch(line);
    // The same amounts as the bars of that day.
    const day = (
      MOMENTS.charges.api['GET /ems/shadow'] as unknown as {
        report: {
          evaluation: Array<{
            measured: { net: number };
            none: { cost: number };
          }>;
        };
      }
    ).report.evaluation[0]!;
    const eur = (x: number): string => `€ ${x.toFixed(2).replace('.', ',')}`;
    expect(first(s, 'costs')).toBe(
      `Gisteren ${eur(day.measured.net)}, zonder accu ${eur(day.none.cost)}.`
    );
    s.byId('costs').press('Per kWh');
    s.page.sheetRun();
    expect(first(s, 'costs')).toMatch(
      /^Gisteren € [\d,]+ per kWh, zonder accu € [\d,]+\.$/
    );
  });

  it('an amount in a closed line keeps its euro sign on its own line', () => {
    const line = open('charges', 'prices')
      .byId('prices')
      .querySelector('[data-part="prices:days"] > summary .sh-sum')!;
    expect(line.textContent).toMatch(/ €\u00a0\d,\d{4}( · |$)/);
    expect(line.textContent).not.toContain('€ ');
  });

  it('where the difference comes from: what weighed most, with its amount', () => {
    const s = open('charges', 'prices');
    expect(first(s, 'pxWhy')).toMatch(/^Vooral door .+, € [\d,]+\.$/);
    // Above the choice of the days, right under the question.
    const kids = s.byId('pxWhy').children as FakeEl[];
    expect(kids[1]!.className).toContain('calm-answer');
  });

  it('what went in and out: the numbers of the newest day', () => {
    const s = open('charges', 'battery');
    const says = first(s, 'balance');
    expect(says).toMatch(/^Vandaag [\d,]+ kWh erin, [\d,]+ eruit\.$/);
    const line = flat(s.byId('balance').querySelector('.ux4-fv')!.textContent);
    for (const n of says.match(/\d+,\d+/g)!) expect(line).toContain(n);
  });

  it('the use over the day: a working day and the weekend, when both are known', () => {
    const s = open('charges', 'appliances');
    const legend = flat(
      s.byId('usageProfile').querySelector('.ov-legend')?.textContent ?? ''
    );
    const kwh = [...legend.matchAll(/± ([\d,]+) kWh/g)].map(m => m[1]);
    expect(first(s, 'usageProfile')).toBe(
      kwh.length === 2 ? `Werkdag ± ${kwh[0]} kWh, weekend ± ${kwh[1]}.` : ''
    );
  });
});

describe('what stands in short at the top, in full behind it', () => {
  it('has a title of its own, once: no part of what it follows', () => {
    const s = open('charges', 'overview');
    const fold = s.byId('ovNowCard').querySelector('.sh-why')!;
    const says = fold.childNodes
      .filter((x): x is FakeEl => x instanceof FakeEl)
      .map(x => [x.tagName, x.textContent.replace(/\s+/g, ' ').trim()]);
    const at = says.findIndex(x => x[1] === 'Voluit');
    expect(at).toBeGreaterThan(0);
    expect(says[at]![0]).toBe('H5');
    expect(says[at + 1]![1]).toMatch(/^De accu laadt uit het net/);
    expect(says.filter(x => x[1] === 'Voluit')).toHaveLength(1);
  });
});

describe('a note above the day of the battery', () => {
  const plug =
    'geen extra meter bij de accu: de app rekent met wat de accu zelf meldt';
  const planes =
    'geen eigen zonverwachting: geen dakvlakken ingevuld (Instellen, Meters en zon)';
  const late = 'geen eigen zonverwachting: de laatste is ouder dan 24 uur';
  const day = (level: 'full' | 'simple'): string[][] => {
    const s = open('charges', 'overview', {
      level,
      change: api => {
        const shadow = api['GET /ems/shadow'] as { status: object };
        Object.assign(shadow.status, { notes: [plug, planes, late] });
      },
    });
    const box = s.byId('shadow');
    const says = (x: FakeEl): string => flat(x.textContent);
    const fold = box.querySelector('.sh-why');
    return [
      box.childNodes
        .filter((x): x is FakeEl => x instanceof FakeEl && x.tagName === 'P')
        .map(says)
        .filter(x => x.startsWith('Let op: ')),
      fold ? [says(fold)] : [],
    ];
  };

  it('what holds every day stands behind the line, what passes in sight', () => {
    const [open_, fold] = day('simple');
    expect(open_).toEqual([`Let op: ${late}`]);
    expect(fold![0]).toContain(`Let op: ${plug}`);
    expect(fold![0]).toContain(`Let op: ${planes}`);
  });

  it('in Uitgebreid all of them stand where they stood', () => {
    expect(day('full')[0]).toEqual([
      `Let op: ${plug}`,
      `Let op: ${planes}`,
      `Let op: ${late}`,
    ]);
  });

  it('the words are those of the app itself, in both languages', () => {
    const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
    const app = readFileSync(path.join(root, 'lib/ems/shadow.ts'), 'utf8');
    const list = /var CALM_ALWAYS = \[([^\]]*)\]/.exec(html)![1]!;
    const said = [...list.matchAll(/'([^']+)'/g)].map(x => x[1]!);
    expect(said).toHaveLength(2);
    for (const x of said) expect(app).toContain(`'${x}'`);
  });
});

describe('the question about a peak that a plug explains', () => {
  // It stands open, so it follows the rule of an open piece: 34 words.
  it.each([
    ['nl', dutch],
    ['en', en],
  ])('%s: at most 34 words, with its answer', (_, texts) => {
    const t = texts.settings.peaks;
    for (const first of [t.q_gone, t.q_less]) {
      const said = [first, t.q_plug, t.q_what]
        .join(' ')
        .replace('{date}', '11-12')
        .replace('{min}', '2 tot 4 minuten')
        .replace(/\{\w+\}/g, 'x');
      const words = said.split(/\s+/).filter(w => /\w/.test(w));
      expect(words.length).toBeLessThanOrEqual(34);
    }
  });
});

describe('a line of text in a wide window', () => {
  it('is no longer than one reads with ease, also in a fold', () => {
    const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
    expect(html.replace(/\s+/g, ' ')).toContain(
      '.sh-more p.muted, .sh-why-1 > .ux3-more.sh-flat > div:not(:has(table, input, svg)) { max-width: 63ch; }'
    );
  });
});

describe('a chart that went into a fold', () => {
  it('keeps words one can read: grey, or half through, not both (4.5 : 1)', () => {
    const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
    expect(html.replace(/\s+/g, ' ')).toContain(
      '.sh-why-1 :is(.ov-legend, .ov-legend > span, svg text) { opacity: 1; }'
    );
  });
});

describe('the title of a chart with its answer under it', () => {
  it('is lighter than the answer: with both bold neither was it', () => {
    const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
    const flatCss = html.replace(/\s+/g, ' ');
    expect(flatCss).toContain(
      'h4:is( :has(+ :is(.calm-answer, .br-verdict).sh-short), :has(+ .sh-mark + :is(.calm-answer, .br-verdict).sh-short) ) { color: var(--sh-dim) !important; font-weight: 500 !important; }'
    );
    // On Kosten these stand right above each other.
    const s = open('charges', 'prices');
    const under = (id: string): string =>
      (s.byId(id).querySelector('h4')!.nextSibling as FakeEl).className;
    expect(under('pxWhy')).toMatch(/calm-answer.*sh-short/);
  });
});

describe('Kosten: the two charts more are not two answers more', () => {
  type Recent = Record<string, { split: Record<string, unknown> }>;
  const recentOf = (api: Record<string, unknown>): Recent =>
    (api['GET /ems/shadow'] as { report: { recent: Recent } }).report.recent;
  const seen = (x: FakeEl): boolean => inSight(x);
  const says = (x: FakeEl): string => flat(x.textContent);

  it('what weighed most is said once: under the question about it', () => {
    const s = open('charges', 'prices');
    const main = (d: { split: object }): string | null =>
      (s.page.costBridge(d.split, 1) as { main: string | null }).main;
    const recent = recentOf(MOMENTS.charges.api as Record<string, unknown>);
    // The same in the last 7 and 14 days: here the stand-by.
    expect(main(recent.d14!)).toBe(main(recent.d7!));
    const costs = s.byId('costs');
    const answer = costs.querySelector('.br-verdict.sh-short')!;
    expect(says(answer)).toMatch(/^Laatste 14 dagen: [^.]+\.$/);
    expect(says(costs)).toMatch(/Waar komt dat verschil vandaan\?/);
    expect(
      costs
        .querySelectorAll('.result')
        .filter(x => seen(x) && /\bVooral\b/.test(says(x)))
        .map(says)
    ).toEqual([says(s.byId('pxWhy').querySelector('.calm-answer')!)]);
  });

  it('another answer over 14 days than over the chosen ones: both are said', () => {
    const s = open('charges', 'prices', {
      change: api => {
        Object.assign(recentOf(api).d14!.split, { sun: 9 });
      },
    });
    const costs = s.byId('costs');
    expect(says(costs.querySelector('.br-verdict.sh-short')!)).toMatch(
      /^Laatste 14 dagen: [^.]+\. Vooral [^.]+\.$/
    );
  });

  it('was the app better: yes or no, by how much; the whole sentence one tap away', () => {
    const live = (openSettings().page.STEER_LABELS as string[])[4]!;
    const second = (over: object, mode = 'live'): [string, string, string] => {
      const s = open('charges', 'prices', {
        change: api => {
          const r = api['GET /ems/shadow'] as {
            mode: string;
            report: { periods: object[] };
          };
          r.mode = mode;
          Object.assign(r.report.periods[0]!, over);
        },
      });
      const card = s.byId('pxAnswer').children[1] as FakeEl;
      const text = card.querySelectorAll('.ux2-ans-text').filter(inSight);
      expect(text).toHaveLength(1);
      const fold = s.byId('tab-prices').querySelector('.sh-why')!;
      return [
        flat(card.querySelector('.ux2-ans-label')!.textContent),
        flat(text[0]!.textContent),
        flat(fold.textContent),
      ];
    };
    const ten = Array.from({ length: 10 }, (_, i) => `2026-12-${i + 7}`);
    const sums = { dates: ten, actual: 13.49, none: 11.23, modelGap: 0.01 };
    // Live for ten days: the plan against what the battery did. It had four
    // lines, with a second amount against no battery.
    const [ask, yes, why] = second({ ...sums, label: live, app: 12.42 });
    expect(ask).toBe('Was het plan beter dan wat de accu deed?');
    expect(yes).toBe('Ja, het plan was € 1,07 goedkoper (10 dagen geteld).');
    expect(why).toContain(
      'Was het plan beter dan wat de accu deed? De app (Live): het plan was € 1,07 goedkoper dan wat de accu echt deed (10 volle dagen, nagerekend), maar € 1,19 duurder dan zonder accu'
    );
    expect(second({ ...sums, label: live, app: 16.54 })[1]).toBe(
      'Nee, het plan was € 3,05 duurder (10 dagen geteld).'
    );
    // The app against the steering of before.
    const then = { ...sums, label: 'Sunpura AI' };
    expect(second({ ...then, app: 12.42 }).slice(0, 2)).toEqual([
      'Was de app beter dan de sturing van toen?',
      'Ja, met de app was het € 1,07 goedkoper (10 dagen geteld).',
    ]);
    expect(second({ ...then, app: 16.54 }, 'shadow').slice(0, 2)).toEqual([
      'Zou de app het beter doen?',
      'Nee, met de app was het € 3,05 duurder (10 dagen geteld).',
    ]);
    expect(second({ ...then, app: 13.49, modelGap: null })[1]).toBe(
      'Even duur (10 dagen geteld).'
    );
    // Smaller than what the calculation is off by.
    const [, near, off] = second({ ...then, app: 13.2, modelGap: 0.2 });
    expect(near).toBe('Geen duidelijk verschil (10 dagen geteld).');
    expect(off).toContain('kleiner dan de onzekerheid van de berekening');
    // Too few days: that is the answer.
    expect(second({ ...then, app: 12.42, dates: ten.slice(0, 2) })[1]).toBe(
      'Nog te vroeg: 2 van de 5 volle dagen geteld.'
    );
  });

  it('a line the page writes anew is not there twice, short and long', () => {
    const s = open('charges', 'prices');
    for (const id of ['pxStoreSum']) {
      const long = s.byId(id);
      const short = long.parent!.querySelector('.sh-short')!;
      expect(short, id).toBeTruthy();
      const one = (): void =>
        expect([seen(long), seen(short)], id).toEqual([false, true]);
      one();
      // Every minute: with its class, so without the one that hides it.
      long.className = 'ux2-sec-sum ok';
      s.page.sheetRun();
      one();
    }
  });
});

describe('the top of Vandaag', () => {
  const top = (s: SettingsPage): FakeEl => s.byId('ovNowCard');
  const seen = (x: FakeEl): string =>
    pieces(x)
      .map(p => p[1])
      .join(' | ');

  it('no contact: short, and at once what to do', () => {
    const s = open('away', 'overview');
    expect(top(s).textContent).toContain('Geen contact met je accu');
    // Not the plan, nor what power costs: behind the line, that says so.
    expect(seen(top(s))).not.toMatch(/App zou|Plan van de app|Stroom is nu/);
    expect(folds(top(s)).map(x => flat(x.textContent))).toEqual([
      'Meer uitleghet plan van de app',
    ]);
    // The charge is of then: grey, with when it was.
    const cell = top(s).querySelector('.bt-cell')!;
    expect(cell.className.split(' ')).toContain('bt-was');
    expect(seen(cell)).toMatch(
      /^\d+ % vol \| om \d\d:\d\d$|^\d+ % vol om \d\d:\d\d$/
    );
    const todo = s.byId('ovStartCard').querySelector('.ux1-att')!;
    expect(seen(todo).split(' | ')[0]).toBe(
      'Kijk of de accu stroom en wifi heeft. Intussen volgt hij nog zijn laatste opdracht. Zodra de accu er weer is, gaat de app vanzelf verder.'
    );
    // In the fold the plan is named once: not "Volgens het plan: Plan van …".
    expect(flat(top(s).querySelector('.sh-why')!.textContent)).not.toMatch(
      /Volgens het plan: ?Plan van de app/
    );
    // The day says once that the plan is not carried out.
    expect(seen(s.byId('planMode'))).toBe('Dit plan wordt nu niet uitgevoerd.');
    expect(seen(s.byId('shadow'))).not.toMatch(/niet verbonden|zou hij/);
  });

  it('no contact: on Sturing it is said once in red', () => {
    for (const level of ['simple', 'full'] as const) {
      const s = open('away', 'schedule', { level });
      const red = pieces(s.byId('steerStatus'))
        .map(x => x[1])
        .filter(x => /niet verbonden|geen contact/.test(x));
      expect(red, level).toHaveLength(1);
      expect(red[0], level).not.toContain('Live kan nu niet');
    }
    // Another reason beside it stays.
    const s = open('away', 'schedule', {
      change: api => {
        const { status } = api['GET /ems/shadow'] as {
          status: { steer: { live: { interlock: object } } };
        };
        status.steer.live.interlock = {
          ok: false,
          reasons: ['de accu is niet verbonden', 'geen verse meting'],
          codes: ['no_battery', 'no_reading'],
        };
      },
    });
    expect(flat(s.byId('steerStatus').textContent)).toContain(
      'Live kan nu niet: geen verse meting'
    );
  });

  it('no contact and no plan either: the line does not promise one', () => {
    const s = open('away', 'overview', {
      change: api => {
        const { status } = api['GET /ems/shadow'] as {
          status: { last: object | null };
        };
        status.last = null;
      },
    });
    expect(top(s).textContent).toContain('Geen contact met je accu');
    expect(top(s).textContent).not.toMatch(/App zou|Plan van de app/);
    for (const x of folds(top(s)))
      expect(flat(x.textContent)).not.toContain('het plan');
  });

  it('empty: 10 % stands there once, and when it charges again', () => {
    const s = open('empty', 'overview');
    const says = seen(top(s));
    expect(says.match(/10 %/g)).toHaveLength(1);
    expect(says).toMatch(
      /^Je accu staat stil \| 10 % vol \| .*Minimum bereikt: de accu levert niets meer \| .*(weer vanaf|loont tot en met)/
    );
    // One tap further it is what Uitgebreid has.
    const fold = top(s).querySelector('.sh-why')!;
    expect(flat(fold.textContent)).toContain('leeg: minimum bereikt (10 %)');
  });

  it('something else than planned: "Plan:", and the reason in one sentence', () => {
    const s = open('charges', 'overview', {
      change: api => {
        const { status } = api['GET /ems/shadow'] as {
          status: { last: Record<string, unknown> };
        };
        // The plan holds; the battery charges.
        const b = String(status.last.blocks).split(' · ');
        b[0] = b[0]!.replace(/ [GSD]\S* /, ' HOLD ');
        Object.assign(status.last, { a0: 'HOLD', blocks: b.join(' · ') });
      },
    });
    if (!top(s).querySelector('.nw-diff')) return; // the simulation moved on
    expect(seen(top(s))).toMatch(/Plan: /);
    expect(folds(top(s)).map(x => flat(x.textContent))).toEqual([
      'Meer uitlegwaarom anders?',
    ]);
    expect(top(s).querySelectorAll('.calm-why')).toHaveLength(1);
  });

  it('the chart says the price of now only when it stands nowhere else', () => {
    const price = (s: SettingsPage): boolean =>
      pieces(s.byId('shadow')).some(x => /Stroom kost nu/.test(x[1]));
    expect(price(open('charges', 'overview'))).toBe(false);
    // Below zero: that you get money, no tile says.
    const s = open('charges', 'overview', {
      change: api => {
        const { status } = api['GET /ems/shadow'] as {
          status: {
            prices: {
              intervalMin: number;
              days: Array<{ start: number; q: number[] }>;
            };
          };
        };
        const { days, intervalMin } = status.prices;
        const at = (MOMENTS.charges.now - days[0]!.start) / 60_000;
        days[0]!.q[Math.floor(at / intervalMin)] = -0.04;
      },
    });
    expect(price(s)).toBe(true);
    expect(seen(s.byId('shadow'))).toContain('onder nul, je krijgt geld toe');
  });

  // What 0.6.11 had in sight and the calm level had folded away (PB129).
  it('the sun to the grid, what the plan saves, and when power gets dearest', () => {
    // The style and this file say the same about the words under the chart.
    const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
    expect(html).toContain('.hbm-simple .td-idle > .td-say-t > :not(.td-next)');
    expect(html).not.toMatch(/\.hbm-simple \.td-idle > \.td-say-t \{/);
    const s = open('charges', 'overview', {
      change: api => {
        Object.assign(api['GET /ems/now'] as object, {
          pvAcW: 1562,
          pvDcW: 0,
          houseW: 284,
          socketW: 355,
          batteryW: 330,
          p1W: -923,
        });
        const { status } = api['GET /ems/shadow'] as {
          status: { last: Record<string, unknown> };
        };
        Object.assign(status.last, { net: 3.48, refNet: 4.01 });
      },
    });
    expect(seen(s.byId('ovSoFar'))).toContain(
      'Zon 1.562 W, waarvan 923 W naar het net'
    );
    const plan = s
      .byId('shadow')
      .querySelectorAll('summary')
      .find(x => /^Wat de (accu|app)/.test(flat(x.textContent)))!;
    expect(flat(plan.textContent)).toContain(
      '€ 0,53 goedkoper dan als de accu alleen je huis volgt'
    );
    // In the drawing or in words: one of both, never neither.
    const next = s.byId('tdShape').querySelector('.td-next');
    if (next)
      expect(seen(s.byId('shadow')).includes('Het duurst wordt het')).toBe(
        !next.classList.contains('td-told')
      );
  });

  it('nothing to do and every step done: no line under it', () => {
    const s = open('charges', 'overview', {
      change: api => {
        const { start } = api['GET /ems/shadow'] as {
          start: { steps: Array<{ done: boolean }> };
        };
        start.steps.forEach(x => (x.done = true));
      },
    });
    const card = s.byId('ovStartCard');
    if (card.querySelector('.ux1-att')) return;
    expect(folds(card)).toEqual([]);
    expect(seen(card)).toContain('Je hoeft niets te doen.');
  });

  it('more than two questions: the line with the others stays in sight', () => {
    // It has the class of the line with the steps, and went away with it:
    // "4 vragen voor je", two of them there, and no way to the other two.
    for (const done of [true, false]) {
      const s = open('charges', 'overview', {
        change: api => {
          const r = api['GET /ems/shadow'] as {
            start: { steps: Array<{ done: boolean }> };
            asks: object[];
          };
          r.start.steps.forEach((x, i) => (x.done = done || i > 0));
          r.asks = [
            { id: 'away:1', kind: 'away', days: ['zo 20-12'] },
            { id: 'lost:1', kind: 'lost', plug: 'Oven' },
            { id: 'peak:1', kind: 'peak', peak: 'Kettle', plug: 'Washer' },
            { id: 'peak:2', kind: 'peak', peak: 'Iron', plug: 'Kitchen' },
          ];
        },
      });
      const card = s.byId('ovStartCard');
      const line = card
        .querySelectorAll('summary')
        .find(x => flat(x.textContent) === 'Nog 2 vragen')!;
      expect(inSight(line), `every step done: ${done}`).toBe(true);
      expect(line.parent!.parent).toBe(card);
      expect(line.parent!.querySelectorAll('.ux1-ask')).toHaveLength(2);
    }
  });
});

describe('Zon: the closed lines say of what, and in short', () => {
  const line = (s: SettingsPage, title: string): string => {
    const x = s
      .byId('tab-sun')
      .querySelectorAll('summary')
      .find(y => flat(y.textContent).startsWith(title))!;
    return flat(
      x
        .all()
        .filter(y => y.children.some(c => typeof c === 'string'))
        .filter(y => !y.closest('.sh-long'))
        .map(y => y.children.filter(c => typeof c === 'string').join(''))
        .join(' ')
    );
  };
  const sun = (level: 'simple' | 'full', over: object = {}): SettingsPage =>
    open('charges', 'sun', {
      level,
      change: api => {
        const r = api['GET /ems/shadow'] as { solar: object };
        Object.assign(r.solar, over);
      },
    });

  it('99 % of what: of the sun that was expected', () => {
    const { backtest } = (
      MOMENTS.charges.api['GET /ems/shadow'] as { solar: { backtest: object } }
    ).solar;
    const summary = { days: 1, predKwh: 10, measKwh: 9.9 };
    const over = { backtest: { ...backtest, summary } };
    const title = 'Hoe goed klopt de verwachting?';
    expect(line(sun('simple', over), title)).toBe(
      `${title} er kwam 99 % van de verwachte zon`
    );
    // And "1 dagen" is one day.
    expect(line(sun('full', over), title)).toBe(
      `${title} 1 dag: er kwam 99 % van de verwachte zon`
    );
  });

  it('too little sun to tell: that, not a sentence of 25 words', () => {
    const s = sun('simple');
    expect(line(s, 'Hoeveel van de verwachte zon kwam er?')).toMatch(
      /^Hoeveel van de verwachte zon kwam er\? nog te weinig zon \(\d+ van de 14 dagen\)$/
    );
    expect(line(s, 'Wat de app zelf bijstelt')).toMatch(
      /^Wat de app zelf bijstelt nog niets \(\d+ van de 10 dagen\)$/
    );
    // The whole sentence is what opens.
    expect(flat(s.byId('tab-sun').textContent)).toContain(
      'dagen met genoeg zon om te vergelijken'
    );
    expect(line(sun('full'), 'Wat de app zelf bijstelt')).toContain(
      'nog niet gebruikt, de app verzamelt eerst dagen'
    );
  });

  it('which bars are paler, and one temperature instead of the same twice', () => {
    const s = sun('simple');
    const sheet = flat(
      pieces(s.byId('tab-sun'))
        .map(x => x[1])
        .join(' | ')
    );
    expect(sheet).toContain('verwacht (vandaag en morgen fletser)');
    const all = flat(s.byId('tab-sun').textContent);
    expect(all).toContain('bewolkt6 °C');
    expect(all).toContain('6,0 °C');
    expect(all).not.toMatch(/6–6|6,0 – 6,0/);
    const temp = (tMin: number | null, tMax: number | null): unknown =>
      (s.page.dsTemp as (d: object) => string)({ tMin, tMax });
    expect([temp(2.4, 6.6), temp(5.6, 6.4), temp(null, 6)]).toEqual([
      '2–7 °C',
      '6 °C',
      '—',
    ]);
  });
});

describe('an explanation says nothing twice', () => {
  const s = open('charges', 'overview');
  const fold = (key: string): FakeEl =>
    s.byId('tab-overview').querySelector(`[data-why="overview:${key}"]`)!;

  it('how to read the chart: the line says it, no title says it again', () => {
    expect(flat(fold('day').querySelector('summary')!.textContent)).toContain(
      'zo lees je de grafiek'
    );
    const titles = fold('day')
      .querySelectorAll('.sh-flat-t')
      .map(x => flat(x.textContent));
    expect(titles).not.toContain('Hoe lees ik dit?');
  });

  it('the price and the weather: not once more in loose lines at the end', () => {
    const text = flat(fold('sun').textContent);
    expect(text).toContain('Stroomprijs nu: €');
    // "Stroomprijs nu: 80 van 96 kwartieren goedkoper", "Weer: morgen bewolkt".
    const leads = fold('sun')
      .querySelectorAll('.sh-lead')
      .map(x => flat(x.textContent));
    expect(leads).toEqual([]);
    const subs = s.byId('tab-overview').querySelectorAll('.ds-row .ds-sub');
    expect(subs.length).toBeGreaterThan(1);
    expect(subs.filter(inSight)).toEqual([]);
  });

  it('yesterday: a dot between the name and the words, also when it is open', () => {
    expect(readFileSync('settings/index.html', 'utf8')).toMatch(
      /\.ux4-fold > summary :is\(\.ux4-ft, \.sh-short\) \+ \.ux4-fv::before \{\s*content: ' · ';/
    );
  });
});

describe('small words that a beginner tripped over', () => {
  it('a sentence does not point at what is not in sight, nor say what may not be', () => {
    const all = (texts: typeof dutch): string => JSON.stringify(texts);
    // At the top of Stroomcontract, with the formula itself behind a line.
    expect(dutch.settings.calm.ph_right).toContain('de goede formule');
    // The two amounts of the report can be the same.
    expect(all(dutch)).not.toContain('Daarom is dit bedrag anders');
    expect(all(en as typeof dutch)).not.toContain('why this amount differs');
    // On the first screen the words of Sturing, not "zelfconsumptie".
    for (const [texts, title] of [
      [dutch, 'de accu alleen je huis volgt'],
      [en, 'the battery only follows your house'],
    ] as const) {
      expect(JSON.stringify(texts.settings)).toMatch(
        new RegExp(`"(Als|When) ${title}"`)
      );
      for (const k of ['plan_less', 'plan_more', 'plan_same'] as const)
        expect(texts.settings.calm[k], k).toMatch(new RegExp(`${title}$`));
    }
    // Of the battery it is that it is cheaper, not of the grid.
    const s = open('charges', 'prices');
    expect(flat(s.byId('pxStoreSum').parent!.textContent)).toMatch(
      /€ [\d,]+ per kWh, uit het net € [\d,]+: (goedkoper|duurder|even duur)/
    );
    // A button right under the advice: what a tap does, not how it is.
    expect(dutch.settings.devshow.adv_off_card).toContain('meer');
    expect(en.settings.devshow.adv_off_card).toContain('more');
  });

  it('with what it brought: that the purchase is not in it', () => {
    const s = open('charges', 'overview');
    const says = pieces(s.byId('ovCostCard')).map(x => x[1]);
    const at = says.findIndex(x => /€ [\d,]+ (goedkoper|duurder)/.test(x));
    expect(says.slice(at + 1)).toContain(
      'De aankoopprijs van de accu telt hier niet mee.'
    );
    // How it is reckoned stays one tap away.
    expect(says.join(' ')).not.toContain('Eén dag zegt weinig');
  });

  it('one source: "alleen accu", for "accu 100 %" read as a full battery', () => {
    const runs = (now: object): string => {
      const s = open('charges', 'overview', {
        change: api => {
          Object.assign(api['GET /ems/now'] as object, now);
        },
      });
      return flat(s.byId('ovRuns').textContent);
    };
    const alone = { pvAcW: 0, pvDcW: 0, p1W: 1, socketW: -985, houseW: 986 };
    expect(runs(alone)).toBe('Het huis draait nu op:985 Walleen accu · 985 W');
    expect(runs({ ...alone, p1W: 200, houseW: 1185 })).toMatch(
      /accu 83 % · 985 W ?net 17 % · 200 W$/
    );
  });

  it('Accu: what the app of the maker calls the two powers, and if in doubt 800 W', () => {
    const s = open('charges', 'settings', {
      settings: { planSettings: { dischargeW: 1100 } },
      change: api => {
        const v = api['GET /plan/settings'] as { values: object };
        v.values = { ...v.values, dischargeW: 1100 };
      },
    });
    const says = (id: string): string =>
      pieces(s.byId(`ps-${id}`).closest('.device')!)
        .map(x => x[1])
        .join(' | ');
    expect(says('chargeW')).toContain(
      'in de app van de fabrikant heet dit AC-laadvermogen.'
    );
    expect(says('dischargeW')).toContain(
      'in de app van de fabrikant heet dit On Grid Output.'
    );
    expect(says('dischargeW')).toContain(
      'alleen op een eigen groep, met bekabeling die het aankan. Weet je dat niet, laat dan 800 W staan.'
    );
  });

  it('Schaduw: who steers is said once, at the top', () => {
    const s = open('charges', 'overview', {
      change: api => {
        const r = api['GET /ems/shadow'] as {
          mode: string;
          status: { steer: { mode: string; live?: object } };
        };
        r.mode = 'shadow';
        r.status.steer = { ...r.status.steer, mode: 'shadow', live: {} };
      },
    });
    const says = pieces(s.byId('tab-overview'))
      .map(x => x[1])
      .join(' | ');
    expect(says).toContain('Dit plan wordt nu niet uitgevoerd. |');
    expect(says.match(/een andere app stuurt/g)).toHaveLength(1);
    expect(says).not.toMatch(/de app kijkt mee|· Schaduw/);
  });
});

describe('a closed line', () => {
  it.each(['simple', 'full'] as const)(
    'keeps an amount with its euro sign, a number with its unit (%s)',
    level => {
      // "Laatste 7 dagen: €" ended a line, "2,39 goedkoper" began the next.
      const seen: string[] = [];
      for (const when of Object.keys(MOMENTS) as When[])
        for (const sheet of ['prices', 'battery', 'sun', 'appliances']) {
          const s = open(when, sheet, { level });
          for (const x of s
            .byId(`tab-${sheet}`)
            .querySelectorAll('.sh-part > summary .sh-sum'))
            if (/€|\d/.test(x.textContent)) seen.push(x.textContent);
        }
      expect(seen.some(x => /€\u00a0\d/.test(x))).toBe(true);
      expect(
        seen.filter(x => /€ [+−-]?\d|\d (%|W|kWh|°C)(?!\w)/.test(x))
      ).toEqual([]);
    }
  );
});

describe('the reserve: what it is for', () => {
  const reserve = (sheet: string, pct: number): SettingsPage =>
    open('charges', sheet, {
      change: api => {
        const r = api['GET /ems/shadow'] as { quick: { reserve: object } };
        Object.assign(r.quick.reserve, { pct });
      },
    });

  it('Sturing: for the backup outlet, not for the whole house', () => {
    const s = reserve('schedule', 20);
    const says = s.byId('rsvCard').querySelector('.sh-short');
    expect(flat(says!.textContent)).toBe(
      'Zoveel bewaart de accu voor stroomuitval: voor wat op zijn noodstroomuitgang zit, bijvoorbeeld de koelkast.'
    );
  });

  it('Vandaag: only the number, for its name says the rest', () => {
    const says = (pct: number): string => {
      const s = reserve('overview', pct);
      const b = s.byId('ovQuickCard').querySelector('[data-quick="reserve"]')!;
      return flat(b.querySelectorAll('span').filter(inSight)[0]!.textContent);
    };
    expect(says(20)).toBe('Nu 20 %');
    expect(says(0)).toBe('Nu 0 %');
    // More than there is in it now: that is said in full.
    expect(says(30)).toBe('Ingesteld op 30 %. Nu zit er 27 % in.');
  });
});

describe('Meterkast: how it stands now, first', () => {
  const NOW = MOMENTS.charges.now;
  const group = (view: object, settings: object = {}) => ({
    change: (api: Record<string, unknown>) => {
      api['GET /group'] = {
        settings: {
          shared: true,
          amps: 16,
          plugs: ['wash'],
          intervene: true,
          ...settings,
        },
        chosen: true,
        view: {
          plugs: [
            { id: 'wash', name: 'Wasmachine', w: 2286, counts: true },
            { id: 'tv', name: 'TV', w: 60, counts: true },
          ],
          reading: {
            at: NOW,
            groupW: 3482,
            limitW: 3680,
            othersW: 2346,
            batteryW: 1094,
            missing: [],
          },
          cap: null,
          mayAct: true,
          whyNot: null,
          lastOver: null,
          out: null,
          ...view,
        },
      };
    },
  });
  const seen = (o: Opened): string[] => {
    const s = open('charges', 'fuse', o);
    return pieces(sheetOf(s, 'fuse')).map(x => x[1]);
  };

  // Part K: a shared group without a plug says that first.
  it('no plug ticked yet: the reading of now in short as well', () => {
    const all = seen(group({}, { plugs: [] }));
    expect(all).toContain('Nu 3.482 W op deze groep (95 %).');
    expect(all.indexOf('Nu 3.482 W op deze groep (95 %).')).toBeLessThan(3);
  });

  it('the reading and what the app does about it, with what asks so much', () => {
    const cap = { w: 1100, sinceMs: NOW - 60_000, failed: false };
    const [one, two] = seen(group({ cap }));
    expect(one).toBe('Nu 3.482 W op deze groep (95 %).');
    expect(two).toMatch(
      /^Wasmachine vraagt nu veel; daarom laadt de accu langzamer: hooguit 1\.100 W, sinds \d\d:\d\d\.$/
    );
    const [, none] = seen(group({ cap: { ...cap, w: 0 }, plugs: [] }));
    expect(none).toMatch(/^De groep is vol; daarom laadt de accu even niet/);
  });

  it('nothing the matter, or a group of its own: that is the first line', () => {
    expect(seen(group({}))[1]).toBe(
      'Niets te doen: de groep blijft onder de grens.'
    );
    expect(seen(group({}, { shared: false }))[0]).toBe(
      'Eigen groep: de app bewaakt deze groep niet.'
    );
  });

  // Every new user: "Eigen groep: …" stood bold above "Nog niet gekozen".
  it('nothing chosen yet: that is asked, and nothing is claimed above it', () => {
    const o: Opened = {
      ...group({}, { shared: false, plugs: [] }),
      settings: { emsGroup: null },
    };
    expect(seen(o).join(' ')).not.toContain('Eigen groep: de app');
    const sheet = sheetOf(open('charges', 'fuse', o), 'fuse');
    const line = sheet.querySelectorAll('summary').filter(inSight)[0]!;
    expect(flat(line.textContent)).toMatch(/^Nog niet gekozen: heeft de accu/);
  });

  it('what is wrong is never shortened away', () => {
    const failed = { w: 1100, sinceMs: NOW - 60_000, failed: true };
    expect(seen(group({ cap: failed })).join(' ')).toContain(
      'de accu bevestigde de opdracht niet'
    );
    const out = { atMs: NOW - 60_000, names: ['Wasmachine'] };
    expect(seen(group({ out })).join(' ')).toContain('Groep lijkt uitgevallen');
  });
});
