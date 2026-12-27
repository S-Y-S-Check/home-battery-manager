import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import type { TuneView } from '../../lib/ems/tune';
import {
  nl,
  openSettings,
  takeBack,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.5.6: settings by recalculation on tab Instellingen. A card above
 * the groups says in one sentence where the recalculation stands; under a
 * number stand the advice and, while the field differs from what is saved,
 * what that value would have meant yesterday and over the days worked out
 * (a lookup in the answer of GET /plan/settings, no call). A number the app
 * checks itself (offer 'tune') has no field until the recalculation offers
 * it or its stored value is not the default: the release gate of the core.
 */

const root = path.join(__dirname, '../..');
type Texts = Record<string, Record<string, string>>;
const locale = (lang: string): Texts =>
  (
    JSON.parse(
      readFileSync(path.join(root, `locales/${lang}.json`), 'utf8')
    ) as { settings: Texts }
  ).settings;

const NBSP = String.fromCharCode(160);
const NBH = String.fromCharCode(8209);
const plain = (s: string): string =>
  s.split(NBSP).join(' ').split(NBH).join('-');
const tn = (k: string): string => nl('settings.tune.' + k);

const value = (
  v: number,
  perDay: number,
  more: Partial<TuneView['settings'][number]['values'][number]> = {}
): TuneView['settings'][number]['values'][number] => ({
  value: v,
  perDay,
  sum: Math.round(perDay * 14 * 100) / 100,
  days: 14,
  wins: perDay < 0 ? 9 : 3,
  yesterday: perDay < 0 ? -0.04 : 0.02,
  switches: 5.1,
  chargedKwh: 1.4,
  nowSwitches: 6,
  nowChargedKwh: 2.6,
  ...more,
});

/** Fourteen nights: a higher minimum profit was clearly cheaper. */
function tune(over: Partial<TuneView> = {}): TuneView {
  return {
    days: 14,
    need: 14,
    from: '2026-12-05',
    to: '2026-12-18',
    redo: false,
    yardstick: { etaPct: 86, measured: true },
    settings: [
      {
        id: 'minProfitEur',
        current: 0.02,
        values: [
          value(0.01, 0.0143, { switches: 6.4, chargedKwh: 2.9 }),
          value(0.03, -0.0221, { sum: -0.31 }),
        ],
        days: 14,
        best: 0.03,
        gain: 0.022,
        wins: 9,
        why: 'better',
      },
      {
        id: 'switchEur',
        current: 0.01,
        values: [value(0.005, 0.004), value(0.02, -0.006)],
        days: 14,
        best: 0.02,
        gain: 0.006,
        wins: 8,
        why: 'small',
      },
      {
        id: 'eta',
        current: 91,
        values: [],
        days: 0,
        best: null,
        gain: 0,
        wins: 0,
        why: 'few',
      },
      {
        id: 'endValuePct',
        current: 90,
        values: [value(80, 0.01), value(100, -0.004)],
        days: 14,
        best: 100,
        gain: 0.004,
        wins: 8,
        why: 'small',
        offer: false,
      },
      {
        id: 'minDayEur',
        current: 0,
        values: [value(0.05, 0.003), value(0.1, 0.012)],
        days: 14,
        best: null,
        gain: 0,
        wins: 0,
        why: 'best',
        offer: false,
      },
    ],
    ...over,
  };
}
/** The same nights, with other fields for one number. */
function tuneWith(
  id: string,
  over: Partial<TuneView['settings'][number]>
): TuneView {
  const t = tune();
  return {
    ...t,
    settings: t.settings.map(s => (s.id === id ? { ...s, ...over } : s)),
  };
}
/** The numbers as they stand before a night is finished. */
function counting(days: number, over: Partial<TuneView> = {}): TuneView {
  const t = tune();
  return {
    ...t,
    days,
    from: days > 0 ? '2026-12-16' : null,
    to: days > 0 ? '2026-12-18' : null,
    settings: t.settings.map(s => ({
      ...s,
      values: days > 0 ? s.values.map(v => ({ ...v, days })) : [],
      days: days > 0 && s.values.length ? days : 0,
      best: null,
      gain: 0,
      wins: 0,
      why: 'few' as const,
    })),
    ...over,
  };
}

function openTab(
  view: TuneView | null | undefined,
  saved?: Record<string, unknown>,
  lang?: Texts
): SettingsPage {
  const s = openSettings();
  if (lang) {
    (s.homey as { __: (key: string) => string }).__ = key => {
      const v = key
        .split('.')
        .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], {
          settings: lang,
        });
      return typeof v === 'string' ? v : nl(key);
    };
  }
  if (saved) s.settings.planSettings = saved;
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(s.settings.planSettings),
    device: { minSocPct: 10, maxSocPct: 100 },
    solarAdvice: null,
    cold: null,
    // An answer of 0.5.5 has no `tune` at all.
    ...(view === undefined ? {} : { tune: view }),
  });
  s.page.showTab(s.homey, 'settings');
  return s;
}
const input = (s: SettingsPage): void =>
  (s.byId('psGroups') as unknown as { oninput: () => void }).oninput();
