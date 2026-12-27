import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { efficiencyView, type EffDay } from '../../lib/ems/battery-efficiency';
import { recentCost } from '../../lib/ems/cost-periods';
import {
  FEED_IN_CHECKED,
  FEED_IN_PRESETS,
  feedInUse,
  readFeedIn,
} from '../../lib/ems/feed-in';
import {
  plannerConfig,
  readPlanSettings,
  SETTING_DEFS,
} from '../../lib/ems/plan-settings';
import { euroAdvice, type ReplayDay } from '../../lib/solar/advice';
import {
  choose,
  giveUp,
  nl,
  openSettings,
  said,
  takeBack,
  today,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.4.27: what the settings page does with a press of a button, with what
 * the app would answer. Each of these went wrong in the first 0.4.27.
 */

const fill = (key: string, map: Record<string, unknown>): string =>
  Object.entries(map).reduce(
    (s, [k, v]) => s.split(`{${k}}`).join(String(v)),
    nl(key)
  );

describe('the circuit of the battery (tab Sturing)', () => {
  const PLUGS = ['wash', 'dish', 'dryer'].map(id => ({
    id,
    name: id,
    nowW: null,
  }));
  /** Opened before the first plan run: the app knows no plugs yet. */
  function open(answers = true): SettingsPage & { plugs: typeof PLUGS } {
    const s = Object.assign(openSettings(), { plugs: [] as typeof PLUGS });
    s.settings.emsGroup = {
      shared: true,
      amps: 16,
      plugs: ['wash', 'dish', 'gone'],
      intervene: true,
    };
    if (answers) answer(s);
    s.page.showTab(s.homey, 'schedule');
    return s;
  }
  function answer(s: SettingsPage & { plugs: typeof PLUGS }): void {
    s.api['GET /group'] = () => ({
      settings: s.settings.emsGroup,
      plugs: s.plugs,
      view: null,
    });
    s.api['GET /group/find'] = () => ({
      socket: true,
      found: {
        fromS: 1_797_000_000,
        toS: 1_797_010_000,
        sure: [{ id: 'dryer', name: 'dryer' }],
        unsure: [],
      },
    });
  }
  const change = (s: SettingsPage, id: string, set: object): void => {
    const el = s.byId(id);
    Object.assign(el, set);
    // As in the page, where the box is inside the card.
    s.byId('grpCard').fire('change', el);
    s.timeouts();
  };
  const saved = (s: SettingsPage) =>
    s.settings.emsGroup as { amps: number; plugs: string[]; shared: boolean };

  it('review 0.5.1 (DPM-1): a note under the plugs only when one is an own Smart Socket', () => {
    const s = open();
    s.plugs = PLUGS;
    s.page.showTab(s.homey, 'schedule');
    s.timeouts();
    expect(s.byId('grpPlugs').textContent).not.toContain(
      nl('settings.group.own_socket_note')
    );
    s.plugs = PLUGS.map(p => (p.id === 'dish' ? { ...p, own: true } : p));
    s.page.showTab(s.homey, 'settings');
    s.page.showTab(s.homey, 'schedule');
    s.timeouts();
    expect(s.byId('grpPlugs').textContent).toContain(
      nl('settings.group.own_socket_note')
    );
  });

  it('keeps the saved plugs when there is nothing to tick yet', () => {
    const s = open();
    expect(s.byId('grpPlugs').textContent).toBe(nl('settings.group.no_plugs'));
    change(s, 'grpAmps', { value: '20' });
    expect(saved(s)).toEqual({
      shared: true,
      amps: 20,
      plugs: ['wash', 'dish', 'gone'],
      intervene: true,
    });
  });

  it('“Overnemen” adds the plugs it found, also without boxes', () => {
    const s = open();
    s.byId('grpFind').fire('click');
    s.byId('grpFound').press(nl('settings.group.find_take'));
    s.timeouts();
    expect(saved(s).plugs).toEqual(['wash', 'dish', 'gone', 'dryer']);
  });

  it('shows the boxes as soon as the search found the plugs', () => {
    const s = open();
    s.plugs = PLUGS; // the first plan run was just done
    s.byId('grpFind').fire('click');
    const ticked = (): boolean[] =>
      s
        .byId('grpPlugs')
        .querySelectorAll('input')
        .map(b => b.checked);
    expect(ticked()).toEqual([true, true, false]);
    s.byId('grpFound').press(nl('settings.group.find_take'));
    s.timeouts();
    expect(ticked()).toEqual([true, true, true]);
    expect(saved(s).plugs).toEqual(['wash', 'dish', 'dryer']);
  });

  it('draws the boxes once the plugs are known, with the choice so far', () => {
    const s = open();
    change(s, 'grpAmps', { value: '25' });
    s.plugs = PLUGS;
    s.intervals();
    const boxes = s.byId('grpPlugs').querySelectorAll('input');
    expect(boxes.map(b => [b.value, b.checked])).toEqual([
      ['wash', true],
      ['dish', true],
      ['dryer', false],
    ]);
    expect(s.byId('grpAmps').value).toBe('25');
    // From here the boxes count: unticked is gone, and so is a plug that is
    // no longer in Homey.
    boxes[1]!.checked = false;
    s.byId('grpCard').fire('change', boxes[1]);
    expect(saved(s).plugs).toEqual(['wash']);
    s.byId('grpFind').fire('click');
    s.byId('grpFound').press(nl('settings.group.find_take'));
    s.timeouts();
    expect(saved(s).plugs).toEqual(['wash', 'dryer']);
  });

  it('0.4.28: says which plug is counted in another one already', () => {
    const plug = (
      id: string,
      w: number,
      behind: string | null,
      counts = true
    ) => ({
      id,
      name: id,
      w,
      behind: behind === null ? null : { id: behind, name: behind },
      counts,
    });
    const s = open();
    s.plugs = PLUGS;
    s.api['GET /group'] = () => ({
      settings: s.settings.emsGroup,
      plugs: s.plugs,
      view: {
        settings: s.settings.emsGroup,
        reading: {
          at: 1_797_000_000_000,
          limitW: 3680,
          batteryW: 0,
          othersW: 2060,
          missing: [],
          groupW: 2060,
          amps: 9,
          pct: 56,
          over: false,
        },
        plugs: [plug('wash', 2060, null), plug('dish', 2000, 'wash', false)],
        socketName: 'socket',
        cap: null,
        mayAct: true,
        whyNot: null,
        lastOver: null,
        out: null,
      },
    });
    s.page.loadGroup(s.homey);
    const rows = (): string[] =>
      s
        .byId('grpPlugs')
        .querySelectorAll('label')
        .map(l => l.textContent);
    expect(rows()).toEqual([
      ' wash',
      ' dish · zit achter wash, telt daar al mee',
      ' dryer',
    ]);
    // The line of the group names that power once.
    const status = s.byId('grpStatus').textContent;
    expect(status).toContain(' · wash 2.060 W');
    expect(status).not.toContain('dish');
    // The plug in front unticked: the other one counts by itself again.
    const boxes = s.byId('grpPlugs').querySelectorAll('input');
    boxes[0]!.checked = false;
    s.byId('grpCard').fire('change', boxes[0]);
    s.timeouts();
    expect(rows()).toEqual([' wash', ' dish', ' dryer']);
    boxes[0]!.checked = true;
    s.byId('grpCard').fire('change', boxes[0]);
    s.timeouts();
    const was = s.api['GET /group']!;
    const view = (dish: object): void => {
      s.api['GET /group'] = body => {
        const r = was(body) as { view: { plugs: object[] } };
        r.view.plugs = [plug('wash', 1500, null), dish];
        return r;
      };
      s.page.loadGroup(s.homey);
    };
    // The one in front lags behind: this one counts itself, so no note.
    view(plug('dish', 2000, 'wash', true));
    expect(rows()[1]).toBe(' dish');
    // It keeps showing less: the setting cannot be right, and it says so.
    const odd = { id: 'wash', name: 'wash' };
    view({ ...plug('dish', 2000, null, true), odd });
    expect(rows()[1]).toBe(
      ' dish · staat achter wash, maar die mat de laatste 24 uur minder dan wat erachter zit. Klopt “Zit achter” bij Instellen, Apparaten en lampen? Zolang rekent de bewaking van deze groep daar niet mee.'
    );
  });

  it('saves nothing before it has read what was saved', () => {
    const s = open(false); // "App Not Ready" right after an update
    change(s, 'grpIntervene', { checked: false });
    expect(saved(s)).toMatchObject({ plugs: ['wash', 'dish', 'gone'] });
    // As soon as the app answers, the card shows the saved choice.
    answer(s);
    s.intervals();
    expect(s.byId('grpIntervene').checked).toBe(true);
    expect(s.byId('grpAmps').value).toBe('16');
  });
});

describe('the calculator (Inzicht, Kosten)', () => {
  function open(choice: object): SettingsPage {
    const s = openSettings();
    s.settings.feedIn = choice;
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
  const typed = (s: SettingsPage, id: string, value: string): void => {
    s.byId(id).value = value;
    s.byId(id).fire('input');
  };
  const use = (s: SettingsPage) => {
    s.byId('fiUse').fire('click');
    return (s.settings.feedIn as { overrides: object }).overrides;
  };

  it('reads “7.500” kWh as seven and a half thousand', () => {
    const s = open({ supplier: 'other', overrides: {} });
    const kwh = (text: string): number => {
      typed(s, 'fi-yearKwh', text);
      return (use(s) as { yearKwh: number }).yearKwh;
    };
    for (const text of ['7.500', '7,500', '7 500', '7500']) {
      expect(kwh(text), text).toBe(7500);
    }
    expect(kwh('10.000')).toBe(10_000);
    expect(kwh('1.000.000')).toBe(1_000_000);
    expect(kwh('5.000,5')).toBe(5000.5);
    expect(kwh('7.5')).toBe(7.5);
    // The amounts in euros have no thousands: here the dot stays a comma.
    typed(s, 'fi-fee', '0.125');
    expect(use(s)).toMatchObject({ fee: 0.125 });
  });

  it.each([0.0248, 0])(
    'knows the legal minimum with a markup of %s again',
    buyFee => {
      const overrides = { floor: 'before', ...(buyFee ? { buyFee } : {}) };
      const s = open({ supplier: 'other', overrides });
      const card = s.byId('fiCard').textContent;
      expect(card).not.toContain(nl('settings.feedin.state_changed'));
      // Another amount changed: the fee of the legal minimum stays.
      typed(s, 'fi-fee', '0,01');
      expect(use(s)).toEqual({ ...overrides, fee: 0.01 });
    }
  );
});

/** 0.4.28: texts without the spaces and hyphens that do not break. */
const plain = (text: string): string =>
  text.replace(/\u00a0/g, ' ').replace(/\u2011/g, '-');

describe('0.4.28: the button of the calculator', () => {
  const open = (choice: object | null): SettingsPage => {
    const s = openSettings();
    s.settings.feedIn = choice;
    s.api['GET /feedin'] = () => ({
      presets: FEED_IN_PRESETS,
      checked: FEED_IN_CHECKED,
      unclear: [],
      choice: readFeedIn(s.settings.feedIn),
      rule: feedInUse(s.settings.feedIn)?.rule ?? null,
      end: '2027-01-01',
      status: {
        soldKwh: 1.5,
        soldFrom: Date.parse('2026-11-30T12:00Z') / 1000,
      },
    });
    s.page.loadFeedIn(s.homey, true);
    return s;
  };

  it('is gone when the choice is in use, and saves a change', () => {
    const s = open({ supplier: 'zonneplan', overrides: {} });
    expect(s.byId('fiUse').hidden).toBe(true);
    s.byId('fi-fee').value = '0,02';
    s.byId('fi-fee').fire('input');
    expect(s.byId('fiUse').hidden).toBe(false);
    expect(s.byId('fiUse').textContent).toBe('Wijziging opslaan');
    expect(s.byId('fiCard').textContent).toContain(
      nl('settings.feedin.state_changed')
    );
    s.byId('fiUse').fire('click');
    expect(s.settings.feedIn).toEqual({
      supplier: 'zonneplan',
      overrides: { fee: 0.02 },
    });
    // Saved: nothing left to press.
    expect(s.byId('fiUse').hidden).toBe(true);
    // A number it cannot read is no reason to hide it.
    s.byId('fi-fee').value = 'x';
    s.byId('fi-fee').fire('input');
    expect(s.byId('fiUse').hidden).toBe(false);
  });

  it('the kWh of this year with a decimal', () => {
    const s = open({ supplier: 'zonneplan', overrides: {} });
    expect(plain(s.byId('fiCard').textContent)).toContain(
      'Dit jaar gemeten: 1,5 kWh (sinds 30-11)'
    );
  });
});

describe('0.4.28: Inzicht, Kosten says what it counts', () => {
  const MISS = [
    { date: '2026-12-13', why: 'quarters', quarters: 82, of: 96 },
    { date: '2026-12-08', why: 'plan' },
    { date: '2026-12-07', why: 'none' },
    { date: '2026-12-06', why: 'none' },
  ];
  const strategies = (over: object) => ({
    dates: ['2026-12-08', '2026-12-09', '2026-12-14'],
    todo: 0,
    redo: false,
    missing: [],
    reservePct: 10,
    tradeW: 800,
    tradeWarn: false,
    own: null,
    ways: [
      { id: 'none', eur: 19.52, diff: 0 },
      { id: 'ems', eur: 20.3, diff: 0.78 },
      { id: 'trade', eur: 20.3, diff: 0.78 },
    ],
    ...over,
  });
  const draw = (over: object): string => {
    const s = openSettings();
    s.page.renderStrategies(s.homey, {
      status: { strategies: strategies(over) },
    });
    return plain(s.byId('strategies').textContent);
  };

  it('which days of the strategies do not count, and why', () => {
    const one = draw({ missing: MISS.slice(0, 1) });
    expect(one).toContain(
      'Samen over 3 van de 7 dagen (di 08-12 t/m ma 14-12)'
    );
    expect(one).toContain(
      'zo 13-12 telt niet mee: 82 van de 96 kwartieren gemeten.'
    );
    expect(draw({ missing: MISS.slice(0, 2) })).toContain(
      'di 08-12 telt niet mee: de app had toen geen plan van de hele dag.'
    );
    const many = draw({ missing: MISS });
    expect(many).toContain(
      '4 dagen tellen niet mee: 1× te weinig gemeten, 1× geen plan van de hele dag, 2× niet uitgerekend.'
    );
    expect(many).not.toContain('13-12 telt');
    expect(draw({})).not.toContain('niet mee');
  });

  it('why it is working again', () => {
    expect(draw({ todo: 4, redo: true })).toContain(
      'Opnieuw bezig omdat een instelling is gewijzigd: nog 4 dagen, één per 5 minuten.'
    );
    expect(draw({ todo: 1, redo: true })).toContain('nog 1 dag,');
    expect(draw({ todo: 4 })).toContain(
      'De app rekent nog 4 dagen uit, één per 5 minuten.'
    );
  });

  it('the battery’s own use, the lower limit, the group', () => {
    // Above 800 W on a shared group a warning (no longer a cap).
    const text = draw({
      own: { w: 36, eur: 1.87 },
      tradeW: 1100,
      tradeWarn: true,
    });
    expect(text).toContain(
      'De accu verbruikt zelf ± 36 W. Dat kostte over deze 3 dagen ± € 1,87'
    );
    expect(text).toContain(
      '(hooguit 1.100 W, het vermogen bij handelen; let op: meer dan 800 W terwijl de accu een groep deelt)'
    );
    expect(text).toContain('bij dezelfde laadstand: 10 %');
    const other = draw({});
    expect(other).not.toContain('De accu verbruikt zelf');
    expect(other).toContain(
      '(hooguit 800 W, het vermogen bij handelen). Dat doet hij als'
    );
    expect(text + other).not.toMatch(/\{\w+\}/);
  });

  it('the cost card on Overzicht names the missing day', () => {
    const s = openSettings();
    const day = (date: string, quarters: number) => ({
      date,
      quarters,
      planned: quarters,
      houseKwh: 9,
      meanPrice: 0.35,
      measured: { net: 3 },
      actual: { net: 3 },
      app: { net: 2.9 },
      self: { net: 3.3 },
      none: { cost: 2.8 },
    });
    const days = [14, 13, 12, 11, 10, 9, 8].map(d =>
      day(`2026-12-${String(d).padStart(2, '0')}`, d === 13 ? 82 : 96)
    );
    const card = s.page.costCard(s.homey, {
      report: { evaluation: days, recent: { d7: recentCost(days, 7) } },
    });
    const text = plain(card.textContent);
    expect(text).toContain('di 08-12 t/m ma 14-12 · 6 van de 7 dagen');
    expect(text).toContain(
      'zo 13-12 telt niet mee: 82 van de 96 kwartieren gemeten.'
    );
  });

  const saldering = (view: object, feedIn: object | null): string => {
    const s = openSettings();
    s.page.renderSaldering(s.homey, {
      feedIn,
      exportRule: null,
      saldering: {
        days: 14,
        from: '2026-12-01',
        to: '2026-12-14',
        exportKwh: 1.44,
        extraEurMonth: 1.02,
        sunStoredKwh: 0.04,
        batteryEurMonth: 0.02,
        exportEur: 0.02,
        endDate: '2027-01-01',
        exportFormula: null,
        formulaDays: 0,
        exportAvg: 0.04,
        ruleAvg: null,
        ...view,
      },
    });
    return plain(s.byId('saldering').textContent);
  };
  const ZP = { supplier: 'zonneplan', name: 'Zonneplan' };

  it('what the supplier pays, only from the days with its rule', () => {
    const text = saldering(
      { exportSupplier: 'Zonneplan', formulaDays: 1, ruleAvg: 0.128 },
      ZP
    );
    expect(text).toContain(
      'wat Zonneplan betaalt, gemiddeld € 0,13 per kWh (over 1 van de 14 dagen), i.p.v.'
    );
    expect(text).not.toContain('0,04 per kWh');
    // Nothing fed back on those days: no average.
    expect(
      saldering({ exportSupplier: 'Zonneplan', formulaDays: 1 }, ZP)
    ).toContain('wat Zonneplan betaalt, i.p.v.');
    // No day with the rule yet: no amount in the supplier's name.
    const wait = saldering({}, ZP);
    expect(wait).toContain('voorlopig gerekend met de vaste € 0,02 per kWh');
    expect(wait).not.toContain('krijg je');
    expect(saldering({}, null)).toContain('krijg je € 0,02 per kWh');
  });

  it('little roof sun is not "0,0 kWh"', () => {
    const text = saldering({}, null);
    expect(text).toContain('in 14 dagen 0,04 kWh zon opgeslagen');
    expect(text).toContain('1,4 kWh teruggeleverd aan het net');
  });

  it('with a supplier chosen only Homey Energie still needs the formula', () => {
    const s = openSettings();
    const draw2 = (status: object): string => {
      s.page.renderPrices(s.homey, { prices: { days: [] }, ...status });
      return s.byId('prices').textContent;
    };
    const own = nl('settings.prices.note_export');
    const homey = nl('settings.prices.note_export_supplier');
    const nets = { usable: false, note: 'x', text: '[[importPrice]] + 0' };
    expect(draw2({ exportRule: nets })).toContain(own);
    const chosen = draw2({ exportRule: nets, feedIn: ZP });
    expect(chosen).toContain(homey);
    expect(chosen).not.toContain(own);
    // The formula follows the market price already: nothing to do.
    const done = draw2({
      exportRule: { usable: true, note: null, text: '[[price]]' },
      feedIn: ZP,
    });
    expect(done).not.toContain(homey);
  });

  it('a day without a cost keeps its place in the chart', () => {
    const s = openSettings();
    const list = [14, 13, 12, 11].map(d => ({
      date: `2026-12-${d}`,
      store:
        d === 12
          ? { outKwh: 0, costPerKwh: null, valuePerKwh: null }
          : { outKwh: 1, costPerKwh: 0.3, valuePerKwh: 0.4 },
    }));
    const box = s.byId('store');
    s.page.renderStore(s.homey, box, list, [...list].reverse());
    const days = box.all().filter(x => x.attrs['text-anchor'] === 'middle');
    expect(days.map(x => x.textContent)).toEqual(['11', '12', '13', '14']);
    expect(box.querySelectorAll('rect')).toHaveLength(6);
    expect(box.textContent).toContain('Kostte (€/kWh)');
  });

  // 0.6.0: the table was wider than a phone and scrolled sideways.
  it('the table per day: on a phone a block per day, each number named', () => {
    const s = openSettings();
    const list = [14, 13].map(d => ({
      date: `2026-12-${d}`,
      store: { outKwh: 1, costPerKwh: 0.3, valuePerKwh: 0.4 },
    }));
    const box = s.byId('store');
    s.page.renderStore(s.homey, box, list, [...list].reverse());
    const table = box.querySelector('#pxStoreDays')!.querySelector('table')!;
    expect(table.className).toBe('tbl-stack');
    const rows = table.querySelectorAll('tr');
    const cost = (k: string): string => nl('settings.cost.' + k);
    const names = ['col_out', 'col_cost', 'col_value', 'col_gain'].map(cost);
    // Every row after the names of the columns, also "Samen".
    expect(rows).toHaveLength(4);
    for (const row of rows.slice(1)) {
      const cells = row.children as FakeEl[];
      expect(cells[0]!.tag).toBe('th');
      expect(cells[0]!.attrs['data-label']).toBeUndefined();
      expect(cells.slice(1).map(c => c.attrs['data-label'])).toEqual(names);
    }
  });
});

describe('what the app uses (Instellen, Opnemen)', () => {
  const OUT = { deviceId: 'out', capability: 'measure_temperature' };
  function open(): SettingsPage & { count: () => number } {
    const s = openSettings();
    s.settings.recSelection = {
      devices: { out: { name: 'Buiten', caps: ['measure_temperature'] } },
    };
    const current = (): Record<string, unknown> | null =>
      (s.settings.roles as { current: Record<string, unknown> } | undefined)
        ?.current ?? null;
    s.api['GET /roles'] = () => ({
      current: current(),
      suggested: { temp_outdoor: [OUT] },
      candidates: { temp_outdoor: [{ ...OUT, name: 'Buiten' }] },
      batteries: [],
      meters: {},
      history: [],
      grid: null,
    });
    s.api['GET /recorder/devices'] = () => [
      {
        id: 'out',
        name: 'Buiten',
        zone: 'Tuin',
        className: 'sensor',
        available: true,
        capabilities: [
          {
            id: 'measure_temperature',
            title: 'Temperatuur',
            value: 4,
            units: '°C',
            kind: 'gauge',
            useful: true,
            use: current()?.temp_outdoor ? 'cold' : 'none',
          },
        ],
      },
    ];
    s.page.showTab(s.homey, 'record');
    s.page.showTab(s.homey, 'sources');
    return Object.assign(s, {
      count: () => s.asked.filter(x => x === 'GET /recorder/devices').length,
    });
  }
  const label = (s: SettingsPage): string => s.byId('recDevices').textContent;

  it('is read again after a change bij Instellen, Meters en zon', () => {
    const s = open();
    expect(label(s)).toContain(nl('settings.record.use_none'));
    s.byId('srcSave').fire('click');
    s.page.showTab(s.homey, 'record');
    expect(s.count()).toBe(2);
    expect(label(s)).toContain(nl('settings.record.use_cold'));
    expect(label(s)).not.toContain(nl('settings.record.use_none'));
  });

  it('and when the tab was open already as the change was saved', () => {
    const s = open();
    s.byId('srcSave').fire('click');
    s.page.showTab(s.homey, 'record');
    expect(label(s)).toContain(nl('settings.record.use_cold'));
    // "Terug" there, from the line that is still in sight.
    takeBack(s);
    expect(s.settings.roles).toBeUndefined();
    expect(label(s)).toContain(nl('settings.record.use_none'));
  });

  it('is read again after a change of the plugs or the group', () => {
    const s = open();
    s.page.applSend(s.homey, { id: 'dish', name: 'Dish' }, 'role', 'off', {});
    expect(s.settings.appliances).toEqual({
      devices: { dish: { role: 'off' } },
    });
    s.page.showTab(s.homey, 'record');
    expect(s.count()).toBe(2);
    s.api['GET /group'] = () => ({
      settings: { shared: true, amps: 16, plugs: [], intervene: false },
      plugs: [],
      view: null,
    });
    s.page.showTab(s.homey, 'fuse');
    s.byId('grpAmps').value = '20';
    s.byId('grpCard').fire('change', s.byId('grpAmps'));
    s.page.showTab(s.homey, 'record');
    expect(s.count()).toBe(3);
  });
});

describe('what the app records by itself (Instellen, Opnemen, 0.7.1)', () => {
  function open(ticked: string[]): SettingsPage {
    const s = openSettings();
    s.settings.recSelection =
      ticked.length === 0
        ? null
        : { devices: { bat: { name: 'S2400', caps: ticked } } };
    const cap = (id: string, title: string, always: boolean): object => ({
      id,
      title,
      value: 1,
      units: 'W',
      kind: 'gauge',
      useful: true,
      ...(always ? { always: true } : {}),
    });
    s.api['GET /recorder/devices'] = () => [
      {
        id: 'bat',
        name: 'S2400',
        zone: 'Schuur',
        className: 'battery',
        available: true,
        capabilities: [
          cap('measure_power', 'Vermogen', true),
          cap('measure_battery', 'Lading', true),
          cap('target_power', 'Gevraagd', false),
        ],
      },
    ];
    s.api['GET /recorder/status'] = () => ({
      estimate: {
        rawRowsPerSignalPerDay: 100,
        rawBytesPerRow: 24,
        summaryRowsPerSignalPerDay: 121,
        summaryBytesPerRow: 74,
        measured: true,
        freeBytes: 1e12,
      },
    });
    s.page.showTab(s.homey, 'record');
    return s;
  }
  const always = nl('settings.record.always');
  const lines = (s: SettingsPage): string[] =>
    s
      .byId('recDevices')
      .querySelectorAll('label')
      .slice(1)
      .map(x => x.textContent);

  it('says so at each of them, and leaves the boxes to the user', () => {
    const s = open([]);
    expect(lines(s).map(t => t.includes(always))).toEqual([true, true, false]);
    const boxes = s.byId('recDevices').querySelectorAll('input');
    expect(boxes.map(b => b.checked)).toEqual([false, false, false, false]);
    expect(s.byId('recNothing').textContent).toBe(
      nl('settings.record.nothing')
    );
  });

  it('counts them in the storage, each once', () => {
    const of = (ticked: string[]): string =>
      open(ticked).byId('recEstimate').textContent;
    const current = nl('settings.record.est_current');
    expect(of([])).toContain(`${current} (2)`);
    expect(of(['measure_power'])).toContain(`${current} (2)`);
    expect(of(['measure_power', 'target_power'])).toContain(`${current} (3)`);
  });

  it('a tick that goes: says what the app goes on recording', () => {
    const untick = (box: number, ticked: string[]): string => {
      const s = open(ticked);
      const b = s.byId('recDevices').querySelectorAll('input')[box]!;
      b.checked = false;
      b.fire('change');
      return said(s);
    };
    const all = ['measure_power', 'measure_battery', 'target_power'];
    expect(untick(1, all)).toContain(
      'S2400, Vermogen blijft de app opnemen: dat heeft hij zelf nodig.'
    );
    expect(untick(3, all)).toContain(
      'S2400, Gevraagd wordt niet meer opgenomen; wat er al staat, blijft bewaard.'
    );
    expect(untick(0, all)).toContain(
      'Van S2400 neemt de app alleen nog op wat hij zelf nodig heeft; wat er al staat, blijft bewaard.'
    );
  });
});

describe('the measured efficiency', () => {
  // One trip from full to full: 14.24 kWh in, 9.94 out, 69.5 hours.
  const none = { in: 0, out: 0, pv: 0, rest: 0, hGap: 0, idle: 0, hIdle: 0 };
  const day = (date: string, over: Partial<EffDay>): EffDay => ({
    v: 1,
    date,
    tot: { ...none, hRest: 0, hChg: 0, hDis: 0 },
    soc0: 100,
    soc1: 100,
    full: [],
    ...over,
  });
  const at = (date: string, hm: string): number =>
    Date.parse(`${date}T${hm}:00+01:00`) / 1000;
  const start = { ...none, hRest: 0, hChg: 0, hDis: 0 };
  const trip = { ...none, in: 14.24, out: 9.94, hRest: 24, hChg: 9, hDis: 36 };
  const days = (n: number): EffDay[] =>
    Array.from({ length: n + 1 }, (_, i) => {
      const date = `2026-12-0${i + 1}`;
      const sums = i === 0 ? start : trip;
      return day(date, {
        tot: sums,
        full: [{ ts: at(date, '23:30'), at: sums }],
      });
    });

  function open(trips: number, meter = true): SettingsPage {
    const s = openSettings();
    // Only the numbers of the battery, not the rest of tab Systeem.
    s.page.renderDatabase = () => undefined;
    const balance = (): object[] => {
      const { values } = readPlanSettings(s.settings.planSettings);
      const { etaC, etaD, etaDC, ownW, capKwh } = plannerConfig(values).battery;
      const plan = { etaC, etaD, etaDC, ownW, capKwh };
      return [
        {
          batteryId: 'bat',
          name: 'S2400',
          meterName: 'Stekker',
          days: [],
          periods: [],
          eff: efficiencyView(days(trips), plan, 'Europe/Amsterdam'),
        },
      ];
    };
    s.api['GET /recorder/status'] = () => ({
      balance: meter || s.settings.roles ? balance() : [],
    });
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings(s.settings.planSettings),
      device: null,
      solarAdvice: null,
      cold: null,
    });
    return s;
  }
  const taken = (s: SettingsPage): string | undefined =>
    s
      .byId('psGroups')
      .buttons()
      .find(x => x.startsWith('Overnemen'));

  it('follows the stand-by as soon as that is saved', () => {
    const s = open(1);
    s.page.showTab(s.homey, 'settings');
    const before = taken(s);
    expect(before).toMatch(/^Overnemen: \d+ %$/);
    typeIn(s.byId('ps-ownW'), '60');
    expect(s.settings.planSettings).toEqual({ ownW: 60 });
    s.timeouts(); // what stands around the numbers is read again
    const after = taken(s);
    expect(after).toMatch(/^Overnemen: \d+ %$/);
    expect(after).not.toBe(before);
    // The default back: the first number again.
    s.byId('psReset').fire('click');
    expect(s.settings.planSettings).toEqual({});
    s.timeouts();
    expect(taken(s)).toBe(before);
  });

  it('asks for the extra meter when there is none, until it is chosen', () => {
    const s = open(1, false);
    s.page.showTab(s.homey, 'settings');
    const text = (): string => s.byId('psGroups').textContent;
    expect(text()).toContain(nl('settings.plan_settings.eta_no_meter'));
    expect(text()).not.toContain(
      nl('settings.plan_settings.eta_measured_none')
    );
    const ref = { deviceId: 'm', capability: 'measure_power' };
    s.api['GET /roles'] = () => ({
      current: null,
      suggested: { 'battery_meter:bat': [ref] },
      candidates: { 'battery_meter:bat': [{ ...ref, name: 'Stekker' }] },
      batteries: [],
      meters: {},
      history: [],
      grid: null,
    });
    s.page.showTab(s.homey, 'sources');
    s.byId('srcSave').fire('click');
    expect(s.settings.roles).toMatchObject({
      current: { 'battery_meter:bat': [ref] },
    });
    s.page.showTab(s.homey, 'settings');
    expect(text()).not.toContain(nl('settings.plan_settings.eta_no_meter'));
    expect(taken(s)).toBeDefined();
  });

  it('"Eerdere keren" stays open when the page refreshes', () => {
    const s = open(7);
    s.page.showTab(s.homey, 'battery');
    const list = () => s.byId('battEff').querySelector('details')!;
    expect(list().textContent).toContain(fill('settings.eff.older', { n: 3 }));
    expect(list().open).toBe(false);
    list().open = true;
    list().fire('toggle');
    s.intervals();
    s.page.load(s.homey);
    expect(list().open).toBe(true);
    list().open = false;
    list().fire('toggle');
    s.page.load(s.homey);
    expect(list().open).toBe(false);
  });
});

