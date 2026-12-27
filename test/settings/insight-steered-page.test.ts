import { describe, expect, it } from 'vitest';
import { recentCost, type CostDay } from '../../lib/ems/cost-periods';
import { FakeEl, nl, openSettings } from './page-runner';

/**
 * 0.7.0, round 2 of the review: what the page says of the days that were
 * measured. "Gemeten (de app stuurde)" went by the mode of now, "Samen" had
 * no measured amount, and a tap on the amount of 7 days led to the bridge of
 * 14 days, with another amount.
 */

const read = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');
const APP = 'de app (Live)';

/** Newest first, as the app gives them: 08-12 to 14-12, the 13th not whole. */
const DAYS: CostDay[] = [14, 13, 12, 11, 10, 9, 8, 7, 6, 5].map((d, i) => ({
  date: `2026-12-${String(d).padStart(2, '0')}`,
  quarters: d === 13 ? 80 : 96,
  planned: d === 13 ? 80 : 96,
  prices: 'Homey Energie',
  houseKwh: 10,
  meanPrice: 0.3,
  measured: { net: 3.5 + i / 10 },
  actual: { net: 3.4 + i / 10 },
  app: { net: 3.3 },
  self: { net: 3.6 },
  none: { cost: 3.2 },
  split: { standby: 0.3, loss: 0.2 + i / 10, shift: 0.2, sun: 0 },
}));
const steer = (f: (d: number) => string): Record<string, string> =>
  Object.fromEntries(DAYS.map(d => [d.date, f(Number(d.date.slice(8)))]));

function answer(over: { days?: CostDay[]; steerOf?: object } = {}) {
  const days = over.days ?? DAYS;
  return {
    status: { steer: { mode: 'live' } },
    mode: 'live',
    report: {
      evaluation: days,
      steerOf: over.steerOf ?? steer(() => APP),
      periods: [],
      recent: { d7: recentCost(days, 7), d14: recentCost(days, 14) },
    },
  };
}
const eur = (v: number): string => `€ ${v.toFixed(2).replace('.', ',')}`;

describe('"Gemeten" says who steered those days, not who steers now', () => {
  /** The name of the measured bar on tab Vandaag, for a choice of days. */
  const name = (steerOf: object | undefined, pick = 7): string => {
    const s = openSettings();
    s.page.ovCost = pick;
    const card = s.page.costCard(s.homey, answer({ steerOf })) as FakeEl;
    return read(
      card.querySelector('.cost-main')!.querySelector('span')!.textContent
    );
  };

  it('Live since tonight: the week before was steered by something else', () => {
    // The mode of now is Live in every one of these.
    expect(name(steer(d => (d < 12 ? 'Homey flows' : 'Sunpura AI')))).toBe(
      'Gemeten (gestuurd door Homey flows, Sunpura AI)'
    );
    expect(
      name(
        steer(() => 'handmatig'),
        1
      )
    ).toBe('Gemeten (gestuurd door handmatig)');
    expect(name(steer(() => 'andere sturing'))).toBe(
      nl('settings.cost.measured')
    );
  });

  it('the app all days, some days, or a part of the day', () => {
    expect(name(steer(() => APP))).toBe(nl('settings.cost.measured_live'));
    // 08, 09, 10, 11, 12 and 14 count; the 12th was half.
    expect(
      name(
        steer(d =>
          d < 12 ? 'Sunpura AI' : d === 12 ? `Sunpura AI → ${APP}` : APP
        )
      )
    ).toBe('Gemeten (de app stuurde 1 van de 6 dagen)');
    expect(
      name(
        steer(() => `Sunpura AI → ${APP}`),
        1
      )
    ).toBe('Gemeten (de app stuurde een deel van die tijd)');
  });

  // Somebody new, in Schaduw, read "€ 0,68 duurder dan zonder accu" in red and
  // thought that this was the app.
  it('an amount of days the app did not steer says so, at the amount', () => {
    const not = nl('settings.day.earn_not_app');
    const said = (steerOf: object, pick = 7): boolean[] => {
      const s = openSettings({ nowMs: Date.parse('2026-12-15T18:00:00Z') });
      s.api['GET /ems/shadow'] = () => answer({ steerOf });
      s.page.ovCost = pick;
      s.page.showTab(s.homey, 'overview');
      s.page.load(s.homey);
      s.timeouts();
      const card = s.byId('ovCostCard');
      expect(card.querySelector('#ovCostBuilt')!.textContent).not.toContain(
        not
      );
      const top = s.byId('tdJumps').querySelector('.td-earn')!;
      return [card, top].map(x => read(x.textContent).includes(not));
    };
    expect(said(steer(() => 'andere sturing'))).toEqual([true, true]);
    expect(
      said(
        steer(() => 'Sunpura AI'),
        1
      )
    ).toEqual([true, true]);
    // The app did, on some days or a part of one, or nobody knows.
    expect(said(steer(() => APP))).toEqual([false, false]);
    expect(said(steer(d => (d < 12 ? 'Sunpura AI' : APP)))).toEqual([
      false,
      false,
    ]);
    expect(
      said(
        steer(() => `Sunpura AI → ${APP}`),
        1
      )
    ).toEqual([false, false]);
    expect(said({})).toEqual([false, false]);
  });

  it('the day that does not count is not asked, and unknown is not a claim', () => {
    // Only the 13th (not a whole day) was steered by something else.
    expect(name(steer(d => (d === 13 ? 'Sunpura AI' : APP)))).toBe(
      nl('settings.cost.measured_live')
    );
    expect(name({})).toBe(nl('settings.eval.measured'));
  });
});

