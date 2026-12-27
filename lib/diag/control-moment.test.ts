import { describe, expect, it, vi } from 'vitest';
import { APP_NAME } from '../app-name';
import type {
  CommandCheck,
  ControlListReply,
  WriteHistoryEntry,
} from '../session';
import {
  addMoment,
  MAX_MOMENTS,
  momentFrom,
  readClock,
  readMoments,
  readSwitches,
  SWITCH_FIELDS,
  SWITCH_FIELDS_SHORT,
  windowActive,
  type MomentInput,
} from './control-moment';
import { controlSettingsFrom, isPrivateKey } from './control-settings';

const NOW = Date.parse('2026-12-22T21:10:05.000Z');
const reply = (fields: Record<string, unknown> | null): ControlListReply => ({
  response: 'EnergycontrolparametersList',
  fields,
  responseKeys: fields === null ? [] : ['ControlInfoField'],
});

describe('readSwitches', () => {
  it('asks the names of the maker in one question and keeps what was asked', async () => {
    const readList = vi.fn(async () =>
      reply({
        FirmwareVersion: '1.4.9.10.1',
        AIEnabled: '0',
        MeterEnabled: '1',
        Extra: '7',
        PlugSN: 'SECRET',
      })
    );
    const read = await readSwitches(readList, () => NOW);
    expect(readList.mock.calls).toEqual([[SWITCH_FIELDS]]);
    expect(read).toEqual({
      at: '2026-12-22T21:10:05.000Z',
      status: 'ok',
      fields: {
        FirmwareVersion: '1.4.9.10.1',
        AIEnabled: '0',
        MeterEnabled: '1',
      },
      missing: [
        'EnergyManagement',
        'ScheduledModeEnabled',
        'ZeroFeedEnabled',
        'MeterSelector',
        'PowerRegulationOperatingPoint',
      ],
    });
  });

  it('no answer: once more with the three that matter, then it stops', async () => {
    const readList = vi
      .fn<(names: readonly string[]) => Promise<ControlListReply | null>>()
      .mockResolvedValueOnce(null)
      .mockResolvedValueOnce(reply({ AIEnabled: '1' }));
    const read = await readSwitches(readList, () => NOW);
    expect(readList.mock.calls).toEqual([
      [SWITCH_FIELDS],
      [SWITCH_FIELDS_SHORT],
    ]);
    expect(read.status).toBe('ok');
    expect(read.fields).toEqual({ AIEnabled: '1' });

    const never = vi.fn(async () => null);
    expect((await readSwitches(never, () => NOW)).status).toBe('no_answer');
    expect(never).toHaveBeenCalledTimes(2);
  });

  it('a read that throws, or another answer, is no answer and never throws', async () => {
    const boom = vi.fn(async () => {
      throw new Error('gone');
    });
    expect((await readSwitches(boom, () => NOW)).status).toBe('no_answer');
    const other = vi.fn(async () => reply(null));
    const read = await readSwitches(other, () => NOW);
    expect(read).toMatchObject({ status: 'other_reply', fields: {} });
    expect(read.missing).toEqual([]);
    expect(other).toHaveBeenCalledTimes(1);
  });

  it('0.6.9: the clock in one question of its own', async () => {
    const readList = vi.fn(async () =>
      reply({ SystemTime: 'x', AIEnabled: 1 })
    );
    const read = await readClock(readList, () => NOW);
    expect(readList.mock.calls).toEqual([[['SystemTime']]]);
    expect(read).toMatchObject({ status: 'ok', fields: { SystemTime: 'x' } });
    expect(read.fields).not.toHaveProperty('AIEnabled');
  });

  it('asks nothing private', () => {
    for (const name of SWITCH_FIELDS) expect(isPrivateKey(name)).toBe(false);
  });
});

