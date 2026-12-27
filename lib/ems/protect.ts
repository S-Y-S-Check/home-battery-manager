/**
 * 0.5.5 (the maker, mail of 18-12-2026): below
 * 8 % charge the battery always charges from the grid by itself. It is a
 * forced charge that protects the cells, also with Sunpura AI off and with
 * 0 W set. Such a charge is the battery's own protection: no battery that
 * does not follow the app (the guard), no other app that steers (tab
 * Overzicht, the timeline).
 *
 * The protection charge begins when the battery charges (socket above
 * PROTECT_W, more than its stand-by) while its charge is below PROTECT_SOC,
 * and lasts until that charge ends (the socket back at stand-by). The maker
 * gives no end, only its purpose (no too deep discharge), so the app keeps
 * its own bounds (◐): it ends once the charge reaches PROTECT_END_PCT, and
 * at most after PROTECT_MAX_MS; a charge that goes on beyond them is
 * something else (another app, Sunpura AI), which the guard and the
 * timeline must see. While the app itself asks the battery to charge, the
 * charge is the app's.
 *
 * 0.6.8: right after the battery was out of reach (`back`) the app may have
 * missed the begin, and the charge goes on for longer. On 23-12-2026 a battery
 * at 0 % that got its power back charged itself with 2 480 W for 39 minutes,
 * to some 20 % (reckoned; it was out of reach then). So a charge from the grid
 * the app did not ask for counts as the protection up to PROTECT_BACK_PCT.
 *
 * Pure: no Homey, no clock, no I/O.
 */

/** Below this charge (%) the battery charges from the grid by itself. */
export const PROTECT_SOC = 8;
/**
 * The lower limit (%) the page asks to keep at least: the maker asks to
 * leave room above PROTECT_SOC ("Ruimte laten in het algoritme").
 */
export const PROTECT_KEEP_PCT = 10;
/** More than this on the socket (W) is charging, not its stand-by. */
export const PROTECT_W = 100;
/** The app's own bound on one protection charge (ms), not the maker's. */
export const PROTECT_MAX_MS = 2 * 60 * 60_000;
/**
 * The app's own end of a protection charge (%), not the maker's (◐). A charge
 * that goes on above it is no longer the protection, also when it never
 * paused. 0.6.9: 21 instead of 15: an S2400 that got its power back charges
 * itself to 20 % (reported online; some 20 % on 23-12-2026), and with 15 Live
 * gave up in the last part of that.
 */
export const PROTECT_END_PCT = 21;
/** The same for a charge seen right after the battery was out of reach (%). */
export const PROTECT_BACK_PCT = 25;

/** A protection charge in progress. */
export interface ProtectCharge {
  /** When the app first saw it (epoch ms). */
  since: number;
  /** The charge then (%). */
  soc: number;
  /** 0.6.8: its own end (%), instead of PROTECT_END_PCT. */
  end?: number;
}

export interface ProtectInput {
  nowMs: number;
  /** The battery's charge (%), or null. */
  soc: number | null;
  /** The battery's socket (W, + = charging), or null. */
  socketW: number | null;
  /**
   * What the app asks the battery now (W, + = charging); null or absent
   * while the app does not steer.
   */
  appW?: number | null;
  /** The grid meter (W, + = taken), when known. */
  p1W?: number | null;
  /** 0.6.8: the battery was out of reach until shortly before. */
  back?: boolean;
}

const fin = (v: number | null | undefined): v is number =>
  typeof v === 'number' && Number.isFinite(v);

/**
 * The protection charge after one look: the one in progress, a new one,
 * or null (none, or it ended).
 */
export function protectStep(
  prev: ProtectCharge | null | undefined,
  i: ProtectInput
): ProtectCharge | null {
  const w = i.socketW;
  if (!fin(w) || w <= PROTECT_W) return null;
  if (fin(i.appW) && i.appW >= PROTECT_W) return null;
  const end = i.back === true ? { end: PROTECT_BACK_PCT } : {};
  if (prev && !protectOver({ ...prev, ...end }, i.nowMs, i.soc)) {
    return i.back === true ? { ...prev, ...end } : prev;
  }
  if (prev && i.back !== true) return null;
  // Above PROTECT_SOC only when the meter shows that it comes from the grid.
  const below = i.back === true && fin(i.p1W) ? PROTECT_BACK_PCT : PROTECT_SOC;
  if (!fin(i.soc) || i.soc >= below) return null;
  // Nothing comes from the grid: it stores the sun.
  if (fin(i.p1W) && i.p1W <= PROTECT_W) return null;
  return { since: i.nowMs, soc: i.soc, ...end };
}

/**
 * A protection charge in progress is over at `nowMs`: past the app's own
 * bound in time (or a clock set back), or the charge reached its end
 * (PROTECT_END_PCT, or its own). An unknown charge (%) does not end it.
 */
export function protectOver(
  prev: ProtectCharge,
  nowMs: number,
  soc: number | null | undefined
): boolean {
  const age = nowMs - prev.since;
  if (!fin(age) || age < 0 || age >= PROTECT_MAX_MS) return true;
  return fin(soc) && soc >= (prev.end ?? PROTECT_END_PCT);
}

/** A lower limit (%) below PROTECT_KEEP_PCT: the page warns. */
export function minSocTooLow(minPct: number | null | undefined): boolean {
  return fin(minPct) && minPct < PROTECT_KEEP_PCT;
}
