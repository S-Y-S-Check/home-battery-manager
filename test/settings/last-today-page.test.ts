import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { APP_NAME } from '../../lib/app-name';
import type { Because } from '../../lib/ems/because';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
  typeIn,
} from './page-runner';

/**
 * 0.7.0, the last round on tab Vandaag: why the battery does this in one
 * sentence, the plan as a "would" while nobody carries it out, of when old
 * prices are, the last order next to "Waarom anders?", and the steps on Hulp
 * that the buttons of a fault lead to.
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
/** Tuesday 15-12-2026, local. */
const at = (h: number, m = 0, day = 15): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(19, 5);
const MIN = 60_000;
const Q = 15 * MIN;

interface Case {
  mode?: string;
  /** The block of now: "SELF 10%"; and what the plan says of it. */
  a?: string;
  because?: Because | null;
  last?: object;
  rows?: object[];
  status?: object;
  now?: object | null;
  faults?: object[];
  symbols?: object;
}
const GIVES = {
  at: NOW,
  socPct: 60,
  socketW: -400,
  batteryW: -420,
  p1W: 5,
  pvAcW: 0,
};
const IDLE = { ...GIVES, socketW: 30, batteryW: 0, p1W: 500 };
const CHARGES = { ...GIVES, socketW: 1100, batteryW: 1050, p1W: 1600 };
function draw(c: Case): SettingsPage {
  const mode = c.mode ?? 'live';
  const a = c.a ?? 'SELF 10%';
  const s = openSettings({ nowMs: NOW, nested: true });
  s.page.activeTab = 'overview';
  const now = c.now === undefined ? GIVES : c.now;
  s.page.ovNow = now;
  const status = {
    lastRunAt: NOW - 2 * MIN,
    lastOkAt: NOW - 2 * MIN,
    last: {
      a0: a.split(' ')[0],
      soc: 60,
      soc0: 60,
      res: 0,
      min: 10,
      max: 100,
      blocks: `15-12 19:00-21:00 ${a} · 15-12 21:00-00:00 HOLD 10%`,
      ...c.last,
    },
    reasons: ['Lang verhaal over het blok.', 'b'],
    because: [c.because ?? null, null],
    plan: { rows: c.rows ?? [] },
    steer: {
      mode,
      selfMode: 'self',
      noOtherEms: true,
      live: {
        active: mode === 'live',
        interlock: { ok: true, reasons: [], codes: [] },
      },
    },
    ...c.status,
  };
  s.api['GET /ems/shadow'] = () => ({
    mode,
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
    faults: c.faults ?? [],
    ...(c.symbols ? { symbols: c.symbols } : {}),
  });
  s.api['GET /ems/now'] = () => now;
  s.page.load(s.homey);
  return s;
}
const text = (x: FakeEl): string => read(x.textContent);
/** The first line of "Waarom doet hij dit?", and all that stands under it. */
function why(c: Case): { first: string; rest: string } {
  const fold = draw(c)
    .byId('ovNowCard')
    .querySelectorAll('details')
    .find(d => text(d.querySelector('summary')!) === say('day.why_title'))!;
  const lines = fold.children.filter(
    (x): x is FakeEl => typeof x !== 'string' && x.tag !== 'summary'
  );
  return { first: text(lines[0]!), rest: lines.slice(1).map(text).join(' ') };
}

