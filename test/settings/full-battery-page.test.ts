import { describe, expect, it } from 'vitest';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.9 (owner, 23-12: a blue band "Laden uit het net" for eight hours at
 * 100 %): a quarter in which the plan charges a full battery carries `f`
 * (lib/ems/plan-show.ts) and its block ends in " f". The page shows both as
 * "Vol", grey as holding, everywhere it names an action. The action itself
 * (`a`, `a0`) stays G2400.
 */

const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const Q = 900_000;
// Wednesday 23-12-2026 (the tests run in Amsterdam).
const at = (h: number, m = 0, day = 23): number =>
  new Date(2026, 11, day, h, m).getTime();

/** Charging until 00:15, then full until 08:00, then the house. */
function status(from: number, over: Record<string, unknown> = {}) {
  const rows = [];
  for (let t = from; t < at(0, 0, 25); t += Q) {
    const full = t >= at(0, 15, 24) && t < at(8, 0, 24);
    const charge = t < at(0, 15, 24);
    rows.push({
      t,
      a: charge || full ? 'G2400' : 'SELF',
      soc: charge ? 99.5 : full ? 100 : 80,
      p: 0.2,
      rw: 0,
      dw: 0,
      ...(full ? { f: 1 } : {}),
    });
  }
  const blocks = [
    ...(from < at(0, 0, 24) ? ['23-12 21:30-00:00 G2400 99%'] : []),
    ...(from < at(0, 15, 24) ? ['24-12 00:00-00:15 G2400 100%'] : []),
    '24-12 00:15-08:00 G2400 100% f',
    '24-12 08:00-00:00 SELF 80%',
  ];
  return {
    lastRunAt: from + 60_000,
    last: {
      a0: 'G2400',
      x0: 2400,
      soc: 99,
      soc0: 99.5,
      min: 10,
      max: 100,
      blocks: blocks.join(' · '),
    },
    reasons: blocks.map(b =>
      / f$/.test(b)
        ? 'vol: het huis gebruikt stroom uit het net (gem. € 0,16)'
        : 'laden'
    ),
    steer: { mode: 'shadow', selfMode: 'device' },
    plan: { rows },
    prices: null,
    ...over,
  };
}
const open = (now: number, st: unknown): SettingsPage => {
  const s = openSettings({ nowMs: now });
  s.page.lastShadow = { mode: 'shadow', status: st };
  return s;
};
const R = (st: unknown) => ({ mode: 'shadow', status: st });

describe('“Vol” on the page', () => {
  it('the list of blocks: its own word, and the why once', () => {
    const now = at(23, 0);
    const st = status(at(21, 30));
    const s = open(now, st);
    const box = s.page.dsBlocks(s.homey, st, now, 'plan') as FakeEl;
    const lines = box
      .querySelectorAll('.ds-bline')
      .map(x => read(x.textContent));
    expect(lines).toEqual([
      `${nl('settings.shadow.act_charge')}21:30–24:00 · naar 99 %`,
      `${nl('settings.shadow.act_charge')}00:00–00:15 · naar 100 %`,
      `${nl('settings.shadow.act_full')}00:15–08:00 · naar 100 %`,
      // The first green one with its other name behind it (0.7.0).
      `${nl('settings.shadow.act_self')} ${nl('settings.today_more.self_term')}08:00–24:00 · naar 80 %`,
    ]);
    expect(box.querySelectorAll('.act-full')).toHaveLength(1);
    const text = read(box.textContent);
    expect(text).toContain(
      'Vol: het huis gebruikt stroom uit het net (gem. € 0,16)'
    );
    expect(text.match(/het huis gebruikt stroom uit het net/g)).toHaveLength(1);
    expect(text).not.toMatch(/2\.400 W.*Vol.*2\.400 W/);
  });

  it('the sentence: now charging, then full; and full now', () => {
    let st = status(at(21, 30));
    let s = open(at(23, 0), st);
    expect(read(s.page.dsSentence(s.homey, st, at(23, 0)))).toBe(
      'De accu laadt uit het net tot morgen 00:15; daarna is hij vol en gebruikt het huis stroom uit het net tot morgen 08:00.'
    );
    st = status(at(0, 30, 24));
    s = open(at(0, 35, 24), st);
    expect(read(s.page.dsSentence(s.homey, st, at(0, 35, 24)))).toBe(
      'De accu is vol: het huis gebruikt stroom uit het net tot 08:00; daarna levert hij aan het huis tot 24:00.'
    );
  });

  /** The day of the battery as tab Vandaag draws it (settings/today.js). */
  const drawn = (now: number, st: ReturnType<typeof status>): FakeEl => {
    const s = open(now, st);
    const box = s.page.document.createElement('div') as FakeEl;
    s.page.tdShape(s.homey, R(st), box, 343);
    return box;
  };
  const kinds = (box: FakeEl): string[] =>
    box
      .querySelectorAll('rect')
      .map(x => x.getAttribute('class') ?? '')
      .filter(x => /^td-f /.test(x));

  it('the band of the day is grey there, with "vol" in it, in the legend and on a tap', () => {
    const box = drawn(at(1, 5, 24), status(at(1, 0, 24)));
    expect(kinds(box)[0]).toBe('td-f td-keep td-not');
    expect(kinds(box).join()).not.toContain('td-in');
    const words = box.querySelectorAll('text').map(x => x.textContent);
    expect(words).toContain(nl('settings.day.name_full'));
    expect(read(box.querySelector('.td-legend')!.textContent)).toContain('vol');
    // data-full is the mark of what Eenvoudig leaves out (settings/shell.js):
    // the chart carried it, and was gone there with a full battery.
    const svg = box.querySelector('svg')!;
    expect(svg.getAttribute('data-full')).toBeFalsy();
    for (const f of svg.listeners.keydown!)
      f({ key: 'ArrowRight', preventDefault() {} } as never);
    expect(read(box.querySelector('.td-say')!.textContent)).toMatch(
      /de accu (zou vol zijn|is vol) \(100 %\)/
    );
  });

  it('no full quarter: not in the legend either', () => {
    const box = drawn(
      at(9, 5, 24),
      status(at(9, 0, 24), {
        last: {
          a0: 'SELF',
          soc: 80,
          soc0: 80,
          min: 10,
          blocks: '24-12 09:00-00:00 SELF 80%',
        },
        plan: {
          rows: Array.from({ length: 60 }, (_, i) => ({
            t: at(9, 0, 24) + i * 900_000,
            a: 'SELF',
            soc: 79 - i,
            p: 0.3,
          })),
        },
      })
    );
    expect(kinds(box)).toEqual(['td-f td-out td-not']);
    expect(read(box.querySelector('.td-legend')!.textContent)).not.toContain(
      'vol'
    );
  });
});

