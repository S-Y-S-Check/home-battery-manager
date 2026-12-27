import { afterEach, describe, expect, it } from 'vitest';
import type { MeterNow } from './grid-failover';
import {
  gridBackText,
  keptNoGrid,
  type NoGrid,
  noGridStep,
  noGridText,
  type NoGridLook,
  NOTHING_KEPT,
  readNoGrid,
} from './no-grid';
import { setTone } from './text-lang';

afterEach(() => void setTone('plain'));

const AMS = 'Europe/Amsterdam';
const MIN = 60_000;
/** Thu 17-12-2026, 02:00 local. */
const T0 = Date.parse('2026-12-17T01:00:00Z');
const meter = (over: Partial<MeterNow> = {}): MeterNow => ({
  id: 'p1',
  battery: false,
  name: 'P1-meter',
  problem: null,
  sinceMs: null,
  failed: false,
  w: 1520,
  updatedMs: null,
  stillMs: null,
  stepW: 1,
  ...over,
});
const look = (
  min: number,
  meters: MeterNow[],
  over: Partial<NoGridLook> = {}
): NoGridLook => ({
  meters,
  here: new Set(['p1', 'p2']),
  chargeW: 0,
  ownW: null,
  live: true,
  nowMs: T0 + min * MIN,
  startMs: T0 - 60 * MIN,
  ...over,
});
/** Plan runs one after another; what was said, with the minute. */
function runs(looks: NoGridLook[]) {
  let kept = NOTHING_KEPT;
  const said: Array<[number, string]> = [];
  let now: NoGrid | null = null;
  for (const l of looks) {
    const s = noGridStep(readNoGrid(keptNoGrid(kept)), l);
    ({ kept, now } = s);
    if (s.tell !== null) said.push([(l.nowMs - T0) / MIN, s.tell]);
  }
  return { kept, said, now: now as NoGrid | null };
}
const every5 = (from: number, to: number): number[] =>
  Array.from({ length: (to - from) / 5 + 1 }, (_, i) => from + i * 5);

