import { describe, expect, it, vi } from 'vitest';
import type { Scheduler, SchedulerHandle } from '../session';
import { ResponseShapeError } from '../protocol/frames';
import { REDACTED } from '../diagnostics';
import {
  CONTROL_FIELD_NAMES,
  DEFAULT_INITIAL_DELAY_MS,
  diffValues,
  normaliseValues,
  RegisterWatch,
  type RegisterWatchConfig,
  type RegisterWatchDeps,
  type RegisterWatchUpdate,
} from './register-watch';

interface Call {
  ms: number;
  cancelled: boolean;
  handler: () => void;
}

function fakeScheduler(): { scheduler: Scheduler; calls: Call[] } {
  const calls: Call[] = [];
  let now = Date.parse('2026-12-01T08:00:00Z');
  return {
    calls,
    scheduler: {
      setTimeout: (handler, ms) => {
        const call = { ms, cancelled: false, handler };
        calls.push(call);
        return call;
      },
      clearTimeout: (handle: SchedulerHandle) => {
        (handle as Call).cancelled = true;
      },
      now: () => (now += 1000),
    },
  };
}

function registers(
  overrides: Record<string, string> = {},
  last = 3130
): Record<string, string> {
  const out: Record<string, string> = {};
  for (let r = 3000; r <= last; r += 1) out[String(r)] = '0';
  return { ...out, ...overrides };
}

function setup(
  options: {
    config?: Partial<RegisterWatchConfig>;
    readRegisters?: RegisterWatchDeps['readRegisters'];
    readFields?: RegisterWatchDeps['readFields'];
    baseline?: RegisterWatchDeps['baseline'];
  } = {}
) {
  const { scheduler, calls } = fakeScheduler();
  const config: RegisterWatchConfig = {
    intervalMs: 5 * 60_000,
    readFieldNames: false,
    ...options.config,
  };
  const updates: RegisterWatchUpdate[] = [];
  const readRegisters = vi.fn(
    options.readRegisters ?? (async () => registers())
  );
  const readFields = vi.fn(
    options.readFields ??
      (async () => ({
        params: { MeterSelector: '1' },
        responseKeys: ['ControlInfo'],
      }))
  );
  const onError = vi.fn();
  const watch = new RegisterWatch({
    readRegisters,
    readFields,
    scheduler,
    config: () => config,
    baseline: options.baseline,
    onUpdate: update => {
      updates.push(update);
    },
    onError,
  });
  return { watch, calls, config, updates, readRegisters, readFields, onError };
}

describe('normaliseValues', () => {
  it('stringifies, drops nulls and masks redacted keys', () => {
    expect(
      normaliseValues({
        '3023': 10,
        '3027': '2026-09-30 00:00:00',
        gone: null,
        StorageSN: 'ABC123',
        nested: { serial: 'X', ok: 1 },
      })
    ).toEqual({
      '3023': '10',
      '3027': '2026-09-30 00:00:00',
      StorageSN: REDACTED,
      nested: JSON.stringify({ serial: REDACTED, ok: 1 }),
    });
  });
});

describe('diffValues', () => {
  const at = '2026-12-01T08:00:00.000Z';

  it('reports changed, added and removed keys in register order', () => {
    expect(
      diffValues(
        { '3010': 'a', '3003': 'x', '3100': 'gone' },
        { '3003': 'y', '3010': 'a', '3020': 'new' },
        at,
        'register'
      )
    ).toEqual([
      { at, source: 'register', key: '3003', from: 'x', to: 'y' },
      { at, source: 'register', key: '3020', from: null, to: 'new' },
      { at, source: 'register', key: '3100', from: 'gone', to: null },
    ]);
  });

  it('with scope “present” does not call unread keys removed', () => {
    expect(
      diffValues(
        { '3003': 'x', '3100': 'kept' },
        { '3003': 'x' },
        at,
        'register',
        'present'
      )
    ).toEqual([]);
  });
});

