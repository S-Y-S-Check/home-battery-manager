/**
 * 0.5.4 (idee 7): one row per day with dots on a euro axis instead of
 * the wide table on tab Prijzen en kosten (6 columns ran over at 380 px),
 * and a dumbbell per day in the card "Wie stuurde de accu?". This is the
 * geometry only: one scale over all the days, where each amount lands in
 * a row, and where its small label can stand without running into a dot,
 * the line "zonder accu", the line to a dot or another label. A label that
 * fits nowhere is left out (the amount is in "Alle cijfers" and in the
 * row's aria-label).
 *
 * The settings page has the same three functions in its own script
 * (`dotScale`, `dotX`, `dotRowLayout`; plain ES5, no build step):
 * test/settings/page-dot-rows.test.ts sets them beside these. Pure: no
 * Homey, no DOM.
 */

/** The steps between the numbers under the axis, in euros. */
export const DOT_STEPS: readonly number[] = [
  0.05, 0.1, 0.2, 0.25, 0.5, 1, 2, 2.5, 5, 10, 20, 25, 50, 100,
];
/** The axis spans at least this much (€): a few cents do not fill a row. */
export const DOT_MIN_SPAN = 0.2;
/** At most this many numbers under the axis. */
export const DOT_MAX_TICKS = 4;
/** Estimated width of one character of a label (px at font size 10). */
export const DOT_CHAR_W = 6;

export interface DotScale {
  /** The amounts at the left and the right end of the axis (€). */
  lo: number;
  hi: number;
  /** The numbers under the axis, multiples of one step of DOT_STEPS. */
  ticks: number[];
}

const finite = (v: unknown): v is number =>
  typeof v === 'number' && isFinite(v);

/**
 * The axis over every amount of every row (non-numbers are skipped):
 * from the lowest to the highest, at least DOT_MIN_SPAN wide around the
 * middle, with 2 to DOT_MAX_TICKS round numbers. Null without an amount.
 */
export function dotScale(values: readonly unknown[]): DotScale | null {
  let lo = Infinity;
  let hi = -Infinity;
  for (const v of values) {
    if (!finite(v)) continue;
    if (v < lo) lo = v;
    if (v > hi) hi = v;
  }
  if (lo > hi) return null;
  if (hi - lo < DOT_MIN_SPAN) {
    const mid = (lo + hi) / 2;
    lo = mid - DOT_MIN_SPAN / 2;
    hi = mid + DOT_MIN_SPAN / 2;
  }
  let step = DOT_STEPS[DOT_STEPS.length - 1]!;
  for (const s of DOT_STEPS) {
    const n = Math.floor(hi / s + 1e-9) - Math.ceil(lo / s - 1e-9) + 1;
    if (n <= DOT_MAX_TICKS) {
      step = s;
      break;
    }
  }
  const ticks: number[] = [];
  for (let k = Math.ceil(lo / step - 1e-9); k * step <= hi + 1e-9; k++) {
    ticks.push(Math.round(k * step * 1e4) / 1e4);
  }
  return { lo, hi, ticks };
}

/** Where an amount lands (px, 0.1 px), `pad` in from both ends. */
export function dotX(
  scale: { lo: number; hi: number },
  width: number,
  pad: number,
  v: number
): number {
  const span = scale.hi - scale.lo > 0 ? scale.hi - scale.lo : 1;
  return (
    Math.round((pad + ((v - scale.lo) / span) * (width - 2 * pad)) * 10) / 10
  );
}

export interface DotMarkIn {
  key: string;
  /** The amount; a non-number is not drawn. */
  v: unknown;
  /** Index into `lanes`: the height it stands at. */
  lane: number;
  /** Radius of the drawing (px). */
  r: number;
  /** A short label beside it ("3,16"); none = no label. */
  label?: string | null;
  /** A line from "zonder accu" to it (the difference); no label crosses it. */
  join?: boolean;
}

export interface DotRowIn {
  scale: { lo: number; hi: number };
  width: number;
  pad: number;
  /** The heights (px) a dot or label can stand at, top to bottom. */
  lanes: readonly number[];
  /** The line "zonder accu" over the whole height, and its label. */
  line: { v: unknown; label?: string | null };
  /** The dots, the first one the main one. */
  marks: readonly DotMarkIn[];
  charW?: number;
}

