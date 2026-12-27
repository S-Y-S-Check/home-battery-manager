import type { ControlPayload } from './control';
import { namesOf, REGISTER_NAMES } from './named-check';

/**
 * 0.6.7: which question the app uses to look whether a command is in the
 * battery: by register number, as always, or by name. Learned from the
 * battery's own answers, per session, so a battery nobody knows is asked
 * exactly as before. Pure: no Homey, no clock, no I/O.
 *
 *  - It answered by number at least once: by number, always. That answer
 *    holds every register, and the drift check may act on it.
 *  - It never answered by number and did answer by name: the check after a
 *    write goes by name. The drift check still asks by number until that
 *    stayed silent REGISTER_SILENCE times, because a battery that does
 *    answer by number must not lose its correction to a few lost answers.
 *    Those few can also be lost by chance (a busy start, bad wifi), so it is
 *    not final: now and then one question by number still goes out, and one
 *    answer brings the correction back.
 *  - It answers neither: by number, as before.
 */

/** Questions by number without an answer before the app stops asking. */
export const REGISTER_SILENCE = 3;
/**
 * After that: one more question by number this long after the last one, twice
 * as long after every silence, up to once an hour. A new connection starts
 * at the short end again. On a battery that never answers by number each
 * one holds the connection for some seconds, so not more often.
 */
export const NUMBER_AGAIN_MS = 5 * 60_000;
export const NUMBER_AGAIN_MAX_MS = 60 * 60_000;
/**
 * Questions with a name never seen from this battery that stayed without an
 * answer, before such names are left out: some firmware does not answer at
 * all when it does not know one of the names.
 */
export const NAME_SILENCE = 2;

export type CheckBy = 'register' | 'name';

const CHECK_NAMES: ReadonlySet<string> = new Set(Object.values(REGISTER_NAMES));

export class CheckRoute {
  private byNumber = false;
  private registerSilence = 0;
  private againMs = NUMBER_AGAIN_MS;
  private nameSilence = 0;
  private readonly seen = new Set<string>();

  /** An answer by number: whether it held any register that was asked. */
  noteRegisters(answered: boolean): void {
    if (answered) this.byNumber = true;
    else this.registerSilence += 1;
  }

  /**
   * The drift check goes by name: whether it is time for one more question
   * by number. `sinceMs`: how long ago the last one was.
   */
  numberDue(sinceMs: number): boolean {
    return this.drift === 'name' && sinceMs >= this.againMs;
  }

  /** That question stayed silent too. */
  noteNumberSilent(): void {
    this.againMs = Math.min(this.againMs * 2, NUMBER_AGAIN_MAX_MS);
  }

  noteReconnect(): void {
    this.againMs = NUMBER_AGAIN_MS;
  }

  /** An answer by name, to whatever was asked. */
  noteNames(fields: Readonly<Record<string, unknown>>): void {
    for (const [name, value] of Object.entries(fields)) {
      if (!CHECK_NAMES.has(name)) continue;
      if (value !== null && value !== undefined && value !== '') {
        this.seen.add(name);
      }
    }
  }

  /** A question by name without an answer, while the battery is there. */
  noteNamesSilent(names: readonly string[]): void {
    if (names.some(name => !this.seen.has(name))) this.nameSilence += 1;
  }

  /** For the check after a write. */
  get afterWrite(): CheckBy {
    return !this.byNumber && this.seen.size > 0 ? 'name' : 'register';
  }

  /** For the drift check. */
  get drift(): CheckBy {
    return this.afterWrite === 'name' &&
      this.registerSilence >= REGISTER_SILENCE
      ? 'name'
      : 'register';
  }

  /** The names to ask for this write; empty when none can be read. */
  names(payload: ControlPayload): string[] {
    const names = namesOf(payload);
    return this.nameSilence >= NAME_SILENCE
      ? names.filter(name => this.seen.has(name))
      : names;
  }
}
