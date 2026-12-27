import { afterEach, describe, expect, it } from 'vitest';
import { setTone } from '../ems/text-lang';
import {
  beginRun,
  howItEnded,
  NOTHING_KEPT,
  readKept,
  readNote,
  unexpected,
  type EndHow,
  type Kept,
  type Run,
  type RunNote,
} from './restarts';
import { liveOffText, warningText } from './restart-text';

const MIN = 60_000;
const T0 = Date.parse('2026-12-28T10:00:00Z');
const BOOT = T0 - 20 * 24 * 60 * MIN;
const run = (min: number, over: Partial<Run> = {}): Run => ({
  atMs: T0 + min * MIN,
  version: '0.7.2',
  pid: 4000 + min,
  ppid: 17,
  bootMs: BOOT,
  ...over,
});
const asked = (min: number): RunNote => ({
  stop: { atMs: T0 + min * MIN, how: 'asked' },
});
const crash = (min: number): RunNote => ({
  stop: { atMs: T0 + min * MIN, how: 'crash' },
});
const warned = (min: number, count = 5, limit = 5): RunNote => ({
  warn: { atMs: T0 + min * MIN, kind: 'memory', count, limit },
});

describe('how the run before ended', () => {
  const end = (
    now: Run,
    note: RunNote = {},
    tells: boolean | null = true,
    prev: Run | null = run(0)
  ): EndHow => howItEnded(prev, now, note, { tells, loud: true });

  it('there was none, or the clock was set back', () => {
    expect(end(run(5), {}, true, null)).toBe('first');
    expect(end(run(-5))).toBe('first');
  });

  it('an update, however the old version ended', () => {
    const next = run(5, { version: '0.7.3' });
    for (const note of [{}, asked(4), crash(4), warned(4)]) {
      expect(end(next, note)).toBe('update');
    }
  });

  it('the user, or Homey, asked for it', () => {
    expect(end(run(5), asked(4))).toBe('asked');
  });

  it('Homey started: its computer, another parent, numbers from the start', () => {
    expect(end(run(5, { bootMs: T0 + 3 * MIN }))).toBe('homey');
    expect(end(run(5, { ppid: 23 }))).toBe('homey');
    expect(end(run(5, { pid: 212 }))).toBe('homey');
    expect(end(run(5, { pid: 3999 }))).toBe('homey');
    expect(end(run(5, { pid: 4100 }))).toBe('gone');
    // Worked out from "up for so long": a second or two off is the same.
    expect(end(run(5, { bootMs: BOOT + 2000 }))).toBe('gone');
    // A starter for this app alone says nothing of Homey: then the numbers do.
    const mine = { pid: 4000, ppid: 3990 };
    const starts = (pid: number) =>
      end(run(5, { pid, ppid: pid - 9 }), {}, true, run(0, mine));
    expect(starts(4200)).toBe('gone');
    expect(starts(900)).toBe('homey');
  });

  it('about the same number each time: Homey may have restarted, not sure', () => {
    const own = (pid: number) => ({ pid, ppid: 0 });
    for (const pid of [21, 18, 24]) {
      expect(end(run(5, own(pid)), {}, true, run(0, own(21)))).toBe('unknown');
    }
    expect(end(run(5, { pid: 4000 }))).toBe('unknown');
    expect(end(run(5, { pid: null }))).toBe('unknown');
    // What it did leave a word of is as sure as ever.
    const before = run(0, own(21));
    expect(end(run(5, own(21)), crash(4), true, before)).toBe('crash');
    expect(end(run(5, own(21)), warned(4), true, before)).toBe('memory');
  });

  it('an error, or Homey after its last warning', () => {
    expect(end(run(5), crash(4))).toBe('crash');
    expect(end(run(5), warned(4))).toBe('memory');
    expect(end(run(5), warned(4, 4))).toBe('memory');
    // Also when Homey ends it the way a restart by the user goes …
    const told = (stop: number, count = 5): RunNote => ({
      ...warned(4, count),
      ...asked(stop),
    });
    expect(end(run(6), told(4.2))).toBe('memory');
    expect(end(run(6), told(5))).toBe('memory');
    // … but not a restart by the user himself, later or after a lesser one.
    expect(end(run(9), told(5.1))).toBe('asked');
    expect(end(run(6), told(4.2, 3))).toBe('asked');
    // Not used up, or of long ago: that was not it.
    expect(end(run(5), warned(4, 2))).toBe('gone');
    expect(end(run(300), warned(4))).toBe('gone');
    // Homey did not say how many there are.
    const vague = { warn: { ...warned(4).warn!, count: null, limit: null } };
    expect(end(run(5), vague, null)).toBe('unknown');
  });

  it('without a word: only where the app is told when it has to stop', () => {
    expect(end(run(5), {}, true)).toBe('gone');
    expect(end(run(5), {}, false)).toBe('unknown');
    expect(end(run(5), {}, null)).toBe('unknown');
    // Of a restart by the user, yes, but of one of Homey itself?
    expect(howItEnded(run(0), run(5), {}, { tells: true })).toBe('unknown');
  });
});

