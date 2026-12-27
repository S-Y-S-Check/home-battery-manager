import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import { liveNeeds, type NeedFacts, trialNeed } from '../../lib/ems/live-needs';
import en from '../../locales/en.json';
import dutch from '../../locales/nl.json';
import {
  flat,
  folds,
  inSight,
  open,
  type Opened,
  outline,
  pieces,
  sentences,
  sheetOf,
  words,
} from './calm-kit';
import { type FakeEl, nl, type SettingsPage } from './page-runner';

/**
 * 0.7.2: part K ("ready for somebody else") and the back-up were made on the
 * page of before the new look. Here they stand in it: in Eenvoudig one short
 * sentence with what one has to know and the rest one tap away, every question
 * counted in "1 vraag voor je", and never "nothing to do" beside something
 * that waits. The states are those of the fake Homey (tools, ?k=...).
 */

// The answers of the app are plain JSON here.
type Any = any; // eslint-disable-line @typescript-eslint/no-explicit-any
type Api = Record<string, Any>;
const T = (k: string, map: Record<string, string | number> = {}): string =>
  Object.entries(map).reduce(
    (x, [n, v]) => x.replaceAll(`{${n}}`, String(v)),
    flat(nl(`settings.${k}`))
  );

const KNOWN: NeedFacts = {
  group: { shared: false },
  mains: '1x25',
  grid: { state: 'moves', w: null },
  money: null,
  platform: 2,
};
const need = (f: Partial<NeedFacts>) => liveNeeds({ ...KNOWN, ...f }, 'nl');
const OUTAGE = { w: 180, own: true, hPerKwh: 5, capKwh: 7.2, minPct: 10 };
const BACKUP = {
  can: 'yes',
  now: { days: 40, from: '2026-11-01', to: '2026-12-10' },
  last: null,
  steers: null,
  job: null,
  result: null,
  previous: null,
  cost: null,
};
const ASKED = { pct: 0, was: null, outage: OUTAGE };
const GROUP = { chosen: true, shared: false, plugs: 0, out: false };

/** All is set up: what the app of the fixture still has open is not of here. */
const ready = (api: Api, r: Any): void => {
  for (const x of r.start.steps) x.done = true;
  r.setup = {
    capStored: true,
    grid: true,
    supplier: 'Zonneplan',
    end: '2027-01-01',
    group: { ...GROUP, mains: true },
  };
  api['GET /group'] = {
    settings: { shared: false, amps: 16, plugs: [], intervene: false },
    plugs: [],
    view: null,
    mains: '1x35',
  };
  api['GET /backup'] = BACKUP;
};
/** What is there on top of the evening of the whole app (page-moments.json). */
const K: Record<string, (api: Api, shadow: Any) => void> = {
  mains: (api, r) => {
    r.needs = need({ mains: null });
    r.setup = { ...r.setup, group: { ...GROUP, mains: false } };
    api['GET /group'] = { ...api['GET /group'], mains: null };
  },
  reserve: (api, r) => {
    r.quick.reserve = { ...r.quick.reserve, ...ASKED, ask: 'open' };
    api['GET /plan/settings'].reserve = r.quick.reserve;
  },
  yes: (api, r) => {
    r.quick.reserve = { ...r.quick.reserve, ...ASKED, pct: 30 };
    api['GET /plan/settings'].reserve = r.quick.reserve;
  },
  backup: (_api, r) => {
    r.backup = { k: 'todo', n: 4 };
  },
  noGrid: (_api, r) => {
    const meters = [{ id: 'x', name: 'P1 meter', why: 'stale', w: 412 }];
    r.status.noGrid = { since: r.status.lastRunAt, own: false, meters };
  },
  still: (_api, r) => {
    r.needs = need({ grid: { state: 'still', w: 0 } });
  },
  oldHomey: (_api, r) => {
    r.needs = need({ platform: 1 });
  },
  notShared: (_api, r) => {
    const since = r.status.lastRunAt - 9e7;
    r.status.staleDevices = [
      { id: 'pv', name: 'Zonnepanelen', since, why: 'gone', hidden: true },
    ];
  },
  shadow: (_api, r) => {
    r.mode = r.status.steer.mode = 'shadow';
    r.status.steer.live = { active: false, interlock: { ok: true, codes: [] } };
  },
  noMeter: api => {
    api['GET /roles'].current.grid = [];
  },
  ownMeter: api => {
    const own = [{ deviceId: 'bat', capability: 'measure_power.grid' }];
    api['GET /roles'].current.grid = own;
    api['GET /roles'].suggested = { grid: own };
  },
  betterMeter: api => {
    api['GET /roles'].current.grid = [
      { deviceId: 'bat', capability: 'measure_power.grid' },
    ];
    api['GET /roles'].suggested = {
      grid: [{ deviceId: 'p1', capability: 'measure_power' }],
    };
  },
  notRecorded: api => {
    api['GET /group'] = {
      settings: { shared: true, amps: 16, plugs: [], intervene: false },
      plugs: [],
      unrecorded: [{ id: 'w', name: 'Wasmachine' }],
      view: null,
      mains: '1x35',
    };
  },
  lost: api => {
    api['GET /appliances'].peaks = {
      ...api['GET /appliances'].peaks,
      days: 14,
      from: '2026-12-01',
      to: '2026-12-14',
      n: 7,
      kwh: 4.6,
      named: [],
      groups: [],
      other: 0,
      last: [],
      lost: {
        plug: 'oven',
        plugName: 'Oven',
        since: 1_796_000_000,
        sizes: [],
        looks: [{ w: 2150, minFrom: 11, minTo: 24 }],
        n: 7,
        days: 4,
        hours: [18],
        hidden: true,
      },
    };
  },
  less: api => {
    const { values } = api['GET /plan/settings'];
    api['GET /plan/settings'].powers = {
      chargeW: values.chargeW,
      dischargeW: values.dischargeW - 100,
    };
  },
};
/** The six steps of a new user, with this about one of them. */
const steps =
  (id: string, more: object, sources: object = {}) =>
  (_api: Api, r: Any): void => {
    r.start = {
      steps: ['battery', 'sources', 'numbers', 'price', 'group', 'shadow'].map(
        x => ({
          id: x,
          done: !['shadow', id].includes(x),
          ...(x === id ? more : {}),
        })
      ),
      done: 4,
      all: false,
      sources: { filled: 1, needed: 5, ...sources },
      shadow: { advice: 'wait', reason: null, days: 1, need: 5, diff: null },
    };
  };
