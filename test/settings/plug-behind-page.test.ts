import { describe, expect, it } from 'vitest';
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
 * 0.6.10 on the page: the question what a new plug sits behind, the new plug
 * in the list of the battery's group, and what sits behind a plug under it
 * in Sluipverbruik and Verbruik per apparaat.
 */

const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const text = (key: string, map: Record<string, string> = {}): string =>
  Object.keys(map).reduce(
    (acc, k) => acc.split(`{${k}}`).join(map[k]!),
    nl('settings.' + key)
  );
const view = (id: string, name: string, parent: string | null = null) => ({
  id,
  name,
  role: 'fixed',
  parent,
  className: null,
  learn: null,
  advice: null,
  hours: { werkdag: [], weekend: [] },
  text: null,
  nowW: 0,
});
type Devices = Record<string, { parent?: string }>;

function open(over: Record<string, unknown> = {}): SettingsPage {
  const s = openSettings({ nested: true });
  if (over.settings) s.settings.appliances = over.settings;
  s.api['GET /appliances'] = () => ({
    ready: true,
    planned: [],
    views: [view('srv', 'Servers'), view('desk', 'Desk'), view('tv', 'TV')],
    unrecorded: [
      { id: 'boiler', name: 'Boiler' },
      { id: 'lamp', name: 'Lamp' },
    ],
    hidden: [],
    groupPlugs: ['srv'],
    groupShared: true,
    usage: null,
    profile: null,
    holidays: [],
    ...over,
    settings: s.settings.appliances ?? { devices: {} },
  });
  s.page.showTab(s.homey, 'appliances');
  return s;
}
const record = (s: SettingsPage, name: string): void =>
  s
    .byId('applAdvice')
    .querySelectorAll('button')
    .find(
      b =>
        b.attrs['aria-label'] === `${nl('settings.appl.unrec_button')}: ${name}`
    )!
    .click();
const asks = (s: SettingsPage): FakeEl[] =>
  s.byId('applAdvice').querySelectorAll('.behind-ask');
const options = (box: FakeEl): string[] =>
  box.querySelectorAll('option').map(o => o.textContent);
const choose = (box: FakeEl, value: string): void => {
  const sel = box.querySelector('select')!;
  sel.value = value;
  sel.fire('change');
};
const devices = (s: SettingsPage): Devices =>
  (s.settings.appliances as { devices: Devices } | undefined)?.devices ?? {};
const groupAsk = (s: SettingsPage): FakeEl | null =>
  s.byId('applAdvice').querySelector('#applGroupAsk');

