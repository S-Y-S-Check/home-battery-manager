import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import type { NextWeekReport } from '../../lib/ems/messages';
import { blockAt, readSchedule, type Day } from '../../lib/ems/schedule';
import { listPeriods } from '../../lib/report/period';
import {
  giveUp,
  nl,
  openSettings,
  said,
  takeBack,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.3: "Week begint op", one setting for the whole app: its
 * card on tab Instellingen, and every place on the page that names, orders
 * or counts the days of a week.
 */

const EN = JSON.parse(
  readFileSync(path.join(__dirname, '../../locales/en.json'), 'utf8')
) as Record<string, unknown>;
const en = (key: string): string =>
  key
    .split('.')
    .reduce<unknown>((o, k) => (o as Record<string, unknown>)[k], EN) as string;

const t = (k: string): string => nl(`settings.week_start.${k}`);
const plain = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');

// Tuesday 22 December 2026, 12:00 (local).
const NOW = new Date(2026, 11, 22, 12, 0, 0).getTime();
const NEXT: NextWeekReport = {
  date: '2026-12-27',
  from: '2026-12-20',
  to: '2026-12-26',
  gap: null,
};

function open(weekStart?: string, nextWeek: NextWeekReport | null = NEXT) {
  const s = openSettings({ nowMs: NOW, nested: true });
  if (weekStart !== undefined) s.settings.weekStart = weekStart;
  s.api['GET /messages'] = () => ({ nextWeek });
  s.page.showTab(s.homey, 'view');
  return s;
}
const days = (s: SettingsPage): Array<[string, string]> =>
  s
    .byId('weekDays')
    .querySelectorAll('button')
    .map(b => [b.textContent, b.attrs['aria-pressed']!]);
const msg = (s: SettingsPage): FakeEl => s.byId('weekMsg');

describe('the card at Instellen, Weergave', () => {
  it('Monday unless Sunday was chosen', () => {
    expect(days(open())).toEqual([
      ['maandag', 'true'],
      ['zondag', 'false'],
    ]);
    expect(days(open('mon'))).toEqual(days(open()));
    expect(days(open('sun'))).toEqual([
      ['maandag', 'false'],
      ['zondag', 'true'],
    ]);
  });

  it('says in both languages where it counts and what the official week is', () => {
    const s = open();
    const card = plain(s.byId('weekCard').textContent);
    expect(card).toContain(t('where'));
    expect(card).toContain(
      'De officiële week in Nederland (ISO) begint op maandag.'
    );
    expect(en('settings.week_start.iso')).toMatch(
      /^The official week in the Netherlands \(ISO\) starts on Monday\. /
    );
    expect(msg(s).hidden).toBe(true);
  });

  it('a choice is saved at once and says when the next report comes', () => {
    const s = open();
    s.byId('weekDays').press('zondag');
    expect(s.settings.weekStart).toBe('sun');
    expect(days(s)[1]).toEqual(['zondag', 'true']);
    expect(plain(msg(s).textContent)).toBe(
      'Opgeslagen. Het volgende weekrapport komt op zondag 27 december en ' +
        'gaat over 20 december t/m 26 december.'
    );
    expect(msg(s).className).toBe('ok');
    // Not one of the numbers of the plan: nothing to save, no new plan.
    expect(s.settings.planSettings).toBeUndefined();
    expect(s.page.dirtyTab).toBeNull();
    // Pressed again: nothing to do.
    s.asked.length = 0;
    s.byId('weekDays').press('zondag');
    expect(s.asked).toEqual([]);
  });

  it('back to Monday: names the Sunday between two reports', () => {
    const s = open('sun', {
      date: '2027-01-04',
      from: '2026-12-28',
      to: '2027-01-03',
      gap: { date: '2026-12-27', week: 52 },
    });
    s.byId('weekDays').press('maandag');
    expect(s.settings.weekStart).toBe('mon');
    expect(plain(msg(s).textContent)).toBe(
      'Opgeslagen. Het volgende weekrapport komt op maandag 4 januari en ' +
        'gaat over 28 december t/m 3 januari. Zondag 27 december valt net ' +
        'tussen twee weekrapporten in. Je vindt die dag bij Inzicht, Rapport in ' +
        'week 52.'
    );
  });

  it('the week report switched off, or no answer: only "saved"', () => {
    const s = open(undefined, null);
    s.byId('weekDays').press('zondag');
    expect(msg(s).hidden).toBe(true);
    expect(said(s)).toBe('Begin van de week: zondag. Opgeslagen.');
    const x = open();
    delete x.api['GET /messages'];
    x.byId('weekDays').press('zondag');
    expect(msg(x).hidden).toBe(true);
    expect(said(x)).toBe('Begin van de week: zondag. Opgeslagen.');
    // 0.7.0: with a way back.
    takeBack(x);
    expect(x.settings.weekStart).toBeUndefined();
    expect(days(x)[0]).toEqual(['maandag', 'true']);
  });

  it('a failed save changes nothing and says so', () => {
    const s = open();
    delete s.api['POST /page/change'];
    s.byId('weekDays').press('zondag');
    giveUp(s);
    expect(days(s)[0]).toEqual(['maandag', 'true']);
    expect(said(s)).toContain(nl('settings.change.why_no_answer'));
    expect(s.byId('ux3BarMsg').className).toBe('bad');
    expect(s.settings.weekStart).toBeUndefined();
  });
});

describe('the week schedule', () => {
  const BLOCKS = [
    {
      days: ['ma', 'zo'],
      from: '22:00',
      to: '02:00',
      action: { kind: 'charge', w: 2000 },
    },
    {
      days: [],
      date: '2026-12-26',
      from: '23:00',
      to: '01:00',
      action: { kind: 'discharge', w: 800 },
    },
  ];
  const SUNDAY_FIRST = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];
  function tab(weekStart: string): SettingsPage {
    const s = open(weekStart);
    s.settings.emsSchedule = { base: 'ems', blocks: BLOCKS };
    s.page.showTab(s.homey, 'schedule');
    return s;
  }
  const pills = (s: SettingsPage): FakeEl[] =>
    s.byId('schBlocks').querySelectorAll('.day').slice(0, 7);
  const rowNames = (s: SettingsPage): string[] =>
    s
      .byId('schWeek')
      .all()
      .filter(x => x.tag === 'text' && !/^\d\d$/.test(x.textContent))
      .map(x => x.textContent);

  it('the days on the buttons and the rows, in the chosen order', () => {
    for (const [start, order] of [
      ['sun', SUNDAY_FIRST],
      ['mon', [...SUNDAY_FIRST.slice(1), 'zo']],
    ] as const) {
      const s = tab(start);
      expect(pills(s).map(p => p.textContent)).toEqual(order);
      expect(rowNames(s)).toEqual(order);
    }
  });

  it('follows a change while it stands on the page', () => {
    const s = tab('mon');
    s.page.showTab(s.homey, 'settings');
    s.byId('weekDays').press('zondag');
    expect(rowNames(s)).toEqual(SUNDAY_FIRST);
  });

  it('days are saved in the order they always were', () => {
    const s = tab('sun');
    // Sunday off and on again, then Tuesday on.
    const press = (name: string, on: boolean): void => {
      const box = pills(s)
        .find(p => p.textContent === name)!
        .querySelector('input')!;
      box.checked = on;
      box.fire('change');
    };
    press('zo', false);
    press('zo', true);
    press('di', true);
    s.byId('schBlocks').press(nl('settings.schedule.put'));
    expect(s.settings.emsSchedule).toMatchObject({
      blocks: [{ days: ['ma', 'di', 'zo'] }, ...BLOCKS.slice(1)],
    });
  });

  it('from Sunday it counts as lib/ems/schedule.ts does', () => {
    const s = tab('sun');
    const first = new Date(2026, 11, 20);
    const g = s.page.schWeekCells(
      BLOCKS,
      new s.page.Date(first.getTime())
    ) as number[][];
    const { schedule } = readSchedule({ base: 'ems', blocks: BLOCKS });
    const iso = (k: number): string => `2026-12-${20 + k}`;
    let hits = 0;
    for (let r = 0; r < 7; r++) {
      for (let k = 0; k < 96; k++) {
        const b = blockAt(
          schedule,
          SUNDAY_FIRST[r] as Day,
          k * 15,
          iso(r),
          iso(r - 1)
        );
        expect(g[r]![k], `${SUNDAY_FIRST[r]} ${k}`).toBe(
          b ? schedule.blocks.indexOf(b) : -1
        );
        if (b) hits++;
      }
    }
    expect(hits).toBeGreaterThan(30);
    // The grid of today begins on Sunday the 20th.
    expect(s.page.schWeekFirst(0).getTime()).toBe(first.getTime());
    expect(s.page.schWeekFirst(1).getDate()).toBe(21);
  });
});

