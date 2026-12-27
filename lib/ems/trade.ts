import { saleStopPct } from './exec';
import type { PlannerInput } from './planner';
import type { BlockAction, Schedule } from './schedule';
import { TRADE_MIN_EUR } from './strategies';

/**
 * 0.5.0: trading with the grid as a strategy the
 * user may choose ("Handelen met het net", tab Sturing en schema, the flow
 * card "Zet de strategie"). Before, it was only worked out afterwards, in
 * the comparison of strategies (`strategies.ts`).
 *
 * In the quarters with the strategy `trade` the plan may also sell out of
 * the battery to the grid (`PlannerInput.trade`), when a kWh sold earns at
 * least the margin (`tradeMinEur`, default `TRADE_MIN_EUR` = 5 cent) more
 * than its best other use, losses included. A sale:
 *  - goes at the power of the setting "Vermogen bij handelen" (`tradeW`,
 *    default 800 W), at most the discharge power and what the battery
 *    device lets the app ask (`tradeWatts`). Owner, 17-12: "niet een
 *    vaste beperking, maar instelbaar": no longer a fixed 800 W while the
 *    battery shares a group in the fuse box; above 800 W there the page
 *    warns (`tradeView`): the breaker does not see what the battery feeds
 *    in, so the wire of the group could carry more than the breaker allows;
 *  - never goes below the backup reserve (or the lower limit, the higher):
 *    the execution stops a few minutes of selling above it (`exec.ts`,
 *    `tradeStopPct`; in Live also the minute check, review), and the
 *    plan stops its sales there too (review: else it went on showing a
 *    sale the execution did not do, for hours). A charge read that hangs
 *    holds the sale (`watchSale`, by time; `countSale`, by what was
 *    sold, every minute). A read that jitters is judged on its
 *    lowest of the last minutes (`saleStopRead`), a hold the battery does
 *    not keep is written again (`holdBroken`), and a write that ends a sale
 *    near its stop is sent again every minute (`saleEndNear`). In rare
 *    cases (a restart at that moment, a read that hangs) a sale can still
 *    end a little under the reserve (the limits in the sale tests);
 *  - is the fixed discharge `D<watt>` the weekly schedule knows, marked as a
 *    sale (`PlanRow.tr`), so the execution, the group guard and the guard
 *    treat it as they treat that discharge.
 * In Schaduw a sale is only in the plan and on paper; in Live it steers.
 *
 * Without the strategy `trade` anywhere, nothing here changes the plan or
 * the execution: the results are those of 0.4.29.
 *
 * Pure: no Homey, no clock, no I/O.
 */

/** Below this power (W) a sale is not worth a write (as the schedule's 50 W). */
export const TRADE_MIN_W = 50;

const MIN_EUR_LOW = 0.01;
const MIN_EUR_HIGH = 0.5;

const isTrade = (c: BlockAction | null | undefined): boolean =>
  c?.kind === 'strategy' && c.strategy === 'trade';

/** Whether the user chose trading in any quarter of the plan. */
export function tradeChosen(
  constraints: ReadonlyArray<BlockAction | null> | undefined
): boolean {
  return (constraints ?? []).some(isTrade);
}

/**
 * Review: whether the weekly schedule uses trading anywhere (as
 * the strategy outside the blocks, or in a block), on any day. While it
 * does, a grid reading that hangs at the export of a sale may come.
 */
export function tradeInSchedule(
  schedule: Pick<Schedule, 'base' | 'blocks'> | null | undefined
): boolean {
  if (!schedule) return false;
  return (
    schedule.base === 'trade' ||
    (schedule.blocks ?? []).some(b => isTrade(b?.action))
  );
}

const positive = (v: unknown): number | null => {
  const x = typeof v === 'string' && v.trim() !== '' ? Number(v) : v;
  return typeof x === 'number' && Number.isFinite(x) && x > 0 ? x : null;
};

/**
 * Above this power (W) a sale while the battery shares a group in
 * the fuse box gets a warning on the page (`tradeView`); before this setting it was a
 * fixed cap. A plug-in battery may feed at most 800 W into a group with
 * other users (help text `group_5`): the breaker only sees what comes from
 * the grid, not what the battery feeds in on top of the others on that
 * group.
 */
