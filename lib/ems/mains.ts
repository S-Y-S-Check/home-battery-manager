import { pick, type TextLang } from './text-lang';

/**
 * 0.7.2: the connection of the house to the grid, as the user gives it on the
 * sheet Meterkast and in the question of Live.
 *
 * Until 0.7.1 the two checks that spare the main fuse (`exec.ts`: at every
 * plan run, and every minute while the battery charges) counted with one fixed
 * connection, 1 x 35 A. With 1 x 25 A they stepped in too late: 7.2 kW is 31 A.
 *
 * - Never answered: 1 x 35 A, as before. That is for who was on Live already
 *   when the app began to ask; without an answer Live cannot be switched on.
 * - "I do not know": the lowest usual connection of a Dutch house, and as if it
 *   has three phases, for that is not known either.
 * - Three phases: the app does not know on which phase the battery is, and
 *   measures no phase apart. It counts as if all the house uses runs over the
 *   one of the battery, and as if its solar panels give on another one: the
 *   grid meter takes that off, but it takes nothing off that phase (`exec.ts`).
 *   So it is never too much either; the battery may charge slower than it could.
 *   Panels that no meter in Homey measures are the one thing it cannot see.
 *
 * Pure: no Homey, no clock, no I/O.
 */

export const MAINS_KEY = 'emsMains';

/** Never answered (A). */
export const MAINS_BEFORE_A = 35;
/** "I do not know" (A): the lowest usual connection. */
export const MAINS_LEAST_A = 25;

/** What the page offers, next to "another one" and "I do not know". */
export const MAINS_USUAL: readonly string[] = [
  '1x25',
  '1x35',
  '1x40',
  '3x25',
  '3x35',
];
export const MAINS_UNKNOWN = 'unknown';
/** Another one: from, up to and including (A per phase). */
export const MAINS_MIN_A = 10;
export const MAINS_MAX_A = 100;

export interface Mains {
  phases: 1 | 3;
  /** The main fuse, per phase (A). */
  amps: number;
  /** False: the user does not know, so the lowest usual one. */
  known: boolean;
}

/** As it is stored: "1x25" … "3x63", or "unknown". Null: no answer. */
export function readMains(raw: unknown): Mains | null {
  if (raw === MAINS_UNKNOWN) {
    return { phases: 1, amps: MAINS_LEAST_A, known: false };
  }
  const m =
    typeof raw === 'string' ? /^([13])x([1-9]\d{1,2})$/.exec(raw) : null;
  if (m === null) return null;
  const amps = Number(m[2]);
  if (amps < MAINS_MIN_A || amps > MAINS_MAX_A) return null;
  return { phases: m[1] === '3' ? 3 : 1, amps, known: true };
}

/** For the settings page: the answer as it is stored, or undefined. */
export const mainsAnswer = (raw: unknown): string | undefined =>
  readMains(raw) === null ? undefined : (raw as string);

/**
 * For the execution (`ExecConfig.mainA`, `phases`): nothing without an answer,
 * so an install that never got the question counts exactly as it did.
 */
export function mainsExec(raw: unknown): { mainA?: number; phases?: 3 } {
  const m = readMains(raw);
  if (m === null) return {};
  const three = m.phases === 3 || !m.known;
  return { mainA: m.amps, ...(three ? { phases: 3 as const } : {}) };
}

/** "1 x 25 A". */
export function mainsText(m: Mains, lang: TextLang): string {
  return m.known
    ? `${m.phases} x ${m.amps} A`
    : pick(
        lang,
        `niet bekend, dus 1 x ${m.amps} A`,
        `not known, so 1 x ${m.amps} A`
      );
}
