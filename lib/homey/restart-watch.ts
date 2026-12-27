import { readFileSync, rmSync, writeFileSync } from 'node:fs';
import path from 'node:path';
import {
  beginRun,
  lastWarning,
  readKept,
  readNote,
  RUNS_KEY,
  type Begun,
  type End,
  type Run,
  type RunNote,
  type WarnKind,
  type Warning,
} from '../diag/restarts';

/**
 * 0.7.2: the note a run of the app leaves for the next one (`restarts.ts`), and
 * what Homey says before it stops an app.
 *
 * The note is a small file, written in one go: when the app is being stopped
 * there is no time to wait for a setting or the database. It has times and one
 * word in it, nothing of the user: /userdata can be read on the home network.
 *
 * Asked to stop: the event `unload`, `onUninit`, or the process that ends in
 * the ordinary way. On which Homey which of them comes is not written down
 * anywhere, and not every Homey gives one (athombv/homey-apps-sdk-issues #259,
 * #401, #451); so all three are listened to, and before them the signal to stop
 * and Homey that is gone itself. What goes wrong after that is no fault of the
 * app: Homey takes it apart while it still runs (makers in #259: it crashes most
 * times it gets restarted or updated). An error that ends the app is
 * seen by `uncaughtExceptionMonitor`, which changes nothing in what happens. A
 * promise that nobody caught goes past that when Homey handles it itself. So
 * that is heard as well, but only when somebody does already: the first one
 * who listens to it changes what Node.js does with it.
 *
 * `memwarn` and `cpuwarn` are only written down and told. The order to the
 * battery is not touched: when they come is not documented (forum: from 150 MB,
 * the fifth in a row ends the app), and a short peak of this app comes near
 * that in ordinary use, without being stopped.
 *
 * Nothing here can stop the app or the steering: every step catches its own.
 */

export const NOTE_FILE = 'app-stop.json';
/** Still running so long after an error: it was not the end. */
const SURVIVED_MS = 10_000;
const DAY_MS = 24 * 3_600_000;

/** The process, as far as this needs it. */
export interface Proc {
  readonly pid: number;
  readonly ppid: number;
  on(event: string, listener: (...args: unknown[]) => void): unknown;
  prependListener(
    event: string,
    listener: (...args: unknown[]) => void
  ): unknown;
  listenerCount(event: string): number;
  removeListener(
    event: string,
    listener: (...args: unknown[]) => void
  ): unknown;
}

export interface RestartWatchDeps {
  userdataDir: string;
  settings: () => {
    get(key: string): unknown;
    set(key: string, value: unknown): void;
  };
  now: () => number;
  /** How long the computer runs (s); throws or null when it cannot tell. */
  uptimeS: () => number | null;
  proc: Proc;
  later: (fn: () => void, ms: number) => unknown;
  /** A warning of Homey came in. */
  warned?: (w: Warning, last: boolean) => void;
  error: (...args: unknown[]) => void;
}

const numbers = (args: readonly unknown[]): [number | null, number | null] => {
  const [a, b] = args;
  const o = (typeof a === 'object' && a !== null ? a : {}) as {
    count?: unknown;
    limit?: unknown;
  };
  const num = (x: unknown): number | null =>
    typeof x === 'number' && Number.isFinite(x) ? x : null;
  return [num(o.count ?? a), num(o.limit ?? b)];
};

export class RestartWatch {
  private note: RunNote = {};
  private crashMs: number | null = null;
  private readonly heard: Array<[string, (...args: unknown[]) => void]> = [];
  /** The warnings since the app started, for tab Systeem. */
  private readonly warnings: Partial<
    Record<WarnKind, Warning & { n: number }>
  > = {};

  constructor(private readonly deps: RestartWatchDeps) {}

  private safe<T>(what: string, fn: () => T): T | null {
    try {
      return fn();
    } catch (error) {
      try {
        this.deps.error(`Restart watch, ${what}:`, error);
      } catch {
        // The app is ending.
      }
      return null;
    }
  }

  private get file(): string {
    return path.join(this.deps.userdataDir, NOTE_FILE);
  }

  private write(): void {
    this.safe('note', () =>
      writeFileSync(this.file, JSON.stringify(this.note))
    );
  }

  private taken(): RunNote {
    let raw: string;
    try {
      raw = readFileSync(this.file, 'utf8');
    } catch {
      return {}; // there is none
    }
    this.safe('note away', () => rmSync(this.file, { force: true }));
    try {
      return readNote(JSON.parse(raw));
    } catch {
      return {};
    }
  }

  private runNow(version: string | null): Run {
    const atMs = this.deps.now();
    let up: number | null = null;
    try {
      up = this.deps.uptimeS();
    } catch {
      // Not on every Homey.
    }
    return {
      atMs,
      version,
      pid: this.deps.proc.pid,
      ppid: this.deps.proc.ppid,
      bootMs:
        up !== null && Number.isFinite(up) && up > 0
          ? Math.round(atMs - up * 1000)
          : null,
    };
  }

