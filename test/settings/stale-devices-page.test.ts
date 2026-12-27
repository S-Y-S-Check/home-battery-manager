import { describe, expect, it } from 'vitest';
import { DEFAULT_NOTIFY } from '../../lib/ems/messages';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * P20 (devices A and C) on the page. Overzicht: one attention line for the
 * devices that stopped reporting. Tab Apparaten: a muted line under such a
 * plug (Verbergen stands below it), "Vervangt dit …?" at a new plug, and
 * after recording a plug with a group set up the question whether it sits
 * on that group. Tab Meldingen: the kinds "Stekker meet niet meer" and
 * "Nieuwe stekker", also with a setting saved before they existed.
 */

const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const fill = (text: string, map: Record<string, unknown>): string =>
  Object.keys(map).reduce(
    (acc, k) => acc.split(`{${k}}`).join(String(map[k])),
    text
  );
const NOW = new Date(2026, 11, 21, 12, 0).getTime();
const SINCE = new Date(2026, 11, 21, 8, 2).getTime();

describe('Overzicht: devices that stopped reporting', () => {
  const overview = (staleDevices: unknown): FakeEl => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderOverview(s.homey, {
      status: {
        lastRunAt: NOW - 60_000,
        last: { a0: 'SELF', soc: 27, soc0: 27, res: null, min: 10 },
        reasons: [],
        steer: { mode: 'shadow', selfMode: 'device' },
        prices: null,
        staleDevices,
      },
      start: { steps: [{ id: 'shadow', done: true }], sources: {} },
    });
    return s.byId('overview');
  };
  const att = (box: FakeEl): string[] =>
    box.querySelectorAll('.ux1-att').map(x => read(x.textContent));

  it('one device: its name and since when, with the way to the plugs', () => {
    expect(
      att(
        overview([
          {
            id: 'a',
            name: 'Wasmachine',
            since: SINCE,
            why: 'quiet',
            important: false,
          },
        ])
      )
    ).toEqual([
      'Geen meting meer van Wasmachine sinds ma 21-12 08:02.' +
        // 0.7.0: and what you do.
        read(nl('settings.notice.do_stale')) +
        'Naar Instellen, Apparaten en lampen',
    ]);
  });

  it('more devices: how many and their names; none: no line', () => {
    const two = [
      { id: 'a', name: 'Droger', since: SINCE, why: 'quiet', important: false },
      {
        id: 'b',
        name: 'P1',
        since: SINCE,
        why: 'unavailable',
        important: true,
      },
    ];
    expect(att(overview(two))).toEqual([
      read(
        fill(nl('settings.firststeps.att_stale_many'), {
          n: 2,
          names: 'Droger, P1',
        })
      ) +
        read(nl('settings.notice.do_stale')) +
        'Naar Instellen, Apparaten en lampen',
    ]);
    expect(att(overview(undefined))).toEqual([]);
  });
});

