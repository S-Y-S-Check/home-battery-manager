import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { listPeriods } from '../../lib/report/period';
import {
  readReportSettings,
  REPORT_SETTINGS_KEY,
} from '../../lib/report/ready';
import { asked, recorded } from '../report-day-world';
import { FIXTURE_2 } from '../report-rows';
import {
  giveUp,
  nl,
  openSettings,
  said,
  takeBack,
  type FakeEl,
  type SettingsPage,
} from './page-runner';
import { report } from './report-kit';

/**
 * 0.6.2: tab Rapport: choosing a period, the link to the document, the
 * report on the page, the text to copy and the ticks for the flow card.
 */

const t = (k: string): string => nl(`settings.report.${k}`);
const plain = (s: string): string => s.replace(/\u00a0/g, ' ');

const LIST = {
  ok: true,
  first: '2026-10-05',
  last: '2026-12-14',
  todo: 0,
  ...listPeriods('2026-10-05', '2026-12-14'),
};

function open(list: object = LIST): {
  s: SettingsPage;
  blobs: string[];
  revoked: string[];
} {
  const s = openSettings();
  const blobs: string[] = [];
  const revoked: string[] = [];
  s.page.Blob = class {
    constructor(
      parts: string[],
      readonly o: { type: string }
    ) {
      expect(o.type).toBe('text/html;charset=utf-8');
      blobs.push(parts.join(''));
    }
  };
  s.page.URL = {
    createObjectURL: () => `blob:null/${blobs.length}`,
    revokeObjectURL: (u: string) => revoked.push(u),
  };
  s.api['GET /report/list/all'] = () => list;
  s.api['GET /plan/settings'] = () => ({
    values: { salderingEnd: '2027-01-01' },
  });
  s.api['GET /report/week/2026-W50'] = () => ({
    ok: true,
    data: report('2026-W50', FIXTURE_2),
  });
  s.api['GET /report/month/2026-11'] = () => ({ ok: false, code: 'none' });
  s.api['GET /report/year/2026'] = () => ({ ok: false, code: 'files' });
  s.page.showTab(s.homey, 'report');
  return { s, blobs, revoked };
}
const msg = (s: SettingsPage): FakeEl => s.byId('repMsg');
const makeWeek = (s: SettingsPage): void => {
  s.byId('repKinds').press(t('pick_week'));
  s.byId('repMake').click();
};

describe('choosing', () => {
  it('starts at the last finished month', () => {
    const { s } = open();
    const active = s.byId('repKinds').querySelector('.active')!;
    expect(active.textContent).toBe(t('pick_month'));
    expect(s.byId('repPick').value).toBe('2026-11');
    const names = s
      .byId('repPick')
      .querySelectorAll('option')
      .map(o => o.textContent);
    expect(names).toEqual([
      'december 2026 (loopt nog)',
      'november 2026',
      'oktober 2026',
    ]);
  });

  // 0.6.3 (owner, 22-12): it began with a November without a whole day.
  it('a period with fewer than 3 whole days is not the start', () => {
    const list = (month: number, week?: number) => {
      const l = structuredClone(LIST) as typeof LIST;
      l.months[1]!.whole = month;
      if (week !== undefined) l.weeks[1]!.whole = week;
      return l;
    };
    const start = (l: object): Array<string | unknown> => {
      const { s } = open(l);
      const active = s.byId('repKinds').querySelector('.active')!.textContent;
      return [active, s.byId('repPick').value];
    };
    expect(LIST.months[1]!.key).toBe('2026-11');
    expect(start(list(3))).toEqual([t('pick_month'), '2026-11']);
    expect(start(list(2, 3))).toEqual([t('pick_week'), LIST.weeks[1]!.key]);
    // Neither: the running week.
    expect(LIST.weeks[0]!.partial).toBe(true);
    expect(start(list(0, 0))).toEqual([t('pick_week'), LIST.weeks[0]!.key]);
    // "Maand" pressed then: the running month, not the empty one.
    const { s } = open(list(0, 5));
    s.byId('repKinds').press(t('pick_month'));
    expect(s.byId('repPick').value).toBe('2026-12');
  });

  it('without a finished month: the last week, or the running one', () => {
    const some = listPeriods('2026-12-03', '2026-12-14');
    expect(open({ ...LIST, ...some }).s.byId('repPick').value).toBe('2026-W50');
    const few = listPeriods('2026-12-14', '2026-12-15');
    expect(open({ ...LIST, ...few }).s.byId('repPick').value).toBe('2026-W51');
  });

  it('a choice stays when the tab is opened again', () => {
    const { s } = open();
    s.byId('repKinds').press(t('pick_week'));
    const pick = s.byId('repPick');
    pick.value = '2026-W45';
    pick.fire('change');
    s.page.showTab(s.homey, 'help');
    s.page.showTab(s.homey, 'report');
    expect(s.byId('repPick').value).toBe('2026-W45');
  });

  it('says how much history is still to come, and when there is none', () => {
    const { s } = open({ ...LIST, todo: 12 });
    expect(s.byId('repTodo').textContent).toBe(
      'De geschiedenis wordt nog uitgewerkt: nog 12 dagen.'
    );
    const off = open({ ...LIST, todo: 12, off: true }).s;
    expect(off.byId('repTodo').textContent).toBe(
      t('todo_off').replace('{days}', '12 dagen')
    );
    const gone = { ...LIST, weeks: [], months: [], years: [] };
    const none = open(gone).s;
    expect(none.byId('repChoose').hidden).toBe(true);
    expect(msg(none).textContent).toBe(t('none_yet'));
    expect(msg(open({ ...gone, off: true }).s).textContent).toBe(
      t('none_yet_off')
    );
    const db = open({ ok: false, code: 'db' }).s;
    expect(msg(db).textContent).toBe(t('err_db'));
  });
});