const both =
  (...all: Array<(api: Api, r: Any) => void>) =>
  (api: Api, r: Any): void =>
    all.forEach(f => f(api, r));

const state = (
  what: ((api: Api, r: Any) => void) | string,
  o: Opened = {}
): Opened => ({
  ...o,
  settings: { emsGroup: { shared: false }, emsMains: '1x35', ...o.settings },
  change: api => {
    const f =
      typeof what === 'string'
        ? both(...what.split(' ').map(k => K[k]!))
        : what;
    const r = (api as Api)['GET /ems/shadow'];
    ready(api as Api, r);
    f(api as Api, r);
  },
});
const show = (
  what: Parameters<typeof state>[0],
  sheet = 'overview',
  o: Opened = {}
): SettingsPage => open('charges', sheet, state(what, o));
const card = (s: SettingsPage): FakeEl => s.byId('ovStartCard');
const title = (s: SettingsPage): string =>
  flat(card(s).querySelector('h3')?.textContent ?? '');
/** What stands open on that card, piece by piece. */
const says = (x: FakeEl): string[] => pieces(x).map(y => y[1]);

const NOTHING = (): void => undefined;
const CSS = readFileSync(
  join(__dirname, '../../settings/index.html'),
  'utf8'
).split('</style>')[0]!;
const STATES: Array<[string, string, Parameters<typeof state>[0]]> = [
  ['the main connection was never chosen', 'overview fuse setup', 'mains'],
  ['the backup outlet is asked', 'overview settings schedule', 'reserve'],
  ['the backup outlet: yes', 'settings schedule', 'yes'],
  ['a back-up was put back', 'overview', 'backup'],
  ['all three', 'overview settings fuse', 'mains reserve backup'],
  ['Live without a meter of the grid', 'overview', 'noGrid'],
  ['Live, a meter that stands still', 'overview schedule', 'still'],
  ['Shadow, a meter that stands still', 'overview schedule', 'shadow still'],
  ['an old Homey Pro', 'overview schedule', 'shadow oldHomey'],
  ['a device that is not shared', 'overview', 'notShared'],
  ['no meter of the grid', 'sources', 'noMeter'],
  ['only what the battery passes on', 'sources', 'ownMeter'],
  ['a real meter beside it', 'sources', 'betterMeter'],
  ['a shared group, no plug recorded', 'fuse', 'notRecorded'],
  ['a plug that measures nothing any more', 'appliances', 'lost'],
  [
    'new: the battery is not shared',
    'overview',
    steps('battery', { hidden: true }),
  ],
  [
    'new: only the reading of the battery',
    'overview',
    steps('sources', {}, { own: true }),
  ],
  [
    'new: a better meter',
    'overview',
    steps('sources', { optional: true }, { own: true, better: true }),
  ],
  ['new: one question left', 'overview', steps('numbers', { ask: true })],
  [
    'new: no prices',
    'overview',
    both(steps('price', {}), (_a, r) => {
      r.status.errorCode = 'no_prices';
      r.status.hasFormula = false;
      r.status.last = null;
    }),
  ],
];

describe('the guard, on what part K and the back-up show', () => {
  const cases = STATES.flatMap(([name, sheets, what]) =>
    sheets.split(' ').map(sheet => [name, sheet, what] as const)
  );
  it.each(cases)('%s: %s is calm', (_name, name, what) => {
    const s = show(what, name);
    const sheet = sheetOf(s, name);
    const long = pieces(sheet, true).flatMap(([at, text]) =>
      sentences(text)
        // The plan of the day itself (calmWould) is not of these parts.
        .filter(x => words(x) > 20 && !x.startsWith('Volgens het plan: '))
        .map(x => `${at}: ${x}`)
    );
    expect(long).toEqual([]);
    for (const x of folds(sheet))
      expect(flat(x.textContent)).not.toBe(nl('settings.plan_settings.more'));
    // It looks after every drawing: that changes nothing.
    const once = outline(sheet);
    s.page.sheetRun();
    expect(outline(sheet)).toBe(once);
  });

  it.each(cases)('%s: %s loses nothing', (_name, name, what) => {
    const s = show(what, name, { level: 'full' });
    const sheet = sheetOf(s, name);
    const said = pieces(sheet)
      .map(x => x[1])
      .filter(x => !x.startsWith('Bijgewerkt om '));
    (s.page.levelChoose as (h: unknown, l: string) => void)(s.homey, 'simple');
    const now = flat(
      sheet
        .all()
        .filter(x => !x.classList.contains('sh-in'))
        .map(x => x.children.filter(c => typeof c === 'string').join(''))
        .join(' ')
    );
    for (const x of said.flatMap(sentences))
      if (!now.includes(x))
        expect(
          x.split(' ').filter(w => w.length > 3 && !now.includes(w)),
          x
        ).toEqual([]);
  });
});

