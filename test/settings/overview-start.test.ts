import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { recentCost } from '../../lib/ems/cost-periods';
import { startSteps, type StartInput } from '../../lib/view/start-steps';
import { nl, openSettings, today, type FakeEl } from './page-runner';

/**
 * 0.5.6 (light variant): tab Overzicht answers three questions on the
 * first screen: must I do something ("Begin hier" / "Moet ik iets doen?"),
 * what happens now (card "Nu", reality first) and what does it cost (the
 * verdict in euros), and the long explanations are folded. The mode of the
 * app is one wording, with its meaning one tap away. 0.7.0: with the plan on
 * one tab, Vandaag: what happens, what to do, the day, and the rest.
 */

const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const NOW = new Date(2026, 11, 15, 19, 5).getTime();

const ref = [{ deviceId: 'a', capability: 'measure_power' }];
const ALL: StartInput = {
  batteries: 1,
  roles: {
    grid: ref,
    pv_ac: ref,
    pv_dc: ref,
    temp_battery: ref,
    'battery_meter:b': ref,
  },
  planSaved: true,
  priceFormula: '(spot + 0.02) * 1.21',
  groupSaved: true,
  mode: 'shadow',
  periods: [],
};
const period = (
  n: number,
  app = 10,
  actual = 10.32,
  crit: { c3?: boolean; c4?: boolean | null } = {}
) => ({
  to: null,
  dates: Array.from({ length: n }, (_, i) => `2026-12-${10 + i}`),
  app,
  actual,
  criteria: { c1: n >= 5, c2: app <= actual, c3: true, c4: true, ...crit },
});

const LAST = {
  a0: 'SELF',
  soc: 27,
  soc0: 27,
  res: null,
  min: 10,
  blocks: '15-12 19:00-24:00 SELF 10',
  net: 4.06,
  refNet: 4.06,
};
const status = (steer: object = { mode: 'shadow', selfMode: 'device' }) => ({
  lastRunAt: NOW - 60_000,
  last: LAST,
  reasons: ['de accu levert wat het huis vraagt'],
  steer,
  prices: null,
});
const day = (date: string) => ({
  date,
  quarters: 96,
  planned: 96,
  houseKwh: 9,
  meanPrice: 0.35,
  measured: { net: 3.1 },
  actual: { net: 3.1 },
  app: { net: 2.9 },
  self: { net: 3.3 },
  none: { cost: 2.8 },
  split: { standby: 0.3, loss: 0.2, shift: 0.2, sun: 0 },
});
const DAYS = [14, 13, 12, 11, 10, 9, 8].map(d =>
  day(`2026-12-${String(d).padStart(2, '0')}`)
);
const report = {
  evaluation: DAYS,
  recent: { d7: recentCost(DAYS as never, 7) },
};

function overview(
  r: object,
  now: object | null = {
    at: NOW,
    socPct: 27,
    socketW: 1094,
    p1W: 3702,
    houseW: 2608,
  }
) {
  const s = openSettings({ nowMs: NOW });
  if (now) s.page.ovNow = now;
  s.page.renderShadow(s.homey, r);
  s.page.renderOverview(s.homey, r);
  return { s, box: today(s) };
}
const cards = (box: FakeEl): string[] =>
  box
    .all()
    .filter(x => /\bov-card\b/.test(x.className))
    .map(x => x.id || x.className);
const start = (box: FakeEl): FakeEl => box.querySelector('#ovStartCard')!;
const steps = (box: FakeEl): Array<[string, boolean]> =>
  start(box)
    .querySelectorAll('.ux1-step')
    .map(x => [x.attrs['data-step']!, /\bux1-done\b/.test(x.className)]);