describe('0.7.2: no grid reading at all', () => {
  const hung = (min: number, over: Partial<NoGridLook> = {}): NoGridLook => {
    const updatedMs = T0;
    const old = min * MIN > 10 * MIN;
    return look(
      min,
      [
        meter({
          updatedMs,
          ...(old ? { problem: 'stale', sinceMs: T0, failed: true } : {}),
        }),
      ],
      over
    );
  };

  it('a number that stays: ten minutes while charging, else half an hour', () => {
    expect(
      runs(every5(0, 60).map(m => hung(m, { chargeW: 1800 }))).said
    ).toEqual([[10, 'none']]);
    // At night, holding or helping the house: a rough meter may stand still.
    expect(runs(every5(0, 60).map(m => hung(m))).said).toEqual([[30, 'none']]);
    expect(runs(every5(0, 25).map(m => hung(m))).now).toBeNull();
    expect(runs(every5(0, 30).map(m => hung(m))).now).toEqual({
      since: T0,
      own: false,
      meters: [{ id: 'p1', name: 'P1-meter', why: 'stale', w: 1520 }],
    });
  });

  it('exactly 0 W while the battery charges from the grid hangs as well', () => {
    const zero = (min: number, chargeW: number, updatedMs = T0) =>
      look(min, [meter({ w: 0, updatedMs })], { chargeW });
    // On the meter all evening; at 02:20 it starts to charge.
    const night = every5(0, 40).map(m => zero(m, m >= 20 ? 2000 : 0));
    const r = runs(night);
    expect(r.said).toEqual([[25, 'none']]);
    expect(r.now!.meters).toEqual([
      { id: 'p1', name: 'P1-meter', why: 'hanging', w: 0 },
    ]);
    expect(r.now!.since).toBe(T0);
    // One look only: the meter had not answered yet.
    expect(
      runs([zero(20, 2000), look(25, [meter({ w: 2300 })], { chargeW: 2000 })])
        .said
    ).toEqual([]);
    // A battery that follows the house well: 0 W is as it should be.
    expect(runs(every5(0, 120).map(m => zero(m, 0))).said).toEqual([]);
    // A fresh 0 W is a reading.
    expect(
      runs(every5(0, 60).map(m => zero(m, 2000, T0 + m * MIN))).said
    ).toEqual([]);
  });

  // Attack 26-12: Homey may give a new time with an old number, and with one
  // meter nothing else says that it hangs.
  const same = (min: number, over: Partial<NoGridLook> = {}, w = 1520) =>
    look(min, [meter({ w, stillMs: T0, updatedMs: T0 + min * MIN })], over);

  it('the same value with a new time every time is no reading either', () => {
    const charge = { chargeW: 1800 };
    expect(runs(every5(0, 60).map(m => same(m, charge))).said).toEqual([
      [10, 'none'],
    ]);
    const rest = runs(every5(0, 60).map(m => same(m)));
    expect(rest.said).toEqual([[30, 'none']]);
    expect(rest.now).toEqual({
      since: T0,
      own: false,
      meters: [{ id: 'p1', name: 'P1-meter', why: 'hanging', w: 1520 }],
    });
    // It moves, seen at a minute check: a reading.
    const moves = (m: number) =>
      look(m, [meter({ stillMs: T0 + (m - 1) * MIN })], charge);
    expect(runs(every5(0, 60).map(moves)).said).toEqual([]);
  });

  it('a meter in steps of 10 or 100 W may show one number longer', () => {
    const at = (stepW: number, w: number, chargeW: number) =>
      runs(
        every5(0, 400).map(m =>
          look(m, [meter({ w, stepW, stillMs: T0 })], { chargeW })
        )
      ).said.map(x => x[0]);
    expect(at(10, 2230, 2000)).toEqual([30]);
    expect(at(50, 2250, 2000)).toEqual([120]);
    expect(at(100, 2200, 2000)).toEqual([360]);
    expect(at(100, 200, 0)).toEqual([360]);
    // Far less than the battery takes: no good meter shows that so long.
    expect(at(100, 200, 2000)).toEqual([15]);
    expect(at(10, -300, 2000)).toEqual([15]);
  });

  it('one that stood still has a reading again when its number moves', () => {
    const at = (min: number, w: number, chargeW: number, moved = 0) =>
      look(min, [meter({ w, stillMs: T0 + moved * MIN, updatedMs: T0 })], {
        chargeW,
      });
    // Exactly 0 W while it charges; the charge ends at 40, the meter not.
    const night = [
      ...every5(15, 35).map(m => at(m, 0, 2000)),
      ...every5(40, 120).map(m => at(m, 0, 0)),
    ];
    const r = runs(night);
    expect(r.said).toEqual([[20, 'none']]);
    expect(r.now!.meters[0]).toMatchObject({ why: 'hanging', w: 0 });
    const moves = every5(125, 140).map(m => at(m, 12 + m, 0, m));
    expect(runs([...night, ...moves]).said).toEqual([
      [20, 'none'],
      [135, 'back'],
    ]);
    // Once it moved, 0 W is a good number again.
    const zero = every5(130, 140).map(m => at(m, 0, 0, 130));
    expect(runs([...night, moves[0]!, ...zero]).said).toHaveLength(2);
  });

  it('that comes and goes all day: later every time, so six at most', () => {
    const day = (bad: number, turn: number) =>
      runs(
        every5(0, 1440).map(m => {
          const off = m % turn < bad;
          const sinceMs = T0 + (m - (m % turn)) * MIN;
          return look(m, [
            meter(
              off
                ? { problem: 'unavailable', sinceMs, failed: m % turn >= 5 }
                : { w: m }
            ),
          ]);
        })
      ).said;
    // Told at 5, and once more when it lasts half an hour.
    expect(day(25, 60)).toEqual([
      [5, 'none'],
      [35, 'back'],
    ]);
    expect(day(40, 60).filter(x => x[1] === 'none')).toEqual([
      [5, 'none'],
      [90, 'none'],
    ]);
    // More than two hours away, twenty minutes back: 18 messages before.
    expect(day(130, 150).map(x => x[0])).toEqual([5, 140, 180, 290, 420, 440]);
    // Two days later the first one counts again.
    const twice = [0, 2880].flatMap(d =>
      every5(d, d + 60).map(m =>
        m < d + 20
          ? look(m, [
              meter({
                problem: 'unavailable',
                sinceMs: T0 + d * MIN,
                failed: m > d,
              }),
            ])
          : look(m, [meter({ w: m })])
      )
    );
    expect(runs(twice).said.map(x => x[0])).toEqual([5, 30, 2885, 2910]);
  });

  it('two that failed: since the last of them; one that works is enough', () => {
    const off = (id: string, since: number, failed = true) =>
      meter({
        id,
        name: id,
        problem: 'unavailable',
        sinceMs: T0 + since * MIN,
        failed,
      });
    const both = look(20, [off('p1', 0), off('p2', 12)]);
    expect(noGridStep(NOTHING_KEPT, both)).toMatchObject({
      tell: 'none',
      now: { since: T0 + 12 * MIN },
    });
    // The second one is not sure yet.
    const wait = look(15, [off('p1', 0), off('p2', 12, false)]);
    expect(noGridStep(NOTHING_KEPT, wait)).toMatchObject({
      tell: null,
      now: null,
    });
    const one = look(20, [off('p1', 0), meter({ id: 'p2' })]);
    expect(noGridStep(NOTHING_KEPT, one).now).toBeNull();
    // Without a meter chosen there is none to miss.
    expect(noGridStep(NOTHING_KEPT, look(20, [])).tell).toBeNull();
  });

  it('gone from Homey is another why; not right after the app started', () => {
    const gone = meter({ problem: 'unavailable', sinceMs: T0, failed: true });
    const at = (min: number, startMs: number) =>
      noGridStep(
        NOTHING_KEPT,
        look(min, [gone], { here: new Set(['p2']), startMs })
      );
    expect(at(8, T0)).toMatchObject({ tell: null, now: null });
    expect(at(10, T0)).toMatchObject({
      tell: 'none',
      now: { meters: [{ why: 'gone', w: null }] },
    });
    // Homey said that the user only does not share it with the app.
    const here = new Set(['p2']);
    const hidden = new Set(['p1']);
    expect(
      noGridStep(NOTHING_KEPT, look(20, [gone], { here, hidden })).now!.meters
    ).toMatchObject([{ id: 'p1', why: 'hidden' }]);
    // Shared again, and out of reach: that is what is wrong now.
    expect(
      noGridStep(NOTHING_KEPT, look(20, [gone], { hidden })).now!.meters
    ).toMatchObject([{ id: 'p1', why: 'unavailable' }]);
  });

  it('kept over a restart; anything else is nothing kept', () => {
    const kept = { ...NOTHING_KEPT, sinceMs: 5, toldMs: 7 };
    expect(readNoGrid(keptNoGrid(kept))).toEqual(kept);
    const more = { ...kept, times: 2, still: { p1: 0 } };
    expect(readNoGrid(keptNoGrid(more))).toEqual(more);
    expect(readNoGrid('{"still":{"p1":"x"}}')).toEqual(NOTHING_KEPT);
    expect(keptNoGrid(NOTHING_KEPT)).toBe('');
    for (const raw of [null, '', '{', '[]', '7', '{"sinceMs":"x"}']) {
      expect(readNoGrid(raw), `${raw}`).toEqual(NOTHING_KEPT);
    }
    // The clock was set back: not for hours "good since tomorrow".
    const ahead = { ...kept, goodMs: T0 + 500 * MIN };
    const s = noGridStep(ahead, look(0, [meter()]));
    expect(s.kept.goodMs).toBe(T0);
  });
});

