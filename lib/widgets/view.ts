import {
  countedDay,
  daysBefore,
  recentCost,
  whyNot,
} from '../ems/cost-periods';
import { intText } from '../ems/amount';
import type { DayQuarter } from '../ems/day-view';
import type { EvalDay } from '../ems/evaluate';
import { localTime, type PlanBlock, type PlanRow } from '../ems/planner';
import { priceIndex, pricesAt } from '../ems/price-summary';
import type { PlanTrade } from '../ems/reasons';
import type { BatteryAway, NowReading, ShadowStatus } from '../ems/shadow';
import type { EmsMode } from '../ems/steer';
import {
  goodNowNote,
  whenText,
  type ApplianceSettings,
  type ApplianceView,
} from '../ems/appliances';
import { adviceViews } from '../ems/appliance-show';
import type { SolarStatus } from '../solar/service';
import { baseRest, type BatteryBase, type UsageView } from '../ems/usage';
import { batteryMix, houseMix, sunMix, type MixPart } from '../view/mix';
import { NEAR_FULL_SOC } from '../ems/guard';
import type { BatteryShape } from '../view/battery-shape';
import {
  atFloor,
  batteryDoes,
  batteryDoesNow,
  emptyAt,
  passesSunOn,
  planMatch,
  type BatteryDoes,
} from '../view/now-match';
// 0.5.4: dayPriceSteps = the step of every quarter within its day (the coloured bars).
import {
  actionKind,
  dayPriceSteps,
  symbolWord,
  viewSymbols,
  type ActKind,
  type PriceLevel,
  type SunStep,
  type ViewSymbols,
  type WeatherKind,
} from '../view/symbols';
import { costBridge, type CostBridge } from '../view/cost-bridge';
import { rankWords } from '../view/quarter-text';
import { planFails, startingNow } from '../view/steer-now';
import { VERDICT_DAYS } from '../view/verdict';

/**
 * 0.4.7 (owner, 10-12 and 12-12): what the dashboard widgets show, in
 * small bundles (each widget asks only for its own). Inspired by the
 * widgets of PV Forecast and Power by the Hour (screenshots 12-12): the
 * battery now, the energy plan in rows, the price per quarter, what a kWh
 * cost, the sun, and the big consumers. Texts in Dutch, as the messages;
 * 0.4.27: or in English, as the widget asks (WidgetInput.lang).
 *
 * Pure: everything comes in as arguments (app.ts gathers it).
 */

// 0.4.8: energy now as circles, and its flows.
export type WidgetKind =
  | 'energy'
  | 'flows'
  | 'battery'
  | 'plan'
  | 'prices'
  | 'cost'
  | 'sun'
  | 'appliances'
  | 'base';

export const WIDGET_KINDS: readonly WidgetKind[] = [
  'energy',
  'flows',
  'battery',
  'plan',
  'prices',
  'cost',
  'sun',
  'appliances',
  'base',
];

/** 0.4.27: the languages of the app; Dutch unless asked otherwise. */
export type WidgetLang = 'nl' | 'en';

/** The language a widget asks for ("?lang="), else that of the Homey. */
export function widgetLang(asked: unknown, homeyLang: string): WidgetLang {
  if (asked === 'nl' || asked === 'en') return asked;
  return homeyLang === 'nl' ? 'nl' : 'en';
}

const pick = (lang: WidgetLang | undefined, nl: string, en: string): string =>
  lang === 'en' ? en : nl;

export interface WidgetInput {
  /** 0.4.27: the language of the texts; Dutch when absent. */
  lang?: WidgetLang;
  nowMs: number;
  timeZone: string;
  status: ShadowStatus | null;
  /**
   * 0.6.9: Uit, Schaduw or Live as it is saved. Absent: that of the status;
   * without either the widget says nothing about it (never "Schaduw").
   */
  mode?: EmsMode;
  now: NowReading | null;
  /** 0.7.2: which battery to draw (settings/tower.js); null = not known. */
  shape?: BatteryShape | null;
  /** What the battery did so far today, per quarter (day-view.ts). */
  measured: readonly DayQuarter[];
  /** Worked-out days, newest first (EvalDay). */
  evaluation: readonly unknown[];
  solar: SolarStatus | null;
  /** AC + DC solar measured so far today (kWh). */
  solarMeasuredKwh: number | null;
}

const Q_MS = 900_000;
const WD = ['zo', 'ma', 'di', 'wo', 'do', 'vr', 'za'];
const WD_EN = ['Sun', 'Mon', 'Tue', 'Wed', 'Thu', 'Fri', 'Sat'];
const r1 = (x: number): number => Math.round(x * 10) / 10;
const r3 = (x: number): number => Math.round(x * 1000) / 1000;

/** "za 12-12" (in English "Sat 12-12") from "2026-12-12". */
export function shortDay(date: string, lang?: WidgetLang): string {
  const m = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date);
  if (!m) return date;
  const wd = new Date(Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!)).getUTCDay();
  return `${(lang === 'en' ? WD_EN : WD)[wd]} ${m[3]}-${m[2]}`;
}

/**
 * 's' self · 'c' charge · 'h' hold · 'r' hold at the reserve · 'd'
 * discharge · 't' (0.5.0) a sale to the grid (trade) · 'f' (0.6.9) full: the
 * plan charges, but nothing goes in any more (`plan-show.ts`).
 */
export type ActCode = 's' | 'c' | 'h' | 'r' | 'd' | 't' | 'f';

const ACT_CODE: Record<ActKind, ActCode> = {
  self: 's',
  charge: 'c',
  hold: 'h',
  res: 'r',
  dis: 'd',
  sell: 't',
};

/**
 * 0.5.0: the rule of the page and its symbols (`actionKind`);
 * `sale` = the plan sells to the grid there; 0.6.9: `full` = the battery is
 * full there.
 */
export function actCode(
  a: string,
  soc: number | null,
  res: number | null,
  sale = false,
  full = false
): ActCode {
  if (full) return 'f';
  return ACT_CODE[actionKind(a, soc, res, sale)];
}

/**
 * 0.5.0: block k of the plan is a sale to the grid when every
 * quarter of it is (`PlanRow.tr`), as the settings page says it (dsSale).
 * The blocks split the rows in order (planner.ts), so block k holds the
 * `n` rows after those of the blocks before it; anything that does not
 * add up is no sale.
 */
export function blockSale(
  plan: { rows: readonly PlanRow[]; blocks: readonly PlanBlock[] } | null,
  k: number
): boolean {
  if (plan === null || !Number.isInteger(k) || k < 0) return false;
  let from = 0;
  for (let i = 0; i < k; i++) {
    const n = plan.blocks[i]?.n;
    if (typeof n !== 'number' || !(n > 0)) return false;
    from += n;
  }
  const b = plan.blocks[k];
  if (!b || !Number.isInteger(b.n) || b.n <= 0) return false;
  const rows = plan.rows.slice(from, from + b.n);
  return (
    rows.length === b.n && rows[0]!.a === b.a && rows.every(r => r.tr === 1)
  );
}

