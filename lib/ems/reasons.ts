import {
  localTime,
  type PlanBlock,
  type PlannerBattery,
  type PlanResult,
  type PlanRow,
} from './planner';
import { decimalText, euroText } from './amount';
import { chargeKwh, FULL_W } from './plan-show';
import type { BlockAction } from './schedule';
import { pick, toned, type TextLang } from './text-lang';

/**
 * 0.4.7: why the plan charges, holds or discharges, in
 * plain words, per block. Worked out from the plan itself (prices, state of
 * charge, solar per quarter) and the expected house load; with smart plugs
 * it names the devices that use most in that block.
 *
 * Pure: no Homey, no clock. Dutch or English (`lang`), and in the tone of the
 * messages (text-lang.ts). A reason never has an emoji of its own.
 */

export interface ReasonInput {
  rows: readonly PlanRow[];
  blocks: readonly PlanBlock[];
  /** The house load per row (W) the planner counts with (`houseLoad`). */
  houseW: readonly number[];
  /** 0.4.28: the part of the first quarter still to come; none = all. */
  firstPart?: number;
  /** 0.4.28: what the weekly schedule fixes per row; none = nothing. */
  constraints?: ReadonlyArray<BlockAction | null>;
  /** Backup reserve (%), when the plan keeps one. */
  res: number | null;
  /** Round trip efficiency, e.g. 0.91 × 0.91. */
  rte: number;
  zone: string;
  /** 0.4.28: the charge the plan starts with (%). */
  soc0: number;
  /** How low the plan lets the battery go (%): empty. */
  floorPct: number;
  battery: Pick<
    PlannerBattery,
    'capKwh' | 'minSoc' | 'pDisKw' | 'etaC' | 'etaD' | 'etaDC' | 'ownW'
  >;
  /**
   * Optional: per row the devices that use most then, kWh in that
   * quarter, from the plugs that explain the house load.
   */
  devices?: ReadonlyArray<ReadonlyArray<{ name: string; kwh: number }>>;
}

const cents = (v: number): number => Math.round(v * 100);
const Q_MS = 900_000;

/**
 * 0.4.28: hours as people read them. 0.6.10: those that end at midnight say
 * so, and "00:00–00:00" is the whole day. (The blocks of the plan message
 * keep "18:30–24:00", see messages.ts.)
 */
export function spanText(
  from: string,
  to: string,
  lang: TextLang = 'nl'
): string {
  if (to !== '00:00') return `${from}–${to}`;
  if (from === '00:00') {
    return pick(
      lang,
      'de hele dag',
      'all day',
      'de hele dag door',
      'all day long'
    );
  }
  return pick(
    lang,
    `${from} tot middernacht`,
    `${from} to midnight`,
    undefined,
    `${from} till midnight`
  );
}

const upperFirst = (text: string): string =>
  text.charAt(0).toUpperCase() + text.slice(1);

export function kindOf(a: string): 'charge' | 'dis' | 'self' | 'hold' {
  if (/^G\d+$/.test(a)) return 'charge';
  if (/^D\d+$/.test(a)) return 'dis';
  if (a === 'SELF') return 'self';
  return 'hold';
}

/** The rows of each block: blocks follow the rows in order (planner.ts). */
export function spans(i: ReasonInput): Array<[number, number]> {
  const out: Array<[number, number]> = [];
  let at = 0;
  for (const b of i.blocks) {
    out.push([at, Math.min(i.rows.length, at + b.n)]);
    at += b.n;
  }
  return out;
}

/** The hours of a row: of the running quarter only what is still to come. */
const hoursOf = (i: ReasonInput, r: number): number =>
  r === 0 ? 0.25 * (i.firstPart ?? 1) : 0.25;

/** What the house asks in a quarter after the sun on the roof (kWh). */
function askKwh(i: ReasonInput, r: number): number {
  const net = Math.max(0, (i.houseW[r] ?? 0) - (i.rows[r]!.rw ?? 0));
  return (net * hoursOf(i, r)) / 1000;
}

/**
 * 0.4.28: what the battery gives the house in a quarter of
 * self-consumption (kWh). A plan row has the charge at its end but not the
 * power, so: a battery that ends above its floor gave all the house asked,
 * up to its discharge power; one that ends on the floor gave what the drop in
 * charge and the DC sun of that quarter were worth after the discharge loss.
 * Its own use goes first, in both.
 */
export function givenKwh(i: ReasonInput, r: number): number {
  const row = i.rows[r]!;
  const b = i.battery;
  const h = hoursOf(i, r);
  const own = (b.ownW * h) / 1000;
  let out = b.pDisKw * h;
  if (row.soc <= i.floorPct + 0.05) {
    const before = r > 0 ? i.rows[r - 1]!.soc : i.soc0;
    const drop = (Math.max(0, before - row.soc) / 100) * b.capKwh;
    const sun = (((row.dw ?? 0) * h) / 1000) * b.etaDC;
    out = Math.min(out, (drop + sun) * b.etaD);
  }
  return Math.min(askKwh(i, r), Math.max(0, out - own));
}

function sumRows(from: number, to: number, f: (r: number) => number): number {
  let s = 0;
  for (let r = from; r < to; r++) s += f(r);
  return s;
}

/** 0.6.9: what goes in from the grid and the roof in a quarter (kWh). */
export const inKwh = (i: ReasonInput, r: number): number =>
  chargeKwh(i.rows, r, i.soc0, i.firstPart ?? 1, i.battery);

/** Less than this (kWh) is no charge: a full battery that is topped up. */
export const REAL_KWH = 0.05;

/** The mean price of from..to by weight; `plain` when nothing weighs. */
export function meanBy(
  i: ReasonInput,
  from: number,
  to: number,
  kwh: (i: ReasonInput, r: number) => number,
  plain: number
): number {
  const sum = sumRows(from, to, r => kwh(i, r));
  return sum > 0.005
    ? sumRows(from, to, r => kwh(i, r) * i.rows[r]!.p) / sum
    : plain;
}