describe('Vandaag: the command of the parts', () => {
  it('what it does, what to do, its day; then the house, the euros, the lists', () => {
    const { box } = overview({
      status: {
        ...status(),
        today: { quarters: 40, selfPct: 30, sunUsedPct: 97, sunKwh: 1 },
      },
      report,
      start: startSteps({ ...ALL, periods: [period(1)] }),
    });
    const ids = box.all().map(x => x.id || x.className);
    const at = (id: string): number => {
      expect(ids, id).toContain(id);
      return ids.indexOf(id);
    };
    const order = [
      'ovNowCard',
      'ovStartCard',
      'ds-blocks',
      'ovSoFar',
      'ovCostCard',
      'ovAllNow',
    ].map(at);
    expect(order).toEqual([...order].sort((a, b) => a - b));
    expect(read(box.textContent)).toContain(nl('settings.today.title'));
  });

  it('0.7.0: one story: the plan once, no way to another tab for the rest', () => {
    const { box } = overview({ status: status() });
    const text = read(box.textContent);
    expect(box.querySelectorAll('.ds-blocks')).toHaveLength(1);
    expect(text).toContain(
      'Stroomkosten volgens het plan: € 4,06. Dat is even duur als met alleen zelfconsumptie'
    );
    expect(box.buttons()).not.toContain(nl('settings.overview.go_plan'));
  });

  it('nothing yet: go to Bronnen first, with a button', () => {
    const { s, box } = overview({}, null);
    expect(read(box.textContent)).toContain(
      'Nog niets te tonen. Begin bij Instellen, Meters en zon: kies daar je meters.'
    );
    box.press('Naar Instellen, Meters en zon');
    expect(s.page.activeTab).toBe('sources');
  });
});