describe('Vandaag: devices Homey no longer has for the app (0.7.1)', () => {
  const att = (staleDevices: unknown): string[] => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderOverview(s.homey, {
      status: { lastRunAt: NOW - 60_000, reasons: [], staleDevices },
      start: { steps: [{ id: 'shadow', done: true }], sources: {} },
    });
    return s
      .byId('overview')
      .querySelectorAll('.ux1-att')
      .map(x => read(x.textContent));
  };
  const gone = (name: string, go = 'sources') => ({
    id: name,
    name,
    since: SINCE,
    why: 'gone',
    important: true,
    go,
  });
  const todo = read(nl('settings.notice.do_gone'));

  it('its name, what to do and the way to choose another', () => {
    expect(att([gone('S2400 socket')])).toEqual([
      `De app vindt S2400 socket niet meer in Homey.${todo}Naar Instellen, Meters en zon`,
    ]);
    // Only on the group of the battery: chosen on another sheet.
    expect(att([gone('Wasmachine', 'fuse')])).toEqual([
      `De app vindt Wasmachine niet meer in Homey.${todo}Naar Instellen, Meterkast`,
    ]);
  });

  // 0.7.2: put right in Homey, so there is no sheet to go to.
  it('only not shared with the app: a line of its own, without a button', () => {
    const hidden = { ...gone('P1-meter'), hidden: true };
    const share = read(nl('settings.notice.do_hidden'));
    expect(att([hidden])).toEqual([
      `De app mag P1-meter niet meer zien.${share}`,
    ]);
    expect(att([gone('Oude stekker'), hidden, hidden])).toEqual([
      `De app vindt Oude stekker niet meer in Homey.${todo}Naar Instellen, Meters en zon`,
      `De app mag 2 apparaten niet meer zien: P1-meter, P1-meter.${share}`,
    ]);
    expect(share).toContain('onder Apprechten');
  });

  // 0.7.2: a P1 meter that is gone stood below "1 stekker meet vermogen".
  it('before what can wait', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderOverview(s.homey, {
      status: {
        lastRunAt: NOW - 60_000,
        reasons: [],
        staleDevices: [{ ...gone('P1-meter'), hidden: true }, gone('Boiler')],
        appliancesUnrecorded: [{ id: 'x', name: 'Stekker' }],
      },
      start: { steps: [{ id: 'shadow', done: true }], sources: {} },
    });
    const lines = s
      .byId('overview')
      .querySelectorAll('.ux1-att')
      .map(x => read(x.textContent));
    expect(lines).toHaveLength(3);
    expect(lines[0]).toContain('Boiler');
    expect(lines[1]).toContain('P1-meter');
    expect(lines[2]).toContain('1 stekker meet vermogen');
  });

  it('more at once in one line, apart from the ones that fell silent', () => {
    const quiet = { ...gone('Droger'), why: 'quiet' };
    const lines = att([
      gone('S2400 socket'),
      gone('Wasmachine', 'fuse'),
      quiet,
    ]);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(
      `De app vindt 2 apparaten niet meer in Homey: S2400 socket, Wasmachine.${todo}Naar Instellen, Meters en zon`
    );
    expect(lines[1]).toContain('Geen meting meer van Droger');
  });
});

describe('Vandaag: Live without any grid reading (0.7.2)', () => {
  const lines = (noGrid: unknown, staleDevices?: unknown): string[] => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderOverview(s.homey, {
      status: {
        lastRunAt: NOW - 60_000,
        reasons: [],
        staleDevices,
        ...(noGrid === null ? {} : { noGrid }),
      },
      start: { steps: [{ id: 'shadow', done: true }], sources: {} },
    });
    return s
      .byId('overview')
      .querySelectorAll('.ux1-att')
      .map(x => read(x.textContent));
  };
  const goes =
    ' De app gaat door met het plan voor de accu, maar ziet nu niet of er te veel stroom uit het net komt.';
  const meter = (why: string, w: number | null = null, name = 'P1') => ({
    id: name,
    name,
    why,
    w,
  });
  const none = (meters: object[], own = false) => ({
    since: SINCE,
    meters,
    own,
  });

  it('what is missing, what the app does, what to do and the way there', () => {
    const todo = read(nl('settings.notice.do_grid'));
    const way = 'Naar Instellen, Meters en zon';
    expect(lines(none([meter('unavailable')]))).toEqual([
      `Geen netmeting sinds ma 21-12 08:02. P1 is niet bereikbaar.${goes}${todo}${way}`,
    ]);
    for (const why of ['stale', 'hanging']) {
      expect(lines(none([meter(why, -1520)]))[0]).toContain(
        '. P1 geeft steeds dezelfde waarde (−1.520 W).'
      );
    }
    expect(lines(none([meter('no_value'), meter('gone', null, 'B')]))).toEqual([
      `Geen netmeting sinds ma 21-12 08:02. P1 geeft geen waarde, B staat niet meer in Homey, of deze app mag hem niet meer zien.${goes}${todo}${way}`,
    ]);
    // All of them gone: then another one, or access again.
    expect(lines(none([meter('gone')]))[0]).toContain(
      read(nl('settings.notice.do_gone'))
    );
    expect(lines(none([{ ...meter('gone'), name: null }]))[0]).toContain(
      '. De netmeter staat niet meer in Homey'
    );
    // Only not shared with the app: put right in Homey, so without a button.
    const share = read(nl('settings.notice.do_hidden'));
    expect(lines(none([meter('hidden')]))).toEqual([
      `Geen netmeting sinds ma 21-12 08:02. De app mag P1 niet meer zien.${goes}${share}`,
    ]);
    // One of two: the other one can be looked at.
    expect(lines(none([meter('hidden'), meter('no_value')]))[0]).toContain(
      `${todo}${way}`
    );
  });

  it('the battery reads the grid itself: that is what counts meanwhile', () => {
    const [line] = lines(none([meter('unavailable')], true));
    expect(line).toContain(
      'en kijkt zolang naar wat de accu zelf van de slimme meter leest.'
    );
    expect(line).not.toContain('ziet nu niet');
  });

  it('those meters are not named twice; other devices still are', () => {
    const stale = [
      { id: 'P1', name: 'P1', since: SINCE, why: 'gone', go: 'sources' },
      { id: 'P2', name: 'P2', since: SINCE, why: 'unavailable' },
      { id: 'd', name: 'Droger', since: SINCE, why: 'quiet' },
    ];
    const both = none([meter('gone'), meter('unavailable', null, 'P2')]);
    const all = lines(both, stale);
    expect(all).toHaveLength(2);
    expect(all[0]).toContain('Geen netmeting sinds');
    expect(all[1]).toContain('Geen meting meer van Droger');
    // Without it (Schaduw) as before.
    expect(lines(null, stale)).toHaveLength(2);
    expect(lines(null, stale)[0]).toContain('De app vindt P1 niet meer');
  });
});

