import type { WeatherHour } from '../solar/weather';
import { CELL_OFFSET_C } from './cold';
import { coldBlock, type ColdRun } from './cold-plan';
import { chargeKwh } from './plan-show';
import {
  localTime,
  type LocalTime,
  type PlannerBattery,
  type PlanResult,
} from './planner';
import type { TextLang } from './text-lang';
import {
  coldBatteryText,
  coldUseText,
  fogText,
  fullOfSunText,
  greyText,
  lookBackText,
  negativePriceText,
  sunnyText,
  type ColdCharge,
} from './weather-text';

/**
 * 0.6.10: the sentence about the weather in the plan message: at most one,
 * the most important first. What says something about tomorrow or tonight goes
 * before what is so all winter (a cold battery). Something that is not known
 * is not said.
 *
 * Pure: no Homey, no clock.
 */

export interface WeatherPlanInput {
  now: number;
  zone: string;
  /** The plan as it steers. */
  plan: PlanResult;
  battery: PlannerBattery;
  /** What is left of the running quarter (0–1). */
  firstPart: number;
  /** The most the battery charges with (W). */
  chargeW: number;
  cold: ColdRun | null;
  /** The use of the house the plan counts with, per quarter (W). */
  houseW: readonly number[];
  /** What a kWh fed back gives, per quarter; null = not known. */
  exportEur: ReadonlyArray<number | null>;
  hours: readonly WeatherHour[];
  /** Expected tomorrow (kWh) and its clouds (%); null = not known. */
  tomorrowKwh: number | null;
  cloudTomorrow: number | null;
  /** What the cold of tomorrow adds to the use, once that is proven. */
  tempTomorrow: { tempC: number; kwh: number } | null;
  /** Today after sunset; null before that, or not known. */
  day: DayLook | null;
  /** The ids that a plan message of today had already: not again. */
  told?: readonly string[];
}

export interface DayLook {
  gotKwh: number;
  wantKwh: number;
  socNow: number | null;
  /** The charge the plan of this morning had for this moment. */
  socPlanned: number | null;
}

export interface WeatherLine {
  id: string;
  text: string;
}

/** Less than this into the battery in a quarter is not charging (kWh). */
const CHARGE_KWH = 0.025;
/** "Grey": less than this (kWh), or clouds with less than half a battery. */
const GREY_KWH = 1.5;
const GREY_CLOUD = 80;
/** Below this many clouds (%) nobody calls a day grey. */
const CLEAR_CLOUD = 50;
/** The least that is worth a sentence (kWh). */
const LEAST_KWH = 0.5;
/** A battery above this is not cold (°C, cells). */
const COLD_BELOW_C = 15;

interface Row {
  i: number;
  t: number;
  L: LocalTime;
  /** From the grid into the battery (kWh, AC side). */
  inKwh: number;
  sunW: number;
  /** The charge at its start and end (%). */
  s0: number;
  s1: number;
}

const isNight = (hm: string): boolean => hm >= '22:00' || hm < '07:00';
const Q_MS = 900_000;

function readRows(i: WeatherPlanInput): Row[] {
  const soc0 = i.plan.inp.soc ?? 0;
  return i.plan.rows.map((r, k) => ({
    i: k,
    t: r.t,
    L: localTime(r.t, i.zone),
    inKwh: chargeKwh(i.plan.rows, k, soc0, i.firstPart, i.battery),
    sunW: r.rw + r.dw,
    s0: k === 0 ? soc0 : i.plan.rows[k - 1]!.soc,
    s1: r.soc,
  }));
}

/** Rows after each other for which `ok` holds. */
function runsOf(rows: readonly Row[], ok: (r: Row) => boolean): Row[][] {
  const out: Row[][] = [];
  let run: Row[] = [];
  for (const r of rows) {
    if (ok(r)) run.push(r);
    else if (run.length > 0) {
      out.push(run);
      run = [];
    }
  }
  if (run.length > 0) out.push(run);
  return out;
}

const sum = <T>(list: readonly T[], f: (x: T) => number): number =>
  list.reduce((t, x) => t + f(x), 0);