// 0.7.7 (M178): one day, before week, month and year.
describe('one day', () => {
  const press = (s: SettingsPage): void =>
    s.byId('repKinds').press(t('pick_day'));
  const options = (s: SettingsPage): FakeEl[] =>
    s.byId('repPick').querySelectorAll('option');

  it('is the first of the four; the tab starts as it did', () => {
    const { s } = open();
    const names = s
      .byId('repKinds')
      .querySelectorAll('button')
      .map(b => b.textContent);
    expect(names).toEqual(
      ['day', 'week', 'month', 'year'].map(k => t(`pick_${k}`))
    );
    expect(s.byId('repPick').value).toBe('2026-11');
  });

  it('every day worked out, the newest first, per month', () => {
    const { s } = open({ ...LIST, first: '2026-11-28', last: '2026-12-13' });
    press(s);
    // Up to the last day worked out, which is not yesterday here.
    expect(s.byId('repPick').value).toBe('2026-12-13');
    const list = options(s);
    expect(list).toHaveLength(13 + 3);
    expect(list[0]!.textContent).toBe('zondag 13 december 2026');
    expect(list.at(-1)!.textContent).toBe('zaterdag 28 november 2026');
    const groups = s.byId('repPick').querySelectorAll('optgroup');
    expect(
      groups.map(g => [
        (g as unknown as { label: string }).label,
        g.querySelectorAll('option').length,
      ])
    ).toEqual([
      ['december 2026', 13],
      ['november 2026', 3],
    ]);
    // The other kinds have no groups.
    s.byId('repKinds').press(t('pick_week'));
    expect(s.byId('repPick').querySelectorAll('optgroup')).toHaveLength(0);
  });

  it('is asked for by its date, and stays chosen', () => {
    const { s } = open();
    press(s);
    const pick = s.byId('repPick');
    pick.value = '2026-12-10';
    pick.fire('change');
    const asked: string[] = [];
    s.api['GET /report/day/2026-12-10'] = () => {
      asked.push('2026-12-10');
      return { ok: false, code: 'none' };
    };
    s.byId('repMake').click();
    expect(asked).toHaveLength(1);
    expect(msg(s).textContent).toBe(t('err_none_day'));
    s.page.showTab(s.homey, 'help');
    s.page.showTab(s.homey, 'report');
    expect(s.byId('repPick').value).toBe('2026-12-10');
    // Of a week the sentence is the one it was.
    s.api['GET /report/week/2026-W50'] = () => ({ ok: false, code: 'none' });
    makeWeek(s);
    expect(msg(s).textContent).toBe(t('err_none'));
  });

  it('stands on the page, with its text to copy', async () => {
    const { s, blobs } = open();
    const x = await recorded();
    const data = await asked(x.s, x.nowS, x.date);
    s.api['GET /report/day/2026-12-10'] = () => ({ ok: true, data });
    press(s);
    s.byId('repPick').value = '2026-12-10';
    s.byId('repPick').fire('change');
    s.byId('repMake').click();
    expect(msg(s).hidden).toBe(true);
    const sheet = s.byId('repOut').querySelector('.rep-sheet')!;
    expect(plain(sheet.textContent)).toContain('Donderdag 10 december 2026');
    expect(s.byId('repOut').querySelector('textarea')!.value).toContain(
      '17:00–18:00 | 0,90'
    );
    expect(blobs[0]).toContain('<title>HBM rapport 2026-12-10 dag</title>');
  });

  it('has no tick for a signal', () => {
    const { s } = open();
    expect(s.byId('repTicks').querySelectorAll('input')).toHaveLength(4);
    expect(readReportSettings({ day: true })).not.toHaveProperty('day');
  });
});