describe('"1 vraag voor je" counts what the app asks elsewhere too', () => {
  const MAINS = T('needs.mains_q');
  const OUTLET = T('outage.q');
  const BACK = T('backup.day_todo_n', { n: 4 });
  const asks = (s: SettingsPage): FakeEl[] =>
    card(s)
      .querySelectorAll('.ux1-ask')
      .filter(x => x.parent === card(s));
  const said = (s: SettingsPage): string[] =>
    asks(s).map(x => flat((x.children[0] as FakeEl).textContent));

  it.each([
    ['mains', MAINS, 'Naar Instellen, Meterkast', 'fuse'],
    ['reserve', OUTLET, 'Naar Instellen, Accu', 'settings'],
    ['backup', BACK, 'Naar Back-up', 'backup'],
  ])('%s: one question, and the tap goes there', (k, text, button, sheet) => {
    const s = show(k);
    expect(title(s)).toBe('1 vraag voor je');
    expect(said(s)).toEqual([text]);
    // Until it is answered: "Later" is with the question itself.
    expect(asks(s)[0]!.buttons()).toEqual([button]);
    const all = flat(card(s).textContent);
    expect(all).not.toContain(T('day.calm'));
    expect(all).toContain(T('asks.goes_on'));
    // Not once more as something that has to be done.
    expect(card(s).querySelectorAll('.ux1-att:not(.ux1-ask)')).toHaveLength(0);
    asks(s)[0]!.press(button);
    expect(s.page.activeTab).toBe(sheet);
  });

  it('all of them: three, the first two in sight, the rest behind a line', () => {
    const s = show('mains reserve backup');
    expect(title(s)).toBe('3 vragen voor je');
    expect(said(s)).toEqual([BACK, MAINS]);
    const more = card(s).querySelector('.oq-more')!;
    expect(flat(more.children.map(x => (x as FakeEl).textContent)[0]!)).toBe(
      'Nog 1 vraag'
    );
    expect(flat(more.textContent)).toContain(OUTLET);
  });

  it('why it matters: open in Uitgebreid, one tap away in Eenvoudig', () => {
    const why = T('today_more.do_mains');
    expect(says(card(show('mains', 'overview', { level: 'full' })))).toContain(
      `${MAINS} ${why}`
    );
    const s = show('mains');
    expect(says(card(s)).join(' ')).not.toContain('hoofdzekering');
    const fold = card(s).querySelector('.sh-why')!;
    expect(flat(fold.textContent)).toContain(why);
    expect(flat(fold.querySelector('summary')!.textContent)).toBe(
      `${T('plan_settings.more')}${T('calm.in.ask')}`
    );
  });

  it('answered: "Even geduld" until the app says so, and then nothing to do', () => {
    const s = show('mains');
    asks(s)[0]!.press('Naar Instellen, Meterkast');
    // A slow Homey: the answer comes in after he is back on Vandaag.
    const { api } = s.homey as { api: (...a: unknown[]) => void };
    const late: Array<() => void> = [];
    (s.homey as { api: unknown }).api = (...a: unknown[]) =>
      void late.push(() => api(...a));
    s.page.savesSent = Number(s.page.savesSent) + 1;
    s.page.showTab(s.homey, 'overview');
    s.page.sheetRun();
    expect(said(s)).toEqual([]);
    expect(flat(card(s).textContent)).toContain(T('notice.wait'));
    expect(flat(card(s).textContent)).not.toContain(T('day.calm'));
    const r = structuredClone(s.api['GET /ems/shadow']!(null)) as Any;
    r.setup.group.mains = true;
    s.api['GET /ems/shadow'] = () => r;
    late.splice(0).forEach(f => f());
    expect(flat(card(s).textContent)).toContain(T('day.calm'));
  });

  it('put off ("Later") or answered it is no question any more', () => {
    for (const ask of ['later', undefined])
      expect(
        flat(
          card(
            show((_api, r) => {
              r.quick.reserve = { ...r.quick.reserve, ...ASKED, ask };
            })
          ).textContent
        )
      ).toContain(T('day.calm'));
  });

  it('a group that is not chosen, or is out: that is a task, as it was', () => {
    for (const [group, text] of [
      [{ chosen: false, mains: false }, 'Meterkast: nog kiezen.'],
      [{ shared: true, plugs: 2, out: true, mains: false }, 'uitgevallen'],
    ] as const) {
      const s = show((_api, r) => {
        r.setup = { ...r.setup, group: { ...GROUP, ...group } };
      });
      expect(title(s)).toBe(T('firststeps.title_todo'));
      expect(flat(card(s).textContent)).toContain(text);
      expect(said(s)).toEqual([]);
    }
  });

  it('a new user: his steps ask it, the back-up stands above them', () => {
    const s = show(
      both(
        steps('numbers', { ask: true }),
        (_api, r) => {
          r.start.steps.find((x: Any) => x.id === 'price').done = false;
        },
        K.reserve!,
        K.backup!,
        K.mains!
      )
    );
    expect(title(s)).toBe(T('firststeps.title_begin'));
    // The third step has the question about the outlet; not once more under it.
    expect(said(s)).toEqual([MAINS]);
    const all = says(card(s));
    expect(all.filter(x => x.includes(OUTLET))).toHaveLength(1);
    expect(all.indexOf(BACK)).toBeGreaterThanOrEqual(0);
    expect(all.indexOf(BACK)).toBeLessThan(all.indexOf(T('begin.gain')));
  });

  it('the outlet is all that is left of his steps: a question as the others', () => {
    const s = show(both(steps('numbers', { ask: true }), K.reserve!));
    expect(title(s)).toBe('1 vraag voor je');
    expect(said(s)).toEqual([OUTLET]);
    const list = flat(
      sheetOf(
        show(both(steps('numbers', { ask: true }), K.reserve!), 'setup'),
        'setup'
      ).textContent
    );
    expect(list).toContain('1 vraag voor je');
    expect(list).not.toContain('stappen klaar');
  });

  it('Instellen says the same: something to do at Accu and at Meterkast', () => {
    const s = show('mains reserve', 'setup');
    const list = flat(sheetOf(s, 'setup').textContent);
    expect(list).toContain('Kies je hoofdaansluiting');
    expect(list).toContain('1 vraag voor je');
    // The end of net metering is the third.
    expect(list).toContain('Nog 3 dingen om te doen');
    expect(list).not.toContain('Alles is ingesteld');
  });
});

