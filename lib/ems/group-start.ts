import { GROUP_V, wText } from './group-guard';
import { firstHours, planKw } from './cold-plan';
import { chargeRoom } from './group-plan';
import { groupTree, sameLine, type PlugParents } from './group-tree';
import type { PlannerConfig, PlanResult } from './planner';
import {
  bestStart,
  eurText,
  whenText,
  type ApplianceView,
  type StartOptions,
} from './appliances';
import type { TextLang } from './text-lang';

/**
 * 0.4.27: the start advice and the group of the
 * battery in the fuse box. The advice stays the cheapest start; the
 * cheapest hours of the night are also when the battery charges and when
 * the other machine starts (on the owner's Homey on all seven nights of 8–14 December).
 * So tab Apparaten says in one quiet line what else runs on that group
 * then:
 *  - the battery charges too, and how far the app takes it down then; when
 *    the app may not act, the cheapest start without the charging;
 *  - the other machine heats at the same time and together they are over the
 *    breaker: the cheapest start without that, and what it costs extra
 *    (on the owner's Homey € 0,00–0,01 a run).
 * 0.4.28: a plug behind the other one is no other machine: its power
 * is in that one's run already, so the two are never added up; 0.4.29:
 * unless the group guard does not believe that one (`believedParents`).
 * Never a warning, never a message (both machines together have gone
 * well for years).
 *
 * What the battery will do: the plan while the app steers; else what it did
 * at that hour on the last days (the meters), because the schedule of
 * Sunpura AI cannot be read. Pure: no Homey, no clock.
 */

const DAY_S = 86_400;

export interface GroupStart {
  /** Highest charging of the battery during the run (W); 0 = none. */
  chargeW: number;
  /** What the group leaves for the battery then (W; 0 = it waits). */
  capW: number;
  /** chargeW is what it did the last days, not the plan of the app. */
  seen: boolean;
  /** The app may lower the charging (Live, or the option). */
  mayAct: boolean;
  /** Another machine heating in the same quarters, over the limit. */
  withName: string | null;
  /** The highest power of both together (W). */
  sumW: number;
  /** The cheapest start that avoids it, and what it costs extra. */
  alt: { startMs: number; endMs: number; extraEur: number } | null;
}

export interface GroupStartInput {
  /** The advised start (quarters from the current quarter). */
  startQ: number;
  /** The learned run: kWh, and the most it draws (W), per quarter. */
  shape: readonly number[];
  heatW: readonly number[];
  prices: readonly number[];
  quarterMs: number;
  opt?: StartOptions;
  /** The battery's charging per quarter from now (W, AC side). */
  chargeW: readonly number[];
  seen: boolean;
  mayAct: boolean;
  /** The other machines on the group: what they draw per quarter from now. */
  others: ReadonlyArray<{ name: string; heatW: readonly number[] }>;
  limitW: number;
}

/** What else runs on the group during a run; null when it all fits. */
export function groupStart(i: GroupStartInput): GroupStart | null {
  const heat = (j: number): number => i.heatW[j] ?? 0;
  const len = i.shape.length;
  /** The machine in the way most for a start at quarter s. */
  const clash = (s: number): { name: string; w: number } | null => {
    let worst: { name: string; w: number } | null = null;
    for (const o of i.others) {
      for (let j = 0; j < len; j++) {
        const other = o.heatW[s + j] ?? 0;
        const w = other + heat(j);
        if (other > 0 && w > i.limitW && (worst === null || w > worst.w)) {
          worst = { name: o.name, w };
        }
      }
    }
    return worst;
  };
  /** The quarter where the battery is furthest over what is left for it. */
  const charging = (s: number): { w: number; room: number } | null => {
    let worst: { w: number; room: number } | null = null;
    for (let j = 0; j < len; j++) {
      const w = i.chargeW[s + j] ?? 0;
      const room = chargeRoom(i.limitW, heat(j));
      // The plan keeps the margin; else only over the limit counts.
      const over = i.seen ? w + heat(j) > i.limitW : w > room;
      if (w > 0 && over && (worst === null || room < worst.room)) {
        worst = { w, room };
      }
    }
    return worst;
  };
  const battery = charging(i.startQ);
  const other = clash(i.startQ);
  if (battery === null && other === null) return null;
  let alt: GroupStart['alt'] = null;
  if (other !== null || !i.mayAct) {
    const own = bestStart(i.shape, i.prices, {
      ...(i.opt ?? {}),
      allowed: s => s === i.startQ,
    });
    const free = bestStart(i.shape, i.prices, {
      ...(i.opt ?? {}),
      allowed: s => clash(s) === null && (i.mayAct || charging(s) === null),
    });
    if (own !== null && free !== null) {
      const startMs = i.quarterMs + free.startQ * 900_000;
      alt = {
        startMs,
        endMs: startMs + len * 900_000,
        extraEur: Math.round(Math.max(0, free.cost - own.cost) * 1000) / 1000,
      };
    }
  }
  return {
    chargeW: battery?.w ?? 0,
    capW: battery?.room ?? 0,
    seen: i.seen,
    mayAct: i.mayAct,
    withName: other?.name ?? null,
    sumW: other?.w ?? 0,
    alt,
  };
}