describe('a new plug: does it sit behind another one? (0.6.10)', () => {
  it('asks right after “Opnemen”, and not yet about the group', () => {
    const s = open();
    expect(asks(s)).toEqual([]);
    record(s, 'Boiler');
    expect(asks(s)).toHaveLength(1);
    expect(asks(s)[0]!.textContent).toContain(
      text('appl.behind_ask', { name: 'Boiler' })
    );
    expect(options(asks(s)[0]!)).toEqual([
      nl('settings.appl.behind_pick'),
      nl('settings.appl.behind_no'),
      'Desk',
      'Servers',
      'TV',
    ]);
    expect(groupAsk(s)).toBeNull();
  });

  it('saves the field of “Zit achter” at once, next to what is there', () => {
    const s = open();
    s.settings.appliances = { devices: { srv: { role: 'fixed' } } };
    record(s, 'Boiler');
    choose(asks(s)[0]!, 'srv');
    expect(s.settings.appliances).toEqual({
      devices: { srv: { role: 'fixed' }, boiler: { parent: 'srv' } },
    });
    expect(asks(s)[0]!.querySelector('select')!.value).toBe('srv');
    // Saved already: leaving the tab asks nothing.
    expect(s.page.dirtyTab).toBeNull();
    // 0.7.0: with a way back, at the bottom of the page.
    expect(said(s)).toContain(
      text('appl.behind_set', { name: 'Boiler', front: 'Servers' })
    );
    takeBack(s);
    expect(s.settings.appliances).toEqual({
      devices: { srv: { role: 'fixed' } },
    });
    expect(asks(s)[0]!.querySelector('select')!.value).toBe('');
  });

  it('the one in front is on the group, or not: nothing to tick', () => {
    const s = open();
    record(s, 'Boiler');
    choose(asks(s)[0]!, 'srv');
    const both = { name: 'Boiler', front: 'Servers' };
    expect(asks(s)[0]!.textContent).toContain(
      `${text('appl.behind_set', both)} ${text('appl.behind_group', both)}`
    );
    choose(asks(s)[0]!, 'tv');
    expect(asks(s)[0]!.textContent).toContain(
      text('appl.behind_no_group', { name: 'Boiler', front: 'TV' })
    );
    expect(groupAsk(s)).toBeNull();
  });

  it('on the group by a plug further in front', () => {
    const s = open({ settings: { devices: { desk: { parent: 'srv' } } } });
    record(s, 'Boiler');
    choose(asks(s)[0]!, 'desk');
    expect(asks(s)[0]!.textContent).toContain(
      `${text('appl.behind_set', { name: 'Boiler', front: 'Desk' })} ` +
        text('appl.behind_group', { front: 'Servers' })
    );
  });

  it('"Nee": then the question about the group, with the way there', () => {
    const s = open();
    record(s, 'Boiler');
    choose(asks(s)[0]!, 'no');
    expect(devices(s)).toEqual({});
    expect(read(groupAsk(s)!.textContent)).toContain(
      nl('settings.appl.group_ask')
    );
    // Changed of mind, and back.
    choose(asks(s)[0]!, 'tv');
    expect(devices(s).boiler).toEqual({ parent: 'tv' });
    expect(groupAsk(s)).toBeNull();
    choose(asks(s)[0]!, 'no');
    expect(devices(s).boiler!.parent).toBeUndefined();
    expect(groupAsk(s)).not.toBeNull();
  });

  it('on the group already, and then behind one that is not: take it off', () => {
    const s = open({ groupPlugs: ['srv', 'boiler'] });
    record(s, 'Boiler');
    choose(asks(s)[0]!, 'tv');
    const said = asks(s)[0]!.textContent;
    expect(said).toContain(
      text('appl.behind_ticked', { name: 'Boiler', front: 'TV' })
    );
    expect(said).not.toContain(
      text('appl.behind_no_group', { name: 'Boiler', front: 'TV' })
    );
    // Behind one that is on it: counted there, nothing to do.
    choose(asks(s)[0]!, 'srv');
    expect(asks(s)[0]!.textContent).toContain(
      text('appl.behind_group', { front: 'Servers' })
    );
  });

  it('the one in front is hidden: by its name; gone: nothing is said of it', () => {
    const at = (parent: string): string => {
      const s = open({
        settings: {
          devices: { boiler: { parent }, tv: { hidden: true } },
        },
      });
      record(s, 'Boiler');
      const box = asks(s)[0]!;
      expect(box.querySelector('select')!.value).toBe(parent);
      return box.textContent;
    };
    expect(at('tv')).toContain(
      text('appl.behind_no_group', { name: 'Boiler', front: 'TV' })
    );
    const gone = at('gone');
    expect(gone).toContain(nl('settings.lamps.parent_lost'));
    expect(gone).not.toContain('Opgeslagen');
  });

  // Until 0.6.11 the other question waited: each saved the whole setting.
  it('two answers right after each other are both kept', () => {
    const s = open();
    record(s, 'Boiler');
    record(s, 'Lamp');
    const change = s.api['POST /page/change']!;
    // The first one has to be asked again; the second waits for it.
    delete s.api['POST /page/change'];
    choose(asks(s)[0]!, 'srv');
    choose(asks(s)[1]!, 'tv');
    expect(devices(s)).toEqual({});
    s.api['POST /page/change'] = change;
    s.timeouts();
    expect(devices(s)).toEqual({
      boiler: { parent: 'srv' },
      lamp: { parent: 'tv' },
    });
  });

  it('without a group: only what it sits behind', () => {
    const s = open({ groupShared: false, groupPlugs: [] });
    record(s, 'Boiler');
    choose(asks(s)[0]!, 'srv');
    expect(asks(s)[0]!.textContent).not.toContain('Groep van de accu');
    choose(asks(s)[0]!, 'no');
    expect(groupAsk(s)).toBeNull();
  });

  it('no other plug to sit behind: straight to the group', () => {
    const s = open({ views: [], groupPlugs: [] });
    record(s, 'Boiler');
    expect(asks(s)[0]!.querySelector('select')).toBeNull();
    expect(groupAsk(s)).not.toBeNull();
  });

  it('no answer of Homey: nothing is claimed, and it can be tried again', () => {
    const s = open();
    record(s, 'Boiler');
    const change = s.api['POST /page/change']!;
    delete s.api['POST /page/change'];
    choose(asks(s)[0]!, 'srv');
    giveUp(s);
    expect(said(s)).toContain(nl('settings.change.why_no_answer'));
    expect(asks(s)[0]!.textContent).not.toContain('Opgeslagen');
    expect(asks(s)[0]!.querySelector('select')!.value).toBe('');
    expect(devices(s)).toEqual({});
    s.api['POST /page/change'] = change;
    choose(asks(s)[0]!, 'srv');
    expect(devices(s).boiler).toEqual({ parent: 'srv' });
    expect(asks(s)[0]!.querySelector('.bad')).toBeNull();
  });
});

