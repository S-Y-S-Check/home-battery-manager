import { readFileSync } from 'node:fs';
import { afterEach, describe, expect, it } from 'vitest';
import { messageHead } from '../../lib/app-name';
import { firmwareText } from '../../lib/diag/firmware-watch';
import { databaseProblems, startNoticeText } from '../../lib/diag/start-notice';
import { energyTaxChange, energyTaxText } from '../../lib/ems/energy-tax';
import type { EvalDay } from '../../lib/ems/evaluate';
import {
  blockWords,
  dayReportText,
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
  type BlockPlace,
  type PlanSummaryInput,
} from '../../lib/ems/messages';
import {
  localTime,
  PLAN_B_CONFIG,
  type PlanAction,
  type PlanBlock,
  type PlanRow,
} from '../../lib/ems/planner';
import { guessReasons } from '../../lib/ems/price-guess-run';
import { planWhy } from '../../lib/ems/reason-tell';
import {
  blockReasons,
  messageReason,
  spanText,
  type ReasonInput,
} from '../../lib/ems/reasons';
import type { BlockAction } from '../../lib/ems/schedule';
import { setTone, type TextLang } from '../../lib/ems/text-lang';
import { yearReportText, type YearOverview } from '../../lib/ems/year-overview';

/**
 * 0.6.10: the texts of the plan, the reports, the reasons and the start, word
 * for word as the owner decided them (fixtures/texts-0610-plan.json: per id
 * the text and its cases, each as [nl plain, nl playful, en plain, en
 * playful]). Each is made here by the code itself with the values of the
 * example.
 */

type Four = [string, string, string, string];
const TEXTS = JSON.parse(
  readFileSync('test/fixtures/texts-0610-plan.json', 'utf8')
) as Record<string, Four[]>;

type Make = (lang: TextLang) => string;
/** The whole text, or a text the example is only a part of. */
type Row = Make | { part: Make } | { not: string };

// --- the plan message --------------------------------------------------------

const plan = (over: Partial<PlanSummaryInput>, lang: TextLang): string =>
  planSummaryText({
    hm: '08:02',
    today: '20-12',
    soc: 26,
    res: null,
    blocks: '',
    previousBlocks: null,
    previousWhen: null,
    withTomorrow: true,
    mode: 'live',
    lang,
    ...over,
  });
const part = (over: Partial<PlanSummaryInput>): Row => ({
  part: lang => plan(over, lang),
});
const sun = (
  expectedKwh: number,
  measuredKwh: number | null,
  light = false
): Row => part({ sun: { expectedKwh, measuredKwh, light } });
/** One block; `prev` = the charge before it, the lower limit is 10 %. */
const block =
  (text: string, prev = 50, place: BlockPlace = {}) =>
  (lang: TextLang): string =>
    blockWords(`20-12 ${text}`, 20, prev, lang, 10, place)!.text;
const LATER: BlockPlace = { later: true };
const when =
  (plan_: string, planHm: string) =>
  (lang: TextLang): string =>
    previousWhen({ plan: plan_, planHm }, '2026-12-22', lang)!;
const TWO = '20-12 14:00-17:00 SELF 40% · 20-12 17:00-18:30 D800 23%';
const MORNING =
  '20-12 08:00-14:00 HOLD 40% · 20-12 14:00-17:00 SELF 40% · 20-12 17:00-18:30 D800 23% · 20-12 18:30-00:00 HOLD 23%';
const NIGHT = '21-12 02:00-05:00 G2400 90% · 21-12 05:00-00:00 SELF 35%';

// --- the reasons ---------------------------------------------------------------

const zone = 'Europe/Amsterdam';
/** [action, quarters, price, charge at the end (or per quarter), roof W, DC W] */
type Cell = [
  PlanAction,
  number,
  number,
  (number | ((k: number) => number))?,
  number?,
  number?,
];
function input(
  start: string,
  cells: readonly Cell[],
  over: Partial<ReasonInput> & { house?: number; full?: number } = {}
): ReasonInput {
  const t0 = Date.parse(`2026-12-13T${start}:00+01:00`);
  const rows: PlanRow[] = [];
  const blocks: PlanBlock[] = [];
  for (const [a, n, p, soc = 60, rw = 0, dw = 0] of cells) {
    for (let k = 0; k < n; k++) {
      const t = t0 + rows.length * 900_000;
      const socEnd = typeof soc === 'number' ? soc : soc(k);
      rows.push({ t, a, x: 0, soc: socEnd, p, rw, dw });
      const at = localTime(t, zone);
      const endHm = localTime(t + 900_000, zone).hm;
      const last = blocks.at(-1);
      if (last && last.a === a && last.date === at.date) {
        last.avgPrice = (last.avgPrice * last.n + p) / (last.n + 1);
        last.n += 1;
        last.endHm = endHm;
        last.socEnd = socEnd;
      } else {
        blocks.push({
          a,
          date: at.date,
          startHm: at.hm,
          endHm,
          n: 1,
          avgPrice: p,
          socEnd,
        });
      }
    }
  }
  const { house = 400, full, ...rest } = over;
  if (full !== undefined) blocks[full]!.full = true;
  return {
    rows,
    blocks,
    houseW: rows.map(() => house),
    res: null,
    rte: 0.83,
    zone,
    soc0: 60,
    floorPct: 10,
    battery: PLAN_B_CONFIG.battery,
    ...rest,
  };
}
const page =
  (i: ReasonInput, k = 0) =>
  (lang: TextLang): string =>
    blockReasons(i, lang)[k]!;
