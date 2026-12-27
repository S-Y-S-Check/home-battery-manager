import { describe, expect, it } from 'vitest';
import {
  activePeriods,
  afterRowStored,
  applyControlRead,
  changedNames,
  controlSignature,
  emptyControlWatch,
  HISTORY_KEY,
  MAX_DB_ROWS,
  PAGE_CHANGES,
  readControlWatch,
  timingOf,
  TRIM_TO_ROWS,
  trimTarget,
  type ControlWatchRecord,
} from './control-history';
import { controlSettingsFrom, type ShownValue } from './control-settings';

/**
 * 0.5.2: what the app keeps of the battery's schedules: one database row per
 * change, a short record per battery for tab Systeem, and nothing new when
 * the battery answers the same settings in another order.
 */

const KEY = 'bat-1a2b3c4d';
const T = Date.parse('2026-12-18T13:00:00Z');

// Made-up values in the shape the battery answers (a day schedule in 1–7).
function settings(
  overrides: Record<string, string> = {}
): Record<string, string> {
  const out: Record<string, string> = {
    EnergyManagement: '1',
    ScheduledModeEnabled: '0',
    MeterSelector: '50',
    SystemMaxPowerLimit: '5000,5000,5000,5000',
    DeviceGridInputPowerLimit: '2000',
    PeakShavingConfig: '1:40',
    PeriodValidTimestamp: '2026-12-19 00:00:00',
  };
  for (let i = 1; i <= 16; i++) {
    out[`PowerControlPeriod${i}`] =
      i <= 7
        ? `1, ${i}:0, ${i}:59, 0, 4000, 1, 100, 10`
        : '0, 0:0, 0:0, 900, 400, 0, 100, 10';
  }
  return { ...out, ...overrides };
}

function answer(fields: Record<string, unknown>) {
  return controlSettingsFrom(
    {
      response: 'EnergycontrolparametersList',
      fields,
      responseKeys: ['ControlInfoField'],
    },
    new Date(T).toISOString()
  );
}

function apply(
  record: ControlWatchRecord,
  fields: Record<string, unknown> | null,
  startMs = T,
  waitMs = 412
) {
  const read =
    fields === null
      ? controlSettingsFrom(null, new Date(startMs).toISOString())
      : answer(fields);
  return applyControlRead(record, read, KEY, { startMs, waitMs });
}

// A record as the runner keeps it once the row is in the database.
function stored(fields: Record<string, unknown>, startMs = T) {
  const a = apply(emptyControlWatch(), fields, startMs);
  return afterRowStored(a.record, a.sig!, 1);
}

describe('controlSignature', () => {
  it('is the same for the same settings in another order', () => {
    const a = settings();
    const reversed = Object.fromEntries(Object.entries(a).reverse());
    expect(controlSignature(reversed)).toBe(controlSignature(a));
  });

  it('differs when one value differs', () => {
    expect(
      controlSignature(
        settings({ PowerControlPeriod3: '0, 3:0, 3:59, 0, 4000, 1, 100, 10' })
      )
    ).not.toBe(controlSignature(settings()));
  });
});

