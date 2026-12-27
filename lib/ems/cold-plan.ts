import {
  capsAtSoc,
  CELL_OFFSET_C,
  cellLimits,
  CHARGING_KW,
  COLD_MARGIN_W,
  expectedSensor,
  limitsNothing,
  mapBattery,
  ownColdW,
  Q_H,
  type CellLimits,
  type ColdLearned,
  type ColdManual,
  type ColdSeen,
  type MapBattery,
  type ThermalFit,
} from './cold';
import { chargeCapsW, dischargeCapsW, socBand } from './cell-map';
import { intText } from './amount';
import {
  localTime,
  planB,
  type PlannerConfig,
  type PlannerInput,
  type PlanResult,
} from './planner';
import type { BlockAction } from './schedule';
import { pick, type TextLang } from './text-lang';
import { quartersDur } from '../view/quarter-text';

/**
 * 0.4.27: the plan with the cold per quarter. How fast
 * the battery charges depends on how warm it is, and how warm it is on the
 * charging in the plan; so the plan is made twice. First as if nothing
 * warms the battery. Then with the warmth of the charging that plan has:
 * the quarters in which it is warm by then may take full power, and the
 * quarters that warm it up stay fixed. Without that last rule the second
 * plan waits for the warm quarters, which are only warm because of the
 * charging it leaves out (seen in the replay of 13-12 03:05).
 *
 * The caps go into the planner's `coldCapW`, next to those of the group in
 * the fuse box (`chargeCapW`; the lowest wins).
 * Pure: no Homey, no clock.
 */

/** What is left of the current quarter (hours), as the planner counts it. */
export const firstHours = (nowMs: number): number =>
  Math.max(0.05 * Q_H, Q_H - (nowMs % 900_000) / 3_600_000);

/** The battery's power per quarter (kW, AC side, + = charging) in a plan. */
export function planKw(
  plan: PlanResult,
  b: PlannerConfig['battery'],
  firstH: number
): number[] {
  let soc = plan.inp.soc ?? 0;
  return plan.rows.map((r, i) => {
    const kwh = ((r.soc - soc) / 100) * b.capKwh;
    soc = r.soc;
    return (kwh > 0 ? kwh / b.etaC : kwh * b.etaD) / (i === 0 ? firstH : Q_H);
  });
}

export interface ColdRun {
  /** Expected sensor (°C) at the start of each quarter. */
  sensor: number[];
  /**
   * The limit by the cold per quarter (W), Infinity = none. 0.5.5:
   * at the charge the plan has at the start of the quarter.
   */
  caps: number[];
  /** What the plan charges and discharges (kW, + = charging). */
  kw: number[];
  /** 0.5.5: what goes into the planner (Sunpura's table). */
  lim?: CellLimits;
}

/** What the temperature per quarter starts from (`surroundings`). */
export interface ColdStart {
  sensorC: number;
  around: readonly number[];
  fit: ThermalFit;
  learned: ColdLearned | null;
  manual: ColdManual;
}

/** Charging from the grid in quarter i of a plan. */
const charges = (plan: PlanResult, kw: readonly number[], i: number): boolean =>
  (plan.rows[i]?.x ?? 0) > 0 && (kw[i] ?? 0) > CHARGING_KW;

/**
 * 0.5.5 (review): charging from the grid that warms the battery, also
 * below CHARGING_KW. In deep frost the table allows only 0,01–0,05C (72–360
 * W at the cells for 3 packs): the plan then charges slowly all night, and
 * the warmth of that charging must stay in the plan as well.
 */
const warms = (plan: PlanResult, kw: readonly number[], i: number): boolean =>
  (plan.rows[i]?.x ?? 0) > 0 && (kw[i] ?? 0) > 0;

/**
 * Per block of charging: the quarters before the battery is warm, as fixed
 * charging. Empty when no block gets warm.
 */
export function warmUp(
  plan: PlanResult,
  rest: ColdRun,
  warm: ColdRun
): Map<number, BlockAction> {
  const out = new Map<number, BlockAction>();
  const n = plan.rows.length;
  for (let i = 0; i < n; i++) {
    if (!warms(plan, warm.kw, i)) continue;
    const from = i;
    while (i < n && warms(plan, warm.kw, i)) i++;
    let first = from;
    while (first < i && warm.caps[first]! <= rest.caps[first]!) first++;
    if (first === i) continue;
    for (let k = from; k < first; k++) {
      const { x } = plan.rows[k]!;
      out.set(k, {
        kind: 'charge',
        // Held back by the cold: ask for full power, as after it.
        w: x > warm.caps[k]! ? Math.max(x, FULL_STEP_W) : x,
      });
    }
  }
  return out;
}

