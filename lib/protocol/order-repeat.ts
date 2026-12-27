import type { ControlPayload, VerifyEntry } from './control';
import { SHOWN_BY_NAME_MS, slotMeaning } from './named-check';
import {
  REG_AI_SMART_CHARGE,
  REG_AI_SMART_DISC,
  REG_CONTROL_TIME1,
  REG_CUSTOM_MODE,
  REG_EMS_ENABLE,
} from './registers';

/**
 * 0.7.1: an order the battery confirmed, but that is not in it. A confirmation
 * alone says too little of what the battery ended up with (its maker,
 * 25-12-2026). Then the same order goes out once more after a minute, and once
 * more after four; after that the app only tells it, as before.
 *
 * Only when nobody else can be the reason:
 *  - the look right after the order showed that it was not taken. A first look
 *    that comes later says nothing: somebody may have changed it by then;
 *  - it was never found as asked. Once it was, a difference is somebody's
 *    choice (the maker's app, its AI) and stays;
 *  - the battery still holds exactly what it held at that first look. When
 *    anything moved since, something or somebody else is at work;
 *  - its own control is on. Off is Standby, or a power cut (control-off.ts).
 * The same goes for the second time, from the first look after the first.
 * The AI alone is no reason (`SWITCHES_AGAIN` in control.ts has its own rule),
 * nor are the charge limits or the hours of a slot with the right power.
 *
 * Pure: no Homey, no clock, no I/O.
 */

/** The first look counts up to this long after the order went out. */
export const FIRST_LOOK_MS = 15_000;
/** So long after the order it goes out again, the first and the second time. */
export const REPEAT_AT_MS: readonly number[] = [60_000, SHOWN_BY_NAME_MS];
/** Later than this the order is too old to give again without a new decision. */
export const REPEAT_UNTIL_MS = 10 * 60_000;
/** Everything the app sends more than once, together in 24 hours. */
export const REPEATS_A_DAY = 10;
const DAY_MS = 24 * 60 * 60_000;

const SWITCHES: ReadonlySet<string> = new Set([
  REG_EMS_ENABLE,
  REG_AI_SMART_DISC,
  REG_CUSTOM_MODE,
]);

/** An order this rule is for: a power of the app, or self-consumption. */
export function repeatable(payload: ControlPayload): boolean {
  // With the AI on, the maker's cloud writes slots of its own.
  return REG_CONTROL_TIME1 in payload && payload[REG_AI_SMART_CHARGE] !== '1';
}

/** Null: the slot has the right power at other hours, or is not readable. */
function slotIn(entry: VerifyEntry): boolean | null {
  const want = slotMeaning(entry.expected);
  const have = slotMeaning(entry.actual);
  if (want === null || have === null) return null;
  if (want.on !== have.on || want.watts !== have.watts) return false;
  return want.times === have.times ? true : null;
}

/**
 * Does the battery hold this order? False: a switch of it stands otherwise, or
 * the slot is on or off, or has another power. Null: not everything that
 * decides was read.
 */
export function orderIn(
  entries: readonly VerifyEntry[] | null
): boolean | null {
  let known = 0;
  let sure = true;
  for (const entry of entries ?? []) {
    if (entry.register === REG_CONTROL_TIME1) {
      const slot = slotIn(entry);
      if (slot === false) return false;
      if (slot === null) sure = false;
      else known += 1;
    } else if (SWITCHES.has(entry.register)) {
      if (entry.match === false) return false;
      if (entry.match === null) sure = false;
      else known += 1;
    }
  }
  return known > 0 && sure ? true : null;
}

/** What the battery holds, as one text. */
const heldOf = (entries: readonly VerifyEntry[]): string =>
  JSON.stringify(entries.map(e => [e.register, e.actual ?? null]));

/** One order: when it goes out once more. */
export class OrderRepeat {
  /** It was in the battery at some look. */
  right = false;
  /** How often it went out again, and when last (ms after the order). */
  times = 0;
  private lastMs = 0;
  /** The last look that says so did not find it in the battery. */
  missing = false;
  /** What the first look after it went out last showed. */
  private held: string | null = null;
  private over = false;

  /** `may`: false for an order that is never repeated. */
  constructor(may: boolean) {
    this.over = !may;
  }

  /** It is still open whether it was taken: look again after a minute. */
  get open(): boolean {
    return !this.right && !this.over && this.held !== null;
  }

