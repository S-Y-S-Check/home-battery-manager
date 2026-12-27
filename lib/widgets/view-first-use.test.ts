import { describe, expect, it } from 'vitest';
import type { ShadowStatus } from '../ems/shadow';
import { planWidget } from './view';

describe('the plan widget knows the wait for the first plan (P20)', () => {
  const base = {
    nowMs: Date.parse('2026-12-15T13:00:00Z'),
    timeZone: 'Europe/Amsterdam',
    now: null,
    measured: [],
    evaluation: [],
    solar: null,
    solarMeasuredKwh: null,
  };
  it('true only with the code profile_wait', () => {
    const st = (errorCode: string | null) =>
      ({ errorCode, lastError: 'x' }) as unknown as ShadowStatus;
    expect(
      planWidget({ ...base, status: st('profile_wait') }).firstPlanWait
    ).toBe(true);
    expect(planWidget({ ...base, status: st('no_prices') }).firstPlanWait).toBe(
      false
    );
    expect(planWidget({ ...base, status: null }).firstPlanWait).toBe(false);
  });
});