const said =
  (i: ReasonInput, k = 0) =>
  (lang: TextLang): string =>
    messageReason(i, k, lang);
/** The same devices in every quarter, the first one uses most. */
const using = (n: number, ...list: string[]): Partial<ReasonInput> => ({
  devices: Array.from({ length: n }, () =>
    list.map((name, k) => ({ name, kwh: 0.05 - k * 0.01 }))
  ),
});

/** 2 hours of charging (with 600 W of sun: 1,2 kWh), then the house. */
const charge = (now: number, later: number, dw = 0): ReasonInput =>
  input(
    '13:00',
    [
      ['G2400', 8, now, k => 20 + 5 * k, 0, dw],
      ['SELF', 8, later, 50],
    ],
    { soc0: 15 }
  );
/** The same charge with an hour of self-consumption before it. */
const chargeSecond = (now: number, later: number): ReasonInput =>
  input(
    '12:00',
    [
      ['SELF', 4, 0.2, 15],
      ['G2400', 8, now, k => 20 + 5 * k],
      ['SELF', 8, later, 50],
    ],
    { soc0: 20 }
  );
const chargeOnly = (p: number, dw = 0, over = {}): ReasonInput =>
  input('01:00', [['G2400', 8, p, k => 20 + 5 * k, 0, dw]], {
    soc0: 15,
    ...over,
  });
const own = (empty: boolean, n: number): Partial<ReasonInput> => ({
  constraints: Array.from({ length: 8 }, (_, k) =>
    k < n
      ? ({
          kind: 'charge',
          own: true,
          ...(empty ? { empty: true } : {}),
        } as unknown as BlockAction)
      : null
  ),
});
const keep = (n: number): Partial<ReasonInput> => ({
  constraints: Array.from({ length: 8 }, (_, k) =>
    k < n ? { kind: 'strategy', strategy: 'hold' } : null
  ),
});
const drops = input('01:00', [['G2400', 4, 0.2, 98]], { soc0: 98 });
const full = input('00:00', [['G2400', 32, 0.16, 100]], { soc0: 100, full: 0 });
const held = (p: number, over = {}, soc: Cell[3] = 60): ReasonInput =>
  input('08:00', [['HOLD', 8, p, soc]], over);
const rising = (k: number): number => 60 + k;
const noPay = (p: number): ReasonInput =>
  input('04:00', [
    ['SELF', 4, 0.2, 60],
    ['HOLD', 12, p, 60],
  ]);
const later = input('08:00', [
  ['HOLD', 8, 0.21, 60],
  ['SELF', 8, 0.15, 55],
]);
const dear = (soc: Cell[3]): ReasonInput =>
  input('15:00', [
    ['HOLD', 8, 0.22, soc],
    ['SELF', 12, 0.34, 50],
    ['SELF', 8, 0.2, 45],
  ]);
const dearTomorrow = input('22:00', [
  ['HOLD', 36, 0.22, 60],
  ['SELF', 8, 0.34, 50],
  ['SELF', 8, 0.2, 45],
]);
const dearLate = input('19:00', [
  ['HOLD', 8, 0.22, 60],
  ['SELF', 12, 0.34, 50],
]);
const sale = (start: string, before: Cell[]): ReasonInput => {
  const i = input(start, [...before, ['D800', 4, 0.42, 40]]);
  return {
    ...i,
    rows: i.rows.map(r => (r.a === 'D800' ? { ...r, tr: 1 } : r)),
  };
};
const fixed = input('17:00', [['D800', 6, 0.31, 40]]);
const reserve = held(0.3, { res: 20 }, 20);
const empty = held(0.3, { soc0: 10 }, 10);
/** 4 hours of self-consumption, the battery well filled. */
const self = (house: number, p: number, rw = 0, over = {}): ReasonInput =>
  input('08:00', [['SELF', 16, p, 80, rw]], { house, ...over });
const bare = (house: number, rw = 0, over = {}): ReasonInput =>
  input('08:00', [['SELF', 16, 0.29, 10, rw]], { house, soc0: 10, ...over });
const some = (house: number, rw = 0, over = {}): ReasonInput =>
  input('08:00', [['SELF', 16, 0.31, k => (k < 9 ? 50 : 10), rw]], {
    house,
    ...over,
  });
