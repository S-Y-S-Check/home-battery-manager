import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { EXPORT_TABLES } from '../../lib/recorder/export';
import {
  choose,
  nl,
  openSettings,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.5.0 (wishes of the owner, 17-12): the export names, the help on
 * lamps and plugs, the lamps filled in, plugs and lamps per room, and the
 * sun in the chart Plan per kwartier.
 */

const html = readFileSync('settings/index.html', 'utf8');
type Texts = { settings: Record<string, Record<string, string>> };
const texts = (lang: string): Texts =>
  JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as Texts;
const NBSP = String.fromCharCode(160);
const flat = (s: string): string => s.split(NBSP).join(' ');
const fill = (key: string, map: Record<string, unknown>): string =>
  Object.entries(map).reduce(
    (s, [k, v]) => s.split(`{${k}}`).join(String(v)),
    nl(key)
  );

describe('the export names', () => {
  const menu = html.slice(
    html.indexOf('<select id="exportTable"'),
    html.indexOf('</select>', html.indexOf('<select id="exportTable"'))
  );
  const options = [
    ...menu.matchAll(
      /<option\s+value="(\w+)"\s+data-i18n="settings\.db\.(\w+)"/g
    ),
  ].map(m => [m[1]!, m[2]!] as const);

  it.each(['nl', 'en'])('each name ends in its technical name (%s)', lang => {
    expect(options.map(o => o[0])).toEqual([...EXPORT_TABLES]);
    for (const [value, key] of options) {
      const name = texts(lang).settings.db![key]!;
      expect(name.endsWith(` (${value})`), name).toBe(true);
      // Never the technical name alone.
      expect(name.length).toBeGreaterThan(value.length + 6);
    }
  });

  it('says them in Dutch as the owner asked', () => {
    const db = texts('nl').settings.db!;
    expect(db.exp_raw).toBe('Per minuut, alle waarden (raw)');
    expect(db.exp_quarter).toBe('Per kwartier (quarter)');
    expect(db.exp_minute).toBe('Per minuut: gelukt of mislukt (minute)');
    expect(db.exp_context).toBe('Planruns, prijzen en verwachtingen (context)');
    expect(db.exp_signal).toBe('Lijst van opgenomen waarden (signal)');
    // The intro and the line below it use the names of the menu.
    expect(db.export_intro).toContain(`“${db.exp_raw}”`);
    const s = openSettings();
    const usual = s.page.document
      .querySelectorAll('p')
      .find(
        (p: FakeEl) =>
          p.getAttribute('data-i18n') === 'settings.design.export_usual'
      ) as FakeEl;
    expect(usual.textContent).toContain(`“${db.exp_quarter}”`);
    expect(usual.textContent).toContain(`“${db.exp_raw}”`);
    const en = texts('en').settings;
    expect(en.design!.export_usual).toContain(`“${en.db!.exp_quarter}”`);
    expect(en.design!.export_usual).toContain(`“${en.db!.exp_raw}”`);
    expect(en.db!.export_intro).toContain(`“${en.db!.exp_raw}”`);
  });
});

describe('the help on lamps, plugs and Homey Energy', () => {
  const open = (): SettingsPage => {
    const s = openSettings();
    s.api['GET /widgets/examples/light'] = () => ({ theme: 'light', list: [] });
    s.page.showTab(s.homey, 'help');
    return s;
  };

  it('is a card under Apparaten en verbruik, in the contents too', () => {
    const s = open();
    const card = s.byId('help-lights');
    // 0.6.0: the title of a topic is a h4 (one step under its group).
    expect(card.querySelectorAll('h4')[0]!.textContent).toBe(
      'Lampen, stekkers en Homey Energie'
    );
    // 0.5.6: six texts and the jump to tab Apparaten.
    expect(card.querySelectorAll('p')).toHaveLength(7);
    expect(card.tag).toBe('details');
    expect(card.open).toBeFalsy();
    const body = s.byId('helpBody');
    const links = body.querySelectorAll('a').map(a => a.textContent);
    expect(links).toContain('Lampen, stekkers en Homey Energie');
    // In its group: after "usage", before "widgets".
    const ids = body
      .all()
      .filter(x => x.id.startsWith('help-'))
      .map(x => x.id);
    expect(ids.indexOf('help-lights')).toBe(ids.indexOf('help-usage') + 1);
    expect(ids.indexOf('help-widgets')).toBe(ids.indexOf('help-lights') + 1);
    // The other cards still read their texts from settings.help.
    expect(s.byId('help-usage').querySelectorAll('h4')[0]!.textContent).toBe(
      nl('settings.help.usage_title')
    );
  });

  it.each(['nl', 'en'])('uses the names the page itself shows (%s)', lang => {
    const t = texts(lang).settings;
    const d = t.design!;
    const all = [1, 2, 3, 4, 5, 6].map(k => d[`help_lights_${k}`]!);
    expect(all.every(p => typeof p === 'string' && p.length > 80)).toBe(true);
    // Behind / exclude: both named, as two things.
    expect(all[1]).toContain(`“${t.appl!.col_parent}”`.slice(1, -1));
    expect(all[0]).toContain(t.lamps!.title);
    expect(all[0]).toContain(t.lamps!.take!.split(':')[0]);
    expect(all[4]).toContain(texts(lang).settings.peaks!.title);
    expect(all[4]).toContain(t.usage!.use_title);
    for (const r of ['role_shift', 'role_fixed', 'role_off']) {
      expect(all[5]).toContain(t.appl![r]);
    }
    // The example sum is right: off + dim × (on − off).
    expect(0.4 + 0.5 * (10 - 0.4)).toBeCloseTo(5.2, 9);
  });

  it('keeps the formula and its example on one line', () => {
    const NB = String.fromCharCode(160);
    // Decimals as the language writes them: comma in nl, point in en (as
    // the other English texts: "7.2 kWh").
    for (const [lang, sep] of [
      ['nl', ','],
      ['en', '.'],
    ] as const) {
      const p = texts(lang).settings.design!.help_lights_1!;
      const n = (x: string): string => x.replace('.', sep);
      // No line break right after + − × = in the sum.
      expect(p).toContain(
        `${n('0.4')} +${NB}${n('0.5')} ×${NB}${n('9.6')} =${NB}${n('5.2')} W`
      );
      expect(p).toContain(`${n('0.4')} W`);
      expect(p).not.toMatch(/[+−×=] (?=\S)/);
    }
    // No Dutch decimal comma left in the English text.
    expect(texts('en').settings.design!.help_lights_1).not.toMatch(/\d,\d/);
  });
});

describe('lamps and plugs bij Inzicht, Apparaten', () => {
  const VIEWS = [
    { id: 'dw', name: 'Vaatwasser', role: 'shift', parent: null, nowW: 1200 },
    { id: 'kook', name: 'Kookplaat', role: 'fixed', parent: null, nowW: 100 },
    { id: 'strip', name: 'Stekkerdoos', role: 'fixed', parent: null, nowW: 80 },
    { id: 'tv', name: 'Tv', role: 'fixed', parent: 'strip', nowW: 60 },
    { id: 'pv', name: 'Schuur', role: 'off', parent: null, nowW: -300 },
    { id: 'lader', name: 'Lader', role: 'fixed', parent: null, nowW: null },
  ];
  const ZONES: Record<string, string> = {
    dw: 'Home > Keuken',
    kook: 'Home > Keuken',
    strip: 'Home > Woonkamer',
    tv: 'Home > Woonkamer',
    pv: 'Home > Buiten > Schuur',
    l1: 'Home > Woonkamer',
    l2: 'Home > Woonkamer',
    l3: 'Home > Boven > Slaapkamer',
    lader: '',
  };
  const LAMPS = [
    { id: 'l1', name: 'Lamp bank', homeyW: null, nowW: null },
    { id: 'l2', name: 'Lamp kast', homeyW: null, nowW: 4.5 },
    { id: 'l3', name: 'Lamp bed', homeyW: null, nowW: null },
    { id: 'l4', name: 'Lamp gang', homeyW: null, nowW: null },
  ];
  const open = (
    over: object = {},
    rooms: Record<string, string> | null = ZONES
  ): SettingsPage => {
    const s = openSettings();
    s.settings.lamps = { devices: { l2: { w: 9 } } };
    s.api['GET /appliances'] = () => ({
      ready: true,
      views: VIEWS,
      settings: { devices: {} },
      usage: null,
      profile: null,
      lamps: LAMPS,
      lampSettings: { devices: { l2: { w: 9 } } },
      ...over,
    });
    if (rooms)
      s.api['GET /recorder/devices'] = () =>
        Object.entries(rooms).map(([id, zone]) => ({
          id,
          name: id,
          zone,
          capabilities: [],
        }));
    s.page.showTab(s.homey, 'appliances');
    return s;
  };
  const rows = (box: FakeEl): string[] =>
    box.querySelectorAll('tr.room-row').map(x => flat(x.textContent));
  const summaries = (s: SettingsPage, id: string): string[] =>
    s
      .byId(id)
      .querySelectorAll('summary')
      .map(x => flat(x.textContent));

  it('the plugs per room, closed, with the number and the power now', () => {
    const s = open();
    expect(summaries(s, 'applDevices')).toEqual([
      // "Buiten > Schuur" before "Keuken"; "Lader" has no room: last.
      'Buiten > Schuur · 1 stekker',
      'Keuken · 2 stekkers · nu 1.300 W',
      // Tv sits behind the power strip: counted once.
      'Woonkamer · 2 stekkers · nu 80 W',
      'Zonder kamer · 1 stekker',
    ]);
    const rooms = s.byId('applDevices').querySelectorAll('details');
    expect(rooms.every(d => d.open === false)).toBe(true);
    // Each room has the table as before, with only its own plugs.
    expect(rooms[1]!.querySelectorAll('tr')).toHaveLength(3);
    expect(s.byId('applDevices').textContent).toContain(
      nl('settings.design.rooms_note')
    );
    // 0.7.8: asked again when the tab opens again: a plug that was put in
    // another room stands there then, and the same rooms draw nothing anew.
    const again = (): void => {
      s.page.showTab(s.homey, 'overview');
      s.page.showTab(s.homey, 'appliances');
    };
    const before = summaries(s, 'applDevices');
    again();
    const asked = s.asked.filter(x => x === 'GET /recorder/devices');
    expect(asked).toHaveLength(2);
    expect(summaries(s, 'applDevices')).toEqual(before);
    s.api['GET /recorder/devices'] = () =>
      Object.entries({ ...ZONES, dw: 'Home > Ongebruikt' }).map(
        ([id, zone]) => ({ id, zone })
      );
    again();
    expect(
      summaries(s, 'applDevices').some(x => x.startsWith('Ongebruikt · 1'))
    ).toBe(true);
  });

  it('0.7.8: the room of a plug that stopped measuring stands open', () => {
    const s = open({
      stale: [
        { id: 'dw', name: 'x', since: 0, why: 'quiet', important: false },
      ],
    });
    s.page.showTab(s.homey, 'plugs');
    const open1 = (): number =>
      s
        .byId('applDevices')
        .querySelectorAll('details')
        .filter(d => d.open).length;
    expect(open1()).toBe(1);
    // Leaving the sheet folds what the user opened (foldSection), and opens
    // again what says that it stands open by itself.
    expect(
      s
        .byId('applDevices')
        .querySelectorAll('details')
        .map(d => d.attrs['data-open-default'] ?? '')
        .filter(Boolean)
    ).toEqual(['1']);
  });

  it('a plug that is not in Homey any more: where it is told what to do with it, that stands open', () => {
    const { lader: _, ...here } = ZONES;
    const s = open({}, here);
    const rooms = (): FakeEl[] =>
      s.byId('applDevices').querySelectorAll('details');
    expect(rooms().map(d => d.open)).toEqual([false, false, false, true]);
    expect(flat(rooms()[3]!.textContent)).toMatch(/Lader.*Vervangen door…/);
    // Closed by the user: it stays closed.
    rooms()[3]!.open = false;
    rooms()[3]!.fire('toggle');
    s.byId('applRefresh').fire('click');
    expect(rooms().map(d => d.open)).toEqual([false, false, false, false]);
  });

  it('a room stays open after Vernieuwen; roles still save', () => {
    const s = open();
    const keuken = s.byId('applDevices').querySelectorAll('details')[1]!;
    keuken.open = true;
    keuken.fire('toggle');
    s.byId('applRefresh').fire('click');
    const again = s.byId('applDevices').querySelectorAll('details');
    expect(again.map(d => d.open)).toEqual([false, true, false, false]);
    const role = again[1]!.querySelectorAll('select')[0]!;
    choose(role, 'off');
    expect(s.settings.appliances).toEqual({ devices: { dw: { role: 'off' } } });
    // The room did not fold up under the hands.
    expect(
      s
        .byId('applDevices')
        .querySelectorAll('details')
        .map(d => d.open)
    ).toEqual([false, true, false, false]);
  });

  it('flat as before without rooms, or with one room', () => {
    for (const rooms of [
      null,
      { dw: 'Home > Keuken', kook: 'Home > Keuken' },
    ]) {
      const s = open({ views: VIEWS.slice(0, 2) }, rooms);
      expect(s.byId('applDevices').querySelectorAll('details')).toHaveLength(0);
      expect(s.byId('applDevices').querySelectorAll('tr')).toHaveLength(3);
    }
  });

  it('rooms that come after the list are drawn then', () => {
    const s = open({}, null);
    expect(s.byId('applDevices').querySelectorAll('details')).toHaveLength(0);
    s.api['GET /recorder/devices'] = () =>
      Object.entries(ZONES).map(([id, zone]) => ({ id, zone }));
    s.page.loadRooms(s.homey);
    expect(s.byId('applDevices').querySelectorAll('details')).toHaveLength(4);
    expect(summaries(s, 'applLamps')[0]).toBe('Boven > Slaapkamer · 1 lamp');
  });

  it('Review: late rooms wait while the user types in a list', () => {
    const s = open({}, null);
    const doc = s.page.document as { activeElement: FakeEl | null };
    const input = s.byId('applLamps').querySelectorAll('input')[0]!;
    doc.activeElement = input;
    input.value = '1';
    s.api['GET /recorder/devices'] = () =>
      Object.entries(ZONES).map(([id, zone]) => ({ id, zone }));
    s.page.loadRooms(s.homey);
    // Still flat: the field being typed in stays where it is.
    expect(summaries(s, 'applLamps')).toEqual(['Al ingevuld (1)']);
    expect(s.byId('applDevices').querySelectorAll('details')).toHaveLength(0);
    expect(s.byId('applLamps').contains(input)).toBe(true);
    expect(input.value).toBe('1');
    // The same in the plug list.
    const t = open({}, null);
    const tdoc = t.page.document as { activeElement: FakeEl | null };
    tdoc.activeElement = t.byId('applDevices').querySelectorAll('select')[0]!;
    t.api['GET /recorder/devices'] = s.api['GET /recorder/devices'];
    t.page.loadRooms(t.homey);
    expect(t.byId('applDevices').querySelectorAll('details')).toHaveLength(0);
    // The rooms are known now: the next drawing has them.
    doc.activeElement = null;
    const asked = s.asked.length;
    s.byId('applRefresh').fire('click');
    expect(s.byId('applDevices').querySelectorAll('details')).toHaveLength(4);
    // 0.7.8: and asked again, for a device that was moved meanwhile.
    expect(s.asked.slice(asked)).toContain('GET /recorder/devices');
    // Focus elsewhere on the page does not hold them back.
    const u = open({}, null);
    (u.page.document as { activeElement: FakeEl | null }).activeElement =
      u.byId('applRefresh');
    u.api['GET /recorder/devices'] = s.api['GET /recorder/devices'];
    u.page.loadRooms(u.homey);
    expect(u.byId('applDevices').querySelectorAll('details')).toHaveLength(4);
  });

  it('the room of a device as Homey has it, without the home', () => {
    const name = (z: unknown): string => s.page.roomName(z) as string;
    const s = openSettings();
    expect(name('Home > Keuken')).toBe('Keuken');
    expect(name('Home > Boven > Slaapkamer')).toBe('Boven > Slaapkamer');
    expect(name('Home')).toBe('Home');
    expect(name('')).toBe('');
    expect(name(null)).toBe('');
    // Garbage from the app is no room.
    expect(s.page.roomMap([null, { id: 4 }, { id: 'a' }])).toEqual({ a: '' });
    // A room may have any name.
    const odd = open(
      { views: VIEWS.slice(0, 2) },
      { dw: 'Home > constructor', kook: 'Home > __proto__' }
    );
    expect(summaries(odd, 'applDevices')).toEqual([
      '__proto__ · 1 stekker · nu 100 W',
      'constructor · 1 stekker · nu 1.200 W',
    ]);
  });

  it('lamps to fill in per room, the saved ones under "Al ingevuld"', () => {
    const s = open();
    expect(summaries(s, 'applLamps')).toEqual([
      'Boven > Slaapkamer · 1 lamp',
      'Woonkamer · 1 lamp',
      'Zonder kamer · 1 lamp',
      'Al ingevuld (1)',
    ]);
    const done = s.byId('applLamps').querySelectorAll('details')[3]!;
    expect(done.open).toBe(false);
    // One table, a line per room above its lamps.
    expect(rows(done)).toEqual(['Woonkamer · 1 lamp · nu 4,5 W (geschat)']);
    expect(done.querySelectorAll('tr')[0]!.querySelectorAll('th')).toHaveLength(
      4
    );
    expect(done.textContent).toContain('Lamp kast');
    // Once it is added a lamp moves there; before that it stays.
    const bed = s
      .byId('applLamps')
      .querySelectorAll('details')[0]!
      .querySelectorAll('input')[0]!;
    typeIn(bed, '7');
    expect(summaries(s, 'applLamps')).toContain('Al ingevuld (1)');
    expect(s.page.dirtyTab).toBe('plugs');
    s.byId('applLamps')
      .querySelectorAll('.lamp-put')
      .find(b => !b.hidden)!
      .fire('click');
    expect(summaries(s, 'applLamps')).toEqual([
      'Woonkamer · 1 lamp',
      'Zonder kamer · 1 lamp',
      'Al ingevuld (2)',
    ]);
    const box = s.byId('applLamps').querySelectorAll('details')[2]!;
    expect(rows(box)).toEqual([
      'Boven > Slaapkamer · 1 lamp',
      'Woonkamer · 1 lamp · nu 4,5 W (geschat)',
    ]);
    expect(s.settings.lamps).toEqual({
      devices: { l2: { w: 9 }, l3: { w: 7 } },
    });
    expect(s.page.dirtyTab).toBeNull();
  });

  it('"Nog 1 lamp", "Nog 3 lampen"; all filled in', () => {
    const many = (n: number) =>
      Array.from({ length: n }, (_, i) => ({
        id: `x${i}`,
        name: `Lamp ${i}`,
        homeyW: null,
        nowW: null,
      }));
    const more = (n: number): string[] =>
      summaries(
        open({ lamps: many(n), lampSettings: { devices: {} } }, null),
        'applLamps'
      );
    expect(more(13)).toEqual(['Nog 1 lamp']);
    expect(more(15)).toEqual([fill('settings.lamps.more', { n: 3 })]);
    expect(more(12)).toEqual([]);
    const all = open(
      {
        lampSettings: {
          devices: {
            l1: { w: 5 },
            l2: { w: 9 },
            l3: { parent: 'strip' },
            l4: { w: 3 },
          },
        },
      },
      null
    );
    expect(flat(all.byId('applLamps').textContent)).toContain(
      nl('settings.design.lamps_all_done')
    );
    expect(summaries(all, 'applLamps')).toEqual(['Al ingevuld (4)']);
    // English: "1 more lamp".
    expect(texts('en').settings.design!.lamps_more_one).toBe('1 more lamp');
  });
});

describe('the sun in the example of the help', () => {
  it('is drawn and named as on tab Vandaag', () => {
    const s = openSettings();
    s.api['GET /widgets/examples/light'] = () => ({ theme: 'light', list: [] });
    s.page.showTab(s.homey, 'help');
    // Both chapters have the same drawing.
    for (const id of ['help-colors', 'help-plan']) {
      const card = s.byId(id);
      const cls = card.all().map(x => x.getAttribute('class') ?? '');
      expect(cls, id).toContain('td-sol-was');
      expect(cls, id).toContain('td-sol-will');
      expect(cls, id).toContain('td-use');
      const legend = card.querySelector('.td-legend')!.textContent;
      expect(legend, id).toContain(nl('settings.day.lg_sun_was'));
      expect(legend, id).toContain(nl('settings.day.lg_sun_will'));
    }
  });
});
