import { describe, expect, it } from 'vitest';
import {
  besideOwnCommand,
  decodePeriod,
  decodeValidUntil,
  isOwnCommand,
  MODE_NAMES,
  OWN_COMMAND_MODE,
  modeLimits,
  modeName,
  PERIOD_FIELDS,
  type ControlPeriod,
} from './control-periods';
import day from '../../test/fixtures/control-schedule-day.json';

/**
 * 0.5.2: the battery's schedule in plain words. A day shaped like the one
 * read on 18-12-2026 (seven periods over the whole day; modes 0, 1 and 3;
 * charge to 99 or 100 %, discharge to 10 %; 5 700 W from the grid in the
 * Off-Peak periods), and everything that is not such a period.
 */

const DAY_1812 = day.fields as Record<string, string>;

const period = (over: Partial<ControlPeriod>): ControlPeriod => ({
  enabled: true,
  start: '00:00',
  end: '00:00',
  forcedW: 0,
  allowedTakeW: 0,
  mode: 0,
  chargeMaxPct: 100,
  dischargeMinPct: 10,
  ...over,
});

describe('decodePeriod: the day of 18-12', () => {
  it('reads all seven periods in use', () => {
    const used = Array.from({ length: 7 }, (_, i) =>
      decodePeriod(DAY_1812[`PowerControlPeriod${i + 1}`])
    );
    expect(used).toEqual([
      period({ start: '00:00', end: '01:59', mode: 3 }),
      period({ start: '02:00', end: '03:59', mode: 1, allowedTakeW: 5700 }),
      period({ start: '04:00', end: '06:59', mode: 3 }),
      period({ start: '07:00', end: '09:59', mode: 0, chargeMaxPct: 99 }),
      period({ start: '10:00', end: '16:59', mode: 3, chargeMaxPct: 99 }),
      period({ start: '17:00', end: '22:59', mode: 0, chargeMaxPct: 99 }),
      period({ start: '23:00', end: '23:59', mode: 1, allowedTakeW: 5700 }),
    ]);
    expect(used.map(p => modeName(p!.mode, 'en'))).toEqual([
      'Smart Integration',
      'Off-Peak Hours',
      'Smart Integration',
      'Peak Hours',
      'Smart Integration',
      'Peak Hours',
      'Off-Peak Hours',
    ]);
    // 0.5.3: as the Dutch Sunpura app names them.
    expect(used.map(p => modeName(p!.mode, 'nl'))).toEqual([
      'Slimme koppeling',
      'Dal',
      'Slimme koppeling',
      'Piek',
      'Slimme koppeling',
      'Piek',
      'Dal',
    ]);
  });

  it('reads the nine slots not in use as off, "0:0" as 00:00', () => {
    for (let i = 8; i <= 16; i++) {
      expect(decodePeriod(DAY_1812[`PowerControlPeriod${i}`])).toEqual(
        period({ enabled: false })
      );
    }
  });

  it('the shape of the maker\'s document: "HH:MM" times, both powers set', () => {
    expect(decodePeriod('1,08:30,21:59,1500,700,0,95,15')).toEqual(
      period({
        start: '08:30',
        end: '21:59',
        forcedW: 1500,
        allowedTakeW: 700,
        mode: 0,
        chargeMaxPct: 95,
        dischargeMinPct: 15,
      })
    );
  });

  it('the same with spaces after the commas or around the values', () => {
    const periods = Object.entries(DAY_1812)
      .filter(([name]) => name.startsWith('PowerControlPeriod'))
      .map(([, raw]) => raw);
    expect(periods).toHaveLength(16);
    for (const raw of periods) {
      expect(decodePeriod(raw.replace(/,/g, ', '))).toEqual(decodePeriod(raw));
      expect(decodePeriod(` ${raw.replace(/,/g, ' , ')} `)).toEqual(
        decodePeriod(raw)
      );
    }
  });
});