const passOn = (house: number, rw = 0, over = {}): ReasonInput =>
  input('08:00', [['SELF', 16, 0.22, 10, rw, 130]], {
    house,
    soc0: 10,
    ...over,
  });
const WM = 'Wasmachine';
const VW = 'Vaatwasser';
const WD = 'Wasdroger';

// --- the reports ---------------------------------------------------------------

/** A day with these amounts per kWh (or, with little use, for the day). */
const day = (
  c: { measured: number | null; app: number; self?: number; none?: number },
  kwh = 11.4,
  over: Partial<EvalDay> = {}
): EvalDay =>
  ({
    date: '2026-12-20',
    quarters: 96,
    planned: 96,
    measured: c.measured === null ? null : { net: c.measured * (kwh || 1) },
    app: { net: c.app * (kwh || 1) },
    self: { net: (c.self ?? 0.231) * kwh },
    none: { cost: (c.none ?? 0.268) * kwh },
    houseKwh: kwh,
    meanPrice: 0.254,
    store: null,
    ...over,
  }) as unknown as EvalDay;
const YESTERDAY = { measured: 0.212, app: 0.205 };
const store = (costPerKwh: number, valuePerKwh: number): Row => ({
  part: lang =>
    dayReportText(
      day(YESTERDAY, 11.4, {
        store: { outKwh: 4.8, costPerKwh, valuePerKwh } as EvalDay['store'],
      }),
      lang
    ),
});
/** A week whose sums are these: € next to the app, prices per kWh. */
function week(w: {
  none: number;
  self: number;
  measured?: number | null;
  app?: number;
  perNone?: number;
  perSelf?: number;
}): Make {
  const H = 79.6;
  const per = (x: number): number => x / 7;
  const app = (w.app ?? 0.209) * H;
  const days = [14, 15, 16, 17, 18, 19, 20].map(
    d =>
      ({
        date: `2026-12-${d}`,
        quarters: 96,
        planned: 96,
        measured:
          w.measured === null ? null : { net: per((w.measured ?? 0.218) * H) },
        app: { net: per(app) },
        self: { net: per(app - w.self) },
        none: { cost: per(app - w.none) },
        houseKwh: per(H),
        meanPrice: 0.258,
      }) as unknown as EvalDay
  );
  return lang => weekReportText(days, lang)!;
}
/** A comparison alone, as it stands behind "(7 dagen):" in the report. */
const compared = (none: number, self_: number): Row => ({
  part: week({ none, self: self_ }),
});

const YEAR: YearOverview = {
  year: 2026,
  from: '2026-11-05',
  whole: false,
  span: 57,
  complete: true,
  energy: {
    days: 52,
    houseKwh: 627,
    sunKwh: 84.5,
    sunUsedPct: 71,
    gridInKwh: 590,
    gridOutKwh: 25,
    batteryOutKwh: 210,
    batteryPct: 84,
    missingH: 14,
  },
  cost: {
    days: 50,
    missing: 7,
    houseKwh: 627,
    eur: 140.3,
    none: 162.8,
    cheapest: { date: '2026-12-06', eur: 0.42, houseKwh: 9 },
    dearest: { date: '2026-11-26', eur: 4.85, houseKwh: 15 },
  },
};
const year = (
  energy: Partial<NonNullable<YearOverview['energy']>> = {},
  cost: Partial<NonNullable<YearOverview['cost']>> = {},
  over: Partial<YearOverview> = {}
): Row => ({
  part: lang =>
    yearReportText(
      {
        ...YEAR,
        energy: { ...YEAR.energy!, ...energy },
        cost: { ...YEAR.cost!, ...cost },
        ...over,
      },
      lang
    ),
});

const RULE = '{{ ([[price]] + 0.0165) * 1.1 }}';
const remind =
  (formula: string, eur: number): Make =>
  lang =>
    exportReminderText('2027-01-01', formula, eur, lang);
const supplier =
  (formula: string, name: string | null, byDay = false): Make =>
  lang =>
    exportReminderSupplierText(
      '2027-01-01',
      formula,
      name ?? (lang === 'nl' ? 'je leverancier' : 'your supplier'),
      RULE,
      byDay,
      lang
    );
const tax =
  (date: string, after = false): Make =>
  lang =>
    energyTaxText(
      energyTaxChange({
        formula: '(0.1081 + [[price]]) * 1.21',
        date,
        timeZone: zone,
      })!,
      lang,
      after
    );
const headed =
  (make: Make): Make =>
  lang =>
    `${messageHead(null, lang)}${make(lang)}`;

// --- the start -------------------------------------------------------------------

const start =
  (
    reason: 'first_start' | 'new_version' | 'problem',
    devices: number | null,
    problems: (lang: TextLang) => string[] = () => []
  ): Make =>
  lang =>
    startNoticeText({
      reason,
      previous: null,
      appVersion: '0.6.0',
      devices,
      problems: problems(lang),
      language: lang === 'nl' ? 'nl' : 'de',
    });