describe('Vandaag: “Begin hier” and “Moet ik iets doen?”', () => {
  it('a new household: six steps, the first to do open, each with its jump', () => {
    const { s, box } = overview({
      status: status(),
      start: startSteps({ ...ALL, planSaved: false, groupSaved: false }),
    });
    const card = start(box);
    expect(read(card.textContent)).toContain('Begin hier');
    expect(read(card.textContent)).toContain('3 van de 6 stappen klaar');
    expect(steps(box)).toEqual([
      ['battery', true],
      ['sources', true],
      ['numbers', false],
      ['price', true],
      ['group', false],
      ['shadow', false],
    ]);
    // What the app knows of the sources, as "Wat kan de app nu?".
    expect(read(card.textContent)).toContain(
      'Belangrijke meters gekozen: 5 van de 5.'
    );
    // The first open step shows how; a later one behind a tap, closed.
    const folds = card.querySelectorAll('details');
    expect(folds).toHaveLength(1);
    expect(folds[0]!.open).toBe(false);
    expect(read(folds[0]!.textContent)).toContain(
      nl('settings.firststeps.group')
    );
    expect(card.buttons()).toEqual([
      'Naar Instellen, Accu',
      'Naar Instellen, Meterkast',
      // 0.7.2: "Had je deze app al eerder?", under the steps.
      'Naar Back-up',
    ]);
    card.press('Naar Instellen, Accu');
    expect(s.page.activeTab).toBe('settings');
  });

  it('no battery yet: step one is open and says where to add it', () => {
    const { box } = overview({
      start: startSteps({ ...ALL, batteries: 0, roles: null }),
    });
    expect(steps(box)[0]).toEqual(['battery', false]);
    expect(read(start(box).textContent)).toContain(
      nl('settings.firststeps.battery_sub')
    );
  });

  // 0.7.2: "Voeg je accu toe" had a tick, and nothing said why no plan came.
  it('the battery is added but not shared with the app: step one says so', () => {
    const { box } = overview({
      start: startSteps({ ...ALL, roles: null, batteryHidden: true }),
    });
    expect(steps(box)[0]).toEqual(['battery', false]);
    const text = read(start(box).textContent);
    expect(text).toContain(nl('settings.firststeps.battery_hidden_sub'));
    expect(text).not.toContain(nl('settings.firststeps.battery_sub'));
  });

  it('set up, still watching: one line, the steps folded', () => {
    const { box } = overview({
      status: status(),
      start: startSteps({ ...ALL, periods: [period(1)] }),
    });
    const card = start(box);
    // 0.7.0: nothing to do is the answer; then the question is not asked.
    expect(read(card.textContent)).not.toContain('Moet ik iets doen?');
    expect(read(card.querySelector('.ux1-answer')!.textContent)).toBe(
      '✓Je hoeft niets te doen. De app kijkt nog mee: 1 van de 5 volle dagen.'
    );
    expect(card.className).toContain('ux1-calm');
    const fold = card.querySelector('details')!;
    expect(fold.open).toBe(false);
    expect(read(fold.querySelector('summary')!.textContent)).toBe(
      'De stappen van het begin (5 van de 6 klaar)'
    );
    expect(card.buttons()).toEqual([]);
  });

  it('enough days and the app was cheaper: Live is possible, with the way there', () => {
    const { s, box } = overview({
      status: status(),
      start: startSteps({ ...ALL, periods: [period(6)] }),
    });
    const card = start(box);
    expect(read(card.querySelector('.ux1-answer')!.textContent)).toBe(
      'De app keek mee: in de laatste 6 volle dagen was hij € 0,32 goedkoper dan de sturing van toen.'
    );
    expect(read(card.textContent)).toContain(
      nl('settings.firststeps.ready_next')
    );
    card.press('Naar Sturing');
    expect(s.page.activeTab).toBe('schedule');
  });

  it('enough days but the app was dearer: stay in Schaduw', () => {
    const { s, box } = overview({
      status: status(),
      start: startSteps({ ...ALL, periods: [period(6, 11, 10)] }),
    });
    const text = read(start(box).textContent);
    expect(text).toContain(
      'was zijn plan in totaal duurder dan de sturing van toen'
    );
    expect(text).toContain('Blijf nog in Schaduw en kijk');
    start(box).press('Naar Inzicht, Kosten');
    expect(s.page.activeTab).toBe('prices');
  });

  it('cheaper in total but not all four points met: stay, and it says which point', () => {
    // "Wie stuurde de accu?" says "samen goedkoper" here: this card may
    // not say the plan was dearer, and gives no go-ahead for Live.
    const answer = (crit: { c3?: boolean; c4?: boolean | null }): string => {
      const { box } = overview({
        status: status(),
        start: startSteps({ ...ALL, periods: [period(6, 8, 10, crit)] }),
      });
      const card = start(box);
      expect(card.querySelector('.ux1-answer')!.className).not.toContain('ok');
      expect(read(card.textContent)).toContain('Blijf nog in Schaduw en kijk');
      expect(read(card.textContent)).not.toContain(
        nl('settings.firststeps.ready_next')
      );
      // In the answer and in the folded step; none to the switch.
      expect(new Set(card.buttons())).toEqual(
        new Set(['Naar Inzicht, Kosten'])
      );
      return read(card.querySelector('.ux1-answer')!.textContent);
    };
    expect(answer({ c3: false })).toBe(
      'De app keek mee. In de laatste 6 volle dagen was hij in totaal niet duurder dan de sturing van toen, maar op minstens één dag wel: meer dan € 0,25.'
    );
    expect(answer({ c4: false })).toContain(
      'zijn berekening klopt nog niet goed genoeg met je meter'
    );
    // No day with a meter reading: the fourth point is unknown.
    expect(answer({ c4: null })).toContain(
      'of zijn berekening klopt met je meter, is nog niet nagekeken'
    );
  });

  it('a jump to a card: its title in view, again once the cards above have filled', () => {
    const { s, box } = overview({
      status: status(),
      start: startSteps({ ...ALL, periods: [period(6, 11, 10)] }),
    });
    const target = s.byId('steering') as FakeEl & {
      previousElementSibling?: unknown;
    };
    const seen: string[] = [];
    target.previousElementSibling = {
      tagName: 'H2',
      hidden: false,
      scrollIntoView: () => seen.push('title'),
    };
    start(box).press('Naar Inzicht, Kosten');
    s.timeouts();
    // At once, and a few times more for a slow answer of the app.
    expect(seen).toEqual(s.page.OV_JUMP_AT.map(() => 'title'));
  });

  it('the group step: nothing looks chosen; a tap saves, and the line says it at once', () => {
    const s = openSettings({ nowMs: NOW });
    // Nothing saved yet: the app answers with its own first choice.
    s.api['GET /group'] = () => ({
      settings: { shared: false, amps: 16, plugs: [], intervene: false },
      plugs: [],
      view: null,
    });
    s.page.showTab(s.homey, 'schedule');
    const radios = s.page.document.querySelectorAll(
      'input[name="grpShared"]'
    ) as FakeEl[];
    const line = (): string => s.byId('grpSum').textContent;
    // "Eigen groep" was green already, under "Nog niet gekozen".
    expect(radios.map(x => x.checked)).toEqual([false, false]);
    expect(line()).toBe(nl('settings.group.sum_unset'));
    expect(s.settings.emsGroup).toBeUndefined();
    const own = radios.find(x => x.value === 'own')!;
    own.checked = true;
    const post = s.api['POST /page/change']!;
    let said = '';
    s.api['POST /page/change'] = body => {
      said = line(); // before the app answers
      return post(body);
    };
    // The static page of the test is flat: the change is given to the card,
    // as a browser lets it bubble.
    s.byId('grpCard').fire('change', own);
    s.timeouts();
    expect(said).toContain(nl('settings.group.own'));
    expect(line()).toContain(nl('settings.group.own'));
    expect(own.checked).toBe(true);
    expect(s.settings.emsGroup).toMatchObject({ shared: false, amps: 16 });
    // The step says so, and names no Save button.
    for (const lang of ['nl', 'en']) {
      const sub = (
        JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
          settings: { firststeps: Record<string, string> };
        }
      ).settings.firststeps['group_sub']!;
      expect(sub).not.toMatch(/druk op Opslaan|press Save/);
    }
  });

  it('Live and all is well: nothing to do, nothing to press', () => {
    const steer = {
      mode: 'live',
      selfMode: 'device',
      live: { active: true, interlock: { ok: true, reasons: [] } },
    };
    const { box } = overview({
      status: status(steer),
      start: startSteps({ ...ALL, mode: 'live' }),
    });
    expect(read(start(box).querySelector('.ux1-answer')!.textContent)).toBe(
      `✓${nl('settings.day.calm')} ${nl('settings.firststeps.no_live')}`
    );
    expect(start(box).buttons()).toEqual([]);
  });

  it('what needs attention now: Live that waits, plugs not recorded', () => {
    const steer = {
      mode: 'live',
      selfMode: 'device',
      live: {
        active: false,
        interlock: { ok: false, reasons: ['de accu is niet verbonden'] },
      },
    };
    const { box } = overview({
      status: {
        ...status(steer),
        appliancesUnrecorded: [{ id: 'a' }, { id: 'b' }],
      },
      start: startSteps({ ...ALL, mode: 'live' }),
    });
    const att = start(box)
      .querySelectorAll('.ux1-att')
      .map(x => read(x.textContent));
    expect(att).toEqual([
      'Live staat aan, maar de app stuurt nu niet: de accu is niet verbonden.Naar Sturing',
      '2 stekkers meten vermogen, maar de app neemt ze nog niet op.Naar Inzicht, Apparaten',
    ]);
    // Then no "Nee" above it.
    expect(start(box).querySelector('.ux1-answer')).toBeNull();
    expect(start(box).className).not.toContain('ux1-calm');
  });

  it('0.7.8: a new plug that may replace one that stopped: that is asked', () => {
    const lines = (more: Record<string, unknown>): string[] =>
      start(
        overview({
          status: {
            ...status(),
            appliancesUnrecorded: [{ id: 'a', name: 'Stekker 2' }],
            ...more,
          },
          start: startSteps({ ...ALL }),
        }).box
      )
        .querySelectorAll('.ux1-att')
        .map(x => read(x.textContent));
    const hint = (id: string) => ({
      plugHints: [{ id, oldId: 'o', oldName: 'Droger' }],
    });
    expect(lines(hint('a'))).toEqual([
      'Nieuwe stekker in Homey: Stekker 2. Vervangt hij Droger?Naar Inzicht, Apparaten',
    ]);
    const plain = [
      '1 stekker meet vermogen, maar de app neemt hem nog niet op.Naar Inzicht, Apparaten',
    ];
    expect(lines({})).toEqual(plain);
    expect(lines(hint('other'))).toEqual(plain);
  });

  it('an app that sends no steps: no card, the rest as before', () => {
    const { box } = overview({ status: status() });
    expect(box.querySelector('#ovStartCard')).toBeNull();
    expect(cards(box)[0]).toBe('ovNowCard');
  });

  it('the folds remember their state across a refresh of the data', () => {
    const r = {
      status: status(),
      start: startSteps({ ...ALL, periods: [period(1)] }),
    };
    const { s, box } = overview(r);
    const fold = start(box).querySelector('details')!;
    fold.open = true;
    fold.fire('toggle');
    s.page.renderOverview(s.homey, r);
    expect(start(today(s)).querySelector('details')!.open).toBe(true);
  });
});