export const TRADE_SHARED_SAFE_W = 800;

/**
 * The power a sale goes at (W): the setting "Vermogen bij handelen"
 * (`tradeW`), at most the discharge power and at most what the battery
 * device lets the app ask. 0 when the setting or the discharge power is
 * unknown (no sale).
 *
 * Why also the discharge power: it stands for the battery's own
 * "On Grid Output" (its help text), and the planner and the battery model
 * count every discharge, a sale too, at most at it (`pDisKw`): a higher
 * sale could not be planned. A shared group no longer caps (see
 * `TRADE_SHARED_SAFE_W`).
 */
export function tradeWatts(
  tradeW: unknown,
  dischargeW: unknown,
  deviceMaxW: unknown
): number {
  const set = positive(tradeW);
  const dis = positive(dischargeW);
  if (set === null || dis === null) return 0;
  const dev = positive(deviceMaxW) ?? Infinity;
  return Math.round(Math.min(set, dis, dev));
}

/** What the page says about the power of a sale (tab Instellingen, Sturing). */
export interface TradeView {
  /** The setting "Vermogen bij handelen" (W). */
  setW: number;
  /** What a sale goes at (W): the setting, at most the discharge power. */
  w: number;
  /** The discharge power of the settings (W). */
  dischargeW: number;
  /** Above this, on a group the battery shares: the warning (W). */
  safeW: number;
  /** The battery shares its group (tab Sturing en schema). */
  shared: boolean;
  /** It sells more than `safeW` on a group it shares: warn, not block. */
  warn: boolean;
  /** The setting is above the discharge power: it sells with that. */
  over: boolean;
}

/**
 * The power of a sale for the page, from the plan settings and the
 * group setting. Without the battery device's limit (the page does not
 * know it): when unsure, warn rather than not.
 */
export function tradeView(
  values: { tradeW?: unknown; dischargeW?: unknown },
  shared: boolean
): TradeView {
  const setW = positive(values.tradeW) ?? 0;
  const dischargeW = positive(values.dischargeW) ?? 0;
  const w = tradeWatts(setW, dischargeW, null);
  return {
    setW,
    w,
    dischargeW,
    safeW: TRADE_SHARED_SAFE_W,
    shared,
    warn: shared && w > TRADE_SHARED_SAFE_W,
    over: dischargeW > 0 && setW > dischargeW,
  };
}

/** The setting `tradeMinEur`, or the default when missing or odd. */
export function tradeMinOf(raw: unknown): number {
  const x = typeof raw === 'string' && raw.trim() !== '' ? Number(raw) : raw;
  return typeof x === 'number' &&
    Number.isFinite(x) &&
    x >= MIN_EUR_LOW &&
    x <= MIN_EUR_HIGH
    ? x
    : TRADE_MIN_EUR;
}

export interface TradeSetup {
  /** The setting "Vermogen bij handelen" (W). */
  tradeW: unknown;
  /** The discharge power of the settings (W). */
  dischargeW: unknown;
  /** The most the battery device lets the app ask (W); null = unknown. */
  deviceMaxW: unknown;
  /** The setting `tradeMinEur` (€/kWh). */
  minEur: unknown;
  /**
   * The battery size (kWh), its lower limit and the backup reserve (%), as
   * the execution gets them: the plan then stops a sale where the
   * execution does. Without them it stops at the reserve.
   */
  capKwh?: unknown;
  minSocPct?: unknown;
  reservePct?: unknown;
}

/** The setting `reservePct`; anything odd stops every sale (100 %). */
const reserveOf = (r: unknown): number =>
  typeof r === 'number' && Number.isFinite(r) && r >= 0 && r <= 100 ? r : 100;

/**
 * The planner's `trade` for the plan that steers: only when the user chose
 * the strategy in some quarter, only there (`marked`), never below the
 * reserve (`keepReserve`), and with the battery's size and limits given
 * not below where the execution stops a sale (`stopPct`). Undefined
 * otherwise, or when nothing can be sold: then the plan is the one without
 * trading.
 */