const kwhOf = (rows: readonly Row[]): number =>
  sum(rows, r => (r.sunW * 0.25) / 1000);
const hmAfter = (r: Row, zone: string): string =>
  localTime(r.t + Q_MS, zone).hm;

/** The hours of the clock a stretch of rows covers. */
const spanOf = (
  rows: readonly Row[],
  zone: string
): { from: string; to: string } => ({
  from: rows[0]!.L.hm,
  to: hmAfter(rows.at(-1)!, zone),
});

interface Ctx {
  i: WeatherPlanInput;
  rows: Row[];
  today: string;
  tomorrow: string | null;
  hour: number;
}

/** weer.negatieve_prijs_zon: tomorrow, sun while power costs nothing. */
function negativePrice(c: Ctx, lang: TextLang): string | null {
  const { i, rows } = c;
  if (c.hour < 16 || i.tomorrowKwh === null || i.tomorrowKwh <= 1) return null;
  const own = i.plan.rows;
  const day = rows.filter(
    r => r.L.date === c.tomorrow && r.L.hm >= '06:00' && r.L.hm < '20:00'
  );
  const run = runsOf(day, r => own[r.i]!.p <= 0 && own[r.i]!.g !== 1)
    .filter(x => x.length >= 4)
    .sort((a, b) => b.length - a.length)[0];
  if (run === undefined || kwhOf(run) < LEAST_KWH) return null;
  const before = rows.filter(
    r => r.L.date === c.tomorrow && r.L.hm >= '05:00' && r.t < run[0]!.t
  );
  if (before.length === 0) return null;
  const start = run[0]!.s0;
  const makesRoom = Math.max(...before.map(r => r.s0)) - start >= 5;
  const charges = run.at(-1)!.s1 - start >= 5;
  if (!makesRoom || !charges) return null;
  return negativePriceText(
    { span: spanOf(run, i.zone), eur: sum(run, r => own[r.i]!.p) / run.length },
    lang
  );
}

/** weer.morgen_grijs: little sun, and the plan charges tonight. */
function grey(c: Ctx, lang: TextLang): string | null {
  const { i, rows } = c;
  const sun = i.tomorrowKwh;
  if (c.hour < 16 || sun === null || c.tomorrow === null) return null;
  const clouds = i.cloudTomorrow !== null && i.cloudTomorrow >= GREY_CLOUD;
  if (!(sun < GREY_KWH || (clouds && sun < i.battery.capKwh / 2))) return null;
  // Few panels in a clear winter: little sun, but the day is not grey.
  if (i.cloudTomorrow !== null && i.cloudTomorrow < CLEAR_CLOUD) return null;
  const block = runsOf(rows, r => r.inKwh > CHARGE_KWH)
    .filter(b => {
      const mid = localTime((b[0]!.t + b.at(-1)!.t + Q_MS) / 2, i.zone);
      return (
        isNight(mid.hm) &&
        (mid.date === c.today || (mid.date === c.tomorrow && mid.hm < '07:00'))
      );
    })
    .sort((a, b) => sum(b, r => r.inKwh) - sum(a, r => r.inKwh))[0];
  if (block === undefined) return null;
  const own = i.plan.rows;
  if (block.some(r => own[r.i]!.g === 1)) return null; // a guessed price
  const kwh = sum(block, r => r.inKwh);
  return greyText(
    {
      sunKwh: sun,
      charge: spanOf(block, i.zone),
      eur: sum(block, r => r.inKwh * own[r.i]!.p) / kwh,
    },
    lang
  );
}

/** weer.morgen_zonnig: the sun fills the battery, so not from the grid. */
function sunny(c: Ctx, lang: TextLang): string | null {
  const { i, rows } = c;
  const sun = i.tomorrowKwh;
  if (c.hour < 16 || sun === null || c.tomorrow === null) return null;
  const cap = i.battery.capKwh;
  const first = rows.find(r => r.L.date === c.tomorrow && r.sunW >= 100);
  if (first === undefined) return null;
  const last = rows
    .filter(r => r.L.date === c.tomorrow && r.sunW >= 100)
    .at(-1)!;
  if (rows.some(r => r.t <= last.t && r.inKwh > CHARGE_KWH)) return null;
  const room = Math.max(0, i.battery.maxSoc - first.s0 / 100) * cap;
  // A battery that is full already leaves no room for anything.
  if (room < 0.1 * cap || sun < room || sun < 0.4 * cap) return null;
  return sunnyText({ sunKwh: sun }, lang);
}