describe('Overzicht: plugs on http that are read through the battery', () => {
  const att = (plugsOnHttp: unknown): string[] => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderOverview(s.homey, {
      start: { steps: [{ id: 'shadow', done: true }], sources: {} },
      plugsOnHttp,
    });
    return s
      .byId('overview')
      .querySelectorAll('.ux1-att')
      .map(x => read(x.textContent));
  };

  it('one line per plug under “Moet ik iets doen?”, with what to do', () => {
    const lines = att(['Waterkoker', 'Lamp']);
    expect(lines).toHaveLength(2);
    expect(lines[0]).toBe(
      'Waterkoker staat op http. Kies in Homey, bij de instellingen van dat apparaat, onder Verbinding “Rechtstreeks”. Tot dan geeft de accu alleen oude waarden door.'
    );
    expect(lines[1]).toContain('Lamp staat op http');
  });

  it('no line without one, nor from an app that does not say', () => {
    expect(att([])).toEqual([]);
    expect(att(undefined)).toEqual([]);
  });
});

const view = (id: string, name: string): unknown => ({
  id,
  name,
  role: 'fixed',
  parent: null,
  className: null,
  learn: null,
  advice: null,
  hours: { werkdag: [], weekend: [] },
  text: null,
  nowW: 0,
});

function appliances(over: Record<string, unknown> = {}): SettingsPage {
  const s = openSettings({ nowMs: NOW });
  s.api['GET /appliances'] = () => ({
    ready: true,
    planned: [],
    views: [view('wm', 'Wasmachine'), view('tv', 'TV')],
    settings: { devices: {} },
    unrecorded: [{ id: 'new', name: 'Stekker zolder' }],
    hidden: [],
    groupPlugs: [],
    usage: null,
    profile: null,
    holidays: [],
    ...over,
  });
  s.page.showTab(s.homey, 'appliances');
  return s;
}

