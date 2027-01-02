import { describe, expect, it } from 'vitest';
import { messageHead } from '../../lib/app-name';
import { awayLang } from '../../lib/ems/away-text';
import { goodMomentText, type ApplianceView } from '../../lib/ems/appliances';
import type { EvalDay } from '../../lib/ems/evaluate';
import {
  BATTERY_GRID_LABEL,
  gridEventText,
  type GridEvent,
} from '../../lib/ems/grid-failover';
import {
  blockWords,
  dayReportText,
  dayText,
  exportReminderSupplierText,
  exportReminderText,
  foreignScheduleText,
  KIND_NAMES,
  MESSAGE_KINDS,
  planSummaryText,
  previousWhen,
  protectText,
  testMessageText,
  validWords,
  weekReportText,
  type PlanSummaryInput,
} from '../../lib/ems/messages';
import { doneText } from '../../lib/ems/run-watch';
import { messageLang, pick, textLang } from '../../lib/ems/text-lang';
import {
  hasYearMark,
  yearMark,
  yearReportText,
  yearTitle,
  type YearOverview,
} from '../../lib/ems/year-overview';
import { MESSAGE_START } from '../message-start';

/**
 * 0.5.8: the reports, the notices and the test message follow Homey's
 * language: Dutch when Homey is Dutch, English for every other language.
 * This test holds the English sentences, and fails when an English message
 * still has a Dutch word in it or does not start as a message does.
 *
 * Not in here yet (still Dutch only): the texts of Live and of the group
 * guard, and the "Waarom" sentence of the plan message.
 */

const AMS = 'Europe/Amsterdam';

/** Words that only a Dutch sentence has. */
const DUTCH =
  /\b(de|het|een|niet|geen|accu|laden|laadt|ontladen|vandaag|morgen|gisteren|zelfconsumptie|terugval|lukte|kwartier|kwartieren|uit|bij|voor|met|naar|sinds|is klaar|goed moment|netmeting|noodstroomreserve|vasthouden|saldering|teruglevering|leverancier|stroomprijs|kostte|goedkoper|duurder|dagen|dag|zon|gemeten|verwacht|verbruik|huis|proefmelding|melding|jaaroverzicht|let op|gelezen|geldig|tot|ma|di|wo|vr|za|zo)\b/i;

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

const WEEK = [7, 8, 9, 10, 11, 12, 13].map(d =>
  day(`2026-12-${String(d).padStart(2, '0')}`)
);

const PLAN: PlanSummaryInput = {
  hm: '20:02',
  today: '10-12',
  soc: 46.4,
  res: 30,
  blocks:
    '10-12 20:00-23:00 SELF 31% · 10-12 23:00-00:00 HOLD 31% · 11-12 00:00-05:00 G1200 80% c1100x4 · 11-12 05:00-09:00 D800 50%',
  previousBlocks: '10-12 16:00-22:00 SELF 35% · 10-12 22:00-23:00 HOLD 35%',
  previousWhen: '16:01',
  withTomorrow: true,
  mode: 'shadow',
  sun: { expectedKwh: 1.23, measuredKwh: 0.98 },
  why: 'Waarom laden? Dat loont.',
};
// 0.6.0: the English plan message has its "Why" sentence again; the reason
// comes in English from reasons.ts (blockReasons with 'en'), as here.
const WHY_EN = 'Why charge from 00:00 to 05:00? That pays off.';
const PLAN_EN: PlanSummaryInput = { ...PLAN, lang: 'en', why: WHY_EN };

const YEAR: YearOverview = {
  year: 2026,
  from: '2026-11-30',
  whole: false,
  span: 32,
  complete: true,
  energy: {
    days: 30,
    houseKwh: 412.4,
    sunKwh: 38.6,
    sunUsedPct: 95,
    gridInKwh: 441.2,
    gridOutKwh: 1.9,
    batteryOutKwh: 96,
    batteryPct: 73,
  },
  cost: {
    days: 25,
    missing: 7,
    houseKwh: 302,
    eur: 101.5,
    none: 108.25,
    cheapest: { date: '2026-12-09', eur: 2.98, houseKwh: 11 },
    dearest: { date: '2026-12-14', eur: 5.41, houseKwh: 14 },
  },
};

