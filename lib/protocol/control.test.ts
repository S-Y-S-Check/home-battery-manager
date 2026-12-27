import { describe, expect, it } from 'vitest';
import {
  compareVerify,
  planMaxSoc,
  planMinSoc,
  planSetpoint,
  planWorkMode,
  wholeWatts,
  workModeFromRegisters,
  type ControlPayload,
} from './control';
import { BRAND_LABELS, type OrderBase } from './brands';
import { decodeSlot } from './slot';
import type { BrandId } from '../types';
import {
  REG_AI_SMART_CHARGE,
  REG_AI_SMART_DISC,
  REG_CONTROL_TIME1,
  REG_CUSTOM_MODE,
  REG_MAX_FEED_POWER,
  REG_MAX_SOC,
  REG_MIN_SOC,
  REG_SCHEDULE_MODE,
} from './registers';

const limits = { maxChargeW: 800, maxDischargeW: 800 };

describe('planSetpoint', () => {
  it('does not include 3039 at or below the 800W default', () => {
    const plan = planSetpoint({
      targetPowerW: 500,
      brand: 'jet',
      limits,
      hasStorageList: true,
      minSoc: 10,
      maxSoc: 90,
    });
    expect(plan.payload[REG_MAX_FEED_POWER]).toBeUndefined();
  });

  it('includes 3039 only when a limit exceeds 800W', () => {
    const plan = planSetpoint({
      targetPowerW: 500,
      brand: 'jet',
      limits: { maxChargeW: 2400, maxDischargeW: 800 },
      hasStorageList: true,
      minSoc: 10,
      maxSoc: 90,
    });
    expect(plan.payload[REG_MAX_FEED_POWER]).toBe('2400');
  });

  // 0.6.7: 3039 is the maximum charging power (the maker, 22-12-2026).
  // Only for the brand that document is about: the others were seen to use it
  // for discharging too (docs/protocol.md).
  const write =
    (brand: BrandId) =>
    (maxChargeW: number, maxDischargeW: number, targetPowerW = -900) =>
      planSetpoint({
        targetPowerW,
        brand,
        limits: { maxChargeW, maxDischargeW },
        hasStorageList: true,
        minSoc: 10,
        maxSoc: 90,
      }).payload[REG_MAX_FEED_POWER];

  it('Sunpura: 3039 from the charge limit, never from a higher discharge limit', () => {
    const sunpura = write('sunpura');
    expect(sunpura(1200, 2400)).toBe('1200');
    expect(sunpura(1200, 2400, 500)).toBe('1200');
    // At or below the default nothing is written, whatever the other limit.
    expect(sunpura(800, 2400)).toBeUndefined();
    expect(sunpura(500, 2400, 0)).toBeUndefined();
    expect(sunpura(801, 2400)).toBe('801');
  });

  it.each(
    (Object.keys(BRAND_LABELS) as BrandId[]).filter(b => b !== 'sunpura')
  )('%s: 3039 stays the larger of the two, as until 0.6.6', brand => {
    const other = write(brand);
    expect(other(1000, 2400)).toBe('2400');
    expect(other(800, 2400, 500)).toBe('2400');
    expect(other(2400, 1000)).toBe('2400');
    expect(other(800, 800)).toBeUndefined();
  });

  it('writes the same bytes as before for a battery that charges faster than it discharges', () => {
    const bytes = (targetPowerW: number): string =>
      JSON.stringify(
        planSetpoint({
          targetPowerW,
          brand: 'sunpura',
          limits: { maxChargeW: 2400, maxDischargeW: 1100 },
          hasStorageList: true,
          minSoc: 10,
          maxSoc: 100,
        }).payload
      );
    // Taken from 0.6.6.
    expect(bytes(2400)).toBe(
      '{"3000":"1","3003":"1,00:00,23:59,-2400,0,6,5,0,0,100,10","3020":"6","3021":"0","3022":"0","3030":"1","3039":"2400"}'
    );
    expect(bytes(-1100)).toBe(
      '{"3000":"1","3003":"1,00:00,23:59,1100,0,6,5,0,0,100,10","3020":"6","3021":"0","3022":"0","3030":"1","3039":"2400"}'
    );
    expect(bytes(0)).toBe(
      '{"3000":"1","3003":"0,00:00,00:00,0,0,0,0,0,0,100,10","3020":"6","3021":"0","3022":"0","3030":"1","3039":"2400"}'
    );
  });

  it('clamps asymmetrically per direction', () => {
    const asymLimits = { maxChargeW: 500, maxDischargeW: 2000 };

    const charge = planSetpoint({
      targetPowerW: 800,
      brand: 'jet',
      limits: asymLimits,
      hasStorageList: true,
      minSoc: 10,
      maxSoc: 90,
    });
    expect(charge.clamped).toBe(true);
    expect(charge.powerW).toBe(500);

    const discharge = planSetpoint({
      targetPowerW: -800,
      brand: 'jet',
      limits: asymLimits,
      hasStorageList: true,
      minSoc: 10,
      maxSoc: 90,
    });
    expect(discharge.clamped).toBe(false);
    expect(discharge.powerW).toBe(800);
  });

  it('does not clamp a value under the limit', () => {
    const plan = planSetpoint({
      targetPowerW: 400,
      brand: 'jet',
      limits,
      hasStorageList: true,
      minSoc: 10,
      maxSoc: 90,
    });
    expect(plan.clamped).toBe(false);
    expect(plan.powerW).toBe(400);
  });

  it('uses 3020=3 on aeg and 3020=6 on every other brand', () => {
    const aeg = planSetpoint({
      targetPowerW: 400,
      brand: 'aeg',
      limits,
      hasStorageList: true,
      minSoc: 10,
      maxSoc: 90,
    });
    expect(aeg.payload[REG_SCHEDULE_MODE]).toBe('3');

    const jet = planSetpoint({
      targetPowerW: 400,
      brand: 'jet',
      limits,
      hasStorageList: true,
      minSoc: 10,
      maxSoc: 90,
    });
    expect(jet.payload[REG_SCHEDULE_MODE]).toBe('6');
  });

  it('resolves direction from the sign of targetPowerW', () => {
    expect(
      planSetpoint({
        targetPowerW: 400,
        brand: 'jet',
        limits,
        hasStorageList: true,
        minSoc: 10,
        maxSoc: 90,
      }).direction
    ).toBe('charge');
    expect(
      planSetpoint({
        targetPowerW: -400,
        brand: 'jet',
        limits,
        hasStorageList: true,
        minSoc: 10,
        maxSoc: 90,
      }).direction
    ).toBe('discharge');
    expect(
      planSetpoint({
        targetPowerW: 0,
        brand: 'jet',
        limits,
        hasStorageList: true,
        minSoc: 10,
        maxSoc: 90,
      }).direction
    ).toBe('idle');
  });

  it('picks field7=5 when hasStorageList is true and 4 otherwise', () => {
    const withList = planSetpoint({
      targetPowerW: 400,
      brand: 'jet',
      limits,
      hasStorageList: true,
      minSoc: 10,
      maxSoc: 90,
    });
    expect(withList.slot.split(',')[6]).toBe('5');

    const withoutList = planSetpoint({
      targetPowerW: 400,
      brand: 'jet',
      limits,
      hasStorageList: false,
      minSoc: 10,
      maxSoc: 90,
    });
    expect(withoutList.slot.split(',')[6]).toBe('4');
  });

  it('carries chargeSoc and dischargeSoc from maxSoc and minSoc into the slot', () => {
    const plan = planSetpoint({
      targetPowerW: 400,
      brand: 'jet',
      limits,
      hasStorageList: true,
      minSoc: 15,
      maxSoc: 95,
    });
    const parts = plan.slot.split(',');
    expect(parts[9]).toBe('95');
    expect(parts[10]).toBe('15');
  });
});

