import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { atFloor, emptyAt } from '../../lib/view/now-match';
import type { ActKind } from '../../lib/view/symbols';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * P20 (question A and F2): "Leeg" at the lower limit and "leeg om".
 * One rule for empty (atFloor in lib/view/now-match.ts, nowAtFloor in the
 * page) and one for the time (emptyAt, dsEmptyAt): here both copies give
 * the same answers, and the page uses them in the label, the sentence of
 * tab Plan, the bar of "Nu" and the two charts.
 */

const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const plain = <T>(x: T): T => JSON.parse(JSON.stringify(x)) as T;

const Q = 900_000;
// Monday 21-12-2026 18:30 in Amsterdam (the tests run in that zone).
const at = (h: number, m = 0): number => new Date(2026, 11, 21, h, m).getTime();
const NOW = at(18, 30);

describe('the page has the same rules as lib/view/now-match.ts', () => {
  it('nowAtFloor = atFloor', () => {
    const s = openSettings({ nowMs: NOW });
    const kinds: Array<ActKind | null> = ['self', 'hold', 'charge', null];
    for (const kind of kinds) {
      for (const soc of [null, 9, 10, 11, 11.5, 30]) {
        for (const floor of [null, 10]) {
          for (const cells of [null, -300, -40, 0, 40, 300]) {
            for (const socket of [null, -300, 0, 120, 300, 1500]) {
              for (const grid of [null, -200, 0, 500]) {
                const v = [kind, soc, floor, cells, socket, grid];
                expect(
                  s.page.nowAtFloor(kind, soc, floor, cells, socket, grid),
                  JSON.stringify(v)
                ).toBe(
                  atFloor({
                    kind,
                    socPct: soc,
                    floorPct: floor,
                    cellsW: cells,
                    socketW: socket,
                    gridW: grid,
                  })
                );
              }
            }
          }
        }
      }
    }
  });

  it('dsEmptyAt = emptyAt', () => {
    const s = openSettings({ nowMs: NOW });
    // 21-12: the plan from the shown 20 %, about 2,4 % per quarter.
    const falling = Array.from({ length: 8 }, (_, k) => ({
      t: (at(18, 30) + k * Q) / 1000,
      a: k < 6 ? 'SELF' : 'G2400',
      soc: Math.max(10, 20 - 2.4 * (k + 1)),
    }));
    const holdFirst = [{ ...falling[0]!, a: 'HOLD' }, ...falling.slice(1)];
    for (const rows of [falling, holdFirst, []]) {
      for (const soc of [20, 14, null]) {
        for (const est of [null, 14.1, 25, 9]) {
          for (const min of [10, null, 12]) {
            for (const now of [NOW, NOW + 20 * 60_000, NOW + 3 * 3600_000]) {
              // 0.6.7: above 80 % since it was last empty, or not.
              const high = now === NOW ? soc === 20 : null;
              const st = {
                last: { soc, min },
                socEst: est,
                highSinceEmpty: high,
                plan: { rows },
              };
              expect(
                plain(s.page.dsEmptyAt(st, now)),
                JSON.stringify([rows.length, soc, est, min, now])
              ).toEqual(
                emptyAt({
                  rows,
                  nowMs: now,
                  socPct: soc,
                  socEst: est,
                  highSinceEmpty: high,
                  minPct: min,
                })
              );
            }
          }
        }
      }
    }
    expect(s.page.dsEmptyAt(null, NOW)).toBeNull();
  });
});

