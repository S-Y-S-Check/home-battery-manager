import { getHeapStatistics } from 'node:v8';
import type { TextLang } from '../ems/text-lang';

/**
 * 0.4.11: which task pushes the app's memory up.
 *
 * Measured 12-12 (export 04n1LW9P): the JavaScript heap stays small (used
 * 14–24 MB, reserved 15–28 MB, external ± 4 MB) while Homey's RAM figure
 * goes 89 → 155 MB, in steps (first plan run +16.5 MB, the settings page
 * opened +21 MB). What grows is outside the heap, and Homey Self-Hosted
 * gives the app only its peak (getrusage maxRSS; process.memoryUsage()
 * fails there). So every task worth knowing runs inside `run`/`runAsync`:
 * when the peak rose during it, the task, the rise, the heap and the time
 * are kept (last KEEP in memory, and through `record` as an event).
 *
 * Never throws and never changes what the task returns.
 */

export interface MemPoint {
  /** Peak resident set size of the process so far, MB. */
  maxRssMb: number | null;
  heapUsedMb: number | null;
  heapTotalMb: number | null;
}

export interface MemStep {
  /** End of the task, ms since 1970. */
  at: number;
  task: string;
  /** Peak RSS before and after the task, MB. */
  fromMb: number;
  toMb: number;
  heapUsedMb: number | null;
  heapTotalMb: number | null;
  ms: number;
  /** Other tasks running at the same time (async), or the outer task. */
  with: string[];
}

export interface MemProbeOptions {
  read?: () => MemPoint;
  now?: () => number;
  /** Smallest rise of the peak that is kept, MB. */
  minMb?: number;
  keep?: number;
}

const MIN_MB = 0.5;
const KEEP = 40;

function mb(bytes: number): number {
  return Math.round((bytes / 1024 / 1024) * 10) / 10;
}

/** The peak RSS (kilobytes from getrusage) and the V8 heap, now. */
export function memPoint(): MemPoint {
  let maxRssMb: number | null = null;
  let heapUsedMb: number | null = null;
  let heapTotalMb: number | null = null;
  try {
    maxRssMb = mb(process.resourceUsage().maxRSS * 1024);
  } catch {
    // not on this platform
  }
  try {
    const h = getHeapStatistics();
    heapUsedMb = mb(h.used_heap_size);
    heapTotalMb = mb(h.total_heap_size);
  } catch {
    // not on this platform
  }
  return { maxRssMb, heapUsedMb, heapTotalMb };
}

function nl(value: number): string {
  return value.toFixed(1).replace('.', ',');
}

/**
 * 0.4.29: "planrun · plan" runs inside "planrun": that is the same
 * rise, not another task beside it. A task that another one in the list is
 * a part of says nothing more.
 */
export function memWithText(task: string, others: readonly string[]): string {
  const inside = (part: string, whole: string): boolean =>
    part.startsWith(`${whole} · `);
  const outer = others.filter(o => inside(task, o));
  // "na pagina": a rise between two tasks, after the last one.
  const after = others.filter(o => o.startsWith('na '));
  const beside = others.filter(
    o =>
      !outer.includes(o) &&
      !after.includes(o) &&
      !others.some(x => inside(x, o))
  );
  return [
    ...(outer.length > 0 ? [`onderdeel van ${outer.join(', ')}`] : []),
    ...after,
    ...(beside.length > 0 ? [`tegelijk: ${beside.join(', ')}`] : []),
  ].join(' · ');
}

/**
 * 0.6.7: the parts of a task's name in English, for tab Systeem. The Dutch
 * names stay the ones the probe works with (`isRunning`, "is a part of"),
 * writes to the log and keeps in the database. A part that is not here
 * ("database", "widget", a page's name) reads the same in both languages; a
 * test looks up every name in the source.
 */
const TASK_EN: Readonly<Record<string, string>> = {
  planrun: 'plan run',
  adempauze: 'breather',
  apparaten: 'devices',
  prijzen: 'prices',
  verbruiksprofiel: 'consumption profile',
  'kou leren': 'learning the cold',
  'uitvoering op papier': 'execution on paper',
  'verwachting bewaren': 'keeping the forecast',
  'prijzen bewaren': 'keeping the prices',
  'grootverbruikers, redenen': 'big consumers, reasons',
  'apparaten bewaken': 'watching the devices',
  'onbekende pieken': 'unknown peaks',
  energie: 'energy',
  evaluatie: 'evaluation',
  strategieën: 'strategies',
  meldingen: 'messages',
  zonadvies: 'solar advice',
  terugrekenen: 'recalculation',
  sluipverbruik: 'standby use',
  rapport: 'report',
  'nu (pagina, widgets)': 'now (page, widgets)',
  zon: 'sun',
  'bewaarde verwachting': 'kept forecast',
  temperaturen: 'temperatures',
  bewaren: 'keeping',
  minuut: 'minute',
  samenvatten: 'summarising',
  opschonen: 'cleaning up',
  'rendement van de accu': 'efficiency of the battery',
  tellen: 'counting',
  'accu per dag': 'battery per day',
  'Insights inhalen': 'fetching Insights',
  zelftest: 'self test',
  'plan en zon': 'plan and sun',
  'groep bewaken': 'watching the group',
  'beurten volgen': 'following the runs',
  pagina: 'page',
  'tussen taken': 'between tasks',
};

