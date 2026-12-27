import { describe, expect, it } from 'vitest';
import { batteryModelView } from '../../lib/ems/battery-models';
import type { Because } from '../../lib/ems/because';
import { readPlanSettings, SETTING_DEFS } from '../../lib/ems/plan-settings';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, the last attack on the page: what it said that was not so. Seen on the
 * whole app in a made-up house, with days and faults of our own.
 */

const read = (x: string): string =>
  x
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const say = (k: string, map: Record<string, string | number> = {}): string =>
  Object.entries(map).reduce(
    (x, [n, v]) => x.replaceAll(`{${n}}`, String(v)),
    read(nl(`settings.${k}`))
  );
const text = (x: FakeEl): string => read(x.textContent);
/** Tuesday 15-12-2026, local. */
const at = (h: number, m = 0, day = 15): number =>
  new Date(2026, 11, day, h, m).getTime();
const MIN = 60_000;
const Q = 15 * MIN;

interface Case {
  nowMs?: number;
  /** The block of now, and the one after it. */
  blocks: string;
  rows?: object[];
  last?: object;
  because?: Because | null;
  /** The last order of the app (`steer.live.last`). */
  order?: object;
  now?: object | null;
}
const GIVES = { socPct: 60, socketW: -400, batteryW: -420, p1W: 5, pvAcW: 0 };
const IDLE = { ...GIVES, socketW: 0, batteryW: 0, p1W: 500 };

function draw(c: Case): SettingsPage {
  const nowMs = c.nowMs ?? at(19, 5);
  const s = openSettings({ nowMs, nested: true });
  s.page.activeTab = 'overview';
  const now = { at: nowMs, ...(c.now ?? GIVES) };
  s.page.ovNow = now;
  const status = {
    lastRunAt: nowMs - 4 * MIN,
    lastOkAt: nowMs - 4 * MIN,
    last: {
      a0: c.blocks.split(' ')[2],
      soc: 60,
      soc0: 60,
      res: 0,
      min: 10,
      max: 100,
      blocks: c.blocks,
      ...c.last,
    },
    reasons: ['Lang verhaal over het blok.', 'b'],
    because: [c.because ?? null, null],
    plan: { rows: c.rows ?? [] },
    prices: null,
    steer: {
      mode: 'live',
      selfMode: 'self',
      noOtherEms: true,
      live: {
        active: true,
        interlock: { ok: true, reasons: [], codes: [] },
        ...(c.order ? { last: c.order } : {}),
      },
    },
  };
  s.api['GET /ems/shadow'] = () => ({
    mode: 'live',
    status,
    start: {
      steps: [{ id: 'battery', done: true }],
      done: 1,
      shadow: { advice: 'live', days: 5, need: 5 },
      sources: {},
    },
    report: null,
    today: [],
    sun: [],
    faults: [],
  });
  s.api['GET /ems/now'] = () => now;
  s.page.load(s.homey);
  return s;
}
const fold = (s: SettingsPage, title: string): FakeEl =>
  s
    .byId('ovNowCard')
    .querySelectorAll('details')
    .find(d => text(d.querySelector('summary')!) === say(title))!;
const first = (s: SettingsPage): string =>
  text(fold(s, 'day.why_title').querySelector('.td-because')!);

describe('the own sun charges nothing at night', () => {
  // The plan of a battery under its lower limit begins at that limit.
  const world = (a: string, soc: number, sun: object = { rw: 0, dw: 0 }) =>
    draw({
      nowMs: at(22, 35),
      blocks: `15-12 22:30-00:00 ${a} 10% · 16-12 00:00-07:00 ${a} 10%`,
      last: { soc, soc0: soc },
      now: { ...IDLE, socPct: soc },
      rows: Array.from({ length: 34 }, (_, i) => ({
        t: at(22, 30) + i * Q,
        ...{ a, soc: 10, p: 0.3, ...sun },
      })),
    });
  const everywhere = (s: SettingsPage): string =>
    [
      ...s.byId('shadow').querySelectorAll('.ds-bline'),
      ...s.byId('planMore').querySelectorAll('.ov-legend'),
      s.byId('tdShape').querySelector('svg')!,
      s.byId('tdStory'),
    ]
      .map(text)
      .join(' ¦ ');

  it.each([
    ['SELF', 8],
    ['SELF', 0],
    ['HOLD', 0],
  ])('%s from %d %%: not in the list, the shape or a chart', (a, soc) => {
    const s = world(a, soc);
    expect(everywhere(s)).toContain('naar 10 %');
    expect(everywhere(s)).not.toMatch(/eigen zon|zon op de accu/);
    expect(
      s
        .byId('planMore')
        .querySelectorAll('rect')
        .filter(x => /Sun/.test(String(x.attrs.fill)))
    ).toHaveLength(0);
  });

  it('holding with sun on the roof alone: nor then', () => {
    expect(everywhere(world('HOLD', 8, { rw: 900, dw: 0 }))).not.toMatch(
      /eigen zon/
    );
    // On the panels of the battery itself it is.
    expect(everywhere(world('HOLD', 8, { rw: 0, dw: 300 }))).toMatch(
      /laadt met eigen zon 22:30–22:45/
    );
  });
});

