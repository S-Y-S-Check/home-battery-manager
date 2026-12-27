import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { SignalDef } from '../db/types';
import type { Scheduler } from '../session';
import { WebApiError } from '../webapi/homey-web-api';
import {
  DONE_META_KEY,
  HOURLY_RESOLUTION,
  InsightsBackfill,
  LAST_YEAR_RESOLUTION,
  MAX_EMPTY_IN_A_ROW,
  NO_LOG_META_KEY,
  REPLACED_DONE_META_KEY,
  logFor,
  replacedCapability,
  THIS_YEAR_RESOLUTION,
  describeShape,
  namesByDevice,
  parseEntries,
  parseInsightLogs,
  type InsightsSource,
} from './backfill';
import type { Selection } from './selection';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const H = 3600;
const S = (iso: string) => Date.parse(iso) / 1000;
const NOW = S('2026-12-03T15:00:00Z');
// The app's own recording of the P1 meter began 30-11 20:57 local time.
const OWN_START = S('2026-11-30T19:57:00Z');
const HOURLY_START = NOW - 14 * 24 * H;
const YEAR_START = S('2025-12-31T18:00:00Z');
const VALUES_FROM = S('2026-09-13T18:00:00Z');

const CONSUMED: SignalDef = {
  key: 'p1/meter_power.consumed',
  deviceId: 'p1',
  capability: 'meter_power.consumed',
  deviceName: 'P1-meter',
  title: 'Som gebruik',
  units: 'kWh',
  kind: 'counter',
};

function entries(from: number, to: number, step: number, valuesFrom = from) {
  const values: { t: string; v: number | null }[] = [];
  for (let ts = from; ts <= to; ts += step) {
    values.push({
      t: new Date(ts * 1000).toISOString(),
      v: ts >= valuesFrom ? 26000 + (ts - from) / 3600 / 10 : null,
    });
  }
  return { values };
}

const LOGS = {
  'homey:device:p1:meter_power.consumed': {
    id: 'homey:device:p1:meter_power.consumed',
    ownerUri: 'homey:device:p1',
    ownerId: 'meter_power.consumed',
    type: 'number',
    units: 'kWh',
  },
  'homey:manager:weather:temperature': {
    id: 'homey:manager:weather:temperature',
    ownerUri: 'homey:manager:weather',
    ownerId: 'temperature',
    type: 'number',
  },
};

class FakeSource implements InsightsSource {
  calls: string[] = [];
  answers: Record<string, unknown> = {
    [HOURLY_RESOLUTION]: entries(HOURLY_START, NOW, H),
    [THIS_YEAR_RESOLUTION]: entries(YEAR_START, NOW, 6 * H, VALUES_FROM),
    [LAST_YEAR_RESOLUTION]: entries(
      S('2024-12-31T18:00:00Z'),
      YEAR_START - 6 * H,
      6 * H
    ),
  };
  rejectCapabilityForm = false;

  async getInsightLogs(): Promise<unknown> {
    this.calls.push('logs');
    return LOGS;
  }

  async getInsightEntries(
    uri: string,
    id: string,
    resolution: string
  ): Promise<unknown> {
    this.calls.push(`${uri} ${id} ${resolution}`);
    if (this.rejectCapabilityForm && !id.startsWith('homey:')) {
      throw new WebApiError('GET …: HTTP 404', 404);
    }
    return this.answers[resolution];
  }
}

function scheduler(): Scheduler {
  return {
    now: () => NOW * 1000,
    setTimeout: (fn, ms) => setTimeout(fn, Math.min(ms, 1)),
    clearTimeout: handle => clearTimeout(handle as NodeJS.Timeout),
  };
}

function setup(source = new FakeSource()) {
  const storage = new SqliteStorage(sqlite, null);
  storage.ensureSignal(CONSUMED, OWN_START);
  // Ticked, but without an Insights log of its own.
  storage.ensureSignal(
    { ...CONSUMED, key: 'p1/measure_power', capability: 'measure_power' },
    OWN_START
  );
  // Recorded once, no longer ticked: left alone.
  storage.ensureSignal(
    { ...CONSUMED, key: 'p1/measure_voltage', capability: 'measure_voltage' },
    OWN_START
  );
  const selection: Selection = {
    devices: {
      p1: { name: 'P1-meter', caps: ['meter_power.consumed', 'measure_power'] },
    },
  };
  const events: string[] = [];
  const job = new InsightsBackfill({
    storage,
    source: () => source,
    selection: () => selection,
    scheduler: scheduler(),
    event: (kind, text) => events.push(`${kind}: ${text}`),
    log: () => undefined,
    error: () => undefined,
    pauseMs: 0,
  });
  return { storage, source, job, events, selection };
}