describe('emptyAt counts with the charge from the meters', () => {
  // 21-12 18:30: shown 20 %, the plan delivers ± 650 W (2,3 % a quarter).
  const rows = Array.from({ length: 8 }, (_, k) => ({
    t: at(18, 30) + k * Q,
    a: 'SELF',
    soc: Math.max(10, 20 - 2.3 * (k + 1)),
  }));
  it('from the shown charge: 19:45; from the meters: 19:00', () => {
    const shown = emptyAt({
      rows,
      nowMs: NOW,
      socPct: 20,
      socEst: null,
      highSinceEmpty: null,
      minPct: 10,
    });
    expect(shown!.at).toBe(at(19, 45));
    expect(shown!.shift).toBe(0);
    const counted = emptyAt({
      rows,
      nowMs: NOW,
      socPct: 20,
      socEst: 14.1,
      highSinceEmpty: false,
      minPct: 10,
    });
    // Really empty at 18:54 on 21-12.
    expect(counted!.at).toBe(at(19));
    expect(counted!.shift).toBe(5.9);
    // A counted charge above the shown one changes nothing in the time.
    expect(
      emptyAt({
        rows,
        nowMs: NOW,
        socPct: 20,
        socEst: 23,
        highSinceEmpty: false,
        minPct: 10,
      })
    ).toEqual(shown);
  });
});

/** The status of a plan run at 21-12 18:30: shown 20 %, counted 14,1 %. */
function status(
  o: { soc?: number; socEst?: number | null; high?: boolean | null } = {}
) {
  const soc = o.soc ?? 20;
  return {
    lastRunAt: NOW - 60_000,
    socEst: o.socEst === undefined ? 14.1 : o.socEst,
    highSinceEmpty: o.high ?? null,
    last: {
      a0: 'SELF',
      soc,
      soc0: Math.max(10, soc - 2.3),
      res: 20,
      min: 10,
      blocks: '21-12 18:30-23:00 SELF 10% · 21-12 23:00-02:00 G2400 60%',
    },
    reasons: ['de accu levert wat het huis vraagt'],
    steer: { mode: 'shadow', selfMode: 'device' },
    plan: {
      rows: Array.from({ length: 18 }, (_, k) => ({
        t: at(18, 30) + k * Q,
        a: 'SELF',
        soc: Math.max(10, soc - 2.3 * (k + 1)),
      })),
    },
  };
}
const READING = {
  at: NOW,
  socPct: 20,
  socketW: -620,
  batteryW: -650,
  p1W: 20,
  pvAcW: 0,
  pvDcW: 0,
  houseW: 640,
};

describe('the label "Leeg" (actBadge)', () => {
  const s = openSettings({ nowMs: NOW });
  const badge = (from: number, soc: number, reads?: object) =>
    s.page.actBadge(s.homey, 'SELF', soc, 20, 10, from, false, reads) as {
      badge: FakeEl;
      note: string;
      cls: string;
    };

  it('starts and stays at the limit: Leeg, grey, minimum bereikt', () => {
    const b = badge(10, 10);
    expect(read(b.badge.textContent)).toBe(nl('settings.shadow.act_empty'));
    expect(b.cls).toBe('act-empty');
    expect(b.badge.className).toBe('act act-empty');
    expect(read(b.note)).toBe('minimum bereikt (10 %)');
  });

  it('the cells still deliver: self-consumption until it is empty', () => {
    const b = badge(10, 10, { cellsW: -600, socketW: -560, gridW: 0 });
    expect(b.cls).toBe('act-self');
    expect(read(b.note)).toBe('tot de accu leeg is (ondergrens 10 %)');
    // Cells still, the socket passes the own sun on: empty.
    const sun = badge(10, 10, { cellsW: 0, socketW: -200, gridW: 0 });
    expect(sun.cls).toBe('act-empty');
  });

  it('higher up: self-consumption as before', () => {
    expect(badge(20, 10).cls).toBe('act-self');
    expect(badge(40, 30).note).toBe('');
  });

  it('the help card shows "Leeg" among the labels', () => {
    const h = openSettings();
    h.api['GET /widgets/examples/light'] = () => ({ theme: 'light', list: [] });
    h.page.showTab(h.homey, 'help');
    const acts = h.byId('help-symbols')!.querySelector('.ds-help-acts')!;
    const empty = acts.querySelectorAll('.act-empty');
    expect(empty).toHaveLength(1);
    expect(read(empty[0]!.textContent)).toBe('Leeg');
  });
});

