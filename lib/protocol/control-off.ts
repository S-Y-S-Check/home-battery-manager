/**
 * 0.6.9: a battery that comes back with its own control off.
 *
 * Every poll answer says it: `SSumInfoList.ControlEnableStatus`. Measured on
 * 23-12-2026: after a power cut an S2400 said 0 (and register 3000 was 0), and
 * it did nothing at all: no self-consumption, no order. The next order of the
 * app made it 1 again. While the plan stays on self-consumption the app sends
 * no order, so without this it stood still for hours.
 *
 * What counts is a new connection (or a start of the app) of which the first
 * LOOKS good polls all say 0. A 0 that comes on a connection that said 1 is a
 * choice somebody may have made in the maker's app: `chosen`, and then never
 * an answer from here, until the battery says 1 again. The device keeps that
 * for the next start of the app (`keepChosenOff`).
 *
 * The order may need more than one try: it can get lost, and a battery that
 * just started may ignore it. So once more after AGAIN_MS, at most MAX_ORDERS
 * confirmed ones and MAX_FAILED without an answer, until the battery has said
 * 1: a battery that says 0 for ever is not told the same over and over, also
 * not when it gets a new connection all the time. Once the first one did not
 * help, an order of the plan in between does not put the next one off: Live
 * ends after eight minutes at a wrong power.
 *
 * Only knows and counts; who steers decides and writes (`live.ts`). Pure: no
 * Homey, no clock, no I/O.
 */

export const LOOKS = 3;
/** After a confirmed order that did not help: this long before the next. */
export const AGAIN_MS: readonly number[] = [5 * 60_000, 5 * 60_000];
export const MAX_ORDERS = AGAIN_MS.length + 1;
/** After an order without an answer: the time for each one, at most 5 min. */
const FAILED_MS = 60_000;
const FAILED_MAX_MS = 5 * 60_000;
export const MAX_FAILED = 12;

/** Is the battery's own control on? Null: it does not say. */
export function controlOn(raw: unknown): boolean | null {
  const sum = (raw as { SSumInfoList?: unknown } | null)?.SSumInfoList;
  if (typeof sum !== 'object' || sum === null) return null;
  const v = (sum as Record<string, unknown>).ControlEnableStatus;
  if (v === 1 || v === '1') return true;
  return v === 0 || v === '0' ? false : null;
}

export class ControlOff {
  private connection: number | null = null;
  private looks = 0;
  /** The first polls of this connection said 0, all of them so far. */
  private zeros = true;
  private last: boolean | null = null;
  /** This connection said 1 at some time. */
  private wasOn = false;
  private chosen = false;
  private back = false;
  private orders = 0;
  private failed = 0;
  private nextMs = 0;

  /** One good poll answer, and the connection it came on. */
  look(connection: number, on: boolean | null): void {
    if (connection !== this.connection) {
      this.connection = connection;
      this.looks = 0;
      this.zeros = true;
      this.wasOn = false;
      this.back = false;
    }
    this.last = on;
    this.looks += 1;
    if (on !== false) this.zeros = false;
    if (on === true) {
      this.wasOn = true;
      this.chosen = false;
      this.back = false;
      this.orders = 0;
      this.failed = 0;
      this.nextMs = 0;
    } else if (on === false) {
      if (this.wasOn) this.chosen = true;
      if (this.looks === LOOKS && this.zeros && !this.chosen) this.back = true;
    }
  }

  /** An order for mode or power ended; `asked`: it was due when it began. */
  ordered(answered: boolean, asked: boolean, nowMs: number): void {
    if (this.last !== false) return;
    if (!answered) {
      if (asked) this.failed += 1;
      this.nextMs = nowMs + Math.min(this.failed * FAILED_MS, FAILED_MAX_MS);
      return;
    }
    if (!asked && this.orders > 0) return;
    this.nextMs = nowMs + (AGAIN_MS[this.orders] ?? AGAIN_MS.at(-1)!);
    if (asked) this.orders += 1;
  }

  /** Somebody put it off, and it has not said 1 since. */
  get chosenOff(): boolean {
    return this.chosen;
  }

  /** That was so before a start of the app; only before the first answer. */
  keepChosenOff(): void {
    if (this.connection === null) this.chosen = true;
  }

  /** The battery says now that its own control is off. */
  get off(): boolean {
    return this.last === false;
  }

  /** It came back like that, and the last order is to be sent again now. */
  due(nowMs: number): boolean {
    return (
      this.back &&
      this.off &&
      nowMs >= this.nextMs &&
      this.orders < MAX_ORDERS &&
      this.failed < MAX_FAILED
    );
  }
}