/** The planner's highest step. */
const FULL_STEP_W = 2400;

/**
 * 0.5.5: the cold from Sunpura's table. The planner gets per quarter
 * the cells' limits per 10 % of charge (so it counts each state at its own
 * charge, also within a quarter) and the user's own lower limit; the caps
 * per quarter of `ColdRun` are at the charge of the plan's own path. The
 * two passes for the warmth of charging stay as they were.
 * Review: slow charging (below CHARGING_KW) counts as warm-up too, and
 * the second plan stays only when its own warmth carries it (`tooFast`).
 */
export function planWithCold(
  input: PlannerInput,
  config: PlannerConfig,
  start: ColdStart
): { plan: PlanResult; cold: ColdRun | null; sensor: number[] } {
  const b = config.battery;
  const firstH = firstHours(input.nowMs);
  const dcShare = (config.solarFactor * b.etaDC) / b.etaC;
  const bat: MapBattery = {
    ...mapBattery({ ...start.manual, capKwh: b.capKwh }),
    etaC: b.etaC,
    etaD: b.etaD,
    chargeW: start.manual.chargeW,
    dischargeW: b.pDisKw * 1000,
  };
  const sensorOf = (kw: readonly number[]): number[] =>
    expectedSensor(start.sensorC, start.around, kw, start.fit, firstH);
  const run = (kw: number[], soc: readonly number[]): ColdRun => {
    const sensor = sensorOf(kw);
    const lim = cellLimits(sensor, kw, input.dcW, start.manual, bat, dcShare);
    const caps = capsAtSoc(lim, soc, input.dcW, bat, dcShare);
    return { sensor, caps, kw, lim };
  };
  const withCaps = (
    lim: CellLimits,
    fixed?: ReadonlyMap<number, BlockAction>
  ): PlanResult =>
    planB(
      {
        ...input,
        coldCapW: lim.own,
        coldCellW: lim.chg,
        coldCellOutW: lim.dis,
        // What the weekly schedule or the chosen strategy fixes stays as it is
        // (pinning the warm-up costs money with "cheap charging, else zero").
        ...(fixed
          ? {
              constraints: lim.own.map(
                (_, i) => input.constraints?.[i] ?? fixed.get(i) ?? null
              ),
            }
          : {}),
      },
      config
    );
  const now = Array<number>(input.prices.length).fill(input.socPct ?? 0);
  const rest = run([], now);
  if (limitsNothing(rest.lim!)) {
    const plan = planB(input, config);
    return { plan, cold: null, sensor: sensorOf(planKw(plan, b, firstH)) };
  }
  const first = withCaps(rest.lim!);
  if (first.safe) return { plan: first, cold: null, sensor: rest.sensor };
  // Both at the charge of the first plan: only the warmth differs.
  const path = socPath(first);
  const warm = run(planKw(first, b, firstH), path);
  const cool = {
    ...rest,
    caps: capsAtSoc(rest.lim!, path, input.dcW, bat, dcShare),
  };
  const fixed = warmUp(first, cool, warm);
  const lifted = first.rows.some(
    (_, i) => warms(first, warm.kw, i) && warm.caps[i]! > cool.caps[i]!
  );
  if (!lifted) return { plan: first, cold: warm, sensor: warm.sensor };
  const plan = withCaps(warm.lim!, fixed);
  const done = run(planKw(plan, b, firstH), socPath(plan));
  // 0.5.5 (review): the second plan may count only on warmth it makes
  // itself (or the cold without any charging, as the first plan does).
  // Where it charges faster than that allows, the first plan stays. Its own
  // warmth as expected, without the margin of WARM_MARGIN_C: that margin
  // is for planning, and the first plan is not held to it either.
  const own = cellLimits(
    done.sensor,
    [],
    input.dcW,
    start.manual,
    bat,
    dcShare
  );
  const dcCell = (i: number): number => (input.dcW[i] ?? 0) * dcShare * b.etaC;
  const allowed = (i: number): number[] | null =>
    wider(
      cellCaps(own, i, dcCell(i), b.etaC),
      cellCaps(rest.lim!, i, dcCell(i), b.etaC)
    );
  if (tooFast(plan, b.capKwh, firstH, allowed).length > 0) {
    return { plan: first, cold: warm, sensor: warm.sensor };
  }
  return { plan, cold: done, sensor: done.sensor };
}

