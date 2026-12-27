/**
 * P20 (question A, "leeg om"): the charge of the battery counted from its
 * energy meters, for the display only. The planner keeps the charge the
 * battery shows (`measure_battery`).
 *
 * Why: below about 25 % the charge the battery shows hangs around 22 to
 * 18 % and then drops to 10 % in 10 to 35 minutes. Four descents to 10 %
 * were measured, and they differ:
 * - 20-12 and 21-12, after an earlier empty moment and a top of about
 *   40 %: less in the battery than shown. Counted from the meters (about
 *   70 Wh per %) it was right within 2 %; "leeg om" from the shown charge
 *   came up to 45 minutes late (21-12 18:30: shown 20 %, really about
 *   14 %, empty at 18:54);
 * - 15-12 and 18-12, after a charge to 92 %: far more than shown (about
 *   2 kWh from 25 % shown), and the counted charge was even further off,
 *   11 to 12 % too low on average: "leeg om" 1 to 1,5 hours too early.
 *
 * So the count is good for "leeg om" only when the battery was at its
 * lower limit since it was last above `HIGH_PCT` (`fromFloor`); else, and
 * after a restart of the app (this is kept in memory only), the shown
 * charge counts. Four days are few: display only, never the plan.
 *
 * How: an anchor is taken each time the shown charge changes while it is
 * 25 % or more (there the two agree within 1 % on 20-12 and 21-12; not
 * after a full charge), at 100 % and at the lower limit (or 1 % above it,
 * as the label "Leeg" counts). From the anchor on:
 *
 *   estimate = anchor − (Δdischarged − Δcharged · etaC) / capacity
 *
 * with `meter_power.discharged` and `meter_power.charged` of the battery
 * (kWh). The estimate never lies more than `MAX_DRIFT_PCT` from the shown
 * charge; after a long stand-still (stand-by use the meters do not count)
 * it falls back to the shown charge. Pure.
 */

/** Above this shown charge (%) the shown value is trusted as an anchor. */
export const ANCHOR_FROM_PCT = 25;
/** The estimate stays within this many % of the shown charge. */
export const MAX_DRIFT_PCT = 10;
/** Above this shown charge (%) the count is no longer good for "leeg om". */
export const HIGH_PCT = 80;
/** Meters that do not move this long: back to the shown charge. */
export const IDLE_MS = 3 * 3600_000;
/** A change of a meter below this (kWh) is no movement. */
const MOVE_KWH = 0.002;

export interface SocTrack {
  /** The charge (%) at the anchor. */
  pct: number;
  /** The meters at the anchor, kWh. */
  dis: number;
  chg: number;
  /** When the anchor was taken (ms). */
  at: number;
  /** The shown charge last seen (%). */
  shown: number;
  /** The meters last seen, and when one of them last moved (ms). */
  lastDis: number;
  lastChg: number;
  movedAt: number;
  /** At the lower limit since the shown charge was last above HIGH_PCT. */
  fromFloor: boolean;
}

export interface SocTrackInput {
  at: number;
  /** The charge the battery shows (%). */
  socPct: number | null;
  /** `meter_power.discharged` and `meter_power.charged`, kWh. */
  dischargedKwh: number | null;
  chargedKwh: number | null;
  /** Usable capacity, kWh. */
  capKwh: number | null;
  /** The lower limit the battery stops at (%). */
  floorPct: number | null;
  /** Charging efficiency (0–1); 0,9 when absent. */
  etaC?: number | null;
}

export interface SocTrackResult {
  track: SocTrack | null;
  /** The counted charge (%, one decimal); null without an anchor. */
  socEst: number | null;
  /** `socEst` where it is good for "leeg om"; null = use the shown charge. */
  emptyFrom: number | null;
}

const num = (x: unknown): number | null =>
  typeof x === 'number' && Number.isFinite(x) ? x : null;
const r1 = (x: number): number => Math.round(x * 10) / 10;

function anchor(
  pct: number,
  shown: number,
  dis: number,
  chg: number,
  at: number,
  fromFloor: boolean
): SocTrack {
  return {
    pct,
    dis,
    chg,
    at,
    shown,
    lastDis: dis,
    lastChg: chg,
    movedAt: at,
    fromFloor,
  };
}

/** At the lower limit, or 1 % above it (as `atFloor` of now-match.ts). */
export const atLimit = (shown: number, floor: number | null): boolean =>
  floor !== null && shown <= floor + 1;

/**
 * One step: the new reading against the track so far. Returns the track
 * to keep and the counted charge now. Without a usable reading the track
 * stays as it was and there is no estimate (a charge above HIGH_PCT is
 * still noted).
 */
export function socTrack(
  prev: SocTrack | null,
  i: SocTrackInput
): SocTrackResult {
  const shown = num(i.socPct);
  const dis = num(i.dischargedKwh);
  const chg = num(i.chargedKwh);
  const cap = num(i.capKwh);
  const at = num(i.at);
  const floor = num(i.floorPct);
  if (
    shown === null ||
    dis === null ||
    chg === null ||
    cap === null ||
    cap <= 0 ||
    at === null
  ) {
    const high = shown !== null && shown > HIGH_PCT && prev?.fromFloor;
    return {
      track: high ? { ...prev, fromFloor: false } : prev,
      socEst: null,
      emptyFrom: null,
    };
  }
  const eta = num(i.etaC ?? null);
  const etaC = eta !== null && eta > 0 && eta <= 1 ? eta : 0.9;
  // At 100 % and at the lower limit the shown charge is right.
  const low = atLimit(shown, floor);
  const atEdge = shown >= 100 || low;
  const fromFloor = low || (shown <= HIGH_PCT && prev?.fromFloor === true);
  if (
    prev === null ||
    atEdge ||
    dis < prev.lastDis ||
    chg < prev.lastChg // a meter was reset
  ) {
    if (prev === null && !atEdge && shown < ANCHOR_FROM_PCT) {
      // No anchor yet below 25 %: the shown charge may lag already.
      return { track: null, socEst: null, emptyFrom: null };
    }
    return {
      track: anchor(shown, shown, dis, chg, at, fromFloor),
      socEst: shown,
      emptyFrom: fromFloor ? shown : null,
    };
  }
  let t: SocTrack;
  const moved =
    Math.abs(dis - prev.lastDis) >= MOVE_KWH ||
    Math.abs(chg - prev.lastChg) >= MOVE_KWH;
  if (shown !== prev.shown && shown >= ANCHOR_FROM_PCT) {
    // The shown charge just stepped: the real charge crossed the half
    // between the two whole numbers.
    const pct = shown < prev.shown ? shown + 0.5 : shown - 0.5;
    t = anchor(pct, shown, dis, chg, at, fromFloor);
  } else if (!moved && at - prev.movedAt >= IDLE_MS) {
    // A long stand-still: the meters miss the stand-by, so trust the
    // shown charge again.
    t = anchor(shown, shown, dis, chg, at, fromFloor);
  } else {
    t = {
      ...prev,
      shown,
      lastDis: dis,
      lastChg: chg,
      movedAt: moved ? at : prev.movedAt,
      fromFloor,
    };
  }
  const raw = t.pct - ((dis - t.dis - (chg - t.chg) * etaC) / cap) * 100;
  const est = Math.max(
    0,
    Math.min(100, shown + MAX_DRIFT_PCT, Math.max(shown - MAX_DRIFT_PCT, raw))
  );
  const socEst = r1(est);
  return { track: t, socEst, emptyFrom: fromFloor ? socEst : null };
}