export function tradeFor(
  constraints: ReadonlyArray<BlockAction | null> | undefined,
  setup: TradeSetup
): PlannerInput['trade'] | undefined {
  if (!tradeChosen(constraints)) return undefined;
  const w = tradeWatts(setup.tradeW, setup.dischargeW, setup.deviceMaxW);
  if (w < TRADE_MIN_W) return undefined;
  const cap = positive(setup.capKwh);
  const min = setup.minSocPct;
  const stopPct =
    cap !== null && typeof min === 'number' && Number.isFinite(min)
      ? saleStopPct(Math.max(min, reserveOf(setup.reservePct)), cap, w)
      : null;
  return {
    w,
    minEur: tradeMinOf(setup.minEur),
    marked: true,
    keepReserve: true,
    ...(stopPct !== null ? { stopPct } : {}),
  };
}

/**
 * The execution's part of a sale (`ExecConfig`): its cap (W) and the charge
 * it stops above (%). An odd reserve stops every sale (100 %).
 */
export function tradeExec(setup: {
  tradeW: unknown;
  dischargeW: unknown;
  deviceMaxW: unknown;
  reservePct: unknown;
}): { tradeMaxW: number; tradeFloorPct: number } {
  return {
    tradeMaxW: tradeWatts(setup.tradeW, setup.dischargeW, setup.deviceMaxW),
    tradeFloorPct: reserveOf(setup.reservePct),
  };
}

/**
 * Review: the longest a sale may go on (min) while the battery's charge
 * read does not go down, at least; three times what 1 % takes at the power
 * asked when that is longer (a big battery, or a charge read in whole
 * percents).
 */
export const TRADE_HANG_MIN = 15;

/**
 * What Live keeps of a sale's charge between two plan runs. Review:
 * also over a restart of the app (meta table, `SALE_WATCH_META`),
 * else a restart in a sale whose charge hangs starts the count again.
 */
export interface SaleWatch {
  /** The charge read (%). */
  soc: number;
  /** How long the battery was asked to sell while it read this (ms). */
  ms: number;
  /** When it was read (ms). */
  t: number;
}

/** Review: the meta key of the kept `SaleWatch` ('' = none). */
export const SALE_WATCH_META = 'liveSaleWatch';

/** A kept `SaleWatch`, or null for none, an old or a garbled one. */
export function readSaleWatch(
  raw: string | null | undefined
): SaleWatch | null {
  if (typeof raw !== 'string' || raw === '') return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  if (typeof v !== 'object' || v === null) return null;
  const o = v as Record<string, unknown>;
  const fin = (x: unknown): x is number =>
    typeof x === 'number' && Number.isFinite(x);
  if (!fin(o.soc) || !fin(o.ms) || !fin(o.t) || o.ms < 0) return null;
  return { soc: o.soc, ms: o.ms, t: o.t };
}

/**
 * Review: a charge that does not go down while the battery sells hangs
 * (the battery's data keep coming, its charge stays): then where a sale must
 * stop above the reserve is no longer known, and the battery would sell on
 * to its own lower limit. Says `hangs` once the battery was asked to sell
 * for `TRADE_HANG_MIN` minutes (or 3 × what 1 % takes) without the charge
 * read changing; a charge that changes starts the count again. Only for a
 * quarter that sells (`sale`); otherwise nothing is kept.
 */
export function watchSale(
  prev: SaleWatch | null,
  input: {
    nowMs: number;
    soc: number | null;
    /** The plan sells in this quarter (a row with `tr`). */
    sale: boolean;
    /** The battery was asked to sell since the last run. */
    selling: boolean;
    /** The power of the sale (W). */
    w: number;
    capKwh: number;
  }
): { watch: SaleWatch | null; hangs: boolean } {
  const soc = input.soc;
  if (!input.sale || soc === null || !Number.isFinite(soc)) {
    return { watch: null, hangs: false };
  }
  const same = prev !== null && prev.soc === soc && input.nowMs >= prev.t;
  const watch: SaleWatch = {
    soc,
    ms: same ? prev.ms + (input.selling ? input.nowMs - prev.t : 0) : 0,
    t: input.nowMs,
  };
  const pctMin =
    input.w > 0 && input.capKwh > 0
      ? (((input.capKwh / 100) * 60) / (input.w / 1000)) * 3
      : 0;
  const limitMs =
    Math.max(TRADE_HANG_MIN, Number.isFinite(pctMin) ? pctMin : 0) * 60_000;
  return { watch, hangs: watch.ms >= limitMs };
}