describe('Waarom doet hij dit? begins with the reason', () => {
  const HOURS = { from: at(8, 0, 16), to: at(10, 0, 16), later: 0.41 };

  it('the reason of the plan, with its prices and hours', () => {
    const charge = why({
      a: 'G2400 90%',
      because: { k: 'cheap', p: 0.21, ...HOURS },
      now: CHARGES,
    });
    expect(charge.first).toBe(
      'Omdat stroom nu goedkoop is: in deze uren € 0,21 per kWh. De lading is vooral voor morgen 08:00–10:00, als stroom € 0,41 kost.'
    );
    // The longer text stays under it.
    expect(charge.rest).toContain('Lang verhaal over het blok.');
    const hold = why({
      a: 'HOLD 60%',
      because: { k: 'keep', p: 0.29, ...HOURS, g: 1 },
      now: IDLE,
    });
    expect(hold.first).toBe(
      'Omdat stroom straks duurder is. Hij bewaart zijn lading vooral voor morgen 08:00–10:00: dan kost stroom € 0,41, in deze uren € 0,29 (geschat).'
    );
    const midnight = why({
      a: 'HOLD 60%',
      because: { k: 'keep', p: 0.29, ...HOURS, from: at(0, 0, 16) },
      now: IDLE,
    });
    expect(midnight.first).toContain('voor morgen 00:00–10:00');
    for (const [k, x] of [
      ['tonight', {}],
      ['schedule', {}],
      ['low', {}],
      ['fill', { pct: 70 }],
    ] as const)
      expect(
        why({ a: 'G2400 90%', because: { k, ...x }, now: CHARGES }).first
      ).toBe(say(`because.${k}`, x));
    expect(
      why({ a: 'HOLD 60%', because: { k: 'reserve', pct: 57 }, now: IDLE })
        .first
    ).toBe(say('because.reserve', { pct: 57 }));
    // The battery holds something else by now: that is no reason then.
    expect(
      why({ a: 'HOLD 60%', because: { k: 'reserve', pct: 30 }, now: IDLE })
        .first
    ).toBe(say('because.unknown'));
  });

  it('self-consumption: what is measured says why', () => {
    const house: Because = { k: 'house' };
    expect(why({ because: house }).first).toBe(say('because.gives'));
    const sunny = { ...GIVES, socketW: 600, batteryW: 580, p1W: -5 };
    expect(why({ because: house, now: { ...sunny, pvAcW: 900 } }).first).toBe(
      say('because.sun')
    );
    // Charging, and nobody measures sun: then it does not say so.
    expect(why({ because: house, now: sunny }).first).toBe(
      say('because.unknown')
    );
    expect(why({ because: house, now: { ...IDLE, p1W: 5 } }).first).toBe(
      say('because.rest')
    );
  });

  it('empty: that it is, and when it charges again', () => {
    const empty = {
      because: { k: 'house' } as Because,
      now: { ...IDLE, socPct: 10 },
      last: { soc: 10, soc0: 10 },
    };
    const row = (t: number, a: string, soc: number) => ({ t, a, soc, p: 0.3 });
    const said = (...rows: object[]): string => why({ ...empty, rows }).first;
    const head = say('because.empty', { pct: 10 });
    expect(said()).toBe(head);
    expect(said(row(at(19), 'SELF', 10), row(at(2, 0, 16), 'G2400', 18))).toBe(
      `${head} ${say('because.empty_grid', { at: 'morgen 02:00' })}`
    );
    // The sun: from when the drawing has it (10:00), not from the quarter in
    // which it is 1 % over its limit (10:30).
    const socs = [10, 10, 10.4, 10.9, 12, 14, 17, 21];
    const morning = socs.map((soc, i) =>
      row(at(9, 30, 16) + i * Q, 'SELF', soc)
    );
    expect(said(row(at(19), 'SELF', 10), ...morning)).toBe(
      `${head} ${say('because.empty_sun', { at: 'morgen 10:00' })}`
    );
    // A bit that hardly fills it is not told as charging.
    expect(said(row(at(19), 'SELF', 10), ...morning.slice(0, 5))).toBe(head);
  });

  it('empty: a charge that still runs down in the plan is no sun', () => {
    const said = why({
      because: { k: 'house' },
      now: { ...IDLE, socPct: 10 },
      last: { soc: 13, soc0: 13 },
      rows: [13, 12.5, 12, 11.4, 10].map((soc, i) => ({
        t: at(19) + i * Q,
        a: 'SELF',
        soc,
        p: 0.3,
      })),
    }).first;
    expect(said).toBe(say('because.empty', { pct: 10 }));
  });

  it('the reason of another kind of block is not told', () => {
    for (const k of ['house', 'cheap', 'sell'] as const)
      expect(
        why({ a: 'HOLD 60%', because: { k, p: 0.3 }, now: IDLE }).first,
        k
      ).toBe(say('because.unknown'));
  });

  it('full, or nearly, while the plan charges: not the price', () => {
    const cheap: Because = { k: 'cheap', p: 0.21, ...HOURS };
    const full = (socPct: number): string =>
      why({
        a: 'G2400 100%',
        because: cheap,
        now: { ...IDLE, socPct },
        last: { soc: socPct },
      }).first;
    expect(full(100)).toBe(
      'Omdat hij vol is en stroom straks duurder is. Hij bewaart de lading vooral voor morgen 08:00–10:00, als stroom € 0,41 kost; tot die tijd gebruikt je huis stroom uit het net.'
    );
    expect(full(95)).toBe(say('because.near_full'));
  });

  it('not known, or not the app: it says so', () => {
    expect(why({ a: 'G2400 90%', now: CHARGES }).first).toBe(
      say('because.unknown')
    );
    const none = why({
      a: 'G2400 90%',
      now: CHARGES,
      status: { reasons: [], because: [] },
    });
    expect(none.first).toBe(say('because.none'));
    const shadow = why({ mode: 'shadow', because: { k: 'house' } });
    expect(shadow.first).toBe(say('because.not_us'));
    expect(shadow.first + shadow.rest).not.toContain('Omdat');
    expect(why({ mode: 'off' }).first).toBe(say('because.off'));
  });

  // 0.7.6 (M198): on 01-01-2027 it said "Stroom is nu duur." with a battery
  // that stood still, and right under it that supplying pays too little.
  it('dear and yet it holds: the line of the price says why', () => {
    const dear = (step: number, c: Partial<Case>): string => {
      const s = draw({
        a: 'HOLD 60%',
        now: IDLE,
        symbols: { price: { step } },
        ...c,
      });
      return text(s.byId('ovNowCard').querySelector('.bt-price')!);
    };
    const back: Because = { k: 'little', p: 0.23, back: 0.25 };
    expect(dear(4, { because: back })).toBe(
      'Stroom is nu duur, maar weer bijladen kost meer.'
    );
    expect(dear(5, { because: { k: 'keep', p: 0.29, ...HOURS } })).toBe(
      'Stroom is nu heel duur, maar straks nog duurder.'
    );
    for (const k of ['little', 'same'] as const)
      expect(dear(4, { because: { k, p: 0.23 } }), k).toBe(
        'Stroom is nu duur, maar leveren loont nu niet.'
      );
    // Not dear, another reason, it supplies, or the app does not steer: as it was.
    expect(dear(3, { because: back })).toBe('Stroom is nu gemiddeld.');
    expect(dear(4, { because: { k: 'reserve', pct: 60 } })).toBe(
      'Stroom is nu duur.'
    );
    expect(dear(4, { a: 'SELF 10%', now: GIVES })).toBe('Stroom is nu duur.');
    expect(dear(4, { because: back, mode: 'shadow' })).toBe(
      'Stroom is nu duur.'
    );
    expect(why({ a: 'HOLD 60%', because: back, now: IDLE }).first).toBe(
      'Omdat leveren nu niets oplevert: stroom kost in deze uren € 0,23 per kWh. Wat hij nu levert, moet hij straks weer bijladen, en dat kost met het verlies erbij € 0,25 per kWh.'
    );
  });

  it('every reason the app can give has its words, in both languages', () => {
    const s = openSettings();
    for (const k of [
      'cheap',
      'cheap_for',
      'free',
      'fill',
      'low',
      'tonight',
      'schedule',
      'top',
      'full',
      'full_for',
      'keep',
      'same',
      'little',
      'little_back',
      'reserve',
      'sell',
      'empty',
      'gives',
      'sun',
      'rest',
      'near_full',
      'limit',
    ])
      expect(nl(`settings.because.${k}`), k).toMatch(/^Omdat .*\.$/);
    expect(s.page.activeTab).toBeDefined();
  });
});

