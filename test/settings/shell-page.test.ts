import { readFileSync } from 'node:fs';
import { DEFAULT_NOTIFY } from '../../lib/ems/messages';
import { describe, expect, it } from 'vitest';
import { SETTING_DEFS } from '../../lib/ems/plan-settings';
import {
  nl,
  openSettings,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0 (settings/shell.js): five tabs in place of fourteen. The sections of
 * the page are sheets under them; every old name still opens the right one.
 * Eenvoudig leaves out nothing but the parts agreed on (owner, 24-12-2026: no
 * explanation may get lost), and never one with a fault, a question or a
 * number of the user's own behind it.
 */

const html = readFileSync('settings/index.html', 'utf8');
const texts = (lang: string): Record<string, string> =>
  (
    JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
      settings: { shell: Record<string, string> };
    }
  ).settings.shell;
const plain = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');

type Place = { key: string; taps: string[] };
interface Shell {
  SHEETS: string[];
  TABS: Array<[string, string[]]>;
  MOVED: Record<string, string>;
  FULL: string[];
  FOLDS: Record<string, string>;
  sheet: (name: unknown, anchor?: string) => string;
  sections: (sheet: string) => string[];
  fullOf: (key: string) => string | null;
  only: (node: FakeEl, name: string) => FakeEl;
  places: () => Place[];
  states: (t: unknown, d: unknown) => Record<string, [string, string]>;
  verdict: (t: unknown, st: unknown) => [string, string] | null;
}
const shellOf = (s: SettingsPage): Shell => s.page.HbmShell as Shell;
const body = (s: SettingsPage): FakeEl =>
  (s.page.document as { body: FakeEl }).body;
/** The sections that are in sight. */
const shown = (s: SettingsPage): string[] =>
  body(s)
    .querySelectorAll('section')
    .filter(x => !x.hidden)
    .map(x => x.id.replace('tab-', ''));
const tap = (s: SettingsPage, id: string): void => {
  const b = s.byId(id.replace('#', ''));
  for (let x: FakeEl | null = b; x; x = x.parent)
    expect(x.hidden, `${id} in #${x.id}`).toBe(false);
  b.fire('click');
};
const page = (): SettingsPage => openSettings({ nested: true });