describe('"Nu" with a full battery', () => {
  const LIVE = {
    socketW: 33,
    batteryW: 2,
    p1W: 480,
    pvAcW: 0,
    pvDcW: null,
    socPct: 100,
  };
  const now = at(1, 5, 24);
  const say = (
    st: ReturnType<typeof status>,
    live: Record<string, unknown> = LIVE
  ): { text: string; same: boolean } => {
    const s = open(now, st);
    const box = s.page.nowCompare(
      s.homey,
      R(st),
      { at: now, ...live },
      null
    ) as FakeEl;
    return {
      text: read(box.textContent),
      same: box.querySelector('.nw-same') !== null,
    };
  };

  it('standing still at 100 % is what the plan means: gelijk', () => {
    const x = say(status(at(1, 0, 24)));
    expect(x.same).toBe(true);
    expect(x.text).toContain(
      'App zou: vol blijven tot 08:00, daarna leveren aan het huis'
    );
  });

  it('also when it got full within the quarter, before the next plan', () => {
    const st = status(at(1, 0, 24));
    st.plan.rows.forEach(r => delete (r as { f?: number }).f);
    st.last.blocks = st.last.blocks.replace(/ f\b/, '');
    expect(say(st).same).toBe(true);
    // Not full yet and standing still: that is something else.
    expect(say(st, { ...LIVE, socPct: 60 }).same).toBe(false);
  });

  it('a full battery that delivers does something else', () => {
    expect(
      say(status(at(1, 0, 24)), {
        ...LIVE,
        socketW: -400,
        batteryW: -420,
        p1W: 5,
      }).same
    ).toBe(false);
  });

  it('the label of now', () => {
    const st = status(at(1, 0, 24));
    const s = open(now, st);
    expect(s.page.dsFullNow(st)).toBe(true);
    const part = s.page.nowPlanPart(
      s.homey,
      R(st),
      { at: now, ...LIVE },
      st.last,
      100,
      {}
    ) as FakeEl;
    expect(part.querySelector('.act-full')!.textContent).toBe('Vol');
    expect(part.querySelector('.act-charge')).toBeNull();
  });
});

describe('RP5: a charge at a price below zero', () => {
  const trade = (price: number, lossCt: number) => ({
    trade: {
      charge: { from: at(1, 0, 24), to: at(3, 0, 24), price },
      use: { from: at(17, 0, 24), to: at(20, 0, 24), price: 0.28 },
      lossCt,
      cheapest: true,
    },
    hold: null,
  });
  const words = (notes: unknown): string => {
    const now = at(1, 5, 24);
    const st = status(at(1, 0, 24), { planNotes: notes });
    const s = open(now, st);
    const box = s.page.document.createElement('div') as FakeEl;
    s.page.tdShape(s.homey, R(st), box, 343);
    return box
      .querySelectorAll('text')
      .map(x => read(x.textContent))
      .join(' | ');
  };
  it('names only what is left of it, no "− -0,8 ct verlies"', () => {
    const w = words(trade(-0.04, -0.83));
    expect(w).toContain('= 32,8 ct per kWh');
    expect(w).not.toContain('verlies');
    expect(w).not.toMatch(/[−-] ?[−-]/);
  });
  it('with a loss as before', () => {
    expect(words(trade(0.1, 2.08))).toContain(
      '18,0 ct verschil − 2,1 ct verlies = 15,9 ct per kWh'
    );
  });
});