describe('applyControlRead', () => {
  it('first answer: a page entry and a database row with every field', () => {
    const a = apply(emptyControlWatch(), settings());
    expect(a.change).toMatchObject({
      at: new Date(T).toISOString(),
      validUntil: '2026-12-19 00:00:00',
      first: true,
      changed: [],
      ms: 412,
    });
    expect(a.change!.active.map(([n]) => n)).toEqual([
      'PowerControlPeriod1',
      'PowerControlPeriod2',
      'PowerControlPeriod3',
      'PowerControlPeriod4',
      'PowerControlPeriod5',
      'PowerControlPeriod6',
      'PowerControlPeriod7',
    ]);
    expect(a.change!.active[0]![1]).toBe('1, 1:0, 1:59, 0, 4000, 1, 100, 10');
    expect(a.row).toMatchObject({
      ts: Math.floor(T / 1000),
      source: `battery:${KEY}`,
      key: HISTORY_KEY,
    });
    const value = JSON.parse(a.row!.value!) as {
      validUntil: string;
      ms: number;
      fields: Record<string, string>;
    };
    expect(value.validUntil).toBe('2026-12-19 00:00:00');
    expect(value.ms).toBe(412);
    expect(Object.keys(value.fields)).toHaveLength(23);
    expect(value.fields.PowerControlPeriod16).toBe(
      '0, 0:0, 0:0, 900, 400, 0, 100, 10'
    );
    expect(a.record).toMatchObject({
      lastStatus: 'ok',
      lastAnswerMs: 412,
      lastWaitMs: 412,
      noAnswerStreak: 0,
    });
    expect(a.record.changes).toHaveLength(1);
  });

  it('the same settings in another order: no page entry, no row', () => {
    const first = stored(settings());
    const reversed = Object.fromEntries(Object.entries(settings()).reverse());
    const a = apply(first, reversed, T + 3_600_000, 380);
    expect(a.change).toBeNull();
    expect(a.row).toBeNull();
    expect(a.record.changes).toHaveLength(1);
    // The times still move: "laatst gelezen".
    expect(a.record.lastAnswerAt).toBe(new Date(T + 3_600_000).toISOString());
    expect(a.record.lastAnswerMs).toBe(380);
  });

  it('one period changed: an entry naming it, and a row', () => {
    const first = stored(settings());
    const a = apply(
      first,
      settings({ PowerControlPeriod3: '1, 3:0, 3:59, 0, 2500, 1, 100, 10' }),
      T + 3_600_000
    );
    expect(a.change).toMatchObject({
      first: false,
      changed: ['PowerControlPeriod3'],
      more: 0,
    });
    expect(a.row).not.toBeNull();
    expect(a.record.changes.map(c => c.first)).toEqual([false, true]);
  });

  it('a new day: PeriodValidTimestamp alone is a change', () => {
    const first = stored(settings());
    const a = apply(
      first,
      settings({ PeriodValidTimestamp: '2026-12-20 00:00:00' }),
      T + 11 * 3_600_000
    );
    expect(a.change).toMatchObject({
      validUntil: '2026-12-20 00:00:00',
      changed: ['PeriodValidTimestamp'],
    });
  });

  it('a field that is gone counts as changed; long lists are cut', () => {
    const before: Record<string, ShownValue> = { A: '1', B: '2' };
    expect(changedNames(before, { A: '1' })).toEqual(['B']);
    expect(changedNames(before, { A: '2', B: '2', C: '3' })).toEqual([
      'A',
      'C',
    ]);
    const first = stored(settings());
    const all: Record<string, string> = {};
    for (let i = 1; i <= 16; i++) {
      all[`PowerControlPeriod${i}`] = `1, ${i}:0, ${i}:30, 0, 100, 1, 100, 10`;
    }
    const a = apply(first, settings(all), T + 3_600_000);
    expect(a.change!.changed).toHaveLength(8);
    expect(a.change!.more).toBe(16 - 8);
    expect(a.change!.active).toHaveLength(16);
  });

  it('no answer: counted, nothing stored, the last answer kept', () => {
    const first = stored(settings());
    const a = apply(first, null, T + 3_600_000, 10_004);
    expect(a.change).toBeNull();
    expect(a.row).toBeNull();
    expect(a.record).toMatchObject({
      lastStatus: 'no_answer',
      lastWaitMs: 10_004,
      noAnswerStreak: 1,
      lastAnswerAt: new Date(T).toISOString(),
      lastAnswerMs: 412,
    });
    const b = apply(a.record, null, T + 7_200_000);
    expect(b.record.noAnswerStreak).toBe(2);
    expect(timingOf(b.record)).toEqual({
      lastAttemptMs: T + 7_200_000,
      noAnswerStreak: 2,
    });
    // An answer ends the count.
    expect(apply(b.record, settings(), T + 9e6).record.noAnswerStreak).toBe(0);
  });

  it('an answer without settings is an answer, but no change', () => {
    const read = controlSettingsFrom(
      {
        response: 'EnergycontrolparametersList',
        fields: null,
        responseKeys: [],
      },
      new Date(T).toISOString()
    );
    const a = applyControlRead(emptyControlWatch(), read, KEY, {
      startMs: T,
      waitMs: 90,
    });
    expect(a.record.lastStatus).toBe('empty');
    expect(a.record.noAnswerStreak).toBe(0);
    expect(a.change).toBeNull();
    expect(a.row).toBeNull();
  });

  it('a reply to another question counts as no answer', () => {
    const read = controlSettingsFrom(
      { response: 'EnergyParameter', fields: null, responseKeys: [] },
      new Date(T).toISOString()
    );
    const a = applyControlRead(emptyControlWatch(), read, KEY, {
      startMs: T,
      waitMs: 30,
    });
    expect(a.record.lastStatus).toBe('no_answer');
    expect(a.record.noAnswerStreak).toBe(1);
  });

  it('a database that missed a change gets the row at the next read', () => {
    // Read once without a database: the page has it, the database not.
    const a = apply(emptyControlWatch(), settings());
    expect(a.record.dbSig).toBeNull();
    const b = apply(a.record, settings(), T + 3_600_000);
    expect(b.change).toBeNull();
    expect(b.row).not.toBeNull();
  });

  it('the page keeps the last 60 changes, newest first', () => {
    let record = emptyControlWatch();
    for (let i = 0; i < PAGE_CHANGES + 10; i++) {
      const a = apply(
        record,
        settings({ PeakShavingConfig: `1:${i}` }),
        T + i * 3_600_000
      );
      record = afterRowStored(a.record, a.sig!, i + 1);
    }
    expect(record.changes).toHaveLength(PAGE_CHANGES);
    expect(record.changes[0]!.at).toBe(
      new Date(T + (PAGE_CHANGES + 9) * 3_600_000).toISOString()
    );
  });

  it('masks private fields with the privacy filter, in the row and the record', () => {
    const a = apply(
      emptyControlWatch(),
      settings({
        MeterSN: 'SECRET-SN-1',
        WifiPassword: 'SECRET-PASS',
        nested: { SN: 'SECRET-NESTED' } as unknown as string,
      })
    );
    const all = JSON.stringify([a.row, a.record]);
    expect(all).not.toContain('SECRET');
    const fields = (
      JSON.parse(a.row!.value!) as { fields: Record<string, unknown> }
    ).fields;
    expect(fields.MeterSN).toBe('…');
    expect(fields.WifiPassword).toBe('…');
  });
});