describe('the texts that name a day', () => {
  it('Instellen, Meldingen: the day the week report comes', () => {
    for (const [start, day] of [
      ['mon', 'maandag'],
      ['sun', 'zondag'],
    ]) {
      const s = open(start);
      s.api['GET /messages'] = () => ({
        settings: { kinds: {}, planHours: [], reportHour: 7 },
        defaults: { kinds: {} },
        recent: [],
      });
      s.page.showTab(s.homey, 'notify');
      expect(s.byId('ntKinds').textContent).toContain(
        `Op ${day}: hetzelfde over de week ervoor`
      );
      expect(s.byId('ntKinds').textContent).not.toContain('{day}');
    }
  });

  it('Inzicht, Accu: the days of a week, with the way to the choice', () => {
    const day = {
      quarters: 96,
      meterInKwh: 3,
      meterOutKwh: 2,
      pvDcKwh: 0,
      batteryInKwh: 3,
      batteryOutKwh: 2,
      standbyW: 36,
      socStart: 30,
      socEnd: 30,
      efficiency: null,
    };
    for (const [start, words] of [
      ['mon', 'Per week (maandag t/m zondag), maand en jaar'],
      ['sun', 'Per week (zondag t/m zaterdag), maand en jaar'],
    ]) {
      const s = open(start);
      s.page.renderBalance(s.homey, [
        {
          batteryId: 'b',
          name: 'b',
          meterName: 'm',
          days: [{ ...day, date: '2026-12-21' }],
          periods: [
            {
              ...day,
              kind: 'week',
              from: '2026-12-20',
              to: '2026-12-26',
              partial: true,
              days: 2,
            },
          ],
        },
      ]);
      const box = s.byId('balance');
      expect(plain(box.textContent)).toContain(words);
      expect(box.buttons()).toContain(t('change'));
    }
  });
});

