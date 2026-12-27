import { describe, expect, it } from 'vitest';
import { darkBetween, sunElevation } from './sun';

// Amsterdam; sunrise and sunset are the moments the sun's centre is 0.833°
// below the horizon (refraction and radius), as almanacs give them.
const AMS = { lat: 52.37, lon: 4.9 };

function crossing(
  lat: number,
  lon: number,
  fromS: number,
  toS: number,
  rising: boolean
): number {
  let prev = sunElevation(lat, lon, fromS);
  for (let t = fromS + 60; t <= toS; t += 60) {
    const el = sunElevation(lat, lon, t);
    if (rising ? prev < -0.833 && el >= -0.833 : prev >= -0.833 && el < -0.833)
      return t;
    prev = el;
  }
  return NaN;
}

describe('sunElevation', () => {
  it('gives the height at noon on the longest day (90 − 52.37 + 23.44)', () => {
    let max = -90;
    const day = Date.parse('2026-06-21T00:00:00Z') / 1000;
    for (let t = day; t < day + 86400; t += 60) {
      max = Math.max(max, sunElevation(AMS.lat, AMS.lon, t));
    }
    expect(max).toBeGreaterThan(60.8);
    expect(max).toBeLessThan(61.3);
  });

  it('puts sunrise and sunset in Amsterdam on 10-12 at ± 08:39 and 16:27', () => {
    const day = Date.parse('2026-12-10T00:00:00Z') / 1000;
    const rise = crossing(AMS.lat, AMS.lon, day, day + 43200, true);
    const set = crossing(AMS.lat, AMS.lon, day + 43200, day + 86400, false);
    // 07:39Z and 15:27Z (CET = UTC + 1), within four minutes.
    expect(
      Math.abs(rise - Date.parse('2026-12-10T07:39:00Z') / 1000)
    ).toBeLessThan(240);
    expect(
      Math.abs(set - Date.parse('2026-12-10T15:27:00Z') / 1000)
    ).toBeLessThan(240);
  });
});

describe('darkBetween', () => {
  it('is true for a quarter at night and false around noon', () => {
    const night = Date.parse('2026-12-10T20:00:00Z') / 1000;
    const noon = Date.parse('2026-12-10T11:30:00Z') / 1000;
    expect(darkBetween(AMS.lat, AMS.lon, night, night + 900)).toBe(true);
    expect(darkBetween(AMS.lat, AMS.lon, noon, noon + 900)).toBe(false);
  });

  it('is false as soon as part of the span sees the sun (sunrise)', () => {
    const t = Date.parse('2026-12-10T07:35:00Z') / 1000;
    expect(darkBetween(AMS.lat, AMS.lon, t, t + 900)).toBe(false);
  });
});