describe('five tabs, and the sheets under them', () => {
  it('the five, in order, one of them open', () => {
    const s = page();
    const tabs = body(s).querySelector('.tabs')!;
    expect(tabs.buttons()).toEqual([
      'Vandaag',
      'Sturing',
      'Inzicht',
      'Instellen',
      'Hulp',
    ]);
    const open = (): string[] =>
      tabs
        .querySelectorAll('button')
        .filter(b => b.classList.contains('active'))
        .map(b => b.textContent);
    expect(open()).toEqual(['Vandaag']);
    s.page.showTab(s.homey, 'record');
    expect(open()).toEqual(['Instellen']);
    expect(
      tabs.querySelectorAll('button').map(b => b.attrs['aria-current'])
    ).toEqual(['false', 'false', 'false', 'page', 'false']);
  });

  it('every section of the page is on one sheet, and the other way round', () => {
    const shell = shellOf(page());
    const have = [...html.matchAll(/<section id="tab-(\w+)"/g)].map(m => m[1]!);
    const want = shell.SHEETS.flatMap(x => shell.sections(x));
    expect([...have].sort()).toEqual([...want].sort());
    expect(new Set(want).size).toBe(want.length);
  });

  it('every sheet is reached by tapping, and only its own sections show', () => {
    const s = page();
    const shell = shellOf(s);
    expect(shell.places().map(p => p.key)).toEqual(shell.SHEETS);
    for (const p of shell.places()) {
      p.taps.forEach(id => tap(s, id));
      expect(s.page.activeTab, p.key).toBe(p.key);
      expect(shown(s), p.key).toEqual(shell.sections(p.key));
    }
  });

  it.each([
    ['overview', 'overview'],
    ['plan', 'overview'],
    ['sun', 'sun'],
    ['prices', 'prices'],
    ['battery', 'battery'],
    ['appliances', 'appliances'],
    ['report', 'report'],
    ['sources', 'sources'],
    ['settings', 'settings'],
    ['schedule', 'schedule'],
    ['notify', 'notify'],
    ['record', 'record'],
    ['system', 'system'],
    ['help', 'help'],
    // The five of now, by their own names.
    ['today', 'overview'],
    ['steer', 'schedule'],
    ['insight', 'prices'],
    ['setup', 'setup'],
    // Nothing, or something unknown: the first.
    ['', 'overview'],
    ['x', 'overview'],
  ])('the name %s opens %s', (name, sheet) => {
    const s = page();
    s.page.showTab(s.homey, name);
    expect(s.page.activeTab).toBe(sheet);
  });

  it('the plan stands under Overzicht; a jump to it stays on the sheet', () => {
    const s = page();
    expect(shown(s)).toEqual(['overview', 'plan']);
    const go = s.page.ovGo(s.homey, 'plan') as FakeEl;
    expect(go.textContent).toBe(nl('settings.overview.go_plan'));
    let seen = 0;
    (s.byId('planTitle') as unknown as { scrollIntoView: () => void })[
      'scrollIntoView'
    ] = () => seen++;
    go.fire('click');
    s.timeouts();
    expect(s.page.activeTab).toBe('overview');
    expect(seen).toBeGreaterThan(0);
  });

  it('Inzicht opens the sheet looked at last, Instellen always its list', () => {
    const s = page();
    s.page.showTab(s.homey, 'sun');
    s.page.showTab(s.homey, 'settings');
    tap(s, 'tabbtn-insight');
    expect(s.page.activeTab).toBe('sun');
    tap(s, 'tabbtn-setup');
    expect(s.page.activeTab).toBe('setup');
  });

  it('a part that moved: a jump finds it on its new sheet, whatever it names', () => {
    const s = page();
    const shell = shellOf(s);
    for (const [id, sheet] of Object.entries(shell.MOVED)) {
      expect(shell.sheet('prices', id)).toBe(sheet);
      // The chip "Instellen" on Kosten keeps its old name for the sheet.
      if (id === 'pxSetup') continue;
      expect(s.byId(id).closest('section')!.id, id).toBe(`tab-${sheet}`);
      const b = s.page.ovGo(s.homey, 'overview', id) as FakeEl;
      expect(b.attrs['data-go']).toBe(sheet);
      expect(b.textContent).toBe(`Naar ${nl(`settings.tab_${sheet}`)}`);
    }
    // The two chips that jumped down their tab open that sheet now.
    s.page.showTab(s.homey, 'appliances');
    body(s)
      .querySelectorAll('[data-ux4-go]')
      .find(x => x.attrs['data-ux4-go'] === 'applSetup')!
      .fire('click');
    expect(s.page.activeTab).toBe('plugs');
  });

  it('a sheet of Instellen names itself and goes back to the list', () => {
    const s = page();
    const row = s.byId('shRow');
    expect(row.hidden).toBe(true);
    s.page.showTab(s.homey, 'fuse');
    expect(row.hidden).toBe(false);
    expect(row.querySelector('.sh-title')!.textContent).toBe('Meterkast');
    tap(s, 'shBack');
    expect(s.page.activeTab).toBe('setup');
    expect(row.hidden).toBe(true);
  });

  it('leaving a sheet with something open on it asks first', () => {
    const s = openSettings({ nested: true, askOpen: true });
    s.api['GET /roles'] = () => ({
      current: {},
      suggested: {},
      candidates: {},
      meters: {},
      batteries: [],
    });
    s.page.showTab(s.homey, 'sources');
    s.byId('planeAdd').fire('click'); // a roof plane that is not added yet
    tap(s, 'shBack');
    expect(s.page.activeTab).toBe('sources');
    const box = body(s).querySelector('.ask-box')!;
    expect(box.querySelector('p')!.textContent).toBe(
      `${nl('settings.planes.open')} ${nl('settings.change.open_q')}`
    );
    box.press(nl('settings.words.not_kept'));
    expect(s.page.activeTab).toBe('setup');
  });

  it.each([
    ['appliances', 'tabbtn-insight'],
    ['appliances', 'tabbtn-appliances'],
    ['plugs', null],
  ])('the tab of the open sheet %s again keeps what is typed', (sheet, id) => {
    const s = page();
    s.page.showTab(s.homey, sheet);
    const again = (): void =>
      id === null ? s.page.showTab(s.homey, sheet) : tap(s, id);
    s.asked.length = 0;
    again();
    expect(s.asked).toContain('GET /appliances'); // fresh, as always
    s.asked.length = 0;
    s.page.dirtyTab = sheet;
    again();
    expect(s.asked).not.toContain('GET /appliances');
    expect(s.page.dirtyTab).toBe(sheet);
  });

  it('Stroomcontract: the supplier that was read while the card was made', () => {
    const s = page();
    s.page.activeTab = 'contract';
    const wait: Array<(e: null, r: unknown) => void> = [];
    (s.homey as { api: unknown }).api = (
      _m: string,
      _p: string,
      _b: unknown,
      done: (e: null, r: unknown) => void
    ) => wait.push(done);
    // Right after a start the plan does not know the supplier yet.
    s.page.renderTariff(s.homey, { lastRunAt: null });
    s.page.feedIn = {
      presets: [{ id: 'zonneplan', name: 'Zonneplan' }],
      choice: { supplier: 'zonneplan' },
    };
    const def = { unit: '€', def: 0.05, min: 0, max: 1, step: 0.01 };
    wait[0]!(null, {
      defs: [
        { id: 'salderingEnd', ...def, group: 'tariff', kind: 'date' },
        { id: 'exportEur', ...def, group: 'tariff' },
      ],
      values: { salderingEnd: '2027-01-01', exportEur: 0.05 },
    });
    expect(s.byId('tarHow').textContent).toContain('Zonneplan');
    expect(s.byId('tarHow').textContent).not.toContain(
      nl('settings.tariff.choose')
    );
  });

  it('“Werkt de app?” is one card, on Hulp and on Systeem', () => {
    const s = page();
    s.api['GET /recorder/status'] = () => ({
      balance: [],
      storage: { layer: 1, attempts: [] },
      recorder: { enabled: true, errors: [], lastMinute: null },
      growth: {},
      webApi: {},
      summary: {},
      lastValues: [],
      events: [],
    });
    s.page.showTab(s.homey, 'help');
    expect(s.byId('sysOk').closest('section')!.id).toBe('tab-help');
    expect(s.asked).toContain('GET /recorder/status');
    // Once: every answer costs the app memory. (Only one that failed is asked
    // for again: read-failed-page.test.ts.)
    s.asked.length = 0;
    s.intervals();
    expect(s.asked).not.toContain('GET /recorder/status');
    s.page.showTab(s.homey, 'system');
    expect(s.byId('sysOk').closest('section')!.id).toBe('tab-system');
  });
});

/** Where the keyboard stands; what is hidden, or folded away, has no place. */
function keyboard(s: SettingsPage): {
  on: (x: FakeEl) => void;
  at: () => FakeEl | undefined;
} {
  const doc = s.page.document as { activeElement?: FakeEl };
  const all = (): FakeEl[] => body(s).all();
  const wire = (x: FakeEl): void => {
    const el = x as unknown as Record<string, unknown>;
    el.getClientRects = () => {
      for (let y: FakeEl | null = x; y; y = y.parent) if (y.hidden) return [];
      return [{}];
    };
    el.scrollIntoView = () => undefined;
    el.focus = () => {
      all().forEach(y => (y.focused = false));
      x.focused = true;
      doc.activeElement = x;
    };
  };
  return {
    on: x => {
      all().forEach(wire);
      x.focus();
      x.fire('click');
    },
    at: () => all().find(x => x.focused),
  };
}

