import {
  bestStart,
  shownRunQ,
  type ApplianceView,
  type StartAdvice,
} from './appliances';
import { groupTree, sameLine, type PlugParents } from './group-tree';
import type { NotifySettings, SentState } from './messages';
import { localTime } from './planner';

/**
 * The advice for the big consumers ahead of time (owner, 31-12-2026): a
 * message at the good moment itself came mostly at night, too late to set a
 * machine ready. So twice a day one message: in the evening for the night, in
 * the morning for the day. The flow card "A good moment begins" stays at the
 * moment itself.
 *
 * Here: when it is due and which start each device gets. The words are in
 * `appliance-ahead-text.ts`. Words only: no plug is switched and the plan
 * does not change. Pure: no Homey, no clock, no I/O.
 */

const Q_MS = 900_000;
/** The evening: the last chosen hour of the plan message from here on. */
const EVENING_FROM = 17;
const EVENING = 20;
/** The morning: the hour of the day report, when that is in the morning. */
const MORNING_FROM = 4;
const MORNING_TO = 11;
const MORNING = 7;
/** Wait for tomorrow only when that is this much cheaper than the night. */
const TOMORROW_CENTS = 5;

export type AheadPart = 'evening' | 'morning';

export interface AheadHours {
  evening: number;
  morning: number;
}

export function aheadHours(
  s: Pick<NotifySettings, 'planHours' | 'reportHour'>
): AheadHours {
  const late = s.planHours.filter(h => h >= EVENING_FROM);
  return {
    evening: late.length > 0 ? Math.max(...late) : EVENING,
    morning:
      s.reportHour >= MORNING_FROM && s.reportHour <= MORNING_TO
        ? s.reportHour
        : MORNING,
  };
}

const two = (n: number): string => String(n).padStart(2, '0');

/** Due within the first half hour of its hour, once; null when not. */
export function dueAhead(
  hours: AheadHours,
  sent: Pick<SentState, 'ahead'>,
  date: string,
  hour: number,
  minute: number
): { part: AheadPart; key: string } | null {
  const part =
    hour === hours.evening
      ? 'evening'
      : hour === hours.morning
        ? 'morning'
        : null;
  if (part === null || minute >= 30) return null;
  const key = `${date} ${two(hour)}`;
  return sent.ahead === key ? null : { part, key };
}

export interface AheadInput {
  part: AheadPart;
  hours: AheadHours;
  /** The devices to tell about: can wait, with a learned run, not busy. */
  views: readonly ApplianceView[];
  /** €/kWh per quarter, the known ones only; index 0 = the current quarter. */
  prices: readonly number[];
  quarterMs: number;
  zone: string;
  surplusKwh?: readonly number[];
  exportPrice?: readonly number[];
  /** The shared group of the battery in the fuse box; null when none. */
  group: {
    plugs: readonly string[];
    limitW: number;
    parents?: PlugParents;
  } | null;
  /** What runs or is set ready: the most it draws per quarter from now (W). */
  busy: ReadonlyArray<{ id: string; name: string; heatW: readonly number[] }>;
}

export interface AheadRun {
  id: string;
  name: string;
  when: 'now' | 'later' | 'tomorrow';
  startMs: number;
  endMs: number;
  cost: number;
  nowCost: number;
  /** The most expensive start until the next message. */
  worstCost: number;
  /** For 'tomorrow': how much cheaper than the best of the night (cents). */
  overNight: number;
  /** When that best of the night starts; null when there is none. */
  nightMs: number | null;
  /** Its cheapest start was taken: with this device the group gets too full. */
  apartFrom: string | null;
}

/** An amount in cents as the reader sees it. */
export const cents = (v: number): number =>
  Math.round(Number(v.toFixed(2)) * 100);

interface Choice {
  when: AheadRun['when'];
  startQ: number;
  a: StartAdvice;
  cost: number;
  overNight: number;
  nightQ: number | null;
}

interface Placed {
  id: string;
  name: string;
  heatW: readonly number[];
}

/**
 * The start per device, the first one first. Null while the prices do not
 * reach the next message: then there is nothing sure to say yet. A price that
 * is the same all the time gives no advice, and a device that fits nowhere
 * next to another one on the group is left out: no advice is better than one
 * that trips the breaker.
 */