/** 0.6.9: one charge: the charging blocks that follow each other. */
interface Charge {
  /** Its rows, from..to (over midnight, and full quarters, included). */
  from: number;
  to: number;
  /** What goes in (kWh) and what that costs on average (€/kWh). */
  kwh: number;
  price: number;
}

/**
 * 0.6.9: the charges of the plan. Two blocks around midnight are one, and
 * the price counts what goes in per quarter: a full battery keeps the
 * action "charge" for hours, and those cheap hours made the price wrong
 * (0,158 on screen, 0,258 paid).
 */
export function chargesOf(i: ReasonInput): Charge[] {
  const out: Charge[] = [];
  let at = 0;
  for (const b of i.blocks) {
    const from = at;
    at = Math.min(i.rows.length, at + b.n);
    if (from >= at || kindOf(b.a) !== 'charge') continue;
    const last = out[out.length - 1];
    if (last && last.to === from) last.to = at;
    else out.push({ from, to: at, kwh: 0, price: 0 });
  }
  for (const c of out) {
    c.kwh = sumRows(c.from, c.to, r => inKwh(i, r));
    c.price = meanBy(i, c.from, c.to, inKwh, 0);
  }
  return out;
}

/** The first row of the next real charge from row `at` on, else the end. */
export function chargeAfter(
  i: ReasonInput,
  list: readonly Charge[],
  at: number
): number {
  const next = list.find(c => c.from >= at && c.kwh >= REAL_KWH);
  return next ? next.from : i.rows.length;
}

/** The first block of self-consumption after block k, before row `end`. */
export function selfAfter(
  i: ReasonInput,
  sp: ReadonlyArray<readonly [number, number]>,
  k: number,
  end: number
): number {
  return i.blocks.findIndex(
    (b, j) => j > k && sp[j]![0] < end && kindOf(b.a) === 'self'
  );
}

/** The sun on the battery (DC) in from..to (kWh); a full battery takes none. */
function dcSunKwh(i: ReasonInput, from: number, to: number): number {
  return sumRows(from, to, r =>
    i.rows[r]!.f === 1 ? 0 : ((i.rows[r]!.dw ?? 0) * hoursOf(i, r)) / 1000
  );
}

/**
 * 0.4.28: the dear hours a charge is kept for: around the dearest
 * quarter of self-consumption in from..to, before the battery is empty, the
 * quarters that stay above halfway from `avg` to that price. Null when they
 * are not dearer than `avg`, in whole cents as printed.
 */
export function dearHours(
  i: ReasonInput,
  from: number,
  to: number,
  avg: number
): { from: number; to: number; price: number } | null {
  const uses = (r: number): boolean =>
    i.rows[r]!.a === 'SELF' && givenKwh(i, r) > 0;
  let top = -1;
  for (let r = from; r < to; r++) {
    if (uses(r) && (top < 0 || i.rows[r]!.p > i.rows[top]!.p)) top = r;
    // Empty: what comes after is new charge (sun), not the one kept now.
    if (i.rows[r]!.soc <= i.floorPct + 0.05) to = r + 1;
  }
  if (top < 0) return null;
  const limit = (avg + i.rows[top]!.p) / 2;
  const dear = (r: number): boolean => uses(r) && i.rows[r]!.p >= limit;
  let a = top;
  let b = top + 1;
  while (a > from && dear(a - 1)) a--;
  while (b < to && dear(b)) b++;
  const price = sumRows(a, b, r => i.rows[r]!.p) / (b - a);
  return cents(price) > cents(avg) ? { from: a, to: b, price } : null;
}

/**
 * 0.4.28: whether the weekly schedule makes the battery hold in from..to:
 * in every row, in some or in none. Then its price is not the reason.
 */
function heldBySchedule(
  i: ReasonInput,
  from: number,
  to: number
): 'all' | 'part' | 'none' {
  const n = sumRows(from, to, r => {
    const c = i.constraints?.[r];
    return c?.kind === 'strategy' &&
      (c.strategy === 'hold' || c.strategy === 'no_discharge')
      ? 1
      : 0;
  });
  return n === 0 ? 'none' : n === to - from ? 'all' : 'part';
}

/**
 * 0.6.9: is this charge the one of "Laad vannacht" (`tonight.ts`), or
 * (`empty`) the small one for an empty battery (`empty-charge.ts`)?
 */
export function ownCharge(
  i: ReasonInput,
  from: number,
  to: number,
  empty = false
): 'all' | 'part' | 'none' {
  const n = sumRows(from, to, r => {
    const c = i.constraints?.[r];
    return c?.kind === 'charge' &&
      c.own === true &&
      (c.empty === true) === empty
      ? 1
      : 0;
  });
  return n === 0 ? 'none' : n === to - from ? 'all' : 'part';
}

/** The devices that use most in rows from..to, at least 0,1 kWh each. */
function topDevices(i: ReasonInput, from: number, to: number): string[] {
  if (!i.devices) return [];
  const tot = new Map<string, number>();
  for (let r = from; r < to; r++) {
    for (const d of i.devices[r] ?? []) {
      tot.set(d.name, (tot.get(d.name) ?? 0) + d.kwh);
    }
  }
  return [...tot.entries()]
    .filter(([, k]) => k >= 0.1)
    .sort((a, b) => b[1] - a[1])
    .slice(0, 3)
    .map(([n]) => n);
}

/** One block of the plan with what its reason is worked out from. */
interface Asked {
  i: ReasonInput;
  sp: ReadonlyArray<readonly [number, number]>;
  charges: readonly Charge[];
  k: number;
  lang: TextLang;
  /** 0.6.10: for the plan message: some words differ there, see `said`. */
  message: boolean;
}

/** "Wasmachine", "Wasmachine en Droger", "A, B en C". */
const names = (list: readonly string[], lang: TextLang): string =>
  list.length < 2
    ? list.join('')
    : `${list.slice(0, -1).join(', ')}${pick(lang, ' en ', ' and ')}${list.at(-1)}`;

/** A price in a sentence, below zero as "€ −0,02". */
export const price = (v: number, lang: TextLang): string =>
  euroText(v, 2, lang).replace('−€ ', '€ −');

