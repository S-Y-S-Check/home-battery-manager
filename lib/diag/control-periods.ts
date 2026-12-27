/**
 * 0.5.2: the battery's schedule in plain words, for tab Systeem. Pure: no
 * Homey, no clock, no I/O.
 *
 * A schedule is 16 fixed slots, `PowerControlPeriod1` … `16`, each one text
 * of eight values separated by commas (the maker's protocol document,
 * section 9.4):
 *
 *   enabled, start, end, forced take/feed power limit (W),
 *   allowed take power limit (W), power control mode,
 *   charge max SOC (%), discharge min SOC (%)
 *
 * and `PeriodValidTimestamp` ("yyyy-mm-dd hh:mm:ss"), until when it holds.
 *
 * The mode numbers have no names in that document. They were compared on
 * one day (18-12-2026) with the plan the Sunpura app itself showed for that
 * day: 0 = Peak Hours, 1 = Off-Peak Hours, 3 = Smart Integration. One day
 * only, so the page marks these names ◐; any other mode stays a number.
 * 0.5.3: the names as the Sunpura app shows them in each language:
 * in Dutch Piek, Dal and Slimme koppeling (screenshot of the Dutch app,
 * 18-12), in English their English product names. And per mode only the
 * limit that counts there, as that app shows it (`modeLimits`).
 * 0.6.7: 2 = Negative Tariffs and 4 = Protection Mode, by the maker's
 * document of 22-12-2026 (page 3; it names 0, 1 and 3 in the same way).
 * Not seen on a battery yet, so ◐ as well; the Dutch words are our own.
 *
 * Nothing is converted: what does not read exactly as eight such values is
 * no period here (null), and the page shows it raw. The stored history
 * (control-history.ts) and the database keep the raw text in every case.
 *
 * The settings page does the same in plain JavaScript (`periodOf`,
 * `validOf` in settings/index.html): a test holds both to the same answers.
 */

export interface ControlPeriod {
  enabled: boolean;
  // "HH:MM", the battery's own clock.
  start: string;
  end: string;
  // Forced take/feed power limit, W, as given (sign kept).
  forcedW: number;
  // Allowed take power limit, W: the most it may take from the grid.
  allowedTakeW: number;
  mode: number;
  chargeMaxPct: number;
  dischargeMinPct: number;
}

/** PeriodValidTimestamp, as the battery's clock gives it. */
export interface ValidUntil {
  // "yyyy-mm-dd"
  date: string;
  // "HH:MM"
  time: string;
}

export const PERIOD_FIELDS = 8;

/** 0.5.3: the languages of the mode names. */
export type ModeLang = 'nl' | 'en';

/**
 * The modes seen on 18-12-2026 next to the Sunpura app's own plan (◐).
 * 0.5.3: per language, as the Sunpura app names them. 0.6.7: 2 and 4 from
 * the maker's document (◐ too).
 */
export const MODE_NAMES: Readonly<
  Record<number, Readonly<Record<ModeLang, string>>>
> = {
  0: { nl: 'Piek', en: 'Peak Hours' },
  1: { nl: 'Dal', en: 'Off-Peak Hours' },
  2: { nl: 'Negatieve prijs', en: 'Negative Tariffs' },
  3: { nl: 'Slimme koppeling', en: 'Smart Integration' },
  4: { nl: 'Bescherming', en: 'Protection Mode' },
};

/** 0.5.3: which of the two charge limits a period shows. */
export interface ModeLimits {
  // "laden tot X %": the most it charges to.
  charge: boolean;
  // "ontladen tot X %": the least it discharges to.
  discharge: boolean;
}

// Longer text is no period (the privacy filter cuts long text and adds
// "…"; a cut value must not be read as something it is not).
const MAX_RAW = 120;

const TIME = /^(\d{1,2}):(\d{1,2})$/;
const WATT = /^-?\d{1,6}$/;
const COUNT = /^\d{1,6}$/;
const MODE = /^\d{1,3}$/;
const PCT = /^\d{1,3}$/;
const VALID = /^(\d{4})-(\d{2})-(\d{2})[ T](\d{1,2}):(\d{2})(?::(\d{2}))?$/;

const pad2 = (n: number): string => (n < 10 ? '0' : '') + n;

function clock(text: string): string | null {
  const m = TIME.exec(text);
  if (m === null) return null;
  const h = Number(m[1]);
  const min = Number(m[2]);
  return h <= 23 && min <= 59 ? pad2(h) + ':' + pad2(min) : null;
}

function percent(text: string): number | null {
  if (!PCT.test(text)) return null;
  const n = Number(text);
  return n <= 100 ? n : null;
}

/** The Sunpura name of a mode, or null when it has none here. */
export function modeName(mode: number, lang: ModeLang): string | null {
  return Object.prototype.hasOwnProperty.call(MODE_NAMES, mode)
    ? MODE_NAMES[mode]![lang]
    : null;
}