describe('nobody carries the plan out', () => {
  const rows = Array.from({ length: 20 }, (_, i) => ({
    t: at(19) + i * Q,
    a: 'SELF',
    soc: Math.max(10, 24 - i * 3.4),
    p: 0.3,
  }));
  const GONE = {
    ...GIVES,
    batteryAway: { old: false, sinceMs: at(14, 5), chargesW: null },
  };
  const line = (s: SettingsPage): FakeEl => s.byId('tdSentence');

  it('no contact: "Volgens het plan zou hij …", not bold', () => {
    const s = draw({ now: GONE, rows });
    expect(text(line(s))).toBe(
      'Volgens het plan zou hij leveren aan het huis tot ± 20:15, dan is hij leeg (10 %), daarna bewaren tot 24:00.'
    );
    expect(line(s).className).toBe('td-would');
    expect(text(s.byId('shadow'))).not.toContain('De accu levert');
  });

  it('no new plan: the same, without what is over already', () => {
    const s = draw({
      status: { lastError: 'x', errorCode: null, lastOkAt: at(18) },
      last: {
        a0: 'G2400',
        blocks:
          '15-12 17:00-19:00 G2400 90% · 15-12 19:00-21:00 HOLD 90% · 15-12 21:00-00:00 SELF 40%',
      },
    });
    expect(text(line(s))).toBe(
      'Volgens het plan zou hij bewaren tot 21:00, daarna leveren aan het huis tot 24:00.'
    );
    const over = draw({
      status: { lastError: 'x', lastOkAt: at(17) },
      last: { blocks: '15-12 17:00-19:00 G2400 90%' },
    });
    expect(() => line(over)).toThrow();
  });

  it('Schaduw, Uit, or Live that waits: “zou”, and not bold', () => {
    const said =
      'Volgens het plan zou hij leveren aan het huis tot ± 20:15, dan is hij leeg (10 %), daarna bewaren tot 24:00.';
    for (const mode of ['shadow', 'off']) {
      const s = draw({ mode, rows, now: CHARGES });
      expect(text(line(s)), mode).toBe(said);
      expect(line(s).className, mode).toBe('td-would');
      expect(text(s.byId('shadow')), mode).not.toContain('De accu levert');
    }
    const lock = {
      mode: 'live',
      live: {
        active: false,
        interlock: { ok: false, reasons: ['een schakelaar staat aan'] },
      },
    };
    expect(
      text(line(draw({ rows, now: CHARGES, status: { steer: lock } })))
    ).toBe(said);
  });

  it('something else than planned: the sign of the plan stands before it', () => {
    const sign = (c: Case, cls: string): string[] =>
      draw(c)
        .byId('ovNowCard')
        .querySelector(cls)!
        .querySelectorAll('path')
        .map(x => x.attrs.d!);
    const of = (kind: string): string[] =>
      (draw({}).page.dsSymbol('act', kind) as FakeEl)
        .querySelectorAll('path')
        .map(x => x.attrs.d!);
    expect(of('self')).not.toEqual(of('charge'));
    // It charges, while the plan supplies the house; and the other way round.
    expect(sign({ now: CHARGES }, '.nw-line')).toEqual(of('self'));
    expect(sign({ a: 'G2400 90%' }, '.nw-line')).toEqual(of('charge'));
    expect(sign({ a: 'HOLD 60%', now: CHARGES }, '.nw-line')).toEqual(
      of('hold')
    );
    // 0.7.2: the battery that is drawn above it has that of the battery
    // itself, in its head; the heading beside it needs none.
    const top = draw({ now: CHARGES }).byId('ovNowCard');
    expect(top.querySelector('.bt')!.classList.contains('bt-charge')).toBe(
      true
    );
    expect(sign({ now: CHARGES }, '.ux1-now-head')).toEqual([]);
  });

  it('while the app steers it is told as before', () => {
    const s = draw({ rows, now: CHARGES });
    expect(line(s).className).toBe('ds-sentence');
    expect(text(line(s))).toMatch(/^De accu levert aan het huis tot ± 20:15/);
  });

  it('of when the charge is, not how many minutes old', () => {
    const of = (safe: string, now: object | null = GONE): string =>
      text(draw({ now, last: { safe, blocks: '' } }).byId('tdSafe'));
    expect(of('SoC 300 min oud')).toContain('(laadstand van 14:05)');
    expect(of('SoC 60 min oud', null)).toContain('(laadstand van 18:03)');
    expect(of('horizon 3 < 8; SoC onbekend')).toContain(
      '(te weinig prijzen bekend; laadstand onbekend)'
    );
    expect(of('iets nieuws')).toContain('(iets nieuws)');
  });
});