// Seen with the answer of the whole app, eight minutes after a restore: the
// sheet said "Vanaf 08:39 kan Live weer aan", this card "Blijf nog in Schaduw
// en kijk over een paar dagen weer".
describe('a back-up was put back: its list says when Live can go on', () => {
  const TRIAL = trialNeed('19:15', 'nl');
  const after =
    (advice: string, more: object, needs: Any[] = [TRIAL]) =>
    (api: Api, r: Any): void => {
      K.shadow!(api, r);
      K.backup!(api, r);
      r.needs = needs;
      r.start.shadow = { advice, days: 6, need: 5, diff: -0.32, ...more };
    };
  const cases: Array<[string, object]> = [
    ['stay', { reason: 'dearer', diff: 0.14 }],
    ['ready', { reason: null }],
    ['wait', { reason: null, days: 2 }],
  ];

  it.each(cases)(
    '%s: one question, and what the app does meanwhile',
    (advice, more) => {
      for (const level of ['simple', 'full'] as const) {
        const s = show(after(advice, more), 'overview', { level });
        expect(title(s)).toBe('1 vraag voor je');
        const all = flat(card(s).textContent).split(
          flat(T('firststeps.all_steps')).slice(0, 12)
        )[0]!;
        expect(all).toContain(T('backup.day_todo_n', { n: 4 }));
        expect(all).toContain(flat(TRIAL.text));
        expect(all).not.toMatch(/Blijf nog|keek \d dagen mee|kijkt nog mee/);
        expect(all).not.toContain(T('day.calm'));
        // What it found stands with the steps, behind their closed line.
        const open = card(s).querySelectorAll('button').filter(inSight);
        expect(open.map(x => x.textContent)).toEqual(['Naar Back-up']);
      }
      // The ten minutes are over: only what is left to do.
      const s = show(after(advice, more, []));
      expect(title(s)).toBe('1 vraag voor je');
      expect(says(card(s)).join(' ')).not.toMatch(
        /Blijf nog|keek \d dagen mee/
      );
    }
  );

  it('the list is done: then what the app found, as before', () => {
    const s = show((api, r) => {
      after('stay', { reason: 'dearer', diff: 0.14 }, [])(api, r);
      r.backup = null;
    });
    expect(title(s)).toBe(T('firststeps.title_todo'));
    expect(flat(card(s).textContent)).toContain('Blijf nog in Schaduw');
  });

  it('Sturing: what passes by itself is not red, what is wrong is', () => {
    const line = (needs: Any[]): FakeEl =>
      show(after('ready', {}, needs), 'schedule')
        .byId('steerStatus')
        .querySelector('p.ux3-lock')!;
    expect(flat(line([TRIAL]).textContent)).toContain(T('needs.stop'));
    expect(line([TRIAL]).classList.contains('bad')).toBe(false);
    const still = need({ grid: { state: 'still', w: 0 } });
    expect(line(still).classList.contains('bad')).toBe(true);
  });
});

// Part K corrected these on the sheets; the short sentence of the look still
// said what 0.7.1 did.
describe('the short sentence says no more than the long one', () => {
  it('Live: only a problem that the app itself sees ends it', () => {
    // When the app or Homey goes down, the battery goes on with its last order.
    for (const [short, long] of [
      [dutch.settings.calm.mode_live, dutch.settings.steer.mode_live_d],
      [en.settings.calm.mode_live, en.settings.steer.mode_live_d],
    ])
      for (const text of [short!, long!])
        expect(text).toMatch(/ziet hij een probleem|when it sees a problem/);
    const s = show('shadow', 'schedule');
    expect(flat(s.byId('steerModes').textContent)).toContain(
      T('calm.mode_live')
    );
  });

  it('an extra meter at the battery is optional, with panels on it too', () => {
    // "Echt aan te raden met zonnepanelen op de accu zelf": that was 0.7.1.
    for (const file of [dutch, en])
      for (const text of Object.values(file.settings.calm))
        expect(String(text)).not.toMatch(/aan te raden|advised/);
    const s = show(steps('sources', {}), 'sources');
    expect(says(sheetOf(s, 'sources')).join(' ')).not.toMatch(/aan te raden/);
  });
});

