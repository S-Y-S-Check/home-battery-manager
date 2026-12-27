/**
 * Time buckets of the database. Every timestamp in the database is a whole
 * number of seconds since 1970-01-01 UTC ("epoch seconds").
 *
 * Minutes, quarters and hours are aligned on UTC. That matches local time
 * in every zone whose offset is a whole number of hours, the Netherlands
 * included. Days follow the Homey's own time zone, so a "day" in the
 * database is a local calendar day, 23 or 25 hours long on the days the
 * clocks change.
 */

export const MINUTE_S = 60;
export const QUARTER_S = 15 * MINUTE_S;
export const HOUR_S = 60 * MINUTE_S;
export const DAY_S = 24 * HOUR_S;

export function minuteStart(epochS: number): number {
  return Math.floor(epochS / MINUTE_S) * MINUTE_S;
}

export function quarterStart(epochS: number): number {
  return Math.floor(epochS / QUARTER_S) * QUARTER_S;
}

export function hourStart(epochS: number): number {
  return Math.floor(epochS / HOUR_S) * HOUR_S;
}

export function toEpochS(ms: number): number {
  return Math.floor(ms / 1000);
}

// 0.4.12: the answer per zone, checked once. Checking built a
// new Intl formatter on every call, and localDate/localDayStart call this
// per row: opening tab Overzicht (7 days of runs) built ± 3 000 of them.
// Their ICU objects live outside the JavaScript heap until a full garbage
// collection: + 27 MB measured for 3 000 calls, the 18 MB that
// "pagina · getEmsShadow" added on 12-12 (0.4.11, tab Systeem).
const zones = new Map<string, string>();

/** Falls back to UTC for a zone Intl does not accept. */
export function safeTimeZone(timeZone: string | null | undefined): string {
  if (!timeZone) return 'UTC';
  let zone = zones.get(timeZone);
  if (zone === undefined) {
    try {
      formatter(timeZone);
      zone = timeZone;
    } catch {
      zone = 'UTC';
    }
    zones.set(timeZone, zone);
  }
  return zone;
}

interface LocalParts {
  year: number;
  month: number;
  day: number;
  hour: number;
  minute: number;
  second: number;
}

// Building an Intl formatter costs far more than using one; an export of
// 100 000 rows would spend seconds on it.
const formatters = new Map<string, Intl.DateTimeFormat>();

function formatter(timeZone: string): Intl.DateTimeFormat {
  let f = formatters.get(timeZone);
  if (!f) {
    f = new Intl.DateTimeFormat('en-CA', {
      timeZone,
      year: 'numeric',
      month: '2-digit',
      day: '2-digit',
      hour: '2-digit',
      minute: '2-digit',
      second: '2-digit',
      hour12: false,
    });
    formatters.set(timeZone, f);
  }
  return f;
}

/** The local date and time as Intl gives them: exact, but costly per call. */
function exactParts(epochS: number, timeZone: string): LocalParts {
  const parts = formatter(timeZone).formatToParts(new Date(epochS * 1000));
  const get = (type: Intl.DateTimeFormatPartTypes): number =>
    Number(parts.find(part => part.type === type)?.value ?? '0');
  const hour = get('hour');
  return {
    year: get('year'),
    month: get('month'),
    day: get('day'),
    // Some runtimes print midnight as hour 24 with hour12 off.
    hour: hour === 24 ? 0 : hour,
    minute: get('minute'),
    second: get('second'),
  };
}

// 0.5.6: local time without asking Intl for every row. One
// `formatToParts` leaves about 1.4 kB of short-lived objects behind, and
// the learner, the use per device and the day comparison ask it per quarter
// row: tens of MB per plan run. The difference with UTC only changes when
// the clocks change, so it is kept per block of six hours: asked at the
// first and the last second of the block, and used for every moment in
// between when both are equal. A block with a clock change in it is never
// kept: there Intl is asked each time, as before. (Two changes within six
// hours that cancel each other do not exist in the time zone database.)
export const OFFSET_BLOCK_S = 6 * HOUR_S;
/** Blocks kept per zone (1 024 days); when full, the zone starts over. */
export const MAX_OFFSET_BLOCKS = 4096;
// The fast way only between 1970 and 2100; anything else asks Intl.
const FAST_FROM_S = 0;
const FAST_TO_S = 4_102_444_800;
const offsetBlocks = new Map<string, Map<number, number | null>>();

function exactOffsetS(wholeS: number, timeZone: string): number {
  const p = exactParts(wholeS, timeZone);
  return (
    Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000 -
    wholeS
  );
}

/**
 * Local time minus UTC in whole seconds at `epochS`, from the kept blocks;
 * null when Intl has to be asked for this moment itself (a clock change in
 * its block, or a moment outside 1970–2100). `timeZone` must be a zone Intl
 * accepts (see safeTimeZone).
 */
