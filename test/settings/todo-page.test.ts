import { describe, expect, it } from 'vitest';
import { appFaults, type RecorderBrief } from '../../lib/view/app-faults';
import type { OpenAsk } from '../../lib/view/open-asks';
import type { SetupFacts } from '../../lib/view/setup-facts';
import { FEED_IN_PRESETS, feedInUse } from '../../lib/ems/feed-in';
import { noPlanText } from '../../lib/ems/no-plan-text';
import { VOORBEELDEN } from '../backup/examples';
import {
  nl,
  openSettings,
  today,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, round 2: with a fault, or without a plan, "Moet ik iets doen?" gave
 * no answer: it pointed to the top of the same tab, to "tab Vandaag" on tab
 * Vandaag, or had a button to the message itself. Now each fault stands there
 * once: what is wrong, what you do (or that the app does it), and a button to
 * the place for it.
 */

const read = (x: string): string =>
  x
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const N = (k: string): string => read(nl(`settings.notice.${k}`));
const F = (k: string): string => read(nl(`settings.firststeps.${k}`));
const U = (k: string): string => read(nl(`settings.firstuse.${k}`));
/** The same line beside something that does wait for him (0.7.2). */
const quiet = (x: string): string =>
  x.replace(/Je hoeft (?:nog )?niets te doen: (\S)/, (_all, c: string) =>
    c.toUpperCase()
  );
const at = (h: number, m = 0, day = 15): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(19, 5);
const MIN = 60_000;
const HOUR = 60 * MIN;

const step = (id: string, done = true) => ({ id, done });
const START = {
  steps: ['battery', 'sources', 'numbers', 'price', 'group'].map(id =>
    step(id)
  ),
  done: 5,
  shadow: { advice: 'live', days: 5, need: 5 },
  sources: {},
};
const REC: RecorderBrief = {
  startedAt: NOW - 24 * HOUR,
  storageError: null,
  enabled: true,
  offMs: null,
  lastTs: NOW / 1000 - 60,
  lastGoodTs: NOW / 1000 - 60,
};
interface Case {
  mode?: string;
  /** The error of the last plan run, with its code. */
  error?: [string, string | null];
  /** The last good plan; null: never one. */
  ok?: number | null;
  rec?: Partial<RecorderBrief>;
  start?: object | null;
  live?: object;
  now?: object;
  status?: object;
  waits?: string;
  setup?: SetupFacts;
  asks?: OpenAsk[];
}
const READ = {
  at: NOW,
  socPct: 27,
  socketW: -400,
  batteryW: -420,
  p1W: 0,
  houseW: 400,
};
/** Tab Vandaag, with the faults by the app's own rule. */
function draw(c: Case): SettingsPage {
  const mode = c.mode ?? 'live';
  const ok = c.ok === undefined ? NOW - 2 * MIN : c.ok;
  const status = {
    lastRunAt: NOW - 2 * MIN,
    lastOkAt: ok,
    lastError: c.error?.[0] ?? null,
    errorCode: c.error?.[1] ?? null,
    last:
      ok === null
        ? null
        : {
            a0: 'SELF',
            soc: 27,
            soc0: 27,
            res: 0,
            min: 10,
            blocks: '15-12 19:00-24:00 SELF 10%',
          },
    plan: null,
    steer: {
      mode,
      selfMode: 'self',
      live: {
        active: mode === 'live',
        interlock: { ok: true, reasons: [] },
        ...c.live,
      },
    },
    ...c.status,
  };
  const r = {
    mode,
    start: c.start === undefined ? START : c.start,
    status,
    setup: c.setup,
    asks: c.asks,
    report: null,
    today: [],
    sun: [],
    quick: c.waits
      ? {
          atMs: NOW,
          mode,
          steers: false,
          waits: c.waits,
          holds: true,
          ready: true,
          tonight: null,
          charging: null,
          reserve: { pct: 0, was: null, base: 'ems' },
        }
      : null,
    faults: appFaults({
      nowMs: NOW,
      mode: mode as 'live',
      recorder: { ...REC, ...c.rec },
      plan: status as never,
    }),
  };
  const s = openSettings({ nowMs: NOW, nested: true });
  s.page.activeTab = 'overview';
  s.page.ovNow = c.now ?? READ;
  s.api['GET /ems/shadow'] = () => r;
  s.api['GET /ems/now'] = () => c.now ?? READ;
  s.page.load(s.homey);
  return s;
}
const lines = (s: SettingsPage): FakeEl[] =>
  s.byId('ovStartCard').querySelectorAll('.ux1-att');
/** The one line about it: its words, and where its button goes. */
function only(s: SettingsPage): { text: string; go: string | null } {
  expect(lines(s).map(x => read(x.textContent))).toHaveLength(1);
  const line = lines(s)[0]!;
  return {
    text: read(line.textContent),
    go: line.querySelector('button')?.attrs['data-go'] ?? null,
  };
}
const all = (s: SettingsPage): string => read(today(s).textContent);
const times = (text: string, part: string): number =>
  text.split(part).length - 1;

const HTTP: [string, null] = [
  'GET /api/manager/devices/device: HTTP 503',
  null,
];
const old = at(18, 0);

describe('no plan: what is wrong, what you do, and the place for it', () => {
  it.each<[string, Case, string[], string | null]>([
    [
      'an error nobody can read',
      { error: HTTP, ok: old },
      ['Er komt geen nieuw plan. Het laatste goede plan is van', N('do_plan')],
      'help',
    ],
    [
      'never one since the start',
      { error: HTTP, ok: null },
      [F('att_plan_none'), N('do_plan')],
      'help',
    ],
    [
      'the meter of the grid is not chosen any more',
      { error: ['role grid: null', 'no_grid'], ok: old },
      [U('no_grid_why'), U('no_grid_todo')],
      'sources',
    ],
    [
      'no meters at all',
      { error: ['geen bronnen', 'no_sources'], ok: null, start: null },
      [U('no_sources_why'), U('no_sources_todo')],
      'sources',
    ],
    [
      'the battery is not in Homey any more',
      {
        error: ['accu-apparaat niet gevonden in Homey', 'no_battery'],
        ok: old,
      },
      [U('no_battery_why'), U('no_battery_todo')],
      'settings',
    ],
    [
      // 0.7.2: put right in Homey: there is no sheet to go to.
      'the battery is not shared with the app',
      {
        error: ['de accu is niet gedeeld met deze app', 'battery_hidden'],
        ok: old,
      },
      [U('battery_hidden_why'), U('battery_hidden_todo')],
      null,
    ],
    [
      'no prices',
      { error: ['energy: 0 days', 'no_prices'], ok: old },
      [F('att_prices')],
      'help',
    ],
  ])('%s', (_name, c, words, go) => {
    for (const mode of ['live', 'shadow']) {
      const s = draw({
        ...c,
        mode,
        waits: 'De app kan nu geen plan maken.',
      });
      const line = only(s);
      for (const w of words) expect(line.text).toContain(w);
      expect(line.go).toBe(go);
      // Once on the tab: not again at the plan.
      const said = all(s);
      for (const w of words) expect(times(said, w), w).toBe(1);
      // No button to this same message, and nothing that points to it.
      expect(said).not.toContain('tab Vandaag zegt waarom');
      expect(said).not.toContain('bovenaan dit tabblad');
      expect(said).not.toContain(read(nl('settings.overview.go_plan')));
      expect(said).not.toContain(read(nl('settings.day.calm')));
      // The words of the error itself: folded, once.
      const tech = lines(s)[0]!.querySelector('details')!;
      expect(read(tech.querySelector('summary')!.textContent)).toBe(U('tech'));
      expect(read(tech.textContent)).toContain(c.error![0]);
      expect(times(said, c.error![0])).toBe(1);
    }
  });

  // One missed run says nothing (lib/view/app-faults.ts: twenty minutes): no
  // alarm, but not "heeft alles wat hij nodig heeft" either.
  it('one run that fails: calm, in words, and that the app tries again', () => {
    const s = draw({ error: HTTP, ok: NOW - 6 * MIN });
    expect(lines(s)).toHaveLength(0);
    const start = read(s.byId('ovStartCard').textContent);
    expect(start).toContain(read(nl('settings.day.calm')));
    expect(start).toContain(N('calm_plan'));
    expect(start).not.toContain(F('no_live'));
    const plan = s.byId('shadow').querySelector('.es-box')!;
    expect(read(plan.textContent)).toContain(N('plan_failed'));
    expect(read(plan.textContent)).toContain(N('do_plan'));
    expect(plan.querySelector('details')!.textContent).toContain('HTTP 503');
  });

  it('the plan below it says that it is an old one, and nothing more', () => {
    const s = draw({ error: HTTP, ok: old });
    const plan = read(s.byId('shadow').textContent);
    expect(plan).toContain('Dit is het laatste plan, van');
    expect(plan).not.toContain('Fout');
    expect(read(s.byId('planMode').textContent)).toBe('');
  });

  it('a new user: the steps lead, and the plan says what it waits for', () => {
    const steps = [step('battery'), step('sources', false), step('numbers')];
    const s = draw({
      error: ['geen bronnen', 'no_sources'],
      ok: null,
      mode: 'shadow',
      start: { ...START, steps, done: 2 },
    });
    expect(lines(s)).toHaveLength(0);
    expect(read(s.byId('shadow').textContent)).toContain(U('no_sources_todo'));
    // Something else than a step: said above, in words.
    const other = draw({
      error: HTTP,
      ok: null,
      mode: 'shadow',
      start: { ...START, steps, done: 2 },
    });
    // 0.7.2: not that there is nothing to do, with a step open under it.
    expect(only(other).text).toContain(quiet(N('do_plan')));
    expect(quiet(N('do_plan'))).toMatch(/^De app probeert het elke 5 minuten/);
  });

  it('the wait of the first day is no fault; nor is Uit', () => {
    const wait = draw({ error: ['wacht', 'profile_wait'], ok: null });
    expect(lines(wait)).toHaveLength(0);
    const off = draw({ error: HTTP, ok: old, mode: 'off' });
    expect(lines(off)).toHaveLength(0);
  });

  it('the words of the app itself do not send you to tab Vandaag', () => {
    for (const lang of ['nl', 'en'] as const) {
      expect(noPlanText(null, lang)).not.toMatch(/tab (Vandaag|Today)/);
      expect(noPlanText(null, lang)).toMatch(/5 minu/);
    }
  });

  it('tab Sturing has the way to why', () => {
    const s = draw({
      error: HTTP,
      ok: old,
      waits: noPlanText(null, 'nl'),
    });
    s.page.showTab(s.homey, 'schedule');
    const box = s.byId('steerStatus');
    expect(read(box.textContent)).toContain('geen plan');
    expect(box.querySelector('[data-go="overview"]')).not.toBeNull();
    // Not while it steers.
    const well = draw({});
    well.page.showTab(well.homey, 'schedule');
    expect(
      well.byId('steerStatus').querySelector('[data-go="overview"]')
    ).toBeNull();
  });
});

describe('the battery', () => {
  const away = {
    ...READ,
    batteryAway: { old: false, sinceMs: at(14, 5), chargesW: null },
  };

  it('out of reach: one line, with what to look at', () => {
    for (const mode of ['off', 'shadow', 'live']) {
      const line = only(draw({ now: away, mode }));
      expect(line.text).toContain('De app kan de accu niet bereiken');
      expect(line.text).toContain('Kijk of hij stroom en wifi heeft');
      expect(line.go).toBe('help');
      expect(line.text.includes(N('away_live'))).toBe(mode === 'live');
    }
  });

  it('Live waits for it: still one line, that says what the app does', () => {
    const s = draw({
      now: away,
      live: {
        awaySince: at(14, 11),
        interlock: {
          ok: false,
          reasons: ['de accu is niet verbonden'],
          codes: ['no_battery'],
        },
      },
    });
    const line = only(s);
    expect(line.text).toContain('De accu is sinds 14:05 niet verbonden');
    expect(line.text).toContain(N('away_live'));
    // Once on the tab.
    expect(times(all(s), 'Kijk of hij stroom en wifi heeft')).toBe(1);
  });

  it('and the plan fails for that reason: still one line', () => {
    const last = {
      a0: 'SELF',
      soc: 27,
      soc0: 27,
      res: 0,
      min: 10,
      safe: 'SoC 300 min oud',
      blocks: '15-12 19:00-24:00 SELF 10%',
    };
    const s = draw({ now: away, status: { last } });
    expect(only(s).text).toContain('De app kan de accu niet bereiken');
  });

  // A battery that is away for days hides no fault that is not its doing.
  it.each<[string, Case, string]>([
    ['no prices', { error: ['0 days', 'no_prices'] }, F('att_prices')],
    ['too few', { status: { pricesShort: true } }, F('att_prices')],
    ['no grid meter', { error: ['grid', 'no_grid'] }, U('no_grid_why')],
  ])('away, and %s as well: two lines', (_name, c, words) => {
    for (const mode of ['shadow', 'live']) {
      const s = draw({ now: away, mode, ok: old, ...c });
      const said = lines(s).map(x => read(x.textContent));
      expect(said).toHaveLength(2);
      expect(said[0]).toContain('De app kan de accu niet bereiken');
      // 0.7.2: "Je hoeft niets te doen" not beside the other line.
      expect(said[1]).toContain(quiet(words));
      expect(times(all(s), quiet(words))).toBe(1);
    }
  });

  it('nearly empty and it does not charge: in the same place', () => {
    const s = draw({ now: { ...READ, socPct: 3, socketW: 0, batteryW: 0 } });
    const line = only(s);
    expect(line.text).toContain('Onder 8 % hoort hij zichzelf bij te laden');
    expect(line.go).toBe('battery');
    expect(times(all(s), 'Onder 8 % hoort hij')).toBe(1);
  });
});

describe('the app itself', () => {
  it.each<[string, Partial<RecorderBrief>, string[], string]>([
    [
      'recording fails',
      { lastTs: at(10, 9) / 1000, lastGoodTs: at(10, 9) / 1000 },
      ['Het opnemen lukt niet', N('do_rec')],
      'record',
    ],
    [
      'recording is off',
      { enabled: false },
      [F('att_rec_off'), N('do_rec_off')],
      'record',
    ],
    [
      'the storage does not work',
      { storageError: 'SQLITE_CORRUPT' },
      ['De opslag van de app werkt niet', 'Start de app opnieuw in Homey'],
      'system',
    ],
  ])('%s', (_name, rec, words, go) => {
    const line = only(draw({ rec }));
    for (const w of words) expect(line.text).toContain(w);
    expect(line.go).toBe(go);
  });

  it('Homey gives nothing: one line, and that the app tries again', () => {
    const line = only(
      draw({ rec: { lastGoodTs: at(10, 9) / 1000 }, error: HTTP, ok: old })
    );
    expect(line.text).toContain('Homey geeft de app geen gegevens');
    expect(line.text).toContain(N('do_homey'));
  });

  it('a plug that stopped: what to look at', () => {
    const s = draw({
      status: {
        staleDevices: [{ id: 'k', name: 'Keuken', since: at(9), why: 'quiet' }],
      },
    });
    expect(only(s).text).toContain(N('do_stale'));
    expect(only(s).go).toBe('plugs');
  });

  it('no answer at all: what that is, and that the page goes on asking', () => {
    const s = draw({});
    s.homey = Object.assign(s.homey, {
      api: (_m: string, _u: string, _b: unknown, done: (e: string) => void) =>
        done('HTTP 500: broken'),
    });
    s.page.load(s.homey);
    const text = read(s.byId('overview').textContent);
    expect(text).toContain(N('no_answer'));
    expect(text).toContain(N('no_answer_do'));
    expect(text).toContain('HTTP 500');
    // Right after a start: calm, and without a button that is not there.
    const early = openSettings({ nowMs: NOW, nested: true });
    early.page.activeTab = 'overview';
    early.page.load(early.homey);
    expect(read(early.byId('overview').textContent)).toBe(N('starting'));
    expect(N('starting')).not.toContain(nl('settings.data.refresh'));
  });

  it('nothing wrong: “Je hoeft niets te doen”, and no line', () => {
    const s = draw({});
    expect(lines(s)).toHaveLength(0);
    expect(read(s.byId('ovStartCard').textContent)).toContain(
      read(nl('settings.day.calm'))
    );
  });
});

describe('what is still open on Instellen stands on Vandaag as well', () => {
  const READY: SetupFacts = {
    capStored: true,
    grid: true,
    supplier: 'zonneplan',
    end: '2027-01-01',
    group: { chosen: true, shared: true, plugs: 2, out: false, mains: true },
  };
  const T = (k: string): string => read(nl(`settings.today_more.${k}`));
  /** The line above the list of Instellen, from the same facts, read there. */
  function head(s: SettingsPage, x: SetupFacts, c: Case): string {
    s.settings.roles = {
      current: x.grid ? { grid: [{ deviceId: 'p1' }] } : {},
    };
    if (x.group.chosen) s.settings.emsGroup = { shared: x.group.shared };
    s.api['GET /plan/settings'] = () => ({
      values: { capKwh: 7.2 },
      capStored: x.capStored,
      models: [],
    });
    s.api['GET /group'] = () => ({
      settings: {
        shared: x.group.shared,
        amps: 16,
        plugs: Array.from({ length: x.group.plugs }, (_, i) => `p${i}`),
      },
      plugs: [],
      view: { out: x.group.out ? { atMs: 1, names: ['A'] } : null },
    });
    s.api['GET /feedin'] = () => ({
      presets: FEED_IN_PRESETS,
      checked: '',
      unclear: [],
      choice: x.supplier ? { supplier: x.supplier, overrides: {} } : null,
      rule: feedInUse({ supplier: x.supplier })?.rule ?? null,
      end: x.end,
    });
    s.api['GET /messages'] = () => ({
      settings: { kinds: {} },
      defaults: { kinds: {} },
    });
    s.api['GET /backup'] = () => VOORBEELDEN.rust_nog_niets;
    s.page.recRead = true;
    s.byId('recEnabled').checked = c.rec?.enabled !== false;
    s.page.showTab(s.homey, 'setup');
    return read(s.byId('setHead').textContent);
  }

  it.each<[string, Partial<SetupFacts>, Case, Array<[string, string]>]>([
    ['everything is set', {}, {}, []],
    [
      'no supplier while net metering ends',
      { supplier: null },
      {},
      [['contract', 'Stroomcontract: verandert 1 januari.']],
    ],
    [
      'the energy tax of the new year',
      {},
      { status: { energyTax: { year: 2027 } } },
      // The formula to copy stands there.
      [['prices', 'Stroomcontract: nieuwe belasting 2027.']],
    ],
    [
      'the group was never chosen',
      { group: { ...READY.group, chosen: false, shared: false, plugs: 0 } },
      {},
      [['fuse', 'Meterkast: nog kiezen.']],
    ],
    [
      'a shared group without its plugs, and no supplier',
      { supplier: null, group: { ...READY.group, plugs: 0 } },
      {},
      [
        ['contract', 'Stroomcontract: verandert 1 januari.'],
        ['fuse', 'Meterkast: kies de stekkers.'],
      ],
    ],
    [
      'the group is out',
      { group: { ...READY.group, out: true } },
      {},
      [['fuse', 'Meterkast: lijkt uitgevallen.']],
    ],
    [
      'the capacity was never chosen',
      { capStored: null },
      {},
      [['settings', 'Accu: nog invullen.']],
    ],
    // Vandaag has words of its own for these: once, and it still counts.
    [
      'the recording is off',
      {},
      { rec: { enabled: false } },
      [['record', F('att_rec_off')]],
    ],
  ])('%s', (_name, over, c, want) => {
    const facts = { ...READY, ...over };
    const s = draw({ ...c, setup: facts });
    const now = lines(s);
    expect(now.map(x => x.querySelector('button')?.attrs['data-go'])).toEqual(
      want.map(x => x[0])
    );
    want.forEach(([, words], i) =>
      expect(read(now[i]!.textContent)).toContain(words)
    );
    const card = read(s.byId('ovStartCard').textContent);
    // "Je hoeft niets te doen" only when Instellen says so too.
    expect(card.includes(read(nl('settings.day.calm')))).toBe(!want.length);
    expect(card.includes(F('title_todo'))).toBe(want.length > 0);
    expect(head(s, facts, c)).toBe(
      want.length === 0
        ? 'Alles is ingesteld'
        : want.length === 1
          ? 'Nog 1 ding om te doen'
          : `Nog ${want.length} dingen om te doen`
    );
  });

  it.each<[string, OpenAsk[], string[], string]>([
    [
      'which supplier, from 1 January',
      [{ id: 'supplier', kind: 'supplier' }],
      ['contract: 1 vraag voor je'],
      'Nog 1 ding om te doen',
    ],
    [
      'about the plugs, on two sheets, and which model',
      [
        { id: 'replace:a', kind: 'replace', old: 'A', new: 'B' },
        { id: 'behind:b', kind: 'behind', plugs: ['C'], front: 'D' },
        { id: 'model', kind: 'model' },
      ],
      [
        'settings: 1 vraag voor je',
        'fuse: 1 vraag voor je',
        'plugs: 1 vraag voor je',
      ],
      'Nog 3 dingen om te doen',
    ],
    [
      'two on one sheet',
      [
        { id: 'behind:b', kind: 'behind', plugs: ['C'], front: 'D' },
        { id: 'behind:e', kind: 'behind', plugs: ['F'], front: 'E' },
      ],
      ['fuse: 2 vragen voor je'],
      'Nog 1 ding om te doen',
    ],
    [
      'one that is asked on another tab',
      [{ id: 'away:1', kind: 'away', days: ['zo 13-12'] }],
      [],
      'Alles is ingesteld',
    ],
  ])('a question of the app: %s', (_name, asks, want, verdict) => {
    const facts = { ...READY, end: '' };
    const s = draw({ setup: facts, asks });
    expect(read(s.byId('ovStartCard').textContent)).not.toContain(
      read(nl('settings.day.calm'))
    );
    expect(head(s, facts, {})).toBe(verdict);
    const said = s
      .byId('tab-setup')
      .querySelectorAll('.sh-do')
      .filter(x => x.className.includes('sh-line-v'))
      .map(x => `${x.parent!.attrs['data-tab']}: ${read(x.textContent)}`);
    expect(said).toEqual(want);
    // Put away on Vandaag: not here either.
    s.page.oqLater = asks.map(a => a.id);
    s.page.setupDraw(s.homey);
    expect(read(s.byId('setHead').textContent)).toBe('Alles is ingesteld');
  });

  it('says what you do there, in words, and why', () => {
    const s = draw({ setup: { ...READY, supplier: null } });
    const text = read(lines(s)[0]!.textContent);
    expect(text).toContain(T('do_contract_ends'));
    // The new tax: the formula to copy stands at Inzicht, Kosten.
    const tax = draw({
      setup: READY,
      status: { energyTax: { year: 2027, next: '([[price]] + 0.1) * 1.21' } },
    });
    expect(read(lines(tax)[0]!.textContent)).toContain(T('do_contract_tax'));
  });

  it('not said twice: the meter of the grid, the tick for the battery', () => {
    const grid = draw({
      error: ['role grid: null', 'no_grid'],
      ok: old,
      setup: { ...READY, grid: false },
    });
    expect(only(grid).go).toBe('sources');
    const ask = draw({ setup: { ...READY, capStored: null } });
    ask.page.lastShadow.support = { ask: true, title: 'x', reason: 'model' };
    ask.page.renderOverview(ask.homey, ask.page.lastShadow);
    expect(only(ask).go).toBe('settings');
  });

  it('a new user: those are the steps of “Begin hier”', () => {
    const steps = [step('battery'), step('sources', false), step('numbers')];
    const s = draw({
      mode: 'shadow',
      start: { ...START, steps, done: 2 },
      setup: { ...READY, supplier: null, grid: false },
    });
    expect(lines(s)).toHaveLength(0);
  });

  it('an app of before that does not tell it: as it was', () => {
    expect(lines(draw({}))).toHaveLength(0);
  });
});