describe('planWorkMode', () => {
  it('self_consumption clears 3003 and enables AI charge/discharge', () => {
    const payload = planWorkMode('self_consumption', 'jet');
    expect(payload[REG_CONTROL_TIME1]).toBe('0,00:00,00:00,0,0,0,0,0,0,100,10');
    expect(payload[REG_SCHEDULE_MODE]).toBe('3');
    expect(payload[REG_AI_SMART_CHARGE]).toBe('1');
    expect(payload[REG_AI_SMART_DISC]).toBe('1');
    expect(payload[REG_CUSTOM_MODE]).toBe('0');
  });

  it('self_consumption_local writes the full set Sunpura gave, AI off', () => {
    for (const brand of ['jet', 'aeg'] as const) {
      expect(planWorkMode('self_consumption_local', brand)).toEqual({
        '3000': '1',
        '3020': '3',
        '3021': '0',
        '3022': '1',
        '3030': '0',
        '3003': '0,00:00,00:00,0,0,0,0,0,0,100,10',
      });
    }
  });

  it('self_consumption_local leaves zero export (3029) to the user', () => {
    expect(
      planWorkMode('self_consumption_local', 'jet')['3029']
    ).toBeUndefined();
  });

  it('custom disables AI and enables custom mode, without touching 3003', () => {
    const payload = planWorkMode('custom', 'jet');
    expect(payload[REG_CONTROL_TIME1]).toBeUndefined();
    expect(payload[REG_SCHEDULE_MODE]).toBe('6');
    expect(payload[REG_AI_SMART_CHARGE]).toBe('0');
    expect(payload[REG_AI_SMART_DISC]).toBe('0');
    expect(payload[REG_CUSTOM_MODE]).toBe('1');
  });

  it('custom uses 3020=3 on aeg', () => {
    expect(planWorkMode('custom', 'aeg')[REG_SCHEDULE_MODE]).toBe('3');
  });
});