describe('Inzicht, Apparaten', () => {
  const HOUR = 3_600_000;
  const dish = (altMs: number) => {
    const startMs = Date.now() + 8 * HOUR;
    return {
      id: 'dish',
      name: 'Vaatwasser',
      advice: { startMs },
      group: { alt: { startMs: startMs + altMs } },
    };
  };
  const buttons = (altMs: number): string[] => {
    const s = openSettings();
    const card = s.page.el('div');
    s.page.applPlanned(s.homey, card, dish(altMs));
    return card.buttons();
  };

  it('offers the same moment once', () => {
    expect(buttons(0)).toHaveLength(1);
    expect(buttons(2 * HOUR)).toHaveLength(2);
  });

  it('does not say that nothing was measured just after a start', () => {
    const s = openSettings();
    s.api['GET /appliances'] = () => ({
      ready: false,
      views: [],
      settings: { devices: {} },
      usage: null,
      profile: null,
    });
    s.page.showTab(s.homey, 'appliances');
    for (const id of ['usageBase', 'usageUse', 'usageProfile']) {
      expect(s.byId(id).textContent, id).toContain(
        'Is de app net gestart of bijgewerkt?'
      );
      expect(s.byId(id).textContent, id).not.toContain('Nog geen volledige');
    }
  });
});