describe('Vandaag: the mode of the app, one wording', () => {
  /** The words above every sheet, and what they mean: in the why here. */
  const line = (steer?: object) => {
    const { s, box } = overview({ status: status(steer) });
    s.page.shellMode(s.homey, { status: status(steer) });
    return { s, line: box.querySelector('.ux1-mode')! };
  };

  it('Schaduw in the words of the widgets; the why says what it means', () => {
    const { s, line: l } = line();
    expect(read(s.byId('shMode').textContent)).toBe(
      'Schaduw · de app rekent mee, stuurt niet'
    );
    const fold = l.closest('details')!;
    expect(fold.open).toBe(false);
    expect(read(l.textContent)).toContain(
      'De app kijkt mee en rekent uit wat hij zelf zou doen. Dit is de veilige beginstand.'
    );
    l.press('Naar Sturing');
    expect(s.page.activeTab).toBe('schedule');
    // The same words as the widgets (lib/widgets/view.ts).
    const widgets = readFileSync('lib/widgets/view.ts', 'utf8');
    expect(widgets).toContain(`'${nl('settings.overview.steer_shadow')}'`);
    const en = JSON.parse(readFileSync('locales/en.json', 'utf8')) as {
      settings: { overview: Record<string, string> };
    };
    expect(widgets).toContain(`'${en.settings.overview.steer_shadow}'`);
  });

  it('the group guard may act in Schaduw: the explanation says so', () => {
    const { line: l } = line({
      mode: 'shadow',
      selfMode: 'device',
      groupMayAct: true,
    });
    expect(read(l.textContent)).toContain(nl('settings.steer.now_group'));
    expect(read(line().line.textContent)).not.toContain(
      nl('settings.steer.now_group')
    );
  });

  it('0.7.0: the heading of the day is always the same', () => {
    for (const steer of [undefined, { mode: 'off', selfMode: 'device' }]) {
      const { s } = line(steer);
      expect(read(s.byId('planTitle').textContent)).toBe('De dag van je accu');
    }
  });
});