describe('the keyboard goes along with what is opened', () => {
  it('into a sheet of Instellen, and back to the line it came from', () => {
    const s = page();
    const kb = keyboard(s);
    s.page.showTab(s.homey, 'setup');
    kb.on(s.byId('tabbtn-sources'));
    expect(kb.at()?.className).toBe('sh-title');
    expect(kb.at()?.textContent).toBe('Meters en zon');
    kb.on(s.byId('shBack'));
    expect(kb.at()?.id).toBe('tabbtn-sources');
  });

  it('stays on a tab, a choice and the switch', () => {
    const s = page();
    const kb = keyboard(s);
    s.page.shellModeDraw(s.homey, 'live');
    s.api['GET /ems/steer'] = () => ({ mode: 'live', steers: true });
    for (const id of ['tabbtn-insight', 'tabbtn-sun', 'shMode']) {
      s.byId('shMode').hidden = false;
      kb.on(s.byId(id));
      expect(kb.at()?.id).toBe(id);
    }
    kb.on(s.byId('shLevel'));
    kb.on(s.byId('shLevel'));
    expect(kb.at()?.id).toBe('shLevel');
  });

  it('a button in the text: on the name of the sheet it opens', () => {
    const s = page();
    const kb = keyboard(s);
    const press = (from: string, tab: string): void => {
      s.page.showTab(s.homey, from);
      const b = s.page.ovGo(s.homey, tab) as FakeEl;
      s.byId(`tab-${from}`).appendChild(b);
      kb.on(b);
    };
    press('overview', 'contract');
    expect(kb.at()?.textContent).toBe('Stroomcontract');
    press('help', 'battery');
    expect(kb.at()?.id).toBe('tabbtn-battery');
    press('help', 'schedule');
    expect(kb.at()?.id).toBe('tabbtn-schedule');
  });

  it('"Uitgebreid aanzetten": on what came into sight', () => {
    const s = page();
    s.settings.pageLevel = 'simple';
    s.page.loadLevel(s.homey);
    s.page.showTab(s.homey, 'prices');
    const kb = keyboard(s);
    kb.on(s.byId('shMoreGo'));
    const at = kb.at()!;
    expect(at.tag).toBe('summary');
    expect(at.parent!.id).toBe('pxStrategiesFold');
    // Hulp: the choice Systeem, at the top.
    s.byId('shLevel').fire('click');
    s.page.showTab(s.homey, 'help');
    kb.on(s.byId('shMoreGo'));
    expect(kb.at()?.id).toBe('shPick-help');
  });

  it('"Uitgebreid aanzetten" on Vandaag: at the end, not back at the plan', () => {
    const s = page();
    s.settings.pageLevel = 'simple';
    s.page.loadLevel(s.homey);
    // The section of the plan stands inside that of the tab since 0.7.0, so
    // its parts are found twice.
    expect(s.byId('tab-plan').closest('#tab-overview')).toBe(
      s.byId('tab-overview')
    );
    const only = (box: string, name: string): FakeEl => {
      const x = shellOf(s).only(
        (s.page.el as (t: string) => FakeEl)('p'),
        name
      );
      s.byId(box).appendChild(x);
      return x;
    };
    s.page.showTab(s.homey, 'overview');
    only('shadow', 'now');
    const last = only('planMore', 'paper');
    const kb = keyboard(s);
    kb.on(s.byId('shMoreGo'));
    expect(kb.at()?.parent?.id).toBe('planMore');
    expect(last.focused).toBe(true);
  });

  it('after the question about what is open, on the name of the sheet it goes to', () => {
    const s = openSettings({ nested: true, askOpen: true });
    s.page.showTab(s.homey, 'plugs');
    const kb = keyboard(s);
    s.page.openMark(s.homey, 'plugs', true); // a lamp that is not put in yet
    kb.on(s.byId('tabbtn-insight'));
    const doc = s.page.document as { activeElement?: FakeEl };
    doc.activeElement = body(s); // the browser: the box is taken away
    body(s).querySelector('.ask-no')!.fire('click');
    expect(s.page.activeTab).toBe('prices');
    expect(kb.at()?.id).toBe('tabbtn-prices');
  });

  it('nobody there: nothing takes the keyboard', () => {
    const s = page();
    const kb = keyboard(s);
    s.page.showTab(s.homey, 'sources');
    s.page.showTab(s.homey, 'setup');
    expect(kb.at()).toBeUndefined();
  });
});

