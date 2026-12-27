import { describe, expect, it } from 'vitest';
import {
  ControlNotes,
  NOTE_FOR_MS,
  noteText,
  type ControlNote,
} from './control-note';

/** 0.7.1: what a battery says of its own control after a new connection. */

const T0 = 1_766_000_000_000;
/** Polls every 5 s on one connection; `on` by the seconds since it began. */
function poll(
  notes: ControlNotes,
  connection: number,
  fromMs: number,
  forS: number,
  on: (s: number) => boolean | null
): ControlNote[] {
  const got: ControlNote[] = [];
  for (let s = 0; s <= forS; s += 5) {
    const note = notes.look(connection, on(s), fromMs + s * 1000);
    if (note !== null) got.push(note);
  }
  return got;
}
const HOUR = 3_600_000;

describe('ControlNotes', () => {
  it('one note per connection, after five minutes', () => {
    const notes = new ControlNotes();
    const got = poll(notes, 1, T0, 3600, () => true);
    expect(got).toEqual([
      { atMs: T0, forS: NOTE_FOR_MS / 1000, answers: 61, turns: [[0, true]] },
    ]);
    expect(noteText(got[0]!)).toBe(
      'connected: its own control was on (61 answers in 300 s)'
    );
  });

  it('every turn with its second: as on 23-12, on at first and then off', () => {
    const [note] = poll(new ControlNotes(), 1, T0, 400, s =>
      s < 60 ? true : s < 120 ? false : null
    );
    expect(note!.turns).toEqual([
      [0, true],
      [60, false],
      [120, null],
    ]);
    expect(noteText(note!)).toBe(
      'connected: its own control was on, off from 60 s, not said from 120 s (61 answers in 300 s)'
    );
  });

  it('a connection that ends sooner: what was seen of it', () => {
    const notes = new ControlNotes();
    expect(poll(notes, 1, T0, 40, () => false)).toEqual([]);
    expect(notes.look(2, true, T0 + 90_000)).toEqual({
      atMs: T0,
      forS: 40,
      answers: 9,
      turns: [[0, false]],
    });
  });

  it('a bad wifi with a new connection every minute: a few notes a day', () => {
    const notes = new ControlNotes();
    let n = 0;
    for (let c = 1; c < 24 * 60; c += 1) {
      n += poll(notes, c, T0 + c * 60_000, 50, () => true).length;
    }
    expect(n).toBeLessThanOrEqual(12);
    // Something else than "on" is still noted.
    const late = T0 + 24 * HOUR;
    poll(notes, 9000, late, 50, () => false);
    expect(notes.look(9001, true, late + 60_000)).not.toBeNull();
  });

  it('a clock that is put back ends no note early', () => {
    const notes = new ControlNotes();
    notes.look(1, true, T0);
    expect(notes.look(1, true, T0 - HOUR)).toBeNull();
    expect(notes.look(1, true, T0 + NOTE_FOR_MS)).not.toBeNull();
  });
});