describe('parseInsightLogs', () => {
  it('maps device logs by device and capability, skips the rest', () => {
    const logs = parseInsightLogs(LOGS);
    expect([...logs.keys()]).toEqual(['p1/meter_power.consumed']);
    expect(logs.get('p1/meter_power.consumed')).toEqual({
      deviceId: 'p1',
      capability: 'meter_power.consumed',
      uri: 'homey:device:p1',
      fullId: 'homey:device:p1:meter_power.consumed',
    });
  });

  it('falls back on the full id when owner fields are missing', () => {
    const logs = parseInsightLogs([
      { id: 'homey:device:9c532ee2-ab17:measure_power.l1' },
    ]);
    expect(logs.get('9c532ee2-ab17/measure_power.l1')?.uri).toBe(
      'homey:device:9c532ee2-ab17'
    );
  });
});

describe('parseEntries', () => {
  it('reads {values:[{t, v}]} with ISO times, block length from spacing', () => {
    const parsed = parseEntries({
      values: [
        { t: '2026-09-13T12:00:00.000Z', v: null },
        { t: '2026-09-13T18:00:00.000Z', v: 26177.06 },
        { t: '2026-09-14T00:00:00.000Z', v: 26178.15 },
      ],
    });
    expect(parsed.recognised).toBe(true);
    expect(parsed.res).toBe(6 * H);
    expect(parsed.times).toHaveLength(3);
    expect(parsed.blocks).toEqual([
      { ts: S('2026-09-13T18:00:00Z'), value: 26177.06 },
      { ts: S('2026-09-14T00:00:00Z'), value: 26178.15 },
    ]);
  });

  it('reads a plain array, times in milliseconds, booleans as 1 and 0', () => {
    const t0 = S('2026-12-01T00:00:00Z') * 1000;
    const parsed = parseEntries([
      { t: t0, v: true },
      { t: t0 + H * 1000, v: false },
    ]);
    expect(parsed.blocks.map(b => b.value)).toEqual([1, 0]);
    expect(parsed.res).toBe(H);
  });

  it('does not recognise an answer without a list of entries', () => {
    expect(parseEntries({ foo: 1 }).recognised).toBe(false);
    expect(parseEntries({ values: [] }).recognised).toBe(true);
  });

  it('describes a shape by its field names, never its values', () => {
    expect(describeShape({ step: 1, secret: 'x' })).toBe('{step, secret}');
    expect(describeShape([{ t: 1, v: 2 }])).toBe('array(1) of {t, v}');
  });
});