describe('the reason goes by the last order, not by the plan alone', () => {
  const SALE = {
    blocks: '15-12 19:00-21:00 D800 40% · 15-12 21:00-00:00 HOLD 40%',
    because: { k: 'sell' } as Because,
    rows: Array.from({ length: 20 }, (_, i) => ({
      t: at(19) + i * Q,
      a: i < 8 ? 'D800' : 'HOLD',
      soc: Math.max(40, 58 - i * 2),
      p: 0.5,
      ...(i < 8 ? { tr: 1 } : {}),
    })),
  };

  it('a sale that begins with the next quarter: he follows the house', () => {
    const wait = { a: 'D800', m: 'D', sp: 0, why: 'W', soc: 60, lv: 1 };
    expect(first(draw({ ...SALE, order: wait }))).toBe(say('because.gives'));
    const sells = { a: 'D800', m: 'H', sp: -800, why: 'H', soc: 60, lv: 1 };
    const now = { ...GIVES, socketW: -800, batteryW: -830, p1W: -400 };
    expect(first(draw({ ...SALE, order: sells, now }))).toBe(
      say('because.sell')
    );
  });

  it.each([
    ['ontlaadgrens bereikt', 'paper.how_floor'],
    ['reserve bereikt (handelen)', 'trade.how_stop'],
  ])('asked for nothing (%s): the app knows why', (how, key) => {
    const s = draw({
      blocks: '15-12 19:00-21:00 D800 10% · 15-12 21:00-00:00 HOLD 10%',
      now: { ...IDLE, socPct: 14 },
      order: { a: 'D800', m: 'H', sp: 0, why: 'H', how, soc: 14, lv: 1 },
    });
    const why = text(fold(s, 'overview.why_title'));
    expect(why.toLowerCase()).toContain(say(key).toLowerCase());
    expect(why).not.toContain(say('notice.why_unknown'));
  });
});