describe('3020 with an own order: as the manufacturer (3) or as before (6)', () => {
  const orders = (brand: BrandId, base?: OrderBase): ControlPayload[] => [
    ...[600, -600, 0].map(
      targetPowerW =>
        planSetpoint({
          targetPowerW,
          brand,
          limits: { maxChargeW: 2400, maxDischargeW: 2400 },
          hasStorageList: true,
          minSoc: 10,
          maxSoc: 100,
          ...(base === undefined ? {} : { base }),
        }).payload
    ),
    planWorkMode('custom', brand, base),
    planWorkMode('self_consumption', brand, base),
    planWorkMode('self_consumption_local', brand, base),
  ];
  const brands = Object.keys(BRAND_LABELS) as BrandId[];

  it.each(brands)('%s: 6 is the message from 0.7.0, to the letter', brand => {
    expect(JSON.stringify(orders(brand, '6'))).toBe(
      JSON.stringify(orders(brand))
    );
  });

  it.each(brands)('%s: 3 changes 3020 of a Sunpura and nothing else', brand => {
    const before = orders(brand);
    const three = orders(brand, '3');
    if (brand !== 'sunpura') {
      expect(JSON.stringify(three)).toBe(JSON.stringify(before));
      return;
    }
    // Self-consumption had 3 already.
    expect(before.map(p => p['3020'])).toEqual(['6', '6', '6', '6', '3', '3']);
    expect(JSON.stringify(three)).toBe(
      JSON.stringify(before.map(p => ({ ...p, '3020': '3' })))
    );
  });
});

describe('workModeFromRegisters', () => {
  it('reads each mode planWorkMode writes back as that mode', () => {
    for (const mode of [
      'self_consumption',
      'self_consumption_local',
      'custom',
    ] as const) {
      const p = planWorkMode(mode, 'jet');
      expect(workModeFromRegisters(p['3021'], p['3022'], p['3030'])).toBe(mode);
    }
  });

  it('keeps the old reading for an unknown mix and for missing registers', () => {
    expect(workModeFromRegisters('0', '1', '1')).toBe('self_consumption');
    expect(workModeFromRegisters('0', '1', undefined)).toBe('self_consumption');
    expect(workModeFromRegisters(undefined, undefined, undefined)).toBe(
      'custom'
    );
  });
});

describe('planMinSoc / planMaxSoc', () => {
  it('planMinSoc returns register 3023 as a string', () => {
    expect(planMinSoc(15)).toEqual({ [REG_MIN_SOC]: '15' });
  });

  it('planMaxSoc returns register 3024 as a string', () => {
    expect(planMaxSoc(95)).toEqual({ [REG_MAX_SOC]: '95' });
  });
});

describe('compareVerify', () => {
  it('returns match: null for register 3003 regardless of content', () => {
    const expected: ControlPayload = {
      [REG_CONTROL_TIME1]: '1,00:00,23:59,-800,0,6,5,0,0,80,10',
    };
    const actual = {
      [REG_CONTROL_TIME1]: '1,00:00,23:59,-800,0,6,5,0,0,80,10 ',
    };
    const entries = compareVerify(expected, actual);
    expect(entries[0]).toEqual({
      register: REG_CONTROL_TIME1,
      expected: expected[REG_CONTROL_TIME1],
      actual: actual[REG_CONTROL_TIME1],
      match: null,
    });
  });

  it('matches other registers after trimming whitespace', () => {
    const expected: ControlPayload = { '3000': '1' };
    const actual = { '3000': ' 1 ' };
    expect(compareVerify(expected, actual)).toEqual([
      { register: '3000', expected: '1', actual: ' 1 ', match: true },
    ]);
  });

  it('reports a mismatch when the device value differs', () => {
    const expected: ControlPayload = { '3000': '1' };
    const actual = { '3000': '0' };
    expect(compareVerify(expected, actual)).toEqual([
      { register: '3000', expected: '1', actual: '0', match: false },
    ]);
  });

  it('reports match: null when the register is absent from the readback', () => {
    const expected: ControlPayload = { '3000': '1' };
    expect(compareVerify(expected, {})).toEqual([
      { register: '3000', expected: '1', actual: undefined, match: null },
    ]);
  });
});

describe('a power with decimals from a flow (0.6.9)', () => {
  const slot = (targetPowerW: number, max = 2400): string =>
    planSetpoint({
      targetPowerW,
      brand: 'sunpura',
      limits: { maxChargeW: max, maxDischargeW: max },
      hasStorageList: true,
      minSoc: 10,
      maxSoc: 100,
    }).slot;

  it('goes to the battery in whole watts, the same for both directions', () => {
    expect(slot(1234.5)).toBe(slot(1235));
    expect(slot(-1234.5)).toBe(slot(-1235));
    expect(slot(-1234.4)).toBe(slot(-1234));
    expect(decodeSlot(slot(1234.5))).toEqual({
      direction: 'charge',
      powerW: 1235,
    });
    expect(slot(0.3)).toBe(slot(0));
    expect(wholeWatts(-0.3)).toBe(0);
    expect(Object.is(wholeWatts(-0.3), -0)).toBe(false);
  });

  it('leaves whole powers as they were', () => {
    for (const w of [-2400, -801, -1, 0, 1, 555, 2400]) {
      expect(wholeWatts(w)).toBe(w);
    }
  });
});
