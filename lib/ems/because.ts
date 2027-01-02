import {
  chargeAfter,
  chargesOf,
  dearHours,
  givenKwh,
  inKwh,
  kindOf,
  meanBy,
  ownCharge,
  REAL_KWH,
  selfAfter,
  sells,
  spans,
  standsEmpty,
  type ReasonInput,
} from './reasons';

/**
 * 0.7.0: why the plan does what it does in a block, as one reason with its
 * numbers: the page makes one sentence of it that begins with "because"
 * (texts `settings.because`), above the longer text of `reasons.ts`.
 *
 * Only what the plan itself knows, by the same rules as that text. Null when
 * no single reason holds: a wrong one is worse than none. Of what the
 * schedule fixes it says what holds in the first quarter of the block: for the
 * block of now that is now. Pure.
 */

export type BecauseKind =
  /** Power is cheap: it pays off, also after the loss. */
  | 'cheap'
  /** Power costs nothing or less. */
  | 'free'
  /** Less in the battery than the backup reserve. */
  | 'fill'
  /** A small charge: the battery is empty for more than 12 hours. */
  | 'low'
  /** The button "Laad vannacht". */
  | 'tonight'
  /** The strategy or the weekly schedule of the user. */
  | 'schedule'
  /** The last bit up to full. */
  | 'top'
  /** Full: nothing goes in. */
  | 'full'
  /** Self-consumption: the house decides. */
  | 'house'
  /** Holding for dearer hours. */
  | 'keep'
  /** Holding: supplying pays no more now than later. */
  | 'same'
  /** Holding: supplying pays too little, and there is no later in the plan. */
  | 'little'
  /** Holding the backup reserve. */
  | 'reserve'
  /** Holding, as there is nothing to give. */
  | 'empty'
  /** Selling to the grid pays best. */
  | 'sell';

export interface Because {
  k: BecauseKind;
  /** The mean price in the block (€/kWh). */
  p?: number;
  /** The dear hours the charge is kept for (epoch ms), and their price. */
  from?: number;
  to?: number;
  later?: number;
  /**
   * 0.7.6: with `little`, dearer than `p`: what it gives now it charges again
   * in the next charge, and that costs this per kWh given, with the loss.
   */
  back?: number;
  /** The backup reserve, or the lower limit (%). */
  pct?: number;
  /** One of these prices is a guess. */
  g?: 1;
}

const Q_MS = 900_000;
const r4 = (v: number): number => Math.round(v * 10000) / 10000;

/** One per block, in the order of `blocks`. */
export function blockBecause(i: ReasonInput): Array<Because | null> {
  const sp = spans(i);
  const charges = chargesOf(i);
  const guessed = (from: number, to: number): boolean =>
    i.rows.slice(from, to).some(r => r.g === 1);

  /** The dear hours after `at` up to `end`, dearer than `p`; {} without. */
  const later = (at: number, end: number, p: number): Partial<Because> => {
    const d = dearHours(i, at, end, p);
    return d === null
      ? {}
      : {
          from: i.rows[d.from]!.t,
          to: i.rows[d.to - 1]!.t + Q_MS,
          later: r4(d.price),
          ...(guessed(d.from, d.to) ? { g: 1 as const } : {}),
        };
  };

  const charge = (k: number, from: number, to: number): Because | null => {
    const b = i.blocks[k]!;
    if (b.full === true) {
      const end = chargeAfter(i, charges, to);
      return { k: 'full', ...later(to, end, b.avgPrice) };
    }
    if (ownCharge(i, from, from + 1, true) === 'all') return { k: 'low' };
    if (ownCharge(i, from, from + 1) === 'all') return { k: 'tonight' };
    if (i.constraints?.[from]?.kind === 'charge') return { k: 'schedule' };
    let kwh = 0;
    for (let r = from; r < to; r++) kwh += inKwh(i, r);
    if (kwh < REAL_KWH) return { k: 'top' };
    const p = meanBy(i, from, to, inKwh, b.avgPrice);
    const g = guessed(from, to) ? { g: 1 as const } : {};
    if (!(p > 0)) return { k: 'free', p: r4(p), ...g };
    const all = charges.find(c => c.from <= from && to <= c.to)!;
    const end = chargeAfter(i, charges, all.to);
    let e = 0;
    let c = 0;
    for (let r = all.to; r < end; r++) {
      if (i.rows[r]!.a !== 'SELF') continue;
      const out = givenKwh(i, r);
      e += out;
      c += out * i.rows[r]!.p;
    }
    const cheap = e > 0.05 && (c / e / p) * i.rte > 1;
    const soc = all.from > 0 ? i.rows[all.from - 1]!.soc : i.soc0;
    const short = i.res !== null && soc < i.res - 0.5;
    // Up to the reserve and no further: that is what it is for.
    if (short && (!cheap || i.rows[all.to - 1]!.soc <= i.res! + 1))
      return { k: 'fill', pct: i.res! };
    if (cheap) {
      const hours = later(all.to, end, p);
      return { k: 'cheap', p: r4(p), ...g, ...hours };
    }
    // What the plan does not use any more it values at its mean price
    // (`endVal` in planner.ts): cheap is less than that, with the loss.
    const mean = i.rows.reduce((s, r) => s + r.p, 0) / i.rows.length;
    return p < 0.9 * mean * i.rte ? { k: 'cheap', p: r4(p), ...g } : null;
  };

  const hold = (k: number, from: number, to: number): Because => {
    const b = i.blocks[k]!;
    const c = i.constraints?.[from];
    if (
      c?.kind === 'strategy' &&
      (c.strategy === 'hold' || c.strategy === 'no_discharge')
    )
      return { k: 'schedule' };
    // As `atReserve` in reasons.ts; and when it begins there, also when the sun
    // fills it after that.
    const soc = from > 0 ? i.rows[from - 1]!.soc : i.soc0;
    if (i.res !== null && Math.min(b.socEnd - 2, soc) <= i.res + 1)
      return { k: 'reserve', pct: i.res };
    if (standsEmpty(i, from, to, b))
      return { k: 'empty', pct: Math.round(i.floorPct) };
    const g = guessed(from, to) ? { g: 1 as const } : {};
    const p = r4(b.avgPrice);
    const end = chargeAfter(i, charges, to);
    const next = selfAfter(i, sp, k, end);
    if (next < 0) {
      // Nothing is given before the next charge: what it gives now has to go
      // in again then. Said only when that is dearer in whole cents as well.
      const c = charges.find(x => x.from >= to && x.kwh >= REAL_KWH);
      const back =
        c && c.price > 0 && !guessed(c.from, c.to) ? c.price / i.rte : 0;
      return Math.round(back * 100) > Math.round(p * 100)
        ? { k: 'little', p, back: r4(back), ...g }
        : { k: 'little', p, ...g };
    }
    const hours = later(sp[next]![0], end, b.avgPrice);
    return hours.from === undefined
      ? { k: 'same', p, ...g }
      : { k: 'keep', p, ...g, ...hours };
  };

  return i.blocks.map((b, k) => {
    const [from, to] = sp[k]!;
    if (from >= to) return null;
    const kind = kindOf(b.a);
    if (kind === 'charge') return charge(k, from, to);
    if (kind === 'self') return { k: 'house' };
    if (kind === 'hold') return hold(k, from, to);
    if (sells(i, from, to)) return { k: 'sell' };
    return i.constraints?.[from]?.kind === 'discharge'
      ? { k: 'schedule' }
      : null;
  });
}
