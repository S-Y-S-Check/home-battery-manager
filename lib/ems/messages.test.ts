import { describe, expect, it } from 'vitest';
import { daysIn } from '../report/period';
import { addDays } from '../roles/battery-periods';
import type { WeekStart } from '../week';
import type { EvalDay } from './evaluate';
import { feedInUse, homeyFormula, paysMoreByDay } from './feed-in';
import {
  blockWords,
  dayReportText,
  dayText,
  DEFAULT_NOTIFY,
  dueDay,
  dueExportReminder,
  duePlanHour,
  dueWeek,
  nextWeekReport,
  exportReminderSupplierText,
  exportReminderText,
  planChanged,
  planSummaryText,
  previousWhen,
  readNotify,
  readSent,
  weekReportText,
  type SentState,
} from './messages';

describe('the end of net metering (0.4.22)', () => {
  type Rule = { text: string | null; usable: boolean };
  const saldering: Rule = { text: '[[importPrice]] + 0', usable: false };
  const zonneplan: Rule = { text: '[[price]] * 1.1 + 0.02', usable: true };

  it('reminds once, from the report hour of the end date on', () => {
    const due = (
      sent: object,
      date: string,
      hour: number,
      rule: Rule = saldering
    ) => dueExportReminder(sent, date, hour, 7, '2027-01-01', rule);
    expect(due({}, '2026-12-31', 9)).toBe(false);
    expect(due({}, '2027-01-01', 6)).toBe(false);
    expect(due({}, '2027-01-01', 7)).toBe(true);
    // Installed later, or the app was off that morning: still once.
    expect(due({}, '2027-01-05', 12)).toBe(true);
    expect(due({ exportEnd: '2027-01-01' }, '2027-01-02', 9)).toBe(false);
    // A formula on the market price is set: nothing to remind.
    expect(due({}, '2027-01-01', 9, zonneplan)).toBe(false);
    // No formula in Homey Energie at all: the fixed price is the setting.
    expect(due({}, '2027-01-01', 9, { text: null, usable: false })).toBe(false);
    expect(
      dueExportReminder({}, '2027-01-01', 9, 7, 'nonsense', saldering)
    ).toBe(false);
  });

  it('says what to do, with the example and the fixed price', () => {
    const t = exportReminderText('2027-01-01', '[[importPrice]] + 0', 0.05);
    expect(t).toBe(
      'Sinds 01-01-2027 krijg je voor teruglevering wat je leverancier betaalt. Kies je leverancier in de Rekenhulp bij Instellen, Stroomcontract, dan rekent de app teruglevering meteen goed. Tot dan rekent de app met een vaste € 0,05 per kWh (kaart Tarief). Homey Energie rekent teruglevering nog met de inkoopprijs ([[importPrice]] + 0); zet in de Homey-app bij Energie → stroomprijs de teruglevering op de marktprijs met de vergoeding van je leverancier (voorbeeld Zonneplan 2027 overdag: {{ ([[price]] + 0.0165) * 1.1 }}).'
    );
    expect(exportReminderText('2027-01-01', '[[spot]] * 2', 0.07)).toMatch(
      /met een formule die de app niet kan gebruiken \(\[\[spot\]\] \* 2\)/
    );
  });

  it('0.4.27: with the supplier chosen in the app, only Homey Energie is left', () => {
    expect(
      exportReminderSupplierText(
        '2027-01-01',
        '[[importPrice]] + 0',
        'Zonneplan',
        '{{ ([[price]] + 0.0165) * 1.1 }}'
      )
    ).toBe(
      'Sinds 01-01-2027 krijg je voor teruglevering wat je leverancier betaalt. De app rekent teruglevering al goed, met de regels van Zonneplan. Wil je dat Homey Energie ook klopt? Zet in de Homey-app bij Energie → stroomprijs de teruglevering op {{ ([[price]] + 0.0165) * 1.1 }}; nu staat er nog [[importPrice]] + 0. Dan kloppen ook de bedragen in Homey.'
    );
  });

  it('0.4.27: says that Homey shows too much at night when the supplier pays more by day', () => {
    const text = (supplier: string): string => {
      const { rule, name } = feedInUse({ supplier })!;
      return exportReminderSupplierText(
        '2027-01-01',
        '[[importPrice]] + 0',
        name,
        homeyFormula(rule),
        paysMoreByDay(rule)
      );
    };
    expect(text('zonneplan')).toContain(
      '{{ ([[price]] + 0.0165) * 1.1 }}; nu staat er nog [[importPrice]] + 0. Dan kloppen de bedragen in Homey overdag. ’s Avonds en ’s nachts toont Homey iets te veel, omdat het maar één formule voor dag en nacht kent.'
    );
    expect(text('budget')).toContain(
      'Dan kloppen de bedragen in Homey overdag.'
    );
    // Day and night the same: Homey's amounts are right all day.
    for (const supplier of ['oxxio', 'tibber', 'eneco']) {
      expect(text(supplier)).toMatch(
        / }}; nu staat er nog .*\. Dan kloppen ook de bedragen in Homey\.$/
      );
    }
  });
});

