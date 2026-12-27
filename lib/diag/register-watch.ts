import {
  readControlRegistersSection,
  redact,
  REDACT_KEYS,
  REDACTED,
  type ControlRegisterReader,
} from '../diagnostics';
import { describeError } from '../logger';
import type {
  ControlFieldsResult,
  Scheduler,
  SchedulerHandle,
} from '../session';

/**
 * Periodic read-only watch on the battery's control registers, recording
 * what changes between reads. Nothing here writes to the battery.
 *
 * Two reads, both `Get Energycontrolparameters` through the session's
 * request queue, so they wait for an in-flight poll rather than opening a
 * connection of their own:
 *  - registers 3000-3130 by number, falling back to 3000-3039: the exact
 *    request the AECC diagnostics button already sends;
 *  - optionally, the named-field variant (`RegControlField`), which Sunpura's
 *    own Home Assistant integration sends and AECC never does. Its reply
 *    shape is not documented, so the reply is recorded as received and its
 *    top-level keys are kept when no register map can be found in it.
 *
 * Device management registers (56/57 hold the WiFi password) are never part
 * of either request.
 */

/**
 * Field names of the named-field variant, as listed by Sunpura's ha_ems
 * v1.1.0 for its default `RegControlField` query (reference only).
 */
export const CONTROL_FIELD_NAMES: readonly string[] = [
  'EnergyManagement',
  'PowerControlPeriod1',
  'PowerControlPeriod2',
  'PowerControlPeriod3',
  'PowerControlPeriod4',
  'PowerControlPeriod5',
  'PowerControlPeriod6',
  'PowerControlPeriod7',
  'PowerControlPeriod8',
  'PowerControlPeriod9',
  'PowerControlPeriod10',
  'PowerControlPeriod11',
  'PowerControlPeriod12',
  'PowerControlPeriod13',
  'PowerControlPeriod14',
  'PowerControlPeriod15',
  'PowerControlPeriod16',
  'BaseDischargePower',
  'PeriodValidTimestamp',
  'ScheduledModeEnabled',
  'PhaseDetectionEnabled',
  'MeterSelector',
  'SystemMaxPowerLimit',
];

// First read a while after start, so the session's own start-up reads and
// the staggered start of other devices are out of the way.
export const DEFAULT_INITIAL_DELAY_MS = 120_000;
export const DEFAULT_MAX_CHANGES = 100;

export type ChangeSource = 'register' | 'field';

export interface ValueChange {
  at: string;
  source: ChangeSource;
  key: string;
  // Null when the key was absent before (from) or is absent now (to).
  from: string | null;
  to: string | null;
}

export interface RegisterWatchBaseline {
  since: string | null;
  registers: Record<string, string>;
  registerRange: [number, number] | null;
  fields: Record<string, string>;
}

export interface RegisterWatchState {
  lastReadAt: string | null;
  baselineSince: string | null;
  registers: {
    ok: boolean | null;
    count: number;
    range: [number, number] | null;
    error: string | null;
  };
  fields: {
    enabled: boolean;
    ok: boolean | null;
    count: number;
    keys: string[];
    // Top-level keys of the last reply, kept when no register map was found
    // in it, so the unknown reply shape can be read off the Data page.
    responseKeys: string[];
    error: string | null;
  };
  // Newest last, capped.
  changes: ValueChange[];
}

export interface RegisterWatchConfig {
  // 0 or less switches the periodic read off.
  intervalMs: number;
  readFieldNames: boolean;
}

export interface RegisterWatchUpdate {
  state: RegisterWatchState;
  baseline: RegisterWatchBaseline;
  baselineChanged: boolean;
  newChanges: ValueChange[];
}

export interface RegisterWatchDeps {
  readRegisters: ControlRegisterReader;
  readFields: (names: readonly string[]) => Promise<ControlFieldsResult | null>;
  scheduler: Scheduler;
  config: () => RegisterWatchConfig;
  onUpdate: (update: RegisterWatchUpdate) => void | Promise<void>;
  onError?: (error: unknown) => void;
  baseline?: RegisterWatchBaseline | null;
  initialDelayMs?: number;
  maxChanges?: number;
}

