import { describe, expect, it } from 'vitest';
import {
  applyControlRead,
  emptyControlWatch,
  type ControlWatchRecord,
} from './control-history';
import {
  EMPTY_FOREIGN,
  foreignChange,
  foreignStep,
  isForeign,
  readForeignMeta,
  scheduleNow,
  sunpuraStyle,
  SUNPURA_MODES,
  validOver,
} from './control-foreign';
import { MODE_NAMES } from './control-periods';
import { controlSettingsFrom } from './control-settings';

/**
 * 0.5.5 (the maker, 18-12: the battery carries out the last valid plan it
 * received): a schedule Sunpura sends while Live steers is told once; in
 * Shadow nothing is told, the page only shows the schedule.
 */

const T = Date.parse('2026-12-18T09:40:00.000Z');
const HOUR = 3_600_000;

/** A day schedule as Sunpura AI sends it (modes 0, 1 and 3). */
function sunpura(day: number): Record<string, string> {
  const out: Record<string, string> = {
    EnergyManagement: '1',
    PeriodValidTimestamp: `2026-12-${String(day).padStart(2, '0')} 00:00:00`,
  };
  for (let i = 1; i <= 16; i++) {
    out[`PowerControlPeriod${i}`] =
      i === 1
        ? '1,0:0,6:59,0,2400,1,100,10'
        : i === 2
          ? '1,7:0,16:59,0,0,3,100,10'
          : i === 3
            ? '1,17:0,22:59,0,0,0,100,10'
            : '0,0:0,0:0,0,0,0,100,10';
  }
  return out;
}

/** All periods off (for instance once Sunpura AI is turned off). */
function empty(day: number): Record<string, string> {
  const out = sunpura(day);
  for (let i = 1; i <= 3; i++) {
    out[`PowerControlPeriod${i}`] = '0,0:0,0:0,0,0,0,100,10';
  }
  return out;
}

/** One period in another mode (no Sunpura AI style). */
function other(day: number): Record<string, string> {
  const out = empty(day);
  out.PowerControlPeriod1 = '1,1:0,2:0,0,4000,7,100,10';
  return out;
}

function read(
  record: ControlWatchRecord,
  f: Record<string, string>,
  at: number
): ControlWatchRecord {
  const r = controlSettingsFrom(
    { response: 'EnergycontrolparametersList', fields: f, responseKeys: [] },
    new Date(at).toISOString()
  );
  return applyControlRead(record, r, 'bat-1', { startMs: at, waitMs: 400 })
    .record;
}

describe('sunpuraStyle and scheduleNow', () => {
  it('a period in use with mode 0, 1 or 3', () => {
    const r = read(emptyControlWatch(), sunpura(19), T);
    expect(sunpuraStyle(r.changes[0]!.active)).toBe(true);
    const o = read(emptyControlWatch(), other(19), T);
    expect(sunpuraStyle(o.changes[0]!.active)).toBe(false);
    expect(sunpuraStyle([['PowerControlPeriod1', 'garbage']])).toBe(false);
  });

  it('0.6.7: every mode with a name counts, so 2 and 4 too', () => {
    expect(SUNPURA_MODES.map(String)).toEqual(Object.keys(MODE_NAMES));
    for (const [mode, is] of [
      [2, true],
      [4, true],
      [5, false],
      [6, false],
      [7, false],
    ] as const) {
      expect(
        sunpuraStyle([['PowerControlPeriod1', `1,1:0,2:0,0,0,${mode},90,10`]]),
        String(mode)
      ).toBe(is);
    }
    // Off is not in use.
    expect(
      sunpuraStyle([['PowerControlPeriod1', '0,1:0,2:0,0,0,2,90,10']])
    ).toBe(false);
  });

  it('the newest read: when, until when, periods in use, whose style', () => {
    expect(scheduleNow(null, '2026-12-18 10:40')).toBeNull();
    expect(scheduleNow(emptyControlWatch(), '2026-12-18 10:40')).toBeNull();
    const r = read(emptyControlWatch(), sunpura(19), T);
    expect(scheduleNow(r, '2026-12-18 10:40')).toEqual({
      at: new Date(T).toISOString(),
      until: '2026-12-19 00:00:00',
      over: false,
      n: 3,
      sunpura: true,
    });
    expect(scheduleNow(r, '2026-12-19 00:00')?.over).toBe(true);
  });

  it('validOver: at the local time, null without a validity', () => {
    expect(validOver('2026-12-19 00:00:00', '2026-12-18 23:59')).toBe(false);
    expect(validOver('2026-12-19 00:00:00', '2026-12-19 00:00')).toBe(true);
    expect(validOver(null, '2026-12-19 00:00')).toBeNull();
    expect(validOver('garbage', '2026-12-19 00:00')).toBeNull();
  });
});