/** What the battery did, from its measured power (W, + = in), as the page. */
export function measuredCode(w: number | null): ActCode | null {
  if (w === null) return null;
  if (w < -40) return 's';
  if (w > 150) return 'c';
  return 'h';
}

export function actWords(
  a: string,
  soc: number | null,
  res: number | null,
  lang?: WidgetLang,
  /** 0.4.27: quarters held back by the group (`PlanBlock`). */
  cap?: { w: number; n: number },
  /** 0.5.0: the plan sells to the grid there (`blockSale`). */
  sale = false,
  /** 0.6.9: the battery is full there (`PlanBlock.full`). */
  full = false
): string {
  const c = actCode(a, soc, res, sale, full);
  if (c === 'f') return pick(lang, 'vol', 'full');
  const raw = /^[GD](\d+)$/.exec(a)?.[1];
  const n = raw === undefined ? '' : intText(Number(raw), lang ?? 'nl');
  const part = cap
    ? cap.w > 0
      ? pick(
          lang,
          `, deels ${intText(cap.w, lang ?? 'nl')} W`,
          `, partly ${intText(cap.w, lang ?? 'nl')} W`
        )
      : pick(lang, ', deels niet', ', partly not')
    : '';
  if (c === 'c') {
    const w = n ? ` (${n} W${part})` : '';
    return pick(lang, 'laden uit het net', 'charging from the grid') + w;
  }
  if (c === 'd') {
    return pick(lang, 'ontladen', 'discharging') + (n ? ` (${n} W)` : '');
  }
  if (c === 't') {
    return (
      pick(lang, 'verkopen aan het net', 'selling to the grid') +
      (n ? ` (${n} W)` : '')
    );
  }
  if (c === 's') return pick(lang, 'zelfconsumptie', 'self-consumption');
  if (c === 'r') {
    return `${pick(lang, 'noodstroomreserve bewaren', 'keeping the backup reserve')} (${res} %)`;
  }
  return pick(lang, 'bewaren', 'hold');
}

/**
 * 0.5.3 (review): whether the app steers the battery now. Live chosen is
 * not enough: Live waits while its safety lock is closed (the battery away,
 * another steering on) and after it handed the battery back; the status
 * says so (`LiveStatus.active`). 0.5.9: nor while the battery went away
 * under a Live that steered (`LiveStatus.awaySince`): Live waits then too.
 * 0.6.9: nor when the last run made no plan: the battery regulates itself.
 */
export function steeringNow(st: ShadowStatus | null | undefined): boolean {
  const s = st?.steer;
  return (
    s?.mode === 'live' &&
    s.live?.active === true &&
    s.live.awaySince === undefined &&
    !planFails(st)
  );
}

/** 0.6.9: the mode now, or null while it is not known. */
const modeNow = (i: Pick<WidgetInput, 'mode' | 'status'>): EmsMode | null =>
  i.mode ?? i.status?.steer?.mode ?? null;

const modeText = (i: Pick<WidgetInput, 'mode' | 'status' | 'lang'>): string => {
  const { lang } = i;
  const m = modeNow(i);
  if (m === null) return '';
  if (m === 'off') return pick(lang, 'Uit', 'Off');
  if (m === 'shadow') {
    return pick(
      lang,
      'Schaduw · de app rekent mee, stuurt niet',
      'Shadow · the app plans, does not steer'
    );
  }
  if (steeringNow(i.status)) {
    return pick(lang, 'Live · de app stuurt', 'Live · the app steers');
  }
  // 0.6.9: no plan run yet since the app started.
  return startingNow(m, i.status)
    ? pick(lang, 'Live · de app start op', 'Live · the app is starting')
    : pick(
        lang,
        'Live · wacht, stuurt nu niet',
        'Live · waiting, not steering now'
      );
};

// --- battery now --------------------------------------------------------

/**
 * 0.6.7: the battery only passes the power of its own panels on now, its
 * cells give nothing (`passesSunOn`, the rule of "Nu" on the page).
 */
function passesNow(n: NowReading | null): boolean {
  return (
    n !== null &&
    passesSunOn({
      socketW: n.socketW,
      cellsW: n.batteryW,
      pvDcW: n.pvDcW ?? null,
    })
  );
}

/**
 * 0.4.9: what the battery does now, the stand-by not called charging.
 * 0.6.3: nor at the lower limit (`minPct`) with the cells still.
 * 0.6.7: passing its own sun on is not called delivering.
 */
export function batteryText(
  n: NowReading | null,
  lang?: WidgetLang,
  minPct: number | null = null
): string {
  if (n === null) return '';
  const sock = n.socketW ?? n.batteryW;
  if (sock === null) return '';
  if (sock < -5) {
    return passesNow(n)
      ? pick(lang, 'geeft zon door', 'passing solar on')
      : pick(lang, 'levert', 'delivering');
  }
  if (sock <= 5) return pick(lang, 'stil', 'idle');
  const cells = n.socketW === null ? null : n.batteryW;
  const standby =
    batteryDoes(sock) === 'takes' &&
    batteryDoesNow({
      w: sock,
      gridW: n.p1W,
      socPct: n.socPct,
      minPct,
      cellsW: cells,
    }) === 'idle';
  return standby || (cells !== null && cells - (n.pvDcW ?? 0) < 15)
    ? pick(lang, 'eigen verbruik', 'own use')
    : pick(lang, 'laadt', 'charging');
}

export interface BatteryWidget {
  ok: boolean;
  at: number | null;
  socPct: number | null;
  reservePct: number | null;
  minPct: number | null;
  batteryW: number | null;
  houseW: number | null;
  gridW: number | null;
  /** 0.4.8: the roof (AC) and the sun on the battery (DC) together. */
  solarW: number | null;
  /** 0.7.2: for the drawing (settings/tower.js): the battery itself, */
  shape: BatteryShape | null;
  /** what it does, for the sign in its head; null = no reading, */
  does: BatteryDoes | null;
  /** whether it stands at its lower limit, */
  empty: boolean;
  /** whether all this is of an earlier moment (no contact), */
  away: boolean;
  /** and whether there are more of them. */
  more: boolean;
  /**
   * 0.4.9: "laadt", "levert", "eigen verbruik" (stand-by) or "stil";
   * 0.6.7: "geeft zon door" (`passesNow`).
   */
  batteryText: string;
  /** Null while it is not known (0.6.9). */
  mode: EmsMode | null;
  modeText: string;
  /**
   * 0.5.3 (review): the app steers the battery now (`steeringNow`):
   * the action is then what happens ("Nu:"), else the app's plan ("Plan:").
   */
  steering: boolean;
  action: {
    code: ActCode;
    text: string;
    until: string | null;
    why: string | null;
  } | null;
  next: { code: ActCode; text: string; from: string } | null;
  /**
   * 0.5.4: does the battery now do what the plan says (`=`) or
   * something else (`≠`), in one short line; null in Uit, without a plan
   * or without a measured power (`batteryMatch`).
   */
  match: {
    same: boolean;
    text: string;
    /** 0.7.2: neither: there is no contact, and the text says since when. */
    away?: boolean;
  } | null;
}