const type = (s: SettingsPage, id: string, v: string): void => {
  const field = s.byId(id);
  field.value = v;
  field.fire('input');
  input(s);
};
const has = (s: SettingsPage, id: string): boolean =>
  s.page.document.getElementById(id) !== null;
const verdict = (s: SettingsPage): string =>
  plain(s.byId('psTuneVerdict').textContent);
/** A press on the button with this text (spaces as typed). */
const tap = (x: FakeEl, text: string): void => {
  const b = x
    .querySelectorAll('button')
    .find(c => plain(c.textContent) === plain(text));
  if (!b) throw new Error(`no button "${text}": ${x.buttons().join()}`);
  b.fire('click');
};
const lines = (x: FakeEl): string[] =>
  x.children
    .filter((c): c is FakeEl => typeof c !== 'string' && c.tag === 'div')
    .map(c => plain(c.textContent));

describe('Instellen, Accu: the card of the recalculation', () => {
  it('with an advice: one sentence with one number, the rest folded', () => {
    const s = openTab(tune());
    const card = s.byId('psTune');
    // Above the groups, under "Fijnafstelling".
    const kids = s.byId('psGroups').children as FakeEl[];
    expect(kids.indexOf(card)).toBeLessThan(
      kids.indexOf(s.byId('psFold-limits'))
    );
    expect(verdict(s)).toBe(
      'Advies: zet Minimale winst per kWh uit het net op € 0,03.'
    );
    const more = s.byId('psTuneMore');
    expect(more.open).toBe(false);
    expect(more.querySelector('summary')!.textContent).toBe(
      'Per getal en uitleg'
    );
    // Final review 0.5.6 (page-6): a closed fold as the groups below it,
    // with the advice in the line you tap; inside it the sentence and the
    // line for the rest; no table.
    expect(card.tag).toBe('details');
    expect(card.className).toBe('ux3-fold tn-card');
    expect(card.open).toBe(false);
    expect(plain(card.querySelector('summary')!.textContent)).toBe(
      'Terugrekenen · advies: zet Minimale winst per kWh uit het net op € 0,03'
    );
    expect(card.children.map(c => (typeof c === 'string' ? c : c.tag))).toEqual(
      ['summary', 'div', 'details']
    );
    const text = plain(more.textContent);
    expect(text).toContain('Nagerekend: 14 dagen (za 05-12 t/m vr 18-12).');
    expect(text).toContain('zet op € 0,03');
    expect(text).toContain('laten staan op € 0,01');
    expect(text).toContain(
      'De app rekent hier met het rendement dat hij zelf heeft gemeten (86 %)'
    );
    expect(text).toContain('Het is dus een berekening, geen meting.');
    // The efficiency was not worked out: no row for it.
    expect(text).not.toContain('Rendement laden en ontladen');
  });

  it('"Naar dit getal" opens the group of that number', () => {
    const s = openTab(tune());
    expect(s.byId('psFold-plan').open).toBe(false);
    tap(s.byId('psTuneMore'), 'Naar dit getal');
    expect(s.byId('psFold-plan').open).toBe(true);
    expect(s.byId('psFold-eff').open).toBe(false);
  });

  it('the line of the closed fold says the state in a few words', () => {
    const sum = (s: SettingsPage): string =>
      plain(s.byId('psTune').querySelector('summary')!.textContent);
    // Right after the update: one line, not a card of five.
    for (const view of [null, undefined, counting(0)]) {
      const s = openTab(view);
      expect(s.byId('psTune').open).toBe(false);
      expect(sum(s)).toBe('Terugrekenen · nog geen uitkomst');
    }
    expect(sum(openTab(counting(3)))).toBe(
      'Terugrekenen · 3 van de 14 nachten nagerekend'
    );
    expect(
      sum(openTab(tuneWith('minProfitEur', { why: 'small', gain: 0.004 })))
    ).toBe('Terugrekenen · je getallen staan goed');
    // Every sentence of the verdict has its short form, in both languages.
    const short = openTab(null).page.TUNE_SUM as Record<string, string>;
    const NL = locale('nl').tune!;
    const EN = locale('en').tune!;
    expect(Object.keys(short).sort()).toEqual(
      [
        'redo',
        'state_none',
        'state_off',
        'v_better',
        'v_better1',
        'v_count',
        'v_good',
        'v_part',
      ].sort()
    );
    const holes = (t: string): string[] => (t.match(/\{\w+\}/g) ?? []).sort();
    for (const lang of [NL, EN]) {
      for (const [long, key] of Object.entries(short)) {
        expect(typeof lang[key]).toBe('string');
        // The short form asks for nothing the sentence does not have.
        for (const h of holes(lang[key]!)) {
          expect(holes(lang[long]!)).toContain(h);
        }
      }
    }
    expect(holes(EN.sum_count!)).toEqual(holes(NL.sum_count!));
  });

  it('nothing to change: says so in one sentence', () => {
    const s = openTab(tuneWith('minProfitEur', { why: 'small', gain: 0.004 }));
    expect(verdict(s)).toBe(
      'Je getallen staan goed: over de laatste 14 dagen was geen andere waarde duidelijk voordeliger.'
    );
  });

  it('still counting: n of 14 nights, and no advice under the numbers yet', () => {
    const s = openTab(counting(3));
    expect(verdict(s)).toBe('De app telt nog: 3 van de 14 nachten nagerekend.');
    expect(plain(s.byId('psTuneMore').textContent)).toContain(
      'Nagerekend: 3 dagen (wo 16-12 t/m vr 18-12). Een advies komt er na 14 dagen.'
    );
    expect(plain(s.byId('psTune-minProfitEur').textContent)).toContain(
      'Advies: nog niet. Nagerekend zijn 3 van de 14 dagen.'
    );
    expect(has(s, 'psTuneFill-minProfitEur')).toBe(false);
    // The example works from the first night.
    type(s, 'ps-minProfitEur', '0.03');
    expect(lines(s.byId('psTuneEx-minProfitEur'))[1]).toMatch(
      /^Over de laatste 3 dagen samen: /
    );
  });

  it('no data yet: one calm line, nothing under the numbers', () => {
    const s = openTab(counting(0));
    expect(verdict(s)).toBe(tn('state_none'));
    expect(verdict(s)).toContain('morgenochtend');
    expect(has(s, 'psTune-minProfitEur')).toBe(false);
    expect(has(s, 'psTune-switchEur')).toBe(false);
    expect(s.byId('psTune').querySelectorAll('table')).toHaveLength(0);
  });

  it('counting started again: says why', () => {
    const s = openTab(counting(0, { redo: true }));
    expect(verdict(s)).toBe(
      'De app telt opnieuw, omdat je een instelling hebt gewijzigd. De eerste uitkomst staat er morgenochtend.'
    );
  });

  it('off (no plan yet) and an answer of 0.5.5 without the field: one line, no error', () => {
    for (const view of [null, undefined]) {
      const s = openTab(view);
      expect(verdict(s)).toBe(tn('state_off'));
      expect(has(s, 'psTune-minProfitEur')).toBe(false);
      // Only the explanation is behind the fold.
      expect(plain(s.byId('psTuneMore').textContent)).toContain(
        'Elke nacht plant de app de dag van gisteren opnieuw'
      );
      expect(s.byId('psTuneMore').querySelectorAll('.strat-row')).toHaveLength(
        0
      );
      expect(s.byId('psStatus').textContent).toBe('');
      // Typing still works without a view.
      type(s, 'ps-minProfitEur', '0.03');
      expect(s.byId('ps-minProfitEur').value).toBe('0.03');
    }
  });

  it('a number taken over: the others count again, and the card says so', () => {
    const t = tune();
    const s = openTab({
      ...t,
      settings: t.settings.map(x =>
        x.id === 'minProfitEur'
          ? { ...x, why: 'best' as const, best: null, gain: 0 }
          : {
              ...x,
              values: [],
              days: 0,
              best: null,
              gain: 0,
              why: 'few' as const,
            }
      ),
    });
    expect(verdict(s)).toBe(tn('v_part'));
  });
});

