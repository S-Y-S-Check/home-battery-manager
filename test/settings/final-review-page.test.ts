import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_NOTIFY } from '../../lib/ems/messages';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import { START_SHADOW_DAYS, startSteps } from '../../lib/view/start-steps';
import {
  choose,
  giveUp,
  nl,
  openSettings,
  said,
  takeBack,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.5.6, final review of the settings page (section "page" of the review):
 * the jumps of "Begin hier" open the fold their target stands in, the help
 * tab tells the same six steps, tab Meldingen has the save bar and a short
 * table, the new parts have a help topic, the drawings of the help tab
 * speak the language of the page, and every jump to a tab looks and reads
 * the same. (The capacity after an update, the three items of the fine
 * tuning and "Niet thuis" are in setup-tabs, tune-page, profile-tune-page,
 * batteries-page and away-page.)
 */

const root = path.join(__dirname, '../..');
const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
type Texts = Record<string, Record<string, string>>;
const locale = (lang: string): Texts =>
  (
    JSON.parse(
      readFileSync(path.join(root, `locales/${lang}.json`), 'utf8')
    ) as { settings: Texts }
  ).settings;
const NL = locale('nl');
const EN = locale('en');
const plain = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const style = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));

/** The page in English: every text from locales/en.json. */
function english(s: SettingsPage): void {
  const all = JSON.parse(
    readFileSync(path.join(root, 'locales/en.json'), 'utf8')
  ) as unknown;
  (s.homey as { __: (key: string) => string }).__ = key => {
    const v = key
      .split('.')
      .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], all);
    if (typeof v !== 'string') throw new Error(`no English text for ${key}`);
    return v;
  };
}

/** Every fold around a tag, from the inside out. */
function foldsAround(x: FakeEl): FakeEl[] {
  const out: FakeEl[] = [];
  for (let p = x.parent; p; p = p.parent) if (p.tag === 'details') out.push(p);
  return out;
}
type Scroll = { scrollIntoView?: () => void };

/** A page with its tags inside each other and tab Instellingen answered. */
function nested(): SettingsPage {
  const s = openSettings({ nested: true });
  s.api['GET /plan/settings'] = () => ({
    defs: SETTING_DEFS,
    ...readPlanSettings(null),
    device: { minSocPct: 10, maxSocPct: 100 },
    solarAdvice: null,
    cold: null,
  });
  // 0.7.2: a new plug (applNew).
  s.api['GET /appliances'] = () => ({
    ready: true,
    views: [],
    settings: { devices: {} },
    unrecorded: [{ id: 'x', name: 'Boiler' }],
  });
  return s;
}