const both = (lang: TextLang): string[] =>
  lang === 'nl'
    ? ['de opslag van de app (/userdata)', 'de database (SQLite)']
    : ['the app storage (/userdata)', 'the database (SQLite)'];
const foreign =
  (until: string | null, ai = false): Make =>
  lang =>
    foreignScheduleText('21:15', '21:02', until, ai, lang);
const UNTIL = '2026-12-22 00:00:00';

// --- the table -------------------------------------------------------------------

const ROWS: Record<string, Row[]> = {
  'msg.head': [
    lang => `${messageHead('08:02', lang)}…  /  ${messageHead(null, lang)}…`,
  ],
  'test.message': [lang => testMessageText('steer', '14:05', lang)],
  'plan.head_reserve': [
    part({ res: 20 }),
    part({ res: 20, soc: 15 }),
    part({ res: 20, soc: 20 }),
    part({ res: 20, soc: null }),
  ],
  'plan.head': [
    part({}),
    part({ soc: 98 }),
    part({ soc: 11 }),
    part({ soc: null }),
  ],
  'plan.today': [
    part({ blocks: TWO }),
    part({ blocks: '20-12 00:00-00:00 SELF 40%' }),
  ],
  'plan.today_none': [part({})],
  'plan.tomorrow': [
    part({ blocks: NIGHT }),
    part({ blocks: `20-12 20:00-00:00 SELF 24% · ${NIGHT}` }),
  ],
  'block.grid_charge': [
    block('02:00-05:00 G2400 90%'),
    block('02:00-05:00 G2400 90%', 50, LATER),
  ],
  'block.grid_charge_cap': [
    block('02:00-05:00 G2400 90% c1100x4'),
    block('02:00-05:00 G2400 90% c1100x4', 50, LATER),
    block('02:00-05:00 G2400 90% c1100x3'),
    block('02:00-05:00 G2400 90% p1100x4'),
  ],
  'block.grid_charge_cap0': [
    block('02:00-05:00 G2400 90% c0x4'),
    block('02:00-05:00 G2400 90% c0x4', 50, LATER),
    block('02:00-05:00 G2400 90% p0x4'),
  ],
  'block.discharge': [
    block('17:00-18:30 D800 23%'),
    block('17:00-18:30 D800 23%', 50, LATER),
    { not: 'a block of the run record does not say that it sells' },
  ],
  'block.self': [
    block('14:00-17:00 SELF 40%'),
    block('14:00-17:00 SELF 40%', 50, LATER),
    block('20:00-00:00 SELF 31%', 50, { later: true, lineSaid: true }),
    block('00:00-00:00 SELF 40%'),
  ],
  'block.empty': [
    block('18:30-00:00 SELF 10%', 10),
    block('18:30-00:00 SELF 10%', 10, LATER),
    block('00:00-00:00 SELF 10%', 10),
  ],
  'block.hold_reserve': [
    block('18:30-00:00 HOLD 23%', 23),
    block('18:30-00:00 HOLD 23%', 23, LATER),
    block('00:00-00:00 HOLD 23%', 23),
  ],
  'block.hold_reserve_sun': [
    // 24 % is no longer "at the reserve" of 20 % (that is up to 3 % above it).
    lang => block('08:00-12:00 HOLD 23%', 20)(lang).replace('23 %', '24 %'),
    lang =>
      block('08:00-12:00 HOLD 23%', 20, LATER)(lang).replace('23 %', '24 %'),
  ],
  'block.hold': [
    block('05:00-08:00 HOLD 60%', 60),
    block('05:00-08:00 HOLD 60%', 60, LATER),
    block('00:00-00:00 HOLD 60%', 60),
  ],
  'block.hold_sun': [
    block('08:00-14:00 HOLD 40%', 30),
    block('08:00-14:00 HOLD 40%', 30, LATER),
    block('00:00-00:00 HOLD 40%', 30),
  ],
  'block.unknown': [
    block('10:00-11:00 {CODE} 50%'),
    block('10:00-11:00 {CODE} 50%', 50, LATER),
  ],
  'block.full': [
    block('00:00-08:00 G2400 100% f'),
    block('00:00-08:00 G2400 100% f', 100, LATER),
    block('00:00-00:00 G2400 100% f'),
  ],
  'plan.why': [
    said(held(0.24)),
    said(noPay(0.24), 1),
    said(dear(60)),
    said(dearTomorrow),
    said(later),
    said(held(0.22, keep(8))),
    said(held(0.22, keep(4))),
    said(reserve),
    said(empty),
    { part: said(held(0.22, {}, rising)) },
    said(charge(0.18, 0.31)),
    said(charge(0.24, 0.25)),
    said(chargeOnly(0.18)),
    said(chargeOnly(0.16, 0, own(false, 8))),
    said(chargeOnly(0.16, 0, own(false, 4))),
    said(chargeOnly(0.17, 0, own(true, 8))),
    said(drops),
    said(sale('18:00', [])),
    said(fixed),
    said(full),
  ],
  'plan.changed': [
    part({
      blocks: TWO,
      previousBlocks: MORNING.replace('D800', 'HOLD'),
      previousWhen: '08:02',
    }),
  ],
  'plan.changed_nowhen': [
    part({ blocks: TWO, previousBlocks: MORNING.replace('D800', 'HOLD') }),
  ],
  'plan.previous_when': [
    lang =>
      [
        when('2026-12-22 08', '08:02')(lang),
        when('2026-12-21 20', '20:01')(lang),
        when('2026-12-20 20', '20:01')(lang),
      ].join('  /  '),
    when('2026-12-21 14', '14:01'),
  ],
  'plan.sun_expected': [sun(1.2, null), sun(0.04, null)],
  'plan.sun_measured': [
    sun(1.2, 0.9),
    sun(1.2, 1.5),
    sun(1.2, 1.2),
    sun(0.04, 0.1),
    sun(0, 0),
    sun(1.2, 0.9, true),
  ],
  'plan.mode_live': [part({})],
  'plan.mode_shadow': [part({ mode: 'shadow' })],
  'plan.mode_off': [part({ mode: 'off' })],
  'plan.estimate': [part({ guessed: true })],
  'plan.full': [
    lang =>
      plan(
        {
          res: 20,
          blocks: MORNING,
          why: planWhy(held(0.24), lang),
          sun: { expectedKwh: 1.2, measuredKwh: null },
        },
        lang
      ),
    lang =>
      plan(
        {
          hm: '20:01',
          soc: 31,
          res: 20,
          blocks: `20-12 20:00-00:00 SELF 24% · ${NIGHT}`,
          why: planWhy(
            input(
              '01:00',
              [
                ['SELF', 4, 0.2, 24],
                ['G2400', 12, 0.21, k => 30 + 5 * k],
                ['SELF', 8, 0.31, 70],
              ],
              { soc0: 24 }
            ),
            lang
          ),
          previousBlocks: '20-12 20:00-00:00 HOLD 24%',
          previousWhen: '08:02',
          sun: { expectedKwh: 1.2, measuredKwh: 0.9 },
        },
        lang
      ),
    lang =>
      plan(
        { hm: '14:02', soc: 40, blocks: '20-12 14:00-00:00 SELF 23%' },
        lang
      ),
  ],
  'day.net_only': [
    lang => dayReportText(day({ measured: 2.14, app: 2 }, 0), lang),
    lang => dayReportText(day({ measured: -0.4, app: 2 }, 0), lang),
    lang => dayReportText(day({ measured: null, app: 2.14 }, 0), lang),
  ],
  'day.report_measured': [
    lang => dayReportText(day(YESTERDAY), lang),
    {
      part: lang =>
        dayReportText(day({ ...YESTERDAY, measured: -0.012 }), lang),
    },
  ],
  'day.report_calc': [
    lang => dayReportText(day({ ...YESTERDAY, measured: null }), lang),
  ],
  'day.store': [store(0.182, 0.312), store(0.262, 0.241), store(0.241, 0.2411)],
  'week.report': [
    week({ none: -4.93, self: -2.15 }),
    { part: week({ none: -4.93, self: -2.15, measured: null }) },
    week({ none: 0.35, self: 1.4, measured: 0.262, app: 0.255 }),
  ],
  'week.compared_cheaper': [compared(-4.93, -2.15)],
  'week.compared_dearer': [compared(0.35, 1.4)],
  'week.compared_same': [
    compared(-4.93, 0),
    compared(-4.93, 1.4),
    compared(0.35, -2.15),
    compared(0.35, 0),
    compared(0, -2.15),
    compared(0, 1.4),
    compared(0, 0),
  ],
  'year.title': [year(), year({}, {}, { whole: true })],
  'year.house': [year()],
  'year.sun': [year(), year({ sunUsedPct: null })],
  'year.grid': [
    // The wink about a lower value is for the years after net metering.
    year({}, {}, { year: 2027 }),
    year({ gridOutKwh: 0 }),
  ],
  'year.battery': [year(), year({ batteryPct: null })],
  'year.days_measured': [year(), year()],
  'year.cost': [year(), year({}, { none: 137.2 }), year({}, { none: 140.3 })],
  'year.extremes': [
    year(),
    year({}, { cheapest: { date: '2026-12-06', eur: -0.42, houseKwh: 9 } }),
  ],
  'year.missing': [year(), year({}, { missing: 1 })],
  'export.reminder_import': [remind('[[importPrice]] + 0', 0.05)],
  'export.reminder_unusable': [remind('[[spot]] * 2', 0.05)],
  'export.reminder_supplier': [
    supplier('[[importPrice]] + 0', 'Zonneplan'),
    { part: supplier('[[importPrice]] + 0', null) },
  ],
  'export.reminder_supplier_byday': [
    supplier('[[importPrice]] + 0', 'Zonneplan', true),
  ],
  'export.import_tax': [
    headed(tax('2027-01-01')),
    tax('2027-01-01', true),
    headed(tax('2027-01-08')),
  ],
  'problem.export_reminder': [
    remind('[[importPrice]]', 0.07),
    remind('[[spot]] * 2', 0.07),
  ],
  'problem.export_reminder_supplier': [
    supplier('[[importPrice]]', 'Zonneplan'),
    supplier('[[importPrice]]', 'Zonneplan', true),
    { part: supplier('[[importPrice]]', null) },
  ],
  'steer.protect': [lang => protectText('05:40', 7, 700, lang)],
  'protect.words': [lang => protectText('03:15', 7, 300, lang)],
  'problem.foreign_schedule': [foreign(UNTIL), foreign(null)],
  'problem.foreign_schedule_ai': [
    { part: foreign(UNTIL, true) },
    foreign(UNTIL, true),
  ],
  'frag.valid_until': [lang => validWords(UNTIL, lang)!],
  'start.first': [start('first_start', 142), start('first_start', null)],
  'start.update': [start('new_version', 142)],
  'start.problem': [
    start('problem', null, lang => databaseProblems(null, null, lang)),
    start('problem', null, both),
    start('problem', null, lang => [
      lang === 'nl' ? 'de zelftest' : 'the self test',
    ]),
    start('problem', null),
  ],
  'start.firmware': [
    lang => firmwareText({ from: '1.4.9', to: '1.5.0' }, lang),
    lang => firmwareText({ from: '1.4.9', to: '1.5.0' }, lang, 'Zolder'),
  ],
  'reason.span': [
    lang =>
      `${spanText('00:00', '00:00', lang)} · ${spanText('21:00', '00:00', lang)}`,
    { part: said(chargeSecond(0.18, 0.31), 1) },
    lang => spanText('17:00', '20:00', lang),
  ],
  'reason.in_plan_message': [
    said(chargeSecond(0.18, 0.31), 1),
    {
      part: said(
        input('23:00', [
          ['SELF', 4, 0.2, 10],
          ['G2400', 96, 0.18, k => Math.min(99, 10 + k)],
          ['SELF', 8, 0.31, 80],
        ]),
        1
      ),
    },
    {
      part: said(
        input('20:00', [
          ['SELF', 4, 0.2, 10],
          ['G2400', 12, 0.18, k => 15 + 5 * k],
          ['SELF', 8, 0.31, 60],
        ]),
        1
      ),
    },
    said(held(0.24)),
    said(dear(60)),
    said(sale('17:00', [['SELF', 4, 0.3, 60]]), 1),
    said(
      input('16:00', [
        ['SELF', 4, 0.3, 60],
        ['D800', 6, 0.31, 40],
      ]),
      1
    ),
    said(full),
  ],
  'reason.charge_later': [page(chargeOnly(0.18, 600)), page(chargeOnly(0.18))],
  'reason.charge_cheap': [
    page(charge(0.18, 0.31, 600)),
    page(charge(0.18, 0.31)),
  ],
  'reason.charge_plain': [
    page(charge(0.24, 0.25)),
    page(charge(0.24, 0.28)),
    page(charge(0.24, 0.2)),
    page(charge(-0.02, 0.25)),
    { part: page(charge(0.24, 0.25, 600)) },
  ],
  'reason.dis_trade': [page(sale('18:00', []))],
  'reason.dis_schedule': [page(fixed)],
  'reason.self_full': [
    page(self(800, 0.31, 200, using(16, WM, VW))),
    page(self(10, 0.31)),
    page(self(600, 0.31)),
    { part: page(self(800, 0.31, 200, using(16, WM))) },
    { part: page(self(800, 0.31, 200, using(16, WM, VW, WD))) },
  ],
  'reason.self_empty': [
    page(bare(475, 75, using(16, WM))),
    page(bare(10)),
    page(bare(400)),
    { part: page(bare(400, 0, using(16, WM, VW))) },
  ],
  'reason.self_part': [
    page(some(875, 100, using(16, WD))),
    page(some(875, 100)),
    page(some(775, 0, using(16, WD, VW))),
  ],
  'reason.self_part_passon': [
    page(passOn(350)),
    { part: page(passOn(450, 100, using(16, WM))) },
  ],
  'reason.hold_reserve': [page(reserve)],
  'reason.hold_empty': [page(empty)],
  'reason.hold_schedule': [
    page(held(0.22, keep(8), rising)),
    page(held(0.22, keep(8))),
  ],
  'reason.hold_schedule_part': [page(held(0.22, keep(4)))],
  'reason.hold_pays_little': [page(held(0.19)), page(noPay(0.19), 1)],
  'reason.hold_later': [page(later)],
  'reason.hold_for_dear': [
    page(dear(rising)),
    page(dearTomorrow),
    { part: page(dearLate) },
  ],
  'reason.sun_adds': [{ part: page(held(0.22, {}, rising)) }],
  'reason.full': [page(full)],
  'reason.tonight': [
    page(chargeOnly(0.16, 0, own(false, 8))),
    page(chargeOnly(0.16, 0, own(false, 4))),
  ],
  'reason.empty_charge': [
    page(chargeOnly(0.17, 0, own(true, 8))),
    page(chargeOnly(0.17, 0, own(true, 4))),
  ],
  'reason.almost_nothing': [page(drops)],
  'reason.guessed': [
    { not: 'only the sentence behind it is built (note of the editor)' },
    {
      part: lang =>
        guessReasons(
          ['€ 0,17.'],
          { rows: [], blocks: [{ a: 'G2400', n: 1, g: 1 }] },
          lang
        )[0]!,
    },
  ],
};