export function emptyBaseline(): RegisterWatchBaseline {
  return { since: null, registers: {}, registerRange: null, fields: {} };
}

/**
 * Strings for comparison and storage. Keys in REDACT_KEYS are masked at any
 * depth, null and undefined values are dropped.
 */
export function normaliseValues(
  params: Record<string, unknown>
): Record<string, string> {
  const out: Record<string, string> = {};
  for (const [key, value] of Object.entries(params)) {
    if (value === null || value === undefined) continue;
    if (REDACT_KEYS.has(key)) {
      out[key] = REDACTED;
    } else if (typeof value === 'object') {
      out[key] = JSON.stringify(redact(value));
    } else {
      out[key] = String(value);
    }
  }
  return out;
}

function compareKeys(a: string, b: string): number {
  const na = Number(a);
  const nb = Number(b);
  if (Number.isFinite(na) && Number.isFinite(nb)) return na - nb;
  return a.localeCompare(b);
}

/**
 * Changes from `previous` to `next`. With `scope` 'present' only keys in
 * `next` are compared, for a read that covered fewer keys than the baseline
 * (the fallback range): a key it did not ask for is not a removed key.
 */
export function diffValues(
  previous: Record<string, string>,
  next: Record<string, string>,
  at: string,
  source: ChangeSource,
  scope: 'all' | 'present' = 'all'
): ValueChange[] {
  const keys = new Set(Object.keys(next));
  if (scope === 'all') for (const key of Object.keys(previous)) keys.add(key);
  const changes: ValueChange[] = [];
  for (const key of [...keys].sort(compareKeys)) {
    const from = previous[key] ?? null;
    const to = next[key] ?? null;
    if (from !== to) changes.push({ at, source, key, from, to });
  }
  return changes;
}

function rangeWidth(range: [number, number] | null): number {
  return range === null ? 0 : range[1] - range[0];
}

function sameRange(
  a: [number, number] | null,
  b: [number, number] | null
): boolean {
  return a !== null && b !== null && a[0] === b[0] && a[1] === b[1];
}

export class RegisterWatch {
  private readonly deps: RegisterWatchDeps;
  private baseline: RegisterWatchBaseline;
  private readonly state: RegisterWatchState;
  private timer: SchedulerHandle | null = null;
  private stopped = true;
  private inFlight = false;

  constructor(deps: RegisterWatchDeps) {
    this.deps = deps;
    this.baseline = deps.baseline
      ? {
          ...emptyBaseline(),
          ...deps.baseline,
        }
      : emptyBaseline();
    this.state = {
      lastReadAt: null,
      baselineSince: this.baseline.since,
      registers: { ok: null, count: 0, range: null, error: null },
      fields: {
        enabled: deps.config().readFieldNames,
        ok: null,
        count: 0,
        keys: [],
        responseKeys: [],
        error: null,
      },
      changes: [],
    };
  }

  get currentState(): RegisterWatchState {
    return structuredClone(this.state);
  }

  start(): void {
    this.stopped = false;
    this.schedule(this.deps.initialDelayMs ?? DEFAULT_INITIAL_DELAY_MS);
  }

  stop(): void {
    this.stopped = true;
    this.clearTimer();
  }

  /** After a config change: the next read follows the (new) interval. */
  reschedule(): void {
    if (this.stopped) return;
    this.clearTimer();
    this.state.fields.enabled = this.deps.config().readFieldNames;
    this.schedule(this.deps.config().intervalMs);
  }