describe('RegisterWatch reads', () => {
  it('takes a baseline first and records no changes for it', async () => {
    const { watch, updates } = setup();
    await watch.readNow();
    expect(updates).toHaveLength(1);
    const update = updates[0]!;
    expect(update.newChanges).toEqual([]);
    expect(update.baselineChanged).toBe(true);
    expect(update.baseline.registerRange).toEqual([3000, 3130]);
    expect(Object.keys(update.baseline.registers)).toHaveLength(131);
    expect(update.state.registers).toMatchObject({ ok: true, count: 131 });
    expect(update.state.baselineSince).not.toBeNull();
  });

  it('records a changed register on the next read', async () => {
    let call = 0;
    const { watch, updates } = setup({
      readRegisters: async () =>
        call++ === 0
          ? registers({ '3003': '1,00:00,23:59,0,0,0,0,0,0,100,10' })
          : registers({ '3003': '1,00:00,23:59,300,0,0,0,0,0,100,10' }),
    });
    await watch.readNow();
    await watch.readNow();
    const second = updates[1]!;
    expect(second.newChanges).toHaveLength(1);
    expect(second.newChanges[0]).toMatchObject({
      source: 'register',
      key: '3003',
      from: '1,00:00,23:59,0,0,0,0,0,0,100,10',
      to: '1,00:00,23:59,300,0,0,0,0,0,100,10',
    });
    expect(second.baselineChanged).toBe(true);
    expect(second.state.changes).toHaveLength(1);
  });

  it('compares against a baseline restored from the store', async () => {
    const { watch, updates } = setup({
      baseline: {
        since: '2026-11-30T00:00:00.000Z',
        registers: registers({ '3024': '98' }),
        registerRange: [3000, 3130],
        fields: {},
      },
      readRegisters: async () => registers({ '3024': '100' }),
    });
    await watch.readNow();
    expect(updates[0]!.newChanges.map(c => [c.key, c.from, c.to])).toEqual([
      ['3024', '98', '100'],
    ]);
    expect(updates[0]!.state.baselineSince).toBe('2026-11-30T00:00:00.000Z');
  });

  it('falls back to 3000-3039 without calling the rest removed', async () => {
    let call = 0;
    const { watch, updates } = setup({
      readRegisters: async addresses => {
        call += 1;
        if (call === 1) return registers();
        // Second round: the wide read fails, the fallback answers.
        if (addresses.length > 40) return null;
        return registers({}, 3039);
      },
    });
    await watch.readNow();
    await watch.readNow();
    const second = updates[1]!;
    expect(second.state.registers).toMatchObject({
      ok: true,
      count: 40,
      range: [3000, 3039],
    });
    expect(second.newChanges).toEqual([]);
    expect(Object.keys(second.baseline.registers)).toHaveLength(131);
    expect(second.baseline.registerRange).toEqual([3000, 3130]);
  });

  it('reports a failed read without touching the baseline', async () => {
    let call = 0;
    const { watch, updates } = setup({
      readRegisters: async () => (call++ === 0 ? registers() : null),
    });
    await watch.readNow();
    await watch.readNow();
    const second = updates[1]!;
    expect(second.state.registers.ok).toBe(false);
    expect(second.state.registers.error).toMatch(/no response/);
    expect(second.baselineChanged).toBe(false);
    expect(Object.keys(second.baseline.registers)).toHaveLength(131);
  });

  it('records an unexpected reply shape as an error', async () => {
    const { watch, updates } = setup({
      readRegisters: async () => {
        throw new ResponseShapeError(['Result']);
      },
    });
    await watch.readNow();
    expect(updates[0]!.state.registers.ok).toBe(false);
    expect(updates[0]!.state.registers.error).toMatch(/keys=\[Result\]/);
  });

  it('caps the change list', async () => {
    let call = 0;
    const { watch, updates } = setup({
      readRegisters: async () => {
        call += 1;
        const all = registers();
        for (const key of Object.keys(all)) all[key] = String(call);
        return all;
      },
    });
    await watch.readNow();
    await watch.readNow();
    await watch.readNow();
    const last = updates[2]!;
    expect(last.newChanges).toHaveLength(131);
    expect(last.state.changes).toHaveLength(100);
  });
});