describe('InsightsBackfill', () => {
  it('fills hours before its own recording and 6-hour blocks before that', async () => {
    const t = setup();
    await t.job.run();
    const rows = t.storage.readInsights(0, NOW * 2);
    const hours = rows.filter(r => r.res === H);
    const blocks = rows.filter(r => r.res === 6 * H);

    expect(hours.length).toBeGreaterThan(0);
    expect(
      hours.every(r => r.ts >= HOURLY_START && r.ts + H <= OWN_START)
    ).toBe(true);
    expect(hours.at(-1)?.ts).toBe(S('2026-11-30T18:00:00Z'));
    expect(blocks.length).toBeGreaterThan(0);
    expect(blocks[0]?.ts).toBe(VALUES_FROM);
    expect(blocks.every(r => r.ts + 6 * H <= HOURLY_START)).toBe(true);
    // Nothing from before the values start, and no last year: the values
    // begin in September, not at the start of the year.
    expect(t.source.calls.some(c => c.endsWith(LAST_YEAR_RESOLUTION))).toBe(
      false
    );

    expect(t.job.status).toMatchObject({
      state: 'done',
      // One log to fetch; measure_power has no log of its own here and no
      // energy_power either.
      total: 1,
      done: 1,
      noLog: 1,
      // 0.4.27: and which one.
      noLogNames: ['P1-meter: Som gebruik'],
      failed: 0,
      rows: rows.length,
      problem: null,
    });
    expect(t.events.at(-1)).toMatch(/^backfill: Insights backfill done/);
    expect(JSON.parse(t.storage.getMeta(DONE_META_KEY) ?? '[]').sort()).toEqual(
      ['p1/measure_power', 'p1/meter_power.consumed']
    );
    expect(JSON.parse(t.storage.getMeta(NO_LOG_META_KEY) ?? '[]')).toEqual([
      'p1/measure_power',
    ]);
  });

  it('does nothing on the next start once everything is done', async () => {
    const t = setup();
    await t.job.run();
    const again = new InsightsBackfill({
      storage: t.storage,
      source: () => t.source,
      selection: () => t.selection,
      scheduler: scheduler(),
      event: () => undefined,
      log: () => undefined,
      error: () => undefined,
      pauseMs: 0,
    });
    const calls = t.source.calls.length;
    await again.run();
    expect(again.status).toMatchObject({ state: 'done', total: 0, noLog: 1 });
    // Only the log list, to see whether a value without a log has one now.
    expect(t.source.calls.slice(calls)).toEqual(['logs']);
  });

  it('also reads last year when values reach the start of this year', async () => {
    const source = new FakeSource();
    source.answers[THIS_YEAR_RESOLUTION] = entries(YEAR_START, NOW, 6 * H);
    const t = setup(source);
    await t.job.run();
    const rows = t.storage.readInsights(0, NOW * 2);
    expect(source.calls.some(c => c.endsWith(LAST_YEAR_RESOLUTION))).toBe(true);
    expect(rows[0]?.ts).toBe(S('2024-12-31T18:00:00Z'));
    expect(rows.filter(r => r.ts < YEAR_START).length).toBe(
      (YEAR_START - S('2024-12-31T18:00:00Z')) / (6 * H)
    );
  });

  it('tries the full log id when Homey refuses the capability form', async () => {
    const source = new FakeSource();
    source.rejectCapabilityForm = true;
    const t = setup(source);
    await t.job.run();
    expect(t.job.status.failed).toBe(0);
    expect(t.job.status.rows).toBeGreaterThan(0);
    expect(
      source.calls.filter(c =>
        c.includes('homey:device:p1:meter_power.consumed')
      ).length
    ).toBeGreaterThanOrEqual(2);
  });

  it('stops and says what it saw when an answer is not understood', async () => {
    const source = new FakeSource();
    source.answers[HOURLY_RESOLUTION] = { foo: 1, bar: [] };
    const t = setup(source);
    await t.job.run();
    expect(t.job.status.state).toBe('problem');
    expect(t.job.status.problem).toBe('entries not understood: {foo, bar}');
    expect(t.storage.readInsights(0, NOW * 2)).toEqual([]);
    expect(t.events.at(-1)).toMatch(/^backfill_error:/);
    // Not marked done: a fixed app version tries again.
    expect(t.storage.getMeta(DONE_META_KEY)).not.toContain(
      'p1/meter_power.consumed'
    );
  });

  it('counts a failed request and leaves that value for the next start', async () => {
    const source = new FakeSource();
    source.getInsightEntries = async () => {
      throw new WebApiError('request failed: timeout', null);
    };
    const t = setup(source);
    await t.job.run();
    expect(t.job.status).toMatchObject({ state: 'done', failed: 1, noLog: 1 });
    expect(JSON.parse(t.storage.getMeta(DONE_META_KEY) ?? '[]')).toEqual([
      'p1/measure_power',
    ]);
  });

  it('leaves a value open when Homey answers without entries', async () => {
    const source = new FakeSource();
    source.answers[HOURLY_RESOLUTION] = { values: [] };
    source.answers[THIS_YEAR_RESOLUTION] = { values: [] };
    const t = setup(source);
    await t.job.run();
    expect(t.job.status).toMatchObject({ state: 'done', failed: 1, rows: 0 });
    expect(t.job.status.lastError).toMatch(/without entries/);
    expect(JSON.parse(t.storage.getMeta(DONE_META_KEY) ?? '[]')).toEqual([
      'p1/measure_power',
    ]);
  });

  it('stops after ten empty answers in a row without any data', async () => {
    const source = new FakeSource();
    source.answers[HOURLY_RESOLUTION] = { values: [] };
    source.answers[THIS_YEAR_RESOLUTION] = { values: [] };
    const t = setup(source);
    const logs: Record<string, unknown> = {};
    const caps: string[] = [];
    for (let i = 0; i < MAX_EMPTY_IN_A_ROW + 2; i++) {
      const cap = `measure_temperature.${i}`;
      caps.push(cap);
      t.storage.ensureSignal(
        { ...CONSUMED, key: `p1/${cap}`, capability: cap },
        OWN_START
      );
      logs[`homey:device:p1:${cap}`] = {
        id: `homey:device:p1:${cap}`,
        ownerUri: 'homey:device:p1',
        ownerId: cap,
        type: 'number',
      };
    }
    source.getInsightLogs = async () => logs;
    t.selection.devices.p1 = { name: 'P1-meter', caps };
    await t.job.run();
    expect(t.job.status.state).toBe('problem');
    expect(t.job.status.problem).toBe(
      `Homey answered without entries for ${MAX_EMPTY_IN_A_ROW} values in a row`
    );
    expect(t.storage.getMeta(DONE_META_KEY)).not.toContain(
      'measure_temperature'
    );
  });

  it('stops when asked, between requests', async () => {
    const t = setup();
    t.job.start(0);
    t.job.stop();
    expect(t.job.status.state).toBe('stopped');
    await new Promise(r => setTimeout(r, 5));
    expect(t.source.calls).toEqual([]);
  });
});