export function aheadRuns(i: AheadInput): AheadRun[] | null {
  /** The first quarter after `after` at which the clock is at this hour. */
  const quarterAt = (hour: number, after: number): number => {
    for (let k = after + 1; k <= after + 100; k++) {
      if (localTime(i.quarterMs + k * Q_MS, i.zone).hm === `${two(hour)}:00`)
        return k;
    }
    return after + 96;
  };
  const evening = i.part === 'evening';
  const end = quarterAt(evening ? i.hours.morning : i.hours.evening, 0);
  if (i.prices.length < end) return null;
  const dayEnd = evening ? quarterAt(i.hours.evening, end) : end;
  const tomorrow = evening && i.prices.length >= dayEnd;

  const best = (
    v: ApplianceView,
    from: number,
    to: number,
    clear: (startQ: number) => boolean
  ): StartAdvice | null =>
    bestStart(v.learn!.shape, i.prices, {
      ...(i.surplusKwh ? { surplusKwh: i.surplusKwh } : {}),
      ...(i.exportPrice ? { exportPrice: i.exportPrice } : {}),
      horizonQ: to - 1,
      allowed: s => s >= from && clear(s),
    });

  const choose = (
    v: ApplianceView,
    clear: (startQ: number) => boolean
  ): Choice | null => {
    const own = best(v, 0, end, clear);
    const next = tomorrow ? best(v, end, dayEnd, clear) : null;
    const gain =
      own === null || next === null ? 0 : cents(own.cost) - cents(next.cost);
    if (next !== null && (own === null || gain >= TOMORROW_CENTS)) {
      return {
        when: 'tomorrow',
        startQ: next.startQ,
        a: next,
        cost: next.cost,
        overNight: gain,
        nightQ: own?.startQ ?? null,
      };
    }
    if (own === null) return null;
    // Waiting that saves no cent is no reason to wait.
    const now =
      own.startQ === 0 || (clear(0) && cents(own.nowCost) <= cents(own.cost));
    return {
      when: now ? 'now' : 'later',
      startQ: now ? 0 : own.startQ,
      a: own,
      cost: now ? own.nowCost : own.cost,
      overNight: 0,
      nightQ: null,
    };
  };

  const heatOf = (v: ApplianceView): readonly number[] =>
    v.learn!.heatW ?? v.learn!.shape.map(() => v.learn!.peakW);
  const placedAt = (v: ApplianceView, startQ: number): Placed => {
    const heat = heatOf(v);
    return {
      id: v.id,
      name: v.name,
      heatW: i.prices.map((_, k) => heat[k - startQ] ?? 0),
    };
  };
  const tree = groupTree(i.group?.plugs ?? [], i.group?.parents);
  const onGroup = (id: string): boolean => i.group?.plugs.includes(id) ?? false;
  /** The device in the way most when `v` starts then; null when it fits. */
  const inTheWay = (
    v: ApplianceView,
    startQ: number,
    others: readonly Placed[]
  ): string | null => {
    if (i.group === null || !onGroup(v.id)) return null;
    const near = others.filter(
      o => o.id !== v.id && onGroup(o.id) && !sameLine(tree, o.id, v.id)
    );
    for (const [j, own] of heatOf(v).entries()) {
      const at = near
        .map(o => ({ name: o.name, w: o.heatW[startQ + j] ?? 0 }))
        .filter(o => o.w > 0)
        .sort((a, b) => b.w - a.w);
      const sum = at.reduce((t, o) => t + o.w, own);
      if (at.length > 0 && sum > i.group.limitW) return at[0]!.name;
    }
    return null;
  };

  const free = i.views
    .filter(v => v.learn !== null)
    .flatMap(v => {
      const c = choose(v, () => true);
      return c === null || c.a.worstCost === c.a.cost ? [] : [{ v, c }];
    });
  // Who costs the most to move keeps the cheapest start.
  const asIf = free.map(({ v, c }) => placedAt(v, c.startQ));
  const moving = ({ v, c }: (typeof free)[number]): number => {
    const other = choose(v, s => inTheWay(v, s, asIf) === null);
    return other === null ? Number.MAX_VALUE : other.cost - c.cost;
  };
  const order = free
    .map(x => ({ ...x, extra: moving(x) }))
    .sort((a, b) => b.extra - a.extra);

  const placed: Placed[] = [...i.busy];
  const out: AheadRun[] = [];
  for (const { v, c: wish } of order) {
    const apartFrom = inTheWay(v, wish.startQ, placed);
    const c =
      apartFrom === null
        ? wish
        : choose(v, s => inTheWay(v, s, placed) === null);
    if (c === null) continue;
    placed.push(placedAt(v, c.startQ));
    const startMs = i.quarterMs + c.startQ * Q_MS;
    out.push({
      id: v.id,
      name: v.name,
      when: c.when,
      startMs,
      endMs: startMs + shownRunQ(v.learn!) * Q_MS,
      cost: c.cost,
      nowCost: c.a.nowCost,
      worstCost: c.a.worstCost,
      overNight: c.overNight,
      nightMs: c.nightQ === null ? null : i.quarterMs + c.nightQ * Q_MS,
      apartFrom,
    });
  }
  return out.sort(
    (a, b) => a.startMs - b.startMs || a.name.localeCompare(b.name, 'nl')
  );
}