describe('Inzicht, Apparaten: a plug that stopped reporting, a new plug', () => {
  it('a muted line under the plug, with Verbergen below it; not under the others', () => {
    const s = appliances({
      stale: [
        {
          id: 'wm',
          name: 'Wasmachine',
          since: SINCE,
          why: 'quiet',
          important: false,
        },
      ],
    });
    const lines = s.byId('applDevices').querySelectorAll('.dv-stale');
    expect(lines).toHaveLength(1);
    expect(read(lines[0]!.textContent)).toBe(
      read(fill(nl('settings.appl.stale_line'), { when: 'ma 21-12 08:02' }))
    );
    const cell = lines[0]!.parentNode as FakeEl;
    expect(read(cell.textContent)).toContain('Wasmachine');
    expect(cell.querySelectorAll('button').map(b => b.textContent)).toContain(
      nl('settings.devshow.hide')
    );
  });

  it('an app that sends no list (before P20): no line', () => {
    const s = appliances();
    expect(s.byId('applDevices').querySelectorAll('.dv-stale')).toEqual([]);
  });

  it('“Vervangt dit …?” at the new plug that came after it', () => {
    const s = appliances({
      plugHints: [{ id: 'new', oldId: 'wm', oldName: 'Wasmachine' }],
    });
    const hint = s.byId('applAdvice').querySelectorAll('.unrec-hint');
    expect(hint.map(h => h.textContent)).toEqual([
      fill(nl('settings.appl.replace_hint'), { old: 'Wasmachine' }),
    ]);
  });

  it('after recording a plug with a group set up: the question, with the way to the group', () => {
    const s = appliances({ groupShared: true });
    const rec = s
      .byId('applAdvice')
      .querySelectorAll('button')
      .find(b => b.textContent === nl('settings.appl.unrec_button'))!;
    rec.fire('click');
    // 0.6.10: only for a plug that sits behind no other one.
    const front = s.byId('applAdvice').querySelector('.behind-ask select')!;
    front.value = 'no';
    front.fire('change');
    const ask = s.byId('applGroupAsk');
    expect(read(ask.textContent)).toContain(nl('settings.appl.group_ask'));
    expect(ask.querySelector('button')!.attrs['data-go']).toBe('fuse');
  });

  it('without a group: no question', () => {
    const s = appliances({ groupShared: false });
    s.byId('applAdvice')
      .querySelectorAll('button')
      .find(b => b.textContent === nl('settings.appl.unrec_button'))!
      .fire('click');
    expect(s.page.document.getElementById('applGroupAsk')).toBeNull();
  });
});

describe('Instellen, Meldingen: "Stekker meet niet meer" and "Nieuwe stekker"', () => {
  const open = (settings: unknown): SettingsPage => {
    const s = openSettings();
    s.api['GET /messages'] = () => ({
      settings,
      defaults: DEFAULT_NOTIFY,
      recent: [],
    });
    s.page.showTab(s.homey, 'notify');
    return s;
  };
  const row = (s: SettingsPage, kind: string): FakeEl =>
    s
      .byId('ntKinds')
      .querySelectorAll('tr')
      .find(
        tr =>
          tr.querySelector('.nt-name')?.textContent ===
          nl('settings.notify.kind_' + kind)
      )!;

  it('with a setting saved before P20: on the timeline, "also the others" off; another choice keeps them', () => {
    const s = open({
      kinds: { group: { timeline: true, flow: true } },
      planHours: [8, 20],
      reportHour: 7,
    });
    for (const k of ['stale', 'newplug']) {
      expect(
        row(s, k)
          .querySelectorAll('input')
          .map(i => i.checked)
      ).toEqual([true, false]);
    }
    const all = s.byId('ntStaleAll');
    expect(read(all.textContent)).toContain(nl('settings.notify.stale_all'));
    const tick = all.querySelector('input')!;
    expect(tick.checked).toBe(false);
    tick.checked = true;
    tick.fire('change');
    const saved = s.settings.notifySettings as {
      kinds: Record<string, unknown>;
      staleAll: boolean;
    };
    expect(saved.kinds.stale).toEqual({ timeline: true, flow: false });
    expect(saved.kinds.newplug).toEqual({ timeline: true, flow: false });
    expect(saved.staleAll).toBe(true);
  });
});