// Part K: somebody new, in Schaduw, read "€ 0,68 duurder dan zonder accu" in red
// and thought that this was the app. The shorter line of the look left it out.
describe('a loss in red says whose it is', () => {
  const at = (who: string, level: 'simple' | 'full'): string[] => {
    const s = show(
      (_api, r) => {
        r.report.steerOf = Object.fromEntries(
          r.report.evaluation.map((x: Any) => [x.date, who])
        );
      },
      'overview',
      { level }
    );
    return ['tdJumps', 'ovCostCard'].flatMap(id =>
      s
        .byId(id)
        .querySelectorAll('.muted')
        .filter(x => inSight(x) && !x.classList.contains('sh-in'))
        .map(x => flat(x.textContent))
        .filter(x => x.startsWith(T('calm.earn_not_app').slice(0, -1)))
    );
  };
  it('at the top in short, at "Wat levert het op?" as it was', () => {
    const [short, all] = [T('calm.earn_not_app'), T('day.earn_not_app')];
    expect(at('Sunpura AI', 'simple')).toEqual([short, all]);
    expect(at('Sunpura AI', 'full')).toEqual([all, all]);
    for (const level of ['simple', 'full'] as const)
      expect(at('de app (Live)', level)).toEqual([]);
  });
});

// k-leeg: the advice looks at the last 14 whole days, and says so.
describe('not ready for Live: which point, in one sentence', () => {
  it.each([
    ['dearer', 'stay', 'shadow_stay'],
    ['day', 'stay_day', 'shadow_stay_day'],
    ['model', 'stay_model', 'shadow_stay_model'],
    ['unchecked', 'stay_unchecked', 'shadow_stay_unchecked'],
  ])('%s', (reason, short, long) => {
    const at = (level: 'simple' | 'full'): FakeEl =>
      card(
        show(
          both(K.shadow!, (_api, r) => {
            const advice = {
              advice: 'stay',
              reason,
              days: 14,
              need: 5,
              diff: 0.4,
            };
            r.start.shadow = advice;
          }),
          'overview',
          { level }
        )
      );
    const said = says(at('simple'));
    expect(said).toContain(T(`calm.${short}`, { n: 14 }));
    for (const x of said)
      for (const y of sentences(x)) expect(words(y)).toBeLessThanOrEqual(20);
    expect(flat(at('simple').querySelector('.sh-why')!.textContent)).toContain(
      T(`firststeps.${long}`, { n: 14 })
    );
    expect(says(at('full'))).toContain(T(`firststeps.${long}`, { n: 14 }));
  });
});

describe('“Begin hier” in the new look', () => {
  const step = (s: SettingsPage, id: string): string[] =>
    says(card(s).querySelector(`[data-step="${id}"]`)!);

  // Two variables of the one function had the same name after the merge.
  it('the last step: it goes by itself, as long as nothing is asked', () => {
    const wait = T('firststeps.shadow_wait', { n: 1, need: 5 });
    for (const level of ['simple', 'full'] as const) {
      const s = show(steps('price', {}), 'overview', { level });
      expect(step(s, 'shadow')).toContain(wait);
      expect(
        step(
          show(both(steps('price', {}), K.backup!), 'overview', { level }),
          'shadow'
        )
      ).toContain(wait);
      const asked = show(both(steps('price', {}), K.mains!), 'overview', {
        level,
      });
      expect(step(asked, 'shadow').join()).not.toContain('Dat gaat vanzelf');
    }
  });

  // In Eenvoudig its words were those of the line above the steps, twice.
  it('who had the app before: the way to his back-up stays, with its button', () => {
    const s = show(
      both(steps('price', {}), (_a, r) => {
        r.report = { ...r.report, evaluation: [] };
      })
    );
    const all = says(card(s));
    expect(all.filter(x => x.startsWith('Samen een kwartier'))).toHaveLength(1);
    expect(all).toContain(T('backup.hint_start'));
    const hint = card(s).querySelector('.bk-hint')!;
    expect(inSight(hint)).toBe(true);
    hint.press('Naar Back-up');
    expect(s.page.activeTab).toBe('backup');
  });

  // The whole app, somebody without a P1 meter: 60 words under a green tick.
  it('a step that is done says it in one sentence as well', () => {
    const s = show((_api, r) => {
      steps('price', {}, { own: true })(_api, r);
    });
    expect(step(s, 'sources').slice(-1)).toEqual([T('calm.step_own')]);
    expect(flat(card(s).querySelector('.sh-why')!.textContent)).toContain(
      T('firststeps.sources_own')
    );
    // The usual one is short already.
    expect(step(s, 'battery').slice(-1)).toEqual([T('firststeps.battery_ok')]);
  });

  it.each([
    [steps('battery', { hidden: true }), 'battery', 'calm.do_share_bat'],
    [steps('sources', {}, { own: true }), 'sources', 'calm.step_sources'],
    [
      steps('sources', { optional: true }, { own: true, better: true }),
      'sources',
      'calm.step_better',
    ],
    [steps('numbers', { ask: true }), 'numbers', 'outage.q'],
  ])('a step says in one sentence what there is to do', (what, id, key) => {
    // With another step open as well: what may wait stands behind a line else.
    const s = show(
      both(what, (_api, r) => {
        r.start.steps.find((x: Any) => x.id === 'price').done = false;
      })
    );
    const text = step(s, id).slice(-1)[0]!;
    expect(words(text)).toBeLessThanOrEqual(20);
    if (key) expect(text).toBe(T(key));
  });
});