describe('Alle cijfers: “Samen” with the measured amount', () => {
  const total = (days: CostDay[], back = 1): string[] => {
    const s = openSettings();
    s.page.renderCosts(s.homey, answer({ days }));
    const rows = s.byId('costs').querySelector('table')!.querySelectorAll('tr');
    return rows.at(-back)!.children.map(c => read((c as FakeEl).textContent));
  };
  const whole = DAYS.filter(d => d.quarters === 96);
  const sum = (f: (d: CostDay) => number): number =>
    whole.reduce((s, d) => s + f(d), 0);

  it('the sum of the days that count, next to those of the others', () => {
    const row = total(DAYS);
    expect(row[0]).toBe('Samen (9)');
    expect(row[1]).toBe(`${eur(sum(d => d.measured!.net))} duurder`);
    expect(row[5]).toBe(eur(sum(d => d.none.cost)));
  });

  it('a day without a reading: over how many days it is; none at all: a dash', () => {
    const gap = DAYS.map(d =>
      d.date === '2026-12-12' ? { ...d, measured: null } : d
    );
    const left = whole.filter(d => d.date !== '2026-12-12');
    // Round 3: two lines, each over the same days (round3-costs-page.test.ts).
    const row = total(gap, 2);
    expect(row[0]).toBe('Samen, 8 dagen met een meting');
    expect(row[1]).toBe(
      `${eur(left.reduce((s, d) => s + d.measured!.net, 0))} duurder`
    );
    expect(row[5]).toBe(eur(left.reduce((s, d) => s + d.none.cost, 0)));
    expect(total(gap)[1]).toBe('—');
    expect(total(DAYS.map(d => ({ ...d, measured: null })))[1]).toBe('—');
  });
});

