import type { OrderBase } from './brands';

/**
 * 0.7.1: does a Sunpura battery follow an own order (charge, wait, discharge)
 * with the 3020 that was chosen, 3 as its maker does it or 6 as this app always
 * did? 3 was never tried on an S2400 with an own order; 6 was, but the maker
 * itself never sends it, so new firmware may not know it.
 *
 * 3020 cannot be read back, so only the power tells: what the battery takes
 * from or gives to the house, its own panels apart (`acW`). On an S2400 that was
 * within 25 W of the order in 737 of 740 minutes between 10 and 90 %, also in
 * the sun (exports of 4 to 23-12-2026, with 6); from charging to discharging
 * took it up to 3 min 45 s.
 *
 * Not followed: the same order goes out once with the other value, once in 24
 * hours at most. Followed then: the other value for the next 24 hours, and
 * after that the chosen one again. When that happens on a second day, the other
 * value stays for this firmware: one time can have another reason, two times
 * on two days hardly. Not followed either: it was not 3020, and nothing is kept.
 * But that one message can have been missed, which cannot be seen. So for the rest
 * of that day 6, which was measured to work, goes with the kinds of order that 3
 * was never seen to do on this firmware; new firmware may not know 6.
 *
 * Pure: no Homey, no clock, no I/O.
 */

/** An order gets this long before anything is said of it. */
export const FOLLOW_AFTER_MS = 4.5 * 60_000;
/** Not followed, or followed with the other value, for this long. */
export const NOT_FOR_MS = 45_000;
export const FOLLOWS_FOR_MS = 60_000;
/**
 * An order that was followed for a minute and then is not: this long. A slot
 * ends at 23:59 and begins at 00:00, and a battery may pause for a reason of its
 * own; neither says that it does not know this 3020.
 */
export const STOPPED_FOR_MS = 5 * 60_000;
/** Without a reading that tells anything for longer than this: count anew. */
const GAP_MS = 5 * 60_000;
/** One try in this time; and so long the other value is used after a find. */
export const DAY_MS = 24 * 60 * 60_000;
/** A find of longer ago says nothing about this one. */
const FORGET_MS = 14 * DAY_MS;

/** Followed: this near. In between it says nothing. */
const NEAR_W = 50;
const OFF_W = 150;
/**
 * Told to wait or to charge, and it gives the house this much out of its cells:
 * too little for `OFF_W` where a house uses little at night (130 to 220 W at
 * ours), and at rest our S2400 never said less than -32 W (9 860 minutes,
 * exports of 4 to 23-12-2026). So it counts, when it lasts this long.
 */
const LEAK_W = 60;
export const LEAK_FOR_MS = 5 * 60_000;
/** Taking or giving at least this much: the right way, only less. */
const SOME_W = 100;
/** Nearly full it may take less, or let its own sun through. */
const FULL_PCT = 90;
/** Nearly empty it may stop giving; the shown charge lags behind there. */
const EMPTY_PCT = 35;
/** So near its own limit (%) it may stop. */
const LIMIT_PCT = 10;
/**
 * Up to here an S2400 can charge itself with all it has, whatever it is told:
 * after a power cut, and below 8 % (protect.ts, PROTECT_BACK_PCT).
 */
const OWN_CHARGE_PCT = 25;

export type OrderKind = 'charge' | 'hold' | 'discharge';

export interface BaseLook {
  nowMs: number;
  /** Since when this order runs on this connection (ms). */
  sinceMs: number;
  /** The same for orders of this kind with this 3020, whatever their power. */
  kindMs: number;
  /** The order (W, + = charging), and the 3020 it went out with. */
  watts: number;
  base: OrderBase;
  /** From the house into the battery (W, + = charging). */
  acW: number | null;
  /** The same with its own panels: what goes into it altogether. */
  totalW: number | null;
  soc: number | null;
  minSoc: number;
  maxSoc: number;
}