/**
 * 0.5.5 (review): per 10 % of charge what the cells may take in quarter
 * i (W at the cells): the table and the user's own lower limit (`own`
 * leaves out the sun straight on the battery; it is put back here); null =
 * no limit.
 */
export function cellCaps(
  lim: CellLimits,
  i: number,
  dcCellW: number,
  etaC: number
): number[] | null {
  const chg = lim.chg[i] ?? null;
  const own = lim.own[i] ?? Infinity;
  if (chg === null && own === Infinity) return null;
  const ownCells = own === Infinity ? Infinity : own * etaC + dcCellW;
  return Array.from({ length: 10 }, (_, k) =>
    Math.min(chg?.[k] ?? Infinity, ownCells)
  );
}

/** Per 10 % of charge the higher of two limits; null = no limit. */
const wider = (
  a: readonly number[] | null,
  b: readonly number[] | null
): number[] | null =>
  a === null || b === null ? null : a.map((w, k) => Math.max(w, b[k]!));

/**
 * 0.5.5 (review): the quarters in which a plan puts more into the cells
 * than `caps` allow (per 10 % of charge, W at the cells; null = no limit):
 * the least time its charge takes at those limits, band by band, against
 * the length of the quarter (2 % and 7 seconds of room for rounding).
 */
export function tooFast(
  plan: PlanResult,
  capKwh: number,
  firstH: number,
  caps: (i: number) => readonly number[] | null
): number[] {
  const out: number[] = [];
  const tenth = (e: number): number =>
    Math.max(0, Math.min(9, Math.floor((e / capKwh) * 10 + 1e-9)));
  let e0 = ((plan.inp.soc ?? 0) / 100) * capKwh;
  plan.rows.forEach((r, i) => {
    const e1 = (r.soc / 100) * capKwh;
    const c = e1 > e0 + 1e-6 ? caps(i) : null;
    if (c !== null) {
      let t = 0;
      let e = e0;
      for (let k = tenth(e0); k <= 9 && e < e1 - 1e-9; k++) {
        const hi = k === 9 ? e1 : Math.min(e1, ((k + 1) * capKwh) / 10);
        const w = c[k] ?? Infinity;
        if (hi > e) t += w > 0 ? ((hi - e) * 1000) / w : Infinity;
        e = Math.max(e, hi);
      }
      if (t > (i === 0 ? firstH : Q_H) * 1.02 + 0.002) out.push(i);
    }
    e0 = e1;
  });
  return out;
}

/** The charge (%) at the start of each quarter of a plan. */
export function socPath(plan: PlanResult): number[] {
  const first = plan.inp.soc ?? 0;
  return plan.rows.map((_, i) => (i === 0 ? first : plan.rows[i - 1]!.soc));
}

/**
 * 0.5.5: without the temperature per quarter, the table at the
 * temperature of now for the whole plan (as before 0.4.27): a ceiling per
 * 10 % of charge, and the discharging. Nothing when the cold limits
 * nothing.
 */
export function coldNowInput(
  cellC: number | null,
  m: ColdManual,
  n: number
): Pick<PlannerInput, 'chargeCeilingW' | 'coldCellOutW'> {
  if (cellC === null) return {};
  const bat = mapBattery(m);
  const chg = chargeCapsW(cellC, bat.packs);
  const own = ownColdW(cellC, m);
  const ac = chg.map(w => Math.min(own, Math.round(w / bat.etaC)));
  const dis = dischargeCapsW(cellC, bat.packs);
  return {
    ...(ac.some(w => w < bat.chargeW - COLD_MARGIN_W)
      ? // The planner asks at the edge of a band (0.1 = 9.99… %).
        { chargeCeilingW: (f: number) => ac[socBand(f * 100 + 1e-6)]! }
      : {}),
    ...(dis.some(w => w * bat.etaD < bat.dischargeW - COLD_MARGIN_W)
      ? { coldCellOutW: Array<number[]>(n).fill(dis) }
      : {}),
  };
}

/**
 * 0.5.5: for the card on tab Instellingen: the cell temperature and
 * the charge now, and the coldest cell temperature the plan expects in the
 * next 24 hours with the charge it has then.
 */