  /** One read of registers (and fields when enabled). Never throws. */
  async readNow(): Promise<void> {
    if (this.inFlight) return;
    this.inFlight = true;
    try {
      const nowMs = this.deps.scheduler.now();
      const at = new Date(nowMs).toISOString();
      const newChanges: ValueChange[] = [];
      let baselineChanged = false;

      // Registers by number.
      const section = await readControlRegistersSection(
        this.deps.readRegisters,
        () => nowMs
      );
      const values = normaliseValues(section.registers);
      const count = Object.keys(values).length;
      this.state.registers = {
        ok: count > 0,
        count,
        range: count > 0 ? section.range : null,
        error: section.error,
      };
      if (count > 0) {
        if (this.baseline.registerRange === null) {
          this.baseline.registers = values;
          this.baseline.registerRange = section.range;
          baselineChanged = true;
        } else {
          const full = sameRange(this.baseline.registerRange, section.range);
          const changes = diffValues(
            this.baseline.registers,
            values,
            at,
            'register',
            full ? 'all' : 'present'
          );
          newChanges.push(...changes);
          this.baseline.registers = full
            ? values
            : { ...this.baseline.registers, ...values };
          if (
            rangeWidth(section.range) > rangeWidth(this.baseline.registerRange)
          ) {
            this.baseline.registerRange = section.range;
            baselineChanged = true;
          }
          if (changes.length > 0) baselineChanged = true;
        }
      }

      // Named fields, only when switched on.
      const config = this.deps.config();
      this.state.fields.enabled = config.readFieldNames;
      if (config.readFieldNames) {
        const fieldChanges = await this.readFields(at);
        if (fieldChanges !== null) {
          newChanges.push(...fieldChanges.changes);
          if (fieldChanges.baselineChanged) baselineChanged = true;
        }
      }

      if (this.baseline.since === null && baselineChanged) {
        this.baseline.since = at;
      }
      this.state.baselineSince = this.baseline.since;
      this.state.lastReadAt = at;
      this.state.changes.push(...newChanges);
      const max = this.deps.maxChanges ?? DEFAULT_MAX_CHANGES;
      if (this.state.changes.length > max) {
        this.state.changes.splice(0, this.state.changes.length - max);
      }

      await this.deps.onUpdate({
        state: this.currentState,
        baseline: structuredClone(this.baseline),
        baselineChanged,
        newChanges,
      });
    } catch (error) {
      this.deps.onError?.(error);
    } finally {
      this.inFlight = false;
    }
  }

  private async readFields(
    at: string
  ): Promise<{ changes: ValueChange[]; baselineChanged: boolean } | null> {
    const fields = this.state.fields;
    try {
      const result = await this.deps.readFields(CONTROL_FIELD_NAMES);
      if (result === null) {
        fields.ok = false;
        fields.error = 'no response';
        return null;
      }
      fields.responseKeys = [...result.responseKeys].sort();
      if (result.params === null) {
        fields.ok = false;
        fields.count = 0;
        fields.keys = [];
        fields.error = `no register map in the reply, keys=[${fields.responseKeys.join(', ')}]`;
        return null;
      }
      const values = normaliseValues(result.params);
      fields.ok = true;
      fields.error = null;
      fields.keys = Object.keys(values).sort(compareKeys);
      fields.count = fields.keys.length;
      if (Object.keys(this.baseline.fields).length === 0) {
        if (fields.count === 0) return null;
        this.baseline.fields = values;
        return { changes: [], baselineChanged: true };
      }
      const changes = diffValues(this.baseline.fields, values, at, 'field');
      this.baseline.fields = values;
      return { changes, baselineChanged: changes.length > 0 };
    } catch (error) {
      fields.ok = false;
      fields.error = describeError(error);
      return null;
    }
  }

  private schedule(delayMs: number): void {
    if (this.stopped) return;
    if (this.deps.config().intervalMs <= 0) return;
    this.timer = this.deps.scheduler.setTimeout(() => {
      this.timer = null;
      void this.readNow().finally(() => {
        this.schedule(this.deps.config().intervalMs);
      });
    }, delayMs);
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    this.deps.scheduler.clearTimeout(this.timer);
    this.timer = null;
  }
}
