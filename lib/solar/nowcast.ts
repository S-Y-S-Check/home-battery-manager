import { verdict, type ErrorPair, type Verdict } from './verdict';

/**
 * 0.4.27: steering the coming hours with the last
 * one. When the panels gave half of what was expected over the last hour,
 * the next hours will probably disappoint too. The ratio fades out over
 * three hours.
 *
 * The app did not keep its forecast during the day before 0.4.27, so there
 * is nothing to look back on yet: once an hour it now keeps a row
 * (context `ems:solar` / `live`) with what it expected for the last hour
 * and the next three. Only after 10 days with such rows, and only when the
 * steering made those three hours better, is it used (`verdict.ts`).
 * Judging it on the forecast of the day before instead would flatter it.
 */

export const SOLAR_SOURCE = 'ems:solar';
export const LIVE_KEY = 'live';

/** Quarters looked back: one hour. */
export const NOW_WINDOW_Q = 4;
/** Quarters steered: three hours ahead, then nothing. */
export const NOW_LAST_Q = 12;
const TAU_Q = 8; // fades with two hours
const LO = 0.3;
const HI = 1.5;
/** Less expected sun in the last hour (Wh per kWp) says nothing. */
export const NOW_MIN_WH_PER_KWP = 10;

/**
 * Measured ÷ expected over the last completed quarters (W, oldest first),
 * pulled towards 1 when little sun was expected; null = do not steer.
 */
export function nowRatio(
  expectedW: readonly number[],
  measuredW: ReadonlyArray<number | null>,
  kwp: number
): number | null {
  if (
    expectedW.length < NOW_WINDOW_Q ||
    measuredW.length !== expectedW.length ||
    measuredW.some(x => x === null)
  ) {
    return null;
  }
  const e = expectedW.reduce((s, x) => s + x / 4, 0);
  const m = measuredW.reduce<number>((s, x) => s + (x ?? 0) / 4, 0);
  const k = NOW_MIN_WH_PER_KWP * kwp;
  if (e < k) return null;
  return Math.min(HI, Math.max(LO, (m + k) / (e + k)));
}

/** Factor for quarter k from now (0 = the current one). */
export function nowFactor(ratio: number | null, k: number): number {
  if (ratio === null || k < 0 || k >= NOW_LAST_Q) return 1;
  return 1 + (ratio - 1) * Math.exp(-k / TAU_Q);
}

/** What the app expected at a moment (W, the planes with a meter). */
export interface LiveRow {
  /** Start of the first quarter (epoch s): an hour before the moment. */
  from: number;
  /** The last hour (4 quarters), then the next three hours (12). */
  e: number[];
}

export function parseLiveRow(value: string | null): LiveRow | null {
  try {
    const v = JSON.parse(value ?? '') as { from?: unknown; e?: unknown };
    return typeof v.from === 'number' &&
      Array.isArray(v.e) &&
      v.e.length === NOW_WINDOW_Q + NOW_LAST_Q &&
      v.e.every(x => typeof x === 'number')
      ? { from: v.from, e: v.e as number[] }
      : null;
  } catch {
    return null; // a damaged row says nothing
  }
}

/** Error over the three hours after a row (kWh), without and with steering. */
function rowError(
  row: LiveRow,
  measuredAt: (tS: number) => number | null,
  kwp: number
): ErrorPair | null {
  const m = row.e.map((_, i) => measuredAt(row.from + i * 900));
  const ratio = nowRatio(
    row.e.slice(0, NOW_WINDOW_Q),
    m.slice(0, NOW_WINDOW_Q),
    kwp
  );
  if (ratio === null) return null;
  const out: ErrorPair = { before: 0, after: 0 };
  let known = 0;
  for (let k = 0; k < NOW_LAST_Q; k++) {
    const x = m[NOW_WINDOW_Q + k];
    if (x === null || x === undefined) continue;
    known++;
    const e = row.e[NOW_WINDOW_Q + k]!;
    out.before += Math.abs(e - x) / 4000;
    out.after += Math.abs(e * nowFactor(ratio, k) - x) / 4000;
  }
  return known * 2 >= NOW_LAST_Q ? out : null;
}

/** Mean error per kept moment of one day, or null when nothing counts. */
export function nowcastDay(
  rows: readonly LiveRow[],
  measuredAt: (tS: number) => number | null,
  kwp: number
): ErrorPair | null {
  const errors = rows
    .map(r => rowError(r, measuredAt, kwp))
    .filter((x): x is ErrorPair => x !== null);
  if (errors.length === 0) return null;
  return {
    before: errors.reduce((s, x) => s + x.before, 0) / errors.length,
    after: errors.reduce((s, x) => s + x.after, 0) / errors.length,
  };
}

/** Used or not, over the days that were kept. */
export function nowcastVerdict(
  days: ReadonlyArray<ErrorPair | null>,
  wasUsed: boolean
): Verdict {
  return verdict(
    days.filter((x): x is ErrorPair => x !== null),
    wasUsed
  );
}