export function keptOffsetS(epochS: number, timeZone: string): number | null {
  if (!(epochS >= FAST_FROM_S && epochS < FAST_TO_S)) return null;
  let blocks = offsetBlocks.get(timeZone);
  if (!blocks) {
    blocks = new Map();
    offsetBlocks.set(timeZone, blocks);
  }
  const block = Math.floor(epochS / OFFSET_BLOCK_S);
  let offset = blocks.get(block);
  if (offset === undefined) {
    const startS = block * OFFSET_BLOCK_S;
    const first = exactOffsetS(startS, timeZone);
    const last = exactOffsetS(startS + OFFSET_BLOCK_S - 1, timeZone);
    offset = first === last ? first : null;
    if (blocks.size >= MAX_OFFSET_BLOCKS) blocks.clear();
    blocks.set(block, offset);
  }
  return offset;
}

function localParts(epochS: number, timeZone: string): LocalParts {
  const offsetS = keptOffsetS(epochS, timeZone);
  if (offsetS === null) return exactParts(epochS, timeZone);
  // The same moment Intl would format (whole milliseconds), moved by the
  // offset and read as UTC.
  const d = new Date(Math.trunc(epochS * 1000) + offsetS * 1000);
  return {
    year: d.getUTCFullYear(),
    month: d.getUTCMonth() + 1,
    day: d.getUTCDate(),
    hour: d.getUTCHours(),
    minute: d.getUTCMinutes(),
    second: d.getUTCSeconds(),
  };
}

/** Local time minus UTC, in seconds, at the given moment. */
export function zoneOffsetS(epochS: number, timeZone: string): number {
  const p = localParts(epochS, timeZone);
  const asUtc =
    Date.UTC(p.year, p.month - 1, p.day, p.hour, p.minute, p.second) / 1000;
  return asUtc - epochS;
}

/** Local time as "YYYY-MM-DD HH:mm:ss" (the format of "Last update"). */
export function localTimestamp(epochS: number, timeZone: string): string {
  const p = localParts(epochS, safeTimeZone(timeZone));
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)} ${pad(p.hour)}:${pad(p.minute)}:${pad(p.second)}`;
}

/**
 * 0.4.2: epoch milliseconds of a local "YYYY-MM-DD HH:mm:ss" (the
 * format of localTimestamp and of "Last update"), or NaN. Two passes settle
 * the offset around a clock change.
 */
export function parseLocalTimestamp(text: unknown, timeZone: string): number {
  if (typeof text !== 'string') return NaN;
  const m = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{2}):(\d{2}):(\d{2})$/.exec(
    text.trim()
  );
  if (!m) return NaN;
  const zone = safeTimeZone(timeZone);
  const asUtc =
    Date.UTC(+m[1]!, +m[2]! - 1, +m[3]!, +m[4]!, +m[5]!, +m[6]!) / 1000;
  if (!Number.isFinite(asUtc)) return NaN;
  let guess = asUtc - zoneOffsetS(asUtc, zone);
  guess = asUtc - zoneOffsetS(guess, zone);
  return guess * 1000;
}

/** Local calendar date as YYYY-MM-DD. */
export function localDate(epochS: number, timeZone: string): string {
  const zone = safeTimeZone(timeZone);
  const p = localParts(epochS, zone);
  const pad = (n: number): string => String(n).padStart(2, '0');
  return `${p.year}-${pad(p.month)}-${pad(p.day)}`;
}

/**
 * Epoch seconds of local midnight that starts the local day containing
 * `epochS`. Two passes settle the offset around a clock change.
 */
export function localDayStart(epochS: number, timeZone: string): number {
  const zone = safeTimeZone(timeZone);
  const p = localParts(epochS, zone);
  const midnightAsUtc = Date.UTC(p.year, p.month - 1, p.day) / 1000;
  let guess = midnightAsUtc - zoneOffsetS(midnightAsUtc, zone);
  guess = midnightAsUtc - zoneOffsetS(guess, zone);
  return guess;
}

/** Start of the next local day. */
export function nextLocalDayStart(epochS: number, timeZone: string): number {
  const start = localDayStart(epochS, timeZone);
  // 26 hours lands inside the next day whatever the clock change does.
  return localDayStart(start + 26 * HOUR_S, timeZone);
}

/**
 * Epoch seconds of local midnight for a YYYY-MM-DD date, or null when the
 * text is not a date.
 */
export function localDateStart(date: string, timeZone: string): number | null {
  const match = /^(\d{4})-(\d{2})-(\d{2})$/.exec(date.trim());
  if (!match) return null;
  const noonUtc =
    Date.UTC(Number(match[1]), Number(match[2]) - 1, Number(match[3]), 12) /
    1000;
  if (!Number.isFinite(noonUtc)) return null;
  const start = localDayStart(noonUtc, timeZone);
  return localDate(start, timeZone) === date.trim() ? start : null;
}