const T0 = Date.parse('2026-12-06T12:15:00Z');
const DISHWASHER: ApplianceView = {
  id: 'a',
  name: 'Dishwasher',
  role: 'shift',
  parent: null,
  className: 'dishwasher',
  learn: {
    n: 4,
    kwh: 1.95,
    quarters: 6,
    shape: [],
    peakW: 2685,
    startHours: Array<number>(24).fill(0),
    perWeek: 1,
    last: null,
  },
  advice: {
    startQ: 0,
    cost: 0.41,
    nowCost: 0.41,
    saving: 0,
    worstCost: 0.8,
    goodNow: true,
    startMs: T0,
    endMs: T0 + 6 * 900_000,
  },
  hours: null,
};

const EVENT: GridEvent = {
  kind: 'switch',
  from: 0,
  to: 1,
  problem: 'hanging',
  sinceMs: Date.parse('2026-12-16T13:10:00Z'),
  value: 512,
};

describe('the language of a message (0.5.8)', () => {
  it('Dutch for a Dutch Homey, English for every other language', () => {
    expect(textLang('nl')).toBe('nl');
    for (const l of ['en', 'de', 'fr', 'sv', '', null, undefined]) {
      expect(textLang(l)).toBe('en');
    }
    expect(pick('nl', 'ja', 'yes')).toBe('ja');
    expect(pick('en', 'ja', 'yes')).toBe('yes');
    // "Not at home" uses the same rule.
    expect(awayLang('de')).toBe('en');
    expect(awayLang('nl')).toBe('nl');
  });

  it('without a reader of the language the messages stay Dutch', () => {
    expect(messageLang(undefined)).toBe('nl');
    expect(messageLang(() => 'nl')).toBe('nl');
    expect(messageLang(() => 'en')).toBe('en');
    expect(messageLang(() => 'de')).toBe('en');
  });
});