describe('isForeign and foreignChange', () => {
  it('a new day schedule of Sunpura AI (a new validity)', () => {
    let r = read(emptyControlWatch(), sunpura(18), T);
    r = read(r, sunpura(19), T + 15 * HOUR);
    expect(isForeign(r.changes[0]!, r.changes[1]!)).toBe(true);
    expect(foreignChange(r, T)?.validUntil).toBe('2026-12-19 00:00:00');
    // Read before `afterMs`: already looked at.
    expect(foreignChange(r, T + 15 * HOUR)).toBeNull();
  });

  it('a new validity with periods in another mode counts too', () => {
    let r = read(emptyControlWatch(), other(18), T);
    r = read(r, other(19), T + HOUR);
    expect(isForeign(r.changes[0]!, r.changes[1]!)).toBe(true);
  });

  it('0.6.7: a period left on beside the command of the app is no new plan', () => {
    for (const mode of [0, 1, 2, 3, 4]) {
      const beside = (watts: number): Record<string, string> => ({
        ...empty(18),
        PowerControlPeriod1: `1,0:0,23:59,${watts},0,6,100,10`,
        PowerControlPeriod3: `1,02:00,04:00,0,0,${mode},100,10`,
      });
      let r = read(emptyControlWatch(), beside(-2400), T);
      // Every quarter another power of the app itself.
      r = read(r, beside(-1800), T + HOUR);
      expect(isForeign(r.changes[0]!, r.changes[1]!), `mode ${mode}`).toBe(
        false
      );
      // That period itself changed: somebody sent something.
      r = read(
        r,
        {
          ...beside(-1800),
          PowerControlPeriod3: `1,03:00,05:00,0,0,${mode},100,10`,
        },
        T + 2 * HOUR
      );
      expect(isForeign(r.changes[0]!, r.changes[1]!), `mode ${mode}`).toBe(
        true
      );
    }
  });

  it('an empty schedule is no plan to follow', () => {
    let r = read(emptyControlWatch(), sunpura(18), T);
    r = read(r, empty(19), T + HOUR);
    expect(isForeign(r.changes[0]!, r.changes[1]!)).toBe(false);
    expect(foreignChange(r, T)).toBeNull();
  });

  it('another field only (the same periods and validity): not foreign', () => {
    let r = read(emptyControlWatch(), sunpura(19), T);
    r = read(r, { ...sunpura(19), EnergyManagement: '2' }, T + HOUR);
    expect(r.changes).toHaveLength(2);
    expect(isForeign(r.changes[0]!, r.changes[1]!)).toBe(false);
  });

  it('the very first read counts only in Sunpura AI style', () => {
    const r = read(emptyControlWatch(), sunpura(19), T);
    expect(r.changes[0]!.first).toBe(true);
    expect(isForeign(r.changes[0]!, null)).toBe(true);
    const o = read(emptyControlWatch(), other(19), T);
    expect(isForeign(o.changes[0]!, null)).toBe(false);
  });

  it('a schedule the app wrote itself (its signature) is never foreign', () => {
    let r = read(emptyControlWatch(), sunpura(18), T);
    r = read(r, sunpura(19), T + HOUR);
    const own = [r.changes[0]!.sig];
    expect(isForeign(r.changes[0]!, r.changes[1]!, own)).toBe(false);
    expect(foreignChange(r, T, { own })).toBeNull();
  });

  it('a schedule whose validity is already over is no plan to follow', () => {
    let r = read(emptyControlWatch(), sunpura(18), T);
    r = read(r, sunpura(19), T + HOUR);
    expect(
      foreignChange(r, T, { nowLocal: '2026-12-18 23:59' })
    ).not.toBeNull();
    expect(foreignChange(r, T, { nowLocal: '2026-12-19 00:00' })).toBeNull();
  });
});

