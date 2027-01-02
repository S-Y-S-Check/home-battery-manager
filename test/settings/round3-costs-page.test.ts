import { describe, expect, it } from 'vitest';
import { readFileSync } from 'node:fs';
import { recentCost, type CostDay } from '../../lib/ems/cost-periods';
import {
  FEED_IN_CHECKED,
  FEED_IN_PRESETS,
  feedInUse,
  readFeedIn,
} from '../../lib/ems/feed-in';
import { interlock } from '../../lib/ems/steer';
import { listPeriods } from '../../lib/report/period';
import {
  choose,
  FakeEl,
  nl,
  openSettings,
  said,
  takeBack,
  typeIn,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, round 3 of the review, part costs: a comparison is over the same days
 * on every line, a sum says over how many of the days it is, and nothing reads
 * as if the purchase of the battery is paid back.
 */

const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const fix = (v: number, d = 2): string => v.toFixed(d).replace('.', ',');
const eur = (v: number): string => `€ ${fix(v)}`;

/** Newest first, 14-12 down to 05-12; the 13th is not whole. */
const DAYS: CostDay[] = [14, 13, 12, 11, 10, 9, 8, 7, 6, 5].map((d, i) => ({
  date: `2026-12-${String(d).padStart(2, '0')}`,
  quarters: d === 13 ? 80 : 96,
  planned: d === 13 ? 80 : 96,
  prices: 'Homey Energie',
  houseKwh: 9 + (i % 4),
  meanPrice: 0.3 + (i % 3) / 50,
  measured: { net: 3.5 + i / 10 },
  actual: { net: 3.4 + i / 10 },
  app: { net: 3.3 + (i % 2) / 5 },
  self: { net: 3.6 + i / 20 },
  none: { cost: 3.2 + (i % 5) / 10 },
  split: { standby: 0.3, loss: 0.2, shift: 0.2, sun: 0 },
}));
const without = (...days: number[]): CostDay[] =>
  DAYS.map(d =>
    days.includes(Number(d.date.slice(8))) ? { ...d, measured: null } : d
  );
const answer = (days: CostDay[] = DAYS, over: object = {}) => ({
  status: { steer: { mode: 'live' } },
  mode: 'live',
  report: {
    evaluation: days,
    periods: [],
    recent: { d7: recentCost(days, 7), d14: recentCost(days, 14) },
    ...over,
  },
});
const draw = (days: CostDay[], set: Record<string, unknown> = {}) => {
  const s = openSettings();
  Object.assign(s.page, set);
  s.page.renderCosts(s.homey, answer(days));
  return s;
};
/** Whether the mark in it is the filled one; null without a mark. */
const marked = (x: FakeEl): boolean | null => {
  const m = x.querySelectorAll('svg').map(v => String(v.attrs.class));
  const own = m.find(c => /^day-mark/.test(c));
  return own === undefined ? null : own === 'day-mark on';
};
const sum = (list: CostDay[], f: (d: CostDay) => number): number =>
  list.reduce((s, d) => s + f(d), 0);

describe('a sum compares over the same days, on every line', () => {
  /** The rows of the table with the sums, as [name, ...amounts]. */
  const sums = (days: CostDay[], costView = 'eur'): string[][] => {
    const s = draw(days, { costView });
    const box =
      costView === 'eur'
        ? s.byId('costs').querySelector('table')!
        : s.byId('pxCostDays').querySelector('table')!;
    return box
      .querySelectorAll('tr')
      .map(r => r.children.map(c => read((c as FakeEl).textContent)))
      .filter(r => /Samen|met een meting/.test(r[0]!));
  };
  const whole = DAYS.filter(d => d.quarters === 96);
  const amount = (text: string): number =>
    Number(/-?\d+,\d+/.exec(text)![0].replace(',', '.'));

  it('one day has no reading: the days with one, and all full days', () => {
    const rows = sums(without(10));
    const me = whole.filter(d => !d.date.endsWith('10'));
    expect(rows.map(r => r[0])).toEqual([
      'Samen, 8 dagen met een meting',
      'Samen, alle 9 volle dagen',
    ]);
    // Measured, the steering of then, the app, self-consumption, no battery.
    const want = (list: CostDay[]) =>
      [
        (d: CostDay) => d.actual!.net,
        (d: CostDay) => d.app.net,
        (d: CostDay) => d.self.net,
        (d: CostDay) => d.none.cost,
      ].map(f => eur(sum(list, f)));
    const plain = (r: string[]) => r.map(x => /€ \d+,\d\d/.exec(x)?.[0]);
    expect(plain(rows[0]!).slice(1, 6)).toEqual([
      eur(sum(me, d => d.measured!.net)),
      ...want(me),
    ]);
    // No amount of the meter beside sums of more days.
    expect(rows[1]![1]).toBe('—');
    expect(plain(rows[1]!).slice(2, 6)).toEqual(want(whole));
  });

  it('the word beside an amount is that of the amounts on its own line', () => {
    for (const costView of ['eur', 'kwh'])
      for (const gone of [[], [10], [12, 9, 8], [14, 12, 11, 10, 9, 8, 7]]) {
        const rows = sums(without(...gone), costView);
        expect(rows.length).toBe(gone.length ? 2 : 1);
        for (const r of rows) {
          const none = amount(r[costView === 'eur' ? 5 : 4]!);
          for (const i of costView === 'eur' ? [1, 3] : [1, 2]) {
            const word = /duurder|goedkoper/.exec(r[i]!)?.[0];
            if (!word) continue;
            expect(amount(r[i]!) > none, r.join(' | ')).toBe(
              word === 'duurder'
            );
          }
        }
      }
  });

  it('per kWh: the use of those very days under it', () => {
    const rows = sums(without(10), 'kwh');
    const me = whole.filter(d => !d.date.endsWith('10'));
    const per = (list: CostDay[], f: (d: CostDay) => number): string =>
      fix(sum(list, f) / sum(list, d => d.houseKwh!), 3);
    expect(rows[0]![1]).toBe(`${per(me, d => d.measured!.net)} duurder`);
    expect(rows[0]![4]).toBe(per(me, d => d.none.cost));
    expect(rows[1]![1]).toBe('—');
    expect(rows[1]![4]).toBe(per(whole, d => d.none.cost));
  });

  it('every day measured, or none: one line, as before', () => {
    expect(sums(DAYS).map(r => r[0])).toEqual(['Samen (9)']);
    const none = sums(DAYS.map(d => ({ ...d, measured: null })));
    expect(none.map(r => r[0])).toEqual(['Samen (9)']);
    expect(none[0]![1]).toBe('—');
    expect(sums(without(14, 12, 11, 10, 9, 8, 7, 6)).map(r => r[0])).toEqual([
      'De dag met een meting',
      'Samen, alle 9 volle dagen',
    ]);
  });

  it('the days before: how many of them were measured at all', () => {
    const text = nl('settings.prices.ruler_past_sum');
    expect(text).toContain('{low} ({low_me} gemeten)');
    expect(text).toContain('{high} ({high_me} gemeten)');
  });
});

describe('over how many of the days a sum is, in the sentence itself', () => {
  const head = (days: CostDay[]): string =>
    read(draw(days).byId('pxCostHead').textContent);

  // 0.7.2: how many at the end: "3 van de afgelopen 7 dagen: samen € … duurder"
  // read as dearer on three days.
  it('"3 dagen geteld", never seven days when three count', () => {
    const three = without(12, 11, 10);
    expect(recentCost(three, 7)!.days).toBe(3);
    expect(head(three)).toMatch(
      /^Laatste 7 dagen: € \d.* zonder accu \(€ [\d,]+ per dag; 3 dagen geteld\)\./
    );
    // Too early to say: over how many it is, first.
    expect(head(without(12, 11, 10, 9))).toMatch(
      /^Nog te vroeg: 2 van de 3 volle dagen geteld\. Laatste 7 dagen: € [^;]*\(€ [\d,]+ per dag\)\./
    );
    const all = DAYS.map(d => ({ ...d, quarters: 96, planned: 96 }));
    expect(head(all)).toMatch(
      /^Laatste 7 dagen: € [^;]*\(€ [\d,]+ per dag\)\./
    );
  });

  it('a mark for each of the 7 or 14 days, and why one does not count', () => {
    for (const span of [7, 14] as const) {
      const days = without(10);
      const rc = recentCost(days, span)!;
      const strip = openSettings().page.dayStrip({ __: nl }, rc) as FakeEl;
      const cells = strip.querySelectorAll('.day-cell');
      expect(cells).toHaveLength(span);
      const on = cells.filter(marked);
      expect(on).toHaveLength(rc.days);
      expect(on.map(c => read(c.textContent)).at(-1)).toBe('ma14');
      const said = read(strip.attrs['aria-label']!).split('; ');
      expect(said).toHaveLength(span);
      expect(said).toContain('ma 14-12 telt mee');
      expect(said).toContain(
        'zo 13-12 telt niet mee: 80 van de 96 kwartieren gemeten'
      );
      expect(said).toContain(
        'do 10-12 telt niet mee: geen laadstand van de accu gemeten'
      );
    }
    // All of them count: nothing to tell apart.
    const all = DAYS.map(d => ({ ...d, quarters: 96, planned: 96 }));
    expect(
      openSettings().page.dayStrip({ __: nl }, recentCost(all, 7))
    ).toBeNull();
  });

  it('the rows per day mark the same days as the sums count', () => {
    const days = without(10);
    const box = draw(days).byId('costs');
    const rows = box
      .querySelectorAll('.dr-row')
      .filter(r => marked(r) !== null);
    expect(rows).toHaveLength(days.length);
    const on = rows
      .filter(marked)
      .map(r => read(r.querySelector('b')!.textContent));
    const rc = recentCost(days, 14)!;
    expect(on).toHaveLength(rc.days);
    expect(on).not.toContain('do 10-12');
    expect(on.join()).not.toContain('zo 13-12');
    expect(read(box.textContent)).toContain(nl('settings.sums.mark_out'));
  });
});

describe('nothing reads as if the purchase of the battery is paid back', () => {
  it('no text says that the battery earns itself back', () => {
    for (const [lang, wrong] of [
      ['nl', /accu verdient zich|verdient zich terug/i],
      ['en', /earns itself back|pays (for )?itself/i],
    ] as const) {
      const all = readFileSync(`locales/${lang}.json`, 'utf8');
      expect(all.split('\n').filter(l => wrong.test(l))).toEqual([]);
    }
    expect(nl('settings.prices.ruler_ov_2')).toMatch(
      /^\{day\} levert de accu geld op/
    );
  });

  const card = (pick: number) => {
    const s = openSettings();
    s.page.ovCost = pick;
    return { s, box: s.page.costCard(s.homey, answer()) as FakeEl };
  };
  const NOT_IN_IT = 'De aankoopprijs van de accu telt hier niet mee.';

  it('"Wat levert het op?" says so once, in sight, on every choice of days', () => {
    expect(nl('settings.sums.no_purchase')).toBe(NOT_IN_IT);
    for (const pick of [1, 7, 14]) {
      const { box } = card(pick);
      const lines = box.children.map(c => read((c as FakeEl).textContent));
      expect(lines.filter(l => l === NOT_IN_IT)).toHaveLength(1);
      // Right under the amount and its days, before the folds.
      const at = lines.indexOf(NOT_IN_IT);
      expect(lines[at - 1]).toMatch(/^Geteld: /);
      expect(lines[at + 1]).toBe(nl('settings.cost.recent_note'));
      expect(at).toBeLessThan(
        box.children.findIndex(c => (c as FakeEl).tag === 'details')
      );
      // Said once: it stood in the fold before.
      expect(
        read(box.textContent).split(nl('settings.cost.recent_note'))
      ).toHaveLength(2);
    }
  });

  it('the button makes the report of the last whole week', () => {
    const { s, box } = card(7);
    s.api['GET /report/list/all'] = () => ({
      ok: true,
      first: '2026-10-05',
      last: '2026-12-14',
      todo: 0,
      ...listPeriods('2026-10-05', '2026-12-14'),
    });
    const made = (): string[] => s.asked.filter(x => /\/report\/week/.test(x));
    // The sheet opened by itself begins as always: at the month, unmade.
    s.page.showTab(s.homey, 'report');
    expect(made()).toEqual([]);
    s.page.showTab(s.homey, 'overview');
    box.press(nl('settings.sums.go_week'));
    expect(s.page.activeTab).toBe('report');
    expect(made()).toEqual(['GET /report/week/2026-W50']);
    expect(s.byId('repPick').value).toBe('2026-W50');
    // Only that one time.
    s.page.showTab(s.homey, 'overview');
    s.page.showTab(s.homey, 'report');
    expect(made()).toHaveLength(1);
  });
});

// 0.7.7 (owner, 02-01-2027): at the very end of Vandaag.
describe('the button to the report of yesterday', () => {
  const r = answer() as { report: { evaluation: Array<{ date: string }> } };
  const last = r.report.evaluation[0]!.date;
  const at = (days: number, newest = last): SettingsPage => {
    const s = openSettings({
      nowMs: Date.parse(`${last}T12:00:00Z`) + days * 86_400_000,
      nested: true,
    });
    s.api['GET /report/list/all'] = () => ({
      ok: true,
      first: '2026-10-05',
      last: newest,
      todo: 0,
      ...listPeriods('2026-10-05', last),
    });
    s.page.lastShadow = answer();
    s.page.renderOverview(s.homey, s.page.lastShadow);
    return s;
  };
  const buttons = (s: SettingsPage): FakeEl[] =>
    s.byId('dayReportGo').querySelectorAll('button');

  it('makes that report at once, and only that time', () => {
    const s = at(1);
    expect(buttons(s).map(b => b.textContent)).toEqual([
      'Rapport van gisteren',
    ]);
    buttons(s)[0]!.click();
    const made = (): string[] => s.asked.filter(x => /\/report\/day/.test(x));
    expect(s.page.activeTab).toBe('report');
    expect(made()).toEqual([`GET /report/day/${last}`]);
    expect(s.byId('repPick').value).toBe(last);
    s.page.showTab(s.homey, 'overview');
    s.page.showTab(s.homey, 'report');
    expect(made()).toHaveLength(1);
  });

  it('not made yet: it says so, and opens no older one', () => {
    const before = new Date(Date.parse(last) - 86_400_000);
    const s = at(1, before.toISOString().slice(0, 10));
    s.byId('repOut').appendChild((s.page.el as (t: string) => FakeEl)('p'));
    buttons(s)[0]!.click();
    expect(s.asked.filter(x => /\/report\/day/.test(x))).toEqual([]);
    expect(s.byId('repMsg').textContent).toBe(nl('settings.report.day_later'));
    expect(s.byId('repOut').children).toHaveLength(0);
  });

  it('is not there when yesterday is not worked out', () => {
    expect(buttons(at(2))).toEqual([]);
    expect(buttons(at(0))).toEqual([]);
  });
});

describe('Stroomcontract: what is left to do stands with the choice', () => {
  function contract(stored?: object): SettingsPage {
    const s = openSettings({
      nowMs: Date.parse('2026-12-25T18:00:00Z'),
      nested: true,
    });
    s.settings.feedIn = stored;
    s.api['GET /feedin'] = () => ({
      presets: FEED_IN_PRESETS,
      checked: FEED_IN_CHECKED,
      unclear: [],
      choice: readFeedIn(s.settings.feedIn),
      rule: feedInUse(s.settings.feedIn)?.rule ?? null,
      end: '2027-01-01',
      status: null,
    });
    s.page.loadFeedIn(s.homey, true);
    return s;
  }
  const head = (s: SettingsPage) => s.byId('pxSetupSum');
  const pick = (s: SettingsPage, id: string) =>
    choose(s.byId('phSupplier'), id);
  const go = (s: SettingsPage): FakeEl | undefined =>
    s
      .byId('priceHelp')
      .all()
      .find(x => x.id === 'fiNextGo');

  it('the button right after the choice, and the title says so at once', () => {
    const s = contract();
    s.page.pxSetup(s.homey, null);
    expect(read(head(s).textContent)).toMatch(
      /^Nog geen leverancier gekozen\./
    );
    expect(go(s)).toBeUndefined();
    pick(s, 'tibber');
    expect(read(head(s).textContent)).toMatch(/^Tibber is gekozen, maar nog/);
    expect(head(s).className).toContain('todo');
    const b = go(s)!;
    expect(b.textContent).toBe(nl('settings.feedin.use'));
    // Between the list of suppliers and the next field.
    const all = s.byId('priceHelp').all();
    const at = (x: FakeEl) => all.indexOf(x);
    const next = s.byId('priceHelp').querySelectorAll('select')[1]!;
    expect(at(b)).toBeGreaterThan(at(s.byId('phSupplier')));
    expect(at(b)).toBeLessThan(at(next));
    // Nothing is stored by choosing.
    expect(s.settings.feedIn).toBeUndefined();

    b.click();
    expect(s.settings.feedIn).toEqual({ supplier: 'tibber', overrides: {} });
    expect(said(s)).toContain('Opgeslagen');
    expect(go(s)).toBeUndefined();
    expect(read(head(s).textContent)).toBe('Teruglevering volgens Tibber.');
    expect(head(s).className).not.toContain('todo');
    // Another one in the list, and back: the button only where it is needed.
    pick(s, 'eneco');
    expect(go(s)).toBeDefined();
    pick(s, 'tibber');
    expect(go(s)).toBeUndefined();
  });

  it('both buttons store the same, with the amounts as typed', () => {
    const stored = ['fiNextGo', 'fiUse'].map(id => {
      const s = contract();
      pick(s, 'tibber');
      typeIn(s.byId('fi-salesFee'), '0,0123');
      s.byId(id).click();
      return s.settings.feedIn;
    });
    expect(stored[0]).toEqual({
      supplier: 'tibber',
      overrides: { salesFee: 0.0123 },
    });
    expect(stored[1]).toEqual(stored[0]);
    // An amount that is no number is not stored; the line says why.
    const s = contract();
    pick(s, 'tibber');
    typeIn(s.byId('fi-salesFee'), 'x');
    go(s)!.click();
    expect(s.settings.feedIn).toBeUndefined();
    expect(read(s.byId('priceHelp').querySelector('.bad')!.textContent)).toBe(
      nl('settings.feedin.bad_number')
    );
  });

  it('“Andere leverancier”: the amounts first, the button goes to them', () => {
    const s = contract();
    pick(s, 'other');
    const b = go(s)!;
    expect(b.textContent).toBe(nl('settings.sup_next.go'));
    b.click();
    expect(s.settings.feedIn).toBeUndefined();
    expect(s.byId('fi-fee').focused).toBe(true);
    expect(read(head(s).textContent)).toContain('Vul je bedragen in');
  });
});

describe('Meldingen: what became of a test message', () => {
  const KINDS = {
    day: { timeline: true, flow: true },
    week: { timeline: true, flow: false },
    steer: { timeline: false, flow: true },
    problem: { timeline: false, flow: false },
  };
  /** Without an answer the app is not there ("App Not Ready"). */
  const sheet = (answers?: () => unknown): SettingsPage => {
    const s = openSettings({ nested: true });
    s.page.notifyEdit = { kinds: KINDS, planHours: [], reportHour: 8 };
    if (answers) s.api['POST /messages/test'] = answers;
    s.page.renderNotify(s.homey);
    return s;
  };
  const press = (s: SettingsPage, kind: string): FakeEl => {
    const name = `Test: ${nl(`settings.notify.kind_${kind}`)}`;
    const b = s
      .byId('ntKinds')
      .querySelectorAll('button')
      .find(x => x.attrs['aria-label'] === name)!;
    b.click();
    return b;
  };

  it('stands in the line at the bottom, with the ways it went', () => {
    const s = sheet(() => ({ ok: true }));
    const says = (kind: string): string => {
      expect(press(s, kind).textContent).toBe('Test');
      expect(s.byId('ux3Bar').hidden).toBe(false);
      return said(s);
    };
    expect(says('day')).toMatch(/“Dagrapport” verstuurd: naar de tijdlijn en/);
    expect(says('week')).toMatch(/“Weekrapport” verstuurd: naar de tijdlijn/);
    expect(says('steer')).toMatch(/“Sturing” verstuurd: naar de flowkaart/);
    expect(says('problem')).toMatch(/alleen in de lijst bovenaan/);
  });

  it('no answer: said in the same line, and the button works again', () => {
    const s = sheet();
    const b = press(s, 'day');
    expect(said(s)).toBe(nl('settings.nt_test.failed'));
    expect(s.byId('ux3BarMsg').className).toContain('bad');
    expect(b.disabled).toBe(false);
  });
});

describe('“Stuurt nog iets anders deze accu?”: yes and no on the right side', () => {
  /** The page, with this stored, and the app saying what it makes of it. */
  function open(stored?: boolean, roles: object = {}): SettingsPage {
    const s = openSettings({ nested: true });
    if (stored !== undefined) s.settings.emsNoOther = stored;
    s.settings.roles = { current: roles };
    s.api['GET /ems/shadow'] = () => ({
      mode: 'shadow',
      status: {
        steer: {
          selfMode: 'self',
          noOtherEms: s.settings.emsNoOther === true,
        },
      },
    });
    s.page.showTab(s.homey, 'schedule');
    return s;
  }
  const pills = (s: SettingsPage): FakeEl[] =>
    s
      .byId('steerOther')
      .querySelectorAll('input')
      .filter(x => x.type === 'radio');
  /** What stands on the chosen button; '' when neither is chosen. */
  const chosen = (s: SettingsPage): string =>
    pills(s)
      .filter(x => x.checked)
      .map(x => x.closest('label')!.querySelector('span')!.attrs['data-i18n'])
      .join();
  const YES = 'settings.other_q.yes';
  const NO = 'settings.other_q.no';
  /** A tap, as a browser does it: the one goes on, the other goes off. */
  const tap = (s: SettingsPage, text: string): void => {
    for (const x of pills(s))
      x.checked =
        x.closest('label')!.querySelector('span')!.attrs['data-i18n'] === text;
    pills(s)
      .find(x => x.checked)!
      .fire('change');
  };
  /** Live, as the app itself judges it with what is stored now. */
  const live = (s: SettingsPage, otherSwitch: boolean | null = null) =>
    interlock({
      otherSwitch,
      noOtherEms: s.settings.emsNoOther === true,
      batteryReady: true,
    });

  it('the words: yes means that something else steers', () => {
    expect(nl('settings.steer.no_other')).toBe(
      'Stuurt nog iets anders deze accu?'
    );
    expect([nl(YES), nl(NO)]).toEqual(['Ja', 'Nee']);
    expect(nl('settings.steer.no_other_d')).toMatch(
      /^Nee = geen andere app en geen eigen flows/
    );
  });

  it('Nee is the tick of before on: Live can', () => {
    const s = open();
    expect(live(s).codes).toEqual(['other_unset']);
    tap(s, NO);
    expect(s.settings.emsNoOther).toBe(true);
    expect(live(s).ok).toBe(true);
    expect(chosen(s)).toBe(NO);
    expect(said(s)).toMatch(/^Een andere sturing voor deze accu: nee\./);
  });

  it('Ja is that tick off: Live only with the switch of the other one', () => {
    const s = open(true);
    expect(chosen(s)).toBe(NO);
    tap(s, YES);
    expect(s.settings.emsNoOther).toBe(false);
    expect(live(s).codes).toEqual(['other_unset']);
    // Its switch is chosen: off lets Live go on, on does not.
    expect(live(s, false).ok).toBe(true);
    expect(live(s, true).codes).toEqual(['other_on']);
    expect(chosen(s)).toBe(YES);
    expect(said(s)).toMatch(/^Een andere sturing voor deze accu: ja\./);
    // Still so when the app has answered again.
    s.page.load(s.homey);
    expect(chosen(s)).toBe(YES);
  });

  it('shows what is stored; never answered is neither of the two', () => {
    expect(chosen(open(true))).toBe(NO);
    expect(chosen(open(false))).toBe(YES);
    const s = open();
    expect(chosen(s)).toBe('');
    // The first answer taken back: not answered again, not "Ja".
    tap(s, NO);
    takeBack(s);
    expect(s.settings.emsNoOther).toBeUndefined();
    expect(chosen(s)).toBe('');
    expect(said(s)).toContain('nog niet beantwoord');
    tap(s, YES);
    expect(s.settings.emsNoOther).toBe(false);
    s.page.load(s.homey);
    expect(chosen(s)).toBe(YES);
  });

  it('an app that does not answer: as it is stored', () => {
    for (const [stored, text] of [
      [true, NO],
      [false, YES],
      [undefined, ''],
    ] as const) {
      const s = openSettings({ nested: true });
      if (stored !== undefined) s.settings.emsNoOther = stored;
      s.page.steerStored(s.homey);
      expect(chosen(s)).toBe(text);
    }
  });
});

describe('what only an expert reads stands under "Technisch"', () => {
  const NOW = Date.parse('2026-12-15T18:05:00Z');
  /** What a fold shows with the folds inside it closed. */
  const sight = (x: FakeEl): string =>
    x.children
      .map(c =>
        typeof c === 'string'
          ? c
          : c.tag === 'details' && !c.open
            ? c.querySelector('summary')!.textContent
            : sight(c)
      )
      .join(' ');

  it('"Hoe de app rekent": net and gross, and the formula of the price', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderShadow(s.homey, {
      mode: 'live',
      status: {
        lastRunAt: NOW - 120_000,
        last: {
          ...{ a0: 'SELF', soc: 51, soc0: 51, res: 30, min: 10, max: 100 },
          ...{ net: 3.78, refNet: 4.68, cost: 3.8, refCost: 4.71, n: 116 },
          blocks: '15-12 19:00-24:00 SELF 31%',
        },
        sources: { battery: 'S2400', price: null, roof: [], dc: [] },
        routes: {
          price: 'Homey Energie; formule (0.1081 + [[price]]) * 1.21',
          solar: [],
        },
      },
    });
    const calc = s
      .byId('tab-overview')
      .all()
      .concat(s.byId('shadow').all())
      .find(
        x =>
          x.tag === 'details' &&
          x.querySelector('summary')!.textContent ===
            nl('settings.planview.fold_calc')
      )!;
    const seen = read(sight(calc));
    expect(seen).toContain('Uitgangspunt');
    expect(seen).not.toMatch(/bruto|netto|\[\[price\]\]/i);
    const tech = calc.querySelector('details')!;
    expect(tech.querySelector('summary')!.textContent).toBe('Technisch');
    const lines = tech.querySelectorAll('p').map(p => read(p.textContent));
    expect(lines[0]).toBe(
      'Netto € 3,78 (alleen zelfconsumptie, zelfde reserve € 4,68) · bruto € 3,80 / € 4,71'
    );
    expect(lines[1]).toBe(read(nl('settings.shadow.net_note')));
    expect(lines.slice(2)).toEqual([
      'Bronnen: S2400',
      'Gelezen via: prijzen: Homey Energie; formule (0.1081 + [[price]]) * 1.21',
    ]);
  });
});