/**
 * Review: a charge read that hangs, judged by energy, not only
 * by time. A sale stops some 1 % + 8 minutes of selling above the reserve
 * (`saleStopPct`), but `watchSale` waits 15 minutes or 3 × what 1 % takes,
 * at the plan runs: a read that hung just above the stop let the battery
 * sell below the reserve (7.2 kWh at 300 W to 29.4 %, 2.4 kWh at 2 400 W to
 * 20.5 %). Now Live also counts what the battery sold since the read last
 * changed (`countSale`), every minute, and holds once that is more than the
 * read would surely have shown: `SALE_FROZEN_PCT` of the battery plus
 * `SALE_FROZEN_MIN` of selling (a read that comes up to a minute late).
 *
 * Why 1.5 % (review; the builder had 1.25 %): a real battery (7.2 kWh,
 * December 2026, recorded per minute) does not step its read evenly: of
 * its 1 % steps down between 27 and 100 % (1 % is 72 Wh), half took less
 * than 59 Wh of its own output and 13 of 342 took 85–103 Wh at 270–600 W,
 * the most 103 Wh at some 325 W (1.43 %); 1.25 % + a minute at 325 W is
 * 95 Wh, so a sale at such a power would have been held with a read that
 * moves. 1.5 % + a minute leaves room for every step seen (also with the
 * minute the samples may be off). The price: with a read that hangs just
 * above a stop that falls just under a whole percent (7.2 kWh at 529 W)
 * and a lost write or a read 2 minutes late, the battery stays above the
 * reserve (30 %: lowest 30.04 % in the scans; 1.25 %: 30.35 %); with a
 * restart in those minutes a little under it (the limits in
 * `sale-frozen.test.ts`). Under some 27 %
 * the same battery once stepped much slower (126–322 Wh a step): with a
 * reserve that low a sale may be held there a little early (safe side).
 */
export const SALE_FROZEN_PCT = 1.5;
/** Minutes of selling on top of `SALE_FROZEN_PCT` (a late read). */
export const SALE_FROZEN_MIN = 1;

/**
 * What Live counts of a sale while the battery's charge read stays
 * the same (kept with `SaleWatch`, also over a restart).
 */
export interface SaleCount {
  /** The charge read (%) the count belongs to. */
  soc: number;
  /** What the battery sold since that read began (Wh). */
  wh: number;
  /** Counted up to (ms). */
  t: number;
  /** The count passed its limit: hold until the read changes. */
  hold?: 1;
}

/**
 * The energy (Wh) a sale at `w` W may sell without its charge read
 * changing; above it the read hangs. Infinite for an unknown battery size.
 */
export function frozenLimitWh(capKwh: number, w: number): number {
  if (!(Number.isFinite(capKwh) && capKwh > 0)) return Infinity;
  const ww = Number.isFinite(w) && w > 0 ? w : 0;
  return capKwh * 10 * SALE_FROZEN_PCT + (ww * SALE_FROZEN_MIN) / 60;
}

/**
 * What the battery sells now (W), to count: what Live asked of it
 * (`askedW`, W of selling), at most what its own AC meter (the socket) shows
 * it delivers, its own use added back (the socket sees the sale less what
 * the battery itself uses, as `exec.ts` reckons). Without a socket reading:
 * at most what the battery confirmed (`tileW`; a write without an answer
 * may not have arrived). Review: less the DC solar going into the
 * battery (`pvW`): that part of the sale does not come out of the cells, so
 * the charge read goes down slower (unknown: nothing taken off).
 */