describe('no new prices', () => {
  const Q96 = Array.from({ length: 96 }, () => 0.349);
  const PRICES = {
    intervalMin: 15,
    formula: null,
    now: { price: 0.349, rank: 76, of: 96 },
    days: [
      {
        date: '2026-12-15',
        n: 96,
        avg: 0.349,
        min: 0.3,
        minAt: '02:00',
        max: 0.4,
        maxAt: '19:00',
        start: at(0),
        q: Q96,
      },
    ],
  };
  it('every old price has its hour; with new ones there is none', () => {
    const STAMP = 'rijzen van 18:00';
    const old = draw({
      status: {
        prices: PRICES,
        lastOkAt: at(18),
        lastError: 'energy: 0 days',
        errorCode: 'no_prices',
      },
      faults: [{ code: 'prices', bad: false, sinceMs: at(18), text: null }],
    });
    expect(text(old.byId('overviewMore').querySelector('.ds-today')!)).toMatch(
      /€ 0,349.*prijzen van 18:00/
    );
    expect(text(old.byId('tdShape'))).toContain(`P${STAMP}.`);
    old.page.renderPrices(old.homey, old.page.lastShadow.status, null);
    expect(text(old.byId('prices'))).toContain(`p${STAMP}`);
    const fresh = draw({ status: { prices: PRICES } });
    expect(
      text(fresh.byId('overviewMore')) + text(fresh.byId('tdShape'))
    ).not.toContain(STAMP);
  });
});