export const kindOf = (watts: number): OrderKind =>
  watts > 0 ? 'charge' : watts < 0 ? 'discharge' : 'hold';

/** So near what was asked that it does it; false when nothing was read. */
export const isNear = (acW: number | null, watts: number): boolean =>
  acW !== null && Math.abs(acW - watts) <= NEAR_W;

/** What it gives the house out of its cells (W): not the sun it lets through. */
const givesW = (l: BaseLook): number =>
  l.acW === null || l.totalW === null ? 0 : -Math.max(l.acW, l.totalW);

/** Does it do what was asked? Null: this look says nothing about that. */
export function follows(l: BaseLook): boolean | null {
  const { acW, soc, watts } = l;
  if (acW === null || soc === null) return null;
  const age = l.nowMs - l.sinceMs;
  if (!(age >= FOLLOW_AFTER_MS)) return null;
  if (isNear(acW, watts)) return true;
  if (Math.abs(acW - watts) <= OFF_W) return null;
  if (soc <= OWN_CHARGE_PCT && acW > watts) return null;
  // Also when it is nearly full: that is how it waits, night after night, for
  // the dear hours.
  if (watts >= 0 && givesW(l) > OFF_W) return false;
  if (watts === 0) {
    // Its own sun that it does not keep is no answer to the house.
    if (soc >= FULL_PCT || Math.abs(l.totalW ?? 0) <= OFF_W) return null;
    return false;
  }
  if (watts > 0) {
    if (soc >= Math.min(FULL_PCT, l.maxSoc - LIMIT_PCT)) return null;
    return acW >= SOME_W && acW < watts ? null : false;
  }
  if (soc < Math.max(EMPTY_PCT, l.minSoc + LIMIT_PCT)) return null;
  return acW <= -SOME_W && acW > watts ? null : false;
}

/**
 * Asked to charge or to deliver, at whatever power, and it does nothing of the
 * kind. The plan can ask another power at every run, five minutes apart, and
 * then no order lasts long enough for `follows`. False: it does; null: this look
 * says nothing about that.
 */
function idles(l: BaseLook): boolean | null {
  const { acW, soc, watts } = l;
  if (acW === null || soc === null) return null;
  if (Math.abs(watts) < SOME_W + OFF_W) return null;
  if (!(l.nowMs - l.kindMs >= FOLLOW_AFTER_MS)) return null;
  if (watts > 0) {
    if (acW >= SOME_W) return false;
    const full = soc >= Math.min(FULL_PCT, l.maxSoc - LIMIT_PCT);
    return full && givesW(l) <= OFF_W ? null : true;
  }
  if (acW <= -SOME_W) return false;
  return soc < Math.max(EMPTY_PCT, l.minSoc + LIMIT_PCT) ? null : true;
}

/** Told to wait or to charge, and it gives the house a little. */
const leaks = (l: BaseLook): boolean =>
  l.watts >= 0 &&
  l.soc !== null &&
  l.nowMs - l.sinceMs >= FOLLOW_AFTER_MS &&
  givesW(l) >= LEAK_W;

/** What the device keeps of it, also over a restart of the app. */
export interface BaseKept {
  /** The value that was chosen when this was found. */
  choice: OrderBase;
  /** The firmware it is about; null: the battery did not tell it yet. */
  firmware: string | null;
  /** When the other value was found to be followed (ms); two = it stays. */
  found: number[];
  /** The last try with the other value (ms), and for which order while open. */
  triedMs: number | null;
  trying: OrderKind | null;
  /** The kinds of order that the chosen value was seen to do; absent: none. */
  did?: OrderKind[];
}

const isKind = (v: unknown): v is OrderKind =>
  v === 'charge' || v === 'hold' || v === 'discharge';