describe('what is wrong, in one sentence and with what to do', () => {
  const lines = (s: SettingsPage): string[] =>
    card(s)
      .querySelectorAll('.ux1-att span')
      .filter(inSight)
      .map(x => flat(x.textContent));

  it('no meter of the grid while Live steers', () => {
    const s = show('noGrid');
    const [text, todo] = lines(s);
    expect(text).toMatch(
      /^Geen netmeting sinds .+\. De app gaat door met het plan\.$/
    );
    expect(todo).toBe(T('notice.do_grid'));
    // Why, and what the app does not see meanwhile, is one tap away.
    expect(flat(card(s).querySelector('.sh-why')!.textContent)).toContain(
      T('firststeps.att_grid_goes')
    );
    expect(
      lines(show('noGrid', 'overview', { level: 'full' })).join(' ')
    ).toContain(T('firststeps.att_grid_goes'));
  });

  it('a meter that stands still: what, what it means for Live, the first step', () => {
    expect(lines(show('still'))).toEqual([
      'De netmeting staat al langer dan een uur stil op 0 W. Live blijft gewoon aan.',
      'Zet een waterkoker aan en wacht twee minuten: beweegt de meter mee, dan is dit opgelost.',
    ]);
    expect(lines(show('shadow oldHomey'))).toEqual([
      'Dit is een Homey Pro van 2016 tot 2019. Live kan daarom niet aan, meekijken in Schaduw wel.',
    ]);
  });

  it('a device that is not shared: where one shares it again', () => {
    expect(lines(show('notShared'))).toEqual([
      'De app mag Zonnepanelen niet meer zien.',
      T('calm.do_share'),
    ]);
  });

  it('never "nothing to do" beside something that waits for him', () => {
    const noPrices = (_api: Api, r: Any): void => {
      const sinceMs = r.status.lastRunAt;
      r.faults = [{ code: 'prices', bad: false, sinceMs, text: null }];
    };
    for (const level of ['simple', 'full'] as const) {
      // Alone it may say so: there is nothing else.
      const alone = lines(show(noPrices, 'overview', { level })).join(' ');
      expect(alone).toContain('Er zijn nu geen stroomprijzen.');
      expect(alone).toContain('Je hoeft niets te doen');
      const long = 'Duurt dit langer dan een dag';
      expect(alone.includes(long)).toBe(level === 'full');
      // With a question, or with something else to do, only what the app does.
      for (const more of [K.mains!, K.notShared!]) {
        const s = show(both(noPrices, more), 'overview', { level });
        const text = lines(s).join(' ');
        expect(text).toContain('Er zijn nu geen stroomprijzen.');
        expect(text).toContain('De app gaat vanzelf verder');
        expect(text).not.toMatch(/hoeft (nog )?niets te doen/);
        // Eenvoudig knows the line beside a question as well: the short one.
        expect(text.includes(long)).toBe(level === 'full');
      }
    }
    const says = nl('settings.notice.lost_do');
    const page = show(noPrices).page as unknown as {
      ntQuiet: (x: string) => string;
    };
    expect(page.ntQuiet(says)).toBe(
      'Deze pagina krijgt geen nieuwe metingen van de app. Hij vraagt het elke 10 seconden opnieuw. Blijft het zo, start de app dan opnieuw in Homey.'
    );
    expect(page.ntQuiet(nl('settings.firststeps.att_store_new'))).toMatch(
      /de app leert opnieuw\.$/
    );
    // Every line that says it on this card, in both languages.
    for (const file of [dutch, en])
      for (const text of [
        file.settings.firststeps.att_prices,
        file.settings.firststeps.att_store_new,
        file.settings.notice.do_plan,
        file.settings.notice.do_rec,
        file.settings.notice.do_homey,
        file.settings.notice.lost_do,
        file.settings.notice.no_answer_do,
        file.settings.calm.do_prices,
        file.settings.calm.do_lost,
      ]) {
        expect(text).toMatch(/niets te doen|othing to do|have to do anything/);
        expect(page.ntQuiet(text)).not.toMatch(
          /niets te doen|othing to do|have to do anything/
        );
        expect(page.ntQuiet(text)).toMatch(/^[A-Z]/);
      }
  });

  it('Sturing: Live can not, and why, without what follows from it', () => {
    const s = show('shadow still', 'schedule');
    const bad = says(s.byId('steerStatus'));
    expect(bad[0]).toBe(
      `${T('needs.stop')} De netmeting staat al langer dan een uur stil op 0 W.`
    );
    expect(flat(sheetOf(s, 'schedule').textContent)).toContain(
      'Zonder echte meting ziet de app niet hoeveel stroom je huis vraagt'
    );
  });

  it('the battery is not shared and there is no plan: where one shares it', () => {
    const s = show((_api, r) => {
      r.status.errorCode = 'battery_hidden';
      r.status.lastError = 'x';
      r.status.last = null;
      r.status.plan = null;
    });
    const plan = s.byId('shadow');
    expect(says(plan)).toContain(T('calm.do_share_bat'));
    expect(says(plan)).not.toContain(T('firstuse.battery_hidden_todo'));
    expect(flat(plan.textContent)).toContain(T('firstuse.battery_hidden_todo'));
  });

  it('the backup outlet: which one, in short on Accu and on Sturing', () => {
    for (const [sheet, id] of [
      ['settings', 'psReserveAsk'],
      ['schedule', 'rsvAsk'],
    ] as const) {
      const at = (level: 'simple' | 'full'): string =>
        says(show('reserve', sheet, { level }).byId(id)).join(' ');
      expect(at('simple')).toContain(T('calm.outlet'));
      expect(at('simple')).not.toContain('vaak Off-Grid genoemd');
      expect(at('full')).toContain(T('outage.what'));
    }
  });

  // The rule for a note of the maker put this warning in the fold.
  it('Homey allows less than the plan uses: in sight', () => {
    const s = open('charges', 'settings', {
      change: api => K.less!(api as Api, null),
    });
    const less = s.byId('psLess-dischargeW');
    expect(less.hidden).toBe(false);
    const at = less.closest('.device')!;
    const text = says(at).find(x => x.includes('verhoog de grens'));
    expect(text).toMatch(/hooguit [\d.]+ W, het plan rekent met [\d.]+ W/);
  });
});