describe('Instellen, Accu: the advice under a number', () => {
  it('first sentence in sight, the numbers behind "Meer uitleg"', () => {
    const s = openTab(tune());
    const under = s.byId('psTune-minProfitEur');
    const help = under.children[0] as FakeEl;
    expect(plain((help.children[0] as FakeEl).textContent)).toBe(
      'Advies: zet dit op € 0,03.'
    );
    const more = help.querySelector('details')!;
    expect(more.open).toBe(false);
    expect(plain(more.textContent)).toContain(
      'Dat had over de laatste 14 dagen gemiddeld € 0,02 per dag gescheeld; op 9 dagen was het goedkoper.'
    );
    // A small difference: leave it, and no button.
    const sw = s.byId('psTune-switchEur');
    expect(plain(sw.textContent)).toContain(
      'Advies: laat dit op € 0,01 staan.'
    );
    expect(has(s, 'psTuneFill-switchEur')).toBe(false);
    // The efficiency was not worked out: nothing under it.
    expect(has(s, 'psTune-eta')).toBe(false);
  });

  it('every value worked out in a closed fold; a tap fills the field', () => {
    const s = openTab(tune());
    const det = s
      .byId('psTune-minProfitEur')
      .querySelectorAll('details')
      .find(
        d => d.querySelector('summary')!.textContent === tn('table_title')
      )!;
    expect(det.open).toBe(false);
    const rows = det
      .querySelectorAll('tr')
      .map(r => r.children.map(c => plain((c as FakeEl).textContent)));
    expect(rows).toEqual([
      ['Waarde', 'Per dag ten opzichte van nu', 'Wissels per dag'],
      ['€ 0,01', '€ 0,01 duurder', '6,4'],
      ['€ 0,02 (nu)', '—', '6,0'],
      ['€ 0,03', '€ 0,02 goedkoper', '5,1'],
    ]);
    tap(det, '€ 0,01');
    expect(s.byId('ps-minProfitEur').value).toBe('0,01');
  });

  it('just saved, the view is of the plan run before: no advice against the old value', () => {
    const s = openTab(tune(), { minProfitEur: 0.03 });
    const under = s.byId('psTune-minProfitEur');
    expect(plain(under.textContent)).toBe(tn('adv_stale'));
    expect(has(s, 'psTuneEx-minProfitEur')).toBe(false);
    expect(verdict(s)).not.toContain('Advies: zet');
  });

  it('the efficiency: advice and example on both fields', () => {
    const s = openTab(
      tuneWith('eta', {
        values: [value(86, -0.03)],
        days: 14,
        best: 86,
        gain: 0.03,
        wins: 11,
        why: 'better',
      })
    );
    // With the minimum profit that makes two: then the card counts them.
    expect(verdict(s)).toBe('Advies: 2 getallen kunnen beter.');
    const card = s.byId('ps-etaCPct').closest('.device')!;
    expect(card.contains(s.byId('psTune-eta'))).toBe(true);
    tap(s.byId('psTune-eta'), 'Vul 86 % in');
    input(s);
    expect(s.byId('ps-etaCPct').value).toBe('86');
    expect(s.byId('ps-etaDPct').value).toBe('86');
    expect(lines(s.byId('psTuneEx-eta'))[0]).toBe(
      'Nagerekend: met 86 % had je gisteren € 0,04 minder betaald.'
    );
    // Two different numbers were not worked out together.
    type(s, 'ps-etaDPct', '90');
    expect(s.byId('psTuneEx-eta').hidden).toBe(true);
  });
});