describe('Waarom anders? knows the last command', () => {
  const order = (c: object) => ({
    'bat-1': {
      name: 'S2400',
      updatedAt: new Date(NOW).toISOString(),
      command: {
        at: new Date(at(18, 58)).toISOString(),
        answered: true,
        asked: true,
        readAt: new Date(at(19, 1)).toISOString(),
        differs: [],
        missing: [],
        ...c,
      },
    },
  });
  function lines(c: object | null, over: Case = {}): FakeEl {
    const s = openSettings({ nowMs: NOW });
    void s;
    const o = draw({ a: 'HOLD 60%', now: CHARGES, ...over });
    o.page.nowDevices = c === null ? null : order(c);
    o.page.tdNow(o.homey, o.page.lastShadow);
    return o
      .byId('ovNowCard')
      .querySelectorAll('details')
      .find(
        d => text(d.querySelector('summary')!) === say('overview.why_title')
      )!;
  }
  const power = (asked: number, found: number) => ({
    what: 'power',
    register: '3003',
    asked,
    found,
  });
  const UNKNOWN = say('notice.why_unknown');

  it('another power that way: in plain words, and then it is known why', () => {
    const d = lines({ differs: [power(0, 1200)] });
    expect(text(d)).toMatch(
      /De opdracht van de app was: geen vermogen\. In de accu staat: laden met 1.200 W \(nagekeken 19:01\)\./
    );
    expect(text(d)).not.toContain(UNKNOWN);
    const b = d.querySelector('button')!;
    expect(b.textContent).toBe(nl('settings.tell.go_command'));
    expect(b.attrs['data-go']).toBe('system');
  });

  it('a difference that does not explain it: said, and still not known why', () => {
    const d = lines({ differs: [power(0, -800)] });
    expect(text(d)).toContain('ontladen met 800 W');
    expect(text(d)).toContain(UNKNOWN);
  });

  it('first the answer, then what the app does, and the plan last', () => {
    const parts = (d: FakeEl): string[] =>
      d.children
        .filter((x): x is FakeEl => typeof x !== 'string')
        .filter(x => x.tag !== 'summary')
        .map(x => (x.tag === 'button' ? 'BUTTON' : text(x)));
    const plan = /^De app zou bewaren\. Lang verhaal over het blok\.$/;
    // Nothing explains it.
    const none = parts(lines({}));
    expect(none[0]).toBe(UNKNOWN);
    expect(none.at(-1)).toMatch(plan);
    expect(none.indexOf('BUTTON')).toBe(none.length - 2);
    // What the battery holds explains it.
    const known = parts(lines({ differs: [power(0, 1200)] }));
    expect(known[0]).toMatch(/^De opdracht van de app was: geen vermogen/);
    expect(known.at(-1)).toMatch(plan);
    // The guard does.
    const guard = parts(
      lines(null, {
        status: {
          steer: {
            mode: 'live',
            live: {
              active: true,
              interlock: { ok: true, reasons: [], codes: [] },
              guard: { problems: ['de accu volgt niet'], warnings: [] },
            },
          },
        },
      })
    );
    expect(guard[0]).toBe('De accu volgt niet.');
    expect(guard.at(-1)).toMatch(plan);
    // In Schaduw: who steers, then what the plan would do.
    const shadow = parts(lines(null, { mode: 'shadow' }));
    expect(shadow[0]).toBe(say('overview.why_shadow'));
    expect(shadow.some(x => plan.test(x))).toBe(true);
  });

  it('Sunpura AI on: what to do; the codes are only counted', () => {
    const d = lines({
      differs: [
        { what: 'ai', register: '3022', asked: '0', found: '1' },
        { what: 'register', register: '3020', asked: '1', found: '0' },
        { what: 'charge_to', register: '3003', asked: 100, found: 90 },
      ],
    });
    expect(text(d)).toContain(
      'Sunpura AI staat in de accu aan, maar de app zette die uit (nagekeken 19:01).'
    );
    expect(text(d)).toContain(say('tell.cmd_ai'));
    expect(text(d)).toContain(say('tell.cmd_more', { n: 2 }));
    expect(text(d)).not.toContain('3020');
    expect(text(d)).not.toContain(UNKNOWN);
  });

  it('as asked, not read, or nothing kept: no reason that is not there', () => {
    const same = lines({});
    expect(text(same)).toContain(
      say('tell.cmd_same', { time: '18:58', read: '19:01' })
    );
    expect(text(same)).toContain(UNKNOWN);
    const unread = lines({ readAt: null });
    expect(text(unread)).toContain(UNKNOWN);
    expect(text(unread)).not.toContain('nagekeken');
    const none = lines(null);
    expect(text(none)).toContain(UNKNOWN);
    expect(none.querySelector('[data-go="system"]')).toBeNull();
    // In Schaduw the app gave no order.
    const shadow = lines({ differs: [power(0, 1200)] }, { mode: 'shadow' });
    expect(text(shadow)).not.toContain('nagekeken');
  });
});

