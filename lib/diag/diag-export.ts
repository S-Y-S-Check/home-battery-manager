import { REDACTED, redact, redactSerials } from '../diagnostics';
import { batteryNameWithoutId } from '../homey/device-name';

/**
 * 0.5.0: the dump of the battery's "Write diagnostics to log" button,
 * kept per battery so tab Systeem can offer it as a file. It is the text the
 * button writes to the app log (already redacted there: HA's keys, serial
 * numbers, ids, the address), with its time, bounded in size.
 *
 * Kept in the app settings (diag-store.ts), never in /userdata, which Homey
 * serves over HTTP without login. Pure: no Homey, no clock.
 */

// A realistic dump (one unit, a plug, two meters, 131 registers, five writes,
// 31 control settings) is about 8 kB, a battery of four units about 10.5 kB
// (measured in diag-export.test.ts). 100 kB leaves room for a firmware that
// sends ten times more, and keeps what the app holds in its settings small.
export const DIAG_EXPORT_MAX_BYTES = 100_000;

// Longest battery name in the file name; a name is a few words.
const MAX_STEM_LENGTH = 40;

// A second net under the dump's own redaction: a key with one of these words
// never leaves the app, at any depth. The button never reads the wifi block
// (DeviceManagement registers 56/57); this keeps it out of the file even if a
// firmware one day puts it in an answer the dump passes on.
const NEVER_EXPORTED = /devicemanagement|wifi|ssid|passw|secret|token/i;

export interface DiagDumpMeta {
  /** When the button ran (ISO). */
  at: string;
  /** Size of the stored text, UTF-8 bytes. */
  bytes: number;
  /** Size before anything was left out. */
  fullBytes: number;
  /** Sections left out to stay under the limit ("data.last_poll"). */
  cut: string[];
  /** The battery's name for the file, without serial number. */
  file: string;
}

export interface StoredDump extends DiagDumpMeta {
  /** The dump as JSON on one line, as in the log. */
  text: string;
}

function byteSize(text: string): number {
  return Buffer.byteLength(text, 'utf8');
}

// Unset values stay unset, as in redact(): then a dump that was redacted
// already comes out character for character the same.
function maskNeverExported(value: unknown): unknown {
  if (Array.isArray(value)) return value.map(maskNeverExported);
  if (value === null || typeof value !== 'object') return value;
  const out: Record<string, unknown> = {};
  for (const [key, inner] of Object.entries(value)) {
    const unset = inner === null || inner === undefined || inner === '';
    out[key] =
      !unset && NEVER_EXPORTED.test(key) ? REDACTED : maskNeverExported(inner);
  }
  return out;
}

/**
 * The dump as it may leave the app. buildDiagnostics redacts already; this
 * runs the same redaction again (it changes nothing on a redacted dump) and
 * the net above, so a caller that hands in something else cannot leak.
 */
export function exportSafe(dump: unknown): unknown {
  return maskNeverExported(redactSerials(redact(dump)));
}

export function cutMark(bytes: number): string {
  return `**CUT: ${bytes} bytes**`;
}

/**
 * JSON text of the dump, at most maxBytes. When it is larger, the biggest
 * sections under `data` are replaced by a note with their size, largest first,
 * until it fits, so the file stays valid JSON and says what is missing. When
 * even that is too large, only a note is left.
 */