/**
 * 0.5.4: what the battery does, in a few words for the widget. 0.6.7:
 * `passes` = what it gives is only the sun of its own panels.
 */
export function doesWords(
  does: BatteryDoes,
  w: number,
  lang?: WidgetLang,
  passes = false
): string {
  const watt = `${intText(Math.abs(w), lang ?? 'nl')} W`;
  if (does === 'gives' && passes) {
    return pick(
      lang,
      `geeft ${watt} zon door`,
      `is passing ${watt} of solar on`
    );
  }
  if (does === 'gives') {
    return pick(lang, `levert ${watt}`, `is delivering ${watt}`);
  }
  if (does === 'takes') {
    return pick(lang, `laadt ${watt}`, `is charging ${watt}`);
  }
  return pick(lang, 'staat stil', 'is idle');
}

/**
 * 0.5.4: the plan's action now (block 0) against the measured
 * power of the battery (`nowMatch`, ± 50 W standing still), as one line:
 * "gelijk: de accu doet dit nu ook" or "anders: de accu levert 404 W".
 */
export function batteryMatch(i: WidgetInput): BatteryWidget['match'] {
  const st = i.status;
  const l = st?.last ?? null;
  const plan = st?.plan ?? null;
  const b0 = plan?.blocks[0] ?? null;
  if (modeNow(i) === 'off' || b0 === null) return null;
  const n = i.now;
  // 0.7.2: no contact: what stands there is of then ("gelijk: de accu doet dit
  // nu ook" was said of a battery that nobody could reach).
  if (n?.batteryAway)
    return { same: false, away: true, text: awayText(i, n.batteryAway) };
  const res = typeof l?.res === 'number' ? l.res : null;
  // 0.5.5: self-consumption with an empty battery means standing still.
  const m = planMatch({
    kind:
      b0.full === true
        ? 'full'
        : actionKind(b0.a, b0.socEnd, res, blockSale(plan, 0)),
    w: n ? (n.socketW ?? n.batteryW) : null,
    gridW: n?.p1W ?? null,
    socPct: n?.socPct ?? l?.soc ?? null,
    minPct: typeof l?.min === 'number' ? l.min : null,
    maxPct: l?.max ?? null,
    cellsW: n && n.socketW !== null ? n.batteryW : null,
    pvDcW: n?.pvDcW ?? null,
  });
  if (m === null) return null;
  // 0.6.7: the plan holds, and the battery stores the sun meanwhile.
  const sun = st?.steer?.sun;
  if (sun?.phase === 'on' && !sun.paper && steeringNow(st)) {
    return {
      same: true,
      text: pick(
        i.lang,
        'gelijk: wacht, maar slaat zon op die over is',
        'same: holds, but stores the sun that is left over'
      ),
    };
  }
  // Peak shaving holds the charging back now: less than the plan, or none.
  const lim = st?.steer?.shave;
  if (
    lim?.on === true &&
    lim.cap !== null &&
    !lim.paper &&
    steeringNow(st) &&
    /^G\d/.test(b0.a) &&
    m.does !== 'gives'
  ) {
    return {
      same: true,
      text: pick(
        i.lang,
        'gelijk: laadt minder door jouw grens',
        'same: charges less due to your limit'
      ),
    };
  }
  // 0.6.9: asked to charge and nearly full, it may pause: as the guard says.
  if (
    steeringNow(st) &&
    /^G\d/.test(b0.a) &&
    (n?.socPct ?? l?.soc ?? 0) >= NEAR_FULL_SOC &&
    (m.does === 'idle' || (m.does === 'gives' && passesNow(n)))
  ) {
    return {
      same: true,
      text: pick(
        i.lang,
        'gelijk: bijna vol, wacht even',
        'same: nearly full, pauses'
      ),
    };
  }
  return {
    same: m.same,
    text: m.same
      ? m.empty
        ? pick(
            i.lang,
            'gelijk: de accu is leeg en staat stil',
            'same: the battery is empty and idle'
          )
        : pick(
            i.lang,
            'gelijk: de accu doet dit nu ook',
            'same: the battery is doing this now'
          )
      : pick(i.lang, 'anders: de accu ', 'different: the battery ') +
        doesWords(m.does, m.w, i.lang, passesNow(n)),
  };
}

/** "geen contact sinds 19:51", with the date when that is of another day. */
function awayText(i: WidgetInput, away: BatteryAway): string {
  const none = pick(i.lang, 'geen contact', 'no contact');
  if (away.sinceMs === null) return none;
  const at = localTime(away.sinceMs, i.timeZone);
  const day =
    at.date === localTime(i.nowMs, i.timeZone).date
      ? ''
      : `${at.date.slice(8, 10)}-${at.date.slice(5, 7)} `;
  return `${none} ${pick(i.lang, 'sinds', 'since')} ${day}${at.hm}`;
}

/**
 * 0.7.2: the reading without what is of an earlier moment: while the battery
 * is out of reach only its own plug still tells what it does (`plugW`), and
 * with that what the house uses; as "Vandaag tot nu" on the page.
 */
function readNow(n: NowReading | null): NowReading | null {
  const away = n?.batteryAway;
  if (!n || !away) return n;
  const plugW = away.plugW ?? null;
  return {
    ...n,
    batteryW: null,
    socketW: plugW,
    houseW: plugW === null ? null : n.houseW,
    pvDcW: null,
  };
}

/**
 * At its lower limit with the cells still, whatever the plan says: as the top
 * of tab Vandaag (`nowAtFloor` in settings/index.html).
 */
function emptyNow(i: WidgetInput): boolean {
  const l = i.status?.last ?? null;
  const n = i.now;
  return (
    atFloor({
      kind: 'self',
      socPct: n?.socPct ?? l?.soc ?? null,
      floorPct: typeof l?.min === 'number' ? l.min : null,
      cellsW: n && n.socketW !== null ? n.batteryW : null,
      socketW: n ? (n.socketW ?? n.batteryW) : null,
      gridW: n?.p1W ?? null,
    }) === 'empty'
  );
}

/**
 * P20 (question A): the action now when the plan is self-consumption, as
 * the settings page says it. At the lower limit with the cells still
 * (`atFloor`) and a block that stays there: "leeg (minimum bereikt)",
 * grey as holding (code h). Else, when the battery gets empty within the
 * block (`emptyAt`, which counts with the charge from the energy meters):
 * "zelfconsumptie tot ± 18:59, dan leeg", without the end of the block;
 * 0.6.7: after a charge above 80 % "zelfconsumptie, niet eerder leeg dan
 * ± 18:59" (`emptyAt`).
 * Null when neither: then the words of the block as before.
 */