const isTime = (v: unknown): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/** What is stored, or null for anything that is no such record. */
export function readBaseKept(raw: unknown): BaseKept | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Partial<Record<keyof BaseKept, unknown>>;
  if (r.choice !== '3' && r.choice !== '6') return null;
  return {
    choice: r.choice,
    firmware: typeof r.firmware === 'string' ? r.firmware : null,
    found: Array.isArray(r.found) ? r.found.filter(isTime).slice(0, 2) : [],
    triedMs: isTime(r.triedMs) ? r.triedMs : null,
    trying: isKind(r.trying) ? r.trying : null,
    ...(Array.isArray(r.did) ? { did: r.did.filter(isKind) } : {}),
  };
}

/** Why the app uses the other value now. */
export type BaseWhy = 'try' | 'day' | 'stays';
/** What one look brought: see `look`. */
export type BaseSaid = 'again' | 'day' | 'stays' | 'nothing';

const within = (nowMs: number, ms: number | null, forMs: number): boolean =>
  ms !== null && Math.abs(nowMs - ms) < forMs;

export class OrderBaseWatch {
  private kept: BaseKept;
  private orderMs: number | null = null;
  private toldMs = 0;
  private wrongMs: number | null = null;
  private leakMs: number | null = null;
  private rightMs: number | null = null;
  private followed = false;
  private news = false;
  // A count of its own for the orders of one kind together (`idles`).
  private kindMs: number | null = null;
  private kindToldMs = 0;
  private idleMs: number | null = null;
  private doesMs: number | null = null;
  private did = false;

  constructor(choice: OrderBase, kept: BaseKept | null = null) {
    this.kept = {
      choice,
      firmware: null,
      found: [],
      triedMs: null,
      trying: null,
    };
    this.keep(kept);
  }

  get choice(): OrderBase {
    return this.kept.choice;
  }

  private get other(): OrderBase {
    return this.kept.choice === '3' ? '6' : '3';
  }

  /** From before a start of the app; another choice since then counts anew. */
  keep(kept: BaseKept | null): void {
    if (kept !== null && kept.choice === this.kept.choice) this.kept = kept;
  }

  get state(): BaseKept {
    const { did, found } = this.kept;
    return {
      ...this.kept,
      found: [...found],
      ...(did === undefined ? {} : { did: [...did] }),
    };
  }

  /** Once after a look that brought something to keep, but nothing to say. */
  takeNews(): boolean {
    const { news } = this;
    this.news = false;
    return news;
  }

  /** Another choice of the user: what was found before no longer counts. */
  choose(choice: OrderBase): boolean {
    if (choice === this.kept.choice) return false;
    this.kept = {
      choice,
      firmware: this.kept.firmware,
      found: [],
      triedMs: null,
      trying: null,
    };
    return true;
  }

  /** The battery told its firmware. True: other than what was kept. */
  firmware(version: string | undefined): boolean {
    const was = this.kept.firmware;
    if (version === undefined || version === was) return false;
    this.kept =
      was === null
        ? { ...this.kept, firmware: version }
        : {
            choice: this.kept.choice,
            firmware: version,
            found: [],
            triedMs: null,
            trying: null,
          };
    return was !== null;
  }

  /** Why the other value is used now, or null: the chosen one. */
  why(nowMs: number, kind: OrderKind): BaseWhy | null {
    const { found, trying, triedMs } = this.kept;
    if (found.length > 1) return 'stays';
    if (within(nowMs, found[0] ?? null, DAY_MS)) return 'day';
    if (!within(nowMs, triedMs, DAY_MS)) return null;
    // 3 only for the order that needs it. 6 is known to work: during the try for
    // every order, and after one that did not help for what 3 never did.
    if (this.other === '3') return trying === kind ? 'try' : null;
    const did = this.kept.did?.includes(kind) === true;
    return trying === null && did ? null : 'try';
  }

  /** 3020 for an order of this kind that goes out now. */
  baseAt(nowMs: number, kind: OrderKind): OrderBase {
    return this.why(nowMs, kind) === null ? this.kept.choice : this.other;
  }