export function soldWatts(p: {
  askedW: number;
  socketW: number | null | undefined;
  ownW: number;
  tileW: number;
  pvW?: number | null;
}): number {
  const asked = Number.isFinite(p.askedW) ? Math.max(0, p.askedW) : 0;
  if (asked === 0) return 0;
  const sock = p.socketW;
  const pv =
    typeof p.pvW === 'number' && Number.isFinite(p.pvW)
      ? Math.max(0, p.pvW)
      : 0;
  if (typeof sock === 'number' && Number.isFinite(sock)) {
    const own = Number.isFinite(p.ownW) ? Math.max(0, p.ownW) : 0;
    return Math.max(0, Math.min(asked, Math.max(0, own - sock)) - pv);
  }
  return Math.max(
    0,
    Math.min(asked, Number.isFinite(p.tileW) ? Math.max(0, p.tileW) : 0) - pv
  );
}

/**
 * One look at a sale's charge read (a plan run or a minute check).
 * A read that stayed the same, or that is unknown now (no change seen),
 * counts on what was sold since the last look (`soldW`), also in a quarter
 * that does not sell: a read that hangs while the plan pauses its sales
 * stays judged. A read that changed starts a new count (in a sale; outside
 * one there is nothing to count). When it went down by d whole percents and
 * more was sold since the last look than d % of the battery, the rest was
 * surely sold at the new read already (a look that came late, as after a
 * restart): the new count starts with it. `hangs` only in a sale (`sale`),
 * once the count passed `frozenLimitWh` for the sale's power (`w`); it then
 * stays (`hold`) until the read changes.
 */
export function countSale(
  prev: SaleCount | null,
  input: {
    nowMs: number;
    soc: number | null | undefined;
    sale: boolean;
    soldW: number;
    w: number;
    capKwh: number;
  }
): { count: SaleCount | null; hangs: boolean } {
  const soc = input.soc;
  const known = typeof soc === 'number' && Number.isFinite(soc);
  const back = prev !== null && input.nowMs < prev.t;
  const add =
    prev !== null && !back && Number.isFinite(input.soldW) && input.soldW > 0
      ? (input.soldW * (input.nowMs - prev.t)) / 3_600_000
      : 0;
  const changed = prev === null || back || (known && soc !== prev.soc);
  if (changed && !(input.sale && known)) return { count: null, hangs: false };
  // Down by d whole percents: each took at most 1 % of the battery sold
  // (less after the losses), so what was sold since the last look beyond
  // d % went at the new read (whatever the battery rounds to).
  const cap =
    Number.isFinite(input.capKwh) && input.capKwh > 0 ? input.capKwh : 0;
  const steps = changed && prev !== null && known ? prev.soc - soc! : 0;
  const wh = changed
    ? steps > 0 && cap > 0
      ? Math.max(0, add - steps * cap * 10)
      : 0
    : prev!.wh + add;
  const rounded = Math.round(wh * 100) / 100;
  const hold =
    (!changed && prev!.hold === 1) ||
    (input.sale && rounded >= frozenLimitWh(input.capKwh, input.w));
  return {
    count: {
      soc: changed ? soc! : prev!.soc,
      wh: rounded,
      t: input.nowMs,
      ...(hold ? { hold: 1 } : {}),
    },
    hangs: input.sale && hold,
  };
}

/**
 * Open point of review: a charge read that jitters by ± 1 %
 * (not hung) took a sale under the reserve (review: 2.4 kWh at 100 W
 * 26.6 %; in the scan of `sale-jitter.test.ts` down to 9 %, the battery's
 * own lower limit). How:
 *  1. the stop judged one read: one low read stopped the sale (early, the
 *     real charge was still above the stop), the next high one (a new
 *     quarter, or a plan run in the same quarter) started it again, and so
 *     on: every start and stop is a write, and the real charge went down as
 *     long as some read came above the stop;
 *  2. a sale write the battery did not confirm in time can still be done
 *     after the hold that followed it (simulated: two minutes late). The
 *     tile then shows the hold, so Live believes it holds while the battery
 *     sells on, unseen: the guard does not see a socket that is off by less
 *     than 150 W, and without a socket reading nothing at all.
 * Now (only while a sale is on, so nothing changes without trading):
 *  1. the stop of a sale is judged on the lowest read of the last
 *     `SALE_LOW_MIN` minutes (`keepReads`, `saleStopRead`; read every minute
 *     while a sale goes on or is held, kept over a restart). A read that
 *     only goes down gives the same stop as before; a jittering one stops
 *     at its first low read and does not start again on a high one (some
 *     80 % fewer sale writes). Not with DC solar into the battery: then the
 *     charge may really rise while it holds;
 *  2. a hold the battery does not keep is written again (`holdBroken`):
 *     seen on the socket (the battery delivers), or, without a socket
 *     reading, for `SALE_LATE_MIN` minutes after a sale write the battery
 *     did not confirm;
 *  3. a write that ends a sale near its stop (the plan sells no more) and
 *     that the battery did not confirm is sent again every minute, not at
 *     the next plan run (`saleEndNear`; it mattered after a restart).
 */