describe('a new user: what the app brings comes first', () => {
  const GAIN = nl('settings.begin.gain');
  it('on Vandaag before the steps, with how long they take; and in Hulp', () => {
    expect(GAIN).toBe(
      'De app laadt je accu als stroom goedkoop is en gebruikt die stroom als hij duur is.'
    );
    const s = openSettings();
    const steps = ['battery', 'sources', 'numbers', 'price', 'group', 'shadow'];
    const card = s.page.ovStartCard(s.homey, {
      mode: 'shadow',
      status: { lastRunAt: null, steer: { mode: 'shadow' } },
      start: {
        steps: steps.map((id, i) => ({ id, done: i === 0 })),
        shadow: { advice: 'wait', days: 0, need: 5 },
      },
    }) as FakeEl;
    const lines = card.querySelectorAll('p').map(p => read(p.textContent));
    expect(lines[0]).toBe(GAIN);
    // 0.7.2: and what it needs, until the meters and the prices are there.
    expect(lines[1]).toBe(read(nl('settings.begin.need')));
    expect(lines[2]).toContain('ongeveer een kwartier');
    expect(nl('settings.help.what_1').startsWith(GAIN)).toBe(true);
    expect(nl('settings.help.first_intro')).toContain('een kwartier');
  });
});

describe('Wat de app opdroeg: equal quarters on one line', () => {
  const quarter = (i: number, app: string, done = 'bewaren', why = 'Q') => ({
    ...{ t: i, app, done, why, same: false, sameW: false },
    hm: `${String(Math.floor(i / 4)).padStart(2, '0')}:${String((i % 4) * 15).padStart(2, '0')}`,
  });
  const draw2 = (differences: object[]): FakeEl => {
    const s = openSettings();
    const box = s.page.el('div') as FakeEl;
    s.page.renderPaper(
      s.homey,
      box,
      null,
      [
        {
          ...{ date: '2026-12-14', quarters: 96, same: 50, sameW: 50 },
          ...{ appSwitches: 3, actualSwitches: 2 },
          nets: { O: 0, F: 0, Z: 0 },
          differences,
        },
      ],
      true
    );
    return box
      .querySelectorAll('details')
      .find(d => read(d.textContent).includes('14-12'))!;
  };

  it('"00:00 tot 10:00", and every quarter of it still there to open', () => {
    const list = [
      ...Array.from({ length: 40 }, (_, i) => quarter(i, 'zelfconsumptie')),
      quarter(40, 'zelfconsumptie', 'bewaren', 'V'), // another reason
      quarter(41, 'laden 2400 W'),
      quarter(44, 'laden 2400 W'), // not right after the one before
      quarter(94, 'bewaren', 'zelfconsumptie'),
      quarter(95, 'bewaren', 'zelfconsumptie'),
    ];
    const day = draw2(list);
    expect(read(day.querySelector('summary')!.textContent)).toMatch(
      / · 45 regels$/
    );
    const top = (day.children[1] as FakeEl).children as FakeEl[];
    expect(top).toHaveLength(5);
    const runs = day.querySelectorAll('details');
    expect(
      runs.map(d => read(d.querySelector('summary')!.textContent))
    ).toEqual([
      '00:00 tot 10:00 zelfconsumptie (Q) / bewaren · 40 kwartieren',
      '23:30 tot 24:00 bewaren (Q) / zelfconsumptie · 2 kwartieren',
    ]);
    expect(runs.every(d => !d.open)).toBe(true);
    const lines = runs[0]!.querySelectorAll('li').map(x => read(x.textContent));
    expect(lines).toHaveLength(40);
    expect(lines[39]).toBe('09:45 zelfconsumptie (Q) / bewaren');
    // Not one line less than there were.
    const single = top.filter(li => !li.querySelector('details'));
    expect(
      single.length +
        runs.reduce((n, d) => n + d.querySelectorAll('li').length, 0)
    ).toBe(list.length);
  });
});