describe('the English sentences', () => {
  it('a date, and when the previous plan message was', () => {
    expect(dayText('2026-12-10', 'en')).toBe('Thu 10-12');
    expect(dayText('2026-12-13', 'en')).toBe('Sun 13-12');
    expect(dayText('2026-12-10')).toBe('do 10-12');
    const sent = { plan: '2026-12-13 20', planHm: '20:01' };
    expect(previousWhen(sent, '2026-12-13', 'en')).toBe('20:01');
    expect(previousWhen(sent, '2026-12-14', 'en')).toBe('yesterday at 20:01');
    expect(previousWhen(sent, '2026-12-15', 'en')).toBe(
      'Sunday 13-12 at 20:01'
    );
    expect(validWords('2026-12-19 7:05', 'en')).toBe('Saturday 19-12 at 07:05');
  });

  it('a plan block', () => {
    const words = (b: string, res: number | null, prev: number | null) =>
      blockWords(b, res, prev, 'en')?.text;
    expect(words('11-12 00:00-05:00 G1200 80%', 30, 31)).toBe(
      '00:00–05:00 the battery charges from the grid at 1,200 W, up to 80 %'
    );
    expect(words('11-12 00:00-05:00 G1200 80% c1100x4', 30, 31)).toBe(
      '00:00–05:00 the battery charges from the grid at 1,200 W, up to 80 %. For an hour of that it charges more slowly, down to 1,100 W, to spare the circuit in the fuse box'
    );
    expect(words('11-12 00:00-05:00 G1200 80% c0x1', 30, 31)).toBe(
      '00:00–05:00 the battery charges from the grid at 1,200 W, up to 80 %. For 15 minutes of that it stops now and then, to spare the circuit in the fuse box'
    );
    expect(words('11-12 17:00-19:00 D800 40%', 30, 60)).toBe(
      '17:00–19:00 the battery supplies 800 W, down to 40 %'
    );
    expect(words('11-12 00:00-00:00 SELF 50%', 30, 50)).toBe(
      'All day the battery helps the house, keeps the meter near zero and ends at 50 %'
    );
    expect(words('11-12 23:00-00:00 HOLD 31%', 30, 31)).toBe(
      '23:00–24:00 the battery keeps its backup reserve of 30 % and supplies nothing (level 31 %)'
    );
    expect(words('11-12 10:00-12:00 HOLD 60%', 30, 50)).toBe(
      '10:00–12:00 the battery supplies nothing; the sun tops it up to 60 %'
    );
    expect(blockWords('nonsense', 30, 50, 'en')).toBeNull();
  });

  // 0.6.0: was "without the Why sentence for now"; it is back, on purpose.
  it('the plan summary, with its "Why" sentence', () => {
    expect(planSummaryText(PLAN_EN)).toBe(
      '20:02 – The battery is 46 % full; 30 % of that is kept for backup power. ' +
        'Today: 20:00–23:00 the battery helps the house, keeps the meter near zero and ends at 31 %. 23:00–24:00 it keeps its backup reserve of 30 % and supplies nothing (level 31 %). ' +
        'Tomorrow: 00:00–05:00 the battery charges from the grid at 1,200 W, up to 80 %. For an hour of that it charges more slowly, down to 1,100 W, to spare the circuit in the fuse box. 05:00–09:00 it supplies 800 W, down to 50 %. ' +
        `${WHY_EN} ` +
        'The plan has changed since the message from 16:01. ' +
        'The sun gave 1.0 kWh today: 80 % of the expected 1.2 kWh. ' +
        'The app plans but does not steer the battery (Shadow).'
    );
    // The Dutch one keeps its "Waarom".
    expect(planSummaryText(PLAN)).toContain(' Waarom laden? Dat loont. ');
    expect(planSummaryText({ ...PLAN, lang: 'nl' })).toBe(
      planSummaryText(PLAN)
    );
    expect(
      planSummaryText({
        ...PLAN_EN,
        why: null,
        soc: null,
        res: null,
        blocks: '',
        previousBlocks: null,
        mode: 'live',
        sun: { expectedKwh: 3.44, measuredKwh: null },
      })
    ).toBe(
      '20:02 – The battery level is unknown right now. Nothing more is planned for the rest of today. ' +
        '3.4 kWh of solar power is expected today. The app steers the battery (Live).'
    );
    expect(planSummaryText({ ...PLAN_EN, mode: 'off', sun: null })).toMatch(
      /changed since the message from 16:01\. The app is off and does not steer the battery\.$/
    );
  });

  it('the day report', () => {
    expect(dayReportText(day('2026-12-10'), 'en')).toBe(
      'Yesterday (Thursday 10-12) your power cost € 0.380 per kWh on average, over 10.0 kWh used (measured, with the battery counted in). ' +
        'Without a battery that would have been € 0.340, with self-consumption only € 0.370. ' +
        'The app’s plan came to € 0.360 (calculated). ' +
        'The electricity price itself averaged € 0.350 over the whole day, no matter when you used anything. ' +
        'The battery supplied 2.4 kWh for € 0.290 per kWh, including charging, losses and standby. ' +
        'From the grid that power would have cost € 0.410 per kWh at the time.'
    );
    expect(
      dayReportText(
        day('2026-12-10', {
          measured: null,
          store: { ...day('x').store!, costPerKwh: null, valuePerKwh: null },
        }),
        'en'
      )
    ).toBe(
      'Yesterday (Thursday 10-12) a kWh cost € 0.360 with the app, over 10.0 kWh used (calculated, not measured). ' +
        'Without a battery that would have been € 0.340, with self-consumption only € 0.370. ' +
        'The electricity price itself averaged € 0.350 over the whole day, no matter when you used anything.'
    );
    expect(dayReportText(day('2026-12-10', { houseKwh: 0 }), 'en')).toBe(
      'Yesterday (Thursday 10-12) your power cost € 3.80 net.'
    );
  });

  it('the week report', () => {
    expect(weekReportText(WEEK, 'en')).toBe(
      'Week 07-12 to 13-12 (7 days): with the app you paid € 1.40 more than without a battery, but € 0.70 less than with self-consumption only. ' +
        'A kWh cost € 0.380 (measured; the app had calculated € 0.360). ' +
        'Without a battery that would have been € 0.340, with self-consumption only € 0.370. ' +
        'The electricity price itself averaged € 0.350. You used 70.0 kWh.'
    );
    expect(
      weekReportText(
        [day('2026-12-07', { self: { cost: 3.7, net: 3.6, socEnd: 40 } })],
        'en'
      )
    ).toMatch(
      /\(1 day\): with the app you paid .*, and the same as with self-consumption only\./
    );
    expect(weekReportText([], 'en')).toBeNull();
  });

  it('the reminders at the end of net metering', () => {
    expect(
      exportReminderText('2027-01-01', '[[importPrice]] + 0', 0.05, 'en')
    ).toBe(
      'Since 01-01-2027 you get what your supplier pays for feed-in. Choose your supplier in the calculator under Set up, Power contract, and the app values feed-in correctly right away. Until then the app uses a fixed € 0.05 per kWh (card Tariff). Homey Energy still values feed-in at the import price ([[importPrice]] + 0); in the Homey app under Energy → electricity price, set feed-in to the market price including your supplier’s fee (example Zonneplan 2027 daytime: {{ ([[price]] + 0.0165) * 1.1 }}).'
    );
    expect(
      exportReminderText('2027-01-01', '[[spot]] * 2', 0.07, 'en')
    ).toMatch(/with a formula the app cannot use \(\[\[spot\]\] \* 2\)/);
    expect(
      exportReminderSupplierText(
        '2027-01-01',
        '[[importPrice]]',
        'your supplier',
        '{{ [[price]] * 1.1 }}',
        false,
        'en'
      )
    ).toBe(
      'Since 01-01-2027 you get what your supplier pays for feed-in. The app already values feed-in correctly, using your supplier’s rules. Want Homey Energy to be right too? In the Homey app under Energy → electricity price, set feed-in to {{ [[price]] * 1.1 }}; now it still says [[importPrice]]. Then the amounts in Homey are right too.'
    );
    expect(
      exportReminderSupplierText(
        '2027-01-01',
        '[[importPrice]]',
        'Zonneplan',
        '{{ [[price]] * 1.1 }}',
        true,
        'en'
      )
    ).toMatch(
      / }}; now it still says \[\[importPrice\]\]\. Then the amounts in Homey are right during the day\. In the evening and at night Homey shows a little too much, because it has only one formula for day and night\.$/
    );
  });

  it('the protection charge and the plan of Sunpura', () => {
    expect(protectText('06:10', 7.4, 1452.6, 'en')).toBe(
      '06:10 – The battery is at 7 % and is charging itself from the grid at 1,453 W. That is its own protection: below 8 % it tops itself up, even when the app asks for 0 W. It is not a fault, and no other app is steering.'
    );
    expect(
      foreignScheduleText('00:15', '00:10', '2026-12-20 00:00:00', false, 'en')
    ).toBe(
      // 0.6.0 (owner, 20-12): "the manufacturer's app", not the brand's
      // name for its app; "Sunpura AI" stays, it is the name of the mode.
      '00:15 – Please note: the manufacturer’s app is also sending a plan to the battery (read at 00:10, valid until Sunday 20-12 at 00:00). The battery follows the plan that came in last. Turn off Sunpura AI in the manufacturer’s app, then only this app steers.'
    );
    expect(foreignScheduleText('00:15', '00:10', null, true, 'en')).toMatch(
      /\(read at 00:10\)\. .*only this app steers\. Also set the choice “When the battery only follows your house” on the Steering tab to Self-consumption \(without AI\)\.$/
    );
  });

  it('the year overview', () => {
    expect(yearMark(2026, 'en')).toBe('Year overview 2026');
    expect(yearMark(2026)).toBe('Jaaroverzicht 2026');
    expect(yearTitle(YEAR, 'en')).toBe('Year overview 2026 (since 30-11)');
    expect(yearTitle({ ...YEAR, whole: true }, 'en')).toBe(
      'Year overview 2026'
    );
    expect(yearReportText(YEAR, 'en')).toBe(
      'Year overview 2026, from 30 November. ' +
        'The house used 412 kWh. The sun gave 38.6 kWh; you used 95 % of that yourself. ' +
        'You took 441 kWh from the grid and fed 1.9 kWh back. ' +
        'The battery supplied 96.0 kWh. That is 73 % of what went in, its own use included. ' +
        'These figures were measured on 30 of the 32 days. ' +
        'You paid € 101.50 for 302 kWh, € 0.336 per kWh on average (measured). ' +
        'That is € 6.75 less than without a battery (€ 108.25). ' +
        'The cheapest day was Wednesday 9 December (€ 2.98), the most expensive Monday 14 December (€ 5.41). ' +
        'Days in the costs: 25; 7 days do not count, because they were not measured completely or had no plan of the app yet.'
    );
    const bare = yearReportText(
      {
        ...YEAR,
        energy: {
          ...YEAR.energy!,
          days: 32,
          sunKwh: 0,
          batteryOutKwh: 0,
        },
        cost: { ...YEAR.cost!, none: 101.5, missing: 1 },
      },
      'en'
    );
    expect(bare).toContain(
      'Without a battery it would have been just as much.'
    );
    expect(bare).toContain('1 day does not count');
    expect(bare).not.toMatch(
      /The sun gave|The battery supplied|were measured on/
    );
    expect(
      yearReportText(
        { ...YEAR, cost: { ...YEAR.cost!, none: 90, missing: 0 } },
        'en'
      )
    ).toContain('€ 11.50 more than without a battery (€ 90.00).');
    expect(yearReportText({ ...YEAR, energy: null, cost: null }, 'en')).toBe(
      'Year overview 2026, from 30 November.'
    );
  });

  it('the year message is known again in both languages', () => {
    expect(hasYearMark({ text: yearReportText(YEAR, 'en') }, 2026)).toBe(true);
    expect(hasYearMark({ text: yearReportText(YEAR, 'nl') }, 2026)).toBe(true);
    expect(hasYearMark({ text: yearReportText(YEAR, 'en') }, 2025)).toBe(false);
    expect(hasYearMark({ text: 'week (tijdlijn): something else' }, 2026)).toBe(
      false
    );
  });

  it('a good moment and a run that is done', () => {
    expect(goodMomentText(DISHWASHER, AMS, 'en')).toBe(
      'Good moment for Dishwasher: starting now costs ± € 0.41 per run ' +
        '(done ± 14:45). At the most expensive moment of the coming hours that is € 0.80.'
    );
    expect(goodMomentText({ ...DISHWASHER, advice: null }, AMS, 'en')).toBe(
      'Now is a good moment to start Dishwasher.'
    );
    const done = { startMs: 0, endMs: 0, kwh: 1.25, minutes: 92, peakW: 2000 };
    expect(doneText('Washing machine', done, 'en')).toBe(
      'Washing machine is done. It ran for 1 h 32 min and used 1.25 kWh.'
    );
    expect(doneText('Washing machine', { ...done, minutes: 45 }, 'en')).toBe(
      'Washing machine is done. It ran for 45 min and used 1.25 kWh.'
    );
    expect(doneText('Wasmachine', done)).toBe(
      'Wasmachine is klaar. Hij draaide 1 u 32 min en gebruikte 1,25 kWh.'
    );
  });

  it('another grid meter, and back', () => {
    const names = ['P1 meter', BATTERY_GRID_LABEL];
    const now = Date.parse('2026-12-16T13:45:00Z');
    expect(gridEventText(EVENT, names, AMS, now, 'en')).toBe(
      'The P1 meter (meter 1) has been stuck at 512 W since 14:10. The app now uses meter 2 (grid reading of the home battery).'
    );
    expect(
      gridEventText({ ...EVENT, value: null }, [null, null], AMS, now, 'en')
    ).toBe(
      'Meter 1 has kept giving the same value since 14:10. The app now uses meter 2.'
    );
    const say = (problem: GridEvent['problem']): string =>
      gridEventText({ ...EVENT, problem }, [null, null], AMS, now, 'en');
    expect(say('unavailable')).toBe(
      'Meter 1 has not been reachable since 14:10. The app now uses meter 2.'
    );
    expect(say('stale')).toBe(
      'Meter 1 has given no new value since 14:10. The app now uses meter 2.'
    );
    expect(say('no_value')).toBe(
      'Meter 1 has given no value since 14:10. The app now uses meter 2.'
    );
    // Back, a day later: with the date.
    expect(
      gridEventText(
        { ...EVENT, kind: 'back', from: 1, to: 0, problem: null },
        names,
        AMS,
        now + 86_400_000,
        'en'
      )
    ).toBe(
      'The P1 meter (meter 1) has been working well again since 16-12 at 14:10. The app uses it again instead of meter 2.'
    );
    // The Dutch text keeps the Dutch label.
    expect(gridEventText(EVENT, names, AMS, now)).toContain(
      `meter 2 (${BATTERY_GRID_LABEL}).`
    );
  });

  it('the test message, for every kind', () => {
    expect(testMessageText('problem', '09:30', 'en')).toBe(
      `Test message “Problems” at 09:30: this is how a message of this kind arrives.`
    );
    expect(testMessageText('problem', '09:30')).toBe(
      `Proefmelding “Problemen” om 09:30: zo komt een melding van deze soort binnen.`
    );
    for (const kind of MESSAGE_KINDS) {
      expect(testMessageText(kind, '09:30', 'en')).toContain(
        `“${KIND_NAMES[kind][1]}”`
      );
    }
  });
});

