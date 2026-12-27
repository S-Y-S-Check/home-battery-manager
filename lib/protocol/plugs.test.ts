import { describe, expect, it } from 'vitest';
import {
  MAX_PLUGS,
  PLUG_POWER_LIMIT_W,
  hashPlugSerial,
  parsePlugs,
  type PlugReading,
} from './plugs';

// Field names as the battery sends them on this firmware (tab Systeem lists
// them); every value, the serial included, is made up.
const ENTRY = {
  DataAgeMs: 1200,
  DataStale: 0,
  DevAddr: 101,
  FansDevType: 4,
  PlugActvePower: 35,
  PlugCurrent: 0.16,
  PlugElectricity: 1.25,
  PlugRatePower: 3680,
  PlugSN: 'TESTPLUG01',
  PlugStatus: 1,
  PlugVol: 2301,
  IsInterconnect: 1,
  IsThirdParty: 0,
};

function only(frame: unknown): PlugReading {
  const plugs = parsePlugs(frame);
  expect(plugs).toHaveLength(1);
  return plugs[0]!;
}

describe('hashPlugSerial', () => {
  it('is short, hex and stable', () => {
    const hash = hashPlugSerial('TESTPLUG01');
    expect(hash).toMatch(/^[0-9a-f]{12}$/);
    expect(hashPlugSerial('TESTPLUG01')).toBe(hash);
  });

  it('ignores surrounding spaces, but not a different serial', () => {
    expect(hashPlugSerial('  TESTPLUG01 ')).toBe(hashPlugSerial('TESTPLUG01'));
    expect(hashPlugSerial('TESTPLUG02')).not.toBe(hashPlugSerial('TESTPLUG01'));
  });

  it('never contains the serial itself', () => {
    expect(hashPlugSerial('TESTPLUG01')).not.toContain('TESTPLUG01');
  });
});

