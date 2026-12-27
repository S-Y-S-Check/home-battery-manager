import { describe, expect, it } from 'vitest';
import {
  choose,
  nl,
  openSettings,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, round 2, the smaller points of three reviewers on tab Vandaag and
 * tab Sturing: when a block runs empty, the ways to what stands deep on the
 * tab, that a new plan is on its way, a slow Homey, the grey line in the
 * battery, and what "Uitvoering op papier" is while the app steers.
 */

const read = (x: string): string =>
  x
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const N = (k: string, map: Record<string, string | number> = {}): string =>
  Object.entries(map).reduce(
    (x, [n, v]) => x.replaceAll(`{${n}}`, String(v)),
    read(nl(`settings.notice.${k}`))
  );
/** Tuesday 15-12-2026, local. */
const at = (h: number, m = 0, day = 15): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(19, 5);
const MIN = 60_000;
const Q = 15 * MIN;

/** Self-consumption tonight, empty at 20:15, and charging tomorrow. */
const rows = (soc: (i: number) => number, a: (i: number) => string) =>
  Array.from({ length: 116 }, (_, i) => ({
    t: at(19) + i * Q,
    a: a(i),
    soc: soc(i),
    p: 0.3,
    rw: 0,
    dw: 0,
  }));
function answer(over: object = {}, status: object = {}) {
  return {
    mode: 'live',
    status: {
      lastRunAt: NOW - 2 * MIN,
      lastOkAt: NOW - 2 * MIN,
      last: {
        a0: 'SELF',
        soc: 27,
        soc0: 27,
        res: 0,
        min: 10,
        max: 100,
        blocks:
          '15-12 19:00-00:00 SELF 10% · 16-12 00:00-02:00 SELF 10% · 16-12 02:00-05:00 G2400 90% · 16-12 05:00-17:00 HOLD 90% · 16-12 17:00-00:00 SELF 10%',
      },
      reasons: ['a', 'b', 'c', 'd', 'e'],
      plan: {
        rows: rows(
          i =>
            i < 5
              ? 24 - i * 3.4
              : i < 28
                ? 10
                : i < 40
                  ? 10 + (i - 27) * 6.7
                  : i < 88
                    ? 90
                    : Math.max(10, 90 - (i - 87) * 5),
          i => (i < 28 ? 'SELF' : i < 40 ? 'G2400' : i < 88 ? 'HOLD' : 'SELF')
        ),
      },
      today: { quarters: 70, selfPct: 42, houseKwh: 8.2, importKwh: 5 },
      steer: {
        mode: 'live',
        selfMode: 'self',
        noOtherEms: true,
        live: { active: true, interlock: { ok: true, reasons: [] } },
      },
      ...status,
    },
    start: {
      steps: [{ id: 'battery', done: true }],
      done: 1,
      shadow: { advice: 'live', days: 5, need: 5 },
      sources: {},
    },
    quick: QUICK,
    report: { evaluation: [DAY], recent: {} },
    today: [],
    sun: [],
    ...over,
  };
}
const DAY = {
  date: '2026-12-14',
  quarters: 96,
  planned: 96,
  houseKwh: 9,
  measured: { net: 3.67, cost: 3.67, socEnd: 30 },
  actual: { net: 3.6, cost: 3.6 },
  app: { net: 3.3, cost: 3.3 },
  self: { net: 3.2, cost: 3.2 },
  none: { cost: 3.15 },
};
const QUICK = {
  atMs: NOW,
  mode: 'live',
  steers: true,
  waits: null,
  holds: false,
  pending: false,
  stopped: false,
  away: false,
  groupMayAct: false,
  selfMode: 'self',
  ready: true,
  tonight: null,
  charging: null,
  reserve: {
    pct: 0,
    was: null,
    soc: 27,
    planned: true,
    reachMs: null,
    capKwh: 7.2,
    minPct: 10,
    base: 'ems',
    baseDoes: null,
    blockDoes: null,
  },
};
const GIVES = {
  at: NOW,
  socPct: 27,
  socketW: -400,
  batteryW: -420,
  p1W: 5,
  houseW: 405,
};
const CHARGES = { ...GIVES, socketW: 1094, batteryW: 1050, p1W: 3702 };
function draw(
  r: object = answer(),
  now: object | null = GIVES,
  level = 'full'
): SettingsPage {
  const s = openSettings({
    nowMs: NOW,
    nested: true,
    first: run => {
      run.settings.pageLevel = level;
    },
  });
  s.page.activeTab = 'overview';
  s.page.ovNow = now;
  s.api['GET /ems/shadow'] = () => r;
  s.api['GET /ems/now'] = () => now;
  s.page.load(s.homey);
  if (level === 'simple') s.page.sheetRun();
  return s;
}
const top = (s: SettingsPage): FakeEl => s.byId('ovNowCard');
const text = (x: FakeEl): string => read(x.textContent);

describe('when a block of self-consumption runs empty', () => {
  const blocks = (s: SettingsPage): string[] =>
    s
      .byId('shadow')
      .querySelector('.ds-blocks')!
      .querySelectorAll('.ds-bline')
      .map(text);

  it('the one of now by the rule of the tab, a later one by the plan', () => {
    const b = blocks(draw());
    expect(b[0]).toContain('19:00–24:00');
    expect(b[0]).toContain('naar 10 %, leeg rond 20:15');
    // Empty from its start on: it is called so, no time.
    expect(b[1]).toContain('Leeg');
    expect(b[1]).not.toContain('leeg rond');
    // Charging and holding: nothing about empty.
    expect(b[2]).not.toContain('leeg rond');
    expect(b[4]).toContain('naar 10 %, leeg rond 21:00');
  });

  it('not empty by its end: only how full it is then', () => {
    const r = answer(
      {},
      {
        last: { ...answer().status.last, blocks: '15-12 19:00-00:00 SELF 15%' },
        plan: {
          rows: rows(
            i => Math.max(15, 24 - i),
            () => 'SELF'
          ),
        },
      }
    );
    expect(blocks(draw(r))[0]).toMatch(/naar 15 %$/);
  });

  it('the sun fills it after that: empty on the way, not in the end', () => {
    // Empty at 01:00, the sun from 09:00: 34 % when the block ends.
    const later = answer(
      {},
      {
        last: {
          ...answer().status.last,
          soc: 40,
          blocks:
            '15-12 19:00-00:00 HOLD 40% · 16-12 00:00-17:00 SELF 34% · 16-12 17:00-00:00 HOLD 34%',
        },
        plan: {
          rows: rows(
            i =>
              i < 20
                ? 40
                : i < 24
                  ? 40 - (i - 19) * 7.5
                  : i < 56
                    ? 10
                    : Math.min(34, 10 + (i - 55)),
            i => (i < 20 || i >= 88 ? 'HOLD' : 'SELF')
          ),
        },
      }
    );
    expect(blocks(draw(later))[1]).toContain(
      'naar 34 %, tussendoor leeg ± 01:00'
    );
    // The block of now, that ends empty as well.
    const now = answer(
      {},
      {
        last: { ...answer().status.last, blocks: '15-12 19:00-00:00 SELF 10%' },
        plan: {
          rows: rows(
            i =>
              i < 5
                ? 24 - i * 3.4
                : i < 8
                  ? 10
                  : i < 12
                    ? 10 + (i - 7) * 8
                    : Math.max(10, 42 - (i - 11) * 5),
            () => 'SELF'
          ),
        },
      }
    );
    expect(blocks(draw(now))[0]).toContain(
      'naar 10 %, tussendoor leeg ± 20:15'
    );
  });

  it('empty just at midnight: 24:00, not 00:00', () => {
    const r = answer(
      {},
      {
        last: { ...answer().status.last, blocks: '15-12 19:00-00:00 SELF 10%' },
        plan: {
          rows: rows(
            i => (i < 19 ? 20 : 10),
            () => 'SELF'
          ),
        },
      }
    );
    expect(blocks(draw(r))[0]).toContain('leeg rond 24:00');
  });

  it('above 80 % since it was last empty: not before that time', () => {
    const b = blocks(draw(answer({}, { highSinceEmpty: true, socEst: null })));
    expect(b[0]).toContain('naar 10 %, niet eerder leeg dan ± 20:15');
  });

  it('when it is empty is said once: "Leeg rond" only without that sentence', () => {
    // 0.7.2: right under it the sentence of the plan says it (it was twice).
    const live = top(draw());
    expect(text(live.querySelector('.td-small')!)).not.toContain('Leeg');
    expect(text(live.querySelector('.td-sub')!)).toContain(
      'tot ± 20:15; dan is hij leeg (10 %)'
    );
    // In Schaduw no sentence stands there, and the battery delivers.
    const steer = { mode: 'shadow', selfMode: 'device' };
    const paper = top(draw({ ...answer({}, { steer }), mode: 'shadow' }));
    expect(text(paper.querySelector('.td-small')!)).toContain(
      'Leeg rond 20:15'
    );
    // Not under one that charges.
    const s = draw(answer(), CHARGES);
    expect(text(top(s).querySelector('.td-small')!)).not.toContain('Leeg');
  });

  it('Eenvoudig: when it is empty, and when it charges again, in one line', () => {
    const s = draw(answer(), GIVES, 'simple');
    expect(text(top(s).querySelector('.td-sub .sh-short')!)).toBe(
      'Levert aan het huis tot ± 20:15, dan leeg; laadt weer vanaf morgen 02:00.'
    );
    expect(text(top(s).querySelector('.td-small')!)).toBe('');
  });

  it('one end for one block: the line of the plan says that time too', () => {
    const s = draw(answer(), CHARGES);
    expect(text(top(s).querySelector('.nw-lines')!)).toContain(
      'gepland: leveren aan het huis tot ± 20:15'
    );
    // In Schaduw what the app would do, as the sentence of the day has it.
    const paper = draw(
      {
        ...answer(
          {},
          {
            steer: {
              mode: 'shadow',
              selfMode: 'self',
              live: { active: false },
            },
          }
        ),
        mode: 'shadow',
      },
      CHARGES
    );
    expect(text(top(paper).querySelector('.nw-lines')!)).toContain(
      // Not "daarna": what comes next begins later than he is empty.
      'App zou: leveren aan het huis tot ± 20:15, laden uit het net vanaf morgen 02:00'
    );
    expect(text(paper.byId('shadow'))).toContain('tot ± 20:15');
  });
});

describe('the ways to what stands deep on the tab', () => {
  const jumps = (s: SettingsPage): FakeEl => s.byId('tdJumps');

  it('what it brought, and two small buttons, right under the answer', () => {
    const s = draw();
    const three = [
      'Gisteren € 0,52 duurder dan zonder accu',
      nl('settings.quick.title'),
      nl('settings.today.title'),
    ];
    // Uitgebreid: and the two buttons every sheet has there.
    const both = [nl('settings.help.all_open'), nl('settings.help.all_close')];
    expect(jumps(s).buttons().map(read)).toEqual([...three, ...both]);
    s.page.levelChoose(s.homey, 'simple');
    // 0.7.2: a sentence of its own; the one of Uitgebreid is out of sight.
    const [brought, long] = jumps(s).querySelectorAll('.td-earn-t');
    expect([brought, long].map(x => read(x!.textContent))).toEqual([
      `${three[0]}.`,
      three[0],
    ]);
    expect(long!.classList.contains('sh-long')).toBe(true);
    expect(jumps(s).buttons().slice(1).map(read)).toEqual(three.slice(1));
    s.page.levelChoose(s.homey, 'full');
    expect(jumps(s).buttons().map(read)).toEqual([...three, ...both]);
    const box = s.byId('overview').children as FakeEl[];
    expect(box.indexOf(jumps(s))).toBe(box.indexOf(s.byId('ovStartCard')) + 1);
    expect(jumps(s).attrs['aria-label']).toBe(nl('settings.notice.jumps'));
  });

  it.each([
    [0, 'ovCostCard'],
    [1, 'ovQuickCard'],
    [2, 'ovSoFar'],
  ])('button %i goes to %s, with the keyboard', (i, id) => {
    const s = draw();
    const seen: string[] = [];
    const card = s.byId(id);
    Object.assign(card, { scrollIntoView: () => seen.push(id) });
    jumps(s).querySelectorAll('button')[i]!.click();
    expect(seen).toEqual([id]);
    expect(card.querySelector('h3')!.focused).toBe(true);
    expect(s.page.activeTab).toBe('overview');
  });

  it('Uitgebreid: everything on Vandaag open, and closed again', () => {
    const s = draw();
    const folds = (): FakeEl[] =>
      s.byId('tab-overview').querySelectorAll('details');
    expect(folds().length).toBeGreaterThan(8);
    expect(folds().every(x => x.open)).toBe(false);
    // As a browser: a fold that opens or closes says so.
    const press = (id: string): void => {
      s.byId(id).click();
      folds().forEach(x => x.fire('toggle'));
    };
    press('tdAllOpen');
    expect(folds().every(x => x.open)).toBe(true);
    // Drawn anew, every minute: still open.
    s.page.load(s.homey);
    expect(folds().filter(x => !x.open)).toEqual([]);
    press('tdAllGo');
    expect(folds().some(x => x.open)).toBe(false);
    s.page.load(s.homey);
    expect(folds().some(x => x.open)).toBe(false);
    // The other place of these buttons is not there as well.
    expect(s.byId('shAll').hidden).toBe(true);
  });

  it('which level it is, is not known yet: their place is there, unseen', () => {
    const s = draw();
    s.page.levelRead = false;
    s.page.renderOverview(s.homey, s.page.lastShadow);
    const seen = (): string | undefined =>
      s.byId('tdAllOpen').parent!.style.visibility;
    expect(seen()).toBe('hidden');
    // It is Eenvoudig: nothing moves for it.
    s.page.pageLevel = 'simple';
    s.page.levelRead = true;
    s.page.levelRender(s.homey);
    expect(seen()).toBe('hidden');
    s.page.pageLevel = 'full';
    s.page.levelRender(s.homey);
    expect(seen()).toBeUndefined();
  });

  it('only to what is there', () => {
    const s = draw(answer({ quick: null, report: null }));
    s.page.levelChoose(s.homey, 'simple');
    expect(jumps(s).buttons()).toEqual([nl('settings.today.title')]);
    const none = draw(
      answer({ quick: null, report: null }, { today: null }),
      null
    );
    expect(() => jumps(none)).toThrow();
  });
});

describe('a choice was made: a new plan is on its way', () => {
  const SOON = N('plan_soon');
  const pressed = (s: SettingsPage, state: object, over: object = {}): void => {
    s.api['POST /ems/quick'] = () => ({
      ok: true,
      state: { ...QUICK, atMs: NOW + 1000, ...state },
      ...over,
    });
  };
  const reserve = (s: SettingsPage): void => {
    pressed(s, { reserve: { ...QUICK.reserve, pct: 30, was: 0 } });
    s.page.qkSetReserve(s.homey, { do: 'reserve', pct: 30 });
  };

  it('another reserve: said at the top until that plan is there', () => {
    const s = draw();
    expect(text(top(s))).toContain('dan is hij leeg (10 %)');
    reserve(s);
    expect(text(top(s))).toContain(SOON);
    expect(text(top(s))).not.toContain('dan is hij leeg (10 %)');
    // Not beside it either, at the day of the battery.
    expect(s.byId('tdSentence').hidden).toBe(true);
    // The next look still has the old plan.
    s.page.load(s.homey);
    expect(text(top(s))).toContain(SOON);
    // A plan of after the choice.
    s.api['GET /ems/shadow'] = () => answer({}, { lastOkAt: NOW + 9000 });
    s.page.load(s.homey);
    expect(text(top(s))).not.toContain(SOON);
    expect(text(top(s))).toContain('dan is hij leeg (10 %)');
  });

  it('“Laad vannacht”: also at the button', () => {
    const s = draw();
    pressed(
      s,
      {
        tonight: {
          id: 'n1',
          date: '2026-12-16',
          from: '02:00',
          to: '05:00',
          w: 2400,
          endSoc: 98,
          works: true,
          why: null,
          now: false,
          begun: false,
          still: false,
          over: null,
        },
      },
      {
        preview: undefined,
      }
    );
    s.page.qk.open = 'charge';
    s.page.qk.ready = 'charge';
    s.page.qk.preview = {
      date: '2026-12-16',
      from: '02:00',
      to: '05:00',
      w: 2400,
      endSoc: 98,
      kwh: 7,
      eur: 1.89,
      prices: 'known',
      full: true,
      over: null,
      plan: null,
      noPlan: null,
    };
    s.page.qkDraw(s.homey);
    s.byId('qkYes').click();
    expect(text(top(s))).toContain(SOON);
    expect(text(s.byId('qkSay'))).toBe(
      `${read(nl('settings.quick.ch_done'))} ${SOON}`
    );
  });

  it('the page looks again sooner than in a minute, and stops then', () => {
    const s = draw();
    reserve(s);
    const looks = (): number =>
      s.asked.filter(x => x === 'GET /ems/shadow').length;
    let was = looks();
    for (let i = 0; i < 3; i++) {
      s.timeouts();
      expect(looks()).toBeGreaterThan(was);
      was = looks();
    }
    s.api['GET /ems/shadow'] = () => answer({}, { lastOkAt: NOW + 9000 });
    s.timeouts();
    s.timeouts();
    was = looks();
    s.timeouts();
    s.timeouts();
    expect(looks()).toBe(was);
  });

  it('chosen on tab Sturing: said on Vandaag as well', () => {
    const s = draw();
    s.settings.emsSchedule = { base: 'ems', blocks: [] };
    s.page.showTab(s.homey, 'schedule');
    choose(s.byId('schBase'), 'hold');
    s.page.showTab(s.homey, 'overview');
    expect(text(top(s))).toContain(SOON);
  });

  it('no plan comes, or none is made: not promised', () => {
    const s = draw();
    reserve(s);
    s.api['GET /ems/shadow'] = () => answer({}, { lastError: 'x' });
    s.page.load(s.homey);
    expect(text(top(s))).not.toContain(SOON);
    s.api['GET /ems/shadow'] = () => ({ ...answer(), mode: 'off' });
    s.page.load(s.homey);
    expect(text(top(s))).not.toContain(SOON);
  });
});

describe('a slow Homey', () => {
  const WAIT = N('wait');
  /** The page while no answer is in yet; go() lets them all in. */
  function slow(
    tab?: string,
    dead = false
  ): { s: SettingsPage; go: () => void } {
    const later: Array<() => void> = [];
    const first = (s: SettingsPage): void => {
      Object.assign(s.settings, {
        emsMode: 'live',
        emsNoOther: true,
        emsShave: true,
        emsShaveW: 2500,
        emsSchedule: { base: 'hold', blocks: [] },
      });
      const { api, get } = s.homey as {
        api: (...a: unknown[]) => void;
        get: (k: string, done: (...a: unknown[]) => void) => void;
      };
      Object.assign(s.homey, {
        api: (...a: unknown[]) => void later.push(() => api(...a)),
        get: (k: string, done: (...a: unknown[]) => void) =>
          void later.push(() => (dead ? done('no answer') : get(k, done))),
      });
      s.api['GET /ems/shadow'] = () => answer();
      s.api['GET /ems/now'] = () => GIVES;
    };
    const s = openSettings({ nowMs: NOW, nested: true, first });
    if (tab) s.page.showTab(s.homey, tab);
    const go = (): void => {
      while (later.length) later.shift()!();
    };
    return { s, go };
  }

  it('Vandaag says that it is loading, and has no empty parts', () => {
    const { s, go } = slow();
    expect(text(s.byId('overview'))).toBe(WAIT);
    expect(s.byId('planTitle').hidden).toBe(true);
    // Vandaag has no button to refresh.
    expect(s.byId('refreshBar').hidden).toBe(true);
    s.page.load(s.homey);
    expect(text(s.byId('overview'))).toBe(WAIT);
    go();
    expect(text(s.byId('overview'))).not.toContain(WAIT);
    expect(s.byId('planTitle').hidden).toBe(false);
  });

  const waits = (x: FakeEl): boolean => x.attrs['data-wait'] === '1';
  const TICKS = [
    'emsNoOther',
    'emsSunHold',
    'emsEmptyCharge',
    'emsShave',
    'emsShaveHelp',
  ];

  it('Sturing shows no switch before it knows how it stands', () => {
    const { s, go } = slow('schedule');
    expect(s.byId('steerWait').hidden).toBe(false);
    expect(text(s.byId('steerWait'))).toBe(WAIT);
    expect(waits(s.byId('steerModes'))).toBe(true);
    for (const id of TICKS) expect(waits(s.byId(id)), id).toBe(true);
    expect(waits(s.byId('schBase'))).toBe(true);
    expect(text(s.byId('rsvCard'))).toBe(WAIT);
    // It did nothing yet, without a word.
    expect(s.byId('schAdd').disabled).toBe(true);
    go();
    expect(s.byId('schAdd').disabled).toBe(false);
    expect(s.byId('steerWait').hidden).toBe(true);
    expect(waits(s.byId('steerModes'))).toBe(false);
    for (const id of TICKS) expect(waits(s.byId(id)), id).toBe(false);
    expect(s.byId('emsNoOther').checked).toBe(true);
    expect(s.byId('emsShave').checked).toBe(true);
    expect(waits(s.byId('schBase'))).toBe(false);
    expect(s.byId('schBase').value).toBe('hold');
    expect(text(s.byId('rsvCard'))).not.toContain(WAIT);
  });

  it('the app gives no answer: the switch shows what is saved, and works', () => {
    const { s, go } = slow('schedule');
    delete s.api['GET /ems/shadow'];
    go();
    expect(s.byId('steerWait').hidden).toBe(true);
    expect(waits(s.byId('steerModes'))).toBe(false);
    const pills = s.page.document.querySelectorAll(
      'input[name="emsMode"]'
    ) as FakeEl[];
    expect(pills.filter(i => i.checked).map(i => i.value)).toEqual(['live']);
    // Uit is always possible, also when the app hangs.
    pills.forEach(i => (i.checked = i.value === 'off'));
    pills.find(i => i.value === 'off')!.fire('change');
    go();
    expect(s.settings.emsMode).toBe('off');
  });

  it('an app that hangs: after 5 seconds what is saved, so that Uit works', () => {
    const s = openSettings({
      nowMs: NOW,
      nested: true,
      first: x => {
        x.settings.emsMode = 'live';
        const { api } = x.homey as { api: (...a: unknown[]) => void };
        Object.assign(x.homey, {
          // No answer, and no error either.
          api: (...a: unknown[]) =>
            a[1] === '/ems/shadow' ? undefined : api(...a),
        });
      },
    });
    s.page.showTab(s.homey, 'schedule');
    expect(waits(s.byId('steerModes'))).toBe(true);
    s.timeouts();
    expect(waits(s.byId('steerModes'))).toBe(false);
    expect(s.byId('steerWait').hidden).toBe(true);
    const pills = s.page.document.querySelectorAll(
      'input[name="emsMode"]'
    ) as FakeEl[];
    expect(pills.filter(i => i.checked).map(i => i.value)).toEqual(['live']);
    pills.forEach(i => (i.checked = i.value === 'off'));
    pills.find(i => i.value === 'off')!.fire('change');
    expect(s.settings.emsMode).toBe('off');
  });

  it('a setting that cannot be read does not wait for ever', () => {
    const { s, go } = slow('schedule', true);
    go();
    for (const id of TICKS) expect(waits(s.byId(id)), id).toBe(false);
    expect(waits(s.byId('schBase'))).toBe(false);
  });
});

describe('tab Sturing after “Ongedaan maken”, and not read again yet', () => {
  /** The sheet as it stood, and the answer of now still on its way. */
  function again(): { s: SettingsPage; go: () => void } {
    const s = openSettings({ nowMs: NOW, nested: true });
    s.settings.emsSchedule = { base: 'ems', blocks: [] };
    s.api['GET /ems/shadow'] = () => answer();
    s.page.showTab(s.homey, 'schedule');
    s.byId('schAdd').click();
    const later: Array<() => void> = [];
    const { get } = s.homey as {
      get: (k: string, done: unknown) => void;
    };
    Object.assign(s.homey, {
      get: (k: string, done: unknown) => void later.push(() => get(k, done)),
    });
    s.byId('ux3BarUndo').click();
    expect(later.length).toBeGreaterThan(0);
    return {
      s,
      go: () => {
        while (later.length) later.shift()!();
      },
    };
  }

  it('another strategy counts, and is not lost without a word', () => {
    const { s, go } = again();
    expect(s.byId('schBase').value).toBe('ems');
    choose(s.byId('schBase'), 'hold');
    go();
    expect(s.settings.emsSchedule).toMatchObject({ base: 'hold' });
    expect(s.byId('schBase').value).toBe('hold');
  });

  it('the answer to a block that was put in just before: no error', () => {
    // Drawn by that answer (schPut), while the week itself is not read yet.
    const { s, go } = again();
    expect(() => s.page.renderSchedule(s.homey)).not.toThrow();
    go();
    expect(text(s.byId('schBlocks'))).toBe(read(nl('settings.schedule.none')));
  });
});

describe('Uit was chosen a moment ago', () => {
  it('the status is still of the run before: the tab is drawn all the same', () => {
    // api.ts keeps the status until the next run; the mode is always fresh.
    const s = draw({ ...answer(), mode: 'off' });
    expect(text(top(s))).toContain('levert 400 W');
    expect(top(s).querySelector('.nw-sign')).toBeNull();
    expect(text(top(s))).toContain(read(nl('settings.overview.mode_why_off')));
  });
});

describe('the words that were missing', () => {
  it('the thin line in the battery is its lower limit', () => {
    // 0.7.2: the words stand beside the drawing, at the height of their line.
    const words = (s: SettingsPage): string[] =>
      top(s).querySelectorAll('.bt-word').map(text);
    expect(words(draw())).toEqual(['ondergrens 10 %']);
    // Beside the line of the reserve, each its own.
    const both = draw(
      answer({}, { last: { ...answer().status.last, res: 30 } })
    );
    expect(words(both)).toEqual([
      'ondergrens 10 %',
      'reserve voor stroomuitval (noodstroomreserve) 30 %',
    ]);
    const low = top(both)
      .querySelectorAll('.bt-word')
      .map(x => parseFloat(x.style.bottom!));
    expect(low[1]! - low[0]!).toBeGreaterThanOrEqual(19); // not over each other
    // The same height: one line and one word, that of the reserve.
    const same = draw(
      answer({}, { last: { ...answer().status.last, res: 10 } })
    );
    expect(words(same)).toEqual([
      'reserve voor stroomuitval (noodstroomreserve) 10 %',
    ]);
    // No line, no word.
    const none = draw(
      answer({}, { last: { ...answer().status.last, min: 0 } })
    );
    expect(words(none)).toEqual([]);
    expect(top(none).querySelector('.bt-min')).toBeNull();
  });

  it('“Uitvoering op papier” while the app steers: what it is then', () => {
    const paper = (r: object): FakeEl =>
      draw(r)
        .byId('planMore')
        .querySelectorAll('details')
        .find(d => /uitvoering op papier/i.test(d.textContent))!;
    const P = (k: string): string => read(nl(`settings.paper_live.${k}`));
    const live = paper(answer());
    // The last round: called after what it shows; the old name can be found.
    expect(text(live.querySelector('summary')!)).toBe(
      'Wat de app opdroeg en wat de accu deed (uitvoering op papier)'
    );
    expect(text(live)).toContain(N('paper_live'));
    expect(text(live)).toContain(P('differs'));
    expect(text(live.querySelector('h4')!)).toBe(P('title'));
    expect(text(live)).toContain(P('intro'));
    expect(text(live)).not.toContain('In Schaduw schrijft de app dit niet');
    const shadow = paper({
      ...answer(
        {},
        { steer: { mode: 'shadow', selfMode: 'self', live: { active: false } } }
      ),
      mode: 'shadow',
    });
    expect(text(shadow)).not.toContain(N('paper_live'));
    expect(text(shadow.querySelector('summary')!)).toBe('Uitvoering op papier');
    expect(text(shadow.querySelector('h4')!)).toBe(
      read(nl('settings.paper.title'))
    );
    expect(text(shadow)).toContain(read(nl('settings.paper.intro')));
    expect(text(shadow)).toContain(P('differs_shadow'));
  });

  it('“App tegen wat de accu deed” says how it differs from that list', () => {
    const compare = [
      { date: '2026-12-14', quarters: 96, same: 88, differences: [] },
    ];
    const list = (r: object): string =>
      text(
        draw(r)
          .byId('planMore')
          .querySelectorAll('details')
          .find(
            d =>
              text(d.querySelector('summary')!) === 'App tegen wat de accu deed'
          )!
      );
    const report = { evaluation: [DAY], recent: {}, compare };
    expect(list(answer({ report }))).toContain(
      read(nl('settings.paper_live.compare_live'))
    );
    const shadow = { steer: { mode: 'shadow', live: { active: false } } };
    expect(list({ ...answer({ report }, shadow), mode: 'shadow' })).toContain(
      read(nl('settings.paper_live.compare_shadow'))
    );
  });

  it('“Meterstanden” shows the readings: at 00:00, now, and between them', () => {
    const today = (over: object) => ({
      today: {
        ...{ quarters: 76, selfPct: 42, sunUsedPct: null, sunKwh: 0 },
        ...{ houseKwh: 8.2, importKwh: 5, exportKwh: 0.1 },
        ...{ batteryInKwh: 1, batteryOutKwh: 2 },
        ...over,
      },
    });
    const stands = {
      taken: { start: 812.345, end: 817.349 },
      back: { start: 98.7, end: 98.94 },
    };
    const box = (over: object): FakeEl => {
      const s = openSettings();
      return s.page.todayCard(s.homey, today(over).today) as FakeEl;
    };
    const cells = (x: FakeEl): string[][] =>
      x
        .querySelector('table')!
        .querySelectorAll('tr')
        .slice(1)
        .map(r => r.children.map(c => text(c as FakeEl)));
    const one = box({ stands });
    expect(cells(one)).toEqual([
      ['Afgenomen', '812,345', '817,349', '5,004 kWh'],
      ['Teruggeleverd', '98,700', '98,940', '0,240 kWh'],
    ]);
    // Taken is what the tile says; returned is not, and it says so.
    expect(text(one)).toContain('Teruggeleverd: het vak Net zegt 0,10 kWh.');
    expect(text(one)).not.toContain('Afgenomen: het vak Net');
    expect(text(one)).toContain(read(nl('settings.stands.note')));
    // Without the readings (an older app, no counter): as before.
    for (const none of [{}, { stands: { taken: null, back: null } }])
      expect(box(none).querySelector('table')).toBeNull();
    expect(cells(box({ stands: { ...stands, back: null } }))).toHaveLength(1);
  });

  it('the reserve typed on tab Sturing gives the same word on Vandaag', () => {
    const s = draw();
    s.page.showTab(s.homey, 'schedule');
    typeIn(s.byId('rsvPct'), '40');
    s.page.showTab(s.homey, 'overview');
    expect(text(top(s))).toContain(N('plan_soon'));
  });
});
