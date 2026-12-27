import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { batteryModelView } from '../../lib/ems/battery-models';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import type { OpenAsk } from '../../lib/view/open-asks';
import {
  FakeEl,
  nl,
  openSettings,
  said,
  takeBack,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.2 (owner, 26-12-2026: "Of zie ik het over het hoofd? Waar hebben we het
 * in de app?"): a question of the app stood for six days at the end of
 * Inzicht, Apparaten, in a part that was closed. Now "Moet ik iets doen?" on
 * tab Vandaag counts the questions that wait on another sheet, with a tap that
 * opens the very place. No question: the card is as it was.
 */

const read = (x: string): string =>
  x
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const A = (k: string): string => read(nl(`settings.asks.${k}`));
const NOW = new Date(2026, 11, 26, 14, 0).getTime();

const PEAK: OpenAsk = {
  id: 'peak:plug-1',
  kind: 'peak',
  peak: 'Strijkijzer',
  plug: 'Keuken',
};
const AWAY: OpenAsk = {
  id: 'away:2026-12-20',
  kind: 'away',
  days: ['za 19-12', 'zo 20-12'],
};
const MODEL: OpenAsk = { id: 'model', kind: 'model' };
const OTHER: OpenAsk = { id: 'other', kind: 'other' };
const REPLACE: OpenAsk = {
  id: 'replace:old',
  kind: 'replace',
  old: 'Droger',
  new: 'Droger 2',
};
const BEHIND: OpenAsk = {
  id: 'behind:strip',
  kind: 'behind',
  plugs: ['Tv', 'Lamp'],
  front: 'Stekkerdoos',
  device: 'tv',
};
const LOST: OpenAsk = { id: 'lost:plug-2', kind: 'lost', plug: 'Oven' };
const SUPPLIER: OpenAsk = { id: 'supplier', kind: 'supplier' };

const step = (id: string, done = true): object => ({ id, done });
const STEPS = ['battery', 'sources', 'numbers', 'price', 'group'];
const SET_UP = {
  steps: STEPS.map(id => step(id)),
  done: 5,
  shadow: { advice: 'live', days: 5, need: 5 },
  sources: {},
};
interface Case {
  asks?: OpenAsk[];
  start?: object | null;
  status?: object;
  more?: object;
  nowMs?: number;
}
/** Tab Vandaag, with everything in order but for `c`. */
function draw(c: Case): SettingsPage {
  const at = c.nowMs ?? NOW;
  const s = openSettings({ nowMs: at, nested: true });
  const status = {
    lastRunAt: at - 120_000,
    lastOkAt: at - 120_000,
    last: { a0: 'SELF', soc: 27, soc0: 27, res: 0, min: 10, blocks: '' },
    plan: null,
    steer: {
      mode: 'live',
      selfMode: 'self',
      live: { active: true, interlock: { ok: true, reasons: [] } },
    },
    ...c.status,
  };
  const now = { at, socPct: 27, batteryW: 0, p1W: 0, houseW: 400 };
  s.page.activeTab = 'overview';
  s.page.ovNow = now;
  s.api['GET /ems/now'] = () => now;
  s.api['GET /ems/shadow'] = () => ({
    mode: 'live',
    start: c.start === undefined ? SET_UP : c.start,
    status,
    report: null,
    today: [],
    sun: [],
    faults: [],
    asks: c.asks,
    ...c.more,
  });
  s.page.load(s.homey);
  return s;
}
const card = (s: SettingsPage): FakeEl => s.byId('ovStartCard');
const title = (s: SettingsPage): string =>
  card(s).querySelector('h3')?.textContent ?? '';
const asks = (s: SettingsPage, box = card(s)): FakeEl[] =>
  box.querySelectorAll('.ux1-ask');
const words = (line: FakeEl): string =>
  read((line.children[0] as FakeEl).textContent);
/** The questions in sight, and the ones behind "Nog … vragen". */
const inSight = (s: SettingsPage): string[] =>
  asks(s)
    .filter(x => x.parent === card(s))
    .map(words);
const fold = (s: SettingsPage): FakeEl | undefined =>
  card(s)
    .querySelectorAll('details')
    .find(d => /vra(ag|gen)/.test(d.querySelector('summary')!.textContent));

describe('no supplier chosen, around the end of net metering', () => {
  const setup = {
    capStored: 2.4,
    grid: true,
    supplier: null,
    end: '2027-01-01',
    group: { chosen: true, shared: false, plugs: 0, out: false },
  };
  const at = (nowMs: number, asked: OpenAsk[]): SettingsPage =>
    draw({ nowMs, asks: asked, more: { setup } });
  const text = (s: SettingsPage): string => read(card(s).textContent);

  it('one line about it: the change ahead, and the question once it is there', () => {
    // The app asks from the day itself (lib/view/open-asks.ts).
    const eve = at(new Date(2026, 11, 31, 23, 30).getTime(), []);
    expect(text(eve)).toContain('Stroomcontract: verandert 1 januari.');
    const day = at(new Date(2027, 0, 1, 0, 30).getTime(), [SUPPLIER]);
    expect(title(day)).toBe('1 vraag voor je');
    expect(text(day)).not.toContain('verandert');
    asks(day)[0]!.press('Naar Instellen, Stroomcontract');
    expect(day.page.activeTab).toBe('contract');
  });
});

describe('tab Vandaag: a question that waits on another sheet', () => {
  it('none: the card is as it was, also from an app that tells nothing', () => {
    for (const c of [{}, { asks: [] }]) {
      const s = draw(c);
      expect(title(s)).toBe('');
      expect(read(card(s).textContent)).toMatch(/^✓Je hoeft niets te doen\. /);
      expect(asks(s)).toEqual([]);
    }
  });

  it('one: that question, the place where it is, and "Later"', () => {
    const s = draw({ asks: [PEAK] });
    expect(title(s)).toBe('1 vraag voor je');
    expect(inSight(s)).toEqual([
      'Hoort de piek “Strijkijzer” bij stekker “Keuken”?',
    ]);
    expect(asks(s)[0]!.buttons()).toEqual([
      'Naar Inzicht, Apparaten',
      A('later'),
    ]);
    // Not "nothing to do", and what the app is doing meanwhile still stands.
    const text = read(card(s).textContent);
    expect(text).not.toContain(nl('settings.day.calm'));
    // Not "heeft alles wat hij nodig heeft": it is asking for something.
    expect(text).toContain('Intussen blijft de app de accu gewoon sturen.');
    expect(text).not.toContain(nl('settings.firststeps.no_live'));
    expect(fold(s)).toBeUndefined();
  });

  it('two in sight; more than two: a line that opens the others', () => {
    const two = draw({ asks: [PEAK, AWAY] });
    expect(title(two)).toBe('2 vragen voor je');
    expect(inSight(two)).toHaveLength(2);
    expect(fold(two)).toBeUndefined();
    const four = draw({ asks: [REPLACE, AWAY, PEAK, MODEL] });
    expect(title(four)).toBe('4 vragen voor je');
    expect(inSight(four)).toHaveLength(2);
    expect(fold(four)!.querySelector('summary')!.textContent).toBe(
      'Nog 2 vragen'
    );
    expect(fold(four)!.open).toBe(false);
    expect(asks(four, fold(four))).toHaveLength(2);
    const three = draw({ asks: [REPLACE, AWAY, PEAK] });
    expect(fold(three)!.querySelector('summary')!.textContent).toBe(
      'Nog 1 vraag'
    );
  });

  it('after what is wrong or has to be done, under a heading of its own', () => {
    const s = draw({
      asks: [PEAK],
      status: { appliancesUnrecorded: [{ id: 'x', name: 'Boiler' }] },
    });
    expect(title(s)).toBe(nl('settings.firststeps.title_todo'));
    expect(card(s).querySelector('h4')!.textContent).toBe('1 vraag voor je');
    const lines = card(s).querySelectorAll('.ux1-att');
    expect(read(lines[0]!.textContent)).toContain('1 stekker meet vermogen');
    expect(lines[1]).toBe(asks(s)[0]);
  });

  it('with an answer in the card already (Schaduw may go to Live)', () => {
    const s = draw({
      asks: [PEAK],
      start: { ...SET_UP, shadow: { advice: 'ready', days: 5, need: 5 } },
    });
    expect(title(s)).toBe(nl('settings.firststeps.title_todo'));
    expect(read(card(s).textContent)).toContain('Je kunt de app laten sturen');
    expect(inSight(s)).toHaveLength(1);
  });

  it('a new user has his steps: only what those do not say', () => {
    const start = {
      ...SET_UP,
      steps: [...SET_UP.steps.slice(0, 4), step('group', false)],
      shadow: { advice: 'wait', days: 1, need: 5 },
    };
    const s = draw({ asks: [MODEL, OTHER], start });
    expect(title(s)).toBe(nl('settings.firststeps.title_begin'));
    expect(asks(s)).toEqual([]);
    expect(inSight(draw({ asks: [AWAY, MODEL], start }))).toEqual([
      'Was je weg op za 19-12 en zo 20-12? Het huis leek toen de hele dag leeg.',
    ]);
  });

  it('nowhere "nothing to do" with a question open, also not in the steps', () => {
    const start = {
      ...SET_UP,
      steps: [...SET_UP.steps, step('shadow', false)],
      shadow: { advice: 'wait', days: 4, need: 5 },
    };
    const text = (list: OpenAsk[]): string =>
      read(card(draw({ asks: list, start })).textContent);
    const calm = nl('settings.day.calm');
    // The card; its last step goes by itself.
    expect(text([]).split(calm)).toHaveLength(2);
    expect(text([])).toContain('4 van de 5 volle dagen. Dat gaat vanzelf.');
    const one = text([OTHER]);
    expect(one).not.toContain(calm);
    // The days it watched: under the question, and in that step.
    expect(one.split('4 van de 5 volle dagen')).toHaveLength(3);
  });

  it('while the app starts there are no steps: the question all the same', () => {
    const s = draw({ asks: [PEAK], start: null });
    expect(title(s)).toBe('1 vraag voor je');
    expect(inSight(s)).toHaveLength(1);
  });

  it('a kind this page does not know yet is left out', () => {
    const odd = { id: 'new', kind: 'new' } as unknown as OpenAsk;
    expect(read(card(draw({ asks: [odd] })).textContent)).toContain(
      nl('settings.day.calm')
    );
  });
});

describe('the words of each question', () => {
  it.each<[OpenAsk, string]>([
    [
      { ...AWAY, days: ['zo 20-12'] },
      'Was je weg op zo 20-12? Het huis leek toen de hele dag leeg.',
    ],
    [MODEL, 'Welk model accu heb je?'],
    [
      SUPPLIER,
      'Het salderen is gestopt. Welke leverancier heb je? Dan weet de app wat je krijgt voor stroom die je teruglevert.',
    ],
    [
      OTHER,
      'Stuurt nog iets anders deze accu? De app wil dat weten voordat hij gaat sturen.',
    ],
    [REPLACE, 'Droger vervangen door Droger 2 is nog niet klaar. Nu afmaken?'],
    [
      BEHIND,
      'Zitten Tv en Lamp echt achter Stekkerdoos? Die mat de laatste 24 uur minder dan wat erachter zit.',
    ],
    [
      { ...BEHIND, plugs: ['Tv'] },
      'Zit Tv echt achter Stekkerdoos? Die mat de laatste 24 uur minder dan wat erachter zit.',
    ],
    [
      LOST,
      'Stekker “Oven” meet niets meer. De app denkt het apparaat aan zijn pieken te herkennen. Klopt dat?',
    ],
  ])('%o', (ask, text) => {
    expect(inSight(draw({ asks: [ask] }))).toEqual([text]);
  });
});

it('a day and its date stay on one line', () => {
  const line = asks(draw({ asks: [AWAY] }))[0]!.children[0] as FakeEl;
  expect(line.textContent).toContain(
    'za\u00a019\u201112 en zo\u00a020\u201112?'
  );
});

describe('the tap that goes there', () => {
  type Proto = {
    scrollIntoView?: (this: FakeEl, how?: { block?: string }) => void;
  };
  const proto = FakeEl.prototype as Proto;
  let seen: string[] = [];
  beforeEach(() => {
    seen = [];
    proto.scrollIntoView = function (this: FakeEl) {
      seen.push(this.id);
    };
  });
  afterEach(() => delete proto.scrollIntoView);

  const KETTLE = {
    name: 'Strijkijzer',
    plug: 'plug-1',
    plugName: 'Keuken',
    since: NOW / 1000 - 6 * 86_400,
    left: 0,
    w: 1985,
    minFrom: 2,
    minTo: 4,
  };
  const none = { days: 26, from: '', to: '', n: 0, kwh: 0, named: [] };
  const view = (id: string, name: string, parent: string | null = null) => ({
    id,
    name,
    role: 'fixed',
    parent,
    nowW: 5,
  });
  /** What the sheets need to draw the question themselves. */
  const sheets = (s: SettingsPage): void => {
    s.settings.peakNames = [{ name: 'Strijkijzer', w: 1950, minutes: 3 }];
    s.api['GET /appliances'] = () => ({
      ready: true,
      views: [view('strip', 'Stekkerdoos'), view('tv', 'Tv', 'strip')],
      settings: { devices: { tv: { parent: 'strip' } } },
      peaks: { ...none, groups: [], other: 0, last: [], ask: KETTLE },
      peakNames: s.settings.peakNames,
      replacing: { from: 'old', fromName: 'Droger', toName: 'Droger 2' },
      lamps: [],
    });
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings({ capKwh: 7.2 }),
      capStored: true,
      device: null,
      ...batteryModelView(null, 7.2),
    });
    s.api['GET /recorder/devices'] = () => [
      { id: 'strip', name: 'Stekkerdoos', zone: 'Thuis > Kamer' },
      { id: 'tv', name: 'Tv', zone: 'Thuis > Kamer' },
      { id: 'x', name: 'X', zone: 'Thuis > Keuken' },
    ];
    s.api['GET /away'] = () => ({
      ready: true,
      on: false,
      period: null,
      planned: [],
      past: [],
      plugs: [],
      hints: [{ date: '2026-12-20', dayText: 'zo 20-12', meanW: 90 }],
      nowLocal: { date: '2026-12-26', time: '14:00' },
    });
  };
  const go = (ask: OpenAsk): SettingsPage => {
    const s = draw({ asks: [ask] });
    sheets(s);
    asks(s)[0]!.querySelector('button')!.click();
    for (let i = 0; i < 4; i++) s.timeouts();
    return s;
  };
  /** Every fold around it is open, up to the sheet. */
  const shown = (x: FakeEl): boolean => {
    for (let y = x.parent; y; y = y.parent)
      if (y.tag === 'details' && !y.open) return false;
    return !x.hidden && x.tag !== 'details' ? true : x.open;
  };

  it.each<[OpenAsk, string, string]>([
    [PEAK, 'appliances', 'applPeaksSec'],
    [LOST, 'appliances', 'applPeaksSec'],
    [AWAY, 'schedule', 'awayHints'],
    [MODEL, 'settings', 'psModelAsk'],
    [OTHER, 'schedule', 'steerOther'],
    [REPLACE, 'plugs', 'applReplacing'],
    [BEHIND, 'plugs', 'plugAsk'],
    [SUPPLIER, 'contract', 'priceHelp'],
  ])('%o: to %s, at #%s, with its part open', (ask, sheet, id) => {
    const s = go(ask);
    expect(s.page.activeTab).toBe(sheet);
    expect(shown(s.byId(id))).toBe(true);
    expect(seen.at(-1)).toBe(id);
  });

  it('a peak: its part is open, with the question and its two answers', () => {
    const s = go(PEAK);
    const box = s.byId('usagePeaks').querySelector('.swap-box')!;
    expect(read(box.textContent)).toContain('Is dat hetzelfde apparaat?');
    expect(box.buttons()).toEqual(['Ja', 'Nee']);
    expect(s.byId('applPeaksSec').open).toBe(true);
  });

  it('a plug behind another: its own row, in its room', () => {
    const s = go(BEHIND);
    const row = s.byId('plugAsk');
    expect(row.tag).toBe('tr');
    expect(read(row.textContent)).toContain('Tv');
    const lists = row
      .querySelectorAll('select')
      .map(x => x.attrs['aria-label']);
    expect(lists).toContain(`Tv: ${nl('settings.appl.col_parent')}`);
  });

  /**
   * To the first question and back, on a Homey that takes its time: what the
   * card says before the app has answered, and the app that answers.
   */
  const back = (
    list: OpenAsk[],
    there: (s: SettingsPage) => void = () => undefined,
    before: (s: SettingsPage) => void = () => undefined
  ): { s: SettingsPage; app: (now: OpenAsk[]) => void } => {
    let now = list;
    const s = draw({ asks: list });
    sheets(s);
    const real = s.api['GET /ems/shadow']!;
    const late: Array<() => void> = [];
    const homey = s.homey as {
      api: (
        m: string,
        p: string,
        b: unknown,
        d: (...a: unknown[]) => void
      ) => void;
    };
    const api = homey.api;
    homey.api = (m, p, b, done) =>
      p === '/ems/shadow'
        ? void late.push(() =>
            done(null, { ...(real(null) as object), asks: now })
          )
        : api(m, p, b, done);
    const app = (next: OpenAsk[]): void => {
      now = next;
      late.splice(0).forEach(f => f());
    };
    before(s);
    const early = late.splice(0);
    asks(s)[0]!.querySelector('button')!.click();
    early.forEach(f => f());
    there(s);
    s.page.showTab(s.homey, 'overview');
    return { s, app };
  };
  const text = (s: SettingsPage): string => read(card(s).textContent);
  const calm = nl('settings.day.calm');

  it('back without an answer: it is asked still, from the first moment', () => {
    const { s, app } = back([PEAK]);
    expect(title(s)).toBe('1 vraag voor je');
    expect(inSight(s)[0]).toMatch(/^Hoort de piek/);
    expect(text(s)).not.toContain(calm);
    app([PEAK]);
    expect(title(s)).toBe('1 vraag voor je');
  });

  const no = (s: SettingsPage): void => {
    s.byId('usagePeaks').querySelector('.swap-box')!.press('Nee');
    expect(s.settings.peakNames).toMatchObject([{ no: ['plug-1'] }]);
  };
  it('answered: until the app says so neither asked again nor "nothing to do"', () => {
    const { s, app } = back([PEAK], no);
    expect(asks(s)).toEqual([]);
    expect(title(s)).toBe(nl('settings.firststeps.title_todo'));
    expect(text(s)).toContain(nl('settings.notice.wait'));
    expect(text(s)).not.toContain(calm);
    app([]);
    expect(text(s)).toMatch(/^✓Je hoeft niets te doen\. /);
    // And had it come to nothing, then it stands there again.
    const lost = back([PEAK], no);
    lost.app([PEAK]);
    expect(title(lost.s)).toBe('1 vraag voor je');
  });

  it('answered, with another one open: that one stays in sight', () => {
    const { s, app } = back([PEAK, AWAY], no);
    expect(title(s)).toBe('1 vraag voor je');
    expect(inSight(s)[0]).toMatch(/^Was je weg/);
    app([AWAY]);
    expect(inSight(s)).toHaveLength(1);
  });

  it('an answer of the app that was still on its way when he left says nothing', () => {
    // The look of every minute on Vandaag, asked before the tap.
    const { s, app } = back([PEAK], no, x => x.page.load(x.homey));
    expect(asks(s)).toEqual([]);
    expect(text(s)).not.toContain(calm);
    app([]);
    expect(text(s)).toContain(calm);
  });
});