describe('Inzicht, Apparaten: today, peaks and lamps (0.4.29)', () => {
  const flat = (s: string): string =>
    s
      .split(String.fromCharCode(160))
      .join(' ')
      .split(String.fromCharCode(8209))
      .join('-');
  const at = (text: string): number => Date.parse(text) / 1000;
  const PER = {
    days: 1,
    houseKwh: 6.4,
    eur: 2.1,
    plugs: [
      { id: 'srv', name: 'Servers', kwh: 2.2, eur: 0.7, pct: 34 },
      { id: 'hal', name: 'Hal', kwh: 0.04, eur: 0.01, pct: 1, est: true },
    ],
    restKwh: 1,
    restPct: 16,
    restEur: 0.3,
  };
  const PEAKS = {
    days: 10,
    from: '2026-12-04',
    to: '2026-12-14',
    n: 7,
    kwh: 1.31,
    named: [],
    groups: [
      {
        w: 1850,
        minFrom: 5,
        minTo: 6,
        n: 4,
        kwh: 0.7,
        hours: [13, 18],
        ref: { w: 1908, minutes: 5 },
      },
      {
        w: 2000,
        minFrom: 2,
        minTo: 4,
        n: 2,
        kwh: 0.3,
        hours: [],
        ref: { w: 2002, minutes: 3 },
      },
      {
        w: 1000,
        minFrom: 15,
        minTo: 15,
        n: 1,
        kwh: 0.25,
        hours: [8],
        ref: { w: 1000, minutes: 15 },
      },
    ],
    other: 0,
    last: [
      { t: at('2026-12-14T17:48:00+01:00'), minutes: 5, w: 1939, kwh: 0.162 },
    ],
  };
  const open = (over: object = {}) => {
    const s = openSettings();
    s.api['GET /appliances'] = () => ({
      ready: true,
      views: [{ id: 'srv', name: 'Servers', role: 'fixed', parent: null }],
      settings: { devices: {} },
      usage: {
        days: 1,
        baseW: 142,
        baseKwhYear: 1244,
        baseEurYear: null,
        priceAvg: null,
        baseDate: '2026-12-14',
        basePlugs: [{ name: 'Hal', w: 6, est: true }],
        baseRestW: 100,
        perDay: [],
        yesterday: { ...PER, date: '2026-12-14' },
        week: { ...PER, from: '2026-12-14', to: '2026-12-14' },
      },
      today: {
        ...PER,
        date: '2026-12-15',
        untilS: at('2026-12-15T17:45:00+01:00'),
        gaps: 2,
      },
      peaks: PEAKS,
      lamps: [
        { id: 'hal', name: 'Hal', homeyW: null, nowW: 6 },
        { id: 'tv', name: 'Ledstrip', homeyW: 4.2, nowW: null },
      ],
      profile: null,
      ...over,
      lampSettings: s.settings.lamps,
    });
    s.settings.lamps = (over as { lampSettings?: object }).lampSettings ?? {
      devices: { hal: { w: 6 } },
    };
    s.page.showTab(s.homey, 'appliances');
    return s;
  };
  const read = (s: SettingsPage, id: string): string =>
    flat(s.byId(id).textContent);

  it('a third button "Vandaag", up to the last whole quarter', () => {
    const s = open();
    const buttons = s.byId('usageUse').querySelectorAll('button');
    expect(buttons.map(b => b.textContent)).toContain('Vandaag');
    expect(buttons).toHaveLength(3);
    buttons[0]!.fire('click');
    const text = read(s, 'usageUse');
    expect(text).toContain('di 15-12, tot 17:45.');
    expect(text).toContain('2 kwartieren zonder meting tellen niet mee.');
    expect(text).toContain('Hal · geschat, nu 6 W');
    expect(text).toContain('Geschat: een lamp zonder meter.');
    expect(read(s, 'usageBase')).toContain('Halgeschat');
    const early = open({ today: null });
    early.byId('usageUse').querySelectorAll('button')[0]!.fire('click');
    expect(read(early, 'usageUse')).toContain(
      'Van vandaag is nog geen heel kwartier gemeten.'
    );
  });

  it('the peaks in words, and what to think of', () => {
    const text = read(open(), 'usagePeaks');
    expect(text).toContain('Nagekeken: 04-12 t/m 14-12 (dagen: 10).');
    expect(text).toContain('7 pieken, samen 1,3 kWh');
    expect(text).toContain(
      '± 1.850 W, 5 à 6 minuten: 4 keer in 10 dagen, samen 0,7 kWh, meestal rond 13 en 18 uur.'
    );
    expect(text).toContain(
      '± 2.000 W, 2 tot 4 minuten: 2 keer in 10 dagen, samen 0,3 kWh, op wisselende tijden.'
    );
    expect(text).toContain(
      '± 1.000 W, 15 minuten: 1 keer in 10 dagen, 0,3 kWh, rond 8 uur.'
    );
    expect(text).toContain('ma 14-12 17:48 · ± 1.950 W · 5 minuten');
    expect(text).toContain('Denk aan een waterkoker');
    expect(read(open({ peaks: null }), 'usagePeaks')).toContain(
      'Nog geen dag nagekeken.'
    );
    const none = { ...PEAKS, days: 1, n: 0, kwh: 0, groups: [], last: [] };
    const quiet = read(open({ peaks: none }), 'usagePeaks');
    expect(quiet).toContain('Nagekeken: vr 04-12.');
    expect(quiet).toContain('Geen pieken gevonden');
  });

  it('a group gets a name, which can be changed and taken away', () => {
    const s = open();
    const box = s.byId('usagePeaks');
    const rows = () => box.querySelectorAll('.peak-name');
    expect(rows()).toHaveLength(3);
    const field = () => rows()[0]!.querySelector('input')!;
    expect((field() as unknown as { placeholder: string }).placeholder).toBe(
      'Weet je wat het is?'
    );
    // Nothing typed: nothing is saved.
    rows()[0]!.press('Opslaan');
    expect(s.settings.peakNames).toBeUndefined();
    field().value = ' Waterkoker ';
    field().fire('input');
    s.byId('tab-appliances').fire('input', field());
    expect(s.page.dirtyTab).toBe('appliances');
    const answer = s.api['GET /appliances']!(null) as { peaks: object };
    const known = { name: 'Waterkoker', w: 1908, minutes: 5 };
    s.api['GET /appliances'] = () => ({
      ...answer,
      peakNames: s.settings.peakNames ?? [],
      peaks: {
        ...PEAKS,
        named: [{ ...known, n: 4, kwh: 0.7, meanW: 1850 }],
        groups: PEAKS.groups.slice(1),
        last: [{ ...PEAKS.last[0], name: 'Waterkoker' }],
      },
    });
    rows()[0]!.press('Opslaan');
    expect(s.settings.peakNames).toEqual([known]);
    // Saved, and nothing else was changed: leaving the tab asks nothing.
    expect(s.page.dirtyTab).toBeNull();
    const text = read(s, 'usagePeaks');
    expect(text).toContain(
      'Waterkoker: 4 keer in 10 dagen, samen 0,7 kWh, ± 1.850 W'
    );
    expect(text).toContain(
      'Opgeslagen. Binnen 5 minuten zie je het bij Verbruik per apparaat'
    );
    expect(text).toContain('Nog onbekend');
    expect(text).toContain('ma 14-12 17:48 · Waterkoker · 5 minuten');
    expect(text).not.toContain('± 1.850 W, 5 à 6 minuten');

    const today = s.byId('usageUse').querySelectorAll('button')[0]!;
    today.fire('click');
    expect(read(s, 'usageUse')).toContain('pas na afloop van de dag');

    // Another name: the same power and length; the rest is left alone.
    expect(field().value).toBe('Waterkoker');
    field().value = 'Koffie';
    field().fire('input');
    rows()[0]!.press('Opslaan');
    expect(s.settings.peakNames).toEqual([{ ...known, name: 'Koffie' }]);
    rows()[0]!.press('Weghalen');
    expect(s.settings.peakNames).toEqual([]);
  });

  it('a name that was typed goes with the button of the tab as well', () => {
    const s = open();
    const row = s.byId('usagePeaks').querySelectorAll('.peak-name')[2]!;
    row.querySelector('input')!.value = 'Oven';
    row.querySelector('input')!.fire('input');
    // Saving another one leaves it typed, and the tab asks when left.
    const first = s.byId('usagePeaks').querySelectorAll('.peak-name')[0]!;
    first.querySelector('input')!.value = 'Waterkoker';
    first.querySelector('input')!.fire('input');
    s.byId('tab-appliances').fire('input', first);
    first.press('Opslaan');
    expect(said(s)).toBe('De naam van de piek is opgeslagen.');
    expect(s.page.dirtyTab).toBe('appliances');
    s.timeouts();
    expect(said(s)).toBe(nl('settings.peaks.open'));
    s.byId('ux3BarSave').fire('click');
    expect(s.settings.peakNames).toEqual([
      { name: 'Waterkoker', w: 1908, minutes: 5 },
      { name: 'Oven', w: 1000, minutes: 15 },
    ]);
    expect(said(s)).toBe('De naam van de piek is opgeslagen.');
    expect(s.page.dirtyTab).toBeNull();
  });

  it('only names left, and no more than 10', () => {
    const named = { name: 'Waterkoker', w: 1908, minutes: 5 };
    const only = open({
      peakNames: [named],
      peaks: {
        ...PEAKS,
        named: [
          { ...named, n: 7, kwh: 1.31, meanW: 1900 },
          { name: 'Oven', w: 2500, minutes: 20, n: 0, kwh: 0, meanW: 2500 },
        ],
        groups: [],
      },
    });
    const text = read(only, 'usagePeaks');
    expect(text).toContain('Alle pieken hebben een naam.');
    expect(text).toContain('Oven: niet gezien in 10 dagen, ± 2.500 W');
    expect(text).not.toContain('Nog onbekend');
    expect(text).not.toContain('Denk aan');
    const full = open({
      peakNames: Array.from({ length: 10 }, (_, i) => ({
        ...named,
        w: 1000 + i,
      })),
    });
    expect(read(full, 'usagePeaks')).toContain('Er zijn al 10 namen');
    expect(full.byId('usagePeaks').querySelectorAll('input')).toHaveLength(0);
  });

  // 0.6.4: a new plug may be on what was a peak with a name.
  const KETTLE = { name: 'Waterkoker', w: 1950, minutes: 3 };
  const BEGIN = at('2026-12-10T09:20:00+01:00');
  const ASK = {
    name: 'Waterkoker',
    plug: 'srv',
    plugName: 'Servers',
    since: BEGIN,
    left: 0,
    w: 1985,
    minFrom: 2,
    minTo: 4,
  };
  type Name = {
    name: string;
    w: number;
    minutes: number;
    until?: number;
    plug?: string;
    no?: string[];
  };
  /** The app asks as long as the saved names allow it, as `mayAsk` does. */
  const asking = (names: Name[], ask: object = ASK): SettingsPage => {
    const s = open();
    const first = s.api['GET /appliances']!(null) as object;
    s.settings.peakNames = names;
    s.api['GET /appliances'] = () => {
      const now = s.settings.peakNames as Name[];
      const may =
        now.some(n => n.name === 'Waterkoker' && !n.until) &&
        !now.some(n => n.plug === 'srv' || n.no?.includes('srv'));
      return {
        ...first,
        peakNames: now,
        peaks: {
          ...PEAKS,
          named: now.map(n => ({ ...n, n: 4, kwh: 0.4, meanW: 1950 })),
          ...(may ? { ask } : {}),
        },
      };
    };
    s.page.showTab(s.homey, 'overview');
    s.page.showTab(s.homey, 'appliances');
    s.page.loadAppliances(s.homey);
    return s;
  };
  const QUESTION =
    '“Waterkoker” is sinds do 10-12 niet meer als piek gezien. Stekker “Servers” meet sindsdien ± 2.000 W, 2 tot 4 minuten. Is dat hetzelfde apparaat?';

  it('0.6.4: asks if the new plug is the same device; the fold says so', () => {
    const s = asking([KETTLE]);
    expect(read(s, 'usagePeaks')).toContain(QUESTION);
    expect(read(s, 'applPeaksV')).toBe('7 pieken, samen 1,3 kWh · 1 vraag');
    const box = s.byId('usagePeaks').querySelectorAll('.swap-box');
    expect(box).toHaveLength(1);
    expect(box[0]!.buttons()).toEqual(['Ja', 'Nee']);
    // Nothing is saved by itself.
    expect(s.settings.peakNames).toEqual([KETTLE]);
    // A few are left: then it is not "no longer".
    expect(read(asking([KETTLE], { ...ASK, left: 1 }), 'usagePeaks')).toContain(
      '“Waterkoker” is sinds do 10-12 bijna niet meer als piek gezien.'
    );
    // Without a question nothing of it.
    const none = read(open(), 'usagePeaks');
    expect(none).not.toContain('hetzelfde apparaat');
    expect(read(open(), 'applPeaksV')).toBe('7 pieken, samen 1,3 kWh');
  });

  it('0.6.4: "Nee" is kept with the name, and stays with another name', () => {
    const s = asking([KETTLE, { name: 'Oven', w: 2500, minutes: 20 }]);
    const box = s.byId('usagePeaks');
    box.press('Nee');
    expect(s.settings.peakNames).toEqual([
      { ...KETTLE, no: ['srv'] },
      { name: 'Oven', w: 2500, minutes: 20 },
    ]);
    const text = read(s, 'usagePeaks');
    expect(text).not.toContain('hetzelfde apparaat?');
    expect(text).toContain('Opgeslagen. De app vraagt dit niet nog eens.');
    expect(read(s, 'applPeaksV')).not.toContain('vraag');
    expect(s.page.dirtyTab).toBeNull();
    const row = box.querySelectorAll('.peak-name')[0]!;
    row.querySelector('input')!.value = 'Theepot';
    row.querySelector('input')!.fire('input');
    row.press('Opslaan');
    expect(s.settings.peakNames).toEqual([
      { ...KETTLE, name: 'Theepot', no: ['srv'] },
      { name: 'Oven', w: 2500, minutes: 20 },
    ]);
  });

  it('0.6.4: "Ja" ends the name where the plug began, and can be undone', () => {
    const long = { ...KETTLE, minutes: 6 };
    const oven = { name: 'Oven', w: 2500, minutes: 20 };
    const s = asking([KETTLE, oven, long]);
    const box = s.byId('usagePeaks');
    // A new name typed for it does not count any more.
    box.querySelectorAll('.peak-name')[0]!.querySelector('input')!.value = 'X';
    box
      .querySelectorAll('.peak-name')[0]!
      .querySelector('input')!
      .fire('input');
    box.press('Ja');
    const end = { until: BEGIN, plug: 'srv' };
    // Two sizes with one name are one device. What ended goes last.
    expect(s.settings.peakNames).toEqual([
      oven,
      { ...KETTLE, ...end },
      { ...long, ...end },
    ]);
    expect(s.page.dirtyTab).toBeNull();
    const text = read(s, 'usagePeaks');
    expect(text).not.toContain('hetzelfde apparaat?');
    expect(text).toContain('“Waterkoker” staat nu bij Afgesloten');
    const cut = text.lastIndexOf('Afgesloten');
    const [open0, over] = [text.slice(0, cut), text.slice(cut)];
    expect(open0).toContain('Oven: 4 keer in 10 dagen');
    expect(open0).not.toContain('Waterkoker: ');
    expect(over).toContain(
      'Waterkoker: 4 keer in 10 dagen, samen 0,4 kWh, ± 1.950 W. Stekker “Servers” meet dit apparaat sinds do 10-12.'
    );
    // Another name for an ended one leaves its end alone.
    const row = box.querySelectorAll('.peak-name')[1]!;
    row.querySelector('input')!.value = 'Theepot';
    row.querySelector('input')!.fire('input');
    row.press('Opslaan');
    expect(s.settings.peakNames).toEqual([
      oven,
      { ...KETTLE, ...end, name: 'Theepot' },
      { ...long, ...end },
    ]);
    // A mistake: it counts again, and this plug is not asked about.
    box.press(nl('settings.peaks.ended_undo'));
    expect(s.settings.peakNames).toEqual([
      oven,
      { ...KETTLE, name: 'Theepot', no: ['srv'] },
      { ...long, ...end },
    ]);
  });

  it('0.6.4: an ended name of the same size does not stand in the way', () => {
    const over = { name: 'Oud', w: 1908, minutes: 5, until: BEGIN };
    const full = Array.from({ length: 9 }, (_, i) => ({
      name: `n${i}`,
      w: 1000 + i,
      minutes: 3,
    }));
    const s = asking([...full, over]);
    expect(read(s, 'usagePeaks')).toContain(
      'Een stekker meet dit apparaat sinds do 10-12.'
    );
    const rows = s.byId('usagePeaks').querySelectorAll('.peak-name');
    // Nine names, the ended one, and the three groups without a name.
    expect(rows).toHaveLength(13);
    const input = rows[10]!.querySelector('input')!;
    input.value = 'Nieuw';
    input.fire('input');
    rows[10]!.press('Opslaan');
    const fresh = { name: 'Nieuw', w: 1908, minutes: 5 };
    expect(s.settings.peakNames).toEqual([...full, over, fresh]);
    // Ten that count: no field for another one, and "undo" is refused.
    const box = s.byId('usagePeaks');
    expect(read(s, 'usagePeaks')).toContain('Er zijn al 10 namen');
    expect(box.querySelectorAll('.peak-name')).toHaveLength(11);
    box.press(nl('settings.peaks.ended_undo'));
    expect(s.settings.peakNames).toEqual([...full, over, fresh]);
  });

  it('0.6.4: Homey does not save the answer: the question stays', () => {
    const s = asking([KETTLE]);
    const change = s.api['POST /page/change']!;
    delete s.api['POST /page/change'];
    s.byId('usagePeaks').press('Ja');
    giveUp(s);
    expect(s.settings.peakNames).toEqual([KETTLE]);
    const text = read(s, 'usagePeaks');
    expect(text).toContain('Homey geeft geen antwoord');
    expect(text).toContain(QUESTION);
    s.api['POST /page/change'] = change;
    s.byId('usagePeaks').press('Ja');
    expect(s.settings.peakNames).toMatchObject([{ until: BEGIN }]);
  });

  // 0.7.2: a plug measures nothing any more, and its device goes on.
  const LOST = {
    plug: 'srv',
    plugName: 'Waterkoker',
    since: BEGIN,
    sizes: [{ w: 1950, minutes: 3 }],
    looks: [{ w: 1950, minFrom: 2, minTo: 5 }],
    n: 8,
    days: 3,
    hours: [8, 18],
  };
  type Row = Name & { lost?: string; from?: number; not?: string };
  /** The app asks as long as the saved rows allow it, as `mayAskLost` does. */
  const losing = (rows: Row[], lost: object = LOST): SettingsPage => {
    const s = open();
    const first = s.api['GET /appliances']!(null) as object;
    s.settings.peakNames = rows;
    s.api['GET /appliances'] = () => {
      const now = s.settings.peakNames as Row[];
      const may = !now.some(
        n => (n.lost === 'srv' && !n.until) || n.not === 'srv'
      );
      return {
        ...first,
        peakNames: now,
        peaks: {
          ...PEAKS,
          named: now
            .filter(n => !n.not)
            .map(n => ({ ...n, n: 4, kwh: 0.4, meanW: 1950 })),
          ...(may ? { lost } : {}),
        },
      };
    };
    s.page.showTab(s.homey, 'overview');
    s.page.showTab(s.homey, 'appliances');
    s.page.loadAppliances(s.homey);
    return s;
  };
  const IS_IT =
    'Deze piek lijkt op je “Waterkoker”: ± 1.950 W, 2 tot 5 minuten, meestal rond 8 en 18 uur, op 3 dagen. Zo ging het ook toen zijn stekker nog mat, maar die meet sinds do 10-12 niets meer. Is dat hetzelfde apparaat?';

  it('0.7.2: asks if a peak is the device of a plug that stopped, and why', () => {
    const s = losing([]);
    const text = read(s, 'usagePeaks');
    expect(text).toContain(IS_IT);
    expect(text).toContain(
      'Bij Ja loopt “Waterkoker” door bij Verbruik per apparaat: herkend, niet gemeten.'
    );
    expect(text).not.toContain('Beter is meten');
    expect(read(s, 'applPeaksV')).toBe('7 pieken, samen 1,3 kWh · 1 vraag');
    const box = s.byId('usagePeaks').querySelectorAll('.swap-box');
    expect(box).toHaveLength(1);
    expect(box[0]!.buttons()).toEqual(['Ja', 'Nee']);
    expect(s.settings.peakNames).toEqual([]);
    // A program with two peaks, at any hour.
    const two = {
      ...LOST,
      looks: [
        { w: 2100, minFrom: 19, minTo: 32 },
        { w: 2000, minFrom: 7, minTo: 11 },
      ],
      hours: [],
    };
    expect(read(losing([], two), 'usagePeaks')).toContain(
      'Deze pieken lijken op je “Waterkoker”: ± 2.100 W, 19 tot 32 minuten en ± 2.000 W, 7 tot 11 minuten, op 3 dagen.'
    );
    // The user has it recorded no more: then that is said, and what is better.
    const off = read(losing([], { ...LOST, off: true }), 'usagePeaks');
    expect(off).toContain(
      'toen zijn stekker nog werd opgenomen, maar dat staat sinds do 10-12 uit.'
    );
    expect(off).toContain('vink hem dan aan bij Instellen, Opnemen.');
    // Not shared with this app: it may well measure on.
    const kept = read(losing([], { ...LOST, hidden: true }), 'usagePeaks');
    expect(kept).toContain(
      'maar die deel je niet met deze app; de laatste meting is van do 10-12.'
    );
    expect(kept).toContain('deel hem dan weer met deze app');
    expect(kept).not.toContain('meet sinds');
    // One question at a time: the one about a new plug first.
    const both = asking([KETTLE]);
    const answer = both.api['GET /appliances']!(null) as { peaks: object };
    both.api['GET /appliances'] = () => ({
      ...answer,
      peaks: { ...answer.peaks, lost: LOST },
    });
    both.page.loadAppliances(both.homey);
    expect(read(both, 'usagePeaks')).toContain(QUESTION);
    expect(read(both, 'usagePeaks')).not.toContain('Deze piek lijkt op');
  });

  it('0.7.2: "Ja" gives the peaks the name of the plug, with a way back', () => {
    const oven = { name: 'Oven', w: 2500, minutes: 20 };
    const long = { w: 1950, minutes: 7 };
    const s = losing([oven], { ...LOST, sizes: [...LOST.sizes, long] });
    s.byId('usagePeaks').press('Ja');
    const link = { name: 'Waterkoker', lost: 'srv', from: BEGIN };
    expect(s.settings.peakNames).toEqual([
      oven,
      { ...link, w: 1950, minutes: 3 },
      { ...link, ...long },
    ]);
    const text = read(s, 'usagePeaks');
    expect(text).not.toContain('Deze piek lijkt op');
    expect(text).toContain('Opgeslagen. “Waterkoker” staat nu bij Herkend');
    expect(text).toContain(
      'Waterkoker: 4 keer in 10 dagen, samen 0,4 kWh, ± 1.950 W. Herkend, niet gemeten: van de stekker komt sinds do 10-12 geen meting meer.'
    );
    expect(read(s, 'applPeaksV')).not.toContain('vraag');
    // Undone: both sizes, and it is not asked again.
    s.byId('usagePeaks').press(nl('settings.peaks.ended_undo'));
    const not = { name: '', not: 'srv' };
    expect(s.settings.peakNames).toEqual([
      oven,
      { ...not, w: 1950, minutes: 3 },
      { ...not, ...long },
    ]);
    expect(read(s, 'usagePeaks')).not.toContain('Deze piek lijkt op');
    expect(read(s, 'usagePeaks')).not.toContain('Waterkoker: ');
  });

  it('0.7.2: "Nee" is kept, and the peak can still get a name', () => {
    const s = losing([], { ...LOST, sizes: [{ w: 1908, minutes: 5 }] });
    s.byId('usagePeaks').press('Nee');
    const not = { name: '', w: 1908, minutes: 5, not: 'srv' };
    expect(s.settings.peakNames).toEqual([not]);
    expect(read(s, 'usagePeaks')).toContain(
      'De app vraagt dit niet nog eens. Weet je wat het wel is?'
    );
    // The first group has just that size: its own name, beside the "Nee".
    const row = s.byId('usagePeaks').querySelectorAll('.peak-name')[0]!;
    row.querySelector('input')!.value = 'Koffie';
    row.querySelector('input')!.fire('input');
    row.press('Opslaan');
    expect(s.settings.peakNames).toEqual([
      not,
      { name: 'Koffie', w: 1908, minutes: 5 },
    ]);
  });

  it('0.7.2: such a name taken away is a "Nee"; another name keeps its plug', () => {
    const mine = { ...KETTLE, lost: 'srv', from: BEGIN };
    const s = losing([mine]);
    const row = () => s.byId('usagePeaks').querySelectorAll('.peak-name')[0]!;
    row().querySelector('input')!.value = 'Theepot';
    row().querySelector('input')!.fire('input');
    row().press('Opslaan');
    expect(s.settings.peakNames).toEqual([{ ...mine, name: 'Theepot' }]);
    row().press('Weghalen');
    expect(s.settings.peakNames).toEqual([
      { name: '', w: 1950, minutes: 3, not: 'srv' },
    ]);
    // Ended, as the plug is back, and then said to be on something else.
    const back = losing([{ ...mine, until: BEGIN + 86_400, plug: 'srv' }]);
    expect(read(back, 'usagePeaks')).toContain(
      'Stekker “Servers” meet dit apparaat sinds vr 11-12.'
    );
    back.byId('usagePeaks').press(nl('settings.peaks.ended_undo'));
    expect(back.settings.peakNames).toEqual([{ ...KETTLE, no: ['srv'] }]);
  });

  it('0.7.2: ten names already: "Ja" says so, and nothing is saved', () => {
    const full = Array.from({ length: 10 }, (_, i) => ({
      name: `n${i}`,
      w: 1000 + i,
      minutes: 3,
    }));
    const s = losing(full);
    s.byId('usagePeaks').press('Ja');
    expect(s.settings.peakNames).toEqual(full);
    const text = read(s, 'usagePeaks');
    expect(text).toContain('Er zijn al 10 namen');
    expect(text).toContain(IS_IT);
    s.byId('usagePeaks').press('Nee');
    expect(s.settings.peakNames).toHaveLength(11);
  });

  it('0.7.2: the use of such a device says since when it is not measured', () => {
    const shown = (more: object): string => {
      const kettle = { ...PER.plugs[0], id: 'k', name: 'Waterkoker' };
      const plugs = [{ ...kettle, peak: true, lost: BEGIN, ...more }];
      const per = { ...PER, plugs };
      return read(
        open({
          usage: {
            days: 1,
            baseW: 142,
            basePlugs: [],
            perDay: [],
            yesterday: { ...per, date: '2026-12-14' },
            week: { ...per, from: '2026-12-14', to: '2026-12-14' },
          },
        }),
        'usageUse'
      );
    };
    const text = shown({});
    expect(text).toContain('Waterkoker · herkend, niet gemeten sinds do 10-12');
    expect(text).toContain(
      'Wat het onder de 800 W gebruikt, telt dan niet mee.'
    );
    expect(text).not.toContain('herkend aan het vermogen');
    // The plug measures it again: "since" would say that it still does not.
    const back = shown({ back: BEGIN + 2 * 86_400 });
    expect(back).toContain(
      'Waterkoker · van do 10-12 tot za 12-12 herkend, niet gemeten'
    );
    expect(back).not.toContain('niet gemeten sinds');
  });

  it('the use of a named peak is called recognised, not measured', () => {
    const per = {
      ...PER,
      plugs: [
        ...PER.plugs,
        {
          id: 'peak:Waterkoker',
          name: 'Waterkoker',
          kwh: 0.2,
          eur: 0.07,
          pct: 3,
          peak: true,
        },
      ],
    };
    const s = open();
    s.page.usagePeriod = 'day';
    s.page.renderUsage(s.homey, { baseW: null, yesterday: per, week: per }, []);
    const text = read(s, 'usageUse');
    expect(text).toContain('Waterkoker · herkend aan het vermogen');
    expect(text).toContain('nooit meer dan de rest van het huis');
  });

  it('the watts of a lamp: also while off, and taken over from Homey', () => {
    const lamps = [
      { id: 'a', name: 'A', homeyW: null, homeySet: { w: 4.5, off: 0.5 } },
      { id: 'b', name: 'B', homeyW: null, homeySet: { w: 9 } },
      { id: 'c', name: 'C', homeyW: null, excluded: true },
      { id: 'd', name: 'D', homeyW: null, homeySet: { w: 6, off: 0.4 } },
    ];
    const devices = { d: { w: 6, off: 0.4 } };
    const s = open({ lamps, lampSettings: { devices } });
    const box = s.byId('applLamps');
    const shown = () =>
      box
        .querySelectorAll('button')
        .filter(b => !b.hidden)
        .map(b => flat(b.textContent));
    expect(shown()).toEqual([
      'Overnemen uit Homey: 4,5 W aan · 0,5 W uit',
      'Overnemen uit Homey: 9 W aan',
    ]);
    expect(read(s, 'applLamps')).toContain(
      'in Homey uitgesloten van energie: zit hij achter een stekker die meet?'
    );
    // 0.7.0: that is a tap like the others: stored, with a way back.
    box
      .querySelectorAll('button')
      .find(b => !b.hidden)!
      .fire('click');
    expect(s.settings.lamps).toEqual({
      devices: { d: { w: 6, off: 0.4 }, a: { w: 4.5, off: 0.5 } },
    });
    expect(said(s)).toBe('A: 4,5 W aan · 0,5 W uit. Opgeslagen.');
    expect(s.page.dirtyTab).toBeNull();
    expect(shown()).toHaveLength(1);
    const row = (name: string): FakeEl =>
      box
        .querySelectorAll('tr')
        .find(r => r.querySelector('td div')?.textContent === name)!;
    const watts = (name: string): FakeEl[] =>
      row(name).querySelectorAll('input');
    expect(watts('A').map(i => i.value)).toEqual(['4,5', '0,5']);
    // By hand; more than 20 W while off is not possible.
    typeIn(watts('B')[0]!, '8');
    typeIn(watts('B')[1]!, '35');
    expect(watts('B')[1]!.value).toBe('20');
    // Only the W while off: says what is missing, and is not added.
    typeIn(watts('C')[1]!, '1');
    expect(read(s, 'applLamps')).toContain('vul ook het aantal W op volle');
    const before = JSON.stringify(s.settings.lamps);
    expect(s.page.dirtyTab).toBe('plugs');
    row('C').press(nl('settings.lamps.put'));
    expect(JSON.stringify(s.settings.lamps)).toBe(before);
    expect(said(s)).toContain('vul ook het aantal W op volle sterkte in');
    row('B').press(nl('settings.lamps.put'));
    expect(s.settings.lamps).toEqual({
      devices: {
        a: { w: 4.5, off: 0.5 },
        b: { w: 8, off: 20 },
        d: { w: 6, off: 0.4 },
      },
    });
    // What was typed at C is still there.
    expect(watts('C').map(i => i.value)).toEqual(['', '1']);
  });

  it('the watts per lamp are saved one by one; behind a plug does not count', () => {
    const s = open();
    s.page.showTab(s.homey, 'plugs');
    const box = s.byId('applLamps');
    expect(read(s, 'applLamps')).toContain('Anders telt hij dubbel.');
    expect(read(s, 'applLamps')).toContain('nu 6,0 W (geschat)');
    expect(read(s, 'applLamps')).toContain('Homey schat nu 4,2 W');
    // 0.5.0: the saved lamp (Hal) stands under "Al ingevuld (1)",
    // after the one still to fill in.
    const [tv, , hal] = box.querySelectorAll('input');
    expect(hal!.value).toBe('6');
    typeIn(tv!, '14.5');
    expect(s.settings.lamps).toEqual({ devices: { hal: { w: 6 } } });
    choose(box.querySelectorAll('select')[1]!, 'srv');
    expect(s.settings.lamps).toEqual({
      devices: { hal: { w: 6, parent: 'srv' } },
    });
    expect(read(s, 'applLamps')).toContain(
      'telt niet apart mee, zit al in Servers'
    );
    expect(hal!.disabled).toBe(true);
    // The other one was still being filled in.
    s.timeouts();
    expect(said(s)).toBe(nl('settings.lamps.open'));
    s.byId('ux3BarSave').fire('click');
    expect(s.settings.lamps).toEqual({
      devices: { hal: { w: 6, parent: 'srv' }, tv: { w: 14.5 } },
    });
    // Emptied: the lamp is out again.
    const all = box.querySelectorAll('input');
    typeIn(
      all.find(i => i.value === '14,5')!,
      ''
    );
    expect(s.settings.lamps).toEqual({
      devices: { hal: { w: 6, parent: 'srv' } },
    });
    expect(read(open({ lamps: [] }), 'applLamps')).toContain(
      'Homey heeft geen lampen zonder meter.'
    );
    expect(read(open({ lamps: null }), 'applLamps')).toContain(
      'na het eerste plan'
    );
  });

  it('Hulp, Systeem shows the names Homey uses', () => {
    const s = openSettings();
    s.page.lastShadow = {
      status: {
        lamps: {
          list: [{ id: 'hal', name: 'Hal', homeyW: 4 }],
          energyKeys: ['W', 'batteries'],
          bothSet: 1,
        },
      },
    };
    s.page.renderLampProbe(s.homey);
    expect(read(s, 'lampProbe')).toContain('(energyObj): W, batteries');
    expect(read(s, 'lampProbe')).toContain('gevonden bij 1 van de 1 lampen');
  });
});