export function boundedText(
  dump: unknown,
  maxBytes: number = DIAG_EXPORT_MAX_BYTES
): { text: string; bytes: number; fullBytes: number; cut: string[] } {
  const full = JSON.stringify(dump) ?? 'null';
  const fullBytes = byteSize(full);
  if (fullBytes <= maxBytes) {
    return { text: full, bytes: fullBytes, fullBytes, cut: [] };
  }
  const top =
    dump !== null && typeof dump === 'object' && !Array.isArray(dump)
      ? (dump as Record<string, unknown>)
      : {};
  const data = top.data;
  const cut: string[] = [];
  if (data !== null && typeof data === 'object' && !Array.isArray(data)) {
    const sections = { ...(data as Record<string, unknown>) };
    const sizes = Object.keys(sections)
      .map(key => [key, byteSize(JSON.stringify(sections[key]) ?? '')] as const)
      .sort((a, b) => b[1] - a[1]);
    for (const [key, size] of sizes) {
      sections[key] = cutMark(size);
      cut.push(`data.${key}`);
      const text = JSON.stringify({ ...top, data: sections });
      const bytes = byteSize(text);
      if (bytes <= maxBytes) return { text, bytes, fullBytes, cut };
    }
  }
  const text = JSON.stringify({ cut: cutMark(fullBytes) });
  return { text, bytes: byteSize(text), fullBytes, cut: ['all'] };
}

// A word of ten or more letters and digits with at least four digits: what a
// serial number looks like, never a name someone types.
function looksLikeSerial(word: string): boolean {
  return word.length >= 10 && (word.match(/\d/g) ?? []).length >= 4;
}

// An IPv4 address, with or without its port. A battery paired since 0.5.0 is
// named "<label> <address>" by default (buildDeviceName in the battery
// driver); the file goes into an issue, where the address is hidden.
const IPV4_ADDRESS = /\b\d{1,3}(?:\.\d{1,3}){3}(?::\d+)?\b/g;

function nameWithoutIds(name: unknown, ids: readonly unknown[]): string {
  let clean = typeof name === 'string' ? name : '';
  for (const id of ids) {
    if (typeof id === 'string') clean = batteryNameWithoutId(clean, id);
  }
  return clean;
}

/**
 * The battery's name as tab Systeem shows it above its diagnostics: without
 * the serial numbers given (a battery added from discovery before 0.5.0 is
 * named "Thuisaccu <serial>" and its data id is that serial) nor any word
 * that looks like one. `fallback` when nothing is left.
 */
export function diagDisplayName(
  name: unknown,
  ids: readonly unknown[],
  fallback: string
): string {
  const clean = nameWithoutIds(name, ids)
    .replace(/[A-Za-z0-9]+/g, word => (looksLikeSerial(word) ? ' ' : word))
    .replace(/\s+/g, ' ')
    .trim();
  return clean === '' ? fallback : clean;
}

/**
 * The battery's name for a file name: without the serial numbers given (the
 * device's data id, the battery's own serial), an IP address or anything
 * that looks like a serial, plain lower-case letters and digits joined by
 * "-". "accu" when nothing is left.
 */
export function diagFileStem(name: unknown, ids: readonly unknown[]): string {
  const words = nameWithoutIds(name, ids)
    .replace(IPV4_ADDRESS, ' ')
    .normalize('NFD')
    .replace(/[̀-ͯ]/g, '')
    .toLowerCase()
    .split(/[^a-z0-9]+/)
    .filter(word => word !== '' && !looksLikeSerial(word));
  const stem = words.join('-').slice(0, MAX_STEM_LENGTH).replace(/-+$/, '');
  return stem === '' ? 'accu' : stem;
}

export interface StoreDumpOptions {
  at: string;
  name: unknown;
  ids: readonly unknown[];
  maxBytes?: number;
}

/** What is kept of one press of the button. */
export function storedDump(dump: unknown, opts: StoreDumpOptions): StoredDump {
  const bounded = boundedText(
    exportSafe(dump),
    opts.maxBytes ?? DIAG_EXPORT_MAX_BYTES
  );
  return {
    at: opts.at,
    bytes: bounded.bytes,
    fullBytes: bounded.fullBytes,
    cut: bounded.cut,
    file: diagFileStem(opts.name, opts.ids),
    text: bounded.text,
  };
}

/** The small part tab Systeem shows without fetching the text. */
export function dumpMeta(dump: StoredDump): DiagDumpMeta {
  return {
    at: dump.at,
    bytes: dump.bytes,
    fullBytes: dump.fullBytes,
    cut: [...dump.cut],
    file: dump.file,
  };
}
