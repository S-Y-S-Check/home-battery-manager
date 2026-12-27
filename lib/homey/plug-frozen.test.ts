import { describe, expect, it } from 'vitest';
import { parsePlugs, type PlugReading } from '../protocol/plugs';
import {
  PLUG_FROZEN_MS,
  checkFrozen,
  clockTime,
  parseFreezeTrack,
  type PlugFreezeTrack,
} from './plug-state';

/**
 * 0.5.1: values that no longer move. The frames below are shaped like what
 * the battery sent on 17-12 (field names as on this firmware; the serial is
 * made up): a kettle on the plug, and after the plug was set to "http" in
 * the vendor app, the same 455.2 W again and again.
 */

const MIN = 60_000;
// 17-12-2026 21:04:00 in the Netherlands (CET, UTC+1).
const T0 = Date.UTC(2026, 11, 17, 20, 4, 0);
const POLL_MS = 10_000;

interface Sample {
  atMs: number;
  power: number;
  energy: number | null;
  ageMs?: number;
  vol?: number;
}

function frame(sample: Sample): PlugReading {
  const entry: Record<string, unknown> = {
    DevAddr: 101,
    PlugSN: 'TESTPLUG01',
    PlugStatus: 1,
    PlugActvePower: sample.power,
    DataStale: 0,
    DataAgeMs: sample.ageMs ?? 1000,
  };
  if (sample.energy !== null) entry.PlugElectricity = sample.energy;
  if (sample.vol !== undefined) entry.PlugVol = sample.vol;
  const [plug] = parsePlugs({ PlugInfoList: [entry] });
  return plug!;
}

interface Step {
  atMs: number;
  frozen: boolean;
  track: PlugFreezeTrack | null;
}

/** Feeds the samples in order, as the device does, and records each verdict. */
function run(samples: Sample[], start: PlugFreezeTrack | null = null): Step[] {
  let track = start;
  return samples.map(sample => {
    const check = checkFrozen(track, frame(sample), sample.atMs);
    track = check.track;
    return { atMs: sample.atMs, frozen: check.frozen, track: check.track };
  });
}

/** One sample every poll from `fromMs` for `minutes`, by `value(i)`. */
function series(
  fromMs: number,
  minutes: number,
  value: (i: number) => Omit<Sample, 'atMs'>
): Sample[] {
  const count = Math.round((minutes * MIN) / POLL_MS);
  return Array.from({ length: count }, (_, i) => ({
    atMs: fromMs + i * POLL_MS,
    ...value(i),
  }));
}

// The kettle evening: idle at 0 W, about 1 980 W for a minute and a half
// with its energy rising, then stuck at 455.2 W with the energy standing
// still, from 21:07 on.
const IDLE = series(T0, 1, () => ({ power: 0, energy: 12.31 }));
const KETTLE = series(T0 + 1 * MIN, 1.5, i => ({
  power: [1978.4, 1981.2, 1979.9, 1982.6, 1980.3][i % 5]!,
  energy: Math.round((12.31 + i * 0.0055) * 100) / 100,
}));
const STUCK_FROM = T0 + 3 * MIN;
const STUCK = series(STUCK_FROM, 15, () => ({ power: 455.2, energy: 12.36 }));

describe('checkFrozen on the kettle evening', () => {
  const steps = run([...IDLE, ...KETTLE, ...STUCK]);

  it('never calls the idle plug or the kettle frozen', () => {
    const before = steps.filter(
      step => step.atMs < STUCK_FROM + PLUG_FROZEN_MS
    );
    expect(before.some(step => step.frozen)).toBe(false);
  });

  it('calls the stuck value frozen ten minutes after it first came', () => {
    const first = steps.find(step => step.frozen);
    expect(first?.atMs).toBe(STUCK_FROM + PLUG_FROZEN_MS);
    expect(first?.track?.sinceMs).toBe(STUCK_FROM);
    expect(steps.at(-1)?.frozen).toBe(true);
  });

  it('says since when, on the Homey clock', () => {
    const first = steps.find(step => step.frozen);
    expect(clockTime(first!.track!.sinceMs, 'Europe/Amsterdam')).toBe('21:07');
  });

  it('is back to normal on the next new value', () => {
    const last = steps.at(-1)!.track;
    const after = run(
      [{ atMs: STUCK_FROM + 16 * MIN, power: 3.1, energy: 12.36 }],
      last
    );
    expect(after[0]).toMatchObject({ frozen: false });
    expect(after[0]!.track?.sinceMs).toBe(STUCK_FROM + 16 * MIN);
  });

  it('is back to normal when only the energy moves on', () => {
    const last = steps.at(-1)!.track;
    const after = run(
      [{ atMs: STUCK_FROM + 16 * MIN, power: 455.2, energy: 12.37 }],
      last
    );
    expect(after[0]!.frozen).toBe(false);
  });

  it('notes whether the age field moved while the values stood still', () => {
    expect(steps.at(-1)!.track?.ageMoved).toBe(false);
    const moving = run(
      series(STUCK_FROM, 11, i => ({
        power: 455.2,
        energy: 12.36,
        ageMs: 1000 + (i % 3) * 400,
      }))
    );
    expect(moving.at(-1)).toMatchObject({ frozen: true });
    expect(moving.at(-1)!.track?.ageMoved).toBe(true);
  });
});

