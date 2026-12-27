/**
 * 0.5.6: room between the heavy steps of one plan run.
 *
 * Measured (tab Systeem, 18-12): the first plan run after a start raised
 * the memory peak by 16 MB (111.6 → 127.8 MB), and the run that learns
 * again an hour later by another 5 to 8 MB, while the JavaScript heap is
 * back at ± 20 MB a minute later. The profile, the big consumers, the use
 * per device and the energy of today each read thousands of rows; done one
 * after the other without a stop, what each leaves behind is still there
 * when the next begins, so their memory comes on top of each other.
 *
 * A breath is a full collection that also gives memory back to the system,
 * followed by a real wait (a timer, not only the next turn of the event
 * loop), so what was given back is really gone before the next step starts
 * (0.4.29: a real pause halved the rise where fewer allocations alone
 * did not). Measured on a pc: with a breath after
 * each heavy step the first run rises by the heaviest step alone.
 *
 * Without a collector (`globalThis.gc`, which Homey gives apps) a breath is
 * only the wait. Never throws.
 */

export const BREATH_MS = 100;

export interface BreathDeps {
  /** A real wait: resolves after `ms` on a timer. */
  wait: (ms: number) => Promise<void>;
  /** Gives memory back, when the runtime can (see `shrinkingCollect`). */
  collect?: (() => void) | null;
}

type Collector = (options?: { type: string; flavor: string }) => unknown;

/**
 * The collector of this runtime, asked to give back all it can: the plain
 * `gc()` frees what is no longer used but keeps the room the young objects
 * grew into (Node 26, measured 19-12: after a burst 32 MB stayed reserved);
 * the flavour "last-resort" gives that back too. A runtime that does not
 * know the options does a plain collection. Null without `gc`.
 */
export function shrinkingCollect(
  scope: { gc?: unknown } = globalThis as { gc?: unknown }
): (() => void) | null {
  const gc = scope.gc;
  if (typeof gc !== 'function') return null;
  const collect = gc as Collector;
  return () => {
    try {
      collect({ type: 'major', flavor: 'last-resort' });
    } catch {
      try {
        collect();
      } catch {
        // nothing to give back
      }
    }
  };
}

/** A breath: give back, then wait. The returned function never throws. */
export function makeBreath(
  deps: BreathDeps,
  ms: number = BREATH_MS
): () => Promise<void> {
  return async () => {
    try {
      deps.collect?.();
    } catch {
      // measuring and tidying must never break the run
    }
    try {
      await deps.wait(ms);
    } catch {
      // no timer: go on without the wait
    }
  };
}

/**
 * 0.6.3: the collection of every 2 minutes (`app.ts` startGc) with the
 * collector above, and when it runs.
 *
 * A collection stops the whole app for a moment. The stronger one takes
 * about twice as long as a plain `gc()`: measured on a pc with a heap of
 * 40 MB 21 ms instead of 9.5 ms, more on a slower Homey. The time limits
 * towards the battery are whole seconds, so nothing gets lost; still it
 * waits while the app plans or steers: `busy` is asked again every
 * TIDY_RETRY_MS, at most TIDY_TRIES times (a task that hangs must not stop
 * the tidying for good).
 */
export const TIDY_RETRY_MS = 5_000;
export const TIDY_TRIES = 12;

export interface TidyDeps {
  collect: () => void;
  /** A plan run or a check that may steer is in progress. */
  busy: () => boolean;
  later: (fn: () => void, ms: number) => unknown;
}

/** For the timer: collects now or a little later, once. Never throws. */
export function makeTidy(deps: TidyDeps): () => void {
  let waiting = false;
  const attempt = (left: number): void => {
    try {
      if (left > 0 && deps.busy()) {
        deps.later(() => attempt(left - 1), TIDY_RETRY_MS);
        return;
      }
    } catch {
      // not known, or no timer: collect now
    }
    waiting = false;
    try {
      deps.collect();
    } catch {
      // nothing to give back
    }
  };
  return () => {
    if (waiting) return;
    waiting = true;
    attempt(TIDY_TRIES);
  };
}