describe('tab Plan: the sentence', () => {
  it('"leeg om" from the counted charge, with ±', () => {
    const s = openSettings({ nowMs: NOW });
    const text = read(s.page.dsSentence(s.homey, status(), NOW) ?? '');
    expect(text).toContain(
      'De accu levert aan het huis tot ± 19:00; dan is hij leeg (10 %)'
    );
    // Without a counted charge: from the shown charge.
    const says = (high: boolean | null) =>
      read(s.page.dsSentence(s.homey, status({ socEst: null, high }), NOW));
    for (const high of [null, false])
      expect(says(high)).toContain(
        'De accu levert aan het huis tot ± 19:45; dan is hij leeg (10 %)'
      );
    // 0.6.7: after a charge above 80 % it goes on longer (15-12 and 18-12:
    // 45 to 64 minutes).
    expect(says(true)).toBe(
      'De accu levert aan het huis en is niet eerder leeg dan ± 19:45 (10 %); van 23:00 tot morgen 02:00 laadt hij uit het net.'
    );
  });

  it('at the limit with the cells still: empty, minimum bereikt', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.ovNow = { ...READING, socPct: 10, socketW: 25, batteryW: 0 };
    expect(read(s.page.dsSentence(s.homey, status({ soc: 10 }), NOW))).toBe(
      'De accu is leeg: minimum bereikt (10 %); van 23:00 tot morgen 02:00 laadt hij uit het net.'
    );
    // Still delivering at 10 %: not empty yet.
    s.page.ovNow = { ...READING, socPct: 10 };
    expect(
      read(s.page.dsSentence(s.homey, status({ soc: 10 }), NOW))
    ).not.toContain('minimum bereikt');
  });
});