export function selfEmptyAction(
  i: WidgetInput
): { code: ActCode; text: string; until: string | null } | null {
  const st = i.status;
  const l = st?.last ?? null;
  const plan = st?.plan ?? null;
  const b0 = plan?.blocks[0] ?? null;
  if (b0 === null || b0.a !== 'SELF') return null;
  const min = typeof l?.min === 'number' ? l.min : null;
  const n = readNow(i.now);
  if (min !== null && b0.socEnd <= min + 1 && emptyNow(i)) {
    return {
      code: 'h',
      text: pick(i.lang, 'leeg (minimum bereikt)', 'empty (minimum reached)'),
      until: emptyUntil(i, b0, min),
    };
  }
  // P20: the time only while the app steers or the battery really
  // delivers now, as "Nu" on the page: in Schaduw (or Live waiting) the
  // battery need not follow the plan. 0.6.7: passing its own sun on does
  // not empty it.
  const delivering =
    batteryDoes(n ? (n.socketW ?? n.batteryW) : null) === 'gives' &&
    !passesNow(n);
  if (modeNow(i) === 'off' || !(steeringNow(st) || delivering)) {
    return null;
  }
  const e = emptyAt({
    rows: plan?.rows ?? [],
    nowMs: i.nowMs,
    socPct: l?.soc ?? null,
    socEst: st?.socEst ?? null,
    highSinceEmpty: st?.highSinceEmpty ?? null,
    minPct: min,
  });
  if (e === null) return null;
  const hm = localTime(e.at, i.timeZone).hm;
  return {
    code: 's',
    text: e.notBefore
      ? pick(
          i.lang,
          `zelfconsumptie, niet eerder leeg dan ± ${hm}`,
          `self-consumption, not empty before about ${hm}`
        )
      : pick(
          i.lang,
          `zelfconsumptie tot ± ${hm}, dan leeg`,
          `self-consumption until about ${hm}, then empty`
        ),
    until: null,
  };
}

/**
 * 0.7.2: until when an empty battery is empty in the block of now: when the
 * own sun begins to fill it (from there on it gets 3 % over its lower limit),
 * as the page has it, else the end of the block: "until 24:00" was not so of a
 * sunny morning.
 */
function emptyUntil(i: WidgetInput, b0: PlanBlock, min: number): string {
  const rows = (i.status?.plan?.rows ?? []).slice(0, b0.n);
  let k = rows.findIndex(r => r.soc >= min + 3);
  while (k > 0 && rows[k - 1]!.soc > min + 0.05) k--;
  if (k < 1) return b0.endHm;
  const t = rows[k]!.t < 1e11 ? rows[k]!.t * 1000 : rows[k]!.t;
  return t > i.nowMs ? localTime(t, i.timeZone).hm : b0.endHm;
}

export function batteryWidget(i: WidgetInput): BatteryWidget {
  const st = i.status;
  const l = st?.last ?? null;
  const res = typeof l?.res === 'number' ? l.res : null;
  const plan = st?.plan ?? null;
  const b0 = plan?.blocks[0] ?? null;
  const b1 = plan?.blocks[1] ?? null;
  const n = readNow(i.now);
  const mode = modeNow(i);
  const steering = mode === 'live' && steeringNow(st);
  const selfEmpty = selfEmptyAction(i);
  return {
    ok: n !== null || l !== null,
    at: n?.at ?? st?.lastRunAt ?? null,
    socPct: n?.socPct ?? l?.soc ?? null,
    reservePct: res,
    minPct: typeof l?.min === 'number' ? l.min : null,
    // 0.4.11 (owner, 12-12: "eigen verbruik 0 W"): the AC side (socket), as
    // "Energie nu" shows it; the cells read ± 0 W while the battery idles.
    batteryW: n ? (n.socketW ?? n.batteryW) : null,
    houseW: n?.houseW ?? (n?.batteryAway ? null : (l?.house ?? null)),
    gridW: n?.p1W ?? null,
    solarW:
      n === null || (n.pvAcW === null && (n.pvDcW ?? null) === null)
        ? null
        : (n.pvAcW ?? 0) + (n.pvDcW ?? 0),
    shape: i.shape ?? null,
    does: n
      ? batteryDoesNow({
          w: n.socketW ?? n.batteryW,
          gridW: n.p1W,
          socPct: n.socPct,
          minPct: typeof l?.min === 'number' ? l.min : null,
          cellsW: n.socketW === null ? null : n.batteryW,
        })
      : null,
    empty: emptyNow(i),
    away: (n?.batteryAway ?? null) !== null,
    more: (n?.batteries?.length ?? 0) > 1,
    batteryText: batteryText(
      n,
      i.lang,
      typeof l?.min === 'number' ? l.min : null
    ),
    mode,
    modeText: modeText(i),
    steering,
    action:
      b0 === null
        ? null
        : {
            code:
              selfEmpty?.code ??
              actCode(b0.a, b0.socEnd, res, blockSale(plan, 0), b0.full),
            text:
              selfEmpty?.text ??
              actWords(
                b0.a,
                b0.socEnd,
                res,
                i.lang,
                b0.cap,
                blockSale(plan, 0),
                b0.full
              ),
            until: selfEmpty ? selfEmpty.until : b0.endHm,
            why: st?.reasons?.[0] ?? null,
          },
    next:
      b1 === null
        ? null
        : {
            code: actCode(b1.a, b1.socEnd, res, blockSale(plan, 1), b1.full),
            text: actWords(
              b1.a,
              b1.socEnd,
              res,
              i.lang,
              b1.cap,
              blockSale(plan, 1),
              b1.full
            ),
            from: b1.startHm,
          },
    match: batteryMatch(i),
  };
}

// --- energy plan (rows per quarter) -------------------------------------

/**
 * [action, state of charge %, price €/kWh, solar W, measured (1) or plan (0)];
 * 0.7.0: and a 1 behind them when that price is a guess (`price-guess.ts`).
 */
export type PlanCell = [
  ActCode | null,
  number | null,
  number | null,
  number | null,
  0 | 1,
  1?,
];

export interface PlanDay {
  date: string;
  label: string;
  start: number;
  cells: PlanCell[];
}

export interface PlanWidget {
  now: number;
  reservePct: number | null;
  days: PlanDay[];
  modeText: string;
  /**
   * 0.5.4: when the plan charges and when the house uses it, and
   * what that brings per kWh, in one sentence; null without such a charge.
   */
  tradeText?: string | null;
  /**
   * P20 (first use): the app waits for its first full day of
   * measurements before it plans (status code profile_wait).
   */
  firstPlanWait?: boolean;
  /**
   * 0.6.9: from here on (ms) the prices are guessed. 0.7.0: only for a page
   * of before that is still open on a dashboard; the cells say it themselves,
   * for behind an hour without a price the rest is known.
   */
  guessFrom?: number;
}

function priceAt(st: ShadowStatus | null, t: number): number | null {
  const p = st?.prices;
  if (!p) return null;
  const len = (p.intervalMin || 15) * 60_000;
  for (const d of p.days) {
    // 0.7.0: by its place in the day; an hour without a price moved the rest.
    const price = d.q[priceIndex(d, t, len)];
    if (price !== undefined) return price;
  }
  return null;
}

/** Local midnight (ms) of the day of t, and of the next day. */
function dayBounds(
  t: number,
  zone: string
): { start: number; end: number; date: string } {
  const date = localTime(t, zone).date;
  // Walk back to the first quarter of this local date (at most 25 h).
  let start = t - (t % Q_MS);
  while (localTime(start - Q_MS, zone).date === date) start -= Q_MS;
  let end = start + Q_MS;
  while (localTime(end, zone).date === date) end += Q_MS;
  return { start, end, date };
}