/** Joins the sentences there are. */
const sentences = (...parts: string[]): string =>
  parts.filter(Boolean).join(' ');

/**
 * 0.6.10: from when to when, in a sentence: "van 13:00 tot 15:00", "van
 * 21:00 tot middernacht" or, the whole day, "de hele dag".
 */
function fromTo(from: string, to: string, lang: TextLang): string {
  if (from === '00:00' && to === '00:00') {
    return pick(lang, 'de hele dag', 'all day', undefined, 'all day long');
  }
  return pick(
    lang,
    `van ${from} tot ${to === '00:00' ? 'middernacht' : to}`,
    `from ${from} ${to === '00:00' ? `${toned('to', 'till')} midnight` : `to ${to}`}`
  );
}

/**
 * One reason per block, in the order of `blocks`, each one or more whole
 * sentences (0.6.10; until then pieces with brackets and semicolons).
 */
export function blockReasons(i: ReasonInput, lang: TextLang = 'nl'): string[] {
  const sp = spans(i);
  const charges = chargesOf(i);
  return i.blocks.map((_, k) =>
    reasonOf({ i, sp, charges, k, lang, message: false })
  );
}

/**
 * 0.6.10: why block `k`, for in the plan message: a question and the reason.
 * The hours stand in the question unless it is the first block of the plan;
 * a charge that pays off is told shorter than on the page.
 */
export function messageReason(
  i: ReasonInput,
  k: number,
  lang: TextLang = 'nl'
): string {
  const b = i.blocks[k]!;
  const sp = spans(i);
  const [from, to] = sp[k]!;
  const text = reasonOf({
    i,
    sp,
    charges: chargesOf(i),
    k,
    lang,
    message: true,
  });
  const kind = kindOf(b.a);
  // A full battery is no choice, so there is no question to ask.
  if (kind === 'charge' && b.full === true) return text;
  const when = k === 0 ? '' : ` ${fromTo(b.startHm, b.endHm, lang)}`;
  const day = b.startHm === '00:00' && b.endHm === '00:00';
  const ask = (nl: string, en: string): string =>
    pick(
      lang,
      `Waarom ${day && when ? `de hele dag ${nl}` : `${nl}${when}`}? ${text}`,
      `Why ${en}${when}? ${text}`
    );
  if (kind === 'charge') return ask('laden', 'charge');
  if (kind === 'dis') {
    if (!sells(i, from, to)) return ask('ontladen', 'discharge');
    return k === 0
      ? ask('verkopen aan het net', 'sell to the grid')
      : ask('verkopen', 'sell');
  }
  if (standsEmpty(i, from, to, b)) {
    return pick(
      lang,
      `Waarom levert de accu${when} niets? ${text}`,
      `Why does the battery supply nothing${when}? ${text}`
    );
  }
  return ask('bewaren', 'hold');
}

/** 0.5.0: a sale to the grid, with the strategy trade. */
export const sells = (i: ReasonInput, from: number, to: number): boolean =>
  from < to && i.rows.slice(from, to).every(r => r.tr === 1);

/** The sun adds charge in from..to. */
const rises = (i: ReasonInput, from: number, to: number): boolean =>
  from < to &&
  i.rows[to - 1]!.soc >= (i.rows[from - 1]?.soc ?? i.rows[from]!.soc) + 1;

/** A hold at the backup reserve. */
const atReserve = (i: ReasonInput, b: PlanBlock): boolean =>
  i.res !== null && b.socEnd <= i.res + 3;

/** A hold because there is nothing to give. */
export const standsEmpty = (
  i: ReasonInput,
  from: number,
  to: number,
  b: PlanBlock
): boolean =>
  !atReserve(i, b) && !rises(i, from, to) && b.socEnd <= i.floorPct + 0.5;

function reasonOf(x: Asked): string {
  const { i, k, lang } = x;
  const [from, to] = x.sp[k]!;
  const b = i.blocks[k]!;
  const kind = kindOf(b.a);
  if (kind === 'charge') return chargeReason(x, from, to, b);
  if (kind === 'self') return selfReason(x, from, to, b);
  if (kind === 'hold') return holdReason(x, from, to, b);
  const avg = price(b.avgPrice, lang);
  if (sells(i, from, to)) {
    return pick(
      lang,
      `Verkopen aan het net levert in deze uren het meest op. De stroomprijs is dan gemiddeld ${avg} per kWh.`,
      `Selling to the grid pays best in these hours. The power price is then ${avg} per kWh on average.`,
      `Kassa! Aan het net levert de lading in deze uren het meest op, bij een stroomprijs van gemiddeld ${avg} per kWh.`,
      `Ka-ching! Selling to the grid pays best in these hours, with a power price of ${avg} per kWh on average.`
    );
  }
  return sentences(
    pick(
      lang,
      'Het weekschema vraagt om ontladen met een vast vermogen.',
      'The weekly schedule is set to discharge at a fixed power.',
      'Het weekschema is de baas, dus de accu stroopt z’n mouwen op en ontlaadt met een vast vermogen.',
      'The weekly schedule is the boss, so the battery rolls up its sleeves and discharges at a fixed power.'
    ),
    costsThen(avg, lang)
  );
}

/** What power costs in the hours of the block. */
const costsThen = (avg: string, lang: TextLang): string =>
  pick(
    lang,
    `Stroom kost dan gemiddeld ${avg} per kWh.`,
    `Power then costs ${avg} per kWh on average.`
  );