describe('the line under the tabs: the mode of the app', () => {
  const mode = (s: SettingsPage): string => s.byId('shMode').textContent;
  const lamp = (s: SettingsPage): string =>
    s.byId('shMode').querySelector('.sh-lamp')!.className;
  const steer = (over: object = {}) => ({
    mode: 'live',
    live: { active: true, interlock: { ok: true, reasons: [] }, ...over },
  });

  it('says nothing before it is known', () => {
    const s = page();
    expect(mode(s)).toBe('');
    expect(s.byId('shMode').hidden).toBe(true);
  });

  it.each([
    ['steer_live', 'steers', { lastRunAt: 1, last: {}, steer: steer() }],
    [
      'steer_live_wait',
      'waits',
      { lastRunAt: 1, last: {}, steer: steer({ active: false }) },
    ],
    [
      'steer_shadow',
      'rests',
      { lastRunAt: 1, last: {}, steer: { mode: 'shadow' } },
    ],
    ['steer_off', 'rests', { lastRunAt: 1, last: {}, steer: { mode: 'off' } }],
  ])('%s, from the last answer', (key, tone, status) => {
    const s = page();
    s.page.shellMode(s.homey, { status });
    expect(mode(s)).toBe(nl(`settings.overview.${key}`));
    expect(lamp(s)).toBe(`sh-lamp sh-${tone}`);
    tap(s, 'shMode');
    expect(s.page.activeTab).toBe('schedule');
  });

  it.each([
    [{ mode: 'live', steers: true, waits: null }, 'steer_live'],
    [{ mode: 'live', steers: false, waits: 'start' }, 'steer_live_start'],
    [{ mode: 'live', steers: false, waits: 'plan' }, 'steer_live_no_plan'],
    [{ mode: 'live', steers: false, waits: 'battery' }, 'steer_live_wait'],
    [{ mode: 'live', steers: false, waits: 'lock' }, 'steer_live_wait'],
    [{ mode: 'shadow', steers: false, waits: null }, 'steer_shadow'],
    [{ mode: 'off', steers: false, waits: null }, 'steer_off'],
  ])('%j, on a sheet that asks nothing of the plan', (answer, key) => {
    const s = page();
    s.api['GET /ems/steer'] = () => answer;
    s.page.showTab(s.homey, 'notify');
    expect(mode(s)).toBe(nl(`settings.overview.${key}`));
  });

  // Inzicht Accu, Hulp and Systeem are read again every minute, but not with
  // an answer that has the mode: there it said "Live" after a flow had
  // switched the app off.
  it.each(['battery', 'help', 'system', 'notify'])(
    'on %s it follows what was changed elsewhere, within a minute',
    sheet => {
      const s = page();
      s.api['GET /ems/steer'] = () => ({ mode: 'off', steers: false });
      // The app is there: else nothing is said of its mode.
      s.api['GET /recorder/status'] = () => ({
        balance: [],
        storage: { layer: 1, attempts: [] },
        recorder: { enabled: true, errors: [], lastMinute: null },
        growth: {},
        webApi: {},
        summary: {},
        lastValues: [],
        events: [],
      });
      s.api['GET /messages'] = () => ({
        settings: DEFAULT_NOTIFY,
        defaults: DEFAULT_NOTIFY,
        recent: [],
        advice: [],
      });
      s.page.shellModeDraw(s.homey, 'live');
      s.page.showTab(s.homey, sheet);
      // Known a moment ago: no question for it.
      expect(s.asked).not.toContain('GET /ems/steer');
      expect(mode(s)).toBe(nl('settings.overview.steer_live'));
      s.page.modeAt = Date.now() - 59_950; // the timer of the page: a minute
      s.intervals();
      expect(mode(s)).toBe(nl('settings.overview.steer_off'));
    }
  );

  it.each(['overview', 'battery', 'notify'])(
    'the app does not answer on %s: nothing is said, and it asks again',
    sheet => {
      const s = page();
      s.page.shellModeDraw(s.homey, 'live');
      s.page.modeAt = 0;
      s.page.showTab(s.homey, sheet);
      expect(mode(s)).toBe('');
      expect(s.byId('shMode').hidden).toBe(true);
      const steer = { mode: 'live', live: { active: true } };
      s.api['GET /ems/steer'] = () => ({ mode: 'live', steers: true });
      s.api['GET /ems/shadow'] = () => ({ status: { lastRunAt: 1, steer } });
      s.intervals();
      expect(mode(s)).toBe(nl('settings.overview.steer_live'));
    }
  );
});

describe('the line under the tabs right after a choice', () => {
  it('never tells the mode of before', () => {
    const s = page();
    const line = (): string => s.byId('shMode').textContent;
    s.page.shellMode(s.homey, {
      status: {
        lastRunAt: 1,
        last: {},
        steer: { mode: 'live', live: { active: true } },
      },
    });
    expect(line()).toBe(nl('settings.overview.steer_live'));
    s.page.setSteer(s.homey, 'shadow');
    expect(line()).toBe(nl('settings.overview.steer_shadow'));
    // Whether Live steers already is not known yet: neither is that said.
    s.page.setSteer(s.homey, 'live');
    expect(line()).toBe(nl('settings.notice.mode_soon'));
    expect(s.byId('shMode').querySelector('.sh-waits')).not.toBeNull();
  });
});