describe('Hulp: Er gaat iets mis', () => {
  it('six cases with short steps; the search finds them', () => {
    const s = openSettings({ nowMs: NOW });
    // As Homey has the texts in the window, for the search.
    s.page.i18nStrings = JSON.parse(readFileSync('locales/nl.json', 'utf8'));
    s.page.showTab(s.homey, 'help');
    const card = s.byId('help-trouble');
    for (const [c, n] of [
      ['link', 4],
      ['plan', 4],
      ['price', 2],
      ['other', 4],
      ['report', 4],
      ['restart', 4],
    ] as const) {
      const part = s.byId(`help-trouble-${c}`);
      expect(card.contains(part)).toBe(true);
      expect(part.querySelectorAll('li').map(text)).toEqual(
        Array.from({ length: n }, (_, i) => say(`help.trouble_${c}_${i + 1}`))
      );
    }
    expect(text(s.byId('help-trouble-restart'))).toContain('my.homey.app');
    expect(text(s.byId('help-trouble-restart'))).toContain('Op je telefoon');
    for (const [q, title] of [
      ['app opnieuw starten', 'restart_t'],
      ['app opnieuw opstarten', 'restart_t'],
      ['geen contact', 'link_t'],
      ['geen plan', 'plan_t'],
      ['diagnostisch rapport', 'report_t'],
      ['fout melden', 'report_t'],
      ['er gaat iets mis', 'title'],
    ] as const) {
      typeIn(s.byId('fiText'), q);
      s.timeouts();
      expect(text(s.byId('fiHits').querySelector('button')!), q).toContain(
        say(`help.trouble_${title}`)
      );
    }
  });

  it('restarting: the way there, with the word on the button of Homey', () => {
    // Looked up at my.homey.app, 25-12-2026.
    for (const [lang, word, phone, web] of [
      ['nl', '“Opnieuw opstarten”', 'Meer, Apps', 'Instellingen, Apps'],
      ['en', '“Restart”', 'More, Apps', 'Settings, Apps'],
    ] as const) {
      const { help } = (
        JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
          settings: Record<string, Record<string, string>>;
        }
      ).settings;
      for (const [k, where] of [
        ['trouble_restart_1', phone],
        ['trouble_restart_2', web],
      ] as const) {
        expect(help![k]).toContain(word);
        expect(help![k]).toContain(`${where}, ${APP_NAME[lang]}`);
      }
    }
  });

  it('each fault leads to its own case', () => {
    const leads = (c: Case): string => {
      const s = draw(c);
      const b = s.byId('ovStartCard').querySelector('.ux1-att button')!;
      const went: unknown[] = [];
      Object.assign(s.page, { ovJump: (x: unknown) => went.push(x) });
      b.click();
      expect(s.page.activeTab).toBe('help');
      return String(went[0]);
    };
    const gone = { old: false, sinceMs: at(14, 5), chargesW: null };
    expect(leads({ now: { ...GIVES, batteryAway: gone } })).toBe(
      'help-trouble-link'
    );
    const fault = (code: string) => [
      { code, bad: true, sinceMs: at(18), text: null },
    ];
    expect(leads({ status: { lastError: 'x' }, faults: fault('plan') })).toBe(
      'help-trouble-plan'
    );
    expect(
      leads({
        status: { lastError: 'x', errorCode: 'no_prices' },
        faults: fault('prices'),
      })
    ).toBe('help-trouble-price');
  });
});