describe('0.7.2: the words of it', () => {
  const now: NoGrid = {
    since: T0,
    own: false,
    meters: [{ id: 'p1', name: 'P1-meter', why: 'unavailable', w: null }],
  };
  const NOW = T0 + 8 * MIN;

  it('in Dutch: what is missing, that it goes on, and what to do', () => {
    expect(noGridText(now, false, NOW, AMS, 'nl')).toBe(
      'Let op: de app heeft sinds 02:00 geen netmeting. P1-meter is niet bereikbaar. De app gaat gewoon door met het plan voor de accu, maar ziet nu niet of er te veel stroom uit het net komt. Kijk of de meter stroom en wifi heeft, of kies een andere bij Instellen, Meters en zon. Zodra er weer gemeten wordt, hoor je het.'
    );
    expect(noGridText(now, true, NOW, AMS, 'nl')).toContain(
      'te veel stroom uit het net komt, en vlakt geen pieken af.'
    );
    const hangs: NoGrid = {
      ...now,
      meters: [
        { id: 'p1', name: null, why: 'stale', w: -1520 },
        { id: 'p2', name: 'Tweede', why: 'no_value', w: null },
      ],
    };
    // Told the next day: with the day.
    expect(noGridText(hangs, false, NOW + 86_400_000, AMS, 'nl')).toContain(
      'sinds donderdag 17-12 om 02:00 geen netmeting. De netmeter geeft steeds dezelfde waarde (−1.520 W) en Tweede geeft geen waarde.'
    );
    const gone: NoGrid = {
      ...now,
      meters: [{ id: 'p1', name: 'P1-meter', why: 'gone', w: null }],
    };
    expect(noGridText(gone, false, NOW, AMS, 'nl')).toContain(
      'Weg of vervangen? Kies een andere bij Instellen, Meters en zon.'
    );
    // Only not shared with the app: put right in Homey, not by another choice.
    const p1 = { id: 'p1', name: 'P1-meter', why: 'hidden', w: null } as const;
    const shut: NoGrid = { ...now, meters: [p1] };
    expect(noGridText(shut, false, NOW, AMS, 'nl')).toBe(
      'Let op: de app heeft sinds 02:00 geen netmeting. De app mag P1-meter niet meer zien, want je deelt hem niet met deze app. De app gaat gewoon door met het plan voor de accu, maar ziet nu niet of er te veel stroom uit het net komt. Deel hem weer in Homey, bij de instellingen van deze app, onder Apprechten. Zodra er weer gemeten wordt, hoor je het.'
    );
    const both: NoGrid = { ...shut, meters: [p1, now.meters[0]!] };
    expect(noGridText(both, false, NOW, AMS, 'en')).toContain(
      'Check that the meter has power and wifi, or choose another one under Set up, Meters and sun. Share P1-meter again in Homey, in the settings of this app, under Permissions.'
    );
    expect(gridBackText({ name: 'P1-meter' }, T0, NOW, AMS, 'nl')).toBe(
      'De netmeting is er weer: P1-meter meet sinds 02:00. De app let weer op te veel stroom uit het net.'
    );
    // Schaduw by now: there the app does not watch the grid.
    expect(gridBackText({ name: 'P1-meter' }, T0, NOW, AMS, 'nl', false)).toBe(
      'De netmeting is er weer: P1-meter meet sinds 02:00.'
    );
  });

  it('in English, and in the playful tone with one mark', () => {
    expect(noGridText({ ...now, own: true }, true, NOW, AMS, 'en')).toBe(
      'Please note: the app has had no grid reading since 02:00. P1-meter cannot be reached. The app simply carries on with the plan for the battery, and meanwhile looks at what the battery itself reads from the smart meter. Check that the meter has power and wifi, or choose another one under Set up, Meters and sun. You will hear as soon as there is a reading again.'
    );
    expect(gridBackText({ name: null }, T0, NOW, AMS, 'en')).toBe(
      'The grid reading has been back since 02:00. The app watches for too much power from the grid again.'
    );
    // What the battery reads itself: in words, never the name of the battery.
    const own: NoGrid = {
      ...now,
      meters: [
        { id: 'b', name: null, battery: true, why: 'no_value', w: null },
      ],
    };
    expect(noGridText(own, false, NOW, AMS, 'en')).toContain(
      'The grid reading of the home battery gives no value.'
    );
    expect(noGridText(own, false, NOW, AMS, 'nl')).toContain(
      'De netmeting van de thuisaccu geeft geen waarde.'
    );
    expect(
      gridBackText({ name: 'X', battery: true }, T0, NOW, AMS, 'nl')
    ).toMatch(/^Sinds 02:00 is de netmeting er weer\. De app let/);
    for (const lang of ['nl', 'en'] as const) {
      setTone('fun');
      const fun = [
        noGridText(now, false, NOW, AMS, lang),
        gridBackText({ name: 'P1-meter' }, T0, NOW, AMS, lang),
      ];
      expect(fun[0]).toMatch(/ ⚠️$/);
      expect(fun[1]).toMatch(/ 💡$/);
      expect(fun[0]).toContain('P1-meter');
    }
  });
});