describe('no Dutch word in an English message', () => {
  // The names a user gives (devices, the supplier) and the formulas are the
  // user's own; the inputs here are English or neutral.
  const done = { startMs: 0, endMs: 0, kwh: 1.25, minutes: 92, peakW: 2000 };
  const withHead: Array<[string, string]> = [
    ['plan', planSummaryText(PLAN_EN)],
    [
      'plan (live, nothing left)',
      planSummaryText({
        ...PLAN_EN,
        blocks: '',
        mode: 'live',
        sun: { expectedKwh: 3, measuredKwh: null },
      }),
    ],
    ['plan (off)', planSummaryText({ ...PLAN_EN, mode: 'off' })],
    ['day', dayReportText(day('2026-12-10'), 'en')],
    [
      'day (not measured)',
      dayReportText(day('2026-12-10', { measured: null }), 'en'),
    ],
    ['day (no use)', dayReportText(day('2026-12-10', { houseKwh: 0 }), 'en')],
    ['week', weekReportText(WEEK, 'en')!],
    ['export', exportReminderText('2027-01-01', '[[importPrice]]', 0.05, 'en')],
    [
      'export (other formula)',
      exportReminderText('2027-01-01', '[[spot]]', 0.05, 'en'),
    ],
    [
      'export (supplier)',
      exportReminderSupplierText(
        '2027-01-01',
        '[[importPrice]]',
        'your supplier',
        '[[price]]',
        false,
        'en'
      ),
    ],
    [
      'export (supplier, by day)',
      exportReminderSupplierText(
        '2027-01-01',
        '[[importPrice]]',
        'your supplier',
        '[[price]]',
        true,
        'en'
      ),
    ],
    ['protect', protectText('06:10', 7.4, 1452.6, 'en')],
    [
      'foreign',
      foreignScheduleText('00:15', '00:10', '2026-12-20 00:00:00', true, 'en'),
    ],
    ['year', yearReportText(YEAR, 'en')],
    ['test', testMessageText('plan', '09:30', 'en')],
    // As shadow.ts sends the advice: the head, then the sentence.
    [
      'advice',
      `${messageHead(null, 'en')}${goodMomentText(DISHWASHER, AMS, 'en')}`,
    ],
  ];
  // Sent as they are.
  const whole: Array<[string, string]> = [
    ['done', doneText('Washing machine', done, 'en')],
    ...(['unavailable', 'stale', 'hanging', 'no_value'] as const).map(
      (problem): [string, string] => [
        `meter (${problem})`,
        gridEventText(
          { ...EVENT, problem },
          ['P1', BATTERY_GRID_LABEL],
          AMS,
          undefined,
          'en'
        ),
      ]
    ),
    [
      'meter (back)',
      gridEventText(
        { ...EVENT, kind: 'back', problem: null },
        ['P1', BATTERY_GRID_LABEL],
        AMS,
        undefined,
        'en'
      ),
    ],
  ];

  it.each([...withHead, ...whole])('%s', (_name, text) => {
    expect(DUTCH.exec(text)?.[0] ?? null, text).toBeNull();
  });

  it.each([...withHead, ...whole])(
    '%s starts as a message does',
    (_name, text) => {
      expect(text).toMatch(MESSAGE_START);
    }
  );
});