/** A worked-out day: 10 kWh used, round numbers. */
function day(date: string, over: Partial<EvalDay> = {}): EvalDay {
  return {
    v: 3,
    date,
    quarters: 96,
    planned: 96,
    prices: 'Power by the Hour (opgenomen)',
    socStart: 40,
    measured: { cost: 3.9, net: 3.8, socEnd: 40 },
    scripts: { cost: 3.9, net: 3.8, socEnd: 40 },
    app: { cost: 3.7, net: 3.6, socEnd: 40 },
    self: { cost: 3.8, net: 3.7, socEnd: 40 },
    none: { cost: 3.4 },
    houseKwh: 10,
    meanPrice: 0.35,
    store: {
      outKwh: 2.4,
      costPerKwh: 0.29,
      valuePerKwh: 0.41,
      endKwh: 1,
      endCostEur: 0.3,
    },
    reservePct: 30,
    ...over,
  };
}

describe('readNotify (0.4.6)', () => {
  it('gives the defaults for nothing or nonsense', () => {
    expect(readNotify(undefined)).toEqual(DEFAULT_NOTIFY);
    expect(readNotify('x')).toEqual(DEFAULT_NOTIFY);
    expect(readNotify({ kinds: 5, planHours: 'x', reportHour: 25 })).toEqual(
      DEFAULT_NOTIFY
    );
  });

  it('takes what is well formed, per kind and per field', () => {
    const s = readNotify({
      kinds: {
        plan: { timeline: true },
        problem: { flow: false },
        steer: 'x',
        bogus: { timeline: true },
      },
      planHours: [20, 8, 8, 24, 7.5, -1, 12],
      reportHour: 6,
    });
    expect(s.kinds.plan).toEqual({ timeline: true, flow: false });
    expect(s.kinds.problem).toEqual({ timeline: true, flow: false });
    expect(s.kinds.steer).toEqual(DEFAULT_NOTIFY.kinds.steer);
    expect(s.planHours).toEqual([8, 12, 20]);
    expect(s.reportHour).toBe(6);
    expect((s.kinds as Record<string, unknown>).bogus).toBeUndefined();
    // No plan hours at all is a choice too.
    expect(readNotify({ planHours: [] }).planHours).toEqual([]);
  });

  it('leaves the defaults themselves alone', () => {
    const s = readNotify({ kinds: { plan: { timeline: true } } });
    s.planHours.push(3);
    expect(DEFAULT_NOTIFY.kinds.plan.timeline).toBe(false);
    expect(DEFAULT_NOTIFY.planHours).toEqual([8, 20]);
  });
});