/** weer.dag_terugblik: it came out a quarter or more different. */
function lookBack(c: Ctx, lang: TextLang): string | null {
  const d = c.i.day;
  if (c.hour < 16 || d === null || d.wantKwh < LEAST_KWH) return null;
  const more = d.gotKwh - d.wantKwh;
  if (Math.abs(more) < 0.25 * d.wantKwh) return null;
  let soc: { now: number; planned: number } | null = null;
  if (d.socNow !== null && d.socPlanned !== null) {
    const kwh = ((d.socNow - d.socPlanned) / 100) * c.i.battery.capKwh;
    // Only when the sun explains what the battery has more or less.
    if (
      Math.abs(d.socNow - d.socPlanned) >= 5 &&
      Math.abs(kwh - more) <= 0.25 * Math.abs(more) + 0.2
    ) {
      soc = { now: d.socNow, planned: d.socPlanned };
    }
  }
  return lookBackText({ gotKwh: d.gotKwh, wantKwh: d.wantKwh, soc }, lang);
}

/** weer.koude_accu: what the cold does to the next charge from the grid. */
export function coldCharge(i: WeatherPlanInput): ColdCharge | null {
  const { cold, plan } = i;
  if (cold === null || plan.rows.length === 0) return null;
  const cellC = cold.sensor[0]! - CELL_OFFSET_C;
  if (!(cellC < COLD_BELOW_C)) return null; // the same table holds in heat
  const b = coldBlock(plan, cold);
  if (b === null) {
    const w = cold.caps[0]!;
    return w > 0 && w < i.chargeW ? { cellC, slowW: w, block: null } : null;
  }
  const first = plan.rows[b.from]!;
  if (b.n === 0 || first.t - i.now > 24 * 3_600_000) return null;
  const slowW = Math.min(...cold.caps.slice(b.from, b.from + b.n));
  if (!(slowW > 0)) return null;
  const L = localTime(first.t, i.zone);
  const whole = b.n === b.end - b.from;
  return {
    cellC,
    slowW,
    block: {
      night: isNight(L.hm),
      ...(first.t <= i.now ? { now: true } : {}),
      hm: L.hm,
      tomorrow: L.date !== localTime(i.now, i.zone).date,
      slowMin: whole ? null : b.n * 15,
      fullW: Math.min(i.chargeW, plan.rows[whole ? b.from : b.from + b.n]!.x),
    },
  };
}

/** weer.koud_verbruik: the cold of tomorrow asks more of the house. */
function coldUse(c: Ctx, lang: TextLang): string | null {
  const t = c.i.tempTomorrow;
  return c.hour >= 16 && t !== null && t.kwh >= LEAST_KWH && t.tempC <= 8
    ? coldUseText(t, lang)
    : null;
}

const isFog = (code: number | null): boolean => code === 45 || code === 48;

/** weer.mist: fog in the morning, and most of the sun behind it. */
function fog(c: Ctx, lang: TextLang): string | null {
  const { i } = c;
  if (c.hour >= 12) return null;
  const HOUR = 3_600_000;
  const ahead = i.hours.filter(h => h.t + HOUR > i.now);
  let k = ahead.findIndex(h => isFog(h.code));
  if (k < 0 || k > 1) return null; // now, or within the hour
  while (k < ahead.length && isFog(ahead[k]!.code)) k++;
  const clear = ahead[k];
  if (clear === undefined) return null;
  const E = localTime(clear.t, i.zone);
  if (E.date !== c.today || E.hm <= '10:00' || E.hm > '13:00') return null;
  const day = c.rows.filter(r => r.L.date === c.today);
  const after = day.filter(r => r.t >= clear.t);
  const kwh = kwhOf(after);
  if (kwh < LEAST_KWH || kwh < 0.6 * kwhOf(day)) return null;
  // The three whole hours with the most of it.
  let best: Row[] = [];
  for (const a of after) {
    if (!a.L.hm.endsWith(':00')) continue;
    const w = after.filter(r => r.t >= a.t && r.t < a.t + 3 * HOUR);
    if (w.length === 12 && (best.length === 0 || kwhOf(w) > kwhOf(best) + 1e-9))
      best = w;
  }
  if (best.length === 0) return null;
  return fogText(
    {
      untilHm: E.hm,
      sunKwh: kwh,
      mostly: spanOf(best, i.zone),
      waits: !day.some(r => r.t < best[0]!.t && r.inKwh > CHARGE_KWH),
    },
    lang
  );
}