describe('"Later": not once more on tab Vandaag', () => {
  it('goes at once, is kept, and says where the question still is', () => {
    const s = draw({ asks: [PEAK, AWAY] });
    asks(s)[0]!.press(A('later'));
    expect(title(s)).toBe('1 vraag voor je');
    expect(inSight(s)[0]).toMatch(/^Was je weg/);
    expect(s.settings.pageLater).toEqual(['peak:plug-1']);
    expect(said(s)).toBe(
      'Hier komt deze vraag niet terug. Je vindt hem nog bij Inzicht, Apparaten.'
    );
    // Nothing went to the app but this one setting.
    expect(s.asked.filter(x => !x.startsWith('GET'))).toEqual([
      'POST /page/change',
    ]);
  });

  it('a plug behind another: where it is asked, not where it is answered', () => {
    const s = draw({ asks: [BEHIND] });
    asks(s)[0]!.press(A('later'));
    expect(said(s)).toContain('Je vindt hem nog bij Instellen, Meterkast.');
    // And there it is: at the tick of that plug.
    expect(nl('settings.group.odd')).toContain('Klopt “Zit achter”');
  });

  it('the last one: the card is calm again; "Terug" brings it back', () => {
    const s = draw({ asks: [PEAK] });
    asks(s)[0]!.press(A('later'));
    expect(read(card(s).textContent)).toMatch(/^✓Je hoeft niets te doen\. /);
    takeBack(s);
    expect(s.settings.pageLater).toBeUndefined();
    expect(title(s)).toBe('1 vraag voor je');
  });

  it('"Terug" also after the app has answered without that question', () => {
    const s = draw({ asks: [PEAK] });
    // As the app does it: what was put away is left out.
    const whole = s.api['GET /ems/shadow']!;
    s.api['GET /ems/shadow'] = b => ({
      ...(whole(b) as object),
      asks: s.settings.pageLater ? [] : [PEAK],
    });
    asks(s)[0]!.press(A('later'));
    s.page.load(s.homey);
    expect(read(card(s).textContent)).toMatch(/^✓Je hoeft niets te doen\. /);
    takeBack(s);
    expect(title(s)).toBe('1 vraag voor je');
  });

  it('comes back when Homey could not keep it', () => {
    const s = draw({ asks: [PEAK] });
    s.api['POST /page/change'] = () => ({ ok: false, error: 'not_kept' });
    asks(s)[0]!.press(A('later'));
    expect(title(s)).toBe('1 vraag voor je');
    expect(said(s)).toContain('Niet opgeslagen');
  });

  it('the keyboard goes on in the card: the button is gone', () => {
    const s = draw({ asks: [PEAK, AWAY] });
    asks(s)[0]!.press(A('later'));
    const head = card(s).querySelector('h3')!;
    expect(head.focused).toBe(true);
    expect(String(head.attrs.tabindex)).toBe('-1');
    asks(s)[0]!.press(A('later'));
    expect(card(s).focused).toBe(true);
  });

  it('by its name for who hears the page', () => {
    const s = draw({ asks: [MODEL] });
    const b = asks(s)[0]!.querySelectorAll('button')[1]!;
    expect(b.attrs['aria-label']).toBe('Later: Welk model accu heb je?');
  });
});