describe('Instellen, Accu: the example before saving', () => {
  // 0.7.0: a tap on the advice chooses it; what it would have meant stays in
  // sight for a while, with "Terug" at the bottom.
  it('chosen from the advice: yesterday and the days together, and saved', () => {
    const s = openTab(tune());
    const ex = s.byId('psTuneEx-minProfitEur');
    expect(ex.hidden).toBe(true);
    tap(s.byId('psTune-minProfitEur'), 'Vul € 0,03 in');
    input(s);
    expect(s.byId('ps-minProfitEur').value).toBe('0,03');
    expect(ex.hidden).toBe(false);
    expect(lines(ex)).toEqual([
      'Nagerekend: met € 0,03 had je gisteren € 0,04 minder betaald.',
      'Over de laatste 14 dagen samen: € 0,31 minder, op 9 van de 14 dagen goedkoper.',
    ]);
    const more = ex.querySelector('details')!;
    expect(more.open).toBe(false);
    expect(lines(more)).toEqual([
      'Het plan had per dag ± 1,2 kWh minder in de accu geladen.',
      'De accu had ± 5,1 keer per dag gewisseld; nu ± 6,0 keer.',
    ]);
    // The button has done its work; only the choice went to the app.
    expect(s.byId('psTuneFill-minProfitEur').hidden).toBe(true);
    expect(s.asked.at(-1)).toBe('POST /page/change');
    expect(s.settings.planSettings).toEqual({ minProfitEur: 0.03 });
    takeBack(s);
    expect(s.settings.planSettings).toBeUndefined();
    expect(ex.hidden).toBe(true);
    expect(s.byId('psTuneFill-minProfitEur').hidden).toBe(false);
  });

  it('follows the field: dearer, not worked out, back to what is saved', () => {
    const s = openTab(tune());
    const ex = s.byId('psTuneEx-minProfitEur');
    type(s, 'ps-minProfitEur', '0.01');
    expect(lines(ex).slice(0, 2)).toEqual([
      'Nagerekend: met € 0,01 had je gisteren € 0,02 meer betaald.',
      'Over de laatste 14 dagen samen: € 0,20 meer.',
    ]);
    expect(s.byId('psTuneFill-minProfitEur').hidden).toBe(false);
    // A value that was not worked out: which ones were, as buttons.
    type(s, 'ps-minProfitEur', '0.045');
    expect(lines(ex)[0]).toBe(
      'Voor € 0,045 is er geen voorbeeld: die waarde is niet nagerekend. Tik op een waarde die wel is nagerekend:'
    );
    expect(ex.buttons().map(plain)).toEqual(['€ 0,01', '€ 0,03']);
    tap(ex, ex.buttons()[1]!);
    input(s);
    expect(s.byId('ps-minProfitEur').value).toBe('0,03');
    expect(lines(ex)[0]).toContain('€ 0,04 minder betaald');
    // Back at what is saved, and an empty field: no example.
    type(s, 'ps-minProfitEur', '0.02');
    expect(ex.hidden).toBe(true);
    expect(ex.textContent).toBe('');
    type(s, 'ps-minProfitEur', '');
    expect(ex.hidden).toBe(true);
  });

  it('less than a cent, and between midnight and the night run no "yesterday"', () => {
    const s = openTab(
      tuneWith('switchEur', {
        values: [
          value(0.005, 0.004, { yesterday: null }),
          value(0.02, -0.006, { yesterday: 0.001, sum: -0.08 }),
        ],
      })
    );
    const ex = s.byId('psTuneEx-switchEur');
    type(s, 'ps-switchEur', '0.005');
    expect(lines(ex)[0]).toBe(
      'Over de laatste 14 dagen samen: minder dan een cent per dag verschil.'
    );
    type(s, 'ps-switchEur', '0.02');
    expect(lines(ex).slice(0, 2)).toEqual([
      'Nagerekend: met € 0,02 had je gisteren hetzelfde betaald (minder dan een cent verschil).',
      'Over de laatste 14 dagen samen: € 0,08 minder, op 9 van de 14 dagen goedkoper.',
    ]);
  });

  it('typed: the example is there before the field is left, and nothing is asked', () => {
    const s = openTab(tune(), { ownW: 33 });
    const questions: string[] = [];
    (
      s.homey as {
        confirm: (
          text: string,
          icon: string,
          done: (e: null, yes: boolean) => void
        ) => void;
      }
    ).confirm = (text, _icon, done) => {
      questions.push(text);
      done(null, true);
    };
    const field = s.byId('ps-minProfitEur');
    field.value = '0,03';
    field.fire('input');
    input(s);
    expect(s.byId('psTuneEx-minProfitEur').hidden).toBe(false);
    expect(s.settings.planSettings).toEqual({ ownW: 33 });
    field.fire('change');
    expect(s.settings.planSettings).toEqual({ ownW: 33, minProfitEur: 0.03 });
    // No limit of the battery changed: nothing to confirm.
    expect(questions).toEqual([]);
  });
});