describe('a tap on the amount lands on the bridge of the same days', () => {
  const amount = (span: 7 | 14): string => {
    const rc = recentCost(DAYS, span)!;
    return eur(rc.measured - rc.none);
  };
  /** The page with this answer from the app, on tab Vandaag. */
  const open = () => {
    const s = openSettings({ nowMs: Date.parse('2026-12-15T18:00:00Z') });
    s.api['GET /ems/shadow'] = () => answer();
    s.page.showTab(s.homey, 'overview');
    return s;
  };
  const why = (s: ReturnType<typeof open>): FakeEl =>
    s.byId('costs').querySelector('#pxWhy')!;
  const on = (box: FakeEl): string =>
    box.querySelector('.ov-days')!.querySelector('.active')!.textContent;

  it('the three amounts differ, so a wrong one would be seen', () => {
    expect(new Set([amount(7), amount(14), eur(0.3)]).size).toBe(3);
  });

  it('from tab Vandaag: 7 days, 14 days, and the day itself', () => {
    for (const [pick, want, label] of [
      [7, amount(7), '7 dagen'],
      [14, amount(14), '14 dagen'],
      [1, eur(0.3), 'Gisteren'],
    ] as const) {
      const s = open();
      s.page.ovCost = pick;
      // Week, month and year have no bridge: the jump leaves them.
      s.page.costPeriod = 'month';
      const card = s.page.costCard(s.homey, answer()) as FakeEl;
      expect(read(card.querySelector('.ux1-verdict')!.textContent)).toContain(
        want
      );
      const go = card
        .querySelectorAll('button')
        .find(b => b.getAttribute('data-go') === 'prices')!;
      go.fire('click');
      expect(s.page.activeTab).toBe('prices');
      const box = why(s);
      expect(on(box)).toBe(label);
      expect(read(box.querySelector('.br-verdict')!.textContent)).toContain(
        want
      );
      expect(read(box.querySelector('.br-sum')!.textContent)).toContain(want);
    }
  });

  it('on tab Vandaag itself the answer opens "Hoe is dit opgebouwd?"', () => {
    const s = open();
    const card = s.page.costCard(s.homey, answer()) as FakeEl;
    const tap = card.querySelector('.in-tap')!;
    expect(tap.tag).toBe('button');
    const fold = card.querySelector('#ovCostBuilt')!;
    expect(fold.open).toBe(false);
    tap.fire('click');
    expect(fold.open).toBe(true);
    expect(read(fold.textContent)).toContain(amount(7));
  });

  it('at the top of Kosten: the 7 days, and the sheet begins with those', () => {
    const s = open();
    s.page.showTab(s.homey, 'prices');
    expect(on(why(s))).toBe('7 dagen');
    expect(read(why(s).textContent)).toContain(amount(7));
    // Another choice, then the amount at the top: back to its days.
    why(s).press('14 dagen');
    expect(on(why(s))).toBe('14 dagen');
    const answer = () => s.byId('pxAnswer').querySelectorAll('.ux2-ans')[0]!;
    const top = answer();
    expect(read(top.textContent)).toContain(amount(7));
    top.fire('click');
    // The answers are drawn again: the keyboard stays on this one.
    expect(answer().focused).toBe(true);
    expect(on(why(s))).toBe('7 dagen');
    expect(read(why(s).querySelector('.br-sum')!.textContent)).toContain(
      amount(7)
    );
    // And the choice there: another span, the same block.
    why(s).press('14 dagen');
    expect(read(why(s).querySelector('.br-sum')!.textContent)).toContain(
      amount(14)
    );
    expect(s.byId('costs').querySelectorAll('#pxWhy')).toHaveLength(1);
  });

  it('the stand-by is nothing out of the ordinary, said where it is named', () => {
    const s = open();
    const line = nl('settings.insight.standby_normal');
    const card = s.page.costCard(s.homey, answer()) as FakeEl;
    expect(card.textContent).toContain(line);
    s.page.showTab(s.homey, 'prices');
    expect(why(s).textContent).toContain(line);
    // Accu: once, above the days that each name a stand-by.
    const day = (date: string) => ({ date, meterInKwh: 3, meterOutKwh: 2 });
    const battery = (name: string) => ({
      name,
      meterName: 'x',
      days: [day('2026-12-13'), day('2026-12-14')],
    });
    s.page.renderBalance(s.homey, [battery('A'), battery('B')]);
    expect(s.byId('balance').textContent.split(line)).toHaveLength(2);
    // It earned: then nothing has to be explained.
    const earned = s.page.costCard(
      s.homey,
      answer({
        days: DAYS.map(d => ({
          ...d,
          split: { standby: 0, loss: 0.1, shift: 1.4, sun: 0 },
          measured: { net: 1.9 },
        })),
      })
    ) as FakeEl;
    expect(earned.textContent).not.toContain(line);
  });
});