export interface DotLabel {
  key: string;
  text: string;
  /** The end the text hangs from (`anchor`) and the lane's height. */
  x: number;
  y: number;
  anchor: 'start' | 'end';
}

export interface DotRow {
  lineX: number | null;
  marks: Array<{ key: string; x: number; y: number }>;
  labels: DotLabel[];
}

/**
 * One row: where the line and the dots stand, and their labels. A dot's
 * label goes on the side away from the line (never across it), or the
 * other side when there is no room, or else just above or under the dot
 * in the nearest lane with room. The line's label goes in a lane
 * without a dot if there is one, on the side away from the main dot.
 * Nothing overlaps, nothing sticks out of [0, width].
 */
export function dotRowLayout(o: DotRowIn): DotRow {
  const cw = o.charW ?? DOT_CHAR_W;
  const busy: Array<Array<[number, number]>> = o.lanes.map(() => []);
  const lineX = finite(o.line.v)
    ? dotX(o.scale, o.width, o.pad, o.line.v)
    : null;
  if (lineX !== null) {
    for (const b of busy) b.push([lineX - 2, lineX + 2]);
  }
  const marks: DotRow['marks'] = [];
  const todo: Array<{ m: DotMarkIn; x: number }> = [];
  for (const m of o.marks) {
    const y = o.lanes[m.lane];
    if (!finite(m.v) || y === undefined) continue;
    const x = dotX(o.scale, o.width, o.pad, m.v);
    marks.push({ key: m.key, x, y });
    busy[m.lane]!.push([x - m.r - 1, x + m.r + 1]);
    if (m.join && lineX !== null) {
      busy[m.lane]!.push([Math.min(lineX, x), Math.max(lineX, x)]);
    }
    todo.push({ m, x });
  }
  const labels: DotLabel[] = [];
  // Room for [a, b] in a lane: inside the row, clear of all that is there.
  const put = (
    key: string,
    text: string,
    lane: number,
    a: number,
    side: number
  ): boolean => {
    const w = text.length * cw;
    const from = side > 0 ? a : a - w;
    const to = from + w;
    if (from < 0 || to > o.width) return false;
    for (const [c, d] of busy[lane]!) {
      if (to > c && from < d) return false;
    }
    busy[lane]!.push([from - 2, to + 2]);
    labels.push({
      key,
      text,
      x: Math.round((side > 0 ? from : to) * 10) / 10,
      y: o.lanes[lane]!,
      anchor: side > 0 ? 'start' : 'end',
    });
    return true;
  };
  for (const { m, x } of todo) {
    if (!m.label) continue;
    const away = lineX === null || x >= lineX ? 1 : -1;
    let done = false;
    for (const side of [away, -away]) {
      const a = side > 0 ? x + m.r + 3 : x - m.r - 3;
      done = put(m.key, m.label, m.lane, a, side);
      if (done) break;
    }
    if (done) continue;
    // No room beside it (an end of the row, the line to it): just above
    // or under it, the nearest lane first, ending or starting at its edge.
    const near = o.lanes
      .map((_, i) => i)
      .filter(i => i !== m.lane)
      .sort((p, q) => Math.abs(p - m.lane) - Math.abs(q - m.lane) || p - q);
    for (const lane of near) {
      if (
        put(m.key, m.label, lane, x + m.r, -1) ||
        put(m.key, m.label, lane, x - m.r, 1)
      ) {
        break;
      }
    }
  }
  if (lineX !== null && o.line.label) {
    const main = todo[0];
    const away = main && main.x > lineX ? -1 : 1;
    const used = new Set(todo.map(t => t.m.lane));
    const order = o.lanes
      .map((_, i) => i)
      .sort((p, q) => Number(used.has(p)) - Number(used.has(q)) || p - q);
    let done = false;
    for (const lane of order) {
      for (const side of [away, -away]) {
        const a = side > 0 ? lineX + 4 : lineX - 4;
        if (put('none', o.line.label, lane, a, side)) {
          done = true;
          break;
        }
      }
      if (done) break;
    }
  }
  return { lineX, marks, labels };
}