function chargeReason(
  x: Asked,
  from: number,
  to: number,
  b: PlanBlock
): string {
  const { i, k, lang, message } = x;
  // 0.6.9: what goes in counts, not the hours it is called charging.
  if (b.full === true) {
    const paid = price(meanBy(i, from, to, askKwh, b.avgPrice), lang);
    const when = message ? fromTo(b.startHm, b.endHm, lang) : '';
    const [nl, en] = message
      ? [`${upperFirst(when)} is de accu`, `${upperFirst(when)} the battery`]
      : ['De accu is', 'The battery'];
    const nlFun = message ? `${upperFirst(when)} zit de accu` : 'De accu zit';
    return pick(
      lang,
      `${nl} vol, dus het huis gebruikt stroom uit het net (gemiddeld ${paid} per kWh).`,
      `${en} is full, so the house uses power from the grid (${paid} per kWh on average).`,
      `${nlFun} tjokvol, dus het huis haalt zijn stroom even uit het net (gemiddeld ${paid} per kWh).`,
      `${en} is full to the brim, so the house gets its power from the grid for a while (${paid} per kWh on average).`
    );
  }
  const kwh = sumRows(from, to, r => inKwh(i, r));
  const mean = meanBy(i, from, to, inKwh, b.avgPrice);
  const avg = price(mean, lang);
  const dcKwh = dcSunKwh(i, from, to);
  const sun = dcKwh >= 0.1 ? `± ${decimalText(dcKwh, 1, lang)} kWh` : null;
  const sunText =
    sun === null
      ? ''
      : pick(
          lang,
          `De zon doet er ${sun} bij.`,
          `The sun adds ${sun}.`,
          `De zon doet er gratis en voor niks ${sun} bij.`,
          `The sun throws in ${sun}, free of charge.`
        );
  const low = ownCharge(i, from, to, true);
  if (low !== 'none') {
    const part = low === 'part';
    return sentences(
      pick(
        lang,
        `De accu is al meer dan 12 uur (bijna) leeg en laadt daarom een beetje bij${part ? '; de rest koos het plan zelf' : ''}.`,
        `The battery has been (almost) empty for more than 12 hours, so it charges a little${part ? '; the plan chose the rest itself' : ''}.`,
        `Alle beetjes helpen: de accu is al meer dan 12 uur (bijna) leeg en laadt daarom een beetje bij.${part ? ' De rest van dit laden koos het plan zelf.' : ''}`,
        `Every little helps: the battery has been (almost) empty for more than 12 hours, so it charges a little.${part ? ' The rest of this charging was the plan’s own choice.' : ''}`
      ),
      costsThen(avg, lang),
      sunText
    );
  }
  const own = ownCharge(i, from, to);
  if (own !== 'none') {
    return sentences(
      own === 'all'
        ? pick(
            lang,
            'Jij koos Laad vannacht: de accu laadt tot hij vol is, uiterlijk tot 07:00.',
            'You chose Charge tonight: the battery charges until it is full, until 07:00 at the latest.',
            'Jouw wens is zijn bevel: je koos Laad vannacht, dus de accu laadt tot hij helemaal vol zit, uiterlijk tot 07:00.',
            'Your wish is its command: you chose Charge tonight, so the battery charges until it is completely full, until 07:00 at the latest.'
          )
        : pick(
            lang,
            'Deels jouw keuze (Laad vannacht), deels de keuze van het plan.',
            'Partly your choice (Charge tonight), partly the choice of the plan.',
            'Jij en het plan zijn het eens: deels laadt de accu omdat jij Laad vannacht koos, deels omdat het plan het wil.',
            'You and the plan agree: the battery charges partly because you chose Charge tonight, partly because the plan wants it to.'
          ),
      costsThen(avg, lang),
      sunText
    );
  }
  if (kwh < REAL_KWH) {
    return sentences(
      pick(
        lang,
        'Alleen nog bijvullen: er gaat bijna niets meer in de accu. Meestal is hij dan zo goed als vol.',
        'Just topping up: almost nothing more goes into the battery. It is usually as good as full by then.',
        'Dit zijn de laatste druppels: er gaat bijna niets meer in de accu, en meestal is hij dan zo goed als vol.',
        'These are the last few drops: almost nothing more goes into the battery, and by then it is usually as good as full.'
      ),
      sunText
    );
  }
  // Where the stored power goes: the self-consumption after this charge
  // (a charge over midnight is two blocks), up to the next one.
  const all = x.charges.find(c => c.from <= from && to <= c.to);
  const end = chargeAfter(i, x.charges, to);
  const selfRows: number[] = [];
  for (let r = all?.to ?? to; r < end; r++) {
    if (i.rows[r]!.a === 'SELF') selfRows.push(r);
  }
  if (selfRows.length === 0) {
    return sentences(
      pick(
        lang,
        `De accu laadt alvast voor later, voor gemiddeld ${avg} per kWh.`,
        `The battery charges for later use, at ${avg} per kWh on average.`,
        `Voorraad inslaan voor later, voor gemiddeld ${avg} per kWh.`,
        `Stocking up for later, at ${avg} per kWh on average.`
      ),
      sunText
    );
  }
  // 0.4.28: what the battery gives, not what the house asks: the
  // hours after it is empty do not use this charge.
  const e = selfRows.reduce((s, r) => s + givenKwh(i, r), 0);
  const c = selfRows.reduce((s, r) => s + givenKwh(i, r) * i.rows[r]!.p, 0);
  const mean2 = e > 0.05 ? c / e : mean;
  const later = price(mean2, lang);
  const loss = `± ${Math.round((1 - i.rte) * 100)} %`;
  if (!(mean > 0)) {
    // Power for nothing: no "times as much", and the loss costs nothing.
    return sentences(
      pick(
        lang,
        `De accu laadt voor gemiddeld ${avg} per kWh. Het huis gebruikt die stroom later bij gemiddeld ${later}.`,
        `The battery charges at ${avg} per kWh on average. The house uses that power later, when it costs ${later} on average.`,
        `Stroom voor gemiddeld ${avg} per kWh: daar zegt de accu geen nee tegen. Het huis gebruikt die later, bij gemiddeld ${later}.`,
        `Power at ${avg} per kWh on average: the battery does not say no to that. The house uses it later, when power costs ${later} on average.`
      ),
      sunText
    );
  }
  const ratio = mean2 / mean;
  const times = decimalText(ratio, 1, lang);
  // 0.6.9: cheap = more than the loss there and back.
  if (ratio * i.rte > 1) {
    if (message) {
      const now = k === 0;
      return pick(
        lang,
        `Stroom kost ${now ? 'in deze uren' : 'dan'} gemiddeld ${avg} per kWh en later ${later}: ${times} keer zo duur. Dat loont, ook al gaat bij laden en ontladen ${loss} verloren.`,
        `Power ${now ? '' : 'then '}costs ${avg} per kWh on average${now ? ' in these hours' : ''}, and ${later} later: ${times} times as much. That pays off, even though ${loss} is lost in charging and discharging.`,
        `${now ? 'Het is' : 'Dan is het'} uitverkoop: gemiddeld ${avg} per kWh, en later is stroom ${times} keer zo duur (${later}). Zelfs met ${loss} verlies bij laden en ontladen is dat een koopje.`,
        `Because the sale is on: ${avg} per kWh on average, and later power costs ${times} times as much (${later}). Even with ${loss} lost in charging and discharging, that is a bargain.`
      );
    }
    return pick(
      lang,
      `De accu laadt goedkoop, voor gemiddeld ${avg} per kWh${sun === null ? '' : `, en de zon doet er ${sun} bij`}. Het huis gebruikt die stroom later bij gemiddeld ${later}: ${times} keer zo duur. Bij laden en ontladen gaat ${loss} verloren.`,
      `The battery charges cheaply, at ${avg} per kWh on average${sun === null ? '' : `, and the sun adds ${sun}`}. The house uses that power later, when it costs ${later} on average: ${times} times as much. Charging and discharging lose ${loss}.`,
      `Het is uitverkoop: gemiddeld ${avg} per kWh${sun === null ? '' : `, en de zon doet er ${sun} bij`}. Later, als stroom gemiddeld ${later} kost (${times} keer zo duur), eet het huis lekker uit eigen voorraad. Bij laden en ontladen gaat ${loss} verloren, maar dat mag de pret niet drukken.`,
      `The sale is on: ${avg} per kWh on average${sun === null ? '' : `, and the sun throws in ${sun}`}. Later, when power costs ${later} on average (${times} times as much), the house happily lives off its own stock. Charging and discharging lose ${loss}, but that does not spoil the fun.`
    );
  }
  const tenths = Math.round(ratio * 10);
  const dearer = tenths > 10;
  const cheaper = tenths < 10;
  return sentences(
    pick(
      lang,
      `De accu laadt voor gemiddeld ${avg} per kWh. Het huis gebruikt die stroom later bij gemiddeld ${later}` +
        (dearer
          ? `: ${times} keer zo duur. Dat verschil gaat op aan het verlies bij laden en ontladen (${loss}).`
          : `, dus ${cheaper ? 'als stroom goedkoper is' : 'voor ongeveer dezelfde prijs'}. Bij laden en ontladen gaat ${loss} verloren.`),
      `The battery charges at ${avg} per kWh on average. The house uses that power later, when it costs ${later} on average` +
        (dearer
          ? `: ${times} times as much. The loss in charging and discharging (${loss}) uses up that difference.`
          : `, so ${cheaper ? 'when power is cheaper' : 'about the same price'}. Charging and discharging lose ${loss}.`),
      `De accu laadt voor gemiddeld ${avg} per kWh, ` +
        (dearer
          ? `en later kost stroom gemiddeld ${later} (${times} keer zo duur). Rijk word je er niet van: het verlies bij laden en ontladen (${loss}) snoept dat verschil weer op.`
          : cheaper
            ? `terwijl stroom later gemiddeld maar ${later} kost. Voor de prijs hoeft hij het dus niet te doen, want bij laden en ontladen gaat ook nog ${loss} verloren.`
            : `en later kost stroom gemiddeld ${later}. Qua prijs is dat lood om oud ijzer, en bij laden en ontladen raakt ook nog ${loss} zoek.`),
      `The battery charges at ${avg} per kWh on average, ` +
        (dearer
          ? `and later power costs ${later} on average (${times} times as much). It will not make you rich: the loss in charging and discharging (${loss}) gobbles up the difference.`
          : cheaper
            ? `while power later costs just ${later} on average. So it is not doing this for the price, as charging and discharging lose another ${loss}.`
            : `and later power costs ${later} on average. Price-wise it is six of one and half a dozen of the other, and ${loss} goes missing in charging and discharging.`)
    ),
    sunText
  );
}