describe('Inzicht, Apparaten: what the cards say (0.4.28)', () => {
  const flat = (s: string): string =>
    s
      .split(String.fromCharCode(160))
      .join(' ')
      .split(String.fromCharCode(8209))
      .join('-');
  // The nights and the days of the owner on 15-12.
  const NIGHTS: Array<[string, number]> = [
    ['2026-12-08', 138],
    ['2026-12-09', 142],
    ['2026-12-10', 142],
    ['2026-12-11', 138],
    ['2026-12-12', 218],
    ['2026-12-13', 222],
    ['2026-12-14', 137],
  ];
  const PER = {
    days: 6,
    houseKwh: 56.2,
    eur: 21.16,
    plugs: [{ id: 'kh', name: 'Kitchen', kwh: 4.52, eur: 17.92, pct: 8 }],
    restKwh: 8.34,
    restPct: 15,
    restEur: 3.24,
  };
  const USAGE = {
    days: 7,
    baseW: 142,
    baseKwhYear: 1244,
    baseEurYear: 448,
    priceAvg: 0.361,
    baseDate: '2026-12-10',
    basePlugs: [],
    baseRestW: 142,
    perDay: NIGHTS.map(([date, baseW]) => ({ date, baseW })),
    yesterday: { ...PER, days: 1, date: '2026-12-14' },
    week: {
      ...PER,
      from: '2026-12-08',
      to: '2026-12-14',
      missing: ['2026-12-13'],
    },
  };
  const hours = (map: Record<number, number>): number[] =>
    Array.from({ length: 24 }, (_, h) => map[h] ?? 0);
  const LEARN = {
    n: 7,
    kwh: 1.43,
    quarters: 5,
    shape: [],
    peakW: 2292,
    startHours: hours({ 4: 2, 10: 3, 12: 1 }),
    perWeek: 1.8,
    last: null,
  };
  const open = (learn: object = LEARN, usage: object = USAGE) => {
    const s = openSettings();
    s.api['GET /appliances'] = () => ({
      ready: true,
      views: [
        {
          id: 'wm',
          name: 'Wasmachine',
          role: 'shift',
          parent: null,
          learn,
          advice: null,
          hours: null,
        },
      ],
      settings: { devices: {} },
      usage,
      profile: {
        werkdag: Array<number>(24).fill(300),
        weekend: Array<number>(24).fill(1150),
        last: null,
        n: { werkdag: 11, weekend: 4 },
        kwh: { werkdag: 10.4, weekend: 10.7 },
        insights: 0,
      },
    });
    s.page.showTab(s.homey, 'appliances');
    return s;
  };
  const read = (s: SettingsPage, id: string): string =>
    flat(s.byId(id).textContent);

  it('the bars of the nights are as high as their numbers', () => {
    const bars = open().byId('usageBase').querySelectorAll('.bar');
    const high = bars.map(b => {
      expect(b.style.height).toMatch(/^[\d.]+em$/);
      return parseFloat(b.style.height!);
    });
    const top = Math.max(...high);
    expect(high.map(h => Math.round((h / top) * 100))).toEqual(
      NIGHTS.map(([, w]) => Math.round((w / 222) * 100))
    );
    // 138 W against 222 W.
    expect(Math.round((high[0]! / high[5]!) * 100)).toBe(62);
  });

  it('says which days count, and the amount for the rest', () => {
    const s = open();
    expect(read(s, 'usageUse')).toContain(
      '08-12 t/m 14-12, zonder zo 13-12 (te weinig metingen)'
    );
    expect(read(s, 'usageUse')).toContain('8,34 kWh · € 3,24 · 15 %');
    expect(read(s, 'usageUse')).toContain('niets gebruikte');
    const whole = { ...USAGE, week: { ...USAGE.week, missing: [] } };
    expect(read(open(LEARN, whole), 'usageUse')).not.toContain('zonder zo');
    const bare = { ...USAGE, week: { ...USAGE.week, restEur: null } };
    expect(read(open(LEARN, bare), 'usageUse')).toContain('8,34 kWh · 15 %');
  });

  it('what the outline means, and whose price it is', () => {
    const s = open();
    expect(read(s, 'usageBase')).toContain(
      '± € 448 per jaar, met de prijs van de laatste dagen (gem. € 0,361 per kWh)'
    );
    expect(read(s, 'usageBase')).toContain('Omlijnd: de middelste nacht');
    s.byId('usageBase').querySelectorAll('.use-night')[5]!.fire('click');
    expect(read(s, 'usageBase')).toContain(
      'Omlijnd: de nacht die je koos; het getal bovenaan komt van 10-12, de middelste nacht.'
    );
  });

  it('the busiest quarter, and when it usually starts', () => {
    expect(read(open(), 'applAdvice')).toContain(
      '7 beurten in 28 dagen (± 1,8 per week): meestal 1,43 kWh in ± 1 u 15 min, drukste kwartier ± 2.300 W; meestal gestart tussen 10 en 11 uur of tussen 4 en 5 uur.'
    );
    // Two hours in a row are one; a small device rounds finer.
    expect(
      read(
        open({ ...LEARN, peakW: 364, startHours: hours({ 17: 9, 18: 12 }) }),
        'applAdvice'
      )
    ).toContain(
      'drukste kwartier ± 360 W; meestal gestart tussen 17 en 19 uur.'
    );
    // Only hour means so far: no busiest quarter to name.
    expect(read(open({ ...LEARN, hourly: true }), 'applAdvice')).not.toContain(
      'kwartier ±'
    );
  });

  it('0.6.9: the days with data, and how long a run takes', () => {
    const s = open({ ...LEARN, days: 14, perWeek: 3.5, runQ: 4 });
    expect(read(s, 'applAdvice')).toContain(
      '7 beurten in 14 dagen (± 3,5 per week): meestal 1,43 kWh in ± 1 u,'
    );
    expect(read(s, 'applDevices')).toContain('7 beurten in 14 dagen, meestal');
    const one = open({ ...LEARN, n: 1, days: 1, runQ: 4 });
    expect(read(one, 'applAdvice')).toContain('1 beurt in 1 dag: ');
  });

  it('one run, and kWh per run', () => {
    expect(read(open(), 'applDevices')).toContain(
      '7 beurten in 28 dagen, meestal 1,43 kWh per beurt'
    );
    const one = open({
      ...LEARN,
      n: 1,
      kwh: 4.03,
      startHours: hours({ 9: 1 }),
    });
    expect(read(one, 'applDevices')).toContain('1 beurt in 28 dagen, 4,03 kWh');
    expect(read(one, 'applAdvice')).toContain(
      '1 beurt in 28 dagen: 4,03 kWh in ± 1 u 15 min, drukste kwartier ± 2.300 W; gestart tussen 9 en 10 uur.'
    );
  });

  it('the unit at the top of the axis, a dashed mark for the weekend', () => {
    const box = open().byId('usageProfile');
    const axis = box.querySelectorAll('text').map(x => x.textContent);
    expect(axis[0]).toBe('1.200 W');
    expect(axis).not.toContain('W');
    expect(box.querySelectorAll('.ov-dash')).toHaveLength(1);
  });
});