describe('a jump to a card opens the fold it stands in (page-2)', () => {
  // Every jump of the page: ovGo(Homey, tab, anchor) and the steps.
  const calls = [
    ...html.matchAll(/ovGo\(\s*Homey,\s*'(\w+)',\s*'([\w-]+)'\s*\)/g),
  ].map(m => [m[1]!, m[2]!] as const);
  const stepGo = openSettings().page.UX1_STEP_GO as Record<string, string[]>;
  const targets = new Map<string, string>();
  for (const [tab, anchor] of calls) targets.set(anchor, tab);
  for (const go of Object.values(stepGo)) {
    if (go[1]) targets.set(go[1], go[0]!);
  }

  it('knows the jumps of the page', () => {
    expect([...targets.keys()].sort()).toEqual(
      [
        // 0.7.0: the plugs that stopped reporting.
        'applDevices',
        // 0.5.7: to the hidden devices, and to the advice per device.
        'applHidden',
        // 0.6.4: the meters with a task, to replace one.
        'applMeters',
        // 0.7.2: the plugs that are not recorded yet.
        'applNew',
        'awayFold',
        'grpCard',
        'mbFold',
        'ntKinds',
        'priceHelp',
        'psProfile',
        // 0.6.9: from "Direct regelen": the reserve, the strategy, the mode.
        'rsvCard',
        'schBaseTitle',
        'steerCard',
        // P20: the roof planes (step "planes" of "Begin hier").
        'srcPlanes',
        'steering',
        // 0.7.0: the storage that does not work.
        'sysDbSec',
        'tariffTitle',
        'usageProfile',
      ].sort()
    );
    expect(stepGo).toEqual({
      sources: ['sources'],
      numbers: ['settings'],
      price: ['contract', 'priceHelp'],
      group: ['fuse', 'grpCard'],
      planes: ['sources', 'srcPlanes'],
    });
  });

  it.each([...targets.entries()])(
    '%s on tab %s: on that tab, in view, every fold around it open',
    (anchor, tab) => {
      const s = nested();
      s.page.showTab(s.homey, tab);
      const x = s.byId(anchor);
      // The target stands on the tab the button opens.
      expect(x.closest('#tab-' + tab)).not.toBeNull();
      const around = foldsAround(x);
      const folds = x.tag === 'details' ? [x, ...around] : around;
      for (const d of folds) d.open = false;
      let seen = 0;
      const mark = (): number => seen++;
      (x as Scroll).scrollIntoView = mark;
      s.page.ovJump(anchor);
      s.timeouts();
      expect(folds.every(d => d.open)).toBe(true);
      expect(seen).toBeGreaterThan(0);
    }
  );

  it('the calculator and the group stand in a fold, on a sheet of their own', () => {
    // So this test would notice when a target moves out of its fold.
    const s = nested();
    expect(foldsAround(s.byId('priceHelp')).map(d => d.id)).toEqual([
      'pxSetupFold',
    ]);
    expect(foldsAround(s.byId('grpCard')).map(d => d.id)).toEqual(['grpFold']);
    expect(foldsAround(s.byId('steering')).map(d => d.id)).toEqual([
      'pxSteeringFold',
    ]);
    // 0.7.0: nothing else stands there, so it is open.
    for (const id of ['pxSetupFold', 'grpFold', 'applSetup'])
      expect(html).toMatch(new RegExp(`<details[^>]*id="${id}"[^>]* open>`));
  });

  it('“Begin hier”: each step with a jump lands on its card', () => {
    const s = nested();
    s.page.renderOverview(s.homey, {
      status: {},
      start: startSteps({
        batteries: 1,
        roles: null,
        planSaved: false,
        priceFormula: null,
        groupSaved: false,
        mode: 'shadow',
        periods: [],
      }),
    });
    const card = s.byId('ovStartCard');
    const walked: string[] = [];
    for (const row of card.querySelectorAll('.ux1-step')) {
      const id = row.attrs['data-step']!;
      const go = stepGo[id];
      const button = row.querySelector('button');
      if (!go) {
        expect(button, id).toBeNull();
        continue;
      }
      expect(button, id).not.toBeNull();
      button!.fire('click');
      expect(s.page.activeTab).toBe(go[0]);
      if (go[1]) {
        const x = s.byId(go[1]);
        for (const d of foldsAround(x)) d.open = false;
        (x as Scroll).scrollIntoView = () => undefined;
        s.timeouts();
        expect(
          foldsAround(x).every(d => d.open),
          id
        ).toBe(true);
      }
      walked.push(id);
    }
    expect(walked).toEqual(['sources', 'numbers', 'price', 'group']);
  });
});