const dayWord = (today: boolean, lang?: WidgetLang): string =>
  today ? pick(lang, 'vandaag', 'today') : pick(lang, 'morgen', 'tomorrow');

export function planWidget(i: WidgetInput): PlanWidget {
  const st = i.status;
  const res = typeof st?.last?.res === 'number' ? st.last.res : null;
  const rows = new Map<number, PlanRow>();
  for (const r of st?.plan?.rows ?? [])
    rows.set(r.t < 1e11 ? r.t * 1000 : r.t, r);
  const meas = new Map<number, DayQuarter>();
  for (const m of i.measured) meas.set(m.t, m);
  const guessed = [...rows].find(([, r]) => r.g === 1)?.[0];
  const days: PlanDay[] = [];
  const today = dayBounds(i.nowMs, i.timeZone);
  const tomorrow = dayBounds(today.end, i.timeZone);
  for (const [k, d] of [today, tomorrow].entries()) {
    const cells: PlanCell[] = [];
    let any = false;
    for (let t = d.start; t < d.end; t += Q_MS) {
      const r = rows.get(t);
      const m = meas.get(t);
      const real = priceAt(st, t);
      const p = real ?? (r ? r.p : null);
      let cell: PlanCell = [null, null, p, null, 0];
      if (r) {
        cell = [
          actCode(r.a, r.soc, res, r.tr === 1, r.f === 1),
          r1(r.soc),
          p,
          Math.round((r.rw ?? 0) + (r.dw ?? 0)),
          0,
        ];
        if (real === null && r.g === 1) cell[5] = 1;
      } else if (m && t < i.nowMs) {
        cell = [measuredCode(m.w), m.soc, p, null, 1];
      }
      if (cell[0] !== null || cell[2] !== null) any = true;
      cells.push(cell);
    }
    if (any || k === 0) {
      days.push({
        date: d.date,
        label: `${dayWord(k === 0, i.lang)} ${shortDay(d.date, i.lang)}`,
        start: d.start,
        cells,
      });
    }
  }
  return {
    now: i.nowMs,
    reservePct: res,
    days,
    modeText: modeText(i),
    tradeText: tradeText(
      st?.planNotes?.trade ?? null,
      i.nowMs,
      i.timeZone,
      i.lang
    ),
    firstPlanWait: st?.errorCode === 'profile_wait',
    ...(guessed === undefined ? {} : { guessFrom: guessed }),
  };
}

/**
 * 0.5.4: the plan's charge in one sentence for the widget
 * Energieplan: "Laadt za 06:00 (goedkoopst), levert 17:00: ± 4 ct per
 * kWh." The day only when it is not the day before it (today, then the
 * charge); "nu" while it charges; the gain per kWh (difference − loss)
 * in whole ct ("±"), left out below half a ct.
 */
export function tradeText(
  trade: PlanTrade | null | undefined,
  nowMs: number,
  zone: string,
  lang?: WidgetLang
): string | null {
  if (!trade) return null;
  const { charge, use } = trade;
  if (
    ![charge.from, charge.price, use.from, use.price, trade.lossCt].every(
      x => typeof x === 'number' && Number.isFinite(x)
    )
  ) {
    return null;
  }
  const at = (ms: number, before: number): string => {
    const t = localTime(ms, zone);
    if (t.date === localTime(before, zone).date) return t.hm;
    return `${shortDay(t.date, lang).split(' ')[0]} ${t.hm}`;
  };
  const busy = charge.from <= nowMs;
  const from = busy ? pick(lang, 'nu', 'now') : at(charge.from, nowMs);
  const to = at(use.from, Math.max(nowMs, charge.from));
  const cheap = trade.cheapest
    ? pick(lang, ' (goedkoopst)', ' (cheapest)')
    : '';
  const net = Math.round((use.price - charge.price) * 100 - trade.lossCt);
  const about = trade.g === 1 ? pick(lang, ' (geschat)', ' (estimated)') : '';
  const gain = net >= 1 ? `: ± ${net} ct per kWh${about}` : '';
  return pick(
    lang,
    `Laadt ${from}${cheap}, levert ${to}${gain}.`,
    `Charges ${from}${cheap}, supplies ${to}${gain}.`
  );
}

// --- prices -------------------------------------------------------------

export interface PricesWidget {
  /** 0.6.9: without any price: why, and whether there is something to do. */
  none?: string;
  now: { price: number; rank: number; of: number } | null;
  /** 0.5.0: the price now in five steps, as the settings page. */
  nowStep: ViewSymbols['price'];
  /** 0.5.0 (D3b): the word of that step ("duur"), in the widget's language. */
  nowWord: string | null;
  /**
   * 0.6.0: the place of the price now in words ("70 van 96 kwartieren
   * goedkoper"); "plek 71 van 96" did not say which way it counts.
   */
  nowRank: string | null;
  intervalMin: number;
  days: Array<{
    date: string;
    label: string;
    start: number;
    q: number[];
    /**
     * 0.7.0: only of a day with a hole: which slot of the day each of `q` is
     * (`PriceDay.at`). Without it they follow each other from `start`.
     */
    at?: number[];
    avg: number;
    min: number;
    minAt: string;
    max: number;
    maxAt: string;
    /** The cheapest two hours in a row (from now on for today). */
    best2h: { from: string; to: string; avg: number } | null;
    /**
     * 0.5.4: the step of every quarter within the day (1 = cheapest
     * fifth), for the bars in the colours of the coin; null = a flat day
     * (less than 3 cents: grey).
     */
    steps: PriceLevel[] | null;
  }>;
}

/**
 * 0.6.9: why there are no prices, in the words of the page; null: nothing is
 * known of a contract, so the widget says how to turn one on.
 */
function noPricesText(i: WidgetInput): string | null {
  const st = i.status;
  if ((st?.lastRunAt ?? null) === null) {
    return pick(
      i.lang,
      'De app start nog op. De prijzen komen binnen enkele minuten.',
      'The app is still starting. The prices come within a few minutes.'
    );
  }
  const off = modeNow(i) === 'off';
  if (!off && st?.guess && !planFails(st)) {
    return pick(
      i.lang,
      'De prijzen van vandaag zijn er nog niet. De app rekent met een schatting.',
      'Today’s prices are not in yet. The app works with an estimate.'
    );
  }
  return st?.hasFormula || (st?.errorCode === 'no_prices' && st.last)
    ? pick(
        i.lang,
        'Er zijn nu geen stroomprijzen uit Homey Energie. Je hoeft niets te doen: ze komen vanzelf terug.',
        'There are no electricity prices from Homey Energy now. Nothing to do: they come back by themselves.'
      )
    : null;
}