/**
 * 0.5.3: the limit that counts in a mode, as the Sunpura app shows
 * it: Peak Hours (0) delivers down to the lower limit, Off-Peak Hours (1)
 * charges up to the upper limit. Smart Integration (3) and a mode without
 * a name here show both. The raw value keeps the other one. 0.6.7:
 * Negative Tariffs (2) and Protection Mode (4) have only the charge limit
 * (the maker's document, page 3).
 */
export function modeLimits(mode: number): ModeLimits {
  if (mode === 0) return { charge: false, discharge: true };
  if (mode === 1 || mode === 2 || mode === 4) {
    return { charge: true, discharge: false };
  }
  return { charge: true, discharge: true };
}

/**
 * One PowerControlPeriodN value, or null when it is not exactly eight
 * values of the documented kind: not text, too long, another number of
 * values (the 11 of the older register slots, 9, 7 …), a time that is not
 * a time of day, a percentage above 100, anything not a whole number.
 * Spaces around the values do not matter; "2:0" is 02:00.
 */
export function decodePeriod(raw: unknown): ControlPeriod | null {
  if (typeof raw !== 'string' || raw.length > MAX_RAW) return null;
  const v = raw.split(',').map(part => part.trim());
  if (v.length !== PERIOD_FIELDS) return null;
  const [on, from, to, forced, take, mode, charge, discharge] = v as [
    string,
    string,
    string,
    string,
    string,
    string,
    string,
    string,
  ];
  if (on !== '0' && on !== '1') return null;
  const start = clock(from);
  const end = clock(to);
  const chargeMaxPct = percent(charge);
  const dischargeMinPct = percent(discharge);
  if (
    start === null ||
    end === null ||
    chargeMaxPct === null ||
    dischargeMinPct === null ||
    !WATT.test(forced) ||
    !COUNT.test(take) ||
    !MODE.test(mode)
  ) {
    return null;
  }
  return {
    enabled: on === '1',
    start,
    end,
    // "-0" is 0, not -0.
    forcedW: Number(forced) || 0,
    allowedTakeW: Number(take),
    mode: Number(mode),
    chargeMaxPct,
    dischargeMinPct,
  };
}

/**
 * PeriodValidTimestamp as date and time of day, or null when it is no real
 * date and time ("2026-02-30", "25:00", garbage). Taken as the battery
 * gives it: no time zone is applied.
 */
export function decodeValidUntil(raw: unknown): ValidUntil | null {
  if (typeof raw !== 'string') return null;
  const m = VALID.exec(raw.trim());
  if (m === null) return null;
  const [y, mo, d, h, min, s] = m.slice(1).map(Number) as [
    number,
    number,
    number,
    number,
    number,
    number,
  ];
  const day = new Date(Date.UTC(y, mo - 1, d));
  if (
    day.getUTCFullYear() !== y ||
    day.getUTCMonth() !== mo - 1 ||
    day.getUTCDate() !== d ||
    h > 23 ||
    min > 59 ||
    (m[6] !== undefined && s > 59)
  ) {
    return null;
  }
  return { date: `${m[1]}-${m[2]}-${m[3]}`, time: pad2(h) + ':' + m[5] };
}

/**
 * 0.6.1: the mode of the app's own command (P19, 21-12-2026, one
 * measurement ◐): when Homey steers, the battery shows that command as
 * PowerControlPeriod1 in mode 6.
 */
export const OWN_COMMAND_MODE = 6;

/**
 * Whether the periods in use (control-history.ts `activePeriods`, raw) are
 * only the app's own command: at least one, every one a period that is on
 * and in OWN_COMMAND_MODE. A period that does not read as one, or any
 * other mode, makes it no command of the app. The settings page does the
 * same (`ownCommandOf`); a test holds both to the same answers.
 */
export function isOwnCommand(
  active: ReadonlyArray<readonly [string, string]>
): boolean {
  if (active.length === 0) return false;
  return active.every(([, raw]) => {
    const p = decodePeriod(raw);
    return p !== null && p.enabled && p.mode === OWN_COMMAND_MODE;
  });
}

/**
 * 0.6.7: the periods 2 to 16 that are on while the app steers (period 1 on
 * in OWN_COMMAND_MODE, ◐), by the control settings as read; empty when the
 * app does not steer that way, or when only its own period is on. The app
 * writes period 1 alone, and the maker's document (22-12-2026, page 4) says
 * that another period can stay active then. The settings page says so in
 * one line and has the same rule (`ctlBeside`); shown only, never steered on.
 */
export function besideOwnCommand(
  fields: Readonly<Record<string, unknown>>
): number[] {
  const own = decodePeriod(fields.PowerControlPeriod1);
  if (own === null || !own.enabled || own.mode !== OWN_COMMAND_MODE) return [];
  const out: number[] = [];
  for (let n = 2; n <= 16; n++) {
    if (decodePeriod(fields[`PowerControlPeriod${n}`])?.enabled) out.push(n);
  }
  return out;
}