describe('Vandaag, the top: what happens first, the plan second', () => {
  it('the first line is measured; who steers; then the plan, quieter', () => {
    const { box } = overview({
      status: status(),
      report: {
        periods: [{ label: 'Sunpura AI', from: '2026-12-01 00:00', to: null }],
      },
    });
    const card = box.querySelector('#ovNowCard')!;
    const kids = card.children.filter(
      (x): x is FakeEl => typeof x !== 'string'
    );
    // 0.7.2: the battery itself, and beside it what it does as the first line.
    const [bat, side] = kids[0]!.children as FakeEl[];
    expect(bat!.className).toBe('bt bt-charge');
    const first = side!.children[0] as FakeEl;
    expect(first.className).toBe('ux1-now-head ux1-k-charge');
    expect(read(first.textContent)).toBe('Je accu laadt 1.094 W uit het net');
    // A heading for who does not see how large it is.
    expect(first.attrs).toMatchObject({
      role: 'heading',
      'aria-level': '2',
    });
    expect(read(card.querySelector('.td-cell strong')!.textContent)).toBe(
      '27 %'
    );
    expect(read(card.querySelector('.ux1-who')!.textContent)).toBe(
      'Sunpura AI stuurt'
    );
    const plan = card.querySelector('.ux1-now-plan')!;
    expect(plan.className).toBe('ux1-now-plan ux1-quiet');
    expect(kids.indexOf(plan)).toBeGreaterThan(0); // under both
    expect(read(plan.textContent)).toContain(
      'Plan van de app: Levert aan het huis zelfconsumptie'
    );
    expect(read(plan.textContent)).toContain('App zou: leveren aan het huis');
    // A difference in Schaduw is no fault, said in view; the why stays.
    expect(read(plan.textContent)).toContain(
      'Zo zou de app nu sturen; in Schaduw voert hij dit plan niet uit. Een verschil met wat de accu nu doet, is dan gewoon.'
    );
    expect(read(plan.querySelector('details summary')!.textContent)).toBe(
      nl('settings.overview.why_title')
    );
  });

  it('the group guard limits the charging: said under what happens', () => {
    const r = { status: status() };
    const cap = (groupCap: object | null): FakeEl | null =>
      overview({ ...r, groupCap }).box.querySelector('.ux1-cap');
    expect(
      read(cap({ w: 1100, sinceMs: NOW - 22 * 60_000 })!.textContent)
    ).toBe(
      'De app begrenst het laden nu op 1.100 W: de groep in de meterkast is bijna vol (sinds 18:43).'
    );
    expect(read(cap({ w: 0, sinceMs: NOW - 22 * 60_000 })!.textContent)).toBe(
      'De app houdt het laden nu tegen: de groep in de meterkast is bijna vol (sinds 18:43).'
    );
    expect(cap(null)).toBeNull();
    expect(overview(r).box.querySelector('.ux1-cap')).toBeNull();
  });

  it('Live and the app steers: the plan is not quieter', () => {
    const { box } = overview({
      status: status({
        mode: 'live',
        selfMode: 'device',
        live: { active: true, interlock: { ok: true, reasons: [] } },
      }),
    });
    const card = box.querySelector('#ovNowCard')!;
    expect(card.querySelector('.ux1-now-plan')!.className).toBe('ux1-now-plan');
    expect(card.querySelector('.ux1-who')).toBeNull();
  });
});