describe('nothing old as if it is of now', () => {
  it('“Waarom anders?”: of when the look at the last command is', () => {
    const s = draw({
      blocks: '15-12 19:00-21:00 HOLD 60% · 15-12 21:00-00:00 HOLD 60%',
      now: { ...GIVES, socketW: 1100, batteryW: 1050, p1W: 1600 },
    });
    const iso = (ms: number): string => new Date(ms).toISOString();
    s.page.nowDevices = {
      bat: {
        name: 'S2400',
        command: {
          ...{ at: iso(at(18, 31)), readAt: iso(at(18, 32)) },
          ...{ answered: true, asked: true, differs: [], missing: [] },
        },
      },
    };
    s.page.tdNow(s.homey, s.page.lastShadow);
    const why = text(fold(s, 'overview.why_title'));
    // Somebody else can have changed it since: it stood there at 18:32.
    expect(why).toContain('nagekeken 18:32');
    expect(why).not.toMatch(/staat wel goed/);
    expect(why).toContain(say('notice.why_unknown'));
  });

  it('no contact: that nobody can say why he does this', () => {
    const s = draw({
      blocks: '15-12 19:00-21:00 SELF 40% · 15-12 21:00-00:00 HOLD 40%',
      now: {
        ...GIVES,
        batteryAway: { sinceMs: at(18, 58), old: true },
      },
      order: { a: 'SELF', m: 'D', sp: 0, why: 'H', soc: 60, lv: 1 },
      because: { k: 'house' },
    });
    expect(text(s.byId('ovNowCard'))).toContain(
      say('notice.gone', { when: '18:58' })
    );
    expect(first(s)).toBe(say('because.old'));
    expect(first(s)).toMatch(/geen nieuwe gegevens/);
  });

  it('the page gets no answer: no watt of then on the tab', () => {
    const then = {
      ...{ socPct: 61, socketW: -411, batteryW: -433, p1W: 2211 },
      ...{ houseW: 2622, pvAcW: 344, pvDcW: 155 },
    };
    const s = draw({
      blocks: '15-12 19:00-21:00 SELF 40% · 15-12 21:00-00:00 HOLD 40%',
      now: then,
    });
    const all = (): string => text(s.byId('tab-overview'));
    const watts = /2\.622|2\.211|\b(411|433|344|155|499)\b/;
    expect(all()).toMatch(watts);
    expect(text(s.byId('ovAllNow'))).toContain('2.622 W');
    // The last answer is of 17:20; it is 19:05.
    s.page.ovNow = { ...then, at: at(17, 20) };
    delete s.api['GET /ems/now'];
    s.page.refreshNow(s.homey);
    expect(all()).not.toMatch(watts);
    const lost = say('notice.lost', { when: '17:20' });
    expect(text(s.byId('ovAllNow'))).toContain(lost);
    // The battery alone away: what the grid does is of now. 0.7.2: the house
    // is the sum with the battery: only while its own plug still measures that.
    const away = (plugW: number | null): SettingsPage =>
      draw({
        blocks: '15-12 19:00-21:00 SELF 40% · 15-12 21:00-00:00 HOLD 40%',
        now: {
          ...then,
          batteryAway: { sinceMs: at(18, 58), old: false, plugW },
        },
      });
    const byPlug = text(away(-411).byId('ovAllNow'));
    expect(byPlug).toMatch(/2\.622 W[^]*\+2\.211 W/);
    expect(byPlug).not.toContain(say('notice.lost'));
    const blind = text(away(null).byId('ovAllNow'));
    expect(blind).toMatch(/Huis—geen contact[^]*\+2\.211 W/);
    expect(blind).not.toMatch(/2\.622|155/);
  });

  // It said "Het huis draait nu op: accu 98 %" under "Geen contact" (0.7.1).
  it('no contact: what the house runs on only by the plug of the battery', () => {
    const runs = (plugW: number | null, p1W: number | null): string => {
      const s = draw({
        blocks: '15-12 19:00-21:00 SELF 40% · 15-12 21:00-00:00 HOLD 40%',
        now: {
          ...{ socPct: 61, socketW: -800, batteryW: -800, p1W },
          ...{ houseW: 813, pvAcW: 0, pvDcW: 155 },
          batteryAway: { sinceMs: at(18, 58), old: false, plugW },
        },
      });
      return text(s.byId('ovRuns'));
    };
    const title = say('overview.mix_now');
    expect(runs(null, 13)).toBe(
      `${title}Niet te zeggen zonder contact met de accu. Uit het net: 13 W.`
    );
    expect(runs(null, -1240)).toBe(
      `${title}Niet te zeggen zonder contact met de accu. Naar het net: 1.240 W.`
    );
    expect(runs(null, null)).toBe(
      `${title}Niet te zeggen zonder contact met de accu.`
    );
    // Not the sun of its own panels either: that is of then.
    const plug = runs(-800, 13);
    expect(plug).toContain('accu 98 % · 800 W');
    expect(plug).toContain('zijn eigen stekker');
    expect(plug).not.toContain('Zon');
  });

  it('a reading of the meter: of when it is, when not of 00:00 or of now', () => {
    const s = openSettings({ nowMs: at(19, 5) });
    const rows = (start: object): string[][] =>
      (
        s.page.todayStands(s.homey, {
          importKwh: 3,
          exportKwh: 0,
          stands: { taken: { start: 100, end: 103, ...start }, back: null },
        }) as FakeEl[]
      )[1]!
        .querySelectorAll('tr')
        .map(r => r.children.map(c => text(c as FakeEl)));
    expect(rows({})[1]).toEqual([
      'Afgenomen',
      '100,000',
      '103,000',
      '3,000 kWh',
    ]);
    // The app was off around midnight, or began later.
    expect(rows({ at: at(22, 30, 14) / 1000 })[1]![1]).toBe(
      '100,000 (ma 14-12 22:30)'
    );
    expect(rows({ at: at(11, 15) / 1000 })[1]![1]).toBe('100,000 (11:15)');
    // The last one is of the last whole quarter; the meter silent since 14:00.
    expect(rows({ to: at(19) / 1000 })[1]![2]).toBe('103,000');
    expect(rows({ to: at(14) / 1000 })[1]![2]).toBe('103,000 (14:00)');
  });
});