describe('"Nu": the battery with its minimum (F2)', () => {
  const card = (st: object, reading: object): FakeEl => {
    const s = openSettings({ nowMs: NOW });
    s.page.ovNow = reading;
    return s.page.nowCard(s.homey, { status: st }) as FakeEl;
  };
  // 0.7.2: the battery upright (settings/tower.js): the reserve as dashes, the
  // lower limit as a thin line, both also beside it with their words.
  const bat = (c: FakeEl): string => c.querySelector('.bt')!.className;
  const lines = (c: FakeEl): string[] =>
    ['bt-res', 'bt-min'].filter(k => c.querySelector(`.${k}`) !== null);

  it('delivering at 20 %: a line at 10 % and "Leeg rond 19:00"', () => {
    const c = card(status(), READING);
    expect(lines(c)).toEqual(['bt-res', 'bt-min']);
    expect(
      c.querySelectorAll('.bt-word').map(x => read(x.textContent))
    ).toEqual([
      'ondergrens 10 %',
      `reserve voor stroomuitval (noodstroomreserve) ${status().last.res} %`,
    ]);
    expect(bat(c)).toBe('bt bt-self');
    expect(read(c.querySelector('.ov-bar-empty')!.textContent)).toBe(
      'Leeg rond 19:00'
    );
    // The label stays self-consumption: the battery still delivers.
    expect(c.querySelector('.act')!.className).toBe('act act-self');
  });

  it('0.6.7: after a charge above 80 %: "niet eerder dan", not "rond"', () => {
    const says = (high: boolean | null) =>
      read(
        card(status({ socEst: null, high }), READING).querySelector(
          '.ov-bar-empty'
        )!.textContent
      );
    expect(says(true)).toBe('Leeg: niet eerder dan ± 19:45');
    // Only no counted charge (a restart, a set): the old words.
    expect(says(null)).toBe('Leeg rond 19:45');
    expect(says(false)).toBe('Leeg rond 19:45');
  });

  it('0.6.7: Schaduw, only passing the own sun on: no time of empty', () => {
    const sun = { ...READING, socketW: -204, batteryW: 4, pvDcW: 215 };
    expect(card(status(), sun).querySelector('.ov-bar-empty')).toBeNull();
    const gives = card(status(), { ...sun, batteryW: -210 });
    expect(gives.querySelector('.ov-bar-empty')).not.toBeNull();
  });

  it('at 10 % with the cells still: grey, and the line says so', () => {
    const c = card(status({ soc: 10 }), {
      ...READING,
      socPct: 10,
      socketW: 25,
      batteryW: 0,
      p1W: 640,
    });
    expect(bat(c)).toBe('bt bt-empty bt-hold');
    // The line under it says where that limit is; no words beside it too.
    expect(lines(c)).not.toContain('bt-min');
    expect(read(c.querySelector('.ov-bar-empty')!.textContent)).toBe(
      'Minimum bereikt (10 %): de accu levert niets meer'
    );
    expect(c.querySelector('.act')!.className).toBe('act act-empty');
  });

  // 0.6.3 (measured on 22-12, 08:33): 52 W of stand-by at the limit.
  const head = (c: FakeEl): string =>
    read(c.querySelector('.ux1-now-head')!.textContent);
  // 0.7.0: the charge stands at the battery, the tiles at the end of the tab.
  const pct = (c: FakeEl): string =>
    read(c.querySelector('.td-cell strong')!.textContent);
  const tileOf = (st: object, reading: object): string => {
    const s = openSettings({ nowMs: NOW });
    s.page.ovNow = reading;
    const all = s.page.nowAll(s.homey, { status: st }) as FakeEl;
    return read(all.querySelectorAll('.ov-tile').at(-1)!.textContent);
  };
  const standby = (o: object = {}) => ({
    ...READING,
    socPct: 10,
    socketW: 52,
    batteryW: 0,
    p1W: 640,
    ...o,
  });

  it('the stand-by at the limit is standing still, and gelijk', () => {
    for (const w of [52, 120, 150]) {
      for (const steer of [
        { mode: 'shadow', selfMode: 'device' },
        { mode: 'live', live: { active: true } },
      ]) {
        const st = { ...status({ soc: 10 }), steer };
        const c = card(st, standby({ socketW: w }));
        expect(head(c)).toBe(`Je accu staat stil (stand-by ${w} W)`);
        expect(pct(c)).toBe('10 %');
        expect(c.querySelector('.ux1-now-head')!.className).toBe(
          'ux1-now-head ux1-k-hold'
        );
        expect(read(c.querySelector('.nw-sign')!.textContent)).toBe('gelijk');
        expect(tileOf(st, standby({ socketW: w }))).toContain(
          nl('settings.overview.bat_idle')
        );
        expect(bat(c)).toBe('bt bt-empty bt-hold');
      }
    }
  });

  it('without a reading of the cells too, while it comes from the grid', () => {
    const c = card(status({ soc: 10 }), {
      at: NOW,
      socPct: 10,
      socketW: 52,
      p1W: 640,
    });
    expect(head(c)).toBe('Je accu staat stil (stand-by 52 W)');
    expect(read(c.querySelector('.nw-sign')!.textContent)).toBe('gelijk');
  });

  it('real charging stays charging: the cells, more watts, higher up', () => {
    for (const o of [
      { socketW: 140, batteryW: 90 },
      { socketW: 151, batteryW: 0 },
      { socketW: 800, batteryW: 780 },
      { socPct: 12, socketW: 120, batteryW: 0 },
    ]) {
      const c = card(status({ soc: 10 }), standby(o));
      expect(head(c), JSON.stringify(o)).toContain(
        `laadt ${o.socketW} W uit het net`
      );
      expect(read(c.querySelector('.nw-sign')!.textContent)).toBe('anders');
    }
  });

  it('Inzicht, Accu says the same', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.lastShadow = { status: status({ soc: 10 }) };
    const c = s.page.batteryNowCard(s.homey, standby()) as FakeEl;
    expect(head(c)).toBe('Accu 10 % vol · staat stil (stand-by 52 W)');
    // No plan read yet: the limit of the battery itself.
    s.page.lastShadow = null;
    s.page.planDevice = { minPct: 10, maxPct: 100 };
    const d = s.page.batteryNowCard(s.homey, standby()) as FakeEl;
    expect(head(d)).toContain('staat stil');
  });

  it('at 10 % charging from the grid (no cells reading): not grey', () => {
    const c = card(status({ soc: 10 }), {
      at: NOW,
      socPct: 10,
      socketW: 1500,
      p1W: 1800,
    });
    expect(bat(c)).toBe('bt bt-charge');
    expect(c.querySelector('.ov-bar-empty')).toBeNull();
  });

  it('Schaduw while the battery charges: no "Leeg rond" from the plan', () => {
    const c = card(status(), { ...READING, socketW: 1094, batteryW: 1094 });
    expect(c.querySelector('.ov-bar-empty')).toBeNull();
  });

  it('in English', () => {
    const en = JSON.parse(readFileSync('locales/en.json', 'utf8')) as object;
    const __ = (key: string): string =>
      key
        .split('.')
        .reduce<unknown>(
          (o, k) => (o as Record<string, unknown>)?.[k],
          en
        ) as string;
    const s = openSettings({ nowMs: NOW });
    s.page.ovNow = READING;
    const c = s.page.nowCard({ __ }, { status: status() }) as FakeEl;
    expect(read(c.querySelector('.ov-bar-empty')!.textContent)).toBe(
      'Empty around 19:00'
    );
    const n = s.page.nowCard(
      { __ },
      { status: status({ socEst: null, high: true }) }
    ) as FakeEl;
    expect(read(n.querySelector('.ov-bar-empty')!.textContent)).toBe(
      'Empty: not before about 19:45'
    );
    expect(
      read(s.page.dsSentence({ __ }, status({ socEst: null, high: true }), NOW))
    ).toContain(
      'The battery supplies the house and is not empty before about 19:45 (10 %)'
    );
    s.page.ovNow = { ...READING, socPct: 10, socketW: 25, batteryW: 0 };
    const e = s.page.nowCard({ __ }, { status: status({ soc: 10 }) }) as FakeEl;
    expect(read(e.querySelector('.ov-bar-empty')!.textContent)).toBe(
      'Minimum reached (10 %): the battery gives nothing more'
    );
    expect(read(e.querySelector('.act')!.textContent)).toBe('Empty');
    expect(read(s.page.dsSentence({ __ }, status(), NOW))).toContain(
      'The battery supplies the house until about 19:00; then it is empty (10 %)'
    );
  });
});

describe('the day is drawn with the lower limit next to the reserve', () => {
  it('a thin dotted line at the minimum, a dashed one at the reserve', () => {
    const s = openSettings();
    const lines = (last: object, cls: string): FakeEl[] => {
      const { r, now } = s.page.sampleDay() as {
        now: number;
        r: { status: { last: object } };
      };
      s.page.sampleDay = () => ({
        now,
        use: () => null,
        r: {
          ...r,
          status: { ...r.status, last: { ...r.status.last, ...last } },
        },
      });
      return (s.page.tdSample(s.homey) as FakeEl)
        .all()
        .filter(x => x.tag === 'line' && x.getAttribute('class') === cls);
    };
    const [min] = lines({}, 'td-min');
    const [res] = lines({}, 'td-res');
    // Fuller is higher.
    expect(Number(min!.getAttribute('y1'))).toBeGreaterThan(
      Number(res!.getAttribute('y1'))
    );
    expect(lines({ min: 0 }, 'td-min')).toHaveLength(0);
    expect(lines({ res: 0 }, 'td-res')).toHaveLength(0);
  });
});