function selfReason(x: Asked, from: number, to: number, b: PlanBlock): string {
  const { i, lang } = x;
  const ask = sumRows(from, to, r => askKwh(i, r));
  const given = sumRows(from, to, r => givenKwh(i, r));
  // 0.6.9: the price of what the house asks, not of the hours.
  const avg = price(meanBy(i, from, to, askKwh, b.avgPrice), lang);
  const list = topDevices(i, from, to);
  const top = names(list, lang);
  const many = list.length > 1;
  const sunKwh = sumRows(
    from,
    to,
    r => ((i.rows[r]!.rw ?? 0) * hoursOf(i, r)) / 1000
  );
  const sun = sunKwh >= 0.1 ? `± ${decimalText(sunKwh, 1, lang)} kWh` : null;
  /** The sun on the roof as a sentence of its own, with playful words. */
  const roof = (nlFun: string, enFun: string): string =>
    sun === null
      ? ''
      : pick(
          lang,
          `De zon op het dak geeft ${sun}.`,
          `The sun on the roof gives ${sun}.`,
          `De zon op het dak ${nlFun} ${sun}.`,
          `The sun on the roof ${enFun} ${sun}.`
        );
  const most = (nlFun: string, enFun: string): string =>
    top === ''
      ? ''
      : pick(
          lang,
          `Het meeste gaat naar ${top}.`,
          `Most of it goes to ${top}.`,
          `${top} ${nlFun}.`,
          `${top} ${enFun}.`
        );
  const guzzles = (): string =>
    most(
      many ? 'zijn de grootste slokoppen' : 'is de grootste slokop',
      many ? 'are the biggest guzzlers' : 'is the biggest guzzler'
    );
  const little = ask <= 0.05; // too little to name an amount
  const askText = `± ${decimalText(ask, 1, lang)} kWh`;
  const givenText = `± ${decimalText(given, 1, lang)} kWh`;
  // 0.4.28: the house and the battery apart. 95 % or the same
  // number on the screen is all of it.
  if (given >= 0.95 * ask || (!little && givenText === askText)) {
    return sentences(
      little
        ? pick(
            lang,
            'De accu levert wat het huis vraagt (NOM), en dat is bijna niets.',
            'The battery supplies what the house asks for and keeps the meter near zero. That is almost nothing.',
            'Het huis vraagt bijna niets, dus dit doet de accu op z’n sloffen.',
            'The house asks for next to nothing, so the battery can do this with its eyes closed.'
          )
        : pick(
            lang,
            `De accu levert wat het huis vraagt (NOM): naar verwachting ${askText}, bij gemiddeld ${avg} per kWh.`,
            `The battery supplies what the house asks for and keeps the meter near zero: ${askText} expected, at ${avg} per kWh on average.`,
            `De accu neemt het huis voor zijn rekening en houdt een recht lijntje rond de 0 W: naar verwachting ${askText}, bij gemiddeld ${avg} per kWh.`,
            `The battery has the house covered and keeps a nice flat line around 0 W: ${askText} expected, at ${avg} per kWh on average.`
          ),
      roof('helpt een handje met', 'lends a hand with'),
      most(
        `${many ? 'lusten' : 'lust'} er wel pap van`,
        `${many ? 'have' : 'has'} the biggest appetite`
      )
    );
  }
  if (given < 0.05) {
    return sentences(
      pick(
        lang,
        `De accu staat op zijn minimum, dus het huis ${little ? 'gebruikt een klein beetje stroom' : `haalt ${askText}`} uit het net, voor gemiddeld ${avg} per kWh.`,
        `The battery is at its minimum, so the house ${little ? 'uses a little power' : `takes ${askText}`} from the grid, at ${avg} per kWh on average.`,
        `De accu staat op zijn minimum en heeft even niets te bieden, dus het huis haalt ${little ? 'een klein beetje stroom' : askText} uit het net, voor gemiddeld ${avg} per kWh.`,
        `The battery is at its minimum and has nothing to offer for now, so the house takes ${little ? 'a little power' : askText} from the grid, at ${avg} per kWh on average.`
      ),
      guzzles(),
      sun === null
        ? ''
        : pick(
            lang,
            roof('', ''),
            roof('', ''),
            `De zon op het dak doet ook een duit in het zakje: ${sun}.`,
            `The sun on the roof chips in ${sun}.`
          )
    );
  }
  // 0.4.28: a battery that starts empty only passes on its own panels' sun;
  // without those words "minimum" and "levert" seem to contradict.
  const before = from > 0 ? i.rows[from - 1]!.soc : i.soc0;
  if (before <= i.floorPct + 1) {
    return sentences(
      pick(
        lang,
        `Het huis vraagt ${askText} bij gemiddeld ${avg} per kWh. De accu staat op zijn minimum, maar geeft ${givenText} zon van zijn eigen panelen door; de rest komt uit het net.`,
        `The house asks for ${askText} at ${avg} per kWh on average. The battery is at its minimum, but passes on ${givenText} of sun from its own panels; the rest comes from the grid.`,
        `De accu staat op zijn minimum, maar speelt voor doorgeefluik: ${givenText} zon van zijn eigen panelen gaat zo het huis in. Het huis vraagt ${askText} bij gemiddeld ${avg} per kWh, dus de rest komt uit het net.`,
        `The battery is at its minimum, but plays go-between: ${givenText} of sun from its own panels goes straight into the house. The house asks for ${askText} at ${avg} per kWh on average, so the rest comes from the grid.`
      ),
      ...(top !== '' && sun !== null
        ? [
            pick(
              lang,
              sentences(guzzles(), roof('', '')),
              sentences(guzzles(), roof('', '')),
              guzzles().replace(
                /\.$/,
                `, en de zon op het dak doet er ${sun} bij.`
              ),
              guzzles().replace(/\.$/, `, and the sun on the roof adds ${sun}.`)
            ),
          ]
        : [
            guzzles(),
            sun === null
              ? ''
              : pick(
                  lang,
                  roof('', ''),
                  roof('', ''),
                  `De zon op het dak doet er ${sun} bij.`,
                  `The sun on the roof adds ${sun}.`
                ),
          ])
    );
  }
  const hungry =
    top === ''
      ? pick(
          lang,
          'Het huis heeft trek en vraagt',
          'The house is hungry and asks for'
        )
      : pick(
          lang,
          `${top} ${many ? 'hebben' : 'heeft'} trek: het huis vraagt`,
          `${top} ${many ? 'are' : 'is'} hungry: the house asks for`
        );
  return pick(
    lang,
    sentences(
      `Het huis vraagt ${askText} bij gemiddeld ${avg} per kWh${top === '' ? '' : `, vooral voor ${top}`}. De accu levert daarvan ${givenText}, de rest komt uit het net.`,
      roof('', '')
    ),
    sentences(
      `The house asks for ${askText} at ${avg} per kWh on average${top === '' ? '' : `, mostly for ${top}`}. The battery supplies ${givenText} of that, the rest comes from the grid.`,
      roof('', '')
    ),
    `${hungry} ${askText} bij gemiddeld ${avg} per kWh. De accu zet ${givenText} op tafel` +
      (sun === null
        ? ' en het net vult de rest aan.'
        : `, het net vult de rest aan en de zon op het dak strooit er ${sun} overheen.`),
    `${hungry} ${askText} at ${avg} per kWh on average. The battery dishes up ${givenText}` +
      (sun === null
        ? ' and the grid tops up the rest.'
        : `, the grid tops up the rest and the sun on the roof sprinkles ${sun} on top.`)
  );
}