/** A task's name in the language of Homey; "na " (after) stays in front. */
export function taskName(task: string, lang: TextLang): string {
  if (lang === 'nl') return task;
  if (task.startsWith('na ')) return `na ${taskName(task.slice(3), lang)}`;
  return task
    .split(' · ')
    .map(p => TASK_EN[p] ?? p)
    .join(' · ');
}

/** The kept steps for the page, their tasks in the language of Homey. */
export function memStepsIn(
  steps: readonly MemStep[],
  lang: TextLang
): MemStep[] {
  return steps.map(s => ({
    ...s,
    task: taskName(s.task, lang),
    with: s.with.map(w => taskName(w, lang)),
  }));
}

/** One step in plain words, for the event list and the log. */
export function memStepText(step: MemStep): string {
  const rise = Math.round((step.toMb - step.fromMb) * 10) / 10;
  const others = memWithText(step.task, step.with);
  return (
    `${step.task}: piek ${nl(step.fromMb)} → ${nl(step.toMb)} MB (+${nl(rise)})` +
    (step.heapTotalMb === null ? '' : ` · heap ${nl(step.heapTotalMb)} MB`) +
    ` · ${step.ms} ms` +
    (others === '' ? '' : ` · ${others}`)
  );
}

export class MemProbe {
  private readonly list: MemStep[] = [];
  private readonly running: string[] = [];
  private record: ((step: MemStep) => void) | null = null;
  // The peak when the last task began or ended, and which task ended.
  private last: { peak: number; at: number; task: string | null } | null = null;

  constructor(private readonly options: MemProbeOptions = {}) {}

  /** Where a kept step goes besides the list (an event row). */
  onStep(record: ((step: MemStep) => void) | null): void {
    this.record = record;
  }

  run<T>(task: string, fn: () => T): T {
    const start = this.begin(task);
    try {
      return fn();
    } finally {
      this.end(task, start);
    }
  }

  async runAsync<T>(task: string, fn: () => Promise<T>): Promise<T> {
    const start = this.begin(task);
    try {
      return await fn();
    } finally {
      this.end(task, start);
    }
  }

  /** 0.6.3: one of these tasks is in progress (exact names). */
  isRunning(...tasks: string[]): boolean {
    return tasks.some(t => this.running.includes(t));
  }

  /** The kept steps, oldest first. */
  steps(): MemStep[] {
    return [...this.list];
  }

  private read(): MemPoint {
    try {
      return (this.options.read ?? memPoint)();
    } catch {
      return { maxRssMb: null, heapUsedMb: null, heapTotalMb: null };
    }
  }

  private now(): number {
    return (this.options.now ?? Date.now)();
  }

  private begin(task: string): { peak: number | null; t0: number } {
    const point = this.read();
    const start = { peak: point.maxRssMb, t0: this.now() };
    // A rise since the last task ended happened outside every task (for
    // instance while Homey sent an answer to the page): say after what.
    // 0.4.12: only when no task runs now; else the running task reports it
    // itself (12-12 19:31:05 showed the same +8.1 MB twice).
    if (
      this.running.length === 0 &&
      this.last !== null &&
      start.peak !== null &&
      start.peak - this.last.peak >= (this.options.minMb ?? MIN_MB)
    ) {
      this.keep({
        at: start.t0,
        task: 'tussen taken',
        fromMb: this.last.peak,
        toMb: start.peak,
        heapUsedMb: point.heapUsedMb,
        heapTotalMb: point.heapTotalMb,
        ms: Math.max(0, Math.round(start.t0 - this.last.at)),
        with: this.last.task === null ? [] : [`na ${this.last.task}`],
      });
    }
    if (start.peak !== null) {
      this.last = {
        peak: start.peak,
        at: start.t0,
        task: this.last?.task ?? null,
      };
    }
    this.running.push(task);
    return start;
  }

  private end(task: string, start: { peak: number | null; t0: number }): void {
    const i = this.running.lastIndexOf(task);
    if (i >= 0) this.running.splice(i, 1);
    try {
      const after = this.read();
      const t = this.now();
      if (after.maxRssMb !== null) {
        this.last = { peak: after.maxRssMb, at: t, task };
      }
      if (start.peak === null || after.maxRssMb === null) return;
      if (after.maxRssMb - start.peak < (this.options.minMb ?? MIN_MB)) return;
      this.keep({
        at: t,
        task,
        fromMb: start.peak,
        toMb: after.maxRssMb,
        heapUsedMb: after.heapUsedMb,
        heapTotalMb: after.heapTotalMb,
        ms: Math.max(0, Math.round(t - start.t0)),
        with: [...new Set(this.running)],
      });
    } catch {
      // measuring must never break the task
    }
  }

  private keep(step: MemStep): void {
    try {
      this.list.push(step);
      const keep = this.options.keep ?? KEEP;
      if (this.list.length > keep) this.list.splice(0, this.list.length - keep);
      this.record?.(step);
    } catch {
      // measuring must never break the task
    }
  }
}

/** One probe for the whole app (the services and the API share it). */
export const memProbe = new MemProbe();