describe('no plugs in a circle (0.6.10)', () => {
  it('the question does not offer what sits behind the plug itself', () => {
    const s = open({
      settings: {
        devices: { desk: { parent: 'boiler' }, tv: { parent: 'desk' } },
      },
    });
    record(s, 'Boiler');
    expect(options(asks(s)[0]!).slice(2)).toEqual(['Servers']);
  });

  it('two new plugs: behind each other one way only', () => {
    const s = open();
    record(s, 'Boiler');
    record(s, 'Lamp');
    choose(asks(s)[0]!, 'lamp');
    expect(options(asks(s)[0]!)).toContain('Lamp');
    expect(options(asks(s)[1]!)).not.toContain('Boiler');
  });

  it('changed on another phone meanwhile: refused, and it says why', () => {
    const s = open();
    record(s, 'Boiler');
    s.settings.appliances = { devices: { srv: { parent: 'boiler' } } };
    choose(asks(s)[0]!, 'srv');
    expect(devices(s)).toEqual({ srv: { parent: 'boiler' } });
    expect(said(s)).toBe(
      text('appl.behind_ring', { name: 'Boiler', front: 'Servers' })
    );
    expect(asks(s)[0]!.querySelector('select')!.value).toBe('');
  });

  it('“Zit achter” in the list: what would close a circle is off, at once', () => {
    const s = open();
    const selects = s
      .byId('applDevices')
      .querySelectorAll('select')
      .filter(x =>
        x.attrs['aria-label']?.endsWith(nl('settings.appl.col_parent'))
      );
    const off = (): string[][] =>
      selects.map(x =>
        x
          .querySelectorAll('option')
          .filter(o => o.disabled)
          .map(o => o.value)
      );
    expect(off()).toEqual([[], [], []]);
    // Servers behind Desk, Desk behind TV.
    selects[0]!.value = 'desk';
    selects[0]!.fire('change');
    selects[1]!.value = 'tv';
    selects[1]!.fire('change');
    expect(off()).toEqual([[], ['srv'], ['srv', 'desk']]);
    selects[0]!.value = '';
    selects[0]!.fire('change');
    expect(off()).toEqual([[], [], ['desk']]);
  });
});

describe('a new plug in the list of the battery’s circuit (0.6.10)', () => {
  type Row = { id: string; name: string; nowW: number | null; fresh?: true };
  const NEW: Row = { id: 'boiler', name: 'Boiler', nowW: null, fresh: true };
  function group(plugs: Row[], saved: string[]) {
    const s = openSettings();
    const list = { plugs };
    s.settings.emsGroup = {
      shared: true,
      amps: 16,
      plugs: saved,
      intervene: false,
    };
    s.api['GET /group'] = () => ({
      settings: s.settings.emsGroup,
      plugs: list.plugs,
      view: null,
    });
    s.page.showTab(s.homey, 'schedule');
    const rows = (): string[] =>
      s
        .byId('grpPlugs')
        .querySelectorAll('label')
        .map(l => read(l.textContent).trim());
    const tick = (id: string, on: boolean): void => {
      const box = s
        .byId('grpPlugs')
        .querySelectorAll('input')
        .find(x => x.value === id)!;
      box.checked = on;
      s.byId('grpCard').fire('change', box);
      s.timeouts();
    };
    const now = (): string[] =>
      (s.settings.emsGroup as { plugs: string[] }).plugs;
    return { s, list, rows, tick, now };
  }
  const WASH: Row = { id: 'wash', name: 'Washer', nowW: 3 };

  it('comes in while the card is open, what was ticked stays ticked', () => {
    const g = group([WASH], ['wash']);
    expect(g.rows()).toEqual(['Washer · nu 3 W']);
    g.list.plugs = [NEW, WASH];
    g.s.intervals();
    expect(g.rows()).toEqual(['Boiler', 'Washer · nu 3 W']);
    g.tick('boiler', true);
    expect([...g.now()].sort()).toEqual(['boiler', 'wash']);
    // Its first power shows, the tick stays.
    g.list.plugs = [{ ...NEW, nowW: 6 }, WASH];
    g.s.intervals();
    expect(g.rows()[0]).toBe('Boiler · nu 6 W');
    g.tick('wash', false);
    expect(g.now()).toEqual(['boiler']);
  });

  it('ticked on another device meanwhile: its box is ticked here too', () => {
    const g = group([WASH], ['wash']);
    (g.s.settings.emsGroup as { plugs: string[] }).plugs = ['wash', 'boiler'];
    g.list.plugs = [NEW, WASH];
    g.s.intervals();
    // Another choice here does not take it off the group.
    g.tick('wash', false);
    expect(g.now()).toEqual(['boiler']);
  });

  it('as the only one in the list, saving keeps the plugs without a box', () => {
    const g = group([NEW], ['gone']);
    g.tick('boiler', true);
    expect(g.now()).toEqual(['gone', 'boiler']);
    g.tick('boiler', false);
    expect(g.now()).toEqual(['gone']);
  });

  it('the way there from the question reads the list again', () => {
    const s = open();
    let asked = 0;
    s.api['GET /group'] = () => {
      asked++;
      return {
        settings: { shared: true, amps: 16, plugs: [], intervene: false },
        plugs: [NEW],
        view: null,
      };
    };
    record(s, 'Boiler');
    choose(asks(s)[0]!, 'no');
    groupAsk(s)!.querySelector('button')!.click();
    expect(asked).toBe(1);
    expect(s.byId('grpPlugs').textContent).toContain('Boiler');
  });
});