describe('the solar advice', () => {
  // 20 days on which 100 % was the cheapest.
  const list: ReplayDay[] = Array.from({ length: 20 }, (_, i) => ({
    date: `2026-11-${String(i + 1).padStart(2, '0')}`,
    net: { '50': 1.05, '75': 1.025, '100': 1, '125': 1.025 },
  }));
  const said = (pct: number, short = false): string => {
    const s = openSettings();
    return s.page.solarEuroText(s.homey, euroAdvice(list, pct), short);
  };

  it('names the cheapest percentage when the setting lies beside it', () => {
    expect(said(90)).toBe(
      fill('settings.solar_advice.euro_near', { cur: 90, best: 100, n: 20 })
    );
    expect(said(100)).toBe(
      fill('settings.solar_advice.euro_best', { cur: 100, n: 20 })
    );
    // Under the setting itself the short advice stays the same.
    expect(said(90, true)).toBe(
      fill('settings.solar_advice.short_keep', { cur: 90 })
    );
  });
});

describe('what the plan will do (tab Vandaag)', () => {
  const EVENING = '15-12 18:30-00:00 SELF 10%';
  const DAY = '16-12 00:00-00:00 SELF 10%';
  const status = (blocks: string[], noCharge: object | null) => ({
    lastRunAt: Date.parse('2026-12-15T17:35:00Z'),
    last: {
      a0: 'SELF',
      soc0: 16,
      soc: 18,
      min: 10,
      n: 118,
      cellT: null,
      prof: 'w11 e6',
      blocks: blocks.join(' · '),
      cost: 3.41,
      refCost: 3.41,
      net: 3.41,
      refNet: 3.41,
    },
    reasons: [
      'het huis vraagt ± 2,2 kWh (gem. € 0,33); de accu levert daarvan ± 0,5 kWh, de rest komt uit het net',
    ],
    noCharge,
  });
  const WHY = {
    until: '2026-12-16',
    low: 0.2649,
    loss: 0.3199,
    min: 0.344,
    high: 0.3401,
  };
  const shown = (blocks: string[], noCharge: object | null): string => {
    const s = openSettings();
    const r = { status: status(blocks, noCharge) };
    s.page.renderShadow(s.homey, r);
    s.page.renderOverview(s.homey, r);
    return today(s)
      .textContent.replace(/\u00a0/g, ' ')
      .replace(/\u2011/g, '-');
  };
  const SENTENCE =
    'Laden uit het net loont tot en met wo 16-12 niet. Het goedkoopste ' +
    'kwartier kost € 0,265 per kWh; na het verlies van laden en ontladen is ' +
    'dat € 0,320 (met de minimale winst erbij € 0,344). Daarna kost stroom ' +
    'hooguit € 0,340.';

  it('midnight is 24:00, a whole day says so, and why it does not charge', () => {
    const text = shown([EVENING, DAY], WHY);
    // 0.5.0: one line per block, under a heading per day.
    expect(text).toContain('18:30–24:00 · naar 10 %');
    expect(text).toContain('de hele dag · naar 10 %');
    expect(text).not.toContain('00:00');
    // 0.7.0: one sheet, so once.
    expect(text.split(SENTENCE)).toHaveLength(2);
    expect(text.split('18:30–24:00')).toHaveLength(2);
    expect(shown([EVENING, DAY], null)).not.toContain('loont');
    // Without a minimum profit it is not named.
    expect(shown([DAY], { ...WHY, min: null })).toContain(
      'is dat € 0,320. Daarna'
    );
  });

  it('keeps € and its amount on one line in a reason', () => {
    const s = openSettings();
    const li = s.page.blockEl(s.homey, EVENING, null, 10, 18, 'gem. € 0,33');
    expect(li.textContent).toContain('gem. €\u00a00,33');
  });
});