export function coldSeen(
  plan: PlanResult,
  sensor: readonly number[] | null,
  cellC: number | null,
  socPct: number | null,
  nowMs: number,
  zone: string
): ColdSeen {
  let low: ColdSeen['low'] = null;
  const path = socPath(plan);
  const n = Math.min(96, sensor?.length ?? 0, plan.rows.length);
  for (let i = 0; i < n; i++) {
    const c = Math.round((sensor![i]! - CELL_OFFSET_C) * 10) / 10;
    if (low === null || c < low.cellC) {
      low = {
        cellC: c,
        hm: localTime(plan.rows[i]!.t, zone).hm,
        i,
        socPct: Math.round(path[i]!),
      };
    }
  }
  return { at: nowMs, cellC, socPct, low };
}

const dec1 = (x: number, lang: TextLang): string => {
  const v = Math.round(x * 10) / 10;
  const s = (Object.is(v, -0) ? 0 : v).toFixed(1);
  return lang === 'en' ? s : s.replace('.', ',');
};

/**
 * The first charging from the grid in a plan, rows `from` up to `end`, and in
 * how many of its first quarters the cold holds it back; null without any.
 */
export function coldBlock(
  plan: PlanResult,
  cold: ColdRun
): { from: number; end: number; n: number } | null {
  const { rows } = plan;
  // A block may ask less than the cold allows (the weekly schedule).
  const held = (i: number): boolean => cold.caps[i]! < rows[i]!.x;
  const charging = (i: number): boolean => charges(plan, cold.kw, i);
  let from = 0;
  while (from < rows.length && !charging(from)) from++;
  if (from >= rows.length) return null;
  let end = from;
  while (end < rows.length && charging(end)) end++;
  let n = 0;
  while (from + n < end && held(from + n)) n++;
  return { from, end, n };
}

/**
 * The line on tab Plan: the temperature now, at the start of the first
 * charging from the grid, and how long that is slower. Undefined when the
 * cold changes nothing that is worth saying. 0.6.7: in the language of Homey.
 */
export function coldText(
  plan: PlanResult,
  cold: ColdRun | null,
  chargeW: number,
  zone: string,
  lang: TextLang = 'nl'
): string | undefined {
  if (cold === null || plan.rows.length === 0) return undefined;
  const { rows } = plan;
  const cell = (i: number): string =>
    dec1(cold.sensor[i]! - CELL_OFFSET_C, lang) + ' °C';
  const slow = (i: number): boolean => Number.isFinite(cold.caps[i]!);
  const block = coldBlock(plan, cold);
  if (block === null) {
    return slow(0)
      ? pick(
          lang,
          `accu nu ${cell(0)}: laden kan zo hooguit met ${intText(cold.caps[0]!, lang)} W`,
          `battery now ${cell(0)}: like this it can charge at ${intText(cold.caps[0]!, lang)} W at most`
        )
      : undefined;
  }
  const { from, end, n } = block;
  if (n === 0 && (!slow(0) || slow(from))) return undefined;
  const start = localTime(rows[from]!.t, zone).hm;
  const at =
    from === 0
      ? pick(lang, `accu nu ${cell(0)}`, `battery now ${cell(0)}`)
      : pick(
          lang,
          `accu nu ${cell(0)}, bij het begin van het laden (${start}) naar verwachting ${cell(from)}`,
          `battery now ${cell(0)}, expected ${cell(from)} when charging begins (${start})`
        );
  if (n === 0) {
    return pick(
      lang,
      `${at}: warm genoeg voor ${intText(chargeW, lang)} W`,
      `${at}: warm enough for ${intText(chargeW, lang)} W`
    );
  }
  const w = intText(Math.min(...cold.caps.slice(from, from + n)), lang);
  if (n === end - from) {
    return pick(
      lang,
      `${at}: het laden gaat met hooguit ${w} W`,
      `${at}: it charges at ${w} W at most`
    );
  }
  // 0.6.0: how long as a duration ("de eerste 30 min"), not as quarters.
  const q = quartersDur(n, lang);
  return pick(
    lang,
    `${at}: de eerste ${q} laden met hooguit ${w} W, daarna ${intText(chargeW, lang)} W`,
    `${at}: the first ${q} it charges at ${w} W at most, after that at ${intText(chargeW, lang)} W`
  );
}