describe('checkFrozen with a real load', () => {
  it('leaves a small constant load with small changes alone for hours', () => {
    const steps = run(
      series(T0, 120, i => ({
        power: [3.2, 3.2, 3.1, 3.2, 3.3, 3.2][i % 6]!,
        // At 3 W a counter in hundredths of a kWh stands still for hours.
        energy: 5.02,
      }))
    );
    expect(steps.some(step => step.frozen)).toBe(false);
  });

  // Review fix: the rule reads PlugActvePower as sent. The device shows
  // 6.0 W throughout (rounded to a tenth), but the plug sends hundredths
  // that move: a live plug, not a battery repeating an old frame.
  it('counts a change below a tenth of a watt as a change', () => {
    const steps = run(
      series(T0, 60, i => ({
        power: [6.02, 6.04, 6.03, 6.01][i % 4]!,
        energy: 5.02,
      }))
    );
    expect(steps.every(step => step.track !== null)).toBe(true);
    expect(steps.some(step => step.frozen)).toBe(false);
  });

  it('still calls a repeated value with hundredths frozen', () => {
    const steps = run(series(T0, 11, () => ({ power: 455.23, energy: 12.36 })));
    expect(steps.at(-1)!.frozen).toBe(true);
    expect(steps.at(-1)!.track?.powerW).toBe(455.23);
  });

  // 0.6.9: 6 W on a counter in tenths of a kWh: the first step takes 17 hours.
  it('leaves a small steady load alone while its voltage moves', () => {
    const steps = run(
      series(T0, 120, i => ({
        power: 6,
        energy: 23.4,
        vol: 2440 + (Math.floor(i / 50) % 3),
      }))
    );
    expect(steps.some(step => step.frozen)).toBe(false);
  });

  it('calls it frozen when the voltage stands still as well', () => {
    const steps = run(
      series(T0, 11, () => ({ power: 6, energy: 23.4, vol: 2440 }))
    );
    expect(steps.find(step => step.frozen)?.atMs).toBe(T0 + PLUG_FROZEN_MS);
    const next = { power: 6, energy: 23.4, vol: 2441 };
    const [after] = run(
      [{ atMs: T0 + 12 * MIN, ...next }],
      steps.at(-1)!.track
    );
    expect(after!.frozen).toBe(false);
  });

  it('leaves a steady power alone while its energy rises', () => {
    const steps = run(
      series(T0, 60, i => ({
        power: 1000,
        energy: Math.round((8 + i * 0.0028) * 100) / 100,
      }))
    );
    expect(steps.some(step => step.frozen)).toBe(false);
  });

  it('never calls a plug at exactly 0 W frozen', () => {
    const steps = run(series(T0, 240, () => ({ power: 0, energy: 7.5 })));
    expect(steps.some(step => step.frozen)).toBe(false);
    expect(steps.every(step => step.track === null)).toBe(true);
  });

  it('starts again after a 0 W reading', () => {
    const steps = run([
      ...series(T0, 9, () => ({ power: 20, energy: 1 })),
      { atMs: T0 + 9 * MIN, power: 0, energy: 1 },
      ...series(T0 + 9 * MIN + POLL_MS, 9, () => ({ power: 20, energy: 1 })),
    ]);
    expect(steps.some(step => step.frozen)).toBe(false);
  });

  it('compares the power alone when the frame has no energy', () => {
    const steps = run(series(T0, 11, () => ({ power: 60, energy: null })));
    expect(steps.at(-1)!.frozen).toBe(true);
    expect(steps.at(-1)!.track?.energy).toBeNull();
  });

  it('starts again when the clock goes back', () => {
    const track: PlugFreezeTrack = {
      powerW: 455.2,
      energy: 12.36,
      sinceMs: T0 + 60 * MIN,
      dataAgeMs: 1000,
      ageMoved: false,
    };
    const [step] = run([{ atMs: T0, power: 455.2, energy: 12.36 }], track);
    expect(step!.frozen).toBe(false);
    expect(step!.track?.sinceMs).toBe(T0);
  });

  it('ignores a reading without a power', () => {
    const plug = { ...frame({ atMs: T0, power: 1, energy: 1 }), powerW: null };
    expect(checkFrozen(null, plug, T0)).toEqual({ frozen: false, track: null });
  });
});