/**
 * 0.4.27: what the plan charges with per quarter from now (W). A charging
 * block runs on while the battery is full already: 0 then (also under
 * 100 W, as the app steers). A quarter that the group holds back counts
 * with the power it would have had.
 */
export function chargePlanned(
  plan: PlanResult,
  battery: PlannerConfig['battery'],
  nowMs: number
): number[] {
  const kw = planKw(plan, battery, firstHours(nowMs));
  return plan.rows.map((r, k) => {
    if (r.w !== undefined) return r.x;
    const w = Math.min(r.x, Math.round(kw[k]! * 1000));
    return w >= 100 ? w : 0;
  });
}

/** The charging of the last days at the same hour, per quarter from now. */
export function chargeSeen(
  actual: ReadonlyArray<readonly [number, string]>,
  quarterMs: number,
  n: number
): number[] {
  const at = new Map<number, number>();
  for (const [t, code] of actual) {
    const m = /^G(\d+)$/.exec(code);
    if (m) at.set(t, Number(m[1]));
  }
  const out: number[] = [];
  for (let k = 0; k < n; k++) {
    const t = Math.round(quarterMs / 1000) + k * 900;
    let w = 0;
    for (let d = 1; d <= 3; d++) w = Math.max(w, at.get(t - d * DAY_S) ?? 0);
    out.push(w);
  }
  return out;
}

export interface GroupStartsInput {
  views: readonly ApplianceView[];
  /** The plugs on the group, its limit (W). */
  plugs: readonly string[];
  /** 0.4.28: per plug the one it sits behind. */
  parents?: PlugParents;
  limitW: number;
  prices: readonly number[];
  quarterMs: number;
  opt: StartOptions;
  chargeW: readonly number[];
  seen: boolean;
  mayAct: boolean;
  /** Runs in progress and planned runs: what they draw per quarter (W). */
  busy: ReadonlyArray<{ id: string; heatW: readonly number[] }>;
}

/** The heat of a view's run, per quarter of the run. */
const heatOf = (v: ApplianceView): number[] =>
  v.learn!.heatW ?? v.learn!.shape.map(() => v.learn!.peakW);

/**
 * Per device on the group with an advice, what else runs there then. Of two
 * machines with the same best start only one is told to wait for the other:
 * the one for which that costs the least. A machine that runs or is set
 * ready already (`busy`) keeps its time.
 */
export function groupStarts(i: GroupStartsInput): Map<string, GroupStart> {
  const out = new Map<string, GroupStart>();
  const on = i.views.filter(v => i.plugs.includes(v.id) && v.learn !== null);
  const tree = groupTree(i.plugs, i.parents);
  const apart = (o: { id: string }, v: ApplianceView): boolean =>
    o.id !== v.id && !sameLine(tree, o.id, v.id);
  const nameOf = (id: string): string => on.find(v => v.id === id)?.name ?? id;
  const ofRun = (v: ApplianceView, startMs: number): number[] => {
    const from = Math.round((startMs - i.quarterMs) / 900_000);
    const heat = heatOf(v);
    return i.prices.map((_, k) => heat[k - from] ?? 0);
  };
  // "Now is a good moment" is about now, the rest about the best start.
  const startOf = (v: ApplianceView): number =>
    v.advice!.goodNow ? i.quarterMs : v.advice!.startMs;
  const one = (
    v: ApplianceView,
    others: GroupStartInput['others']
  ): GroupStart | null =>
    groupStart({
      startQ: Math.round((startOf(v) - i.quarterMs) / 900_000),
      shape: v.learn!.shape,
      heatW: heatOf(v),
      prices: i.prices,
      quarterMs: i.quarterMs,
      opt: i.opt,
      chargeW: i.chargeW,
      seen: i.seen,
      mayAct: i.mayAct,
      others,
      limitW: i.limitW,
    });
  const placed = i.busy
    .filter(b => i.plugs.includes(b.id))
    .map(b => ({ id: b.id, name: nameOf(b.id), heatW: b.heatW }));
  const free = on.filter(v => v.role === 'shift' && v.advice !== null);
  const isFree = (id: string): boolean => !i.busy.some(b => b.id === id);
  // Those that cost the most to move keep the cheapest start.
  const asIf = free.map(v => ({
    id: v.id,
    name: v.name,
    heatW: ofRun(v, startOf(v)),
  }));
  const moving = (v: ApplianceView): number =>
    one(
      v,
      asIf.filter(o => apart(o, v) && isFree(o.id))
    )?.alt?.extraEur ?? Number.MAX_VALUE;
  const order = free
    .map(v => ({ v, cost: isFree(v.id) ? moving(v) : -1 }))
    .sort((a, b) => b.cost - a.cost);
  for (const { v } of order) {
    const g = one(
      v,
      placed.filter(p => apart(p, v))
    );
    if (g !== null) out.set(v.id, g);
    if (isFree(v.id)) {
      placed.push({
        id: v.id,
        name: v.name,
        heatW: ofRun(v, g?.alt?.startMs ?? startOf(v)),
      });
    }
  }
  return out;
}