describe('the report', () => {
  it('a link to the document, without download, with the hint', () => {
    const { s, blobs } = open();
    makeWeek(s);
    const a = s.byId('repOut').querySelector('a')!;
    expect(a.textContent).toBe(t('open'));
    const link = a as unknown as Record<string, unknown>;
    expect(link).toMatchObject({
      href: 'blob:null/1',
      target: '_blank',
      rel: 'noopener',
    });
    expect('download' in a).toBe(false);
    expect(a.attrs.download).toBeUndefined();
    expect(s.byId('repOut').textContent).toContain(t('open_hint'));
    expect(blobs[0]).toContain('<title>HBM rapport 2026-W50 week</title>');
    expect(plain(blobs[0]!)).toContain('Tot en met 31 december 2026 telt');
  });

  it('the old address goes only when a new report takes its place', () => {
    const { s, revoked } = open();
    makeWeek(s);
    s.byId('repKinds').press(t('pick_month'));
    s.byId('repMake').click(); // answers "none"
    expect(revoked).toEqual([]);
    expect(msg(s).textContent).toBe(t('err_none'));
    makeWeek(s);
    expect(revoked).toEqual(['blob:null/1']);
  });

  it('stands on the page as a white sheet, with the text to copy', () => {
    const { s } = open();
    makeWeek(s);
    const sheet = s.byId('repOut').querySelector('.rep-sheet')!;
    expect(plain(sheet.textContent)).toContain('In week 50 van 2026');
    // On the page the narrow drawings only.
    expect(sheet.querySelectorAll('.wide')).toHaveLength(0);
    const area = s.byId('repOut').querySelector('textarea')!;
    expect(area.value).toContain('Direct van de zon | 4,6 | 16 %');
    expect(area.value).not.toMatch(/<\w/);
    expect(msg(s).hidden).toBe(true);
    expect(s.byId('repMake').disabled).toBe(false);
  });

  // 0.6.3 (owner, 22-12, an iPhone): the link only gave an error there.
  it('in the Homey app on a phone: a sentence in place of the link', () => {
    const { s, blobs } = open();
    s.page.location = { href: 'https://x.test/settings/index.html?webview=1' };
    makeWeek(s);
    const out = s.byId('repOut');
    expect(out.querySelector('a')).toBeNull();
    expect(blobs).toEqual([]);
    expect(out.querySelector('.rep-app')!.textContent).toBe(t('open_app'));
    expect(out.textContent).not.toContain(t('open_hint'));
    expect(out.querySelector('summary')!.textContent).toBe(t('copy_sum_app'));
    // Review 0.6.3: the card above it does not promise printing there.
    expect(t('choose_about')).toMatch(
      /Je leest het hieronder; afdrukken of bewaren kan op een computer\.$/
    );
    // Reading and copying work there.
    expect(out.querySelector('.rep-sheet')).not.toBeNull();
    expect(out.querySelector('textarea')!.value).toContain('Direct van de zon');
    // Any other address: the link.
    s.page.location = { href: 'https://x.test/settings/index.html?webview=10' };
    makeWeek(s);
    expect(s.byId('repOut').querySelector('a')).not.toBeNull();
  });

  it('without Blob the report is still there, without the link', () => {
    const { s } = open();
    s.page.Blob = undefined;
    makeWeek(s);
    expect(s.byId('repOut').querySelector('a')).toBeNull();
    expect(s.byId('repOut').querySelector('.rep-sheet')).not.toBeNull();
  });

  it('a report that cannot be drawn is a sentence, and the button works', () => {
    const { s } = open();
    s.api['GET /report/week/2026-W50'] = () => ({
      ok: true,
      data: { ...report('2026-W50', FIXTURE_2), tot: null },
    });
    makeWeek(s);
    const [start] = t('err_draw').split('{err}');
    expect(msg(s).textContent).toMatch(new RegExp(`^${start}.+`));
    expect(msg(s).hidden).toBe(false);
    expect(s.byId('repMake').disabled).toBe(false);
  });

  it('a long device name breaks inside the sheet', () => {
    // The page forbids it in every cell with !important.
    const { s } = open();
    makeWeek(s);
    const css = (s.page.HbmReport as { css: string }).css;
    expect(css).toContain('.hbm-r td.nm{overflow-wrap:anywhere !important}');
    const table = s
      .byId('repOut')
      .querySelectorAll('.scroll')
      .find(x => x.querySelector('.nm') !== null);
    expect(table).toBeDefined();
  });

  it('a refusal is a sentence', () => {
    const { s } = open();
    s.byId('repKinds').press(t('pick_year'));
    s.byId('repMake').click();
    // The only year still runs.
    expect(s.byId('repPick').value).toBe('2026');
    expect(msg(s).textContent).toBe(t('err_files'));
    delete s.api['GET /report/week/2026-W50'];
    makeWeek(s);
    expect(msg(s).textContent).toContain('App Not Ready');
    expect(s.byId('repMake').disabled).toBe(false);
  });
});