describe('one thing, one name', () => {
  const TERM = say('today_more.self_term');
  const badges = (x: FakeEl): string[] =>
    x.querySelectorAll('.act-self').map(text);

  it('the green label says what the battery does, the term once behind it', () => {
    const s = draw({
      a: 'SELF 40%',
      now: CHARGES,
      last: {
        blocks:
          '15-12 19:00-21:00 SELF 40% · 15-12 21:00-23:00 HOLD 40% · 15-12 23:00-00:00 SELF 30%',
      },
    });
    const list = s.byId('shadow').querySelector('.ds-blocks')!;
    expect(badges(list)).toEqual([
      'Levert aan het huis',
      'Levert aan het huis',
    ]);
    // The first time on the sheet: the other name, small, behind it.
    const lines = list.querySelectorAll('.ds-bline').map(text);
    expect(lines[0]).toMatch(/^Levert aan het huis zelfconsumptie19:00/);
    expect(lines.join(' ').split(TERM)).toHaveLength(2);
    expect(list.querySelector('.act-term')!.tag).toBe('small');
    // The same words as the line above it.
    expect(badges(s.byId('ovNowCard'))[0]).toBe('Levert aan het huis');
    expect(text(s.byId('tab-overview'))).not.toMatch(/Zelfconsumptie\d/);
  });

  it('a whole block of charging with the own sun does not deliver', () => {
    const rows = Array.from({ length: 20 }, (_, i) => ({
      t: at(19) + i * Q,
      a: 'SELF',
      soc: i < 8 ? 61 + i : 68 - (i - 7),
      p: 0.3,
    }));
    const s = draw({
      a: 'SELF 68%',
      rows,
      last: {
        blocks: '15-12 19:00-21:00 SELF 68% · 15-12 21:00-00:00 SELF 56%',
      },
    });
    const list = s.byId('shadow').querySelector('.ds-blocks')!;
    expect(badges(list)).toEqual([
      'Laadt met eigen zon',
      'Levert aan het huis',
    ]);
    // Said once: not again behind its charge.
    expect(text(list).match(/eigen zon/g)).toHaveLength(1);
  });

  it('"(NOM)" is a word to search with, not one to read', () => {
    const why =
      'De accu levert wat het huis vraagt (NOM): naar verwachting ± 2,4 kWh.';
    for (const now of [GIVES, CHARGES]) {
      const s = draw({ now, status: { reasons: [why, 'b'] } });
      const all = text(s.byId('tab-overview'));
      expect(all).toContain('levert wat het huis vraagt: naar verwachting');
      expect(all).not.toContain('NOM');
    }
    const same = nl('settings.find.same.self');
    expect(same).toMatch(/^nom,.* = .*nul op de meter/);
  });

  it('Live again: the same words at the button and in the line below', () => {
    expect(nl('settings.quick.st_live')).toBe('Laat de app weer sturen (Live)');
    expect(nl('settings.notice.again')).toBe(nl('settings.quick.st_live'));
  });
});