describe('texts', () => {
  it('writes a date as weekday and day-month', () => {
    expect(dayText('2026-12-10')).toBe('do 10-12');
    expect(dayText('2026-12-07')).toBe('ma 07-12');
    expect(dayText('nonsense')).toBe('nonsense');
  });

  it('puts a plan block in words', () => {
    expect(blockWords('05-12 00:30-05:00 G1200 80%', 30, 36)).toEqual({
      day: '05-12',
      text: '00:30–05:00 laadt de accu met 1.200 W uit het net, tot 80 %',
      soc: 80,
    });
    // 0.4.27: held back by the group of the battery.
    // 0.6.9: a full battery is not charging (`plan-show.ts`).
    expect(blockWords('24-12 00:15-08:00 G2400 100% f', 0, 100)).toEqual({
      day: '24-12',
      text: '00:15–08:00 is de accu vol; het huis gebruikt stroom uit het net',
      soc: 100,
    });
    expect(
      blockWords('24-12 16:00-00:00 G2400 100% f', 0, 100, 'en')?.text
    ).toBe(
      '16:00–24:00 the battery is full; the house uses power from the grid'
    );
    expect(blockWords('05-12 00:30-05:00 G2400 80% c1100x4', 30, 36)).toEqual({
      day: '05-12',
      text: '00:30–05:00 laadt de accu met 2.400 W uit het net, tot 80 %. Een uur daarvan laadt hij langzamer, op zijn laagst 1.100 W, om de groep in de meterkast te sparen',
      soc: 80,
    });
    // By the user's own limit (Peak shaving).
    expect(
      blockWords('05-12 00:30-05:00 G2400 80% p1450x4', 30, 36)?.text
    ).toContain(
      'Een uur daarvan laadt hij langzamer, op zijn laagst 1.450 W, om onder jouw grens te blijven (Pieken afvlakken)'
    );
    expect(
      blockWords('05-12 00:30-05:00 G2400 80% c0x1', 30, 36)?.text
    ).toContain(
      '15 minuten daarvan stopt hij soms even, om de groep in de meterkast te sparen'
    );
    expect(blockWords('05-12 17:00-19:00 D800 40%', 30, 80)?.text).toBe(
      '17:00–19:00 levert de accu 800 W, tot 40 %'
    );
    expect(blockWords('05-12 09:00-12:00 SELF 50%', 30, 80)?.text).toBe(
      '09:00–12:00 helpt de accu het huis (NOM) en eindigt op 50 %'
    );
    // Holding near the reserve is holding the reserve.
    expect(blockWords('05-12 22:00-23:00 HOLD 31%', 30, 31)?.text).toBe(
      '22:00–23:00 bewaart de accu zijn noodstroomreserve van 30 % en levert niets (stand 31 %)'
    );
    // Higher up, and rising: the sun on the battery charges it.
    expect(blockWords('05-12 12:00-14:00 HOLD 60%', 30, 50)?.text).toBe(
      '12:00–14:00 levert de accu niets; de zon laadt hem bij tot 60 %'
    );
    expect(blockWords('05-12 12:00-14:00 HOLD 32%', 30, 30)?.text).toBe(
      '12:00–14:00 bewaart de accu zijn noodstroomreserve van 30 %; de zon laadt hem bij tot 32 %'
    );
    // 0.4.28: midnight at the end, and a whole day.
    expect(blockWords('15-12 18:30-00:00 SELF 10%', null, 18)?.text).toBe(
      '18:30–24:00 helpt de accu het huis (NOM) en eindigt op 10 %'
    );
    expect(blockWords('16-12 00:00-00:00 SELF 10%', null, 10)?.text).toBe(
      'De hele dag helpt de accu het huis (NOM) en eindigt op 10 %'
    );
    expect(blockWords('x', 30, 50)).toBeNull();
  });

  it('P20: a self-consumption block that stands empty at the minimum', () => {
    expect(
      blockWords('15-12 19:00-00:00 SELF 10%', null, 10, 'nl', 10)?.text
    ).toBe(
      '19:00–24:00 staat de accu op zijn minimum (10 %); het huis gebruikt stroom uit het net'
    );
    expect(
      blockWords('16-12 00:00-00:00 SELF 10%', null, 10.6, 'en', 10)?.text
    ).toBe(
      'All day the battery is at its minimum (10 %); the house uses power from the grid'
    );
    // Used until empty, or no minimum known: as before.
    expect(
      blockWords('15-12 18:30-00:00 SELF 10%', null, 18, 'nl', 10)?.text
    ).toBe('18:30–24:00 helpt de accu het huis (NOM) en eindigt op 10 %');
    expect(blockWords('15-12 19:00-00:00 SELF 10%', null, 10)?.text).toBe(
      '19:00–24:00 helpt de accu het huis (NOM) en eindigt op 10 %'
    );
  });

  it('sums up the plan in the evening: today, tomorrow, changed, the sun', () => {
    const text = planSummaryText({
      hm: '20:02',
      today: '10-12',
      soc: 46.4,
      res: 30,
      blocks:
        '10-12 20:00-23:00 SELF 31% · 10-12 23:00-00:00 HOLD 31% · 11-12 00:00-05:00 G1200 80% · 11-12 05:00-09:00 SELF 50%',
      previousBlocks: '10-12 16:00-22:00 SELF 35% · 10-12 22:00-23:00 HOLD 35%',
      previousWhen: '16:01',
      withTomorrow: true,
      mode: 'shadow',
      sun: { expectedKwh: 1.23, measuredKwh: 0.98 },
    });
    expect(text).toBe(
      '20:02 – De accu is 46 % vol; daarvan blijft 30 % bewaard voor noodstroom. ' +
        'Vandaag: 20:00–23:00 helpt de accu het huis (NOM) en eindigt op 31 %. 23:00–24:00 bewaart hij zijn noodstroomreserve van 30 % en levert niets (stand 31 %). ' +
        'Morgen: 00:00–05:00 laadt de accu met 1.200 W uit het net, tot 80 %. 05:00–09:00 helpt hij het huis (NOM) en eindigt op 50 %. ' +
        'Het plan is aangepast sinds het bericht van 16:01. ' +
        'De zon gaf vandaag 1,0 kWh: 80 % van de verwachte 1,2 kWh. ' +
        'De app rekent mee, maar stuurt de accu niet (Schaduw).'
    );
  });

  it('sums up the plan in the morning: no tomorrow, the sun expected', () => {
    const blocks = '10-12 08:00-12:00 SELF 40% · 11-12 00:00-05:00 G600 60%';
    const text = planSummaryText({
      hm: '08:01',
      today: '10-12',
      soc: null,
      res: null,
      blocks,
      // Of yesterday evening, longer and with another expected charge.
      previousBlocks:
        '09-12 20:00-00:00 HOLD 60% · 10-12 00:00-12:00 SELF 35% · 11-12 00:00-05:00 G600 58%',
      previousWhen: 'gisteren om 20:02',
      withTomorrow: false,
      mode: 'live',
      sun: { expectedKwh: 2.5, measuredKwh: null },
    });
    expect(text).toBe(
      '08:01 – De stand van de accu is nu onbekend. ' +
        'Vandaag: 08:00–12:00 helpt de accu het huis (NOM) en eindigt op 40 %. ' +
        'Vandaag wordt 2,5 kWh zonnestroom verwacht. ' +
        'De app stuurt de accu (Live).'
    );
    expect(
      planSummaryText({
        hm: '23:50',
        today: '10-12',
        soc: 30,
        res: 0,
        blocks: '11-12 00:00-05:00 G600 60%',
        previousBlocks: null,
        previousWhen: null,
        withTomorrow: false,
        mode: 'off',
      })
    ).toBe(
      '23:50 – De accu is 30 % vol. Voor de rest van vandaag staat er niets meer gepland. De app staat uit en stuurt de accu niet.'
    );
  });

  it('0.4.28: says the plan changed only when it did', () => {
    // 14-12 20:01 and 15-12 08:01: the same plan, seen twelve hours later.
    const evening =
      '14-12 20:00-00:00 SELF 45% · 15-12 00:00-02:00 G1200 80% · 15-12 02:00-10:15 SELF 55% · 15-12 10:15-14:30 HOLD 55% · 15-12 14:30-00:00 SELF 12%';
    const morning =
      '15-12 08:00-10:15 SELF 52% · 15-12 10:15-14:30 HOLD 53% · 15-12 14:30-00:00 SELF 10%';
    expect(planChanged(evening, morning)).toBe(false);
    expect(planChanged(evening, evening)).toBe(false);
    // Tomorrow's prices came in: longer, the common part the same.
    const afternoon =
      '15-12 13:00-14:30 HOLD 53% · 15-12 14:30-00:00 SELF 10% · 16-12 00:00-04:00 G2400 90% · 16-12 04:00-00:00 SELF 20%';
    expect(planChanged(morning, afternoon)).toBe(false);
    // The same block moved, and another charging power.
    expect(
      planChanged(
        afternoon,
        '15-12 16:00-00:00 SELF 10% · 16-12 00:00-01:00 SELF 10% · 16-12 01:00-05:00 G2400 90% · 16-12 05:00-00:00 SELF 20%'
      )
    ).toBe(true);
    expect(planChanged(afternoon, '16-12 00:00-04:00 G1200 60% c1100x4')).toBe(
      true
    );
    // Nothing in common (two days later), no blocks, an unreadable one.
    expect(planChanged(morning, '17-12 08:00-12:00 HOLD 40%')).toBe(false);
    expect(planChanged(morning, '')).toBe(false);
    expect(planChanged('x', morning)).toBe(false);
  });

  it('0.4.28: says when the previous message was, with the day', () => {
    const at = (plan?: string, planHm: string | undefined = '20:01') =>
      previousWhen({ ...(plan ? { plan } : {}), planHm }, '2026-12-15');
    expect(at('2026-12-15 13')).toBe('20:01');
    expect(at('2026-12-14 20')).toBe('gisteren om 20:01');
    expect(at('2026-12-13 20')).toBe('zondag 13-12 om 20:01');
    expect(
      previousWhen({ plan: '2026-12-31 20', planHm: '20:01' }, '2027-01-01')
    ).toBe('gisteren om 20:01');
    // A row without the date or the time.
    expect(at()).toBeNull();
    expect(at('20:01')).toBeNull();
    expect(previousWhen({ plan: '2026-12-14 20' }, '2026-12-15')).toBeNull();
    const text = (when: string | null): string =>
      planSummaryText({
        hm: '08:01',
        today: '15-12',
        soc: 50,
        res: null,
        blocks: '15-12 08:00-12:00 SELF 40%',
        previousBlocks:
          '14-12 20:00-00:00 SELF 60% · 15-12 00:00-12:00 HOLD 60%',
        previousWhen: when,
        withTomorrow: false,
        mode: 'live',
      });
    expect(text('gisteren om 20:01')).toContain(
      ' Het plan is aangepast sinds het bericht van gisteren om 20:01. '
    );
    expect(text(null)).toContain(
      ' Het plan is aangepast sinds het vorige bericht. '
    );
  });

  it('reports yesterday: what a kWh cost and the stored power', () => {
    expect(dayReportText(day('2026-12-10'))).toBe(
      'Gisteren (donderdag 10-12) kostte je stroom gemiddeld € 0,380 per kWh, over 10,0 kWh verbruik (gemeten, met de accu meegerekend). ' +
        'Zonder accu was dat € 0,340 geweest, met alleen zelfconsumptie € 0,370. ' +
        'Het plan van de app kwam uit op € 0,360 (berekend). ' +
        'De stroomprijs zelf was over de hele dag gemiddeld € 0,350, los van wanneer je iets gebruikte. ' +
        'De accu leverde 2,4 kWh voor € 0,290 per kWh, inclusief laden, verlies en stand-by. ' +
        'Uit het net had die stroom toen € 0,410 per kWh gekost.'
    );
    // Not measured, nothing out of the battery: only the ways worked out.
    expect(
      dayReportText(
        day('2026-12-10', {
          measured: null,
          store: { ...day('x').store!, costPerKwh: null, valuePerKwh: null },
        })
      )
    ).toBe(
      'Gisteren (donderdag 10-12) kostte een kWh met de app € 0,360, over 10,0 kWh verbruik (berekend, niet gemeten). ' +
        'Zonder accu was dat € 0,340 geweest, met alleen zelfconsumptie € 0,370. ' +
        'De stroomprijs zelf was over de hele dag gemiddeld € 0,350, los van wanneer je iets gebruikte.'
    );
    // Without the house's use (before 0.4.4): the net cost only.
    expect(dayReportText(day('2026-12-10', { houseKwh: 0 }))).toBe(
      'Gisteren (donderdag 10-12) kostte je stroom netto € 3,80.'
    );
  });

  it('the price itself: of the measured hours, and every day the same', () => {
    expect(dayReportText(day('2026-12-10', { quarters: 28 }))).toContain(
      'De stroomprijs zelf was over de uren met gegevens gemiddeld € 0,350'
    );
    // Measured whole, without a plan for all of it: still the whole day.
    expect(dayReportText(day('2026-12-10', { planned: 60 }))).toContain(
      'over de hele dag'
    );
    const week = [7, 8, 9, 10, 11, 12].map(d =>
      day(`2026-12-${String(d).padStart(2, '0')}`, { meanPrice: 0.2 })
    );
    // One dear day with a lot of use: the price itself does not know that.
    week.push(day('2026-12-13', { meanPrice: 0.5, houseKwh: 60 }));
    expect(weekReportText(week)).toContain(
      'De stroomprijs zelf was gemiddeld € 0,243.'
    );
  });

  it('reports the week: per kWh over the days, and the difference in euros', () => {
    const week = [7, 8, 9, 10, 11, 12, 13].map(d =>
      day(`2026-12-${String(d).padStart(2, '0')}`)
    );
    expect(weekReportText(week)).toBe(
      'Week 07-12 t/m 13-12 (7 dagen): met de app was je € 1,40 duurder uit dan zonder accu, maar € 0,70 goedkoper dan met alleen zelfconsumptie. ' +
        'Een kWh kostte € 0,380 (gemeten; de app had € 0,360 berekend). ' +
        'Zonder accu was dat € 0,340 geweest, met alleen zelfconsumptie € 0,370. ' +
        'De stroomprijs zelf was gemiddeld € 0,350. Je gebruikte 70,0 kWh.'
    );
    // One day not measured: the week is not measured either.
    const mixed = [...week];
    mixed[2] = day('2026-12-09', { measured: null });
    expect(weekReportText(mixed)).toMatch(
      /Een kWh kostte met de app € 0,360 \(berekend, niet gemeten\)/
    );
    // 0.4.28: Sunday had 83 of its 96 quarters, it does not count.
    const short = [...week];
    short[6] = day('2026-12-13', { quarters: 83, planned: 83 });
    expect(weekReportText(short)).toMatch(
      /Week 07-12 t\/m 12-12 \(6 dagen\).*Je gebruikte 60,0 kWh\.$/
    );
    expect(weekReportText(short.slice(6))).toBeNull();
    // Equal: "net zo duur".
    expect(
      weekReportText([
        day('2026-12-07', { self: { cost: 3.7, net: 3.6, socEnd: 40 } }),
      ])
    ).toMatch(/en net zo duur uit als met alleen zelfconsumptie/);
    expect(weekReportText([])).toBeNull();
    expect(weekReportText([day('2026-12-07', { houseKwh: 0 })])).toBeNull();
  });

  it('0.7.2: a week in Schaduw is told as a plan, not as what the app did', () => {
    const week = [7, 8, 9, 10, 11].map(d =>
      day(`2026-12-${String(d).padStart(2, '0')}`)
    );
    const said = weekReportText(week, 'nl', false)!;
    expect(said).toContain(
      'Week 07-12 t/m 11-12 (5 dagen): op papier, want de app stuurde niet: met zijn plan was je € 1,00 duurder uit geweest dan zonder accu, en € 0,50 goedkoper dan met alleen zelfconsumptie. ' +
        'Een kWh kostte € 0,380 (gemeten; de app had € 0,360 berekend).'
    );
    expect(said).not.toContain('met de app was je');
    expect(weekReportText(week, 'en', false)).toContain(
      'on paper, as the app did not steer: with its plan you would have paid € 1.00 more than without a battery, and € 0.50 less than with self-consumption only.'
    );
    const one = day('2026-12-07', {
      self: { cost: 3.7, net: 3.6, socEnd: 40 },
      measured: null,
    });
    expect(weekReportText([one], 'nl', false)).toMatch(
      /en net zo duur als met alleen zelfconsumptie\. Een kWh had dan € 0,360 gekost \(berekend, niet gemeten\)\./
    );
  });
});