export function pricesWidget(i: WidgetInput): PricesWidget {
  // 0.6.9: as it is now
  const p = pricesAt(i.status?.prices, i.nowMs, i.timeZone);
  const intervalMin = p?.intervalMin || 15;
  const len = intervalMin * 60_000;
  const span = Math.round(120 / intervalMin);
  const todayDate = localTime(i.nowMs, i.timeZone).date;
  const nowStep = stepsOf(i).price;
  const none = p?.days.length ? null : noPricesText(i);
  return {
    ...(none === null ? {} : { none }),
    now: p?.now ?? null,
    nowStep,
    nowWord: symbolWord('price', nowStep?.step, i.lang),
    nowRank: p?.now
      ? rankWords(p.now.rank, p.now.of, i.lang ?? 'nl', 'short')
      : null,
    intervalMin,
    days: (p?.days ?? []).map(d => {
      // 0.7.0: the place of price k in the day.
      const slot = (k: number): number => d.at?.[k] ?? k;
      let best: { k: number; avg: number } | null = null;
      for (let k = 0; k + span <= d.q.length; k++) {
        if (slot(k + span - 1) !== slot(k) + span - 1) continue; // a hole
        if (d.start + (slot(k) + span) * len <= i.nowMs) continue;
        const slice = d.q.slice(k, k + span);
        const avg = slice.reduce((s, x) => s + x, 0) / span;
        if (best === null || avg < best.avg - 1e-9) best = { k, avg };
      }
      const hm = (n: number): string =>
        localTime(d.start + n * len, i.timeZone).hm;
      return {
        date: d.date,
        label: `${dayWord(d.date === todayDate, i.lang)} ${shortDay(d.date, i.lang)}`,
        start: d.start,
        q: d.q,
        ...(d.at ? { at: d.at } : {}),
        avg: d.avg,
        min: d.min,
        minAt: d.minAt,
        max: d.max,
        maxAt: d.maxAt,
        best2h:
          best === null
            ? null
            : {
                from: hm(slot(best.k)),
                to: hm(slot(best.k) + span),
                avg: r3(best.avg),
              },
        steps: dayPriceSteps(d.q),
      };
    }),
  };
}

// --- what a kWh cost ----------------------------------------------------

export interface CostDay {
  date: string;
  label: string;
  kwh: number;
  meanPrice: number;
  measured: number | null;
  app: number;
  self: number;
  none: number;
  store: number | null;
}

export interface CostWidget {
  days: CostDay[];
  /**
   * The days together (€ per kWh); null when the meter knows none of them.
   * 0.6.9: `min` = from how many days on that is a verdict with a colour.
   */
  week: {
    n: number;
    min: number;
    measured: number;
    none: number;
    cheaper: number;
    dearer: number;
  } | null;
  /**
   * 0.5.4: where the difference with "no battery" over the same
   * days comes from, as the bridge of the page (€); null when a day lacks
   * its split or its meter.
   */
  bridge: CostBridge | null;
}

/**
 * The last 7 calendar days up to the newest one worked out: the days that
 * the page counts for the same card on Overzicht, and its sums. 0.6.9: that
 * was promised here but not so: a day without a measured result came in with
 * the calculation of the app (4 days against 3 on the page), so the sums
 * come from recentCost now. Only when the meter knows none of the days they
 * are shown as calculated, without sums: the page has none then either.
 */
export function costWidget(i: WidgetInput): CostWidget {
  const evals = (i.evaluation as readonly EvalDay[])
    .filter(e => typeof e.date === 'string')
    // An old or broken day: never counted.
    .map(e => (e.app && e.self && e.none ? e : { ...e, quarters: 0 }))
    .map(e => ({ ...e, measured: e.measured ?? null }));
  const newest = evals.reduce((m, e) => (e.date > m ? e.date : m), '');
  const from = newest === '' ? '' : daysBefore(newest, 6);
  const rc = recentCost(evals, 7);
  const days: CostDay[] = evals
    .filter(
      e =>
        e.date >= from &&
        (rc === null ? countedDay(e) : whyNot(e.date, e, 96) === null)
    )
    .map(e => {
      const h = e.houseKwh!;
      return {
        date: e.date,
        label: shortDay(e.date, i.lang),
        kwh: r1(h),
        meanPrice: r3(e.meanPrice ?? 0),
        measured: e.measured ? r3(e.measured.net / h) : null,
        app: r3(e.app.net / h),
        self: r3(e.self.net / h),
        none: r3(e.none.cost / h),
        store: e.store?.costPerKwh ?? null,
      };
    })
    .reverse();
  if (rc === null) return { days, week: null, bridge: null };
  return {
    days,
    week: {
      n: rc.days,
      min: VERDICT_DAYS.sum,
      measured: r3(rc.measured / rc.houseKwh),
      none: r3(rc.none / rc.houseKwh),
      cheaper: rc.cheaper,
      dearer: rc.dearer,
    },
    // 0.5.4: the bridge of the days, when every day has its split.
    bridge: rc.split ? costBridge(rc.split, rc.measured - rc.none) : null,
  };
}

// --- sun ----------------------------------------------------------------

export interface SunWidget {
  todayKwh: number | null;
  tomorrowKwh: number | null;
  measuredKwh: number | null;
  planes: Array<{
    name: string;
    kind: string;
    today: number | null;
    tomorrow: number | null;
  }>;
  /** Expected solar per quarter from now on (W), up to the end of tomorrow. */
  curve: { start: number; w: number[] } | null;
  weather: string | null;
  /**
   * 0.5.0: the sun of today and tomorrow in four steps and the
   * weather of the day and of this hour, as the settings page shows them.
   */
  steps: {
    today: SunStep | null;
    tomorrow: SunStep | null;
    weatherToday: WeatherKind | null;
    weatherTomorrow: WeatherKind | null;
    weatherNow: WeatherKind | null;
  };
  /** 0.5.0 (D3b): the words of those steps, in the widget's language. */
  stepWords: {
    today: string | null;
    tomorrow: string | null;
    weatherToday: string | null;
    weatherTomorrow: string | null;
    weatherNow: string | null;
  };
}

/** The symbol steps of the settings page for this moment (`symbols.ts`). */
function stepsOf(i: WidgetInput): ViewSymbols {
  return viewSymbols({
    solar: i.solar,
    prices: i.status?.prices,
    nowMs: i.nowMs,
    timeZone: i.timeZone,
  });
}