/** An example as it must come out of the code. */
function expected(id: string, text: string): string {
  // The comparison of the week stands behind "(7 dagen):".
  if (id.startsWith('week.compared_')) {
    return (text.charAt(0).toLowerCase() + text.slice(1))
      .replace('niet mee: met', 'niet mee. Met')
      .replace('this week: with', 'this week. With');
  }
  if (id === 'reason.sun_adds') return text.replace('… ', '');
  return text.replace(/\{ACTI(E|ON)CODE\}/, '{CODE}');
}

afterEach(() => void setTone('plain'));

const HOW = [
  ['nl', 'plain'],
  ['nl', 'fun'],
  ['en', 'plain'],
  ['en', 'fun'],
] as const;

describe('the texts of the plan and the reports, word for word', () => {
  it('has a row for every text', () => {
    expect(Object.keys(ROWS).sort()).toEqual(Object.keys(TEXTS).sort());
    for (const [id, list] of Object.entries(TEXTS)) {
      expect([id, ROWS[id]!.length]).toEqual([id, list.length]);
    }
  });

  for (const [id, rows] of Object.entries(ROWS)) {
    rows.forEach((row, n) => {
      if ('not' in row) return;
      const name = `${id}${n === 0 ? '' : `, case ${n}`}`;
      it.each(HOW)(`${name}: %s %s`, (lang, tone) => {
        const at = HOW.findIndex(h => h[0] === lang && h[1] === tone);
        const want = expected(id, TEXTS[id]![n]![at]!);
        setTone(tone);
        if (typeof row === 'function') expect(row(lang)).toBe(want);
        else expect(row.part(lang)).toContain(want);
      });
    });
  }
});

