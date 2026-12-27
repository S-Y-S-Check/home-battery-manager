import { describe, expect, it } from 'vitest';
import { hashPlugSerial } from '../protocol/plugs';
import { isPlugModel, parsePlugData, serialHashes } from './reading';

// The example on page 6 of the manufacturer's document.
const DOCUMENT = {
  device: {
    sn: 'AECCBEW001',
    type: 'SPlug-RC01',
    status: {
      switch: true,
      voltage: 220.1,
      current: 5.5,
      power: 1200.0,
      electricity_usage: 0.34,
    },
  },
};

function withStatus(status: Record<string, unknown>) {
  const parsed = parsePlugData(
    JSON.stringify({
      device: {
        ...DOCUMENT.device,
        status: { ...DOCUMENT.device.status, ...status },
      },
    })
  );
  if (!parsed.ok) throw new Error(parsed.missing);
  return parsed.reading;
}

describe('parsePlugData', () => {
  it("reads the document's example: watts as they are, no factor", () => {
    expect(parsePlugData(JSON.stringify(DOCUMENT))).toEqual({
      ok: true,
      reading: {
        snHashes: serialHashes('AECCBEW001'),
        type: 'SPlug-RC01',
        on: true,
        powerW: 1200,
        voltageV: 220.1,
        currentA: 5.5,
        // electricity_usage alone: what it counts is not known.
        energyKwh: null,
        measured: {
          voltage: 220.1,
          current: 5.5,
          power: 1200,
          usage: 0.34,
          total: null,
        },
      },
    });
  });

  it('reads what a real plug answered (22-12-2026)', () => {
    expect(
      parsePlugData(
        '{"device":{"sn":"TESTPLUG01","type":"SPlug-EC01","status":{"switch":"true","voltage":244.7,"current":0,"power":0,"electricity_usage":0,"total_electricity_usage":23.437}}}'
      )
    ).toEqual({
      ok: true,
      reading: {
        snHashes: serialHashes('TESTPLUG01'),
        type: 'SPlug-EC01',
        on: true,
        powerW: 0,
        voltageV: 244.7,
        currentA: 0,
        // The total, not the 0 of electricity_usage.
        energyKwh: 23.437,
        measured: {
          voltage: 244.7,
          current: 0,
          power: 0,
          usage: 0,
          total: 23.437,
        },
      },
    });
  });

  it.each([
    [true, true],
    ['true', true],
    [' True ', true],
    [1, true],
    ['1', true],
    [false, false],
    ['false', false],
    ['FALSE', false],
    [0, false],
    ['0', false],
    ['on', null],
    ['', null],
    [2, null],
    [null, null],
    [undefined, null],
  ])('the switch as %j is %j', (sent, on) => {
    expect(withStatus({ switch: sent }).on).toBe(on);
  });

  it('never gives the serial itself', () => {
    expect(JSON.stringify(parsePlugData(JSON.stringify(DOCUMENT)))).not.toMatch(
      /AECCBEW/i
    );
  });

  it('off and 0 W are values, not "nothing"', () => {
    expect(withStatus({ switch: false, power: 0, current: 0 })).toMatchObject({
      on: false,
      powerW: 0,
      currentA: 0,
    });
  });

  it('a field that is not what the document says is unknown, never a guess', () => {
    expect(
      withStatus({
        switch: 'on',
        voltage: '220,1 V',
        current: null,
        power: 40_000,
        total_electricity_usage: -1,
      })
    ).toMatchObject({
      on: null,
      voltageV: null,
      currentA: null,
      powerW: null,
      energyKwh: null,
    });
  });

  // 0.6.9: the plug already sends its switch as text.
  it('a number that comes as text is that number, also to see it stand still', () => {
    const reading = withStatus({
      voltage: '244.7',
      current: ' 0 ',
      power: '12.5',
      electricity_usage: '0',
      total_electricity_usage: '23.437',
    });
    expect(reading).toMatchObject({
      voltageV: 244.7,
      currentA: 0,
      powerW: 12.5,
      energyKwh: 23.437,
      measured: {
        voltage: 244.7,
        current: 0,
        power: 12.5,
        usage: 0,
        total: 23.437,
      },
    });
    expect(withStatus({ power: '-3.2' }).powerW).toBe(-3.2);
    for (const odd of ['', ' ', '12,5', '12.5 W', '0x10', '1e3', 'NaN', true]) {
      expect(withStatus({ power: odd }).powerW, String(odd)).toBeNull();
    }
    expect(withStatus({ power: '40000' }).powerW).toBeNull();
  });

  it('a small negative value is not "-0"', () => {
    expect(Object.is(withStatus({ power: -0.01 }).powerW, 0)).toBe(true);
  });

  it.each([
    ['json', '<html>'],
    ['device', '{}'],
    ['device', '[]'],
    ['device', '{"device":[]}'],
    ['sn', '{"device":{"status":{"power":1}}}'],
    ['sn', '{"device":{"sn":"  ","status":{"power":1}}}'],
    ['status', '{"device":{"sn":"A1"}}'],
  ])('says what is missing: %s', (missing, text) => {
    expect(parsePlugData(text)).toEqual({ ok: false, missing });
  });

  it('a type that could be anything is left out', () => {
    const odd = structuredClone(DOCUMENT);
    odd.device.type = '192.168.1.20 <b>';
    expect(parsePlugData(JSON.stringify(odd))).toMatchObject({
      reading: { type: '' },
    });
  });
});

describe('serialHashes', () => {
  it('starts with the hash the battery route stores', () => {
    expect(serialHashes(' PlugSN1 ')[0]).toBe(hashPlugSerial('PlugSN1'));
  });

  it('matches the same serial in other capitals, and no other one', () => {
    expect(serialHashes('plugsn1')).toContain(hashPlugSerial('PLUGSN1'));
    expect(serialHashes('PLUGSN1')).toContain(hashPlugSerial('plugsn1'));
    expect(serialHashes('PLUGSN2')).not.toContain(hashPlugSerial('PLUGSN1'));
    expect(serialHashes('  ')).toEqual([]);
  });
});

it('knows the models of the document', () => {
  expect(isPlugModel('SPlug-RC01')).toBe(true);
  expect(isPlugModel('SPlug-EC01')).toBe(true);
  expect(isPlugModel('SMeter-01')).toBe(false);
  expect(isPlugModel('')).toBe(false);
});