describe('charging with the own sun is not charging from the grid', () => {
  // Holding from 11:00 to 15:00 tomorrow: 90 W of sun, 75 to 79 %.
  const rows = Array.from({ length: 116 }, (_, i) => {
    const h = 19 + i / 4 - 24;
    const sun = h >= 11 && h < 15;
    return {
      t: at(19) + i * Q,
      a: h >= 11 ? 'HOLD' : 'SELF',
      soc: h < 11 ? 75 : Math.min(79, 75 + (h - 11 + 0.25) * 1),
      p: 0.34,
      rw: 0,
      dw: sun ? 90 : 0,
    };
  });
  const world = (): SettingsPage =>
    draw({
      rows,
      last: {
        soc: 75,
        blocks:
          '15-12 19:00-00:00 SELF 75% · 16-12 00:00-11:00 SELF 75% · 16-12 11:00-00:00 HOLD 79%',
      },
      status: { prices: null },
    });

  it('the drawing, its legend, the list and the words say the same', () => {
    const s = world();
    const list = s.byId('shadow').querySelectorAll('.ds-bline').map(text);
    expect(list[0]).not.toContain('eigen zon');
    expect(list[1]).not.toContain('eigen zon');
    expect(list[2]).toContain('naar 79 %, laadt met eigen zon 11:00–15:00');
    // Of today there is none.
    const band = (kind: string) =>
      s
        .byId('tdShape')
        .querySelectorAll('rect')
        .filter(x => String(x.attrs.class) === `td-f td-${kind}`);
    const named = (): string[] =>
      s
        .byId('tdShape')
        .querySelectorAll('text')
        .map(x => text(x));
    const legend = (): string =>
      text(s.byId('tdShape').querySelector('.td-legend')!);
    expect(band('sun')).toHaveLength(0);
    expect(named()).not.toContain(say('day.short_sun'));
    // Not a colour of today, but told of tomorrow in the last line.
    expect(legend()).not.toMatch(/eigen zon(?!.*Morgen)/);
    // Tomorrow, and both days from now on.
    for (const k of [1, 2]) {
      s.byId('planDays').querySelectorAll('button')[k]!.click();
      expect(band('sun')).toHaveLength(1);
      // Its stripes are those of this drawing.
      expect(band('sun')[0]!.attrs.fill).toBe('url(#tdSun)');
      expect(legend()).toContain(say('day.name_sun'));
      expect(band('in')).toHaveLength(0);
    }
    s.byId('planDays').querySelectorAll('button')[1]!.click();
    expect(named()).toContain(say('day.short_sun'));
    expect(text(s.byId('tdStory'))).toMatch(
      /11:00–15:00 laadt met eigen zon, naar 79 %/
    );
  });

  it('a block that takes sun from begin to end says so without the times', () => {
    const s = draw({
      a: 'HOLD 80%',
      rows: Array.from({ length: 8 }, (_, i) => ({
        t: at(19) + i * Q,
        a: 'HOLD',
        soc: 61 + i * 2,
        p: 0.3,
      })),
    });
    expect(text(s.byId('shadow').querySelector('.ds-bline')!)).toMatch(
      /naar 80 %, laadt met eigen zon$/
    );
  });
});