describe('activePeriods', () => {
  it('all but first value 0, in period order (10 after 2), raw', () => {
    expect(
      activePeriods({
        PowerControlPeriod10: '1,0:0,1:0',
        PowerControlPeriod2: ' 1 , 2:0',
        PowerControlPeriod3: '0, 3:0',
        PowerControlPeriod6: ' 0 ',
        PowerControlPeriod7: 0,
        Other: '1, 1',
      })
    ).toEqual([
      ['PowerControlPeriod2', ' 1 , 2:0'],
      ['PowerControlPeriod10', '1,0:0,1:0'],
    ]);
  });

  it('keeps what is no proof of “off”, so the page can say it cannot read it', () => {
    expect(
      activePeriods({
        PowerControlPeriod4: null,
        PowerControlPeriod5: '10, 5:0',
        PowerControlPeriod8: '255,20270101,0,01:00,22:59,600,0,6,90,15',
        PowerControlPeriod9: 'garbage',
        PowerControlPeriod11: '',
        PowerControlPeriod12: false,
      })
    ).toEqual([
      ['PowerControlPeriod4', ''],
      ['PowerControlPeriod5', '10, 5:0'],
      ['PowerControlPeriod8', '255,20270101,0,01:00,22:59,600,0,6,90,15'],
      ['PowerControlPeriod9', 'garbage'],
      ['PowerControlPeriod11', ''],
      ['PowerControlPeriod12', 'false'],
    ]);
  });
});

