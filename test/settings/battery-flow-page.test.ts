import { describe, expect, it } from 'vitest';
import { batteryBase, type UsageView } from '../../lib/ems/usage';
import { withFlow, type BalanceDay } from '../../lib/roles/battery-balance';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.4 (ideas 3 and 4). Tab Accu: per day two bars, erin = eruit,
 * on one kWh scale, one sentence why, the measured values folded away.
 * Tab Apparaten: the battery itself as a row of Sluipverbruik, with what
 * its stand-by cost against what shifting earned net.
 */

/** The text with plain spaces, as it reads. */
const read = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/\u2060/g, '');
const text = (x: FakeEl): string => read(x.textContent);
const fill = (key: string, map: Record<string, string | number>): string =>
  Object.entries(map).reduce(
    (s, [k, v]) => s.split(`{${k}}`).join(String(v)),
    nl(key)
  );

const NOW = Date.parse('2026-12-15T18:05:00Z');
const CAP = 7.2;

const day = (
  date: string,
  meterInKwh: number,
  meterOutKwh: number,
  socStart: number | null,
  socEnd: number | null,
  over: Partial<BalanceDay> = {}
): BalanceDay => ({
  date,
  quarters: 96,
  meterInKwh,
  meterOutKwh,
  batteryInKwh: meterInKwh * 0.9,
  batteryOutKwh: meterOutKwh / 0.9,
  pvDcKwh: 0.2,
  standbyW: 35.6,
  socStart,
  socEnd,
  efficiency: 0.51,
  effWhy: null,
  ...over,
});

/** As the app sends them: each day with its balance. */
const DAYS = [
  day('2026-12-10', 2.15, 0.04, 30, 46),
  day('2026-12-13', 0.74, 1.4, 46, 20, { efficiency: null, effWhy: 'odd' }),
  day('2026-12-14', 1, 1.6, 50, 50, { pvDcKwh: 0 }),
].map(d => withFlow(d, CAP, 36));

function tab(days: unknown[] = DAYS, periods: unknown[] = []) {
  const s = openSettings({ nowMs: NOW });
  s.page.renderBalance(s.homey, [
    { name: 'S2400', meterName: 'stekker', days, periods },
  ]);
  const cards = s
    .byId('balance')
    .all()
    .filter(x => x.className === 'card');
  return { s, cards };
}

/** 0.5.5: a card has two folds now; the one with this title. */
const foldOf = (c: FakeEl, key: string): FakeEl =>
  c
    .querySelectorAll('details')
    .find(x => text(x.querySelector('summary')!) === read(nl(key)))!;

const widths = (bar: FakeEl): string[] =>
  bar.all().map(x => `${x.className.split(' ')[1]} ${x.style.width}`);

