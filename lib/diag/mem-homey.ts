import { describeError } from '../logger';
import { describeShape, parseEntries } from '../recorder/backfill';

/**
 * 0.6.3: the memory of this app as Homey itself measures it, for tab
 * Systeem. The app cannot read its own total (process.memoryUsage() fails
 * on Homey Self-Hosted), but Homey keeps it in Insights, one log per app:
 *
 *   GET /api/manager/insights/log/homey:manager:apps/
 *       homey:manager:apps:<app id>-mem/entry?resolution=…
 *
 * That path is on the read-only list of `webapi/homey-web-api.ts` already.
 * `last24Hours` gives blocks of 5 minutes (the use now), `last7Days` blocks
 * of an hour (the line).
 *
 * ❓ Not documented and not yet seen on a real Homey: the form of the
 * answer, MB or bytes, and whether every Homey keeps this log. So: what is
 * not understood is left out, and without anything left there is no answer
 * and the page looks as it did.
 */

export const MEM_HOMEY_URI = 'homey:manager:apps';
export const memHomeyId = (appId: string): string =>
  `${MEM_HOMEY_URI}:${appId}-mem`;

/** [start of the block (epoch s), MB] */
export type MemHomeyPoint = [number, number];

export interface MemHomey {
  /** The last block, null when there is none of the last half hour. */
  nowMb: number | null;
  nowAtS: number | null;
  /** Length of that block, minutes. */
  nowMin: number;
  /** The last 7 days; block length in `stepS` (null: one point or none). */
  fromS: number;
  toS: number;
  stepS: number | null;
  points: MemHomeyPoint[];
}

const WEEK_S = 7 * 86_400;
const NOW_MAX_AGE_S = 1_800;
const AHEAD_S = 600;
// Above this it cannot be MB, so it is bytes.
const BYTES_FROM = 10_000;
// Node alone takes more than this: a restart (0) or a unit not known.
const MIN_MB = 5;

function toMb(value: number): number | null {
  const mb = value > BYTES_FROM ? value / 1_048_576 : value;
  return mb >= MIN_MB && mb <= BYTES_FROM ? Math.round(mb * 10) / 10 : null;
}

function read(
  raw: unknown,
  fromS: number,
  nowS: number
): { points: MemHomeyPoint[]; stepS: number | null } {
  const parsed = parseEntries(raw);
  const points: MemHomeyPoint[] = [];
  for (const { ts, value } of parsed.blocks) {
    const mb = toMb(value);
    if (mb === null || ts < fromS || ts > nowS + AHEAD_S) continue;
    points.push([ts, mb]);
  }
  points.sort((a, b) => a[0] - b[0]);
  return { points, stepS: parsed.res };
}

/** Both answers in one, or null when neither says anything. Pure. */
export function parseMemHomey(
  day: unknown,
  week: unknown,
  nowS: number
): MemHomey | null {
  const toS = Math.floor(nowS);
  const fromS = toS - WEEK_S;
  const short = read(day, toS - NOW_MAX_AGE_S, toS);
  const long = read(week, fromS, toS);
  const last = short.points[short.points.length - 1];
  if (last === undefined && long.points.length === 0) return null;
  return {
    nowMb: last?.[1] ?? null,
    nowAtS: last?.[0] ?? null,
    nowMin: Math.max(1, Math.round((short.stepS ?? 300) / 60)),
    fromS,
    toS,
    stepS: long.stepS,
    points: long.points,
  };
}

/** How long an answer is kept, and the rest after nothing usable. */
export const MEM_HOMEY_KEEP_MS = 5 * 60_000;
export const MEM_HOMEY_REST_MS = 10 * 60_000;
/** The page waits at most this long; a later answer is for its next ask. */
export const MEM_HOMEY_WAIT_MS = 1_500;

export interface HomeyMemoryDeps {
  /** The log's entries at one resolution (read-only). */
  read: (resolution: string) => Promise<unknown>;
  now: () => number;
  log: (text: string) => void;
}

/**
 * Asks Homey only when the page asks: at most two requests per 5 minutes,
 * one at a time, and 10 minutes rest after an answer without use. Never
 * throws; why it does not work goes to the log once per start of the app.
 */
export class HomeyMemory {
  private value: MemHomey | null = null;
  private at: number | null = null;
  private busy: Promise<void> | null = null;
  private told = false;

  constructor(private readonly deps: HomeyMemoryDeps) {}

  async get(waitMs: number = MEM_HOMEY_WAIT_MS): Promise<MemHomey | null> {
    const age = this.age();
    const keep = this.value === null ? MEM_HOMEY_REST_MS : MEM_HOMEY_KEEP_MS;
    if (age !== null && age >= 0 && age < keep) return this.value;
    this.busy ??= this.refresh().finally(() => {
      this.busy = null;
    });
    let timer: NodeJS.Timeout | undefined;
    const late = new Promise<void>(resolve => {
      timer = setTimeout(resolve, waitMs);
    });
    await Promise.race([this.busy, late]);
    clearTimeout(timer);
    // Homey is slow: what was read shortly before, never something old.
    const now = this.age();
    return now !== null && now >= 0 && now < 2 * MEM_HOMEY_KEEP_MS
      ? this.value
      : null;
  }

  private age(): number | null {
    return this.at === null ? null : this.deps.now() - this.at;
  }

  private async refresh(): Promise<void> {
    const day = await this.ask('last24Hours');
    const week = await this.ask('last7Days');
    const now = this.deps.now();
    try {
      this.value = parseMemHomey(day.raw, week.raw, now / 1000);
    } catch {
      this.value = null;
    }
    this.at = now;
    if (this.value !== null || this.told) return;
    this.told = true;
    // Field names only (describeShape), never values.
    this.deps.log(
      `memory according to Homey not shown: ${day.error ?? describeShape(day.raw)} · ${week.error ?? describeShape(week.raw)}`
    );
  }

  private async ask(
    resolution: string
  ): Promise<{ raw: unknown; error: string | null }> {
    try {
      return { raw: await this.deps.read(resolution), error: null };
    } catch (error) {
      return { raw: null, error: describeError(error) };
    }
  }
}