describe('foreignStep', () => {
  it('Shadow: nothing is told, ever', () => {
    let r = read(emptyControlWatch(), sunpura(18), T);
    let meta = { ...EMPTY_FOREIGN };
    let step = foreignStep(meta, r, false);
    expect(step.tell).toBeNull();
    meta = step.meta;
    r = read(r, sunpura(19), T + 15 * HOUR);
    step = foreignStep(meta, r, false);
    expect(step.tell).toBeNull();
    expect(step.meta).toEqual({
      live: false,
      seen: new Date(T + 15 * HOUR).toISOString(),
      told: null,
    });
  });

  it('Live: the schedule from before Live began is not told; a new one once', () => {
    let r = read(emptyControlWatch(), sunpura(18), T);
    // Live begins: the app takes over from the schedule there is.
    let step = foreignStep({ ...EMPTY_FOREIGN }, r, true);
    expect(step.tell).toBeNull();
    expect(step.meta.live).toBe(true);
    // Runs in between: nothing new.
    step = foreignStep(step.meta, r, true);
    expect(step.tell).toBeNull();
    // Just after midnight Sunpura AI sends the next day.
    r = read(r, sunpura(19), T + 15 * HOUR);
    step = foreignStep(step.meta, r, true);
    expect(step.tell?.validUntil).toBe('2026-12-19 00:00:00');
    expect(step.meta.told).toEqual({
      at: new Date(T + 15 * HOUR).toISOString(),
      until: '2026-12-19 00:00:00',
    });
    // The next run: not told again, still shown.
    step = foreignStep(step.meta, r, true);
    expect(step.tell).toBeNull();
    expect(step.meta.told).not.toBeNull();
    // Sunpura AI turned off: an empty schedule ends the warning.
    r = read(r, empty(20), T + 16 * HOUR);
    step = foreignStep(step.meta, r, true);
    expect(step.tell).toBeNull();
    expect(step.meta.told).toBeNull();
  });

  it('0.6.7: Live: new periods in mode 2 or 4 without a new validity, once', () => {
    for (const mode of [2, 4]) {
      const next = {
        ...empty(19),
        PowerControlPeriod2: `1,12:0,14:0,-800,0,${mode},95,10`,
      };
      let r = read(emptyControlWatch(), empty(19), T);
      let step = foreignStep({ ...EMPTY_FOREIGN }, r, true);
      r = read(r, next, T + HOUR);
      step = foreignStep(step.meta, r, true);
      expect(step.tell?.at, String(mode)).toBe(
        new Date(T + HOUR).toISOString()
      );
      expect(foreignStep(step.meta, r, true).tell).toBeNull();
      // Not while the app does not steer.
      const off = foreignStep({ ...EMPTY_FOREIGN }, r, false);
      expect(off.tell).toBeNull();
    }
    // The app's own command (mode 6) stays out of it.
    let r = read(emptyControlWatch(), empty(19), T);
    let step = foreignStep({ ...EMPTY_FOREIGN }, r, true);
    r = read(
      r,
      { ...empty(19), PowerControlPeriod1: '1,0:0,23:59,-800,0,6,100,10' },
      T + HOUR
    );
    step = foreignStep(step.meta, r, true);
    expect(step.tell).toBeNull();
  });

  it('Live, then Shadow: the warning goes', () => {
    let r = read(emptyControlWatch(), sunpura(18), T);
    let step = foreignStep({ ...EMPTY_FOREIGN }, r, true);
    r = read(r, sunpura(19), T + HOUR);
    step = foreignStep(step.meta, r, true);
    expect(step.meta.told).not.toBeNull();
    step = foreignStep(step.meta, r, false);
    expect(step.meta).toMatchObject({ live: false, told: null });
  });

  it('over a restart: what was kept is read back, and anything else is empty', () => {
    const kept = {
      live: true,
      seen: new Date(T).toISOString(),
      told: { at: new Date(T).toISOString(), until: '2026-12-19 00:00:00' },
    };
    expect(readForeignMeta(JSON.stringify(kept))).toEqual(kept);
    expect(readForeignMeta(null)).toEqual(EMPTY_FOREIGN);
    expect(readForeignMeta('{oops')).toEqual(EMPTY_FOREIGN);
    expect(readForeignMeta('{"live":1,"seen":"x","told":{"at":5}}')).toEqual(
      EMPTY_FOREIGN
    );
  });
});
