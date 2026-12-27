// Reads one Smart Socket every 10 s and decides what the device says: a new
// reading, or why there is none. The device only passes it on to Homey.
// Same rhythm as the P1 meter (lib/p1meter/poller.ts): a longer pause when
// the plug stays away, and "not reachable" after a minute.

import { nextPollDelayMs, P1_UNAVAILABLE_AFTER_MS } from '../p1meter/poller';
import { sameAddress, type PlugAddress } from './address';
import type { PlugFailure, PlugProblem, PlugReadOutcome } from './client';
import type { PlugDirectReading } from './reading';

/** Without a good reading for this long the values are no longer shown. */
export const PLUG_UNAVAILABLE_AFTER_MS = P1_UNAVAILABLE_AFTER_MS;

export interface PlugPollerDeps {
  read(address: PlugAddress): Promise<PlugReadOutcome>;
  now(): number;
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
  onReading(reading: PlugDirectReading, address: PlugAddress): Promise<void>;
  /** No good reading for a minute (at once when another plug answers). */
  onProblem(problem: PlugProblem): Promise<void>;
  /**
   * Another place to look after a failed read, or null: the network may have
   * given the plug a new address. `silentMs`: since the last good reading.
   */
  elsewhere(failed: PlugAddress, silentMs: number): PlugAddress | null;
  log(message: string): void;
  error(message: string, error: unknown): void;
}

export class PlugPoller {
  private address: PlugAddress | null = null;
  private failures = 0;
  private lastGoodAtMs = 0;
  private shown: PlugFailure | null = null;
  private readonly logged = new Set<string>();
  // 0.6.9: where it answered last, or was started: the reason that is shown is
  // about this place, not about each other place it looks at in turn.
  private home: PlugAddress | null = null;
  private timer: unknown = null;
  // Bumped by start() and stop(): an answer from before is dropped.
  private generation = 0;

  constructor(private readonly deps: PlugPollerDeps) {}

  get isRunning(): boolean {
    return this.address !== null;
  }

  /** The address of the last start, or the one the plug moved to. */
  get current(): PlugAddress | null {
    return this.address;
  }

  /** Starts, or starts again at another address; the first read is now. */
  start(address: PlugAddress): void {
    this.stop();
    this.address = { ...address };
    this.home = this.address;
    this.failures = 0;
    this.shown = null;
    this.logged.clear();
    this.lastGoodAtMs = this.deps.now();
    this.schedule(0);
  }

  stop(): void {
    this.generation += 1;
    this.address = null;
    if (this.timer !== null) this.deps.clearTimeout(this.timer);
    this.timer = null;
  }

  /** The pause before the next read, never past the end of the minute. */
  private delayMs(): number {
    const delay = nextPollDelayMs(this.failures);
    if (this.shown !== null) return delay;
    const left =
      this.lastGoodAtMs + PLUG_UNAVAILABLE_AFTER_MS - this.deps.now();
    return left > 0 ? Math.min(delay, left) : delay;
  }

  private schedule(ms: number): void {
    const generation = this.generation;
    this.timer = this.deps.setTimeout(() => {
      this.timer = null;
      void this.cycle(generation);
    }, ms);
  }

  private async cycle(generation: number): Promise<void> {
    try {
      await this.poll(generation);
    } catch (error) {
      // A value Homey did not take; the next read tries again.
      this.deps.error('Smart Socket: handling a reading failed:', error);
    }
    if (generation === this.generation) this.schedule(this.delayMs());
  }

  private async poll(generation: number): Promise<void> {
    const address = this.address;
    if (address === null) return;
    const outcome = await this.deps.read(address);
    if (generation !== this.generation) return;

    if (outcome.ok && outcome.reading.powerW !== null) {
      if (this.logged.size > 0) this.deps.log('Smart Socket: readings again');
      this.failures = 0;
      this.shown = null;
      this.logged.clear();
      this.home = address;
      this.lastGoodAtMs = this.deps.now();
      await this.deps.onReading(outcome.reading, address);
      return;
    }
    await this.fail(
      outcome.ok
        ? { reason: 'not_a_plug', status: 200, detail: 'no usable power' }
        : outcome,
      address
    );
  }

  private async fail(why: PlugProblem, address: PlugAddress): Promise<void> {
    this.failures += 1;
    // Once per cause, not at every read.
    if (!this.logged.has(why.detail)) {
      this.logged.add(why.detail);
      this.deps.log(`Smart Socket: no reading (${why.detail})`);
    }
    const silentMs = this.deps.now() - this.lastGoodAtMs;
    const next = this.deps.elsewhere(address, silentMs);
    const moved = next !== null && !sameAddress(next, address);
    if (moved) this.address = next;

    // Certain at once, unless there is another place to look first: what
    // answers here is not this plug.
    const due =
      (why.reason === 'other_plug' && !moved) ||
      silentMs >= PLUG_UNAVAILABLE_AFTER_MS;
    if (!due || this.shown === why.reason) return;
    if (this.shown !== null && !sameAddress(address, this.home)) return;
    this.shown = why.reason;
    await this.deps.onProblem(why);
  }
}