/** What the examples leave open: a value in between, or two of them at once. */
describe('the same texts with other values', () => {
  const EMOJI = /\p{Extended_Pictographic}/gu;
  const said4 = (make: Make): string[] =>
    HOW.map(([lang, tone]) => {
      setTone(tone);
      return make(lang);
    });

  it('the names of the kinds are those of Instellen, Meldingen', () => {
    for (const [at, lang] of (['nl', 'en'] as const).entries()) {
      const page_ = (
        JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
          settings: { notify: Record<string, string> };
        }
      ).settings.notify;
      for (const kind of MESSAGE_KINDS) {
        expect(KIND_NAMES[kind][at]).toBe(page_[`kind_${kind}`]);
      }
    }
  });

  it('the feed-in reminder with the energy tax: one emoji, at the end', () => {
    const texts = said4(lang =>
      exportReminderText(
        '2027-01-01',
        '[[importPrice]]',
        0.05,
        lang,
        tax('2027-01-01', true)(lang)
      )
    );
    expect(texts.map(t => t.match(EMOJI) ?? [])).toEqual([
      [],
      ['💶'],
      [],
      ['💶'],
    ]);
    expect(texts[1]).toMatch(/\}\}\)\. En nu je er toch bent.* te duur\. 💶$/);
    expect(texts[0]).toMatch(/\}\}\)\. Ook de inkoop verandert: .* te duur\.$/);
  });

  it('other lengths of a slower charge, and no charge at the end', () => {
    const cap = (n: number): string[] =>
      said4(block(`02:00-05:00 G2400 90% c1100x${n}`)).map(
        t => /\. (.*?) (laadt|doet|it) /.exec(t)![1]!
      );
    expect(cap(8)).toEqual([
      '2 uur daarvan',
      '2 uur',
      'For 2 hours of that',
      'For 2 hours',
    ]);
    expect(cap(5)).toEqual([
      '1 uur en 15 minuten daarvan',
      '1 uur en 15 minuten',
      'For 1 hour and 15 minutes of that',
      'For 1 hour and 15 minutes',
    ]);
    expect(said4(block('14:00-17:00 SELF'))).toEqual([
      '14:00–17:00 helpt de accu het huis (NOM)',
      '14:00–17:00 springt de accu bij waar nodig om een recht lijntje rond de 0 W te houden',
      '14:00–17:00 the battery helps the house and keeps the meter near zero',
      '14:00–17:00 the battery chips in where needed to keep a nice flat line around 0 W',
    ]);
    expect(said4(block('14:00-17:00 HOLD'))[0]).toBe(
      '14:00–17:00 bewaart de accu zijn lading en levert niets'
    );
  });

  it('a calculated day that earned money', () => {
    expect(
      said4(lang => dayReportText(day({ measured: null, app: -0.4 }, 0), lang))
    ).toEqual([
      'Gisteren (zondag 20-12) verdiende je met de app netto € 0,40 aan je stroom (berekend, niet gemeten).',
      'Gisteren (zondag 20-12) in één bedrag: met de app verdiende je netto € 0,40. Berekend, want de meter keek niet mee. 💶',
      'Yesterday (Sunday 20-12) you earned € 0.40 net on your power with the app (calculated, not measured).',
      'Yesterday (Sunday 20-12) in a single number: you earned € 0.40 net with the app. Calculated, as the meter wasn’t watching. 💶',
    ]);
  });

  it('the wink about feeding back is about the year it is in', () => {
    const at = (y: number): string[] =>
      said4(lang => yearReportText({ ...YEAR, year: y }, lang));
    expect(at(2026)[1]).toContain('25,0 kWh terug. Lief van je! De accu');
    expect(at(2026)[3]).toContain('25.0 kWh back. Sweet of you! The battery');
    expect(at(2027)[1]).toContain('Lief van je, maar wordt helaas minder');
  });

  it('missing hours in a year measured on every day', () => {
    const texts = said4(lang =>
      yearReportText(
        { ...YEAR, energy: { ...YEAR.energy!, days: 57, missingH: 1 } },
        lang
      )
    );
    expect(texts[0]).toContain(
      'Binnen de gemeten dagen ontbreekt samen 1 uur; die tijd telt niet mee.'
    );
    expect(texts[2]).toContain(
      'Within the measured days 1 hour is missing in total; that time does not count.'
    );
    expect(texts[0]).not.toContain('Deze cijfers');
  });

  it('a large number of kWh has the sign of its language', () => {
    expect(
      said4(lang =>
        yearReportText(
          { ...YEAR, energy: { ...YEAR.energy!, houseKwh: 1250 } },
          lang
        )
      ).map(t => /1[.,]250 kWh/.exec(t)?.[0])
    ).toEqual(['1.250 kWh', '1.250 kWh', '1,250 kWh', '1,250 kWh']);
  });

  it('the self test next to another part that fails', () => {
    const parts = (lang: TextLang): string[] => [
      ...both(lang),
      lang === 'nl' ? 'de zelftest' : 'the self test',
    ];
    const texts = said4(start('problem', null, parts));
    expect(texts[0]).toContain(
      'maar de opslag van de app (/userdata) en de database (SQLite) werken niet en de zelftest ging niet goed.'
    );
    expect(texts[2]).toContain(
      'but the app storage (/userdata) and the database (SQLite) do not work and the self test did not go well.'
    );
  });

  it('why an empty battery later in the plan supplies nothing', () => {
    const i = input(
      '04:00',
      [
        ['SELF', 4, 0.2, 10],
        ['HOLD', 12, 0.3, 10],
      ],
      { soc0: 10 }
    );
    expect(said4(lang => planWhy(i, lang)!)).toEqual([
      'Waarom levert de accu van 05:00 tot 08:00 niets? Hij staat op zijn minimum (10 %) en kan niets leveren.',
      'Waarom levert de accu van 05:00 tot 08:00 niets? Op is op: hij staat op zijn minimum (10 %) en heeft niets meer te geven.',
      'Why does the battery supply nothing from 05:00 to 08:00? It is at its minimum (10 %) and cannot supply anything.',
      'Why does the battery supply nothing from 05:00 to 08:00? The cupboard is bare: it is at its minimum (10 %) and has nothing left to give.',
    ]);
  });

  it('the why of the plan: none without a choice, and a guess says so', () => {
    expect(planWhy(self(600, 0.31), 'nl')).toBeNull();
    const i = charge(0.18, 0.31);
    i.blocks[0]!.g = 1;
    const texts = said4(lang => planWhy(i, lang)!);
    expect(texts[0]).toMatch(/verloren\. De prijzen zijn nog een schatting\.$/);
    expect(texts[1]).toMatch(/koopje\. Wel met een slag om de arm, want /);
  });

  it('a second stretch of self-consumption that opens tomorrow', () => {
    const blocks = '20-12 20:00-00:00 SELF 24% · 21-12 00:00-00:00 SELF 35%';
    const texts = said4(lang => plan({ blocks }, lang));
    expect(texts[1]).toContain(
      'Vooruitblik op morgen: de hele dag springt de accu weer bij waar nodig (eindstand 35 %).'
    );
    // Without the sun the emoji of the message stands at the end.
    expect(texts.map(t => t.match(EMOJI) ?? [])).toEqual([
      [],
      ['🔋'],
      [],
      ['🔋'],
    ]);
  });
});