/** weer.accu_vol_zon: full of sun before 14:00, and more to come. */
function fullOfSun(c: Ctx, lang: TextLang): string | null {
  const { i } = c;
  if (c.hour >= 12) return null;
  const day = c.rows.filter(r => r.L.date === c.today);
  const top = i.battery.maxSoc * 100 - 1;
  const at = day.findIndex(r => r.s1 >= top);
  if (at < 0 || day[0]!.s0 >= top - 4) return null;
  const hm = hmAfter(day[at]!, i.zone);
  const cap = i.battery.capKwh;
  const filled = ((day[at]!.s1 - day[0]!.s0) / 100) * cap;
  const grid = sum(day.slice(0, at + 1), r => r.inKwh) * i.battery.etaC;
  // By the sun, not by the grid.
  if (hm >= '14:00' || day[at]!.sunW < 200 || grid > filled / 2) return null;
  let roof = 0;
  let own = 0;
  let eur = 0;
  let known = true;
  for (const r of day.slice(at + 1)) {
    if (r.s0 < top || r.s1 < top) continue;
    const { rw, dw } = i.plan.rows[r.i]!;
    const house = i.houseW[r.i] ?? 0;
    const out = (Math.max(0, rw - house) * 0.25) / 1000;
    roof += out;
    own += (Math.max(0, dw - Math.max(0, house - rw)) * 0.25) / 1000;
    const p = i.exportEur[r.i] ?? null;
    if (p === null) known = known && out === 0;
    else eur += p * out;
  }
  // Panels of both kinds with something left: no sentence fits both.
  if (Math.min(roof, own) >= 0.1 || Math.max(roof, own) < LEAST_KWH)
    return null;
  const lost = own > roof;
  return fullOfSunText(
    {
      hm,
      restKwh: lost ? own : roof,
      lost,
      eur: lost || !known ? null : eur / roof,
    },
    lang
  );
}

/** The one sentence for the plan message of now; null = nothing to say. */
export function weatherLine(
  i: WeatherPlanInput,
  lang: TextLang
): WeatherLine | null {
  if (i.plan.safe || i.plan.rows.length === 0) return null;
  const L = localTime(i.now, i.zone);
  const rows = readRows(i);
  const c: Ctx = {
    i,
    rows,
    today: L.date,
    tomorrow: rows.find(r => r.L.date > L.date)?.L.date ?? null,
    hour: Number(L.hm.slice(0, 2)),
  };
  const cold = (): string | null => {
    const x = coldCharge(i);
    return x === null ? null : coldBatteryText(x, lang);
  };
  const order: ReadonlyArray<[string, () => string | null]> = [
    ['negatieve_prijs_zon', () => negativePrice(c, lang)],
    ['morgen_grijs', () => grey(c, lang)],
    ['morgen_zonnig', () => sunny(c, lang)],
    ['dag_terugblik', () => lookBack(c, lang)],
    ['mist', () => fog(c, lang)],
    ['accu_vol_zon', () => fullOfSun(c, lang)],
    ['koude_accu', cold],
    ['koud_verbruik', () => coldUse(c, lang)],
  ];
  for (const [id, make] of order) {
    if (i.told?.includes(id)) continue;
    const text = make();
    if (text !== null) return { id, text };
  }
  return null;
}