const kwText = (w: number): string => (w / 1000).toFixed(1).replace('.', ',');

/** The quiet line under the advice, or null. */
export function groupStartText(
  g: GroupStart | null | undefined,
  amps: number,
  nowMs: number,
  timeZone: string,
  lang: TextLang = 'nl'
): string | null {
  if (!g) return null;
  if (lang === 'en') return groupStartTextEn(g, amps, nowMs, timeZone);
  const parts: string[] = [];
  if (g.chargeW > 0) {
    const head = g.seen
      ? 'Rond die tijd laadde de accu de laatste dagen ook, op dezelfde groep'
      : 'De accu laadt dan ook, op dezelfde groep';
    const act = !g.mayAct
      ? ''
      : g.capW > 0
        ? `; tijdens de beurt laat de app hem met hooguit ${wText(g.capW, lang)} laden`
        : '; zolang het apparaat veel stroom vraagt laat de app hem wachten';
    parts.push(`${head}${act}.`);
  }
  if (g.alt !== null) {
    if (g.withName !== null) {
      // 0.4.28: both in kW, without the battery, and what that
      // means for the battery. Still no warning.
      const sum = kwText(g.sumW);
      const limit = kwText(amps * GROUP_V);
      const more = sum === limit ? 'iets meer' : 'meer';
      const waits = g.chargeW > 0 && g.mayAct ? '; zolang wacht de accu' : '';
      parts.push(
        `Draait ${g.withName} dan ook, dan vragen de twee apparaten samen ± ${sum} kW, ${more} dan de groep van ${amps} A kan geven (${limit} kW)${waits}.`
      );
    }
    const extra =
      g.alt.extraEur < 0.005
        ? 'kost evenveel'
        : `${eurText(g.alt.extraEur)} duurder`;
    parts.push(
      `Liever niet tegelijk? Start dan ${whenText(g.alt.startMs, nowMs, timeZone)} (${extra}).`
    );
  }
  return parts.length > 0 ? parts.join(' ') : null;
}

/**
 * 0.6.0: the same line in English, for tab Devices.
 */
function groupStartTextEn(
  g: GroupStart,
  amps: number,
  nowMs: number,
  timeZone: string
): string | null {
  const kw = (x: number): string => (x / 1000).toFixed(1);
  const parts: string[] = [];
  if (g.chargeW > 0) {
    const head = g.seen
      ? 'The battery has also been charging around that time lately, on the same circuit'
      : 'The battery will be charging then too, on the same circuit';
    const act = !g.mayAct
      ? ''
      : g.capW > 0
        ? `; during the run the app lets it charge at ${wText(g.capW, 'en')} at most`
        : '; while the device draws a lot of power the app lets it wait';
    parts.push(`${head}${act}.`);
  }
  if (g.alt !== null) {
    if (g.withName !== null) {
      const sum = kw(g.sumW);
      const limit = kw(amps * GROUP_V);
      const more = sum === limit ? 'slightly more' : 'more';
      const waits =
        g.chargeW > 0 && g.mayAct ? '; the battery waits meanwhile' : '';
      parts.push(
        `If ${g.withName} runs then too, the two devices together draw ± ${sum} kW, ${more} than the ${amps} A circuit can supply (${limit} kW)${waits}.`
      );
    }
    const extra =
      g.alt.extraEur < 0.005
        ? 'costs the same'
        : `€ ${g.alt.extraEur.toFixed(2)} more expensive`;
    parts.push(
      `Prefer not to run them together? Then start ${whenText(g.alt.startMs, nowMs, timeZone, 'en')} (${extra}).`
    );
  }
  return parts.length > 0 ? parts.join(' ') : null;
}
