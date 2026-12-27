/**
 * 0.7.2: work in small parts. Making, checking and putting together a back-up
 * is seconds of pure work, in an app that may be steering a battery meanwhile.
 * So after every WORK_MS it stops for `breathe`: a rest in the running app
 * (`service.ts`), nothing at the start of the app. The clock decides, never a
 * fixed number of rows: a Homey may be ten times slower than a laptop.
 *
 * What the parts leave behind is collected every SWEEP_MS of work, with what
 * Homey gives an app for that (`globalThis.gc`): measured on the database of a
 * month, the app then stays some 9 MB lower.
 */

/** So long at work at a time (ms). */
export const WORK_MS = 25;
/** And about so long for one question to the database (ms). */
const PART_MS = 10;
export const SWEEP_MS = 250;

/** A part of a file (bytes); one buffer of it is used again and again. */
export const PART_BYTES = 65_536;

export class Pace {
  private since = performance.now();
  private worked = 0;

  constructor(private readonly breathe: () => Promise<void>) {}

  /** Between two parts: rests when there was work for long enough. */
  async step(): Promise<void> {
    const took = performance.now() - this.since;
    if (took < WORK_MS) return;
    this.worked += took;
    if (this.worked >= SWEEP_MS) {
      this.worked = 0;
      (globalThis as { gc?: () => void }).gc?.();
    }
    await this.breathe();
    this.since = performance.now();
  }
}

/** A range, and how big a part of it may be: the first one, the least, the most. */
export interface Parts {
  from: number;
  to: number;
  first: number;
  least: number;
  most: number;
}

/**
 * Goes from `from` to `to` in parts that take about PART_MS each: the size of
 * the next one follows from how long the last one took. After an empty stretch
 * the next part may be full, hence `most`.
 */
export async function inParts(
  pace: Pace,
  { from, to, first, least, most }: Parts,
  part: (from: number, to: number) => void
): Promise<void> {
  let size = first;
  for (let at = from; at < to;) {
    const end = Math.min(to, at + size);
    const t = performance.now();
    part(at, end);
    const took = Math.max(0.1, performance.now() - t);
    at = end;
    const next = Math.floor((size * PART_MS) / took / least) * least;
    size = Math.max(least, Math.min(next, size * 4, most));
    await pace.step();
  }
}