  /**
   * First thing at a start: how did the run before end, and may Live go on?
   * Null when that cannot be told; then all goes on as it was.
   */
  begin(version: string | null, live: boolean): Begun | null {
    return this.safe('start', () => {
      const note = this.taken();
      const settings = this.deps.settings();
      const begun = beginRun(
        readKept(settings.get(RUNS_KEY)),
        this.runNow(version),
        note,
        live
      );
      settings.set(RUNS_KEY, begun.kept);
      return begun;
    });
  }

  /** The mode was changed, and the app went along with it. */
  mode(live: boolean): void {
    this.safe('mode', () => {
      const settings = this.deps.settings();
      const kept = readKept(settings.get(RUNS_KEY));
      if (kept.run === null || kept.run.live === live) return;
      settings.set(RUNS_KEY, { ...kept, run: { ...kept.run, live } });
    });
  }

  /** Listens to the end of the process. */
  listen(): void {
    const { proc } = this.deps;
    const on = (event: string, fn: (...args: unknown[]) => void): void => {
      this.safe(event, () => {
        proc.on(event, fn);
        this.heard.push([event, fn]);
      });
    };
    // Only beside somebody who listens already, or the process no longer ends by
    // it; and before the others: one of them may end the process at once.
    const beside = (event: string, fn: () => void): void => {
      this.safe(event, () => {
        if (proc.listenerCount(event) === 0) return;
        proc.prependListener(event, fn);
        this.heard.push([event, fn]);
      });
    };
    on('exit', () => this.stopping());
    on('disconnect', () => this.stopping());
    for (const signal of ['SIGTERM', 'SIGINT', 'SIGHUP']) {
      beside(signal, () => this.stopping());
    }
    on('uncaughtExceptionMonitor', () => this.failed());
    beside('unhandledRejection', () => this.failed());
  }

  /** The app is told to stop. The first word counts: an error before it. */
  stopping(): void {
    const atMs = this.deps.now();
    const crashed = this.crashMs !== null && atMs - this.crashMs < SURVIVED_MS;
    if (this.note.stop !== undefined && !crashed) return;
    this.note = {
      ...this.note,
      stop: { atMs, how: crashed ? 'crash' : 'asked' },
    };
    this.write();
  }

  private failed(): void {
    if (this.note.stop?.how === 'asked') return; // it was being stopped
    const again = this.crashMs !== null;
    this.crashMs = this.deps.now();
    if (again) return; // the note says so already
    this.note = { ...this.note, stop: { atMs: this.crashMs, how: 'crash' } };
    this.write();
    this.look();
  }

  /** The app goes on after an error: that was not the end of it. */
  private look(): void {
    this.safe('later', () =>
      this.deps.later(() => {
        if (this.crashMs === null) return;
        if (this.deps.now() - this.crashMs < SURVIVED_MS) return this.look();
        this.crashMs = null;
        const { warn } = this.note;
        this.note = warn === undefined ? {} : { warn };
        this.write();
      }, SURVIVED_MS)
    );
  }

  /** `memwarn` or `cpuwarn` of Homey: `{ count, limit }`. */
  warning(kind: WarnKind, args: readonly unknown[]): void {
    this.safe(kind, () => {
      const [count, limit] = numbers(args);
      const w: Warning = { atMs: this.deps.now(), kind, count, limit };
      this.note = { ...this.note, warn: w };
      // At once: the end may come right after it.
      this.write();
      this.warnings[kind] = { ...w, n: (this.warnings[kind]?.n ?? 0) + 1 };
      this.deps.warned?.(w, lastWarning(w));
    });
  }

  /**
   * May the user hear that Homey is about to stop the app? Once a day, also
   * when it does stop it and starts it again.
   */
  tell(): boolean {
    return (
      this.safe('told', () => {
        const settings = this.deps.settings();
        const kept = readKept(settings.get(RUNS_KEY));
        const nowMs = this.deps.now();
        const { toldMs } = kept;
        if (toldMs !== undefined && Math.abs(nowMs - toldMs) < DAY_MS) {
          return false;
        }
        settings.set(RUNS_KEY, { ...kept, toldMs: nowMs });
        return true;
      }) ?? false
    );
  }

  /** `onUninit`: the note, and nothing listens any more. */
  end(): void {
    this.stopping();
    for (const [event, fn] of this.heard.splice(0)) {
      this.safe(event, () => this.deps.proc.removeListener(event, fn));
    }
  }

  /** For tab Systeem. */
  view(): {
    ends: End[];
    tells: boolean | null;
    warnings: Array<Warning & { n: number }>;
  } {
    const kept = readKept(
      this.safe('read', () => this.deps.settings().get(RUNS_KEY))
    );
    return {
      ends: kept.ends,
      tells: kept.tells,
      warnings: Object.values(this.warnings),
    };
  }
}