describe('Inzicht, Accu: where the power went (0.5.4, idea 4)', () => {
  it('two bars per day, the legend and one sentence why', () => {
    const { cards } = tab();
    // Newest first: 14-12, 13-12, 10-12.
    const [odd, drawn, kept] = cards;
    const t = text(kept!);
    expect(t).toContain('Erin2,35 kWh');
    expect(t).toContain('Eruit2,35 kWh');
    // 0.7.2: through the plug, that is not only from the grid.
    expect(t).toContain('stopcontact 2,15');
    expect(t).toContain('zon 0,20');
    expect(t).toContain('huis 0,04');
    expect(t).toContain('voorraad +1,15 (30 → 46 %)');
    expect(t).toContain('stand-by 0,85');
    // 0.5.5 (the maker, 18-12): the rest is no heat alone.
    expect(t).toContain('verlies en meetverschil ± 0,30');
    expect(t).not.toContain('warmte ±');
    expect(t).toContain(fill('settings.balance.flow_kept', { house: '0,04' }));
    expect(text(drawn!)).toContain('uit de voorraad 1,87 (46 → 20 %)');
    expect(text(drawn!)).toContain(
      fill('settings.balance.flow_drawn', { house: '1,40', kwh: '1,87' })
    );
    expect(text(odd!)).toContain(
      fill('settings.balance.flow_over', { kwh: '0,60' })
    );
  });

  it('one kWh scale for all days: the longest bar fills the card', () => {
    const { cards } = tab();
    const bars = (c: FakeEl) => c.querySelectorAll('.bal-bar');
    // 13-12: 2,81 kWh in is the longest of the page.
    expect(widths(bars(cards[1]!)[0]!)).toEqual([
      'bal-grid 26.33%',
      'bal-sun 7.12%',
      'bal-store 66.55%',
    ]);
    // 10-12 on the same scale: 2,35 of 2,81.
    const out = widths(bars(cards[2]!)[1]!);
    expect(out[0]).toBe('bal-house 1.42%');
    expect(out.map(x => x.split(' ')[0])).toEqual([
      'bal-house',
      'bal-store',
      'bal-standby',
      'bal-heat',
    ]);
    // A bar says what it shows to a screen reader.
    expect(bars(cards[2]!)[0]!.attrs['aria-label']).toBe(
      'Erin 2,35 kWh: stopcontact 2,15, zon 0,20'
    );
    expect(bars(cards[2]!)[0]!.attrs.role).toBe('img');
    // The scale under "eruit": 0, 1, 2 kWh.
    const axis = cards[2]!.querySelector('.bal-axis')!;
    expect(axis.all().map(x => read(x.textContent))).toEqual([
      '0',
      '1',
      '2 kWh',
    ]);
  });

  it('the old lines in "Alle meetwaarden", the efficiency among them', () => {
    const { s, cards } = tab();
    const card = cards[2]!;
    const head = card.querySelector('.card-head')!;
    expect(text(head)).not.toContain(nl('settings.balance.efficiency'));
    const fold = foldOf(card, 'settings.balance.flow_all');
    expect(fold).toBeDefined();
    expect(fold.open).toBe(false);
    const inside = text(fold);
    expect(inside).toContain(nl('settings.balance.efficiency') + '51 %');
    expect(inside).toContain(nl('settings.balance.card_in') + '2,15 kWh');
    expect(inside).toContain(nl('settings.balance.soc') + '30 → 46 %');
    // The reason for "—" stays with it.
    expect(text(foldOf(cards[1]!, 'settings.balance.flow_all'))).toContain(
      nl('settings.solarfix.eff_why_odd')
    );
    // Open stays open when the page refreshes.
    fold.open = true;
    fold.fire('toggle');
    s.page.renderBalance(s.homey, [
      { name: 'S2400', meterName: 'stekker', days: DAYS, periods: [] },
    ]);
    const again = s
      .byId('balance')
      .all()
      .filter(x => x.className === 'card')[2]!;
    expect(foldOf(again, 'settings.balance.flow_all').open).toBe(true);
    // How it adds up, once under the cards.
    const all = text(s.byId('balance'));
    expect(all.split(read(nl('settings.balance.flow_how'))).length).toBe(2);
  });

  it('a week on its own scale; without a balance the card as before', () => {
    const week = withFlow(
      {
        kind: 'week',
        from: '2026-12-13',
        to: '2026-12-19',
        partial: true,
        days: 3,
        quarters: 3 * 96,
        meterInKwh: 8.74,
        meterOutKwh: 7.66,
        pvDcKwh: 0.49,
        batteryInKwh: 8,
        batteryOutKwh: 8.4,
        standbyW: 33.1,
        socStart: 46,
        socEnd: 50,
        efficiency: 0.83,
      },
      CAP,
      36
    );
    const plain = day('2026-12-15', 2.4, 2.86, 44, 40);
    const { s, cards } = tab([plain], [week]);
    // The week: 9,23 kWh in fills its card.
    const bar = cards[1]!.querySelector('.bal-bar')!;
    expect(widths(bar)[0]).toBe('bal-grid 94.69%');
    expect(text(cards[1]!)).toContain('Erin9,23 kWh');
    // A day without `flow` (an older app): head and lines as before.
    expect(text(cards[0]!.querySelector('.card-head')!)).toContain(
      nl('settings.balance.efficiency') + ' 51 %'
    );
    expect(cards[0]!.querySelector('details')).toBeNull();
    expect(cards[0]!.querySelector('.bal-bar')).toBeNull();
    // The note on how the bars add up: the week has bars.
    expect(text(s.byId('balance'))).toContain(
      read(nl('settings.balance.flow_how')).slice(0, 30)
    );
  });

  it('no charge known: one piece, marked; stand-by from the setting marked', () => {
    const d = withFlow(
      day('2026-12-12', 2, 1, null, 40, { standbyW: null }),
      CAP,
      36
    );
    const { cards } = tab([d]);
    const t = text(cards[0]!);
    expect(t).toContain(fill('settings.balance.flow_left', { kwh: '1,20' }));
    expect(t).not.toContain('stand-by 0,86');
    expect(cards[0]!.querySelector('.bal-left')).not.toBeNull();
    const e = withFlow(
      day('2026-12-11', 1, 0.1, 50, 50, { standbyW: null }),
      CAP,
      36
    );
    const t2 = text(tab([e]).cards[0]!);
    expect(t2).toContain(
      fill('settings.balance.flow_standby_plan', { kwh: '0,86' })
    );
    expect(t2).toContain(
      fill('settings.balance.flow_standby_note', { kwh: '0,86', total: '1,20' })
    );
  });
});

const USAGE: UsageView = {
  days: 7,
  baseW: 150,
  baseKwhYear: 1314,
  baseEurYear: 428,
  priceAvg: 0.326,
  baseDate: '2026-12-08',
  basePlugs: [
    { name: 'Server', w: 66 },
    { name: 'Modem', w: 22 },
  ],
  baseRestW: 62,
  perDay: [],
  yesterday: null,
  week: null,
  battery: batteryBase(35.6, 36, 0.326, true),
};