describe('namesByDevice (0.4.27)', () => {
  it('one line per device, and says how many it left out', () => {
    const v = (deviceName: string, title: string) => ({ deviceName, title });
    const list = [
      v('P1-meter', 'Frequentie'),
      v('EMS', 'Aan/uit'),
      v('P1-meter', 'Spanningsdips'),
    ];
    expect(namesByDevice(list)).toEqual([
      'EMS: Aan/uit',
      'P1-meter: Frequentie, Spanningsdips',
    ]);
    expect(namesByDevice(list, 2)).toEqual([
      'EMS: Aan/uit',
      'P1-meter: Frequentie',
      '… + 1',
    ]);
    expect(namesByDevice([])).toEqual([]);
  });
});

describe('logFor and replacedCapability', () => {
  const logs = parseInsightLogs({
    a: { id: 'homey:device:p1:energy_power' },
    b: { id: 'homey:device:p1:measure_power.l1' },
  });

  it('uses energy_power for measure_power only', () => {
    expect(logFor(logs, 'p1', 'measure_power')?.capability).toBe(
      'energy_power'
    );
    expect(logFor(logs, 'p1', 'measure_power.l1')?.capability).toBe(
      'measure_power.l1'
    );
    expect(logFor(logs, 'p1', 'measure_power.l2')).toBeUndefined();
  });

  it('maps a replaced device log to the value that continues it', () => {
    expect(replacedCapability('aecc_min_soc', false)).toBe('battery_min_soc');
    expect(replacedCapability('aecc_signal_strength', false)).toBe(
      'battery_wifi_signal'
    );
    expect(replacedCapability('energy_power', false)).toBe('measure_power');
    expect(replacedCapability('energy_power', true)).toBeNull();
    expect(replacedCapability('meter_power.charged', false)).toBe(
      'meter_power.charged'
    );
  });
});