describe('parsePlugs', () => {
  it('reads one plug as the battery reports it', () => {
    expect(only({ PlugInfoList: [ENTRY] })).toEqual({
      devAddr: 101,
      snHash: hashPlugSerial('TESTPLUG01'),
      on: true,
      powerW: 35,
      stale: false,
      dataAgeMs: 1200,
      raw: {
        activePower: 35,
        voltage: 2301,
        current: 0.16,
        energy: 1.25,
        ratedPowerW: 3680,
        interconnect: 1,
        thirdParty: 0,
        fansDevType: 4,
      },
    });
  });

  it('never carries the serial in any field', () => {
    const text = JSON.stringify(parsePlugs({ PlugInfoList: [ENTRY] }));
    expect(text).not.toContain('TESTPLUG01');
  });

  it('reads PlugStatus 0 as off', () => {
    expect(only({ PlugInfoList: [{ ...ENTRY, PlugStatus: 0 }] }).on).toBe(
      false
    );
  });

  it.each([
    ['a string 1', '1', true],
    ['a string 0', '0', false],
    ['true', true, true],
    ['false', false, false],
    ['2', 2, null],
    ['a word', 'on', null],
    ['null', null, null],
    ['missing', undefined, null],
  ] as const)('reads PlugStatus %s', (_label, value, expected) => {
    expect(only({ PlugInfoList: [{ ...ENTRY, PlugStatus: value }] }).on).toBe(
      expected
    );
  });

  it.each([
    ['1', 1, true],
    ['0', 0, false],
    ['true', true, true],
    ['false', false, false],
    ['"true"', 'true', true],
    ['"0"', '0', false],
    ['garbage', 'maybe', null],
    ['missing', undefined, null],
  ] as const)('reads DataStale %s', (_label, value, expected) => {
    expect(only({ PlugInfoList: [{ ...ENTRY, DataStale: value }] }).stale).toBe(
      expected
    );
  });

  it.each([
    ['a number', 5000, 5000],
    ['a numeric string', '250', 250],
    ['zero', 0, 0],
    ['negative', -5, null],
    ['not finite', 'NaN', null],
    ['missing', undefined, null],
  ] as const)('reads DataAgeMs %s', (_label, value, expected) => {
    expect(
      only({ PlugInfoList: [{ ...ENTRY, DataAgeMs: value }] }).dataAgeMs
    ).toBe(expected);
  });

  it('keeps a negative power within the limit (a feeding device behind it)', () => {
    expect(
      only({ PlugInfoList: [{ ...ENTRY, PlugActvePower: -120 }] }).powerW
    ).toBe(-120);
  });

  it('rounds the power to 0.1 W', () => {
    expect(
      only({ PlugInfoList: [{ ...ENTRY, PlugActvePower: 12.345 }] }).powerW
    ).toBe(12.3);
  });

  // 0.5.1 review: the check for values that stand still needs the exact one.
  it('keeps the power as sent next to the rounded one', () => {
    const plug = only({ PlugInfoList: [{ ...ENTRY, PlugActvePower: '6.04' }] });
    expect(plug.powerW).toBe(6);
    expect(plug.raw.activePower).toBe(6.04);
  });

  it.each([
    ['above the limit', PLUG_POWER_LIMIT_W + 1],
    ['far below zero', -PLUG_POWER_LIMIT_W - 1],
    ['text', 'abc'],
    ['null', null],
    ['an object', { W: 5 }],
    ['infinite', Infinity],
  ] as const)('drops an implausible power: %s', (_label, value) => {
    expect(
      only({ PlugInfoList: [{ ...ENTRY, PlugActvePower: value }] }).powerW
    ).toBeNull();
  });

  it('accepts the limit itself', () => {
    expect(
      only({ PlugInfoList: [{ ...ENTRY, PlugActvePower: PLUG_POWER_LIMIT_W }] })
        .powerW
    ).toBe(PLUG_POWER_LIMIT_W);
  });

  it('reads a DevAddr sent as text', () => {
    expect(only({ PlugInfoList: [{ ...ENTRY, DevAddr: '111' }] }).devAddr).toBe(
      111
    );
  });

  it.each([
    ['missing', undefined],
    ['null', null],
    ['negative', -1],
    ['a fraction', 1.5],
    ['text', 'plug'],
    ['empty text', ''],
  ] as const)(
    'skips an entry without a usable DevAddr: %s',
    (_label, value) => {
      expect(
        parsePlugs({ PlugInfoList: [{ ...ENTRY, DevAddr: value }] })
      ).toEqual([]);
    }
  );

  it('gives a null hash when there is no serial', () => {
    const { PlugSN: _sn, ...rest } = ENTRY;
    expect(only({ PlugInfoList: [rest] }).snHash).toBeNull();
    expect(only({ PlugInfoList: [{ ...rest, PlugSN: '  ' }] }).snHash).toBe(
      null
    );
    expect(only({ PlugInfoList: [{ ...rest, PlugSN: 42 }] }).snHash).toBe(null);
  });

  it('reads the spelling of the vendor document too (lsInterconnect)', () => {
    const { IsInterconnect: _i, IsThirdParty: _t, ...rest } = ENTRY;
    const plug = only({
      PlugInfoList: [{ ...rest, lsInterconnect: 1, lsThirdParty: 1 }],
    });
    expect(plug.raw.interconnect).toBe(1);
    expect(plug.raw.thirdParty).toBe(1);
  });

  it('gives null for raw values that are missing or not numbers', () => {
    const plug = only({
      PlugInfoList: [
        {
          DevAddr: 7,
          PlugVol: 'x',
          PlugCurrent: null,
          PlugElectricity: {},
          PlugRatePower: [],
        },
      ],
    });
    expect(plug).toEqual({
      devAddr: 7,
      snHash: null,
      on: null,
      powerW: null,
      stale: null,
      dataAgeMs: null,
      raw: {
        activePower: null,
        voltage: null,
        current: null,
        energy: null,
        ratedPowerW: null,
        interconnect: null,
        thirdParty: null,
        fansDevType: null,
      },
    });
  });

  it('sorts by DevAddr and keeps only the first of a repeated DevAddr', () => {
    const plugs = parsePlugs({
      PlugInfoList: [
        { ...ENTRY, DevAddr: 120, PlugActvePower: 1 },
        { ...ENTRY, DevAddr: 101, PlugActvePower: 2 },
        { ...ENTRY, DevAddr: 120, PlugActvePower: 3 },
      ],
    });
    expect(plugs.map(p => [p.devAddr, p.powerW])).toEqual([
      [101, 2],
      [120, 1],
    ]);
  });

  it('skips entries that are not objects', () => {
    expect(
      parsePlugs({ PlugInfoList: [null, 5, 'plug', [ENTRY], ENTRY] })
    ).toHaveLength(1);
  });

  it(`reads at most ${MAX_PLUGS} entries`, () => {
    const list = Array.from({ length: MAX_PLUGS + 10 }, (_v, i) => ({
      ...ENTRY,
      DevAddr: i,
    }));
    expect(parsePlugs({ PlugInfoList: list })).toHaveLength(MAX_PLUGS);
  });

  it.each([
    ['no list', {}],
    ['an empty list', { PlugInfoList: [] }],
    ['a list that is an object', { PlugInfoList: ENTRY }],
    ['a list that is text', { PlugInfoList: 'none' }],
    ['null', null],
    ['undefined', undefined],
    ['a number', 3],
    ['an array', [ENTRY]],
  ] as const)('gives an empty list for %s', (_label, frame) => {
    expect(parsePlugs(frame)).toEqual([]);
  });

  it('does not change the frame', () => {
    const frame = { PlugInfoList: [{ ...ENTRY }] };
    const copy = JSON.parse(JSON.stringify(frame)) as unknown;
    parsePlugs(frame);
    expect(frame).toEqual(copy);
  });
});