const RECENT = {
  d7: { days: 6, split: { standby: 2.2, loss: 2, shift: 2.5, sun: 0 } },
  d14: { days: 10, split: { standby: 3.22, loss: 2.9, shift: 3.75, sun: 0 } },
};

function usage(u: UsageView, report?: unknown) {
  const s = openSettings({ nowMs: NOW });
  if (report !== undefined) s.page.lastShadow = { report };
  s.page.renderUsage(s.homey, u, []);
  return { s, base: s.byId('usageBase') };
}

describe('Inzicht, Apparaten: the battery itself in Sluipverbruik (0.5.4, idea 3)', () => {
  it('a row at its place by W, not in the number of the house', () => {
    const { base } = usage(USAGE);
    const rows = base
      .all()
      .filter(x => /^use-row|^use-batt$/.test(x.className))
      .map(x => read(x.textContent));
    expect(rows[0]).toContain('Server');
    expect(rows[1]).toBe(
      'Thuisaccu zelf36 W' +
        '± 312 kWh per jaar · ± € 102 per jaar' +
        '35,6 W gemeten × € 0,326 gemiddeld · apart, niet in het huisverbruik'
    );
    expect(rows[2]).toContain('Modem');
    expect(rows[3]).toContain(nl('settings.usage.base_rest'));
    // The number at the top stays the house.
    expect(text(base.querySelector('.ov-big')!)).toBe('150 W');
    const row = base.querySelector('#usageBatt')!;
    expect(row.querySelector('.ds-pair')).not.toBeNull();
  });

  it('first when it is the biggest; the setting and no meter said so', () => {
    const u = {
      ...USAGE,
      basePlugs: [{ name: 'Modem', w: 22 }],
      battery: batteryBase(null, 36, null, false),
    };
    const { base } = usage(u);
    const rows = base
      .all()
      .filter(x => /^use-row|^use-batt$/.test(x.className))
      .map(x => read(x.textContent));
    expect(rows[0]).toBe(
      'Thuisaccu zelf36 W' +
        '± 315 kWh per jaar' +
        '◐ 36 W uit Instellen, Accu, nog niet gemeten · ' +
        nl('settings.usage.base_batt_in')
    );
    expect(rows[1]).toContain('Modem');
  });

  it('without the battery or without a night: no row', () => {
    expect(
      usage({ ...USAGE, battery: null }).base.querySelector('#usageBatt')
    ).toBeNull();
    const none = usage({ ...USAGE, baseW: null }).base;
    expect(none.querySelector('#usageBatt')).toBeNull();
  });

  it('what the stand-by cost against what shifting earned net', () => {
    const { base } = usage(USAGE, { recent: RECENT });
    const learn = base.querySelector('#usageBattLearn')!;
    const t = text(learn);
    expect(t).toContain(
      'De accu staat altijd aan, ook als hij niets doet. In 10 dagen kostte dat € 3,22. ' +
        'Dat is meer dan het verschuiven netto opleverde (€ 3,75 − € 2,90 = € 0,85).'
    );
    const rows = learn.querySelectorAll('.cost-row').map(text);
    expect(rows).toEqual(['stand-by€ 3,22', 'verschuiven netto€ 0,85']);
    const fills = learn.querySelectorAll('.cost-fill').map(x => x.style.width);
    expect(fills[0]).toBe('100%');
    expect(Number.parseFloat(fills[1]!)).toBeCloseTo((0.85 / 3.22) * 100, 1);
  });

  it('shifting earned more, or lost: said as it is', () => {
    const more = {
      d14: { days: 3, split: { standby: 0.9, loss: 1, shift: 3, sun: 0 } },
    };
    expect(text(usage(USAGE, { recent: more }).base)).toContain(
      'Het verschuiven leverde netto meer op: € 3,00 − € 1,00 = € 2,00.'
    );
    const lost = {
      d7: { days: 4, split: { standby: 1.5, loss: 1.2, shift: 0.9, sun: 0 } },
    };
    expect(text(usage(USAGE, { recent: lost }).base)).toContain(
      '(€ 0,90 − € 1,20 = − € 0,30)'
    );
  });

  it('only with the numbers; filled when the report comes later', () => {
    const { s, base } = usage(USAGE);
    const learn = base.querySelector('#usageBattLearn')!;
    expect(text(learn)).toBe('');
    // A day without a split, or one day only: nothing.
    s.page.lastShadow = {
      report: {
        recent: {
          d14: { days: 10, split: null },
          d7: { days: 1, split: RECENT.d7.split },
        },
      },
    };
    s.page.fillBaseBattLearn(s.homey);
    expect(text(learn)).toBe('');
    s.page.lastShadow = { report: { recent: RECENT } };
    s.page.fillBaseBattLearn(s.homey);
    expect(text(learn)).toContain('In 10 dagen kostte dat € 3,22.');
  });
});