describe('Eenvoudig and Uitgebreid', () => {
  const simple = (s: SettingsPage): boolean =>
    (s.page.document as { documentElement: FakeEl }).documentElement.classList //
      .contains('hbm-simple');
  /** A page with the level as it is saved. */
  function at(level?: string): SettingsPage {
    const s = page();
    if (level !== undefined) s.settings.pageLevel = level;
    s.page.loadLevel(s.homey);
    return s;
  }

  it('an installation without a choice shows everything', () => {
    expect(simple(at())).toBe(false);
    expect(simple(at('full'))).toBe(false);
    expect(simple(at('x'))).toBe(false);
    expect(simple(at('simple'))).toBe(true);
  });

  it('the switch, and the buttons at Weergave, save it at once', () => {
    const s = at();
    const sw = s.byId('shLevel');
    expect(sw.attrs.role).toBe('switch');
    expect(sw.attrs['aria-checked']).toBe('true');
    sw.fire('click');
    expect(s.settings.pageLevel).toBe('simple');
    expect(simple(s)).toBe(true);
    expect(sw.attrs['aria-checked']).toBe('false');
    s.page.showTab(s.homey, 'view');
    s.byId('lvPick').press('Uitgebreid');
    expect(s.settings.pageLevel).toBe('full');
    expect(simple(s)).toBe(false);
    expect(s.byId('lvMsg').textContent).toBe(nl('settings.shell.level_saved'));
    expect(s.page.dirtyTab).toBeNull();
  });

  it('not saved: it goes back, and says why', () => {
    const s = at();
    (s.homey as { set: unknown }).set = (
      _k: string,
      _v: unknown,
      done: (e: string) => void
    ) => done('no connection');
    s.byId('shLevel').fire('click');
    expect(simple(s)).toBe(false);
    expect(s.byId('lvMsg').textContent).toContain('no connection');
    expect(s.byId('lvMsg').className).toBe('bad');
    // The switch is on every sheet, so it is said there; not twice.
    expect(s.byId('shSay').textContent).toContain('no connection');
    expect(s.byId('shSay').hidden).toBe(false);
    s.page.showTab(s.homey, 'view');
    expect(s.byId('shSay').hidden).toBe(true);
    s.byId('shLevel').fire('click');
    expect(s.byId('lvMsg').hidden).toBe(false);
    expect(s.byId('shSay').hidden).toBe(true);
  });

  it('the parts it leaves out, and no others', () => {
    const s = page();
    const shell = shellOf(s);
    // Agreed on 24-12-2026 (tools\pagina-app\niets-kwijt.cjs has them too).
    expect([...shell.FULL].sort()).toEqual(
      [
        ...['now', 'paper', 'real'],
        ...['steered', 'perfect', 'strategies'],
        ...['figures', 'values', 'days', 'models', 'percent'],
        ...['losses', 'plan', 'sun', 'trade', 'cold', 'more'],
        ...['record', 'system'],
      ].sort()
    );
    for (const x of Object.values(shell.FOLDS)) expect(shell.FULL).toContain(x);
    const marks = [
      ...html.matchAll(/data-full="(\w+)"/g),
      ...html.matchAll(/HbmShell\.only\([^;]*?,\s*'(\w+)'\s*\)/g),
    ].map(m => m[1]!);
    expect(marks.length).toBeGreaterThan(10);
    for (const m of marks) expect(shell.FULL).toContain(m);
    // Each has its name at the end of the sheet, in both languages.
    for (const lang of ['nl', 'en'])
      for (const k of shell.FULL) expect(texts(lang)[`full_${k}`]).toBeTruthy();
  });

  it('nothing gets the mark but through HbmShell.only, with a known name', () => {
    const own = html.indexOf('// shell.js: start of the copy');
    const end = html.indexOf('// shell.js: end of the copy');
    const rest = html.slice(0, own) + html.slice(end);
    expect(
      [...rest.matchAll(/setAttribute\(\s*'data-(?:full|needed)'/g)].length
    ).toBe(0);
    // And a name of no part marks nothing: that part stays in sight.
    const s = page();
    const { only } = shellOf(s);
    expect(only(s.byId('overview'), '1').attrs).toEqual({});
    expect(only(s.byId('overview'), 'now').attrs['data-full']).toBe('now');
  });

  it('the folds of the page go by their key', () => {
    const s = page();
    const { fullOf } = shellOf(s);
    expect(fullOf('planPaper')).toBe('paper');
    expect(fullOf('steer-all|de app|2026-12-01')).toBe('figures');
    expect(fullOf('bal:2026-12-14')).toBe('values');
    expect(fullOf('ps:eff')).toBe('losses');
    // An explanation never: "Hoe rekent de app?", "Wat zit in deze rest?".
    for (const k of [
      'balHow',
      'balday:x',
      'balrest:x',
      'planCalc',
      'ps:limits',
    ])
      expect(fullOf(k), k).toBeNull();
    const det = s.page.dsFold('planPaper', 'x') as FakeEl;
    expect(det.attrs['data-full']).toBe('paper');
    expect((s.page.dsFold('now|why', 'x') as FakeEl).attrs).toEqual({});
  });

  it('names at the end of the sheet what is not there, with the way to it', () => {
    const s = at('simple');
    s.page.showTab(s.homey, 'prices');
    const more = s.byId('shMore');
    expect(more.hidden).toBe(false);
    expect(plain(more.querySelector('p')!.textContent)).toBe(
      'Met Uitgebreid zie je hier ook: wie stuurde de accu?, hoe dicht bij perfect?, wat had elke strategie gekost?.'
    );
    more.press('Uitgebreid aanzetten');
    expect(s.settings.pageLevel).toBe('full');
    expect(more.hidden).toBe(true);
  });

  it('Opnemen and Systeem have no button then, but a jump still opens them', () => {
    const s = at('simple');
    const keys = shellOf(s)
      .places()
      .map(p => p.key);
    expect(keys).not.toContain('record');
    expect(keys).not.toContain('system');
    s.page.showTab(s.homey, 'help');
    expect(s.byId('shRow').hidden).toBe(true);
    s.page.showTab(s.homey, 'system');
    expect(shown(s)).toEqual(['system']);
    // And from there back to the explanation.
    expect(s.byId('shRow').hidden).toBe(false);
    // The level is of the page, not of the next test.
    s.byId('shLevel').fire('click');
  });
});

const ONE = { name: 'Boiler', caps: ['measure_power'] };
describe('what is never left out', () => {
  const needed = (x: FakeEl): boolean => x.attrs['data-needed'] === '1';
  const group = (over: object, key: string): FakeEl => {
    const s = page();
    Object.assign(s.page, {
      planDefs: [
        { id: 'ownW', unit: 'W', def: 30, min: 0, max: 200, step: 1 },
        { id: 'tradeW', unit: 'W', def: 800, min: 0, max: 2400, step: 50 },
      ],
      ...over,
    });
    if ((over as { schedule?: unknown }).schedule)
      s.settings.emsSchedule = (over as { schedule: unknown }).schedule;
    s.page.renderPlanSettings(s.homey, { ownW: 30, tradeW: 800 });
    return s.byId(`psFold-${key}`);
  };

  it('a group of the fine tuning with a number of the user in it', () => {
    expect(needed(group({ planChanged: [] }, 'eff'))).toBe(false);
    expect(needed(group({ planChanged: ['ownW'] }, 'eff'))).toBe(true);
    expect(needed(group({ planChanged: ['ownW'] }, 'trade'))).toBe(false);
  });

  it('nor one with an advice, or of a strategy in use', () => {
    const tune = (why: string) => ({
      planChanged: [],
      planTune: { settings: [{ id: 'ownW', why, current: 30, best: 40 }] },
    });
    expect(needed(group(tune('keep'), 'eff'))).toBe(false);
    expect(needed(group(tune('better'), 'eff'))).toBe(true);
    const trade = { planChanged: [], schedule: { base: 'trade', blocks: [] } };
    expect(needed(group(trade, 'trade'))).toBe(true);
  });

  // 0.7.0: what is typed is saved when the field is left; what is no number
  // stays there, and the line at the bottom talks about it.
  it('nor one with a number in it that cannot be saved', () => {
    const planDefs = SETTING_DEFS.filter(d => d.id === 'tradeW');
    const fold = group({ planDefs, planChanged: [] }, 'trade');
    expect(needed(fold)).toBe(false);
    typeIn(
      fold.querySelectorAll('input').find(x => x.id === 'ps-tradeW')!,
      'x'
    );
    expect(needed(fold)).toBe(true);
  });

  it('nothing of Systeem while something does not work', () => {
    const s = page();
    const parts = (): FakeEl[] =>
      s.byId('tab-system').querySelectorAll('[data-full]');
    s.page.ux4SysDbRead = true;
    s.page.ux4SysDbErr = 'GET /recorder/status: 500';
    s.page.ux4SysStatus(s.homey);
    expect(parts().length).toBeGreaterThan(8);
    expect(parts().every(needed)).toBe(true);
    // The card above says what it is: not twice.
    expect(s.byId('helpWhy').hidden).toBe(true);
  });

  it('nor with a red line in one of its parts that the card does not know', () => {
    const s = page();
    const parts = (): FakeEl[] =>
      s.byId('tab-system').querySelectorAll('[data-full]');
    const battery = (found: number | null) => ({
      'bat-1': {
        name: 'Accu',
        updatedAt: '2026-12-22T20:17:47.000Z',
        inventory: null,
        command: {
          at: '2026-12-22T20:17:47.000Z',
          readAt: '2026-12-22T20:21:47.000Z',
          answered: true,
          asked: true,
          differs:
            found === null
              ? []
              : [{ what: 'power', register: '3003', asked: 2000, found }],
          missing: [],
          toldAt: null,
        },
      },
    });
    s.page.renderDevices(s.homey, battery(null));
    expect(parts().some(needed)).toBe(false);
    expect(s.byId('helpWhy').hidden).toBe(true);
    s.page.renderDevices(s.homey, battery(-800));
    expect(parts().every(needed)).toBe(true);
    // Hulp says it, next to the button to Systeem.
    expect(needed(s.byId('helpMore'))).toBe(true);
    expect(s.byId('helpWhy').hidden).toBe(false);
    expect(s.byId('helpWhy').textContent).toContain(
      nl('settings.command.differs')
    );
    // Over: out of sight again.
    s.page.renderDevices(s.homey, battery(null));
    expect(parts().some(needed)).toBe(false);
    // A part that is folded away itself does not count; one that shows does.
    s.page.renderSunLog(s.homey, { blocked: true, rows: [], days: [] });
    s.page.sysNeeds();
    expect(s.byId('helpWhy').textContent).toBe(
      `${nl('settings.sunhold.label')}: ${nl('settings.sunhold.blocked')}`
    );
    s.byId('sysSunSec').hidden = true;
    s.page.sysNeeds();
    expect(parts().some(needed)).toBe(false);
  });

  // Inzicht Zon: "Advies: zet … (Instellen, Accu) op 75 %"; Inzicht Accu: "Bij
  // Instellen, Accu kun je het gemeten getal overnemen". There it must be.
  it('nor one with a number the app offers to take over', () => {
    const advice = (best: number) => ({
      planAdvice: {
        why: best === 100 ? 'best' : 'better',
        change: best !== 100,
        ...{ current: 100, best, days: 10, need: 7, wins: 7, gain: 0.05 },
      },
    });
    const measured = (etaPct: number) => ({
      lastBalance: [
        {
          eff: {
            measured: { etaPct, rtePct: 80, n: 5 },
            plan: { ownW: 36, rtePct: 83, etaCPct: 91, etaDPct: 91 },
          },
        },
      ],
    });
    const draw = (over: object, key: string): boolean => {
      const s = page();
      const def = (id: string, unit: string, def: number) => ({
        ...{ id, unit, def, min: 0, max: 200, step: 1 },
      });
      Object.assign(s.page, {
        planDefs: [
          def('etaCPct', '%', 91),
          def('etaDPct', '%', 91),
          def('solarPct', '%', 100),
        ],
        planChanged: [],
        ...over,
      });
      s.page.renderPlanSettings(s.homey, {
        ...{ etaCPct: 91, etaDPct: 91, solarPct: 100 },
      });
      return needed(s.byId(`psFold-${key}`));
    };
    expect(draw(advice(75), 'solar')).toBe(true);
    expect(draw(advice(100), 'solar')).toBe(false);
    expect(draw(measured(86), 'eff')).toBe(true);
    expect(draw(measured(91), 'eff')).toBe(false);
  });

  // The app records what has a task by itself, so every saved tick is one the
  // user made (lib/recorder/service.ts recordedSelection).
  it.each([
    ['nothing chosen there', {}, false],
    ['a value ticked', { recSelection: { devices: { a: ONE } } }, true],
    ['other days', { recRawRetentionDays: 365 }, true],
    ['the days it begins with', { recRawRetentionDays: 90 }, false],
    ['off', { recEnabled: false }, true],
  ])('the line Opnemen of the list: %s', (_name, saved, stays) => {
    const s = page();
    Object.assign(s.settings, { pageLevel: 'simple', ...saved });
    s.page.loadLevel(s.homey);
    s.page.showTab(s.homey, 'setup');
    s.page.loadRecordSettings(s.homey);
    expect(needed(s.byId('tabbtn-record'))).toBe(stays);
    const keys = shellOf(s)
      .places()
      .map(p => p.key);
    expect(keys.includes('record')).toBe(stays);
    // What is left out is named under the list, and only that.
    expect(s.byId('shMore').hidden).toBe(stays);
    s.byId('shLevel').fire('click');
  });

  it('Opnemen that could not be read: the list says so', () => {
    const s = page();
    s.page.showTab(s.homey, 'setup');
    s.page.recTake(s.homey, 'no answer', {});
    const line = s.byId('tabbtn-record').querySelector('.sh-line-v')!;
    expect(line.textContent).toBe(nl('settings.shell.st_unread'));
  });

  it.each([
    ['one battery', { byId: { a: { use: true, stack: 1 } } }, false],
    ['a Master', { byId: { a: { use: true, stack: 2 } } }, true],
    [
      'numbers of its own',
      { byId: { a: { use: true, stack: 1, capKwh: 10 } } },
      true,
    ],
    [
      'two batteries',
      { byId: { a: { use: true, stack: 1 }, b: { use: false, stack: 1 } } },
      true,
    ],
    ['nothing saved', null, false],
  ])('more than one battery, before the first plan: %s', (_n, saved, yes) => {
    const s = page();
    s.settings.emsBatteries = saved;
    expect(needed(s.page.mbFold(s.homey).querySelector('details')!)).toBe(yes);
  });

  it('a jump shows its target, whatever the level', () => {
    const s = page();
    const fold = s.byId('pxPerfectFold');
    expect(fold.attrs['data-full']).toBe('perfect');
    s.page.pxReveal(s.byId('perfect'));
    expect(needed(fold)).toBe(true);
  });
});

// (The tab Formula is one of Homey's own app.)
describe('the words of the page name the places of now', () => {
  const all = (o: unknown, at = ''): Array<[string, string]> =>
    typeof o === 'string'
      ? [[at, o]]
      : Object.entries(o as object).flatMap(([k, v]) =>
          all(v, at ? `${at}.${k}` : k)
        );
  const said = (lang: string): Array<[string, string]> =>
    all(
      (
        JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
          settings: object;
        }
      ).settings
    );

  it.each([
    [
      'nl',
      /\bOverzicht\b|Prijzen en kosten|Sturing en schema|Uitleg en hulp|Zon en weer(?!:)|\b[Tt]ab (?!Vandaag|Sturing|Inzicht|Instellen|Hulp)[A-Z]/,
    ],
    [
      'en',
      /\bOverview\b|Prices and costs|Steering and schedule|Sun and weather(?!:)|\b[Tt]ab (?!Today|Steering|Insight|Set up|Help|Formula)[A-Z]/,
    ],
  ])('no tab of before 0.7.0 in %s, also without the word tab', (lang, old) => {
    expect(said(lang).filter(([, text]) => old.test(text))).toEqual([]);
  });

  it('"Vernieuwen" only where that button is', () => {
    // Inzicht Apparaten lost it to Instellen, Apparaten en lampen.
    const texts = Object.fromEntries(said('nl'));
    for (const k of ['appl.unrec_done', 'usage.prof_none'])
      expect(texts[k]).not.toContain('Vernieuwen');
    expect(texts['lamps.wait']).toContain('Vernieuwen');
    expect(html.indexOf('id="applRefresh"')).toBeGreaterThan(
      html.indexOf('<section id="tab-plugs"')
    );
  });
});