describe('a number the app checks itself has no field until it matters', () => {
  it('hidden by default, also with a stored setting of 0.5.5; saving stores nothing for it', () => {
    for (const view of [tune(), counting(0), null, undefined]) {
      const s = openTab(view, { minProfitEur: 0.03, reservePct: 20 });
      expect(has(s, 'ps-endValuePct')).toBe(false);
      expect(plain(s.byId('psFold-plan').textContent)).not.toContain(
        'Waarde van de restlading'
      );
      // Every other field of the plan is there.
      for (const d of SETTING_DEFS) {
        if (d.group === 'tariff' || d.offer === 'tune') continue;
        // 0.6.9: the reserve is on tab Sturing; what is stored stays.
        if (d.id === 'reservePct') continue;
        expect(has(s, 'ps-' + d.id), d.id).toBe(true);
      }
      typeIn(s.byId('ps-ownW'), '33');
      expect(s.settings.planSettings).toEqual({
        minProfitEur: 0.03,
        reservePct: 20,
        ownW: 33,
      });
    }
  });

  it('every def with offer "tune" follows the rule', () => {
    const offered = SETTING_DEFS.filter(d => d.offer === 'tune').map(d => d.id);
    expect(offered).toEqual(['endValuePct']);
  });

  it('offered by the recalculation: a field in group Plan, with its advice', () => {
    const s = openTab(
      tuneWith('endValuePct', {
        why: 'better',
        best: 100,
        gain: 0.031,
        wins: 10,
        offer: true,
      })
    );
    expect(has(s, 'ps-endValuePct')).toBe(true);
    expect(s.byId('psFold-plan').contains(s.byId('ps-endValuePct'))).toBe(true);
    expect(plain(s.byId('psTune-endValuePct').textContent)).toContain(
      'Advies: zet dit op 100 %.'
    );
    tap(s.byId('psTune-endValuePct'), 'Vul 100 % in');
    expect(s.settings.planSettings).toEqual({ endValuePct: 100 });
  });

  it('a stored value that is not the default: shown, and kept on save', () => {
    const s = openTab(tune(), { endValuePct: 80 });
    expect(s.byId('ps-endValuePct').value).toBe('80');
    typeIn(s.byId('ps-ownW'), '33');
    expect(s.settings.planSettings).toEqual({ endValuePct: 80, ownW: 33 });
    // Also without any view (the app just started).
    const cold = openTab(null, { endValuePct: 80 });
    expect(cold.byId('ps-endValuePct').value).toBe('80');
  });

  it('the fold "Twee getallen die de app zelf nagaat" says where they stand', () => {
    const s = openTab(tune());
    const more = s.byId('psTuneMore');
    const extra = more
      .querySelectorAll('details')
      .find(
        d => d.querySelector('summary')!.textContent === tn('extra_title')
      )!;
    expect(extra.open).toBe(false);
    const p = extra.querySelectorAll('.tn-line').map(x => plain(x.textContent));
    expect(p).toEqual([
      plain(tn('end_what')),
      'Nagerekend over 14 dagen met 80 %, 90 %, 100 %: geen waarde scheelde duidelijk (minder dan 2 cent per dag, of het kan toeval zijn). Daarom staat dit getal niet bij de instellingen.',
      plain(tn('min_what')),
      'Nagerekend over 14 dagen met € 0,00, € 0,05, € 0,10: geen waarde scheelde duidelijk (minder dan 2 cent per dag, of het kan toeval zijn). De app heeft hier daarom geen instelling voor.',
    ]);
    const few = openTab(counting(3));
    expect(plain(few.byId('psTuneMore').textContent)).toContain(
      'Nog niet te zeggen: 3 van de 14 dagen nagerekend.'
    );
    const offer = openTab(
      tuneWith('endValuePct', {
        why: 'better',
        best: 100,
        gain: 0.031,
        offer: true,
      })
    );
    expect(plain(offer.byId('psTuneMore').textContent)).toContain(
      'Met 100 % was je over de laatste 14 dagen gemiddeld € 0,03 per dag goedkoper uit. Daarom staat dit getal nu bij de instellingen, in de groep Plan.'
    );
  });
});