/** The starts of a day, each with the note the run before it left. */
function day(
  starts: Array<[min: number, note: RunNote, over?: Partial<Run>]>,
  o: { tells?: boolean | null; loud?: true; live?: boolean } = {}
) {
  let kept: Kept = {
    ...NOTHING_KEPT,
    run: run(0),
    tells: o.tells ?? null,
    ...(o.loud ? { loud: true } : {}),
  };
  let live = o.live ?? true;
  return starts.map(([min, note, over]) => {
    const b = beginRun(kept, run(min, over), note, live);
    // As the app keeps it: through the settings of Homey.
    kept = readKept(JSON.parse(JSON.stringify(b.kept)));
    if (b.stopLive) live = false;
    return { how: b.how, count: b.count, stop: b.stopLive, kept };
  });
}

describe('three in a day that nobody asked for: Live off', () => {
  it('three errors, and only the third switches it off', () => {
    const d = day([
      [60, crash(59)],
      [200, crash(199)],
      [900, crash(899)],
    ]);
    expect(d.map(x => x.stop)).toEqual([false, false, true]);
    expect(d.map(x => x.count)).toEqual([1, 2, 3]);
  });

  it('Homey for its memory, an error, and one without a word', () => {
    const d = day(
      [
        [60, warned(59)],
        [90, crash(89)],
        [95, {}],
      ],
      { tells: true, loud: true }
    );
    expect(d.map(x => x.how)).toEqual(['memory', 'crash', 'gone']);
    expect(d.at(-1)!.stop).toBe(true);
  });

  it('never for updates, a restart of Homey, or by the user', () => {
    const d = day(
      [
        [10, asked(9)],
        [20, {}, { version: '0.7.3' }],
        [30, asked(29), { version: '0.7.3' }],
        [40, {}, { version: '0.7.3', bootMs: T0 + 35 * MIN }],
        [50, asked(49), { version: '0.7.3', bootMs: T0 + 35 * MIN }],
        [60, {}, { version: '0.7.4', bootMs: T0 + 35 * MIN }],
        [70, {}, { version: '0.7.4', bootMs: T0 + 35 * MIN, pid: 90 }],
        [80, asked(79), { version: '0.7.4', bootMs: T0 + 35 * MIN, pid: 99 }],
      ],
      { tells: true }
    );
    expect(d.some(x => unexpected(x.how))).toBe(false);
    expect(d.some(x => x.stop)).toBe(false);
  });

  it('a Homey that never tells: twenty restarts by the user', () => {
    const d = day(
      Array.from({ length: 20 }, (_, i) => [10 * (i + 1), {}] as const).map(
        x => [...x]
      )
    );
    expect(new Set(d.map(x => x.how))).toEqual(new Set(['unknown']));
    expect(d.some(x => x.stop)).toBe(false);
  });

  it('one that told, of its own restart too: a stop without a word counts', () => {
    // The user, the weekly restart of Homey, and then three times gone.
    const up = { bootMs: T0 + 18 * MIN };
    const d = day([
      [10, asked(9)],
      [20, asked(17), { ...up, pid: 900 }],
      [30, {}, { ...up, pid: 950 }],
      [40, {}, { ...up, pid: 990 }],
      [50, {}, { ...up, pid: 1040 }],
    ]);
    expect(d.map(x => x.how)).toEqual([
      'asked',
      'asked',
      'gone',
      'gone',
      'gone',
    ]);
    expect(d.at(-1)!.stop).toBe(true);
    // An update that came without a word: it does not tell after all.
    const e = day(
      [
        [10, {}, { version: '0.7.3' }],
        [20, {}, { version: '0.7.3' }],
      ],
      { tells: true }
    );
    expect(e.map(x => x.how)).toEqual(['update', 'unknown']);
  });

  // Its numbers begin again then, about where they were: with a higher one each
  // time four restarts of Homey were an app that was gone, and Live went off.
  it('the container of Homey restarted, a higher number each time', () => {
    const d = day(
      [4210, 4260, 4335, 4402, 4490].map((pid, i) => [
        10 * (i + 1),
        i === 0 ? asked(9) : {},
        { pid },
      ])
    );
    expect(d.map(x => x.how)).toEqual([
      'asked',
      'unknown',
      'unknown',
      'unknown',
      'unknown',
    ]);
    expect(d.some(x => x.stop)).toBe(false);
  });

  it('Homey restarted without a word: such a stop never counts again', () => {
    // As its container does when it is stopped, while the computer goes on.
    const d = day(
      [
        [10, asked(9)],
        [20, {}],
        [30, {}, { pid: 280 }],
        [40, {}, { pid: 291 }],
        [50, {}, { pid: 305 }],
        [60, asked(59), { pid: 320 }],
        [70, {}, { pid: 340 }],
        [80, crash(79), { pid: 360 }],
      ],
      { loud: true }
    );
    expect(d.map(x => x.how)).toEqual([
      'asked',
      'gone',
      'homey',
      'unknown',
      'unknown',
      'asked',
      'unknown',
      'crash',
    ]);
    expect(d.map(x => x.count).at(-1)).toBe(2);
    expect(d.some(x => x.stop)).toBe(false);
    // A power cut leaves no word either, and says nothing of that.
    const e = day(
      [
        [10, asked(9)],
        [20, {}, { bootMs: T0 + 18 * MIN, pid: 200 }],
        [30, {}, { bootMs: T0 + 18 * MIN, pid: 400 }],
      ],
      { loud: true }
    );
    expect(e.map(x => x.how)).toEqual(['asked', 'homey', 'gone']);
  });

  it('one error, in a file that cannot be taken away, counts once', () => {
    const d = day([
      [60, crash(59)],
      [70, crash(59)],
      [80, crash(59)],
      [90, crash(59)],
    ]);
    expect(d.map(x => x.how)).toEqual([
      'crash',
      'unknown',
      'unknown',
      'unknown',
    ]);
    expect(d.at(-1)!.stop).toBe(false);
    // Nor does an old word say that this Homey tells the app.
    const old = day([[60, asked(-5)]]);
    expect(old[0]).toMatchObject({ how: 'unknown', kept: { tells: null } });
  });

  it('two today and one yesterday is not three in a day', () => {
    const d = day([
      [60, crash(59)],
      [60 + 1441, crash(1500)],
      [60 + 1500, crash(1559)],
      [60 + 1510, crash(1569)],
    ]);
    expect(d.map(x => x.count)).toEqual([1, 1, 2, 3]);
  });

  it('in Schaduw nothing counts, and after Live off it begins again', () => {
    const shadow = day(
      Array.from({ length: 5 }, (_, i) => [10 * (i + 1), crash(10 * i + 9)]),
      { live: false }
    );
    expect(shadow.map(x => x.count)).toEqual([0, 0, 0, 0, 0]);
    const d = day([
      [10, crash(9)],
      [20, crash(19)],
      [30, crash(29)],
    ]);
    // The user switches Live on again; one more is the first one.
    const again = beginRun(d.at(-1)!.kept, run(40), crash(39), true);
    expect(again).toMatchObject({ count: 1, stopLive: false });
    // They stay in the list, to be seen.
    expect(again.kept.ends.map(e => e.how)).toHaveLength(4);
  });

  it('what is kept stays small, and rubbish is as nothing', () => {
    const d = day(
      Array.from({ length: 60 }, (_, i) => [5 * (i + 1), asked(5 * i + 4)])
    );
    expect(d.at(-1)!.kept.ends.length).toBeLessThanOrEqual(12);
    for (const raw of [null, 5, 'x', [], { run: 3, ends: 'x' }]) {
      expect(readKept(raw)).toEqual({ run: null, tells: null, ends: [] });
      expect(readNote(raw)).toEqual({});
    }
    expect(
      readKept({ ends: [{ atMs: 1, how: 'x' }, null], tells: 'yes' })
    ).toEqual({ run: null, tells: null, ends: [] });
  });
});