describe('Vandaag, “Wat levert het op?”: the answer in euros first', () => {
  it('one sentence with the days it counts; the rows behind a fold', () => {
    const { s, box } = overview({ status: status(), report });
    const card = box.querySelector('#ovCostCard')!;
    const kids = card.children.filter(
      (x): x is FakeEl => typeof x !== 'string'
    );
    // Title with the period buttons, the verdict, the days, the lines about
    // it, the folds.
    expect(kids[1]!.className).toContain('ux1-verdict');
    expect(read(kids[1]!.textContent)).toBe(
      'Duurder dan zonder accu Over 7 getelde dagen kostte de accu je € 2,10 (€ 0,30 per dag), vooral door de stand-by.'
    );
    expect(read(kids[2]!.textContent)).toBe(
      'Geteld: di 08-12 t/m ma 14-12 · 7 van de 7 dagen'
    );
    // 0.7.0: what is not in it, when a battery earns, that the stand-by is
    // nothing out of the ordinary, and the report of the week.
    expect(kids.slice(3, 7).map(k => k.textContent)).toEqual([
      nl('settings.sums.no_purchase'),
      nl('settings.cost.recent_note'),
      nl('settings.insight.standby_normal'),
      nl('settings.sums.go_week'),
    ]);
    const fold = kids[7]!;
    expect(fold.tag).toBe('details');
    expect(fold.open).toBe(false);
    expect(read(fold.querySelector('summary')!.textContent)).toBe(
      'Hoe is dit opgebouwd?'
    );
    // Nothing is lost: the rows per kWh and the bridge are inside.
    expect(read(fold.textContent)).toContain(nl('settings.cost.title'));
    expect(read(fold.textContent)).toContain(nl('settings.cost.split_title'));
    expect(read(fold.textContent)).toContain('Zonder accu');
    // 0.7.0: how it is counted beside it, not one fold deeper.
    expect(fold.querySelector('details')).toBeNull();
    expect(read(kids[8]!.querySelector('summary')!.textContent)).toBe(
      'Hoe rekent de app?'
    );
    expect(read(kids[8]!.textContent)).toContain('Rood kost geld');
    expect(read(card.textContent)).toContain(nl('settings.cost.moved'));
    card.press('Naar Inzicht, Kosten');
    expect(s.page.activeTab).toBe('prices');
  });

  it('one day: the verdict of that day and which day it is', () => {
    const { box } = overview({
      status: status(),
      report: { evaluation: DAYS.slice(0, 1) },
    });
    const card = box.querySelector('#ovCostCard')!;
    expect(read(card.querySelector('.ux1-verdict')!.textContent)).toContain(
      'Deze dag kostte de accu je € 0,30'
    );
    expect(read(card.textContent)).toContain('Geteld: gisteren ma 14-12');
  });
});

describe('Vandaag: the long explanations are folded, not gone', () => {
  it('“Vandaag tot nu”: the notes behind one fold', () => {
    const s = openSettings();
    const card = s.page.todayCard(s.homey, {
      quarters: 40,
      selfPct: 30,
      sunUsedPct: 97,
      sunKwh: 1,
      importKwh: 5,
      exportKwh: 0,
      houseKwh: 6,
      batteryOutKwh: 1,
      batteryInKwh: 1,
    }) as FakeEl;
    const fold = card.querySelector('details')!;
    expect(fold.open).toBe(false);
    expect(read(fold.querySelector('summary')!.textContent)).toBe(
      'Meterstanden en hoe dit is berekend'
    );
    expect(read(fold.textContent)).toContain(nl('settings.today.note'));
  });
});

describe('the new texts of 0.5.6 in both languages', () => {
  const texts = (lang: string) =>
    JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
      settings: Record<string, Record<string, string>>;
    };
  it('the same keys and the same {gaps}', () => {
    const a = texts('nl').settings;
    const b = texts('en').settings;
    for (const group of ['firststeps', 'overview', 'today', 'cost']) {
      expect(Object.keys(b[group]!).sort(), group).toEqual(
        Object.keys(a[group]!).sort()
      );
      for (const [k, v] of Object.entries(a[group]!)) {
        expect((b[group]![k]!.match(/\{\w+\}/g) ?? []).sort(), k).toEqual(
          (v.match(/\{\w+\}/g) ?? []).sort()
        );
      }
    }
    // No internal codes or names of one household in the steps.
    for (const v of Object.values(a.firststeps!)) {
      expect(v).not.toMatch(/\bC[1-4]\b|S2400|gemeten/);
    }
  });
});