describe('the texts', () => {
  const read = (lang: string): string =>
    readFileSync(`locales/${lang}.json`, 'utf8');
  const keys = (o: object, at = ''): string[] =>
    Object.entries(o).flatMap(([k, v]) =>
      typeof v === 'object' ? keys(v as object, `${at}${k}.`) : [at + k]
    );

  it('has every text in Dutch and in English', () => {
    expect(keys(JSON.parse(read('en')))).toEqual(keys(JSON.parse(read('nl'))));
  });

  it.each(['nl', 'en'])('shows no names from the code (%s)', lang => {
    // Decisions, sessions, other scripts, capabilities.
    expect(read(lang)).not.toMatch(
      /\bB\d{3}\b|\bS\d{2}\b|S-spoor|ems-(plan|exec|guard)|aecc_|PBTH/
    );
  });

  it('names the tabs as they are called', () => {
    for (const lang of ['nl', 'en']) {
      const t = JSON.parse(read(lang)).settings;
      expect(t.planes.intro).toContain(`(${t.tab_sun})`);
    }
  });
});

describe('who steered the battery: a period without a day (0.4.29)', () => {
  it('stands there on one line, with the reason', () => {
    const s = openSettings();
    const empty = {
      dates: [],
      mixed: 0,
      measured: null,
      worseDays: [],
      criteria: {},
    };
    s.page.renderSteering(s.homey, {
      report: {
        periods: [
          {
            ...empty,
            label: 'de app (Live)',
            from: '2026-12-19 00:00',
            to: null,
            empty: 'future',
          },
          {
            ...empty,
            label: 'handmatig',
            from: '2026-12-15 09:00',
            to: '2026-12-19 00:00',
            empty: 'none',
          },
          {
            ...empty,
            label: 'Oude scripts',
            from: '2026-10-01 00:00',
            to: '2026-11-29 00:00',
            empty: 'before',
            firstDay: '2026-12-06',
          },
        ],
      },
    });
    const lines = s
      .byId('steering')
      .querySelectorAll('.steer-period')
      .map(x => x.textContent.split(String.fromCharCode(8209)).join('-'));
    expect(lines).toEqual([
      'de app (Live): begint pas op 19-12.',
      'handmatig · 15-12 09:00 – 19-12 00:00: nog geen volle dag uitgerekend.',
      'Oude scripts · 01-10 00:00 – 29-11 00:00: de app had toen nog geen uitgerekende dagen; de eerste is 06-12.',
    ]);
  });
});