function holdReason(x: Asked, from: number, to: number, b: PlanBlock): string {
  const { i, k, lang, message } = x;
  // Hold: at the backup reserve, or saving the charge for later.
  if (atReserve(i, b)) {
    return pick(
      lang,
      `De accu levert niets meer: de noodstroomreserve van ${i.res} % blijft bewaard.`,
      `The battery does not discharge any further: the backup reserve of ${i.res} % is kept.`,
      `Je weet maar nooit: de accu houdt ${i.res} % achter de hand voor als de stroom uitvalt, en ontlaadt dus niet verder.`,
      `You never know: the battery keeps ${i.res} % up its sleeve in case the power goes out, so it does not discharge any further.`
    );
  }
  if (standsEmpty(i, from, to, b)) {
    // In the message the question has just said "de accu".
    const at = `(${Math.round(i.floorPct)} %)`;
    return pick(
      lang,
      `${message ? 'Hij' : 'De accu'} staat op zijn minimum ${at} en kan niets leveren.`,
      `${message ? 'It' : 'The battery'} is at its minimum ${at} and cannot supply anything.`,
      `Op is op: ${message ? 'hij' : 'de accu'} staat op zijn minimum ${at} en heeft niets meer te geven.`,
      `The cupboard is bare: ${message ? 'it' : 'the battery'} is at its minimum ${at} and has nothing left to give.`
    );
  }
  const sunText = rises(i, from, to)
    ? pick(
        lang,
        'Intussen laadt de zon de accu bij.',
        'Meanwhile the sun tops up the battery.',
        'Ondertussen pikt de accu een zonnetje mee.',
        'Meanwhile the battery soaks up some sun.'
      )
    : '';
  const avg = price(b.avgPrice, lang);
  const held = heldBySchedule(i, from, to);
  if (held === 'all') {
    return sentences(
      pick(
        lang,
        'Het weekschema vraagt om bewaren.',
        'The weekly schedule is set to hold.',
        'Het weekschema zegt bewaren, dus de accu houdt zich netjes in.',
        'The weekly schedule says hold, so the battery politely sits on its hands.'
      ),
      costsThen(avg, lang),
      sunText
    );
  }
  // 0.4.28: the dear hours up to the next charge, not the mean of
  // the whole next block: a cheap late evening hides the peak in it.
  const end = chargeAfter(i, x.charges, to);
  const next = selfAfter(i, x.sp, k, end);
  const dear = next < 0 ? null : dearHours(i, x.sp[next]![0], end, b.avgPrice);
  if (dear === null && held === 'part') {
    return sentences(
      pick(
        lang,
        'Het weekschema vraagt voor een deel van deze uren om bewaren; de rest koos het plan zelf.',
        'The weekly schedule is set to hold in part of these hours; the plan chose the rest itself.',
        'Deels moeten, deels willen: een stuk bewaren komt van het weekschema, de rest koos het plan zelf.',
        'Part duty, part choice: some of the holding comes from the weekly schedule, the rest was the plan’s own idea.'
      ),
      costsThen(avg, lang),
      sunText
    );
  }
  if (next < 0) {
    const nl = `Ontladen levert ${k === 0 ? 'nu' : 'dan'} te weinig op (gemiddeld ${avg} per kWh)`;
    const en = `Discharging pays too little ${k === 0 ? 'now' : 'then'} (${avg} per kWh on average)`;
    return sentences(
      pick(
        lang,
        `${nl}.`,
        `${en}.`,
        `${nl}; wat in ’t vat zit, verzuurt niet.`,
        `${en}; waste not, want not.`
      ),
      sunText
    );
  }
  if (dear === null) {
    return sentences(
      pick(
        lang,
        `De accu bewaart zijn lading voor later: ontladen levert in deze uren (gemiddeld ${avg} per kWh) niet meer op dan straks.`,
        `The battery holds its charge for later: discharging in these hours (${avg} per kWh on average) pays no more than it will later on.`,
        `Geen haast: straks is de lading minstens zoveel waard, dus de accu bewaart hem nog even. Stroom kost in deze uren gemiddeld ${avg} per kWh.`,
        `No rush: the charge will be worth at least as much later, so the battery hangs on to it a little longer. Power costs ${avg} per kWh on average in these hours.`
      ),
      sunText
    );
  }
  const d0 = localTime(i.rows[dear.from]!.t, i.zone);
  const d1 = localTime(i.rows[dear.to - 1]!.t + Q_MS, i.zone);
  const tomorrow = d0.date === b.date ? '' : pick(lang, 'morgen ', 'tomorrow ');
  const hours = `${tomorrow}${spanText(d0.hm, d1.hm, lang)}`;
  const then = price(dear.price, lang);
  return sentences(
    pick(
      lang,
      `De accu bewaart zijn lading voor ${hours}. Dan kost stroom gemiddeld ${then} per kWh, in deze uren ${avg}.`,
      `The battery holds its charge for ${hours}. Power then costs ${then} per kWh on average, against ${avg} in these hours.`,
      `Geduld is een schone zaak: de accu bewaart zijn lading voor ${hours}. Dan kost stroom gemiddeld ${then} per kWh, in deze uren maar ${avg}.`,
      `Good things come to those who wait: the battery holds its charge for ${hours}. Power then costs ${then} per kWh on average, against just ${avg} in these hours.`
    ),
    sunText
  );
}