describe('decodePeriod: what is no period', () => {
  it('garbage and other types', () => {
    for (const raw of [
      null,
      undefined,
      7,
      true,
      {},
      [],
      ['1', '2:0'],
      '',
      ' ',
      'abc',
      ',,,,,,,',
      'a,b,c,d,e,f,g,h',
      '1;2:0;3:59;0;5700;1;100;10',
      '…',
    ]) {
      expect(decodePeriod(raw), String(raw)).toBeNull();
    }
  });

  it('missing values: fewer than eight, or an empty one', () => {
    const full = DAY_1812.PowerControlPeriod2!.split(',');
    for (let n = 1; n < PERIOD_FIELDS; n++) {
      expect(decodePeriod(full.slice(0, n).join(','))).toBeNull();
    }
    for (let i = 0; i < PERIOD_FIELDS; i++) {
      const gap = [...full];
      gap[i] = '';
      expect(decodePeriod(gap.join(',')), `value ${i} empty`).toBeNull();
    }
  });

  it('nine values, and the eleven of the older register slots', () => {
    expect(decodePeriod('1,2:0,3:59,0,5700,1,100,10,0')).toBeNull();
    expect(decodePeriod('1,2:0,3:59,0,5700,1,100,10,')).toBeNull();
    expect(decodePeriod('1,00:00,23:59,-800,0,6,1,0,0,100,10')).toBeNull();
  });

  it('a time that is no time of day', () => {
    for (const t of ['24:0', '2:60', '2', '02-00', '-1:0', '2:0:0', 'a:b']) {
      expect(decodePeriod(`1,${t},3:59,0,0,1,100,10`), t).toBeNull();
      expect(decodePeriod(`1,2:0,${t},0,0,1,100,10`), t).toBeNull();
    }
    expect(decodePeriod('1,2:5,23:9,0,0,1,100,10')).toEqual(
      period({ start: '02:05', end: '23:09', mode: 1 })
    );
  });

  it('on/off other than 0 or 1, numbers that are no whole numbers', () => {
    for (const raw of [
      '2,2:0,3:59,0,0,1,100,10',
      'on,2:0,3:59,0,0,1,100,10',
      '1,2:0,3:59,0.5,0,1,100,10',
      '1,2:0,3:59,0,-5,1,100,10',
      '1,2:0,3:59,0,5e3,1,100,10',
      '1,2:0,3:59,0,0,-1,100,10',
      '1,2:0,3:59,0,0,x,100,10',
      '1,2:0,3:59,0,0,1,101,10',
      '1,2:0,3:59,0,0,1,100,-10',
      '1,2:0,3:59,0,0,1,99.5,10',
      '1,2:0,3:59,1234567,0,1,100,10',
    ]) {
      expect(decodePeriod(raw), raw).toBeNull();
    }
  });

  it('a value the privacy filter cut short, or one far too long', () => {
    expect(decodePeriod('1,2:0,3:59,0,5700,1,100,1…')).toBeNull();
    expect(decodePeriod('1,2:0,3:59,0,5700,1,100,10' + ' '.repeat(200))).toBe(
      null
    );
  });

  it('keeps the sign of the forced power; "-0" is 0', () => {
    expect(decodePeriod('1,2:0,3:59,-800,0,1,100,10')!.forcedW).toBe(-800);
    expect(decodePeriod('1,2:0,3:59,800,0,1,100,10')!.forcedW).toBe(800);
    expect(
      Object.is(decodePeriod('1,2:0,3:59,-0,0,1,100,10')!.forcedW, 0)
    ).toBe(true);
  });
});

describe('modeName', () => {
  it('names the modes of the Sunpura app and the document, no other', () => {
    expect(Object.keys(MODE_NAMES)).toEqual(['0', '1', '2', '3', '4']);
    expect(modeName(0, 'en')).toBe('Peak Hours');
    expect(modeName(1, 'en')).toBe('Off-Peak Hours');
    expect(modeName(3, 'en')).toBe('Smart Integration');
    // 0.6.7: the maker's document of 22-12-2026, page 3.
    expect(modeName(2, 'en')).toBe('Negative Tariffs');
    expect(modeName(4, 'en')).toBe('Protection Mode');
    for (const mode of [5, 6, 7, 255, -1, 0.5, NaN]) {
      expect(modeName(mode, 'en'), String(mode)).toBeNull();
      expect(modeName(mode, 'nl'), String(mode)).toBeNull();
    }
  });

  it('0.5.3: in Dutch as the Dutch Sunpura app names them', () => {
    expect(modeName(0, 'nl')).toBe('Piek');
    expect(modeName(1, 'nl')).toBe('Dal');
    expect(modeName(3, 'nl')).toBe('Slimme koppeling');
    // 0.6.7: our own Dutch words for the two of the document.
    expect(modeName(2, 'nl')).toBe('Negatieve prijs');
    expect(modeName(4, 'nl')).toBe('Bescherming');
  });
});