  /** An order goes out with the other value for the first time. */
  began(nowMs: number, kind: OrderKind): void {
    this.kept = { ...this.kept, triedMs: nowMs, trying: kind };
  }

  /** May the other value be tried now? */
  mayTry(nowMs: number): boolean {
    return !within(nowMs, this.kept.triedMs, DAY_MS);
  }

  /** Nothing of the kind that is asked, for as long as `look` asks too. */
  private idlesLong(l: BaseLook): boolean {
    const idle = idles(l);
    if (idle === null) return false;
    const gap = l.nowMs - this.kindToldMs;
    this.kindToldMs = l.nowMs;
    if (l.kindMs !== this.kindMs || gap < 0 || gap > GAP_MS) {
      if (l.kindMs !== this.kindMs) this.did = false;
      this.kindMs = l.kindMs;
      this.idleMs = null;
      this.doesMs = null;
    }
    if (!idle) {
      this.idleMs = null;
      this.doesMs ??= l.nowMs;
      if (l.nowMs - this.doesMs >= FOLLOWS_FOR_MS) this.did = true;
      return false;
    }
    this.doesMs = null;
    this.idleMs ??= l.nowMs;
    const forMs = this.did ? STOPPED_FOR_MS : NOT_FOR_MS;
    return l.nowMs - this.idleMs >= forMs;
  }

  /**
   * One good reading of the battery while an own order runs.
   *  - 'again': not followed with the chosen value; the same order may go out
   *    with the other one (`began` when it does);
   *  - 'day', 'stays': followed with the other value, for a day or for good;
   *  - 'nothing': not followed with the other value either.
   */
  look(l: BaseLook): BaseSaid | null {
    const ok = follows(l);
    const leak = leaks(l);
    const idle = this.idlesLong(l);
    if (ok === null && !leak && !idle) return null;
    // Another order, a clock that was put back, or long nothing: count anew.
    const gap = l.nowMs - this.toldMs;
    this.toldMs = l.nowMs;
    if (l.sinceMs !== this.orderMs || gap < 0 || gap > GAP_MS) {
      if (l.sinceMs !== this.orderMs) this.followed = false;
      this.orderMs = l.sinceMs;
      this.wrongMs = null;
      this.leakMs = null;
      this.rightMs = null;
    }
    const { choice, trying, found } = this.kept;
    if (ok) {
      this.wrongMs = null;
      this.leakMs = null;
      this.rightMs ??= l.nowMs;
      const kind = kindOf(l.watts);
      if (l.nowMs - this.rightMs >= FOLLOWS_FOR_MS) this.followed = true;
      if (l.base === choice) {
        const { did = [] } = this.kept;
        if (this.followed && !did.includes(kind)) {
          this.kept = { ...this.kept, did: [...did, kind] };
          this.news = true;
        }
        return null;
      }
      if (trying !== kind) return null;
      if (l.nowMs - this.rightMs < FOLLOWS_FOR_MS) return null;
      const before = found.filter(t => within(l.nowMs, t, FORGET_MS));
      this.kept = {
        ...this.kept,
        found: [...before, l.nowMs].slice(-2),
        trying: null,
      };
      return this.kept.found.length > 1 ? 'stays' : 'day';
    }
    this.rightMs = null;
    if (ok === false) this.wrongMs ??= l.nowMs;
    if (leak) this.leakMs ??= l.nowMs;
    const lasts = (sinceMs: number | null, forMs: number): boolean =>
      sinceMs !== null && l.nowMs - sinceMs >= forMs;
    if (
      !idle &&
      !lasts(this.wrongMs, this.followed ? STOPPED_FOR_MS : NOT_FOR_MS) &&
      !lasts(this.leakMs, LEAK_FOR_MS)
    ) {
      return null;
    }
    if (l.base === choice) return this.mayTry(l.nowMs) ? 'again' : null;
    if (trying !== kindOf(l.watts)) return null;
    this.kept = { ...this.kept, trying: null };
    return 'nothing';
  }
}