describe('windowActive', () => {
  it('reads the third value, and says so when it cannot', () => {
    expect(windowActive('255,20261231,0,00:00,23:59,800,0,6,100,10')).toBe(
      false
    );
    expect(windowActive('255,20261231,1,00:00,23:59,800,100,10,7000')).toBe(
      true
    );
    // 0.6.9: 2 = over for today.
    expect(windowActive('255,20261231,2,00:00,23:59')).toBe(false);
    for (const raw of [null, undefined, '', '1', '255,20261231,3,00:00,23:59'])
      expect(windowActive(raw)).toBeNull();
  });
});

const write: WriteHistoryEntry = {
  timestampMs: NOW - 60_000,
  operation: 'set_work_mode',
  payload: { '3000': '1', '3021': '0' },
  attempts: 1,
  ok: true,
  verify: null,
  waitMs: 0,
  writeMs: 80,
};

function input(extra: Partial<MomentInput> = {}): MomentInput {
  return {
    atMs: NOW,
    timeZone: 'Europe/Amsterdam',
    appVersion: '0.6.6',
    mode: 'self',
    targetW: 0,
    settings: controlSettingsFrom(
      reply({
        EnergyManagement: '1',
        InstantControlPeriod: '255,20261231,1,00:00,23:59,800,0,6,100,10',
        PowerControlPeriod1: '0,00:00,00:00,0,0,0,100,10',
        PowerControlPeriod2: '1,07:00,09:00,0,0,0,100,10',
        PlugSN: 'SECRET-PLUG',
      }),
      new Date(NOW).toISOString()
    ),
    switches: {
      at: new Date(NOW).toISOString(),
      status: 'ok',
      fields: { AIEnabled: '0', MeterEnabled: '1' },
      missing: ['ZeroFeedEnabled'],
    },
    frame: {
      DataStale: false,
      SSumInfoList: {
        MeterTotalActivePower: -120,
        TotalPVPower: '35.5',
        SumSN: 'SECRET-SUM',
        DeviceAddress: 'SECRET 192.168.1.4',
        Barcode: 'SECRET-BAR',
      },
      Storage_list: [{ StorageSN: 'SECRET-UNIT', BatterySoc: 44 }],
    },
    frameAtMs: NOW - 2000,
    lastWrite: write,
    ...extra,
  };
}

describe('momentFrom', () => {
  it('says what the maker asked for, in local time and without serials', () => {
    const { at, text } = momentFrom(input());
    expect(at).toBe('2026-12-22T21:10:05.000Z');
    expect(text.split('\n')).toEqual([
      `2026-12-22 22:10:05 (Europe/Amsterdam)  ${APP_NAME.en} 0.6.6`,
      'Mode in the app: self-consumption without AI',
      'Switches: AIEnabled=0  MeterEnabled=1  (not in the answer: ZeroFeedEnabled)',
      'Settings: EnergyManagement=1  InstantControlPeriod=255,20261231,1,00:00,23:59,800,0,6,100,10  PlugSN=…',
      'Instant window active: yes  VPP window active: unknown',
      'Time slots in use: PowerControlPeriod2=1,07:00,09:00,0,0,0,100,10 (2 read)',
      'Power at 2026-12-22 22:10:03: DataStale=false  MeterTotalActivePower=-120  TotalPVPower=35.5',
      'Last command of the app: 2026-12-22 22:09:05 {"3000":"1","3021":"0"} (1 attempt(s), answered)',
    ]);
    expect(text).not.toContain('SECRET');
    expect(text).not.toContain('[object');
  });

  it('0.6.9: its clock, the solar inputs of each unit and the meters', () => {
    const lines = momentFrom(
      input({
        clock: {
          at: new Date(NOW).toISOString(),
          status: 'ok',
          fields: { SystemTime: '2026-12-22 22:10:04' },
          missing: [],
        },
        frame: {
          SSumInfoList: { TotalPVPower: 0 },
          Storage_list: [{ StorageSN: 'SECRET', Pv3Power: 0, Pv4Power: 489 }],
          meterList: [
            { id: 50, SN: 'SECRET', power: -12.5, status: 2, defaultMeter: 1 },
            { id: 51, SN: 'SECRET', power: 0, status: 0, defaultMeter: 0 },
          ],
        },
      })
    ).text.split('\n');
    expect(lines).toContain('Clock of the battery: 2026-12-22 22:10:04');
    expect(lines).toContain('Solar per unit 1: Pv3Power=0  Pv4Power=489');
    expect(lines).toContain(
      'Meters 1: status=2  power=-12.5  defaultMeter=1; 2: status=0  power=0  defaultMeter=0'
    );
    expect(lines.join()).not.toContain('SECRET');
  });

  it('Homey control has its power; missing parts are said, not guessed', () => {
    const { text } = momentFrom(
      input({
        mode: 'homey',
        targetW: -800,
        settings: controlSettingsFrom(null, new Date(NOW).toISOString()),
        switches: null,
        frame: null,
        frameAtMs: null,
        lastWrite: null,
        appVersion: null,
      })
    );
    expect(text).toContain('Homey controls the power, -800 W');
    // Not asked is something else than no answer.
    expect(text).toContain('Switches: not asked');
    const silent = momentFrom(
      input({
        switches: {
          at: new Date(NOW - 3_600_000).toISOString(),
          status: 'no_answer',
          fields: {},
          missing: [],
        },
      })
    ).text;
    expect(silent).toContain('Switches: no answer to AIEnabled');
    expect(silent).toContain('(asked 2026-12-22 21:10:05)');
    expect(text).toContain('Settings: no answer');
    expect(text).not.toContain('Power at');
    expect(text).toContain('none since it started');
    expect(momentFrom(input({ mode: null })).text).toContain('app: unknown');
  });
});