describe('the ticks', () => {
  const tick = (s: SettingsPage, k: string) => s.byId(`repTick-${k}`);
  const press = (s: SettingsPage, k: string, on: boolean): void => {
    tick(s, k).checked = on;
    tick(s, k).fire('change');
  };

  it('all off at first; each is saved at once', () => {
    const { s } = open();
    for (const k of ['week', 'month', 'year', 'timeline']) {
      expect(tick(s, k).checked).toBe(false);
    }
    press(s, 'month', true);
    press(s, 'timeline', true);
    expect(readReportSettings(s.settings[REPORT_SETTINGS_KEY])).toEqual({
      week: false,
      month: true,
      year: false,
      timeline: true,
    });
    expect(said(s)).toBe(`${plain(t('sig_timeline'))}: aan. Opgeslagen.`);
    takeBack(s);
    expect(s.settings[REPORT_SETTINGS_KEY]).toMatchObject({
      month: true,
      timeline: false,
    });
    expect(tick(s, 'timeline').checked).toBe(false);
    s.page.showTab(s.homey, 'help');
    s.page.showTab(s.homey, 'report');
    expect(tick(s, 'month').checked).toBe(true);
  });

  it('a failed save puts the tick back and says so', () => {
    const { s } = open();
    press(s, 'week', true);
    const change = s.api['POST /page/change']!;
    delete s.api['POST /page/change'];
    press(s, 'week', false);
    press(s, 'year', true);
    giveUp(s);
    expect(tick(s, 'week').checked).toBe(true);
    expect(tick(s, 'year').checked).toBe(false);
    expect(said(s)).toContain('Homey geeft geen antwoord');
    // The second tap waited behind the first: named as well.
    expect(said(s)).toContain('Daarna getikt en niet opgeslagen: ');
    s.api['POST /page/change'] = change;
    press(s, 'year', true);
    expect(s.settings[REPORT_SETTINGS_KEY]).toEqual({
      week: true,
      month: false,
      year: true,
      timeline: false,
    });
  });
});

it('Uitleg en hulp has a card that goes to the tab', () => {
  const { s } = open();
  s.page.showTab(s.homey, 'help');
  const card = s.byId('help-report');
  expect(card.textContent).toContain(t('help_1'));
  // 0.6.3: the push message in short, and that e-mail needs another app.
  expect(card.textContent).toContain(t('help_4'));
  const go = card
    .querySelectorAll('button')
    .find(b => b.attrs['data-go'] === 'report')!;
  go.click();
  expect(s.page.activeTab).toBe('report');
});

it('0.6.3: under the ticks the push message in 4 steps, and e-mail', () => {
  const html = readFileSync('settings/index.html', 'utf8');
  const card = html.slice(html.indexOf('id="repTickMsg"'));
  const keys = [
    ...card
      .slice(0, card.indexOf('</section>'))
      .matchAll(/<(h3|li|p)[^>]* data-i18n="settings\.report\.(\w+)"/g),
  ].map(m => [m[1], m[2]]);
  expect(keys).toEqual([
    ['h3', 'sig_push_title'],
    ['li', 'sig_push_1'],
    ['li', 'sig_push_2'],
    ['li', 'sig_push_3'],
    ['li', 'sig_push_4'],
    ['p', 'sig_mail'],
  ]);
  // The names of the cards as Homey shows them.
  const flow = JSON.parse(
    readFileSync('.homeycompose/flow/triggers/report_ready.json', 'utf8')
  ) as {
    title: { nl: string };
    tokens: Array<{ name: string; title: { nl: string } }>;
  };
  expect(t('sig_push_2')).toContain(`“${flow.title.nl}”`);
  const text = flow.tokens.find(x => x.name === 'text')!.title.nl;
  expect(t('sig_push_4')).toContain(`de tag ${text}`);
  expect(t('sig_push_3')).toContain('onder Mobile');
});