  /**
   * One look, so long after the order. True: it is to go out once more now
   * (`sent` when that is done).
   */
  look(ageMs: number, entries: readonly VerifyEntry[] | null): boolean {
    const found = orderIn(entries);
    if (found === true) this.right = true;
    if (found !== null) this.missing = !found;
    if (entries === null || found !== false || this.right || this.over) {
      return false;
    }
    if (entries.some(e => e.register === REG_EMS_ENABLE && e.match === false)) {
      this.over = true;
      return false;
    }
    const now = heldOf(entries);
    if (this.held === null) {
      if (ageMs - this.lastMs > FIRST_LOOK_MS) this.over = true;
      else this.held = now;
      return false;
    }
    if (this.held !== now) {
      this.over = true;
      return false;
    }
    const due = REPEAT_AT_MS[this.times];
    return (
      due !== undefined &&
      ageMs >= due &&
      ageMs <= REPEAT_UNTIL_MS &&
      (this.times === 0 || ageMs - this.lastMs >= REPEAT_AT_MS[0]!)
    );
  }

  /** It went out once more, so long after the order. */
  sent(ageMs: number): void {
    this.times += 1;
    this.lastMs = ageMs;
    this.held = null;
  }

  /** Given as often as it may be, and still not in the battery. */
  get failed(): boolean {
    return !this.right && this.times >= REPEAT_AT_MS.length;
  }
}

/**
 * The brake for all orders of one battery. When giving an order again did not
 * help twice, it will not help the next one either (a battery that reads back
 * something else than it was told, for instance): not again until one is found
 * right by itself.
 *
 * And a battery may take an order and show it by name only later: our S2400
 * showed it within 41 s, another one nobody measured. So a minute only says
 * something of a battery that showed an earlier order in less than that. Until
 * then (and after it was seen charging or delivering what was asked while it
 * still showed the order before) an order goes out again once at most, after
 * four minutes, and that one gets four minutes as well.
 *
 * One count for all that goes out more than once: these, a try with the other
 * 3020 (order-base.ts) and the order after a power cut (control-off.ts). That
 * last one only counts: it has its own limits, and without it the battery
 * stands still. The device keeps the count for the next start of the app.
 */
export class RepeatBrake {
  private at: number[] = [];
  private useless = false;
  /** It showed an order within a minute. */
  private inTime = false;

  /** What was kept from before a start of the app. */
  keep(raw: unknown): void {
    if (!Array.isArray(raw)) return;
    // Each one once: a session can be taken up again by the same device.
    const kept = raw.filter((t): t is number => Number.isFinite(t));
    this.at = [...new Set([...this.at, ...kept])];
  }

  /** When something went out again, in the last 24 hours (ms). */
  get times(): number[] {
    return [...this.at];
  }

  /** So long after an order went out last, a look says it was not taken. */
  get waitMs(): number {
    return this.inTime ? REPEAT_AT_MS[0]! : REPEAT_AT_MS.at(-1)!;
  }

  /** It never showed an order in time: an order goes out once more at most. */
  get once(): boolean {
    return !this.inTime;
  }

  /** For an order of `ageMs` ago, given again so often, that was not taken. */
  allows(nowMs: number, ageMs: number, times = 0): boolean {
    if (ageMs < this.waitMs || (times > 0 && !this.inTime)) return false;
    return !this.useless && this.room(nowMs);
  }

  /** It held another order, and shows this one of `ageMs` ago now. */
  shown(ageMs: number): void {
    if (ageMs < REPEAT_AT_MS[0]!) this.inTime = true;
  }

  /** It did what was asked while it still showed the order before. */
  showsLate(): void {
    this.inTime = false;
  }

  /** Room for one more in these 24 hours. */
  room(nowMs: number): boolean {
    this.at = this.at.filter(t => Math.abs(nowMs - t) < DAY_MS);
    return this.at.length < REPEATS_A_DAY;
  }

  sent(nowMs: number): void {
    this.at.push(nowMs);
  }

  /** After a look, so long after it went out last: it is there, or given up. */
  ended(
    order: { right: boolean; failed: boolean; times: number },
    sinceMs: number
  ): void {
    const once = !this.inTime && order.times > 0 && sinceMs >= this.waitMs;
    if (order.right) this.useless = false;
    else if (order.failed || once) this.useless = true;
  }
}