export function sunWidget(i: WidgetInput): SunWidget {
  const planes = (i.solar?.planes ?? []).map(p => ({
    name: p.name,
    kind: p.kind,
    today: p.todayKwh === null ? null : r1(p.todayKwh),
    tomorrow: p.tomorrowKwh === null ? null : r1(p.tomorrowKwh),
  }));
  const sum = (
    f: (p: (typeof planes)[number]) => number | null
  ): number | null => {
    const vs = planes.map(f);
    return vs.length === 0 || vs.every(v => v === null)
      ? null
      : r1(vs.reduce((s: number, v) => s + (v ?? 0), 0));
  };
  const rows = i.status?.plan?.rows ?? [];
  const first = rows[0];
  const sym = stepsOf(i);
  const steps: SunWidget['steps'] = {
    today: sym.days[0]?.sun ?? null,
    tomorrow: sym.days[1]?.sun ?? null,
    weatherToday: sym.days[0]?.weather ?? null,
    weatherTomorrow: sym.days[1]?.weather ?? null,
    weatherNow: sym.weatherNow,
  };
  return {
    todayKwh: sum(p => p.today),
    tomorrowKwh: sum(p => p.tomorrow),
    measuredKwh: i.solarMeasuredKwh === null ? null : r1(i.solarMeasuredKwh),
    planes,
    curve:
      first === undefined
        ? null
        : {
            start: first.t < 1e11 ? first.t * 1000 : first.t,
            w: rows.map(r => Math.round((r.rw ?? 0) + (r.dw ?? 0))),
          },
    weather: null,
    steps,
    stepWords: {
      today: symbolWord('sun', steps.today?.step, i.lang),
      tomorrow: symbolWord('sun', steps.tomorrow?.step, i.lang),
      weatherToday: symbolWord('wx', steps.weatherToday, i.lang),
      weatherTomorrow: symbolWord('wx', steps.weatherTomorrow, i.lang),
      weatherNow: symbolWord('wx', steps.weatherNow, i.lang),
    },
  };
}

// --- energy now and its flows (0.4.8, owner, 12-12; 0.4.9 own use, plugs) -

export type FlowFrom = 'sun' | 'sunDc' | 'grid' | 'battery';
/** 'house:<name>' = a plug in the house, 'house' = the rest of the house. */
export type FlowTo = string;

export interface Flow {
  from: FlowFrom;
  to: FlowTo;
  w: number;
}

export interface EnergyReading {
  pvAcW: number | null;
  pvDcW: number | null;
  p1W: number | null;
  /** AC side of the battery (socket, else the battery): + = in. */
  batteryW: number | null;
  /**
   * 0.4.9: the battery's own reading (cells side, + = charging, DC sun
   * included). What the socket takes beyond that is the battery's own use.
   */
  cellsW?: number | null;
  houseW: number | null;
  /** 0.4.9: plugs in the house now (W), to split the house by. */
  plugs?: ReadonlyArray<{ name: string; w: number }>;
}

/**
 * Where the power goes now: the roof's sun first to the house, then into
 * the battery, the rest to the grid; the battery's power to the house, the
 * rest to the grid; the grid covers what is left. What goes into the
 * battery is split into charging and its own use (stand-by: owner, 12-12,
 * "dat is niet laden"); the house into its biggest plugs (at most 8; the
 * widget shows 3, 5 or 8) and the rest.
 * Flows under 5 W are left out.
 */
export function energyFlows(r: EnergyReading): Flow[] {
  const pos = (x: number | null | undefined): number =>
    x !== null && x !== undefined && Number.isFinite(x) ? Math.max(0, x) : 0;
  const sun = pos(r.pvAcW);
  const dc = pos(r.pvDcW);
  const imp = pos(r.p1W);
  const batIn = pos(r.batteryW);
  const batOut = pos(r.batteryW === null ? null : -r.batteryW);
  const house =
    r.houseW !== null && Number.isFinite(r.houseW)
      ? Math.max(0, r.houseW)
      : Math.max(
          0,
          imp - pos(r.p1W === null ? null : -r.p1W) + sun - (r.batteryW ?? 0)
        );
  const raw: Flow[] = [];
  const add = (from: FlowFrom, to: FlowTo, w: number): void => {
    if (w > 0) raw.push({ from, to, w });
  };
  const sunHouse = Math.min(sun, house);
  const sunBat = Math.min(sun - sunHouse, batIn);
  add('sun', 'house', sunHouse);
  add('sun', 'battery', sunBat);
  add('sun', 'grid', sun - sunHouse - sunBat);
  let rest = house - sunHouse;
  const batHouse = Math.min(batOut, rest);
  rest -= batHouse;
  add('battery', 'house', batHouse);
  add('battery', 'grid', batOut - batHouse);
  const gridHouse = Math.min(imp, rest);
  add('grid', 'house', gridHouse);
  add(
    'grid',
    'battery',
    Math.min(imp - gridHouse, Math.max(0, batIn - sunBat))
  );
  add('sunDc', 'battery', dc);
  // The battery's AC intake: charging (cells minus the DC sun) and own use.
  const acCharge =
    r.cellsW === undefined || r.cellsW === null
      ? batIn
      : Math.min(batIn, Math.max(0, r.cellsW - dc));
  const ownShare = batIn > 0 ? (batIn - acCharge) / batIn : 0;
  // The house: its biggest plugs (at most 5, from 10 W) and the rest.
  const plugs = [...(r.plugs ?? [])]
    .filter(p => p.w >= 10)
    .sort((a, b) => b.w - a.w)
    .slice(0, 8);
  const plugSum = plugs.reduce((s, p) => s + p.w, 0);
  const scale = house > 0 && plugSum > house ? house / plugSum : 1;
  const out: Flow[] = [];
  const push = (from: FlowFrom, to: FlowTo, w: number): void => {
    if (w >= 5) out.push({ from, to, w: Math.round(w) });
  };
  for (const f of raw) {
    if (f.to === 'battery' && f.from !== 'sunDc') {
      push(f.from, 'battery', f.w * (1 - ownShare));
      push(f.from, 'own', f.w * ownShare);
    } else if (f.to === 'house' && house > 0 && plugs.length > 0) {
      const share = f.w / house;
      for (const p of plugs)
        push(f.from, `house:${p.name}`, p.w * scale * share);
      push(f.from, 'house', (house - plugSum * scale) * share);
    } else push(f.from, f.to, f.w);
  }
  return out;
}

export interface EnergyWidget {
  at: number | null;
  sunW: number | null;
  sunAcW: number | null;
  sunDcW: number | null;
  gridW: number | null;
  houseW: number | null;
  batteryW: number | null;
  /** 0.4.9: of what goes in, the battery's own use (W). */
  batteryOwnW: number;
  /** 0.6.7: what it gives is only its own panels' sun; absent when not. */
  passes?: true;
  socPct: number | null;
  modeText: string;
  flows: Flow[];
  /** 0.4.15: today so far (kWh, shares), from the last plan run. */
  today: {
    selfPct: number | null;
    sunUsedPct: number | null;
    sunKwh: number;
    houseKwh: number;
    importKwh: number;
    exportKwh: number;
  } | null;
  /** 0.4.15: today's flows, `w` in Wh (widget setting "vandaag"). */
  todayFlows: Flow[];
  /**
   * 0.5.4: today as bars of 100 %: what the house ran on (sun,
   * battery, grid; Wh) and where the own sun went (house, battery, grid);
   * null without today's flows (`energyMix`).
   */
  todayMix: {
    house: MixPart[];
    sun: MixPart[];
    /** 0.5.5: where the power out of the battery went (house, grid). */
    battery?: MixPart[];
  } | null;
}

/** 0.5.4: today's flows (Wh) as the two bars; null without them. */
export function energyMix(
  flows: readonly Flow[] | null | undefined
): { house: MixPart[]; sun: MixPart[]; battery: MixPart[] } | null {
  const house = houseMix(flows ?? []);
  return house.length === 0
    ? null
    : {
        house,
        sun: sunMix(flows ?? []),
        battery: batteryMix(flows ?? []),
      };
}