/**
 * Review 0.6.3: the page stays open (a PC) while the choice is made on
 * another device (a phone): the app answers with the new weeks at once, so
 * the words beside them must follow, not only after tab Instellingen.
 */
describe('changed on another device while the page stays open', () => {
  /** A page that knows Monday; then the setting becomes Sunday elsewhere. */
  function changed(before?: (s: SettingsPage) => void): SettingsPage {
    const s = open('mon');
    before?.(s);
    s.page.showTab(s.homey, 'overview');
    s.settings.weekStart = 'sun';
    return s;
  }
  /** The setting answers after everything else; gives what lets it. */
  function late(s: SettingsPage): () => void {
    const homey = s.homey as {
      get: (key: string, done: (...a: unknown[]) => void) => void;
    };
    const get = homey.get;
    const waits: Array<() => void> = [];
    homey.get = (key, done) => {
      if (key === 'weekStart') waits.push(() => get(key, done));
      else get(key, done);
    };
    return () => waits.splice(0).forEach(f => f());
  }
  const DAY = {
    quarters: 96,
    meterInKwh: 3,
    meterOutKwh: 2,
    pvDcKwh: 0,
    batteryInKwh: 3,
    batteryOutKwh: 2,
    standbyW: 36,
    socStart: 30,
    socEnd: 30,
    efficiency: null,
  };
  const balance = [
    {
      batteryId: 'b',
      name: 'b',
      meterName: 'm',
      days: [{ ...DAY, date: '2026-12-21' }],
      periods: [
        {
          ...DAY,
          kind: 'week',
          from: '2026-12-20',
          to: '2026-12-26',
          partial: true,
          days: 2,
        },
      ],
    },
  ];

  it('Inzicht, Accu: the heading above the weeks, also without leaving the tab', () => {
    const s = changed(x => x.page.renderBalance(x.homey, balance));
    const text = (): string => plain(s.byId('balance').textContent);
    s.page.showTab(s.homey, 'battery');
    expect(text()).toContain('Per week (zondag t/m zaterdag)');
    // It stays open: the refresh of each minute reads it too.
    s.settings.weekStart = 'mon';
    s.intervals();
    expect(text()).toContain('Per week (maandag t/m zondag)');
  });

  it('Inzicht, Kosten: the line above the weeks', () => {
    const s = changed(x => {
      x.page.costPeriod = 'week';
      x.page.lastShadow = {
        status: { steer: { mode: 'shadow' } },
        report: {
          evaluation: [
            {
              date: '2026-12-21',
              quarters: 96,
              planned: 96,
              measured: { net: 2 },
              actual: { net: 2 },
              app: { net: 2 },
              self: { net: 2.5 },
              none: { cost: 3 },
              houseKwh: 12,
            },
          ],
          costPeriods: { week: [] },
        },
      };
      x.page.renderCosts(x.homey, x.page.lastShadow);
    });
    const text = (): string => plain(s.byId('costs').textContent);
    expect(text()).toContain('Een week loopt van maandag t/m zondag.');
    s.page.showTab(s.homey, 'prices');
    expect(text()).toContain('Een week loopt van zondag t/m zaterdag.');
  });

  it('the week schedule and Instellen, Meldingen: the days themselves', () => {
    const s = changed(x => {
      x.settings.emsSchedule = { base: 'ems', blocks: [] };
      x.page.showTab(x.homey, 'schedule');
      x.api['GET /messages'] = () => ({
        settings: { kinds: {}, planHours: [], reportHour: 7 },
        defaults: { kinds: {} },
        recent: [],
      });
      x.page.showTab(x.homey, 'notify');
      expect(x.byId('ntKinds').textContent).toContain('Op maandag:');
    });
    s.page.showTab(s.homey, 'notify');
    expect(s.byId('ntKinds').textContent).toContain('Op zondag:');
    s.settings.weekStart = 'mon';
    s.page.showTab(s.homey, 'schedule');
    s.page.showTab(s.homey, 'notify');
    expect(s.byId('ntKinds').textContent).toContain('Op maandag:');
  });

  it('Inzicht, Rapport: the days, the dates and the week chosen, in any order', () => {
    for (const settingLast of [false, true]) {
      const s = changed(x => {
        x.api['GET /report/list/all'] = () => ({
          ok: true,
          first: '2026-12-01',
          last: '2026-12-21',
          todo: 0,
          ...listPeriods(
            '2026-12-01',
            '2026-12-21',
            x.settings.weekStart === 'sun' ? 0 : 1
          ),
        });
        x.page.showTab(x.homey, 'report');
        x.byId('repKinds').press(nl('settings.report.pick_week'));
        x.byId('repPick').value = '2026-W50';
        x.byId('repPick').fire('change');
      });
      const answer = settingLast ? late(s) : () => undefined;
      s.page.showTab(s.homey, 'report');
      answer();
      expect(s.byId('repWeek').textContent).toContain(
        'Een week loopt van zondag t/m zaterdag.'
      );
      expect(s.byId('repPick').value).toBe('2026-S50');
      expect(
        plain(
          s
            .byId('repPick')
            .querySelectorAll('option')
            .find(o => o.selected)!.textContent
        )
      ).toBe('week 50 van 2026 · 6–12 dec');
    }
  });

  it('what Weergave said after a choice stays until it opens again', () => {
    const s = open();
    s.byId('weekDays').press('zondag');
    s.page.showTab(s.homey, 'report');
    expect(msg(s).hidden).toBe(false);
    s.page.showTab(s.homey, 'view');
    expect(msg(s).hidden).toBe(true);
  });
});