describe('the kWh behind an amount', () => {
  const s = openSettings();
  const lines = (kwh: object, eur: number, part = 'shift'): string[] =>
    (s.page.kwhLines(s.homey, { part, eur }, kwh) as string[]).map(read);
  const SHIFT = {
    ...{ inKwh: 17.7291, inEur: 1.1449, outKwh: 23.98, outEur: 1.8297 },
    aheadEur: 0,
  };

  it('charged and supplied: the amount stands there once, and is right', () => {
    const [charged] = lines(SHIFT, -2.97);
    expect(charged!.match(/€ 1,14/g)).toHaveLength(1);
    const m = /^Geladen: ([\d,]+) kWh × € ([\d,]+) goedkoper/.exec(charged!)!;
    const num = (x: string): number => Number(x.replace(',', '.'));
    expect((num(m[1]!) * num(m[2]!)).toFixed(2)).toBe('1.14');
    // A thousand of them: never the amount in the middle of the sentence.
    for (let i = 1; i <= 1000; i++) {
      const inEur = i * 0.00731 + 0.004;
      const [x] = lines({ ...SHIFT, inEur }, -(inEur + 1.83));
      const y =
        /^Geladen: ([\d,]+) kWh × € ([\d,]+) goedkoper dan het daggemiddelde = € (\d+,\d\d)$/.exec(
          x!
        )!;
      expect(y, x).not.toBeNull();
      expect(Math.abs(num(y[1]!) * num(y[2]!) - num(y[3]!))).toBeLessThan(
        0.00505
      );
    }
    // By hand it is 0.115, so not € 0,11.
    expect(lines({ ...SHIFT, inKwh: 2.3, inEur: 0.1149 }, -1.94)[0]).toMatch(
      /^Geladen: 2,30? kWh × € 0,049\d* /
    );
  });

  it('below zero with the sign of every amount', () => {
    expect(
      lines({ lossKwh: -0.237, lossEur: -0.0748 }, -0.07, 'loss')[0]
    ).toMatch(/^−0,2\d* kWh × € 0,3\d*$/);
  });
});

describe('a thousand and more has its sign in a question too', () => {
  it('“Laad vannacht”: the power it charges with', () => {
    const s = openSettings({ nowMs: at(19, 5) });
    const preview = {
      ...{ date: '2026-12-16', from: '02:00', to: '07:00', w: 2400 },
      ...{ startSoc: 10, endSoc: 92, eur: 1.89, kwh: 7.1, prices: 'known' },
    };
    s.page.qk = { ...(s.page.qk as object), open: 'charge', preview };
    const panel = s.page.qkCharge(s.homey, { mode: 'live' }) as FakeEl;
    expect(text(panel)).toContain('met hooguit 2.400 W');
  });

  it('the powers of the maker beside those of now', () => {
    const s = openSettings();
    s.api['GET /plan/settings'] = () => ({
      defs: SETTING_DEFS,
      ...readPlanSettings({ chargeW: 1500, dischargeW: 1100 }),
      ...{ capStored: false, solarAdvice: null, cold: null },
      device: { minSocPct: 10, maxSocPct: 100 },
      ...batteryModelView(undefined, 7.2),
    });
    s.page.showTab(s.homey, 'settings');
    s.page.psModelPropose(s.homey, {
      ...{ name: 'S4800', chargeW: 4800, dischargeW: 2400 },
    });
    const card = text(s.byId('psModelProp'));
    expect(card).toMatch(/4\.800 W .*2\.400 W/);
    expect(card).toMatch(/laden 1\.500 W en ontladen 1\.100 W/);
  });
});