describe('the words', () => {
  afterEach(() => void setTone('plain'));

  it('Live off: how often, why, and what the battery does now', () => {
    expect(liveOffText(3, 'memory', 'nl')).toBe(
      'Live staat uit. De app is drie keer in 24 uur onverwacht gestopt, de laatste keer omdat hij te veel geheugen gebruikte. De accu gaat dan telkens door met zijn laatste opdracht. De app zet de accu terug op zelfconsumptie zodra hij hem bereikt, en kijkt dan alleen mee (Schaduw). Live weer aanzetten kan bij Sturing.'
    );
    expect(liveOffText(3, 'gone', 'en')).toMatch(
      /^Live is off\. The app stopped unexpectedly three times in 24 hours\. Each/
    );
  });

  it('both languages, one emoji in the playful tone', () => {
    for (const tone of ['plain', 'fun']) {
      setTone(tone);
      for (const make of [
        (l: 'nl' | 'en') => liveOffText(3, 'crash', l),
        (l: 'nl' | 'en') => liveOffText(3, 'cpu', l),
        (l: 'nl' | 'en') => warningText('memory', l),
        (l: 'nl' | 'en') => warningText('cpu', l),
      ]) {
        expect(make('nl')).not.toBe(make('en'));
        for (const l of ['nl', 'en'] as const) {
          const n = make(l).match(/\p{Extended_Pictographic}/gu)?.length ?? 0;
          expect(n, make(l)).toBe(tone === 'fun' ? 1 : 0);
        }
      }
    }
  });
});