describe('RegisterWatch named fields', () => {
  it('never asks for named fields while switched off', async () => {
    const { watch, readFields, updates } = setup();
    await watch.readNow();
    expect(readFields).not.toHaveBeenCalled();
    expect(updates[0]!.state.fields.enabled).toBe(false);
  });

  it('asks for the Sunpura field list and diffs the reply when on', async () => {
    let call = 0;
    const { watch, readFields, updates } = setup({
      config: { readFieldNames: true },
      readFields: async () => ({
        params: {
          MeterSelector: call++ === 0 ? '1' : '2',
          PeriodValidTimestamp: '0',
        },
        responseKeys: ['ControlInfo'],
      }),
    });
    await watch.readNow();
    await watch.readNow();
    expect(readFields).toHaveBeenCalledWith(CONTROL_FIELD_NAMES);
    expect(updates[0]!.state.fields).toMatchObject({
      enabled: true,
      ok: true,
      count: 2,
      keys: ['MeterSelector', 'PeriodValidTimestamp'],
    });
    expect(updates[0]!.baseline.fields).toEqual({
      MeterSelector: '1',
      PeriodValidTimestamp: '0',
    });
    expect(updates[1]!.newChanges).toEqual([
      expect.objectContaining({
        source: 'field',
        key: 'MeterSelector',
        from: '1',
        to: '2',
      }),
    ]);
  });

  it('keeps the reply keys when the reply has no register map', async () => {
    const { watch, updates } = setup({
      config: { readFieldNames: true },
      readFields: async () => ({
        params: null,
        responseKeys: ['Result', 'ControlInfoField'],
      }),
    });
    await watch.readNow();
    expect(updates[0]!.state.fields).toMatchObject({
      ok: false,
      responseKeys: ['ControlInfoField', 'Result'],
    });
    expect(updates[0]!.state.fields.error).toMatch(/ControlInfoField/);
    // Registers were still read and baselined.
    expect(updates[0]!.state.registers.ok).toBe(true);
  });

  it('turns a throwing field read into an error, not a crash', async () => {
    const { watch, updates, onError } = setup({
      config: { readFieldNames: true },
      readFields: async () => {
        throw new Error('boom');
      },
    });
    await watch.readNow();
    expect(onError).not.toHaveBeenCalled();
    expect(updates[0]!.state.fields).toMatchObject({
      ok: false,
      error: 'boom',
    });
  });
});

describe('RegisterWatch schedule', () => {
  it('first reads after the initial delay, then every interval', async () => {
    const { watch, calls, readRegisters } = setup();
    watch.start();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.ms).toBe(DEFAULT_INITIAL_DELAY_MS);
    calls[0]!.handler();
    await vi.waitFor(() => expect(calls).toHaveLength(2));
    expect(readRegisters).toHaveBeenCalled();
    expect(calls[1]!.ms).toBe(5 * 60_000);
  });

  it('schedules nothing with interval 0, and resumes on reschedule', () => {
    const { watch, calls, config } = setup({ config: { intervalMs: 0 } });
    watch.start();
    expect(calls).toHaveLength(0);
    config.intervalMs = 60_000;
    watch.reschedule();
    expect(calls).toHaveLength(1);
    expect(calls[0]!.ms).toBe(60_000);
  });

  it('cancels the pending read on stop and ignores reschedule after it', () => {
    const { watch, calls } = setup();
    watch.start();
    watch.stop();
    expect(calls[0]!.cancelled).toBe(true);
    watch.reschedule();
    expect(calls).toHaveLength(1);
  });

  it('does not run two reads at once', async () => {
    let release: () => void = () => undefined;
    const { watch, readRegisters } = setup({
      readRegisters: () =>
        new Promise(resolve => {
          release = () => resolve(registers());
        }),
    });
    const first = watch.readNow();
    await watch.readNow();
    release();
    await first;
    expect(readRegisters).toHaveBeenCalledTimes(1);
  });
});