describe('parseFreezeTrack', () => {
  const track: PlugFreezeTrack = {
    powerW: 455.2,
    energy: 12.36,
    sinceMs: T0,
    dataAgeMs: 1000,
    ageMoved: true,
  };

  it('reads back what the device stored', () => {
    expect(parseFreezeTrack(JSON.parse(JSON.stringify(track)))).toEqual(track);
    expect(
      parseFreezeTrack({ ...track, energy: null, dataAgeMs: null })
    ).toEqual({ ...track, energy: null, dataAgeMs: null });
  });

  it('restarts a stuck value at once after a restart', () => {
    const restored = parseFreezeTrack(track);
    const [step] = run(
      [{ atMs: T0 + 11 * MIN, power: 455.2, energy: 12.36 }],
      restored
    );
    expect(step!.frozen).toBe(true);
    expect(step!.track?.sinceMs).toBe(T0);
  });

  // 0.6.9: stored by 0.6.8, which knew no voltage.
  it('a track without a voltage still holds, and learns it from the first frame', () => {
    const old = parseFreezeTrack(track);
    expect(old).not.toHaveProperty('voltage');
    const frame = { power: 455.2, energy: 12.36 };
    const steps = run(
      [
        { atMs: T0 + 11 * MIN, ...frame, vol: 2440 },
        { atMs: T0 + 12 * MIN, ...frame, vol: 2440 },
        { atMs: T0 + 13 * MIN, ...frame, vol: 2441 },
      ],
      old
    );
    expect(steps.map(step => step.frozen)).toEqual([true, true, false]);
    const kept = { ...track, voltage: 2440 };
    expect(parseFreezeTrack(JSON.parse(JSON.stringify(kept)))).toEqual(kept);
  });

  it.each([
    ['nothing', undefined],
    ['null', null],
    ['text', 'frozen'],
    ['a list', [1, 2]],
    ['no power', { ...track, powerW: undefined }],
    ['0 W', { ...track, powerW: 0 }],
    ['power as text', { ...track, powerW: '455.2' }],
    ['no time', { ...track, sinceMs: undefined }],
    ['NaN time', { ...track, sinceMs: Number.NaN }],
    ['energy as text', { ...track, energy: '12.36' }],
  ])('reads %s as no track', (_label, stored) => {
    expect(parseFreezeTrack(stored)).toBeNull();
  });

  it('defaults the diagnostic fields', () => {
    expect(
      parseFreezeTrack({ powerW: 5, energy: 1, sinceMs: T0, dataAgeMs: 'x' })
    ).toEqual({
      powerW: 5,
      energy: 1,
      sinceMs: T0,
      dataAgeMs: null,
      ageMoved: false,
    });
  });
});

describe('clockTime', () => {
  it('shows hours and minutes on the given zone', () => {
    expect(
      clockTime(Date.UTC(2026, 11, 17, 20, 7, 42), 'Europe/Amsterdam')
    ).toBe('21:07');
    expect(clockTime(Date.UTC(2026, 6, 1, 23, 5), 'Europe/Amsterdam')).toBe(
      '01:05'
    );
  });

  it('falls back to UTC for a zone it does not know', () => {
    expect(clockTime(Date.UTC(2026, 11, 17, 20, 7), 'Not/AZone')).toBe('20:07');
  });

  it('gives a placeholder for a time that is not a number', () => {
    expect(clockTime(Number.NaN, 'Europe/Amsterdam')).toBe('--:--');
  });
});