describe('“Eerste stappen” in the help equals “Begin hier” (page-3)', () => {
  const steps = (s: SettingsPage): FakeEl[] =>
    s.byId('help-first').querySelectorAll('li');

  it('the same six steps, with the same jumps', () => {
    const s = nested();
    s.page.renderHelp(s.homey);
    const stepGo = s.page.UX1_STEP_GO as Record<string, string[]>;
    expect(steps(s).map(li => li.attrs['data-step'])).toEqual([
      'battery',
      'sources',
      'numbers',
      'price',
      'group',
      'shadow',
    ]);
    for (const li of steps(s)) {
      const id = li.attrs['data-step']!;
      const b = li.querySelector('button');
      if (id === 'battery') {
        expect(b).toBeNull();
        continue;
      }
      const tab = id === 'shadow' ? 'schedule' : stepGo[id]![0]!;
      expect(b!.attrs['data-go'], id).toBe(tab);
      expect(b!.className).toBe('btn ux1-go hy-nostyle');
    }
    // Step 4 opens the fold of the calculator, as the card does.
    const fold = s.byId('pxSetupFold');
    fold.open = false;
    steps(s)[3]!.querySelector('button')!.fire('click');
    (s.byId('priceHelp') as Scroll).scrollIntoView = () => undefined;
    s.timeouts();
    expect(s.page.activeTab).toBe('contract');
    expect(fold.open).toBe(true);
  });

  it('the days in Schaduw are those of the app, in both languages', () => {
    expect(START_SHADOW_DAYS).toBe(5);
    expect(NL.help!.first_6).toContain('minstens vijf dagen');
    expect(EN.help!.first_6).toContain('at least five days');
    for (const t of [NL, EN]) {
      expect(t.help!.first_6).not.toMatch(/zeven|seven/);
    }
  });

  it('the group step asks for a choice from everyone', () => {
    // The card only ticks after a tap, also with a group of its own.
    expect(NL.help!.first_5).toMatch(
      /^Kies de groep van de accu: eigen of gedeeld/
    );
    expect(NL.help!.first_5).toContain('ook als die al goed staat');
    expect(NL.help!.first_5).not.toMatch(/Stel dan/);
    // 0.7.2: "group" is Dutch for it: everywhere the word a stranger knows.
    expect(EN.help!.first_5).toMatch(
      /^Choose the battery’s circuit in the fuse box/
    );
    for (const text of [
      EN.firststeps!.group,
      EN.group!.title,
      EN.needs!.group_q,
    ])
      expect(text).toMatch(/circuit/i);
    // Said after "Your meters are saved" and after "Usable capacity: 7.2 kWh".
    for (const text of [EN.change!.plan_first, EN.change!.plan_next])
      expect(text).toMatch(/^The (first|next) plan uses (it|this)/);
    expect(EN.firstuse!.no_prices_todo).toContain('it only works with prices');
    expect(EN.help!.first_5).toContain('even if it is already right');
    expect(NL.firststeps!.group).toContain('eigen of gedeeld');
  });

  it("the maker's app has one name in every text of the page", () => {
    const all = (t: Texts): string => JSON.stringify(t);
    // 0.6.0 (owner, 20-12): that one name is "de app van de fabrikant"
    // now; the brand's own names for its app change.
    expect(all(NL)).toContain('de app van de fabrikant');
    expect(all(NL)).not.toMatch(
      /Sunpura-app|Sunpura Plus|Sunpura app|de app van de accu/
    );
    expect(all(EN)).toContain("the manufacturer's app");
    expect(all(EN)).not.toMatch(
      /Sunpura app|Sunpura Plus|vendor app|battery[’']s own app/
    );
    expect(NL.help!.first_3).toContain('de app van de fabrikant');
    expect(NL.firststeps!.numbers_sub).toContain('de app van de fabrikant');
  });
});

describe('Instellen, Meldingen: a tick saves, and a short table (page-4)', () => {
  const NOTIFY = {
    kinds: { plan: { timeline: true, flow: false } },
    planHours: [8],
    reportHour: 7,
  };
  const open = (): SettingsPage => {
    const s = openSettings({ nested: true });
    s.settings.notifySettings = NOTIFY;
    s.api['GET /messages'] = () => ({
      settings: s.settings.notifySettings,
      defaults: { kinds: {} },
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
  const stored = (s: SettingsPage): Record<string, object> =>
    (s.settings.notifySettings as { kinds: Record<string, object> }).kinds;

  it('a tick is saved at once; the bar says it, with a way back', () => {
    const s = open();
    expect(s.byId('ux3Bar').hidden).toBe(true);
    const flow = row(s, 'plan').querySelectorAll('input')[1]!;
    choose(flow, true);
    expect(stored(s).plan).toEqual({ timeline: true, flow: true });
    expect(s.page.dirtyTab).toBe(null);
    expect(said(s)).toBe(
      'Het plan in woorden, Flowkaart: aan. ' +
        plain(nl('settings.notify.saved'))
    );
    expect(s.byId('ux3BarSave').hidden).toBe(true);
    takeBack(s);
    expect(s.settings.notifySettings).toEqual(NOTIFY);
    expect(row(s, 'plan').querySelectorAll('input')[1]!.checked).toBe(false);
  });

  it('a save that fails: the tick is back as it was, and why', () => {
    const s = open();
    delete s.api['POST /page/change'];
    const flow = row(s, 'plan').querySelectorAll('input')[1]!;
    choose(flow, true);
    giveUp(s);
    expect(said(s)).toContain(nl('settings.change.why_no_answer'));
    expect(said(s)).toContain('App Not Ready');
    expect(row(s, 'plan').querySelectorAll('input')[1]!.checked).toBe(false);
    expect(s.settings.notifySettings).toEqual(NOTIFY);
  });

  it('"Standaard" asks first, and has a way back', () => {
    const s = open();
    s.settings.notifySettings = {
      kinds: { plan: { timeline: false, flow: true } },
      planHours: [8],
      reportHour: 9,
    };
    s.api['GET /messages'] = () => ({
      settings: s.settings.notifySettings,
      defaults: DEFAULT_NOTIFY,
      recent: [],
    });
    s.page.loadNotify(s.homey, true);
    const asked: string[] = [];
    const answer = (yes: boolean): void => {
      (s.homey as { confirm: unknown }).confirm = (
        q: string,
        _i: string,
        done: (e: null, yes: boolean) => void
      ) => {
        asked.push(q);
        done(null, yes);
      };
    };
    answer(false);
    const before = JSON.stringify(s.settings.notifySettings);
    s.byId('ntReset').fire('click');
    expect(asked).toEqual([nl('settings.notify.reset_q')]);
    expect(JSON.stringify(s.settings.notifySettings)).toBe(before);
    answer(true);
    s.byId('ntReset').fire('click');
    expect(s.settings.notifySettings).toEqual(DEFAULT_NOTIFY);
    takeBack(s);
    expect(s.settings.notifySettings).toMatchObject({ reportHour: 9 });
    expect((s.byId('ntReport') as unknown as { value: string }).value).toBe(
      '9'
    );
  });

  it('two lines per kind: the name with its ticks, the description under it', () => {
    const s = open();
    // P20: an extra line under a kind (the tick "also for the other
    // plugs" under "Stekker meet niet meer") is not one of the two.
    const rows = s
      .byId('ntKinds')
      .querySelectorAll('tr')
      .filter(tr => !/\bnt-extra\b/.test(tr.className));
    const kinds = s.page.NT_KINDS as string[];
    expect(rows).toHaveLength(1 + 2 * kinds.length);
    kinds.forEach((k, i) => {
      const top = rows[1 + 2 * i]!;
      const note = rows[2 + 2 * i]!;
      expect(top.className).toBe('nt-row');
      expect(top.querySelectorAll('td')).toHaveLength(4);
      expect(top.textContent).not.toContain(
        nl('settings.notify.kind_' + k + '_note')
      );
      expect(top.querySelectorAll('input')).toHaveLength(2);
      expect(note.className).toBe('nt-note');
      const cells = note.querySelectorAll('td');
      expect(cells).toHaveLength(1);
      expect(cells[0]!.attrs.colspan).toBe('4');
      expect(plain(cells[0]!.textContent)).toBe(
        // 0.6.3: the week report names the first day of the week.
        plain(
          nl('settings.notify.kind_' + k + '_note').replace('{day}', 'maandag')
        )
      );
    });
    expect(style).toContain('.nt-kinds tr.nt-note td {');
  });
});

describe('help topics for the new parts (page-5)', () => {
  const open = (): SettingsPage => {
    const s = openSettings();
    s.page.renderHelp(s.homey);
    return s;
  };

  it('three topics in the contents, each folded, with a jump to its tab', () => {
    const s = open();
    const index = s.byId('helpBody').querySelector('.help-index')!;
    for (const [id, title] of [
      ['recalc', 'Terugrekenen en hoe dicht bij perfect'],
      ['batteries', 'Meer dan één accu'],
      ['profile', 'Slim verbruiksprofiel'],
    ] as const) {
      const topic = s.byId('help-' + id);
      expect(topic.tag).toBe('details');
      // 0.6.0: the title of a topic is a h4 (one step under its group).
      expect(topic.querySelector('h4')!.textContent).toBe(title);
      expect(index.textContent).toContain(title);
      expect(topic.buttons()).toContain('Naar Instellen, Accu');
      expect(topic.textContent).not.toMatch(/\{\w+\}|undefined/);
    }
    // In the words of the cards themselves.
    const recalc = plain(s.byId('help-recalc').textContent);
    expect(recalc).toContain(
      'Terugrekenen (Instellen, Accu, onder Fijnafstelling)'
    );
    expect(recalc).toContain('Hoe dicht bij perfect? (Inzicht, Kosten');
    expect(recalc).toContain(
      'het plan van de app haalde 74 % van wat maximaal kon'.replace(/^h/, 'H')
    );
    expect(plain(NL.perfect!.head!)).toContain(
      'het plan van de app haalde {p} % van wat maximaal kon'
    );
    expect(plain(s.byId('help-batteries').textContent)).toContain(
      NL.batteries!.fold + ' · ' + NL.batteries!.sum_one
    );
    expect(plain(s.byId('help-profile').textContent)).toContain(
      'bij Instellen, Accu, onder Fijnafstelling'
    );
  });

  it('"Instellingen: voorbeelden en gevolgen" names the two sections', () => {
    const s = open();
    const text = plain(s.byId('help-settings').textContent);
    expect(text).toContain('“' + NL.plan_settings!.group_once + '”');
    expect(text).toContain('“' + NL.plan_settings!.group_fine + '”');
    expect(text).toContain(NL.usage!.opt_smart);
    const en = EN.help!.settings_4!;
    expect(en).toContain('“' + EN.plan_settings!.group_once + '”');
    expect(en).toContain('“' + EN.plan_settings!.group_fine + '”');
    expect(en).toContain(EN.usage!.opt_smart);
  });

  it('English has the same topics, and names the cards as the page does', () => {
    const count = (t: Texts, id: string): number =>
      Object.keys(t.help!).filter(k => k.startsWith(id + '_')).length;
    for (const id of ['recalc', 'batteries', 'profile']) {
      expect(count(EN, id)).toBe(count(NL, id));
      expect(count(NL, id)).toBeGreaterThan(3);
    }
    expect(EN.help!.profile_title).toBe(EN.usage!.opt_smart);
    expect(EN.help!.batteries_1).toContain(
      EN.batteries!.fold + ' · ' + EN.batteries!.sum_one
    );
    expect(EN.help!.recalc_4).toContain(
      'The' +
        EN.perfect!.head!.replace(/^.*: the/, '')
          .replace('{p}', '74')
          .replace(/\.$/, '')
    );
  });
});

// 0.7.0: one tap saves; what keeps a button because it is only something
// once it is whole (a block of the week, a roof plane, a lamp) has it filled.
describe('the button that finishes something is filled (page-7)', () => {
  it('in the light and in the dark list of filled buttons', () => {
    const lists = [...style.matchAll(/((?:\s*[#.\w-]+,)+\s*#locSave) \{/g)].map(
      m => m[1]!.split(',').map(x => x.trim())
    );
    expect(lists).toHaveLength(2);
    for (const ids of lists) {
      expect(ids).toContain('button.btn-go');
      expect(ids).toContain('#srcSave');
      expect(ids).toContain('#ux3BarSave');
    }
    for (const x of ['sch-put', 'plane-put', 'lamp-put'])
      expect(html).toMatch(new RegExp(`'btn [^']*btn-go ${x}'`));
    // The buttons Opslaan of the sheets are gone, in the style as well.
    expect(html).not.toMatch(
      /#(ps|tar|sch|schBase|nt|appl|plane|rec|rsv)Save\b/
    );
    expect(html).not.toMatch(
      /id="(ps|tar|sch|schBase|nt|appl|plane|rec|rsv)Save"/
    );
  });
});

describe('the drawings of the help tab speak the language of the page (page-10)', () => {
  /** Every word in a drawing: the texts of the SVGs and the small table. */
  const words = (s: SettingsPage): string[] =>
    s
      .byId('helpBody')
      .querySelectorAll('.help-ex')
      .flatMap(ex =>
        ex
          .all()
          .filter(x => ['text', 'td', 'th', 'p'].includes(x.tag))
          .filter(
            x =>
              x.closest('svg') !== null ||
              x.closest('.help-tbl') ||
              x.tag === 'p'
          )
          .map(x => plain(x.textContent))
      )
      .filter(t => /[a-zA-Zé]{3,}/.test(t));

  it('Dutch page: the words are those of locales/nl.json', () => {
    const s = openSettings();
    s.page.renderHelp(s.homey);
    const mine = words(s);
    expect(mine).toContain('trager bij vol');
    expect(mine).toContain('plant niet, stuurt niet');
    expect(mine).toContain('met de app');
    expect(mine).toContain('● ontladen');
  });

  it('English page: no Dutch word is left in a drawing', () => {
    const s = openSettings();
    english(s);
    s.page.renderHelp(s.homey);
    const mine = words(s);
    expect(mine.length).toBeGreaterThan(40);
    expect(mine).toContain('slower near full');
    expect(mine).toContain('does not plan, does not steer');
    expect(mine).toContain('Shadow');
    expect(mine).toContain('with the app');
    expect(mine).toContain('C start charging');
    expect(mine).toContain('Sat 22:00');
    const dutch =
      /\b(laden|ontladen|vasthouden|bewaren|bewaart|zonder|accu|met de|gem\.|trager|vol|uit|nu|zon|huis|teller|tijd|ondergrens|weer|gemeten|meting|werkelijk|zonsondergang|noodstroomreserve|laadstand|zelfcons|Schaduw|plant|stuurt|groepsbewaking|apparaten|beste|nacht|za|zo)\b/i;
    expect(mine.filter(t => dutch.test(t))).toEqual([]);
  });

  it('no word is written in the drawings themselves any more', () => {
    const at = html.indexOf('var HELP_PICTURES = {');
    const code = html.slice(at, html.indexOf('\n      };\n', at));
    // What is left between quotes: tags, attributes, colours, numbers and
    // the letters of the measuring points.
    const quoted = [...code.matchAll(/'((?:[^'\\\n]|\\.)*)'/g)]
      .map(m => m[1]!)
      .filter(q => /[a-zé]{3,}\s+[a-zé]{2,}/i.test(q))
      .filter(q => !/^(0 [-\d ]+|rotate\(45\)|M|settings\.)/.test(q));
    expect(quoted).toEqual([]);
    expect(code).not.toMatch(/'(uit|nu|laden|reserve|gemeten)'/);
  });

  it('both languages have the same words, with the same holes', () => {
    const a = NL.helppic!;
    const b = EN.helppic!;
    // 0.7.2: the plan in the help is the drawing of tab Vandaag itself.
    expect(Object.keys(a).length).toBeGreaterThan(40);
    expect(Object.keys(b)).toEqual(Object.keys(a));
    const holes = (t: string): string[] => (t.match(/\{\w+\}/g) ?? []).sort();
    for (const k of Object.keys(a)) expect(holes(b[k]!)).toEqual(holes(a[k]!));
    // Every key is drawn.
    for (const k of Object.keys(a)) expect(html, k).toContain(`T('${k}'`);
  });
});

describe('a jump to a tab: one look, one wording (page-11)', () => {
  it('the wording, in both languages', () => {
    expect(NL.overview!.go_tab).toBe('Naar {tab}');
    expect(EN.overview!.go_tab).toBe('Go to {tab}');
    // No second wording for the same jump.
    expect(NL.help!.go_tab).toBeUndefined();
    expect(EN.help!.go_tab).toBeUndefined();
    expect(NL.tariff!.go).toBeUndefined();
    expect(html).not.toMatch(/settings\.(help\.go_tab|tariff\.go)'/);
  });

  it('every button that opens a tab is the same pill', () => {
    const s = nested();
    s.page.showTab(s.homey, 'settings');
    s.page.renderHelp(s.homey);
    const tabs = Object.keys(NL)
      .filter(k => k.startsWith('tab_'))
      .map(k => 'Naar ' + nl('settings.' + k))
      // 0.7.2: the sentence before it says that it is at Instellen.
      .concat(nl('settings.backup.btn_backup'));
    const jumps = (
      s.page.document.querySelectorAll('button') as FakeEl[]
    ).filter(b => b.attrs['data-go'] && /^Naar [A-Z]/.test(b.textContent));
    expect(jumps.length).toBeGreaterThan(15);
    for (const b of jumps) {
      expect(tabs, b.textContent).toContain(b.textContent);
      expect(b.className, b.textContent).toBe('btn ux1-go hy-nostyle');
      expect(b.attrs['data-go'], b.textContent).toBeTruthy();
    }
    // The underlined link of the help tab is only "open all / close all".
    expect(
      s
        .byId('helpBody')
        .querySelectorAll('.ux4-link')
        .map(b => b.textContent)
    ).toEqual([nl('settings.help.all_open'), nl('settings.help.all_close')]);
  });
});

describe('Instellen, Opnemen: the estimate fits a phone (page-13)', () => {
  it('six columns in a smaller, tighter table', () => {
    expect(style).toMatch(/#recEstimate table \{\s*font-size: 0\.75em;/);
    expect(style).toMatch(
      /#recEstimate th,\s*#recEstimate td \{\s*padding: 2px 4px 2px 0;/
    );
    // The last heading was one word too wide for its column ("san per").
    for (const t of [NL, EN]) {
      expect(t.record!.est_year!.split(' ').every(w => w.length <= 6)).toBe(
        true
      );
    }
  });
});