describe('the question of Live', () => {
  const ask = (
    what: Parameters<typeof state>[0],
    level: 'simple' | 'full' = 'simple'
  ): { s: SettingsPage; box: FakeEl } => {
    const s = show(what, 'schedule', { level, askOpen: true });
    (s.page.steerLive as (h: unknown, at: FakeEl) => void)(
      s.homey,
      s.byId('steerModes')
    );
    return { s, box: s.page.document.querySelector('.ask-box') as FakeEl };
  };
  const fuse = both(K.shadow!, K.mains!, (_api, r) => {
    r.needs = need({ group: null, mains: null });
  });

  it('Eenvoudig: the two questions, what one has to know, and the buttons', () => {
    const { box } = ask(fuse);
    const all = says(box);
    expect(all.join(' ')).toContain(T('needs.group_q'));
    expect(all.join(' ')).toContain(T('needs.mains_q'));
    expect(all).toContain(T('calm.mains_where'));
    // What the battery does when the app or Homey goes down stays in sight.
    expect(all).toContain(T('calm.live_ask'));
    for (const x of all) expect(words(x)).toBeLessThanOrEqual(34);
    expect(all.reduce((n, x) => n + words(x), 0)).toBeLessThan(80);
    // The rest is one tap away, word for word.
    const fold = box.querySelector('.ask-why')!;
    expect(fold.open).toBe(false);
    const more = flat(fold.textContent);
    for (const k of [
      'needs.two',
      'needs.group_hint',
      'mains.where',
      'steer.confirm_live',
    ])
      expect(more.includes(T(k)) || more.includes(T('tell.live_alone'))).toBe(
        true
      );
    expect(more).toContain(T('needs.two'));
    expect(more).toContain(T('needs.group_hint'));
    expect(more).toContain(T('mains.where'));
    // A screen reader hears all of the question.
    expect(flat(box.attrs['aria-label']!)).toContain('zijn laatste opdracht');
  });

  it('Uitgebreid: all of it, and no line to open', () => {
    const { box } = ask(fuse, 'full');
    expect(box.querySelector('.ask-why')).toBeNull();
    const all = says(box).join(' ');
    for (const k of ['needs.two', 'needs.group_hint', 'mains.where'])
      expect(all).toContain(T(k));
    expect(all).toMatch(/Terug kan altijd met Schaduw/);
  });

  it('what a choice means: in short, with all of it in the fold', () => {
    const { box } = ask(fuse);
    const list = box.querySelector('#askMains') as FakeEl;
    const after = (v: string): [string[], string] => {
      list.value = v;
      list.fire('change');
      return [says(box), flat(box.querySelector('.ask-why')!.textContent)];
    };
    const [one] = after('1x25');
    expect(one).toContain(T('mains.limit', { kw: '5,2' }));
    const [three, more] = after('3x25');
    expect(three.join(' ')).not.toContain('op welke fase');
    expect(more).toContain(T('mains.three'));
    const [dont, all] = after('unknown');
    expect(dont).toContain(sentences(T('mains.dont_know'))[0]);
    expect(all).toContain(T('mains.dont_know'));
  });

  it('another steering is on: first that one off, in the short question too', () => {
    const first = T('calm.live_first');
    const { box } = ask((_api, r) => {
      K.shadow!(_api, r);
      const interlock = { ok: false, codes: ['other_on'] };
      r.status.steer.live = { active: false, interlock };
    });
    expect(says(box).join(' ')).toContain(`${first} ${T('calm.live_ask')}`);
    // Nothing else steers: then not a word about it.
    expect(says(ask('shadow').box).join(' ')).not.toContain(first);
  });

  it('it can not go on: why, and the first thing to do about it', () => {
    const { box } = ask('shadow still');
    expect(says(box)).toEqual([
      T('needs.stop'),
      'De netmeting staat al langer dan een uur stil op 0 W.',
      'Zet een waterkoker aan en wacht twee minuten: beweegt de meter mee, dan is dit opgelost.',
    ]);
    expect(flat(box.querySelector('.ask-why')!.textContent)).toContain(
      'kies bij Instellen, Meters en zon een meter'
    );
    // And not once more under it, in red with a button.
    expect(box.classList.contains('ask-stop')).toBe(true);
    const { s } = ask('shadow still');
    expect(s.byId('steerStatus').querySelector('.ux3-lock-go')).not.toBeNull();
    expect(CSS).toMatch(
      /#steerCard:has\(\.ask-stop\) #steerStatus > \.ux3-lock,\s*#steerCard:has\(\.ask-stop\) \.ux3-lock-go \{\s*display: none;/
    );
    // Nothing long to say: no line, with the same words behind it once more.
    const trial = (_api: Api, r: Any): void => {
      K.shadow!(_api, r);
      r.needs = [trialNeed('19:15', 'nl')];
    };
    for (const old of [
      ask('shadow oldHomey', 'full').box,
      ask(trial, 'full').box,
      ask(trial).box,
    ]) {
      expect(says(old).length).toBeGreaterThan(1);
      expect(old.querySelector('.ask-why')).toBeNull();
    }
  });
});