describe('the list of Instellen: how each line stands', () => {
  const t = (k: string, map: Record<string, unknown> = {}): string =>
    Object.entries(map).reduce(
      (s, [a, b]) => s.replace(`{${a}}`, String(b)),
      nl(`settings.shell.${k}`)
    );
  const full = {
    plan: { model: 'S2400', kwh: '7,2', chosen: true },
    meters: { grid: true, filled: 5, needed: 5 },
    contract: { tax: null, supplier: 'Zonneplan', ends: null },
    group: { chosen: true, shared: true, plugs: 9, amps: 16 },
    plugs: 14,
    notify: { on: 5, of: 14 },
    record: { on: true, n: 86, own: false },
    level: 'full',
    day: 'maandag',
    // 0.7.2: made and checked; its own words (HbmBackup.row).
    backup: ['12 maart', 'ok'],
  };
  const st = (over: object = {}) =>
    shellOf(page()).states(t, { ...full, ...over });

  it('everything set', () => {
    expect(st()).toEqual({
      settings: ['S2400, 7,2 kWh', 'ok'],
      sources: ['5 van 5', 'ok'],
      contract: ['Zonneplan', 'ok'],
      fuse: ['16 A, gedeeld', 'ok'],
      plugs: ['14 stekkers', 'ok'],
      notify: ['5 van de 14 soorten', 'ok'],
      record: ['86 gekozen', 'ok'],
      view: ['Uitgebreid, week begint op maandag', 'ok'],
      backup: ['12 maart', 'ok'],
    });
    expect(shellOf(page()).verdict(t, st())).toEqual([
      'Alles is ingesteld',
      'ok',
    ]);
  });

  it.each([
    ['settings', { ask: true }, 'Nakijken', 'do'],
    [
      'settings',
      { plan: { model: null, kwh: '7,2', chosen: false } },
      'Nog invullen',
      'do',
    ],
    [
      'sources',
      { meters: { grid: false, filled: 1, needed: 5 } },
      'Kies je meters',
      'do',
    ],
    // No panels: less than five is no fault.
    [
      'sources',
      { meters: { grid: true, filled: 3, needed: 5 } },
      '3 van 5',
      'calm',
    ],
    ['contract', { contract: { tax: 2027 } }, 'Nieuwe belasting 2027', 'do'],
    [
      'contract',
      { contract: { ends: '1 januari' } },
      'Verandert 1 januari',
      'do',
    ],
    // Chosen, but the formula in Homey Energie changes on that day.
    [
      'contract',
      { contract: { supplier: 'Zonneplan', ends: '1 januari' } },
      'Zonneplan, verandert 1 januari',
      'calm',
    ],
    ['contract', { contract: {} }, 'Geen leverancier gekozen', 'calm'],
    ['fuse', { group: { chosen: false } }, 'Nog kiezen', 'do'],
    ['fuse', { group: { chosen: true } }, 'Eigen groep', 'ok'],
    [
      'fuse',
      { group: { chosen: true, shared: true, plugs: 0 } },
      'Kies de stekkers',
      'do',
    ],
    // It works on no plug any more: also wrong, though all is chosen.
    [
      'fuse',
      { group: { chosen: true, shared: true, plugs: 9, amps: 16, out: true } },
      'Lijkt uitgevallen',
      'do',
    ],
    ['plugs', { plugs: 1 }, '1 stekker', 'ok'],
    ['plugs', { plugs: 0 }, 'Geen stekkers', 'calm'],
    ['notify', { notify: { on: 0, of: 14 } }, 'Alles uit', 'calm'],
    ['record', { record: { on: false, n: 86, own: true } }, 'Staat uit', 'do'],
    // 0.7.1: without a tick the app still records what it needs itself, always
    // the battery: "0 waarden" was not true.
    [
      'record',
      { record: { on: true, n: 0, own: false } },
      'Wat de app nodig heeft',
      'ok',
    ],
    // Could not be read: said, and not taken for "nothing chosen".
    ['fuse', { group: null }, 'niet gelezen', 'gone'],
    // Not read yet: nothing is said.
    ['fuse', { group: undefined }, '', 'wait'],
  ])('%s with %j', (sheet, over, text, tone) => {
    expect(st(over)[sheet]).toEqual([text, tone]);
  });

  it('says how many lines ask for something, once all are read', () => {
    const { verdict } = shellOf(page());
    expect(verdict(t, st({ group: undefined }))).toBeNull();
    expect(verdict(t, st({ ask: true }))).toEqual([
      'Nog 1 ding om te doen',
      'do',
    ]);
    expect(verdict(t, st({ ask: true, record: { on: false } }))).toEqual([
      'Nog 2 dingen om te doen',
      'do',
    ]);
  });

  it('in the page: from what the app answers', () => {
    const s = page();
    s.settings.roles = {
      current: {
        grid: [{ deviceId: 'p1' }],
        'battery_meter:b': [{ deviceId: 'ac' }],
        pv_ac: [],
      },
    };
    s.settings.emsGroup = { shared: true };
    s.api['GET /plan/settings'] = () => ({
      values: { capKwh: 7.2, salderingEnd: '2020-01-01' },
      capStored: true,
      model: 'S2400',
      models: [{ id: 'S2400', name: 'S2400' }],
    });
    s.api['GET /group'] = () => ({
      settings: { shared: true, amps: 16, plugs: ['a'] },
      plugs: [{ id: 'a' }, { id: 'b' }],
    });
    s.api['GET /messages'] = () => ({
      settings: { kinds: { plan: { timeline: true }, day: { flow: true } } },
      defaults: { kinds: {} },
    });
    tap(s, 'tabbtn-setup');
    const line = (sheet: string): string =>
      plain(s.byId(`tabbtn-${sheet}`).querySelector('.sh-line-v')!.textContent);
    expect(line('settings')).toBe('S2400, 7,2 kWh');
    expect(line('sources')).toBe('2 van 5');
    expect(line('fuse')).toBe('16 A, gedeeld');
    expect(line('plugs')).toBe('2 stekkers');
    expect(line('notify')).toBe('2 van de 14 soorten');
    s.api['GET /group'] = () => ({
      settings: { shared: true, amps: 16, plugs: ['a'] },
      plugs: [{ id: 'a' }, { id: 'b' }],
      view: { out: { atMs: 1, names: ['A'] } },
    });
    s.page.setupRead(s.homey);
    expect(line('fuse')).toBe('Lijkt uitgevallen');
    // Not read: said, and not taken for "no supplier".
    expect(line('contract')).toBe('niet gelezen');
    Object.assign(s.page, {
      feedInErr: null,
      feedIn: {
        presets: [{ id: 'zonneplan', name: 'Zonneplan' }],
        choice: { supplier: 'zonneplan' },
        end: '2020-01-01',
      },
      lastShadow: { status: null },
    });
    s.page.setupDraw(s.homey);
    expect(line('contract')).toBe('Zonneplan');
    // The tick for a battery that was not tested: only Live asks for it, as
    // on Vandaag.
    for (const [mode, text] of [
      ['shadow', 'S2400, 7,2 kWh'],
      ['live', 'Nakijken'],
    ] as const) {
      s.page.lastShadow = { status: null, mode, support: { ask: true } };
      s.page.setupDraw(s.homey);
      expect(line('settings')).toBe(text);
    }
    // No model chosen: named only when one alone has this capacity. Of more
    // that fit the first was named, an S2400 to the owner of an S4800.
    s.page.lastShadow = { status: null, mode: 'shadow' };
    for (const [fit, text] of [
      [['S2400', 'S4800'], '4,8 kWh'],
      [['S2400'], 'S2400, 4,8 kWh'],
      [[], '4,8 kWh'],
    ] as const) {
      s.api['GET /plan/settings'] = () => ({
        values: { capKwh: 4.8, salderingEnd: '2020-01-01' },
        capStored: true,
        model: null,
        modelGuess: fit,
        models: ['S2400', 'S4800'].map(id => ({ id, name: id })),
      });
      s.page.setupRead(s.homey);
      expect(line('settings'), String(fit)).toBe(text);
    }
    // The recording is read when the page opens; so every line is known.
    expect(s.byId('setHead').hidden).toBe(false);
  });
});