describe('readControlWatch', () => {
  it('an install from before 0.5.2, or garbage: an empty record', () => {
    for (const raw of [undefined, null, 'x', 42, [], { v: 7 }]) {
      expect(readControlWatch(raw)).toEqual(emptyControlWatch());
    }
  });

  it('keeps what is valid and drops broken entries', () => {
    const good = stored(settings());
    const raw = JSON.parse(JSON.stringify(good)) as Record<string, unknown>;
    raw.changes = [
      ...(raw.changes as unknown[]),
      { at: 'not a date', sig: 'x' },
      'garbage',
    ];
    raw.noAnswerStreak = -3;
    raw.lastStatus = 'weird';
    const read = readControlWatch(raw);
    expect(read.changes).toHaveLength(1);
    expect(read.changes[0]).toEqual(good.changes[0]);
    expect(read.noAnswerStreak).toBe(0);
    expect(read.lastStatus).toBeNull();
    expect(read.dbSig).toBe(good.dbSig);
    expect(read.lastFields).toEqual(good.lastFields);
  });

  it('round-trips what applyControlRead makes', () => {
    const r = stored(settings());
    expect(readControlWatch(JSON.parse(JSON.stringify(r)))).toEqual(r);
  });
});

describe('trimTarget', () => {
  it('learns the count once, then trims to 380 only above 400', () => {
    expect(trimTarget(null)).toBe(MAX_DB_ROWS);
    expect(trimTarget(1)).toBeNull();
    expect(trimTarget(MAX_DB_ROWS)).toBeNull();
    expect(trimTarget(MAX_DB_ROWS + 1)).toBe(TRIM_TO_ROWS);
    expect(MAX_DB_ROWS).toBe(400);
  });
});

describe('lastSunpura (0.6.1): the last schedule from Sunpura stays', () => {
  // The app's own command (P19): period 1 in mode 6, the rest off.
  function own(power: string): Record<string, string> {
    const out: Record<string, string> = {};
    for (let i = 1; i <= 16; i++) {
      out[`PowerControlPeriod${i}`] =
        i === 1
          ? `1, 0:0, 23:59, ${power}, 0, 6, 100, 10`
          : '0, 0:0, 0:0, 900, 400, 0, 100, 10';
    }
    return settings(out);
  }

  it('none before a schedule in Sunpura style was seen', () => {
    expect(emptyControlWatch().lastSunpura).toBeNull();
    const a = apply(emptyControlWatch(), own('-1000'));
    expect(a.record.lastSunpura).toBeNull();
  });

  it("kept while the app's own commands follow, past the page limit", () => {
    let r = apply(emptyControlWatch(), settings()).record;
    const sunpura = r.changes[0]!;
    expect(r.lastSunpura).toEqual(sunpura);
    for (let i = 1; i <= PAGE_CHANGES + 5; i++) {
      r = apply(r, own(String(-i)), T + i * 3_600_000).record;
    }
    expect(r.changes).toHaveLength(PAGE_CHANGES);
    expect(r.changes.some(c => c.sig === sunpura.sig)).toBe(false);
    expect(r.lastSunpura).toEqual(sunpura);
    // Kept over a restart.
    const back = readControlWatch(JSON.parse(JSON.stringify(r)));
    expect(back.lastSunpura).toEqual(sunpura);
  });

  it('a record from before 0.6.1: the newest such change in its list', () => {
    let r = apply(emptyControlWatch(), settings()).record;
    r = apply(r, own('-500'), T + 3_600_000).record;
    const raw = JSON.parse(JSON.stringify(r)) as Record<string, unknown>;
    delete raw.lastSunpura;
    expect(readControlWatch(raw).lastSunpura?.sig).toBe(r.changes[1]!.sig);
    expect(readControlWatch({ changes: [] }).lastSunpura).toBeNull();
    expect(readControlWatch({ lastSunpura: 'garbage' }).lastSunpura).toBeNull();
  });
});