describe('the battery that the page draws', () => {
  it('another brand: the plain one, on the button of its capacity too', () => {
    const s = open('charges', 'settings', {
      settings: { batteryModel: 'other', planSettings: null },
      change: api => {
        const ps = (api as Api)['GET /plan/settings'];
        ps.model = 'other';
        ps.modelGuess = [];
        ps.capStored = null;
      },
    });
    const b = s.byId('tab-settings').querySelector('.ux3-mod')!;
    expect(b.querySelectorAll('svg')).toHaveLength(1);
    expect(flat(b.textContent)).toBe(
      T('plan_settings.cap_same', { kwh: '7,2' })
    );
    expect(b.parent!.className).toBe('ux3-mods ux3-mods-1');
    const note = says(b.closest('.device')!).join(' ');
    expect(note).toContain(T('calm.ps_cap_other', { kwh: '7,2' }));
    expect(note).not.toContain('modules');
  });

  it.each([
    [{ model: 'S2400', name: 'S2400', units: 1 }, 'S2400 met 1 module'],
    [{ model: 'S2400', name: 'S2400', units: 4 }, 'S2400 met 4 modules'],
    [{ model: null, name: null, units: null }, T('tower.plain')],
  ])('on Vandaag, also right after a back-up was put back', (battery, name) => {
    // The ten minutes: Shadow, nothing to do but wait, a battery just added.
    const s = show(
      both(K.shadow!, K.backup!, (_api, r) => {
        r.battery = battery;
        r.needs = [
          { code: 'trial', text: 'x.', todo: null, go: null, soon: true },
        ];
      })
    );
    const pic = s.byId('ovNowCard').querySelector('svg.bt')!;
    expect(flat(pic.attrs['aria-label']!)).toContain(name);
  });
});

describe('the sheet Back-up', () => {
  it('Eenvoudig: what is good to know has the name every such line has', () => {
    const s = show(NOTHING, 'backup');
    const line = folds(sheetOf(s, 'backup'));
    expect(line.map(x => flat(x.textContent))).toEqual([
      `${T('plan_settings.more')}${T('calm.in.know')}`,
    ]);
    expect(flat(line[0]!.parent!.textContent)).toContain(T('backup.d_home'));
    const full = show(NOTHING, 'backup', { level: 'full' });
    expect(folds(sheetOf(full, 'backup'))).toEqual([]);
    expect(flat(full.byId('bkKnow').textContent)).toContain(
      T('backup.d_title')
    );
  });
});

describe('Meterkast, a shared group without plugs yet', () => {
  it('what is on it now, and which to tick, each in one sentence', () => {
    const s = show('notRecorded', 'fuse');
    const all = says(sheetOf(s, 'fuse'));
    for (const k of ['calm.grp_plugs', 'calm.grp_unrec'])
      expect(all).toContain(T(k));
    for (const x of all) expect(words(x)).toBeLessThanOrEqual(34);
    const full = says(
      sheetOf(show('notRecorded', 'fuse', { level: 'full' }), 'fuse')
    );
    expect(full.join(' ')).toContain(T('group.unrecorded'));
    expect(full.join(' ')).toContain(T('group.plugs_note'));
  });
});

describe('Meterkast, the main connection', () => {
  it('what a choice means follows the choice at once, in short', () => {
    const s = show('mains', 'fuse');
    const at = s.byId('mainsCard');
    const list = s.byId('mainsPick');
    const after = (v: string): string => {
      list.value = v;
      list.fire('change');
      return says(at).slice(-1)[0]!;
    };
    expect(says(at)).toContain(T('calm.mains'));
    expect(says(at).slice(-1)).toEqual([T('mains.none')]);
    expect(after('1x25')).toBe(T('mains.limit', { kw: '5,2' }));
    // Three phases and "Weet ik niet" have more to say: behind the tap.
    expect(after('3x25')).toBe(T('mains.limit', { kw: '5,2' }));
    expect(after('unknown')).toBe(sentences(T('mains.dont_know'))[0]);
    const more = flat(at.querySelector('.sh-why')!.textContent);
    expect(more).toContain(T('mains.dont_know'));
    expect(more).toContain(T('mains.intro'));
  });
});