/** Why charging from the grid does not pay anywhere in this plan (€/kWh). */
export interface NoCharge {
  /** The last local date of the plan. */
  until: string;
  /** The cheapest quarter. */
  low: number;
  /** The same per kWh that comes out again. */
  loss: number;
  /** And with the minimum profit, when there is one. */
  min: number | null;
  /** The dearest quarter after the cheapest. */
  high: number;
}

/**
 * 0.4.28: the numbers that say why the plan charges nothing from the
 * grid and costs the same as without steering. Null when it does charge or
 * differs, and when the numbers do not prove it: for every quarter (price +
 * minimum profit) ÷ round trip efficiency must reach all later prices, as
 * the planner weighs it (a charge can only be used afterwards).
 */
export function noCharge(
  plan: Pick<PlanResult, 'rows' | 'plan' | 'ref' | 'refRes'>,
  rte: number,
  minProfit: number,
  zone: string
): NoCharge | null {
  const { rows } = plan;
  const ref = plan.refRes ?? plan.ref;
  if (!plan.plan || !ref || rows.length < 2 || !(rte > 0)) return null;
  if (plan.plan.gridChargeKwh > 0.005) return null;
  if (cents(plan.plan.netEur) !== cents(ref.netEur)) return null;
  const last = rows.length - 1;
  let low = last;
  let high = -Infinity;
  let later = -Infinity;
  for (let r = last; r >= 0; r--) {
    const { p } = rows[r]!;
    if (later > (p + minProfit) / rte) return null;
    if (p <= rows[low]!.p) {
      low = r;
      high = later;
    }
    later = Math.max(later, p);
  }
  const { p } = rows[low]!;
  // The cheapest comes last (nothing after it), or power costs nothing.
  if (low === last || p <= 0) return null;
  return {
    until: localTime(rows[last]!.t, zone).date,
    low: p,
    loss: p / rte,
    min: minProfit > 0 ? (p + minProfit) / rte : null,
    high,
  };
}

