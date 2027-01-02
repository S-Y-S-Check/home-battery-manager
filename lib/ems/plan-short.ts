import type { PlanSummaryInput } from './messages';

/**
 * The plan of a day in a few stretches, for the plan message (owner,
 * 31-12-2026: 23 blocks made a message of 1 900 characters). Blocks that do
 * the same are taken together, with what lies between them: "charges 6 times
 * between 04:45 and 13:45". The words are in `plan-short-text.ts`; every
 * block with its times stays on the page (Vandaag, De dag van je accu).
 *
 * For telling only, nothing steers on it. Pure: no Homey, no clock.
 */

/** With more blocks than this the plan message tells the stretches. */
export const MANY_BLOCKS = 8;

/** A hold in which the sun adds this much (%) is worth telling. */
const SUN_PCT = 5;

const DAY_MIN = 1440;

type Does = 'charge' | 'self' | 'supply' | 'sun';

/**
 * The longest pause (minutes) within one stretch. "Helps the house from 00:00
 * to 23:00" would not be true with seven hours of nothing in it; of charging
 * the message says how often and how long.
 */
const MOST_PAUSE: Record<Does, number> = {
  charge: 360,
  self: 120,
  supply: 120,
  sun: 0,
};

export interface Stretch {
  does: Does;
  /** Minutes of the day; `to` is 1440 at midnight. */
  from: number;
  to: number;
  /** How many times it does so, with a pause in between. */
  times: number;
  /** How long in all, without the pauses. */
  minutes: number;
  /** The power (W); null when it is not the same all the time. */
  w: number | null;
  /** The charge at its end (%). */
  soc: number | null;
}

/** What the battery does after its last stretch: nothing. */
export interface Rest {
  /** At its lower limit: it has nothing to give. */
  empty: boolean;
  soc: number | null;
}

export interface ShortDay {
  /** "dd-mm" */
  day: string;
  stretches: Stretch[];
  rest: Rest | null;
}

export interface ShortDays {
  /** Null: nothing more is planned for that day, or it is not told. */
  today: ShortDay | null;
  tomorrow: ShortDay | null;
}

interface Block extends Rest {
  day: string;
  from: number;
  to: number;
  /** Null: it does nothing. */
  does: Does | null;
  w: number | null;
}

export function minutesOf(hm: string | undefined): number {
  const m = /^(\d{2}):(\d{2})$/.exec(hm ?? '');
  return m ? Number(m[1]) * 60 + Number(m[2]) : NaN;
}

/** One block of a run record; null when it cannot be read. */
function readBlock(
  text: string,
  before: number | null,
  min: number | null
): Block | null {
  const parts = text.split(' ');
  const [day = '', span = '', a = '', at = ''] = parts;
  const [start, end] = span.split('-');
  const from = minutesOf(start);
  const until = minutesOf(end);
  const to = until === 0 ? DAY_MIN : until; // up to midnight
  const m = /^(?:([GD])(\d+)|SELF|HOLD)$/.exec(a);
  // Also the hour that comes twice when the clock goes back ("02:30-02:15").
  if (m === null || !(from < to)) return null;
  const pct = parseFloat(at);
  const soc = Number.isFinite(pct) ? pct : null;
  const low = (x: number | null): boolean =>
    min !== null && x !== null && x <= min + 1;
  const empty = low(soc);
  let does: Does | null = null;
  if (m[1] === 'G') does = parts.at(-1) === 'f' ? null : 'charge';
  else if (m[1] === 'D') does = 'supply';
  else if (a === 'SELF') does = empty && low(before) ? null : 'self';
  else if (soc !== null && before !== null && soc >= before + SUN_PCT)
    does = 'sun';
  return {
    day,
    from,
    to,
    does,
    w: m[2] === undefined ? null : Number(m[2]),
    soc,
    empty,
  };
}

function shortDay(blocks: readonly Block[]): ShortDay | null {
  const last = blocks.at(-1);
  if (last === undefined) return null;
  const out: Stretch[] = [];
  for (const { does, from, to, w, soc } of blocks) {
    if (does === null) continue;
    const near = (s: Stretch | undefined): boolean =>
      s?.does === does && from - s.to <= MOST_PAUSE[does];
    // The sun between two times of charging: the charge at the end has it.
    if (out.at(-1)?.does === 'sun' && near(out.at(-2))) out.pop();
    const s = out.at(-1);
    if (s === undefined || !near(s)) {
      out.push({ does, from, to, times: 1, minutes: to - from, w, soc });
      continue;
    }
    if (from > s.to) s.times++;
    if (w !== s.w) s.w = null;
    s.minutes += to - from;
    s.to = to;
    s.soc = soc;
  }
  return {
    day: last.day,
    stretches: out,
    rest: last.does === null ? { empty: last.empty, soc: last.soc } : null,
  };
}

/** The blocks the message is about. */
export const toldBlocks = (
  i: Pick<PlanSummaryInput, 'blocks' | 'today' | 'withTomorrow'>
): string[] =>
  i.blocks
    .split(' · ')
    .filter(b => b !== '' && (i.withTomorrow || b.startsWith(`${i.today} `)));

/**
 * Today and tomorrow in stretches; null when that cannot be done well (a step
 * the app does not know, more days): then the message tells every block.
 */
export function shortDays(
  i: Pick<PlanSummaryInput, 'blocks' | 'today' | 'withTomorrow' | 'soc' | 'min'>
): ShortDays | null {
  const today: Block[] = [];
  const later: Block[] = [];
  let before = i.soc;
  for (const text of toldBlocks(i)) {
    const b = readBlock(text, before, i.min ?? null);
    if (b === null) return null;
    if (later.length > 0 && b.day !== later[0]!.day) return null;
    before = b.soc ?? before;
    (b.day === i.today ? today : later).push(b);
  }
  return { today: shortDay(today), tomorrow: shortDay(later) };
}