/**
 * 0.7.0: the numbers of today, null when they are of a day before: no plan
 * run got through since, and yesterday was shown as today.
 */
function todayOf(i: WidgetInput): NonNullable<ShadowStatus['today']> | null {
  const t = i.status?.today ?? null;
  const date = (ms: number): string => localTime(ms, i.timeZone).date;
  return t?.dayS !== undefined && date(t.dayS * 1000) !== date(i.nowMs)
    ? null
    : t;
}

export function energyWidget(
  i: WidgetInput,
  plugs: ReadonlyArray<{ name: string; w: number }> = []
): EnergyWidget {
  const n = readNow(i.now);
  const bat = n ? (n.socketW ?? n.batteryW) : null;
  const ac = n?.pvAcW ?? null;
  const dc = n?.pvDcW ?? null;
  const flows = n
    ? energyFlows({
        pvAcW: ac,
        pvDcW: dc,
        p1W: n.p1W,
        batteryW: bat,
        cellsW: n.socketW === null ? null : n.batteryW,
        houseW: n.houseW,
        plugs,
      })
    : [];
  const today = todayOf(i);
  return {
    at: n?.at ?? null,
    sunW: ac === null && dc === null ? null : (ac ?? 0) + (dc ?? 0),
    sunAcW: ac,
    sunDcW: dc,
    gridW: n?.p1W ?? null,
    houseW: n?.houseW ?? null,
    batteryW: bat,
    batteryOwnW: flows.filter(f => f.to === 'own').reduce((s, f) => s + f.w, 0),
    ...(passesNow(n) ? { passes: true as const } : {}),
    socPct: n?.socPct ?? i.status?.last?.soc ?? null,
    modeText: modeText(i),
    flows,
    today: today
      ? {
          selfPct: today.selfPct,
          sunUsedPct: today.sunUsedPct,
          sunKwh: today.sunKwh,
          // 0.5.5: by the meter's counters when the flows follow them.
          houseKwh: (today.meter ?? today).houseKwh,
          importKwh: (today.meter ?? today).importKwh,
          exportKwh: (today.meter ?? today).exportKwh,
        }
      : null,
    todayFlows: today?.flows ?? [],
    todayMix: today ? energyMix(today.flows) : null,
  };
}

// --- big consumers ------------------------------------------------------

export interface AppliancesWidget {
  list: Array<{
    name: string;
    goodNow: boolean;
    start: string | null;
    /** 0.4.18: with "now", until when it holds (or tomorrow's prices). */
    note: string | null;
    end: string | null;
    cost: number | null;
    nowCost: number | null;
    saving: number | null;
    kwh: number | null;
    runs: number;
  }>;
  /** Plugs that only explain the house load. */
  fixed: number;
  /** No plug with a power reading is recorded. */
  none: boolean;
}

export function appliancesWidget(
  views: readonly ApplianceView[],
  timeZone: string,
  nowMs?: number,
  lang?: WidgetLang
): AppliancesWidget {
  const hm = (ms: number): string => localTime(ms, timeZone).hm;
  const shift = views.filter(v => v.role === 'shift');
  return {
    list: shift.map(v => ({
      name: v.name,
      goodNow: v.advice?.goodNow ?? false,
      // 0.4.18: "vannacht 03:30", and until when "now" holds.
      start: v.advice
        ? nowMs === undefined
          ? hm(v.advice.startMs)
          : whenText(v.advice.startMs, nowMs, timeZone, lang)
        : null,
      note: nowMs === undefined ? null : goodNowNote(v, nowMs, timeZone, lang),
      end: v.advice ? hm(v.advice.endMs) : null,
      cost: v.advice?.cost ?? null,
      nowCost: v.advice?.nowCost ?? null,
      saving: v.advice?.saving ?? null,
      kwh: v.learn?.kwh ?? null,
      runs: v.learn?.n ?? 0,
    })),
    fixed: views.filter(v => v.role === 'fixed').length,
    none: views.length === 0,
  };
}

/**
 * 0.5.7: the same widget without the devices the user hid
 * (tab Apparaten) or wants no advice for (tab Meldingen); `leftOut` says
 * how many of the latter, and is absent when there is none, so a setting
 * of 0.5.6 gives the answer of 0.5.6.
 */
export function appliancesWidgetShown(
  views: readonly ApplianceView[],
  settings: ApplianceSettings,
  timeZone: string,
  nowMs?: number,
  lang?: WidgetLang
): AppliancesWidget & { leftOut?: number } {
  const show = adviceViews(views, settings);
  const w = appliancesWidget(show.shown, timeZone, nowMs, lang);
  if (show.shown.length === views.length) return w;
  return {
    ...w,
    // Plugs are recorded: not the text for a house without plugs.
    none: false,
    ...(show.leftOut > 0 ? { leftOut: show.leftOut } : {}),
  };
}

// --- sluipverbruik (0.4.14) ----------------------------------------

export interface BaseWidget {
  baseW: number | null;
  baseKwhYear: number | null;
  baseEurYear: number | null;
  priceAvg: number | null;
  /** Oldest first, the nights with a value. */
  nights: Array<{ day: string; w: number }>;
  /** The biggest plugs at the quiet moments, then the rest. */
  parts: Array<{ name: string; w: number; rest?: boolean }>;
  /** 0.5.4: the battery's own stand-by, a row of its own. */
  battery: BatteryBase | null;
}

/** What is always on (`usage.ts`): the number, per night, and what is on. */
export function baseWidget(
  u: UsageView | null,
  maxParts = 4,
  lang?: WidgetLang
): BaseWidget {
  const parts: BaseWidget['parts'] = (u?.basePlugs ?? [])
    .slice(0, maxParts)
    .map(p => ({
      // 0.4.29: a lamp without a meter is an estimate.
      name: p.est
        ? `${p.name} (${pick(lang, 'geschat', 'estimated')})`
        : p.name,
      w: Math.round(p.w),
    }));
  // 0.6.0: the rest as tab Apparaten has it (`baseRest`, one rounding):
  // what no plug measures, plus the plugs not shown apart here. It was the
  // total minus the rounded plugs: 30 W where the tab said 29 W.
  const restW = u?.baseRestW ?? null;
  if (u && restW !== null) {
    const rest = baseRest(restW, [], u.basePlugs.slice(maxParts));
    if (rest >= 1)
      parts.push({
        name: pick(lang, 'de rest', 'the rest'),
        w: rest,
        rest: true,
      });
  }
  return {
    baseW: u?.baseW ?? null,
    baseKwhYear: u?.baseKwhYear ?? null,
    baseEurYear: u?.baseEurYear ?? null,
    priceAvg: u?.priceAvg ?? null,
    nights: (u?.perDay ?? [])
      .filter((d): d is { date: string; baseW: number } => d.baseW !== null)
      .map(d => ({ day: shortDay(d.date, lang), w: d.baseW })),
    parts,
    battery: u?.battery ?? null,
  };
}