describe('on the sheets themselves', () => {
  const KETTLE = { name: 'Strijkijzer', w: 1950, minutes: 3 };
  const ASK = {
    name: 'Strijkijzer',
    plug: 'srv',
    plugName: 'Keuken',
    since: NOW / 1000 - 6 * 86_400,
    left: 0,
    w: 1985,
    minFrom: 2,
    minTo: 4,
  };
  const PEAKS = {
    days: 26,
    from: '2026-11-30',
    to: '2026-12-25',
    n: 88,
    kwh: 9.6,
    named: [],
    groups: [],
    other: 0,
    last: [],
  };
  /** Inzicht, Apparaten; the app asks until the names have an answer. */
  const devices = (ask: boolean): SettingsPage => {
    const s = openSettings({ nowMs: NOW, nested: true });
    s.settings.peakNames = [KETTLE];
    s.api['GET /appliances'] = () => {
      const names = s.settings.peakNames as Array<{ no?: string[] }>;
      const open = ask && !names.some(n => n.no?.includes('srv'));
      return {
        ready: true,
        views: [],
        settings: { devices: {} },
        peakNames: names,
        peaks: { ...PEAKS, ...(open ? { ask: ASK } : {}) },
      };
    };
    s.page.showTab(s.homey, 'appliances');
    return s;
  };
  const chip = (s: SettingsPage): FakeEl =>
    s
      .byId('tab-appliances')
      .querySelectorAll('button')
      .find(b => b.attrs['data-ux4-go'] === 'applPeaksSec')!;

  it('Inzicht, Apparaten: a quick link to the peaks, at the top with the others', () => {
    const s = devices(false);
    const b = chip(s);
    expect(b.querySelector('span')!.attrs['data-i18n']).toBe(
      'settings.peaks.title'
    );
    const row = b.parent!.querySelectorAll('button');
    expect(row.map(x => x.attrs['data-ux4-go'])).toEqual([
      'applTitle',
      'usageBaseTitle',
      'usageUseTitle',
      'applPeaksSec',
      'applSetup',
    ]);
    expect(s.byId('applPeaksQ').textContent).toBe('');
    // Without a question it stays closed until it is tapped.
    expect(s.byId('applPeaksSec').open).toBe(false);
    b.click();
    expect(s.byId('applPeaksSec').open).toBe(true);
  });

  it('a question stands behind that link, and its part is open', () => {
    const s = devices(true);
    expect(s.byId('applPeaksQ').textContent).toBe(' · 1 vraag');
    const part = s.byId('applPeaksSec');
    expect(part.open).toBe(true);
    // Closed by the user: it stays so while he is here, whatever is drawn.
    part.open = false;
    s.page.loadAppliances(s.homey);
    expect(part.open).toBe(false);
    // The next time he comes it is open again.
    s.page.showTab(s.homey, 'help');
    s.page.showTab(s.homey, 'appliances');
    expect(part.open).toBe(true);
    // "Nee": the answer is read there, and nothing asks any more.
    part.querySelector('.swap-box')!.press('Nee');
    expect(s.byId('applPeaksQ').textContent).toBe('');
    expect(part.open).toBe(true);
    s.page.showTab(s.homey, 'help');
    s.page.showTab(s.homey, 'appliances');
    expect(part.open).toBe(false);
  });

  // 0.7.2: open for the question it showed two sentences of 25 words.
  it('Eenvoudig: how a peak is known stands behind the question', () => {
    const s = devices(true);
    const part = s.byId('applPeaksSec');
    const fold = (): FakeEl | null => part.querySelector('.sh-why');
    (s.page.levelChoose as (h: unknown, l: string) => void)(s.homey, 'simple');
    s.page.sheetRun();
    expect(read(fold()!.querySelector('summary')!.textContent)).toBe(
      'Meer uitleghoe herkent de app een piek?'
    );
    expect(read(fold()!.textContent)).toContain(
      'Een stekker die te laat meldt'
    );
    // Without a question the part is closed itself: nothing a tap deeper.
    part.querySelector('.swap-box')!.press('Nee');
    s.page.showTab(s.homey, 'help');
    s.page.showTab(s.homey, 'appliances');
    s.page.sheetRun();
    expect(part.open).toBe(false);
    expect(fold()).toBeNull();
  });

  it('the sheet does not end with what wants an answer', () => {
    const s = devices(true);
    const ids = s
      .byId('tab-appliances')
      .all()
      .map(x => x.id)
      .filter(Boolean);
    const at = (id: string): number => ids.indexOf(id);
    expect(at('usageUse')).toBeLessThan(at('applPeaksSec'));
    expect(at('applPeaksSec')).toBeLessThan(at('usageProfile'));
    expect(ids.at(-1)).toBe('usageProfile');
  });

  it('Eenvoudig: the peaks are no part of "Verbruik per apparaat"', () => {
    const s = devices(true);
    const parts: Array<{ key: string; until?: FakeEl }> = [];
    s.byId('usageUse').appendChild(
      Object.assign(new FakeEl('div'), { className: 'ov-val' })
    );
    s.page.SHEET_PARTS.appliances(
      s.homey,
      (key: string, _at: FakeEl, o: { until?: FakeEl }) =>
        parts.push({ key, ...o })
    );
    expect(parts.find(p => p.key === 'use')!.until).toBe(
      s.byId('applPeaksSec')
    );
  });

  it('Sturing, Niet thuis: open, and its line says what is asked', () => {
    const answer = {
      ready: true,
      on: false,
      period: null,
      planned: [],
      past: [],
      plugs: [],
      hints: [] as object[],
      nowLocal: { date: '2026-12-26', time: '14:00' },
    };
    const open = (hints: object[]): SettingsPage => {
      const s = openSettings({ nowMs: NOW, nested: true });
      s.api['GET /away'] = () => ({ ...answer, hints });
      s.page.showTab(s.homey, 'schedule');
      return s;
    };
    const quiet = open([]);
    expect(quiet.byId('awayFold').open).toBe(false);
    const off = quiet.byId('awaySum').textContent;
    const one = { date: '2026-12-20', dayText: 'zo 20-12', meanW: 90 };
    const s = open([one]);
    expect(s.byId('awayFold').open).toBe(true);
    expect(s.byId('awayHints').open).toBe(true);
    expect(read(s.byId('awaySum').textContent)).toBe(`${read(off)} · 1 vraag`);
    // Two days are one question, as on Vandaag; the days stand below it.
    const two = open([one, { ...one, date: '2026-12-19' }]);
    expect(read(two.byId('awaySum').textContent)).toMatch(/ · 1 vraag$/);
    expect(read(two.byId('awayHints').textContent)).toContain('2 dagen');
  });

  it('a new plug on Vandaag: right to it, under the advice', () => {
    const s = draw({
      status: { appliancesUnrecorded: [{ id: 'x', name: 'Boiler' }] },
    });
    s.api['GET /appliances'] = () => ({
      ready: true,
      views: [],
      settings: { devices: {} },
      unrecorded: [{ id: 'x', name: 'Boiler' }],
    });
    const seen: string[] = [];
    const proto = FakeEl.prototype as {
      scrollIntoView?: (this: FakeEl) => void;
    };
    proto.scrollIntoView = function (this: FakeEl) {
      seen.push(this.id);
    };
    card(s).querySelector('.ux1-att')!.querySelector('button')!.click();
    for (let i = 0; i < 4; i++) s.timeouts();
    delete proto.scrollIntoView;
    expect(s.page.activeTab).toBe('appliances');
    expect(read(s.byId('applNew').textContent)).toContain('Boiler');
    expect(seen.at(-1)).toBe('applNew');
  });
});