export const SALE_LOW_MIN = 10;

/** One charge read of a sale (time in ms, charge in %). */
export interface SaleRead {
  t: number;
  soc: number;
}

/** At most this many reads are kept (one a minute, some to spare). */
const READS_MAX = 2 * SALE_LOW_MIN;

/**
 * The reads of a sale of the last `SALE_LOW_MIN` minutes, with the
 * read now (an unknown read is left out; one from the future, a clock that
 * went back, is dropped).
 */
export function keepReads(
  prev: readonly SaleRead[] | null | undefined,
  nowMs: number,
  soc: number | null | undefined
): SaleRead[] {
  const from = nowMs - SALE_LOW_MIN * 60_000;
  const kept = (prev ?? []).filter(r => r.t > from && r.t <= nowMs);
  if (typeof soc === 'number' && Number.isFinite(soc)) {
    kept.push({ t: nowMs, soc });
  }
  return kept.slice(-READS_MAX);
}

/** The lowest of the reads (%), null without any. */
export function lowestRead(
  reads: readonly SaleRead[] | null | undefined
): number | null {
  if (!reads || reads.length === 0) return null;
  return reads.reduce((m, r) => Math.min(m, r.soc), Infinity);
}

/**
 * The read (%) the stop of a sale is judged on: the lowest of the
 * last `SALE_LOW_MIN` minutes (`reads`, with the read now `soc`), since the
 * charge of a battery that sells or holds can only go down: a higher read
 * is noise. With DC solar into the battery (`pvW` at least `TRADE_MIN_W`)
 * the charge may really rise while it holds: then the read now, as before
 * (a clean read that rises gives the same writes as before). Null when the
 * read now is unknown.
 */
export function saleStopRead(
  reads: readonly SaleRead[] | null | undefined,
  soc: number | null | undefined,
  pvW: number | null | undefined
): number | null {
  if (typeof soc !== 'number' || !Number.isFinite(soc)) return null;
  if (typeof pvW === 'number' && Number.isFinite(pvW) && pvW >= TRADE_MIN_W) {
    return soc;
  }
  return Math.min(soc, lowestRead(reads) ?? soc);
}

/**
 * Minutes after a sale write the battery did not confirm in which
 * it may still do it (a late write): without a socket reading that shows
 * it, a hold is written again every minute this long.
 */
export const SALE_LATE_MIN = 3;
/** The socket says the battery sells from this (W) at most. */
const HOLD_BROKEN_MAX_W = 150;

/**
 * Live holds a sale (0 W, and the tile shows that), but does the
 * battery? With a socket reading that moves: no, when it shows the battery
 * delivering (its own use `ownW` less the socket, as `soldWatts`) at least
 * half the sale's power (`saleW`), at least `TRADE_MIN_W` and at most 150 W
 * (the guard's margin). Without one (none, or exactly the same as at the
 * last look, `prevSocketW`: it may hang at the sale's value, as a grid
 * meter can, review; that would write every minute): maybe not,
 * within `SALE_LATE_MIN` minutes of a sale write the battery did not
 * confirm (`unsureSaleMs`).
 */