describe('the texts of the recalculation', () => {
  it('every key in both languages, with the same blanks', () => {
    const a = locale('nl').tune!;
    const b = locale('en').tune!;
    expect(Object.keys(b).sort()).toEqual(Object.keys(a).sort());
    const blanks = (t: string): string[] =>
      [...t.matchAll(/\{(\w+)\}/g)].map(m => m[1]!).sort();
    for (const k of Object.keys(a)) {
      expect(a[k]!.length, k).toBeGreaterThan(0);
      expect(b[k]!.length, k).toBeGreaterThan(0);
      expect(blanks(b[k]!), k).toEqual(blanks(a[k]!));
      // An assumption is never called a measurement, and no code names.
      expect(a[k]!, k).not.toMatch(/tune|offer|yardstick|candidate/i);
    }
    // The examples are worked out, never "measured".
    for (const k of Object.keys(a).filter(x => x.startsWith('ex_'))) {
      expect(a[k]!, k).not.toMatch(/gemeten/);
    }
  });

  it('the card and the example in English', () => {
    const s = openTab(tune(), undefined, locale('en'));
    expect(verdict(s)).toBe(
      'Advice: set Minimum profit per kWh from the grid to € 0,03.'
    );
    tap(s.byId('psTune-minProfitEur'), 'Fill in € 0,03');
    input(s);
    expect(lines(s.byId('psTuneEx-minProfitEur')).slice(0, 2)).toEqual([
      'Worked out: with € 0,03 you would have paid € 0,04 less yesterday.',
      'Over the last 14 days together: € 0,31 less, cheaper on 9 of the 14 days.',
    ]);
    expect(plain(s.byId('psTune').textContent)).not.toMatch(/\{\w+\}/);
  });

  it('no blank is left open in any state', () => {
    for (const view of [tune(), counting(3), counting(0), null]) {
      const s = openTab(view);
      for (const id of ['ps-minProfitEur', 'ps-switchEur']) {
        type(s, id, '0.03');
      }
      expect(plain(s.byId('psGroups').textContent)).not.toMatch(/\{\w+\}/);
      expect(plain(s.byId('psGroups').textContent)).not.toMatch(
        /undefined|NaN|null/
      );
    }
  });
});

describe('the style of the page', () => {
  // Found while building this card: a dark-mode block was left open in the
  // merge, so every rule after it (and the new ones) only worked in the dark.
  it('every block in the style sheet is closed', () => {
    const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
    const css = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
    const count = (c: string): number => css.split(c).length - 1;
    expect(count('{')).toBe(count('}'));
    // The rules of this card stand outside any block.
    const at = css.indexOf('\n      .tn-head {');
    expect(at).toBeGreaterThan(0);
    const before = css.slice(0, at);
    expect(before.split('{').length).toBe(before.split('}').length);
  });
});