/** 0.5.4: a stretch of the plan: start, end (epoch ms), mean price. */
export interface PlanSpan {
  from: number;
  to: number;
  /** €/kWh. */
  price: number;
}

/**
 * 0.5.4: the first charge from the grid the plan can explain, in
 * numbers, for the notes on the plan charts and the widget Energieplan.
 */
export interface PlanTrade {
  /**
   * The charge (0.6.9: over midnight too, only the quarters that something
   * goes in) and what it costs per kWh, by what goes in.
   */
  charge: PlanSpan;
  /**
   * Where that charge goes: the quarters of self-consumption after it in
   * which the battery gives, up to the next charge or until it is empty;
   * the price weighted by what it gives then.
   */
  use: PlanSpan;
  /** What a kWh loses on the way in and out, in ct: charge price × (1 ÷ rte − 1). */
  lossCt: number;
  /** The battery charges in the cheapest quarter of the plan. */
  cheapest: boolean;
  /** 0.6.9: a price in it is a guess (`price-guess-run.ts`). */
  g?: 1;
}

/** 0.5.4: a hold that keeps the charge for dear hours later. */
export interface PlanHold {
  /** The hold block (epoch ms). */
  from: number;
  to: number;
  /** The charge it keeps (%), at the end of the block. */
  socPct: number;
  /** The dear hours it keeps the charge for. */
  dear: PlanSpan;
  /** 0.6.9: those hours have a guessed price. */
  g?: 1;
}

export interface PlanNotes {
  trade: PlanTrade | null;
  hold: PlanHold | null;
}

const r4 = (v: number): number => Math.round(v * 10000) / 10000;

/**
 * 0.5.4: the numbers behind the reasons, for at most two notes on
 * a plan chart: the first charge block whose power the house later uses at
 * a higher price, and the first hold that keeps the charge for dearer
 * hours (as `blockReasons` says "bewaren voor …"). Null where the plan has
 * none. Pure, as blockReasons.
 */
export function planNotes(i: ReasonInput): PlanNotes {
  const sp = spans(i);
  const startOf = (r: number): number => i.rows[r]!.t;
  const endOf = (r: number): number => i.rows[r]!.t + Q_MS;
  const charges = chargesOf(i);
  let trade: PlanTrade | null = null;
  for (const g of charges) {
    if (g.kwh < REAL_KWH) continue;
    // 0.6.9: not for "Laad vannacht" (its reason is the button, not the price)
    // nor for the small charge of an empty battery.
    const own = sumRows(g.from, g.to, r =>
      ownCharge(i, r, r + 1) === 'all' || ownCharge(i, r, r + 1, true) === 'all'
        ? inKwh(i, r)
        : 0
    );
    if (own >= REAL_KWH) continue;
    const end = chargeAfter(i, charges, g.to);
    let e = 0;
    let c = 0;
    let a = -1;
    let z = -1;
    for (let r = g.to; r < end; r++) {
      if (i.rows[r]!.a === 'SELF') {
        const kwh = givenKwh(i, r);
        if (kwh > 0.005) {
          if (a < 0) a = r;
          z = r;
          e += kwh;
          c += kwh * i.rows[r]!.p;
        }
      }
      // Empty: what comes after is new charge (sun), not this one.
      if (i.rows[r]!.soc <= i.floorPct + 0.05) break;
    }
    if (a < 0 || e < 0.05 || !(i.rte > 0) || cents(c / e) <= cents(g.price)) {
      continue;
    }
    // 0.6.9: from the first to the last quarter that something goes in, and
    // the cheapest quarter only when it is one of those.
    const fills: number[] = [];
    for (let r = g.from; r < g.to; r++) {
      if (inKwh(i, r) * 1000 >= FULL_W * hoursOf(i, r)) fills.push(r);
    }
    if (fills.length === 0) continue;
    const low = Math.min(...i.rows.map(r => r.p));
    trade = {
      charge: {
        from: startOf(fills[0]!),
        to: endOf(fills[fills.length - 1]!),
        price: r4(g.price),
      },
      use: { from: startOf(a), to: endOf(z), price: r4(c / e) },
      lossCt: Math.round(g.price * (1 / i.rte - 1) * 10000) / 100,
      cheapest: fills.some(r => i.rows[r]!.p <= low + 1e-9),
    };
    break;
  }
  let hold: PlanHold | null = null;
  for (let k = 0; k < i.blocks.length && hold === null; k++) {
    const b = i.blocks[k]!;
    const [from, to] = sp[k]!;
    if (from >= to) continue;
    const kind = kindOf(b.a);
    if (kind !== 'hold') continue;
    // As blockReasons: not the backup reserve, not empty, not the schedule.
    if (i.res !== null && b.socEnd <= i.res + 3) continue;
    const rising =
      i.rows[to - 1]!.soc >= (i.rows[from - 1]?.soc ?? i.rows[from]!.soc) + 1;
    if (!rising && b.socEnd <= i.floorPct + 0.5) continue;
    if (heldBySchedule(i, from, to) === 'all') continue;
    const end = chargeAfter(i, charges, to);
    const next = selfAfter(i, sp, k, end);
    if (next < 0) continue;
    const dear = dearHours(i, sp[next]![0], end, b.avgPrice);
    if (dear === null) continue;
    hold = {
      from: startOf(from),
      to: endOf(to - 1),
      socPct: Math.round(b.socEnd),
      dear: {
        from: startOf(dear.from),
        to: endOf(dear.to - 1),
        price: r4(dear.price),
      },
    };
  }
  return { trade, hold };
}
