import { messageHead } from '../app-name';
import { pick, type TextLang } from '../ems/text-lang';

/**
 * 0.6.7: which firmware a battery has, since when, and one message when it
 * changes. The battery gets new firmware from its maker, not from this app,
 * and new firmware may treat the app's commands differently.
 *
 * Two places tell the version: the identity the app reads at the start and
 * with the wifi signal (`identity`), and the named field `FirmwareVersion`
 * of the diagnostics button (`field`). Whether every battery writes both the
 * same way is not known, so only versions from the same place are compared.
 *
 * Kept with the battery's other diagnostics (diag-store.ts), which go when
 * the battery is removed: after adding it again there is nothing to compare
 * with, so no message. Pure: no Homey, no clock, no I/O.
 */

export type FirmwareSource = 'identity' | 'field';

export interface FirmwareRecord {
  version: string;
  // ISO: when the app first saw this version.
  since: string;
  // The version before it; null when this is the first the app saw.
  before: string | null;
  source: FirmwareSource;
}

export interface FirmwareChange {
  from: string;
  to: string;
}

const MAX_VERSION = 40;

/** Back to the version before it within this long is not told again. */
const SWING_MS = 24 * 3600 * 1000;

/** A version is short text with a digit in it; anything else is none. */
function versionOf(raw: unknown): string | null {
  if (typeof raw !== 'string') return null;
  const text = raw.trim();
  return /\d/.test(text) && text.length <= MAX_VERSION ? text : null;
}

/** What was stored, or null for anything that is not a complete record. */
export function readFirmware(raw: unknown): FirmwareRecord | null {
  if (typeof raw !== 'object' || raw === null) return null;
  const r = raw as Record<string, unknown>;
  const version = versionOf(r.version);
  if (version === null || typeof r.since !== 'string') return null;
  return {
    version,
    since: r.since,
    before: versionOf(r.before),
    source: r.source === 'field' ? 'field' : 'identity',
  };
}

/**
 * One reading against what was stored: the record to store (null: nothing
 * new) and the change to tell (null: none). The identity, which is read all
 * the time, goes before the named field: once it gave a version, a reading
 * of the field is left out, and it takes over from the field in silence.
 *
 * A battery that gives two texts by turns is told of once, not at every
 * reading (each minute): going back to the version before it within a day is
 * stored without a message.
 */
export function firmwareStep(
  stored: FirmwareRecord | null,
  reading: unknown,
  source: FirmwareSource,
  nowIso: string
): { record: FirmwareRecord | null; change: FirmwareChange | null } {
  const version = versionOf(reading);
  if (version === null) return { record: null, change: null };
  if (stored === null) {
    return {
      record: { version, since: nowIso, before: null, source },
      change: null,
    };
  }
  if (stored.source !== source) {
    if (source === 'field') return { record: null, change: null };
    return {
      record:
        stored.version === version
          ? { ...stored, source }
          : { version, since: nowIso, before: null, source },
      change: null,
    };
  }
  if (stored.version === version) return { record: null, change: null };
  const swings =
    version === stored.before &&
    Date.parse(nowIso) - Date.parse(stored.since) < SWING_MS;
  return {
    record: { version, since: nowIso, before: stored.version, source },
    change: swings ? null : { from: stored.version, to: version },
  };
}

/**
 * The timeline message, of the kind 'start' (as an update of the app).
 * `battery`: its name when there is more than one, else null.
 */
export function firmwareText(
  change: FirmwareChange,
  lang: TextLang,
  battery: string | null = null
): string {
  const which = battery === null ? '' : ` “${battery}”`;
  const { from, to } = change;
  const nl =
    'Let een dag op of de accu het plan nog volgt. Doet hij dat niet, zet de app dan op Schaduw (tab Sturing).';
  const en =
    'Keep an eye out for a day to see whether the battery still follows the plan. If it does not, set the app to Shadow (Steering tab).';
  return `${messageHead(null, lang)}${pick(
    lang,
    `Je accu${which} heeft nieuwe software (firmware) gekregen: ${from} werd ${to}. Dat deed deze app niet. ${nl}`,
    `Your battery${which} has new software (firmware): ${from} became ${to}. This app did not do that. ${en}`,
    `Je accu${which} heeft nieuwe software (firmware) gekregen: ${from} werd ${to}. Deze app zat er niet achter. Nieuwe software, nieuwe kuren? ${nl} 🔋`,
    `Your battery${which} has new software (firmware): ${from} became ${to}. This app had nothing to do with it. New software, new moods? ${en} 🔋`
  )}`;
}