describe('0.6.7: the last command, read back', () => {
  const check: CommandCheck = {
    atMs: write.timestampMs,
    operation: 'battery_control(charge, 2000W)',
    answered: true,
    asked: true,
    readAtMs: write.timestampMs + 1000,
    by: 'name',
    entries: [
      { register: '3000', expected: '1', actual: '1', match: true },
      { register: '3020', expected: '6', actual: undefined, match: null },
      { register: '3021', expected: '0', actual: '1', match: false },
    ],
    twice: false,
  };
  const last = (extra: Partial<MomentInput>): string =>
    momentFrom(input(extra)).text.split('\n').at(-1)!;

  it('is the last line, with what differs in front', () => {
    expect(last({ lastCheck: check })).toBe(
      'Read back 2026-12-22 22:09:06 by name: differs: 3021=1 (asked 0); the same: 3000=1; not in the answer: 3020'
    );
    expect(
      last({
        lastCheck: {
          ...check,
          by: 'register',
          entries: check.entries!.slice(0, 1),
        },
      })
    ).toBe(
      'Read back 2026-12-22 22:09:06 by register number: as asked; the same: 3000=1'
    );
  });

  it('says that nothing was read, and which command it is about', () => {
    const none = { ...check, readAtMs: null, by: null, entries: null };
    expect(last({ lastCheck: none })).toBe('Read back: no answer');
    expect(last({ lastCheck: { ...none, asked: false } })).toBe(
      'Read back: not yet'
    );
    // The last write was a charge limit, the command came before it.
    expect(
      last({ lastCheck: { ...none, atMs: write.timestampMs - 60_000 } })
    ).toBe('Read back: no answer (the command of 2026-12-22 22:08:05)');
    // Before the first command: no line.
    expect(last({ lastCheck: null })).toContain('Last command of the app');
  });
});

describe('the log of moments', () => {
  it('newest first, bounded, and rubbish in the store is no moment', () => {
    let list: unknown = { not: 'a list' };
    for (let i = 0; i < MAX_MOMENTS + 5; i++) {
      list = addMoment(list, { at: `t${i}`, text: `m${i}` });
    }
    const kept = readMoments(list);
    expect(kept).toHaveLength(MAX_MOMENTS);
    expect(kept[0]!.at).toBe(`t${MAX_MOMENTS + 4}`);
    expect(readMoments([null, 3, { at: 1, text: 'x' }])).toEqual([]);
  });
});