describe('Apparaten en lampen on a phone: each list has its name above it', () => {
  it('Rol, Zit achter and the watts of a lamp, right before the field', () => {
    const s = openSettings();
    const view = (id: string, name: string) => ({
      ...{ id, name, role: 'shift', parent: null, learn: null, hours: null },
    });
    s.page.applView = {
      ready: true,
      settings: { devices: {} },
      views: [view('wm', 'Washer'), view('dw', 'Dishwasher')],
      lamps: [{ id: 'l1', name: 'Attic', room: null }],
      lampSettings: { devices: {} },
    };
    s.page.applEdit = { devices: {} };
    s.page.renderAppliances(s.homey);
    s.page.renderLamps(s.homey);
    const names = (id: string): string[] =>
      s
        .byId(id)
        .querySelectorAll('td')
        .filter(td =>
          ['select', 'input'].includes((td.children[1] as FakeEl)?.tag)
        )
        .map(td => {
          const [name, field] = td.children as FakeEl[];
          expect(name!.className).toBe('ap-lab');
          // The same name as a screen reader hears.
          expect(field!.attrs['aria-label']).toMatch(
            new RegExp(`: ${name!.textContent.replace(/[()]/g, '.')}$`)
          );
          return read(name!.textContent);
        });
    const t = (k: string) => nl(`settings.${k}`);
    expect(names('applDevices')).toEqual([
      t('appl.col_role'),
      t('appl.col_parent'),
      t('appl.col_role'),
      t('appl.col_parent'),
    ]);
    expect(names('applLamps')).toEqual([
      t('lamps.col_w'),
      t('lamps.col_off'),
      t('lamps.col_parent'),
    ]);
  });
});