export function holdBroken(p: {
  nowMs: number;
  socketW: number | null | undefined;
  prevSocketW?: number | null;
  ownW: number;
  saleW: number;
  unsureSaleMs: number | null;
}): boolean {
  const sock = p.socketW;
  if (
    typeof sock === 'number' &&
    Number.isFinite(sock) &&
    sock !== p.prevSocketW
  ) {
    const own = Number.isFinite(p.ownW) ? Math.max(0, p.ownW) : 0;
    const sale = Number.isFinite(p.saleW) ? Math.max(0, p.saleW) : 0;
    const limit = Math.max(TRADE_MIN_W, Math.min(HOLD_BROKEN_MAX_W, sale / 2));
    return own - sock >= limit;
  }
  const u = p.unsureSaleMs;
  return (
    u !== null &&
    Number.isFinite(u) &&
    p.nowMs >= u &&
    p.nowMs - u <= SALE_LATE_MIN * 60_000
  );
}

/** Minutes to the next plan run (`saleEndNear`). */
export const SALE_END_MIN = 5;

/**
 * A sale the plan ends now with a write the battery did not
 * confirm: does it matter before the next plan run sends it again? Only
 * near the stop (`stopPct`): the charge read (`read`, the lowest of the last
 * minutes) at or below the stop plus `SALE_END_MIN` minutes of selling at
 * `w` (W) on `capKwh`. Then the minute check sends it again (else, after a
 * restart, 2.4 kWh at 2 400 W went to 27.5 %); further up it is sent again
 * at the next plan run, as before. An unknown read counts as near.
 */
export function saleEndNear(
  read: number | null,
  stopPct: number,
  capKwh: number,
  w: number
): boolean {
  if (read === null || !Number.isFinite(read)) return true;
  const pctMin =
    Number.isFinite(capKwh) && capKwh > 0 && Number.isFinite(w) && w > 0
      ? (w / 1000 / 60 / capKwh) * 100
      : 0;
  return read <= stopPct + SALE_END_MIN * pctMin;
}

/** The kept reads (field `l` beside the `SaleWatch`), or null. */
export function readSaleReads(
  raw: string | null | undefined
): SaleRead[] | null {
  if (typeof raw !== 'string' || raw === '') return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  const l =
    typeof v === 'object' && v !== null
      ? (v as Record<string, unknown>).l
      : null;
  if (!Array.isArray(l)) return null;
  const out: SaleRead[] = [];
  for (const x of l.slice(-READS_MAX)) {
    if (
      Array.isArray(x) &&
      typeof x[0] === 'number' &&
      Number.isFinite(x[0]) &&
      typeof x[1] === 'number' &&
      Number.isFinite(x[1])
    ) {
      out.push({ t: x[0], soc: x[1] });
    }
  }
  return out;
}

/** The kept `SaleCount` (field `e` beside the `SaleWatch`), or null. */
export function readSaleCount(
  raw: string | null | undefined
): SaleCount | null {
  if (typeof raw !== 'string' || raw === '') return null;
  let v: unknown;
  try {
    v = JSON.parse(raw);
  } catch {
    return null;
  }
  const e =
    typeof v === 'object' && v !== null
      ? (v as Record<string, unknown>).e
      : null;
  if (typeof e !== 'object' || e === null) return null;
  const o = e as Record<string, unknown>;
  const fin = (x: unknown): x is number =>
    typeof x === 'number' && Number.isFinite(x);
  if (!fin(o.soc) || !fin(o.wh) || !fin(o.t) || o.wh < 0) return null;
  return {
    soc: o.soc,
    wh: o.wh,
    t: o.t,
    ...(o.hold === 1 ? { hold: 1 as const } : {}),
  };
}

/**
 * What is kept in the meta table (`SALE_WATCH_META`): the
 * `SaleWatch` as before (an older version reads it the same), the
 * `SaleCount` beside it as `e`: the reads of the sale as `l`
 * (`[ms, %]` pairs, also over a restart); '' = none.
 */
export function keptSaleWatch(
  watch: SaleWatch | null,
  count: SaleCount | null,
  reads: readonly SaleRead[] | null = null
): string {
  const l = reads !== null && reads.length > 0 ? reads : null;
  if (watch === null && count === null && l === null) return '';
  return JSON.stringify({
    ...(watch ?? {}),
    ...(count ? { e: count } : {}),
    ...(l ? { l: l.map(r => [r.t, r.soc]) } : {}),
  });
}