describe('what sits behind a plug, under it (0.6.10)', () => {
  const lines = (box: FakeEl): string[] =>
    box.querySelectorAll('.use-behind').map(x => read(x.textContent));
  const part = (name: string, v: number, eur?: number) => ({
    id: name,
    name,
    v,
    eur,
  });
  function lists(settings: unknown = { devices: {} }): SettingsPage {
    const period = {
      days: 1,
      houseKwh: 10,
      eur: 3,
      restKwh: 8,
      restPct: 80,
      restEur: 2.4,
      date: '2026-12-22',
      plugs: [
        {
          id: 'srv',
          name: 'Servers',
          kwh: 2,
          eur: 0.6,
          pct: 20,
          behind: [
            {
              name: 'Servers',
              list: [part('Boiler', 0.14, 0.04), part('Lamp', 0, 0)],
            },
            { name: 'Boiler', list: [part('Pump', 0.1, 0.03)] },
          ],
        },
      ],
      loose: [{ name: 'Desk', odd: true, list: [part('Clock', 0.05, 0.02)] }],
    };
    return open({
      settings,
      today: period,
      usage: {
        days: 1,
        baseW: 100,
        baseKwhYear: 876,
        baseEurYear: null,
        priceAvg: null,
        baseDate: '2026-12-22',
        basePlugs: [],
        baseRestW: 40,
        perDay: [
          {
            date: '2026-12-22',
            baseW: 100,
            restW: 40,
            plugs: [
              {
                name: 'Servers',
                w: 60,
                behind: [
                  {
                    name: 'Servers',
                    list: [part('Boiler', 6), part('Lamp', 0)],
                  },
                ],
              },
            ],
          },
        ],
        yesterday: period,
        week: period,
      },
    });
  }

  it('Sluipverbruik: W', () => {
    expect(lines(lists().byId('usageBase'))).toEqual(['waarvan Boiler 6 W']);
  });

  it('Verbruik: kWh and euros, for each period, also deeper and not right', () => {
    const s = lists();
    const want = [
      'waarvan Boiler 0,14 kWh (€ 0,04)',
      'daarvan achter Boiler: Pump 0,10 kWh (€ 0,03)',
      text('usage.behind_odd', {
        name: 'Desk',
        list: 'Clock 0,05 kWh (€ 0,02)',
      }),
    ];
    for (const at of [0, 1, 2]) {
      s.byId('usageUse').querySelectorAll('button')[at]!.click();
      expect(lines(s.byId('usageUse'))).toEqual(want);
    }
    // No rows of their own.
    expect(s.byId('usageUse').querySelectorAll('.use-row')).toHaveLength(2);
  });

  it('0.6.11: what would show as 0 is not named, hidden or not', () => {
    const s = lists({ devices: { Lamp: { hidden: true } } });
    expect(lines(s.byId('usageBase'))).toEqual(['waarvan Boiler 6 W']);
  });

  it('0.6.11: nothing behind it used anything: no line at all', () => {
    const s = lists({ devices: {} });
    const say = (v: number, least: number): string[] => {
      const box = s.page.el('div');
      s.page.behindRows(
        s.homey,
        box,
        [{ name: 'Servers', list: [part('Lamp', v)] }],
        (p: { v: number }) => `${p.v}`,
        least
      );
      return lines(box);
    };
    expect(say(0.004, 0.005)).toEqual([]); // "0,00 kWh"
    expect(say(0.006, 0.005)).toEqual(['waarvan Lamp 0.006']); // "0,01 kWh"
    expect(say(0.4, 0.5)).toEqual([]); // "0 W"
  });
});