describe('small words of round 3', () => {
  const texts = (lang: string) =>
    (
      JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
        settings: Record<string, Record<string, string>>;
      }
    ).settings;

  it('step 6 of Hulp points at the answer that Eenvoudig gives', () => {
    for (const lang of ['nl', 'en']) {
      const t = texts(lang);
      expect(t.help!.first_6).toContain(t.steering!.answer_label);
      expect(t.help!.first_6).not.toMatch(/Uitgebreid|Extended/);
    }
  });

  // 0.7.2: "Geladen uit het net" and "Naar het huis" were not true on a sunny
  // day, nor on one with selling (insight-charts-page.test.ts).
  it('Inzicht, Accu: the legend says in and out, with the name of the meter', () => {
    for (const lang of ['nl', 'en']) {
      const t = texts(lang).balance!;
      // With the word of the bar of a day: the sun on the battery is apart.
      expect(t.leg_in).toMatch(
        /^(In de accu via het stopcontact|Into the battery through the socket) \(/
      );
      expect(t.leg_out).toMatch(/^(Uit de accu|Out of the battery) \(/);
      expect(t.leg_in).toContain(t.card_in);
      expect(t.leg_out).toContain(t.card_out);
    }
  });

  it('the line of the wide window is not made paler than its colour', () => {
    const html = readFileSync('settings/index.html', 'utf8');
    expect(html).toMatch(/\.wide-connected \.wide-text \{\s*opacity: 1;/);
  });
});
