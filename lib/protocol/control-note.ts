/**
 * 0.7.1: what the battery says of its own control (`ControlEnableStatus`, see
 * control-off.ts) in the first five minutes of every connection. On 23-12-2026
 * an S2400 that got its power back gave 538 W and a minute later nothing, with
 * its control off; what it said in that minute nobody knows, and without that
 * the order after a power cut can be missed. Only written down: nothing
 * is asked and nothing is done with it.
 *
 * Pure: no Homey, no clock, no I/O.
 */

export const NOTE_FOR_MS = 5 * 60_000;
const DAY_MS = 24 * 60 * 60_000;
/** A bad wifi makes hundreds of connections a day: so many notes at most. */
const QUIET_A_DAY = 12;
const TURNS_A_DAY = 50;

export interface ControlNote {
  /** The first answer on this connection (ms), and how long was looked (s). */
  atMs: number;
  forS: number;
  answers: number;
  /** From which second it said on, off, or nothing about it. */
  turns: Array<[number, boolean | null]>;
}

export class ControlNotes {
  private connection: number | null = null;
  private now: ControlNote | null = null;
  private quiet: number[] = [];
  private other: number[] = [];

  /** One good poll answer; a note when the five minutes of one are over. */
  look(
    connection: number,
    on: boolean | null,
    nowMs: number
  ): ControlNote | null {
    let done: ControlNote | null = null;
    if (connection !== this.connection) {
      done = this.now;
      this.connection = connection;
      this.now = { atMs: nowMs, forS: 0, answers: 0, turns: [] };
    }
    const note = this.now;
    if (note !== null) {
      note.answers += 1;
      note.forS = Math.max(note.forS, Math.round((nowMs - note.atMs) / 1000));
      if (note.turns.at(-1)?.[1] !== on) note.turns.push([note.forS, on]);
      if (nowMs - note.atMs >= NOTE_FOR_MS) {
        done = note;
        this.now = null;
      }
    }
    return done !== null && this.keeps(done, nowMs) ? done : null;
  }

  private keeps(note: ControlNote, nowMs: number): boolean {
    const quiet = note.turns.length === 1 && note.turns[0]![1] === true;
    const day = (list: number[]): number[] =>
      list.filter(t => Math.abs(nowMs - t) < DAY_MS);
    this.quiet = day(this.quiet);
    this.other = day(this.other);
    const list = quiet ? this.quiet : this.other;
    if (list.length >= (quiet ? QUIET_A_DAY : TURNS_A_DAY)) return false;
    list.push(nowMs);
    return true;
  }
}

/** As one line for the events, in English as the others there. */
export function noteText(note: ControlNote): string {
  const word = (on: boolean | null): string =>
    on === null ? 'not said' : on ? 'on' : 'off';
  const turns = note.turns
    .map(([s, on], i) => (i === 0 ? word(on) : `${word(on)} from ${s} s`))
    .join(', ');
  return `connected: its own control was ${turns} (${note.answers} answers in ${note.forS} s)`;
}