describe('0.5.3: modeLimits, the limit that counts per mode', () => {
  it('Peak Hours only the lower limit, Off-Peak Hours only the upper one', () => {
    expect(modeLimits(0)).toEqual({ charge: false, discharge: true });
    expect(modeLimits(1)).toEqual({ charge: true, discharge: false });
  });

  it('0.6.7: Negative Tariffs and Protection Mode only the upper one', () => {
    for (const mode of [2, 4]) {
      expect(modeLimits(mode), String(mode)).toEqual({
        charge: true,
        discharge: false,
      });
    }
  });

  it('Smart Integration and every mode without a name: both', () => {
    for (const mode of [3, 5, 6, 7, 255, 999]) {
      expect(modeLimits(mode), String(mode)).toEqual({
        charge: true,
        discharge: true,
      });
    }
  });
});

describe('decodeValidUntil', () => {
  it('reads the timestamp as the battery gives it', () => {
    expect(decodeValidUntil('2026-12-19 00:00:00')).toEqual({
      date: '2026-12-19',
      time: '00:00',
    });
    expect(decodeValidUntil(' 2026-12-31 23:59:59 ')).toEqual({
      date: '2026-12-31',
      time: '23:59',
    });
    expect(decodeValidUntil('2027-01-01T7:30')).toEqual({
      date: '2027-01-01',
      time: '07:30',
    });
    expect(decodeValidUntil('2028-02-29 00:00:00')).toEqual({
      date: '2028-02-29',
      time: '00:00',
    });
  });

  it('is no date when it is not a real date and time', () => {
    for (const raw of [
      null,
      undefined,
      1766102400,
      '',
      'garbage',
      '19-12-2026 00:00:00',
      '2026-12-19',
      '2026-13-01 00:00:00',
      '2026-02-30 00:00:00',
      '2027-02-29 00:00:00',
      '2026-12-00 00:00:00',
      '2026-12-19 24:00:00',
      '2026-12-19 12:60:00',
      '2026-12-19 12:00:60',
      '0099-12-19 00:00:00',
      '2026-12-19 00:00:00 extra',
    ]) {
      expect(decodeValidUntil(raw), String(raw)).toBeNull();
    }
  });
});

describe("isOwnCommand (0.6.1): only the app's own command", () => {
  const off = '0, 0:0, 0:0, 900, 400, 0, 100, 10';
  it('period 1 in mode 6 only', () => {
    expect(
      isOwnCommand([['PowerControlPeriod1', '1,0:0,23:59,-1200,0,6,100,10']])
    ).toBe(true);
    expect(OWN_COMMAND_MODE).toBe(6);
  });

  it('anything else is not', () => {
    expect(isOwnCommand([])).toBe(false);
    // Sunpura AI's modes.
    expect(
      isOwnCommand([['PowerControlPeriod1', '1,0:0,6:59,0,4000,1,100,10']])
    ).toBe(false);
    // Our command next to a Sunpura period.
    expect(
      isOwnCommand([
        ['PowerControlPeriod1', '1,0:0,23:59,-1200,0,6,100,10'],
        ['PowerControlPeriod2', '1,17:0,21:0,0,4000,0,100,10'],
      ])
    ).toBe(false);
    // Off, or not a period.
    expect(isOwnCommand([['PowerControlPeriod1', off]])).toBe(false);
    expect(isOwnCommand([['PowerControlPeriod1', 'garbage']])).toBe(false);
  });
});

describe("0.6.7: besideOwnCommand, other periods next to the app's own", () => {
  const own = '1,0:0,23:59,-1200,0,6,100,10';
  const off = '0,0:0,0:0,0,0,0,100,10';
  const dal = '1,2:0,3:59,0,5700,1,100,10';

  it('period 1 in mode 6 and others on: which ones', () => {
    expect(
      besideOwnCommand({
        PowerControlPeriod1: own,
        PowerControlPeriod2: off,
        PowerControlPeriod3: dal,
        PowerControlPeriod16: '1,5:0,6:0,0,0,4,90,10',
      })
    ).toEqual([3, 16]);
  });

  it("nothing without the app's own command, or with only that one", () => {
    expect(
      besideOwnCommand({ PowerControlPeriod1: own, PowerControlPeriod2: off })
    ).toEqual([]);
    // A schedule of Sunpura AI: the app does not steer with it.
    expect(besideOwnCommand(DAY_1812)).toEqual([]);
    for (const one of [undefined, null, 'garbage', own.replace('1', '0')]) {
      expect(
        besideOwnCommand({ PowerControlPeriod1: one, PowerControlPeriod2: dal })
      ).toEqual([]);
    }
  });

  it('what does not read as a period is not called on', () => {
    expect(
      besideOwnCommand({ PowerControlPeriod1: own, PowerControlPeriod2: '1,2' })
    ).toEqual([]);
  });
});
