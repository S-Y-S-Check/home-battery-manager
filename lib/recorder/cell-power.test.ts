import { describe, expect, it } from 'vitest';
import { derive } from '../protocol/telemetry';
import type { EnergyFrame } from '../types';
import sunpuraPvAndAc from '../../test/fixtures/sunpura-pv-and-ac.json';
import tsunDischarging from '../../test/fixtures/tsun-discharging.json';
import { CELLS_MAX_AGE_MS, cellPowerNow } from './cell-power';

const NOW = 1_796_000_000_000;
const reading = (frame: unknown, ageMs = 5000) => ({
  telemetry: derive(frame as EnergyFrame, 50),
  lastGoodPollAtMs: NOW - ageMs,
});

describe('power of the cells, as the battery says (0.4.27)', () => {
  it('takes both fields from the data the app reads anyway', () => {
    expect(cellPowerNow([reading(sunpuraPvAndAc.last_poll)], NOW)).toEqual({
      chargeW: 421,
      dischargeW: 0,
    });
    expect(cellPowerNow([reading(tsunDischarging.last_poll)], NOW)).toEqual({
      chargeW: 0,
      dischargeW: 567,
    });
  });

  it('is empty without a battery, without the fields and when too old', () => {
    const none = { chargeW: null, dischargeW: null };
    expect(cellPowerNow([], NOW)).toEqual(none);
    const bare = { SSumInfoList: { TotalGridOutputPower: -300 } };
    expect(cellPowerNow([reading(bare)], NOW)).toEqual(none);
    expect(
      cellPowerNow(
        [reading(sunpuraPvAndAc.last_poll, CELLS_MAX_AGE_MS + 1)],
        NOW
      )
    ).toEqual(none);
    expect(
      cellPowerNow([{ telemetry: null, lastGoodPollAtMs: null }], NOW)
    ).toEqual(none);
  });

  it('adds several batteries up, only when all of them report', () => {
    const s = reading(sunpuraPvAndAc.last_poll);
    expect(cellPowerNow([s, s], NOW).chargeW).toBe(842);
    expect(
      cellPowerNow([s, { telemetry: null, lastGoodPollAtMs: NOW }], NOW).chargeW
    ).toBeNull();
  });
});