describe('Inzicht, Kosten, per week', () => {
  const PERIODS = [
    ['week', '2026-S53', '2026-12-27', '2027-01-02'],
    ['week', '2026-W50', '2026-12-07', '2026-12-13'],
    ['month', '2026-12', '2026-12-01', '2026-12-31'],
    ['year', '2026', '2026-01-01', '2026-12-31'],
  ].map(([kind, key, from, to]) => ({ kind, key, from, to }));

  it('names the periods in the language of the page', () => {
    const s = open();
    const names = (homey: object): string[] =>
      PERIODS.map(p => plain(s.page.costPeriodName(homey, p)));
    expect(names(s.homey)).toEqual([
      'week 53 · 27 dec–2 jan',
      'week 50 · 7–13 dec',
      'december 2026',
      '2026',
    ]);
    expect(names({ ...s.homey, __: en })).toEqual([
      'week 53 · 27 Dec–2 Jan',
      'week 50 · 7–13 Dec',
      'December 2026',
      '2026',
    ]);
  });
});

describe('Inzicht, Rapport', () => {
  function report(weekStart: 'mon' | 'sun'): SettingsPage {
    const s = open(weekStart);
    s.api['GET /report/list/all'] = () => ({
      ok: true,
      first: '2026-12-07',
      last: '2026-12-21',
      todo: 0,
      ...listPeriods(
        '2026-12-07',
        '2026-12-21',
        s.settings.weekStart === 'sun' ? 0 : 1
      ),
    });
    s.page.showTab(s.homey, 'report');
    s.byId('repKinds').press(nl('settings.report.pick_week'));
    return s;
  }
  const options = (s: SettingsPage): string[] =>
    s
      .byId('repPick')
      .querySelectorAll('option')
      .map(o => plain(o.textContent));

  it('the dates beside the number, and the days of a week under it', () => {
    const s = report('mon');
    expect(options(s)).toEqual([
      'week 52 van 2026 · 21–27 dec (loopt nog)',
      'week 51 van 2026 · 14–20 dec',
      'week 50 van 2026 · 7–13 dec',
    ]);
    expect(s.byId('repWeek').textContent).toContain(
      'Een week loopt van maandag t/m zondag.'
    );
    expect(s.byId('repWeek').buttons()).toEqual([t('change')]);
    // Not beside a month or a year.
    s.byId('repKinds').press(nl('settings.report.pick_month'));
    expect(s.byId('repWeek').textContent).toBe('');
  });

  it('after a change the week with the same number stays chosen', () => {
    const s = report('mon');
    s.byId('repPick').value = '2026-W50';
    s.byId('repPick').fire('change');
    s.byId('repWeek').press(t('change'));
    expect(s.page.activeTab).toBe('view');
    s.byId('weekDays').press('zondag');
    s.page.showTab(s.homey, 'report');
    expect(s.byId('repPick').value).toBe('2026-S50');
    expect(options(s)).toContain('week 50 van 2026 · 6–12 dec');
    expect(s.byId('repWeek').textContent).toContain(
      'Een week loopt van zondag t/m zaterdag.'
    );
  });
});