describe('InsightsBackfill 0.2.5', () => {
  function job(
    storage: SqliteStorage,
    source: InsightsSource,
    selection: Selection,
    merges: { from: string; to: string }[] = []
  ) {
    return new InsightsBackfill({
      storage,
      source: () => source,
      selection: () => selection,
      scheduler: scheduler(),
      event: () => undefined,
      log: () => undefined,
      error: () => undefined,
      merges: () => merges,
      pauseMs: 0,
    });
  }

  it('fills power from energy_power, also for a value 0.2.4 found without a log', async () => {
    const t = setup();
    // As 0.2.4 left it: both done, only the counter has blocks.
    await t.job.run();
    t.storage.setMeta(
      DONE_META_KEY,
      '["p1/meter_power.consumed","p1/measure_power"]'
    );
    t.storage.setMeta(NO_LOG_META_KEY, 'not json');
    // A damaged or missing list is rebuilt from the blocks there are.
    const source = new FakeSource();
    source.getInsightLogs = async () => ({
      ...LOGS,
      'homey:device:p1:energy_power': {
        id: 'homey:device:p1:energy_power',
        ownerUri: 'homey:device:p1',
        ownerId: 'energy_power',
        type: 'number',
      },
    });
    const power = t.storage
      .listSignals()
      .find(s => s.key === 'p1/measure_power');
    const next = job(t.storage, source, t.selection);
    await next.run();
    expect(next.status).toMatchObject({ state: 'done', total: 1, noLog: 0 });
    expect(source.calls.filter(c => c.includes('energy_power')).length).toBe(2);
    expect(
      t.storage.readInsights(0, NOW * 2).some(r => r.signalId === power?.id)
    ).toBe(true);
    expect(JSON.parse(t.storage.getMeta(NO_LOG_META_KEY) ?? '[]')).toEqual([]);
  });

  it("puts a replaced device's Insights under the device that replaced it", async () => {
    const storage = new SqliteStorage(sqlite, null);
    const base = {
      deviceId: 'bat-new',
      deviceName: 'S2400',
      units: '%',
      kind: 'gauge' as const,
    };
    // After the merge on the Record tab: the new device's values, with
    // the first_seen of the old recording.
    for (const capability of [
      'measure_battery',
      'battery_min_soc',
      'measure_power',
    ]) {
      storage.ensureSignal(
        {
          ...base,
          key: `bat-new/${capability}`,
          capability,
          title: capability,
        },
        OWN_START
      );
    }
    const logs: Record<string, unknown> = {};
    for (const capability of [
      'measure_battery',
      'aecc_min_soc',
      'energy_power',
      'measure_power.pv',
    ]) {
      logs[`homey:device:aecc-old:${capability}`] = {
        id: `homey:device:aecc-old:${capability}`,
        ownerUri: 'homey:device:aecc-old',
        ownerId: capability,
        type: 'number',
      };
    }
    const source = new FakeSource();
    source.getInsightLogs = async () => logs;
    const selection: Selection = {
      devices: {
        'bat-new': {
          name: 'S2400',
          caps: ['measure_battery', 'battery_min_soc', 'measure_power'],
        },
      },
    };
    const first = job(storage, source, selection, [
      { from: 'aecc-old', to: 'bat-new' },
    ]);
    await first.run();

    // The new device has no logs of its own here; the old one fills three
    // values (measure_power.pv has nothing to continue).
    expect(first.status).toMatchObject({
      state: 'done',
      total: 3,
      noLog: 3,
      failed: 0,
    });
    expect(first.status.fromReplaced).toBe(first.status.rows);
    expect(first.status.rows).toBeGreaterThan(0);
    const ids = new Set(storage.insightsSignalIds());
    expect(
      storage
        .listSignals()
        .filter(s => ids.has(s.id))
        .map(s => s.capability)
        .sort()
    ).toEqual(['battery_min_soc', 'measure_battery', 'measure_power']);
    expect(
      JSON.parse(storage.getMeta(REPLACED_DONE_META_KEY) ?? '[]').sort()
    ).toEqual([
      'replaced:homey:device:aecc-old:aecc_min_soc',
      'replaced:homey:device:aecc-old:energy_power',
      'replaced:homey:device:aecc-old:measure_battery',
    ]);

    const again = job(storage, source, selection, [
      { from: 'aecc-old', to: 'bat-new' },
    ]);
    await again.run();
    expect(again.status).toMatchObject({ state: 'done', total: 0 });
  });
});

describe('a database that cannot be read or written (0.6.9)', () => {
  /** The run as the app starts it: from its timer, with nobody waiting. */
  const started = async (
    broken: Partial<SqliteStorage>,
    finished: (rows: number) => void = () => undefined
  ) => {
    const { storage, source, selection } = setup();
    const timers: (() => void)[] = [];
    const errors: string[] = [];
    const job = new InsightsBackfill({
      storage: new Proxy(storage, {
        get: (s, k) => {
          const own = (broken as Record<PropertyKey, unknown>)[k];
          const v = own ?? (s as unknown as Record<PropertyKey, unknown>)[k];
          return typeof v === 'function' ? v.bind(s) : v;
        },
      }),
      source: () => source,
      selection: () => selection,
      scheduler: {
        now: () => NOW * 1000,
        setTimeout: fn => timers.push(fn),
        clearTimeout: () => undefined,
      },
      event: () => undefined,
      log: () => undefined,
      error: (...a) => errors.push(a.join(' ')),
      finished,
      pauseMs: 0,
    });
    const loose: unknown[] = [];
    const note = (e: unknown): void => void loose.push(e);
    process.on('unhandledRejection', note);
    job.start();
    for (let i = 0; i < 40; i++) {
      timers.shift()?.();
      await new Promise(resolve => setImmediate(resolve));
    }
    process.off('unhandledRejection', note);
    return { job, errors, loose };
  };
  const full = (): never => {
    throw Object.assign(new Error('database or disk is full'), {
      code: 'ERR_SQLITE_ERROR',
    });
  };

  it('ends the run with its reason, never the app', async () => {
    for (const broken of [
      { setMeta: full },
      { listSignals: full },
      { insightsSignalIds: full },
    ]) {
      const r = await started(broken);
      expect(r.loose).toEqual([]);
      expect(r.job.status).toMatchObject({
        state: 'problem',
        problem: 'database or disk is full',
      });
      expect(r.errors.join()).toContain('Insights backfill stopped');
    }
  });

  it('an error of who is told about the end stays inside too', async () => {
    const r = await started({}, () => {
      throw new Error('plan service gone');
    });
    expect(r.loose).toEqual([]);
    expect(r.job.status.state).toBe('done');
    expect(r.errors.join()).toContain('plan service gone');
  });
});
