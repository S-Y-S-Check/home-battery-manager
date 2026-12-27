import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  choose,
  nl,
  openSettings,
  said,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.5.7 on the page. Tab Apparaten: a plug can be hidden
 * (saved at once into the devices' setting), a closed line "Verborgen
 * apparaten (n)" shows it again, and a plug ticked on the battery's group
 * says that it keeps counting there. Tab Meldingen: per device that can
 * wait whether it gets the advice. Long lists show their biggest five.
 */

const NBSP = String.fromCharCode(160);
const plain = (s: string): string => s.split(NBSP).join(' ');
const ds = (k: string, map: Record<string, unknown> = {}): string =>
  Object.keys(map).reduce(
    (acc, key) => acc.split(`{${key}}`).join(String(map[key])),
    nl('settings.devshow.' + k)
  );

const view = (id: string, name: string, role: string): unknown => ({
  id,
  name,
  role,
  parent: null,
  className: null,
  learn: null,
  advice: null,
  hours: { werkdag: [], weekend: [] },
  text: null,
  nowW: 0,
});
const plugs = (n: number): unknown[] =>
  Array.from({ length: n }, (_, i) => ({
    id: 'p' + i,
    name: 'Stekker ' + i,
    kwh: 10 - i,
    eur: null,
    pct: null,
  }));

function appliances(over: Record<string, unknown> = {}): SettingsPage {
  const s = openSettings();
  s.api['GET /appliances'] = () => ({
    ready: true,
    planned: [],
    views: [
      view('dw', 'Vaatwasser', 'shift'),
      view('kh', 'Kitchen', 'shift'),
      view('tv', 'TV', 'fixed'),
    ],
    settings: (s.settings.appliances as object | undefined) ?? { devices: {} },
    unrecorded: [
      { id: 'u1', name: 'Stekker zolder' },
      { id: 'u2', name: 'Stekker schuur' },
    ],
    hidden: [],
    groupPlugs: ['tv'],
    usage: null,
    profile: null,
    holidays: [],
    ...over,
  });
  (s.page as unknown as { showTab(h: object, t: string): void }).showTab(
    s.homey,
    'appliances'
  );
  return s;
}
const buttons = (box: FakeEl, text: string): FakeEl[] =>
  box.querySelectorAll('button').filter(b => b.textContent === text);
const hiddenFold = (s: SettingsPage): FakeEl | null =>
  s.byId('applHidden').querySelector('details');

describe('Inzicht, Apparaten: hide a plug and show it again (0.5.7)', () => {
  it('nothing hidden: no line “Verborgen apparaten”, each plug has the button', () => {
    const s = appliances();
    expect(hiddenFold(s)).toBeNull();
    const adv = s.byId('applAdvice');
    expect(buttons(adv, ds('hide'))).toHaveLength(2);
    expect(buttons(s.byId('applDevices'), ds('hide'))).toHaveLength(3);
  });

  it('hiding a plug that is not recorded saves it at once and lists it, closed', () => {
    const s = appliances();
    s.settings.appliances = { devices: { dw: { role: 'shift' } } };
    buttons(s.byId('applAdvice'), ds('hide'))[0]!.click();
    expect(s.settings.appliances).toEqual({
      devices: { dw: { role: 'shift' }, u1: { hidden: true } },
    });
    const adv = plain(s.byId('applAdvice').textContent);
    expect(adv).not.toContain('Stekker zolder');
    expect(adv).toContain('Stekker schuur');
    const fold = hiddenFold(s)!;
    expect(fold.open).toBe(false);
    expect(fold.querySelector('summary')!.textContent).toBe(
      ds('hidden_fold', { n: 1 })
    );
    expect(plain(s.byId('applHidden').textContent)).toContain(
      ds('said', { name: 'Stekker zolder' })
    );
    // And back: the flag is gone, the plug is offered again.
    buttons(fold, ds('show'))[0]!.click();
    expect(s.settings.appliances).toEqual({
      devices: { dw: { role: 'shift' }, u1: {} },
    });
    expect(hiddenFold(s)).toBeNull();
    expect(plain(s.byId('applAdvice').textContent)).toContain('Stekker zolder');
  });

  it('a plug on the battery’s circuit: hidden, and the page says it keeps counting', () => {
    const s = appliances();
    s.settings.emsGroup = { shared: true, plugs: ['tv'] };
    const row = s
      .byId('applDevices')
      .querySelectorAll('tr')
      .find(r => r.querySelector('div')?.textContent === 'TV')!;
    buttons(row, ds('hide'))[0]!.click();
    // The group setting is not touched.
    expect(s.settings.emsGroup).toEqual({ shared: true, plugs: ['tv'] });
    expect(s.settings.appliances).toEqual({
      devices: { tv: { hidden: true } },
    });
    expect(plain(s.byId('applDevices').textContent)).not.toContain('TV');
    const box = plain(s.byId('applHidden').textContent);
    expect(box).toContain(ds('said_group', { name: 'TV' }));
    expect(box).toContain(ds('hidden_group'));
  });

  it('a hidden recorded device is out of the list, the advice and a later change keeps it', () => {
    const s = appliances();
    s.settings.appliances = { devices: { dw: { hidden: true } } };
    (s.page as unknown as { loadAppliances(h: object): void }).loadAppliances(
      s.homey
    );
    expect(plain(s.byId('applAdvice').textContent)).not.toContain('Vaatwasser');
    expect(plain(s.byId('applDevices').textContent)).not.toContain(
      'Vaatwasser'
    );
    expect(hiddenFold(s)!.querySelector('summary')!.textContent).toBe(
      ds('hidden_fold', { n: 1 })
    );
    choose(s.byId('applDevices').querySelector('select')!, 'fixed');
    expect(s.settings.appliances).toEqual({
      devices: { dw: { hidden: true }, kh: { role: 'fixed' } },
    });
  });

  it('a device without advice: not in the start advice, one line says so', () => {
    const s = appliances();
    s.settings.appliances = { devices: { kh: { noAdvice: true } } };
    (s.page as unknown as { loadAppliances(h: object): void }).loadAppliances(
      s.homey
    );
    const adv = s.byId('applAdvice');
    expect(adv.querySelectorAll('h3').map(h => h.textContent)).toEqual([
      'Vaatwasser',
    ]);
    expect(plain(adv.querySelector('#applNoAdvice')!.textContent)).toContain(
      ds('adv_left_one')
    );
    // Still in the list of plugs: it is measured as before.
    expect(plain(s.byId('applDevices').textContent)).toContain('Kitchen');
  });
});

// 0.5.8: "Geen advies" right at the device on tab Apparaten: on the
// start-advice card and in the list of plugs above "Verbergen". Saved at
// once into the same field tab Meldingen ticks; the device stays listed.
describe('Inzicht, Apparaten: advice off and on at the device (0.5.8)', () => {
  type Page = {
    showTab(h: object, t: string): void;
    loadAppliances(h: object): void;
  };
  const page = (s: SettingsPage): Page => s.page as unknown as Page;
  const row = (s: SettingsPage, name: string): FakeEl =>
    s
      .byId('applDevices')
      .querySelectorAll('tr')
      .find(r => r.querySelector('div')?.textContent === name)!;
  const titles = (s: SettingsPage): string[] =>
    s
      .byId('applAdvice')
      .querySelectorAll('h3')
      .map(h => h.textContent);

  it('the card: saved at once, the card goes, the device stays in the list', () => {
    const s = appliances();
    const links = buttons(s.byId('applAdvice'), ds('adv_off_card'));
    expect(links).toHaveLength(2);
    links[1]!.click();
    expect(s.settings.appliances).toEqual({
      devices: { kh: { noAdvice: true } },
    });
    expect(titles(s)).toEqual(['Vaatwasser']);
    const adv = s.byId('applAdvice');
    expect(plain(adv.querySelector('#applNoAdvice')!.textContent)).toContain(
      ds('adv_left_one')
    );
    expect(plain(adv.textContent)).toContain('Kitchen');
    expect(plain(s.byId('applDevices').textContent)).toContain('Kitchen');
    // Not hidden: no line "Verborgen apparaten".
    expect(hiddenFold(s)).toBeNull();

    // And back, at the line that names it: the field is gone.
    const back = buttons(s.byId('applAdvice'), ds('adv_on'));
    expect(back).toHaveLength(1);
    back[0]!.click();
    expect(s.settings.appliances).toEqual({ devices: { kh: {} } });
    expect(titles(s)).toEqual(['Vaatwasser', 'Kitchen']);
    expect(s.byId('applAdvice').querySelector('#applNoAdvice')).toBeNull();
  });

  it('the list of plugs: the link only at a device that can wait, above Verbergen', () => {
    const s = appliances();
    const dev = s.byId('applDevices');
    expect(buttons(dev, ds('adv_off'))).toHaveLength(2);
    expect(buttons(row(s, 'TV'), ds('adv_off'))).toHaveLength(0);
    expect(
      row(s, 'Kitchen')
        .querySelectorAll('button')
        .map(b => b.textContent)
      // 0.6.4: "Vervangen door…" is the last one.
    ).toEqual([ds('adv_off'), ds('hide'), nl('settings.replace.button')]);
    buttons(row(s, 'Kitchen'), ds('adv_off'))[0]!.click();
    expect(s.settings.appliances).toEqual({
      devices: { kh: { noAdvice: true } },
    });
    expect(
      row(s, 'Kitchen')
        .querySelectorAll('button')
        .map(b => b.textContent)
    ).toEqual([ds('adv_on'), ds('hide'), nl('settings.replace.button')]);
    expect(buttons(row(s, 'Vaatwasser'), ds('adv_off'))).toHaveLength(1);
    // The link in the list brings it back too.
    buttons(row(s, 'Kitchen'), ds('adv_on'))[0]!.click();
    expect(s.settings.appliances).toEqual({ devices: { kh: {} } });
    expect(titles(s)).toEqual(['Vaatwasser', 'Kitchen']);
  });

  it('one line under the list says what the two links do', () => {
    const s = appliances();
    expect(plain(s.byId('applDevices').textContent)).toContain(ds('adv_hint'));
  });

  it('the other fields are kept, and a later change keeps the choice', () => {
    const s = appliances();
    s.settings.appliances = {
      devices: { kh: { role: 'shift' }, tv: { hidden: true } },
    };
    page(s).loadAppliances(s.homey);
    buttons(row(s, 'Kitchen'), ds('adv_off'))[0]!.click();
    expect(s.settings.appliances).toEqual({
      devices: { kh: { role: 'shift', noAdvice: true }, tv: { hidden: true } },
    });
    const roles = s.byId('applDevices').querySelectorAll('select');
    choose(roles[0]!, 'fixed');
    const saved = s.settings.appliances as {
      devices: Record<string, Record<string, unknown>>;
    };
    expect(saved.devices.kh!.noAdvice).toBe(true);
    expect(saved.devices.tv!.hidden).toBe(true);
  });

  it('Instellen, Meldingen follows: its tick is off, and another tick changes nothing in it', () => {
    const s = openSettings();
    s.api['GET /appliances'] = () => ({
      ready: true,
      planned: [],
      views: [
        view('dw', 'Vaatwasser', 'shift'),
        view('kh', 'Kitchen', 'shift'),
        view('tv', 'TV', 'fixed'),
      ],
      settings: (s.settings.appliances as object | undefined) ?? {
        devices: {},
      },
      unrecorded: [],
      hidden: [],
      groupPlugs: [],
      usage: null,
      profile: null,
      holidays: [],
    });
    const on = (id: string): boolean => {
      const set = s.settings.appliances as {
        devices?: Record<string, { noAdvice?: boolean }>;
      } | null;
      return set?.devices?.[id]?.noAdvice !== true;
    };
    s.api['GET /messages'] = () => ({
      settings: { kinds: {}, planHours: [8], reportHour: 7 },
      defaults: { kinds: {}, planHours: [8], reportHour: 7 },
      recent: [],
      advice: [
        { id: 'dw', name: 'Vaatwasser', on: on('dw') },
        { id: 'kh', name: 'Kitchen', on: on('kh') },
      ],
    });
    page(s).showTab(s.homey, 'notify');
    page(s).showTab(s.homey, 'appliances');
    buttons(row(s, 'Kitchen'), ds('adv_off'))[0]!.click();
    const fold = (): FakeEl => s.byId('ntKinds').querySelector('#ntAdvice')!;
    const some = nl('settings.notify.adv_some')
      .replace('{n}', '1')
      .replace('{m}', '2');
    // At once, before the tab is opened again.
    expect(fold().querySelector('summary')!.textContent).toBe(some);
    page(s).showTab(s.homey, 'notify');
    expect(fold().querySelector('summary')!.textContent).toBe(some);
    expect(
      fold()
        .querySelectorAll('input')
        .map(c => c.checked)
    ).toEqual([true, false]);
    const before = JSON.stringify(s.settings.appliances);
    choose(s.byId('ntHours').querySelectorAll('input')[0]!, true);
    expect(
      (s.settings.notifySettings as { planHours: number[] }).planHours
    ).toContain(0);
    expect(JSON.stringify(s.settings.appliances)).toBe(before);
    expect(s.settings.appliances).toEqual({
      devices: { kh: { noAdvice: true } },
    });
  });
});

describe('Inzicht, Apparaten: a hidden plug is no choice elsewhere (0.5.7)', () => {
  it('"zit achter" of the other plugs does not offer a hidden plug', () => {
    const s = openSettings();
    s.settings.appliances = { devices: { kh: { hidden: true } } };
    s.api['GET /appliances'] = () => ({
      ready: true,
      planned: [],
      views: [
        view('dw', 'Vaatwasser', 'shift'),
        view('kh', 'Kitchen', 'shift'),
        view('tv', 'TV', 'fixed'),
      ],
      settings: s.settings.appliances,
      unrecorded: [],
      hidden: [{ id: 'kh', name: 'Kitchen' }],
      groupPlugs: [],
      usage: null,
      profile: null,
      holidays: [],
    });
    (s.page as unknown as { showTab(h: object, t: string): void }).showTab(
      s.homey,
      'appliances'
    );
    const options = s
      .byId('applDevices')
      .querySelectorAll('option')
      .map(o => o.textContent);
    expect(options).toContain('TV');
    expect(options).not.toContain('Kitchen');
  });

  it('the button Verbergen is drawn quieter than the one beside it', () => {
    const css = readFileSync(
      path.join(__dirname, '../../settings/index.html'),
      'utf8'
    );
    const rule = css.slice(css.indexOf('.dv-btns .btn.dv-hide {'));
    const body = rule.slice(0, rule.indexOf('}'));
    // The general rule for buttons is !important: so is this one.
    for (const prop of ['background', 'color', 'border']) {
      expect(body).toMatch(new RegExp(prop + ':[^;]*!important'));
    }
  });
});

describe('Inzicht, Apparaten: long lists show the biggest five (0.5.7)', () => {
  const usage = (n: number): unknown => ({
    baseW: null,
    perDay: [],
    yesterday: null,
    week: {
      days: 7,
      houseKwh: 80,
      eur: null,
      plugs: plugs(n),
      restKwh: 5,
      restPct: null,
    },
  });
  const rowsOf = (s: SettingsPage): { top: number; more: FakeEl | null } => {
    const use = s.byId('usageUse');
    const more = use.querySelector('details');
    const all = use.querySelectorAll('.use-row').length;
    const inFold = more ? more.querySelectorAll('.use-row').length : 0;
    return { top: all - inFold, more };
  };

  it('nine devices: five and the rest of the house in view, four behind one line', () => {
    const s = appliances({ usage: usage(9) });
    const { top, more } = rowsOf(s);
    expect(more).not.toBeNull();
    expect(more!.open).toBe(false);
    expect(top).toBe(6);
    expect(more!.querySelectorAll('.use-row')).toHaveLength(4);
    expect(plain(more!.querySelector('summary')!.textContent)).toBe(
      ds('more', { n: 4, sum: '14,0 kWh' })
    );
  });

  it('six devices or fewer: all in view, no fold', () => {
    expect(rowsOf(appliances({ usage: usage(6) })).more).toBeNull();
  });
});

describe('Instellen, Meldingen: the advice per device (0.5.7)', () => {
  function notify(advice?: unknown): SettingsPage {
    const s = openSettings();
    s.api['GET /messages'] = () => ({
      settings: { kinds: {}, planHours: [8], reportHour: 7 },
      defaults: { kinds: {}, planHours: [8], reportHour: 7 },
      recent: [],
      ...(advice === undefined ? {} : { advice }),
    });
    (s.page as unknown as { showTab(h: object, t: string): void }).showTab(
      s.homey,
      'notify'
    );
    return s;
  }
  const LIST = [
    { id: 'dw', name: 'Vaatwasser', on: true },
    { id: 'kh', name: 'Kitchen', on: true },
  ];

  it('an app that sends no list (0.5.6): the table as it was', () => {
    expect(notify().byId('ntKinds').querySelector('#ntAdvice')).toBeNull();
    expect(notify([]).byId('ntKinds').querySelector('#ntAdvice')).toBeNull();
  });

  it('a closed fold with a tick per device, all on', () => {
    const fold = notify(LIST).byId('ntKinds').querySelector('#ntAdvice')!;
    expect(fold.tag).toBe('details');
    expect(fold.open).toBe(false);
    expect(fold.querySelector('summary')!.textContent).toBe(
      nl('settings.notify.adv_all').replace('{m}', '2')
    );
    expect(fold.querySelectorAll('input').map(c => c.checked)).toEqual([
      true,
      true,
    ]);
  });

  it('unticking one: noAdvice for that device only, at once, the rest of the setting kept', () => {
    const s = notify(LIST);
    s.settings.appliances = {
      devices: { kh: { role: 'shift' }, tv: { hidden: true } },
    };
    const fold = s.byId('ntKinds').querySelector('#ntAdvice')!;
    const cb = fold.querySelectorAll('input')[1]!;
    cb.checked = false;
    cb.fire('change');
    expect(fold.querySelector('summary')!.textContent).toBe(
      nl('settings.notify.adv_some').replace('{n}', '1').replace('{m}', '2')
    );
    expect(s.settings.appliances).toEqual({
      devices: { kh: { role: 'shift', noAdvice: true }, tv: { hidden: true } },
    });
    expect(said(s)).toBe('Kitchen: geen advies meer. Opgeslagen.');
    // Ticked again: the field is gone.
    const again = s.byId('ntKinds').querySelector('#ntAdvice')!;
    choose(again.querySelectorAll('input')[1]!, true);
    expect(s.settings.appliances).toEqual({
      devices: { kh: { role: 'shift' }, tv: { hidden: true } },
    });
  });

  it('another choice there leaves the devices’ setting alone', () => {
    const s = notify(LIST);
    choose(s.byId('ntHours').querySelectorAll('input')[0]!, true);
    expect('notifySettings' in s.settings).toBe(true);
    expect('appliances' in s.settings).toBe(false);
  });
});