describe('when a message is due', () => {
  const on = readNotify({
    kinds: { plan: { timeline: true } },
    planHours: [8, 20],
    reportHour: 7,
  });

  it('the plan summary: at a chosen hour, in its first half hour, once', () => {
    expect(duePlanHour(on, {}, '2026-12-10', 8, 2)).toBe('2026-12-10 08');
    expect(duePlanHour(on, {}, '2026-12-10', 8, 30)).toBeNull();
    expect(duePlanHour(on, {}, '2026-12-10', 9, 2)).toBeNull();
    expect(
      duePlanHour(on, { plan: '2026-12-10 08' }, '2026-12-10', 8, 17)
    ).toBeNull();
    expect(
      duePlanHour(on, { plan: '2026-12-10 08' }, '2026-12-10', 20, 2)
    ).toBe('2026-12-10 20');
    // Off on both (the default): never.
    expect(duePlanHour(DEFAULT_NOTIFY, {}, '2026-12-10', 8, 2)).toBeNull();
  });

  it('the day report: from the report hour on, once a day', () => {
    expect(dueDay(on, {}, '2026-12-10', 6)).toBe(false);
    expect(dueDay(on, {}, '2026-12-10', 7)).toBe(true);
    expect(dueDay(on, {}, '2026-12-10', 15)).toBe(true);
    expect(dueDay(on, { day: '2026-12-10' }, '2026-12-10', 8)).toBe(false);
    expect(dueDay(on, { day: '2026-12-09' }, '2026-12-10', 8)).toBe(true);
    const off = readNotify({
      kinds: { day: { timeline: false, flow: false } },
    });
    expect(dueDay(off, {}, '2026-12-10', 8)).toBe(false);
  });

  describe('the week report: after a week, from the report hour on, once', () => {
    const due = (
      sent: SentState,
      date: string,
      hour: number,
      start: WeekStart,
      s = on
    ): string | null => {
      const w = dueWeek(s, sent, date, hour, start);
      return w && `${w.no} ${w.from} ${w.to}${w.late ? ' late' : ''}`;
    };
    const W50 = '2026-W50 2026-12-07 2026-12-13';
    const S50 = '2026-W50 2026-12-06 2026-12-12';
    const S51 = '2026-W51 2026-12-13 2026-12-19';

    it('from Monday: on Monday (as before 0.6.3)', () => {
      expect(due({}, '2026-12-14', 7, 1)).toBe(W50);
      expect(due({}, '2026-12-14', 6, 1)).toBeNull();
      expect(due({}, '2026-12-15', 9, 1)).toBeNull();
      expect(due({ week: '2026-12-14' }, '2026-12-14', 9, 1)).toBeNull();
      const off = readNotify({
        kinds: { week: { timeline: false, flow: false } },
      });
      expect(due({}, '2026-12-14', 9, 1, off)).toBeNull();
      expect(nextWeekReport(off, {}, '2026-12-14', 9, 1)).toBeNull();
    });

    it('from Sunday: on Sunday', () => {
      expect(due({}, '2026-12-13', 7, 0)).toBe(S50);
      expect(due({}, '2026-12-13', 6, 0)).toBeNull();
      expect(due({}, '2026-12-14', 9, 0)).toBeNull();
      expect(due({ week: '2026-12-13' }, '2026-12-13', 9, 0)).toBeNull();
      expect(due({ week: '2026-12-13' }, '2026-12-20', 7, 0)).toBe(S51);
    });

    it('a day the app was off: up to three days later, not after longer', () => {
      for (const [start, before, first] of [
        [1, '2026-12-07', '2026-12-14'],
        [0, '2026-12-06', '2026-12-13'],
      ] as const) {
        const sent = { week: before };
        const want = start === 1 ? W50 : S50;
        expect(due(sent, addDays(first, 1), 7, start)).toBe(`${want} late`);
        expect(due(sent, addDays(first, 1), 6, start)).toBeNull();
        expect(due(sent, addDays(first, 3), 23, start)).toBe(`${want} late`);
        expect(due(sent, addDays(first, 4), 7, start)).toBeNull();
        // Not told for weeks (the kind was off, say): not in the middle.
        const old = { week: addDays(before, -7) };
        expect(due(old, addDays(first, 1), 7, start)).toBeNull();
        expect(due(old, first, 7, start)).toBe(want);
      }
    });

    it('a changed setting does not tell the same week again', () => {
      // Sent on Monday 21-12 about 14 to 20 December (0.6.2 or later).
      const sent = { week: '2026-12-21' };
      for (const d of ['2026-12-21', '2026-12-22', '2026-12-26']) {
        expect(due(sent, d, 12, 0)).toBeNull();
        expect(due(sent, d, 12, 1)).toBeNull();
      }
      expect(due(sent, '2026-12-27', 7, 0)).toBe(
        '2026-W52 2026-12-20 2026-12-26'
      );
      expect(due(sent, '2026-12-28', 7, 1)).toBe(
        '2026-W52 2026-12-21 2026-12-27'
      );
      // Told on Sunday 27-12, then back to Monday: that week is done.
      const sunday = { week: '2026-12-27' };
      expect(due(sunday, '2026-12-28', 7, 1)).toBeNull();
      expect(due(sunday, '2027-01-04', 7, 1)).toBe(
        '2026-W53 2026-12-28 2027-01-03'
      );
    });

    it('changed on the day itself, before and after the report hour', () => {
      const sent = { week: '2026-12-14' };
      // Sunday 20-12, 06:00: to Sunday, so today at 07:00.
      expect(nextWeekReport(on, sent, '2026-12-20', 6, 0)).toEqual({
        date: '2026-12-20',
        from: '2026-12-13',
        to: '2026-12-19',
        gap: null,
      });
      expect(nextWeekReport(on, sent, '2026-12-20', 21, 0)?.date).toBe(
        '2026-12-20'
      );
      // Back before it went out: tomorrow, as always.
      expect(nextWeekReport(on, sent, '2026-12-20', 6, 1)).toEqual({
        date: '2026-12-21',
        from: '2026-12-14',
        to: '2026-12-20',
        gap: null,
      });
      // Monday 21-12, 06:00: to Sunday; yesterday's is told a day late.
      expect(nextWeekReport(on, sent, '2026-12-21', 6, 0)).toMatchObject({
        date: '2026-12-21',
        from: '2026-12-13',
        to: '2026-12-19',
      });
    });

    it('when the next one comes: the owner on Tuesday 22 December', () => {
      const sent = { week: '2026-12-21' };
      expect(nextWeekReport(on, sent, '2026-12-22', 10, 0)).toEqual({
        date: '2026-12-27',
        from: '2026-12-20',
        to: '2026-12-26',
        gap: null,
      });
      expect(nextWeekReport(on, sent, '2026-12-22', 10, 1)).toEqual({
        date: '2026-12-28',
        from: '2026-12-21',
        to: '2026-12-27',
        gap: null,
      });
      // Nothing told yet: the first day of the next week.
      expect(nextWeekReport(on, {}, '2026-12-22', 10, 1)?.date).toBe(
        '2026-12-28'
      );
    });

    it('from Sunday to Monday: the Sunday between two reports is named', () => {
      const sent = { week: '2026-12-27' };
      expect(nextWeekReport(on, sent, '2026-12-29', 10, 1)).toEqual({
        date: '2027-01-04',
        from: '2026-12-28',
        to: '2027-01-03',
        gap: { date: '2026-12-27', week: 52 },
      });
      expect(nextWeekReport(on, sent, '2026-12-29', 10, 0)?.gap).toBeNull();
    });

    // The worst over many random runs: days told twice by two reports after
    // each other, and days in a row that none told.
    it('random changes and days off: at most one day twice or never', () => {
      let seed = 7;
      const rnd = (): number => {
        seed = (seed * 1664525 + 1013904223) % 4294967296;
        return seed / 4294967296;
      };
      let twice = 0;
      let never = 0;
      let told = 0;
      for (let run = 0; run < 200; run++) {
        let start: WeekStart = rnd() < 0.5 ? 0 : 1;
        let sent: SentState = {};
        const changes = new Set(
          Array.from({ length: 1 + Math.floor(rnd() * 3) }, () =>
            Math.floor(rnd() * 84 * 24)
          )
        );
        const outages = run % 2 === 0;
        let off = 0;
        let last: string | null = null; // the last day that was told
        for (let h = 0; h < 84 * 24; h++) {
          if (outages && off === 0 && rnd() < 0.004) {
            off = 1 + Math.floor(rnd() * 47);
          }
          if (changes.has(h)) start = start === 1 ? 0 : 1;
          if (off > 0) {
            off--;
            continue;
          }
          const date = addDays('2026-11-02', Math.floor(h / 24));
          const w = dueWeek(on, sent, date, h % 24, start);
          if (w === null) continue;
          expect(w.to < date).toBe(true);
          if (last !== null) {
            const next = daysIn(last, w.from) - 1; // 1 = the day after
            twice = Math.max(twice, w.from <= last ? daysIn(w.from, last) : 0);
            never = Math.max(never, next - 1);
          }
          last = w.to;
          told++;
          sent = { ...sent, week: addDays(w.to, 1) };
        }
      }
      expect(told).toBeGreaterThan(200 * 10);
      expect({ twice, never }).toEqual({ twice: 1, never: 1 });
    });
  });

  it('reads what was sent, and nothing from nonsense', () => {
    expect(readSent(null)).toEqual({});
    expect(readSent('x')).toEqual({});
    expect(readSent('null')).toEqual({});
    expect(readSent('5')).toEqual({});
    expect(readSent('{"day":"2026-12-10"}')).toEqual({ day: '2026-12-10' });
  });
});

describe('0.4.7: advice and the why of the plan', () => {
  it('the big consumer advice is a kind of its own, off by default', () => {
    expect(DEFAULT_NOTIFY.kinds.advice).toEqual({
      timeline: false,
      flow: false,
    });
    expect(
      readNotify({ kinds: { advice: { flow: true } } }).kinds.advice
    ).toEqual({
      timeline: false,
      flow: true,
    });
  });

  it('the plan in words says why its first block that is not self-consumption', () => {
    const text = planSummaryText({
      hm: '20:02',
      today: '12-12',
      soc: 31,
      res: 30,
      blocks: '13-12 00:15-03:00 G1800 85%',
      previousBlocks: null,
      previousWhen: null,
      withTomorrow: true,
      mode: 'shadow',
      why: 'Waarom laden van 00:15 tot 03:00? Dat loont.',
    });
    expect(text).toContain(
      'Morgen: 00:15–03:00 laadt de accu met 1.800 W uit het net, tot 85 %. Waarom laden van 00:15 tot 03:00? Dat loont. De app rekent mee'
    );
  });
});
