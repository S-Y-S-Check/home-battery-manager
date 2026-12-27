// Polls one P1 meter's web page and decides what the Homey device shows:
// a new reading, "available" or "unavailable". The device only wires the
// callbacks to capabilities; every decision is here, so it is tested.

import {
  fetchP1Json,
  isUnreachable,
  type P1Address,
  type P1Fetch,
  type P1Timers,
} from './client';
import {
  P1ReadPace,
  P1_SLOW_INTERVAL_MS,
  type P1ReadIntervalChoice,
} from './interval';
import {
  initialJudgeState,
  judgeReading,
  P1_REBASE_AFTER_FRAMES,
  parseP1Frame,
  type P1Baseline,
  type P1Details,
  type P1Frame,
  type P1JudgeState,
  type P1Reading,
} from './reading';
import { P1StillWatch } from './still';

/**
 * A DSMR 4.2 meter refreshes its page every 10 s; asking more often adds
 * nothing. 0.5.1: the pace can be faster (see interval.ts); the backoff
 * below still starts from this.
 */
export const P1_POLL_INTERVAL_MS = P1_SLOW_INTERVAL_MS;
/** About a minute without a good reading, then the device says so. */
export const P1_UNAVAILABLE_AFTER_MS = 60_000;
/** Failures in a row before the pause between polls starts to grow. */
export const P1_BACKOFF_AFTER_FAILURES = 3;
/** The longest pause between polls of a meter that does not answer. */
export const P1_MAX_BACKOFF_MS = 60_000;

/**
 * The pause before the next poll: 10 s, and after 3 failures in a row
 * 20 s, 40 s, then 60 s at most. A meter that is switched off is then asked
 * once a minute instead of six times.
 */
export function nextPollDelayMs(failures: number): number {
  return pollDelayMs(failures, P1_POLL_INTERVAL_MS);
}

/**
 * The same with the read interval of the moment (1 to 30 s): that interval
 * while the meter answers, and the usual backoff from 20 s up once it does
 * not, so a meter read every second is not asked every second while it is
 * switched off.
 */
export function pollDelayMs(failures: number, intervalMs: number): number {
  if (failures < P1_BACKOFF_AFTER_FAILURES) return intervalMs;
  const steps = failures - P1_BACKOFF_AFTER_FAILURES + 1;
  return Math.min(
    P1_MAX_BACKOFF_MS,
    Math.max(intervalMs, P1_POLL_INTERVAL_MS * 2 ** steps)
  );
}

/**
 * The values of a frame as one text: two frames with the same key are the
 * same telegram of the smart meter. Used to see how often the page changes.
 */
export function frameKey(frame: P1Frame): string {
  const { reading, details } = frame;
  return JSON.stringify([
    reading.powerW,
    reading.phasesW,
    reading.counters,
    details.currentsA,
    details.voltagesV,
  ]);
}

/**
 * Why there is no reading: nothing answers, the answers are not usable, or
 * (0.6.9) the page repeats an old telegram.
 */
export type P1Problem = 'unreachable' | 'invalid' | 'still';

export interface P1PollerDeps extends P1Timers {
  fetch: P1Fetch;
  now(): number;
  /** A believable reading; called for every accepted frame. */
  onReading(reading: P1Reading, details: P1Details): Promise<void>;
  /** The first good reading, and the first one after being unavailable. */
  onAvailable(): Promise<void>;
  /** No good reading for P1_UNAVAILABLE_AFTER_MS, or the reason changed. */
  onUnavailable(problem: P1Problem): Promise<void>;
  /**
   * 0.6.9: another place to look after failed reads, or null: the network
   * may have given the meter a new address.
   */
  elsewhere?(failed: P1Address): P1Address | null;
  /** The meter answered there, and is read there from now on. */
  onMoved?(address: P1Address): Promise<void>;
  log(message: string): void;
  error(message: string, error: unknown): void;
}

type ReadResult =
  | { ok: true; frame: P1Frame }
  | { ok: false; problem: P1Problem; detail: string };

type Availability = 'unknown' | 'available' | 'unavailable';

export class P1Poller {
  private address: P1Address;
  private judge: P1JudgeState;
  private failures = 0;
  private lastGoodAtMs: number | null = null;
  /** Start of the current wait when there was no good reading yet. */
  private sinceMs = 0;
  private availability: Availability = 'unknown';
  private shownProblem: P1Problem | null = null;
  private failureLogged = false;
  private rejectLogged = false;
  private stillLogged = false;
  /** The serial in the last good frame; only compared, never logged. */
  private serial: string | null = null;
  private readonly still = new P1StillWatch();
  private running = false;
  private timer: unknown = null;
  // Bumped by stop() and setAddress(): an answer from before belongs to a
  // poll nobody waits for any more and is dropped.
  private generation = 0;

  private readonly pace: P1ReadPace;
  private loggedPace: string | null = null;

  /**
   * `interval` is the setting "Leesinterval"; without it the meter is read
   * every 10 s, as before 0.5.1.
   */
  constructor(
    private readonly deps: P1PollerDeps,
    address: P1Address,
    baseline: P1Baseline = {},
    interval: P1ReadIntervalChoice = '10'
  ) {
    this.address = { ...address };
    this.judge = initialJudgeState(baseline);
    this.pace = new P1ReadPace(interval);
  }

  get isRunning(): boolean {
    return this.running;
  }

  /** The read interval of the moment, in ms. */
  get intervalMs(): number {
    return this.pace.intervalMs();
  }

  /**
   * The user changed "Leesinterval". The next read follows within a second,
   * so the change shows at once; from then on the new pace counts.
   */
  setReadInterval(choice: P1ReadIntervalChoice): void {
    if (choice === this.pace.setting) return;
    this.pace.setChoice(choice);
    this.logPace();
    if (this.running && this.timer !== null) {
      this.clearTimer();
      this.schedule(Math.min(this.nextDelayMs(this.deps.now()), 1_000));
    }
  }

  start(): void {
    if (this.running) return;
    this.running = true;
    this.sinceMs = this.deps.now();
    this.schedule(0);
  }

  stop(): void {
    this.running = false;
    this.generation += 1;
    this.clearTimer();
  }

  /**
   * Moves to another address (the user changed it, after the probe found a
   * meter there). Its counters are another meter's, so the check starts
   * afresh, and the first poll is right away.
   */
  setAddress(address: P1Address): void {
    this.address = { ...address };
    this.judge = initialJudgeState();
    this.failures = 0;
    this.lastGoodAtMs = null;
    this.sinceMs = this.deps.now();
    this.failureLogged = false;
    this.rejectLogged = false;
    this.stillLogged = false;
    this.serial = null;
    this.still.reset();
    // Another meter may have another pace: look at it afresh.
    this.pace.setChoice(this.pace.setting);
    this.generation += 1;
    this.clearTimer();
    if (this.running) this.schedule(0);
  }

  /** The pause before the next poll; see nextPollDelayMs. */
  nextDelayMs(nowMs: number): number {
    const backoff = pollDelayMs(this.failures, this.pace.intervalMs());
    if (this.availability === 'unavailable') return backoff;
    // Never wait past the moment the device should say it has no reading.
    const left =
      (this.lastGoodAtMs ?? this.sinceMs) + P1_UNAVAILABLE_AFTER_MS - nowMs;
    return left > 0 ? Math.min(backoff, left) : backoff;
  }

  /** One poll. Public for the tests; the timer loop calls it too. */
  async pollOnce(generation = this.generation): Promise<void> {
    const read = await this.read(this.address);
    if (generation !== this.generation) return;
    let frame: P1Frame;
    let moved: P1Address | null = null;
    if (read.ok) {
      frame = read.frame;
    } else {
      const there = await this.readElsewhere();
      if (generation !== this.generation) return;
      if (there === null) {
        await this.fail(read.problem, read.detail, this.deps.now());
        return;
      }
      ({ frame, address: moved } = there);
      this.address = moved;
      this.still.reset();
      this.deps.log('P1 meter: found at another address; reading it there');
    }
    const nowMs = this.deps.now();

    // It answers like a meter, so there is no reason to ask less often,
    // even when the counters below are not believed.
    this.failures = 0;
    this.failureLogged = false;
    // Every answer shows the pace of the page, also one not believed.
    const key = frameKey(frame);
    this.pace.observe(key, frame.details.meterVersion, nowMs);
    this.logPace(frame.details.meterVersion);

    // Not passed on, so the values in Homey get old; the device says so when
    // the page has not moved a minute later.
    if (this.still.see(key, frame.reading, nowMs)) {
      if (!this.stillLogged) {
        this.deps.log(
          'P1 meter: the page keeps the same values while its counter should have moved; not used until they change'
        );
        this.stillLogged = true;
      }
      await this.checkOverdue('still', nowMs);
      return;
    }
    this.stillLogged = false;

    const judged = judgeReading(this.judge, frame.reading, nowMs);
    this.judge = judged.state;
    if (judged.verdict === 'reject') {
      if (!this.rejectLogged) {
        this.deps.log(
          `P1 meter: frame ignored (${judged.problem}); keeping the last good values`
        );
        this.rejectLogged = true;
      }
      await this.checkOverdue('invalid', nowMs);
      return;
    }
    if (judged.verdict === 'rebase') {
      this.deps.log(
        `P1 meter: counters stayed at new values (${judged.problem}) for ${P1_REBASE_AFTER_FRAMES} frames; using them from now on (meter replaced or reset?)`
      );
    }
    this.rejectLogged = false;
    this.lastGoodAtMs = nowMs;
    this.serial = frame.serial;

    if (moved !== null) await this.deps.onMoved?.(moved);
    await this.deps.onReading(frame.reading, frame.details);
    if (this.availability !== 'available') {
      if (this.availability === 'unavailable') {
        this.deps.log('P1 meter: readings again');
      }
      this.availability = 'available';
      this.shownProblem = null;
      await this.deps.onAvailable();
    }
  }

  private async read(address: P1Address): Promise<ReadResult> {
    const outcome = await fetchP1Json(this.deps.fetch, address, {
      timers: this.deps,
    });
    if (!outcome.ok) {
      return {
        ok: false,
        problem: isUnreachable(outcome.reason) ? 'unreachable' : 'invalid',
        detail: outcome.reason,
      };
    }
    const parsed = parseP1Frame(outcome.body);
    return parsed.ok
      ? { ok: true, frame: parsed.frame }
      : { ok: false, problem: 'invalid', detail: parsed.reason };
  }

  /**
   * After the third failure in a row: the meter at the address where it
   * announces itself now. Only when the frame there follows on from the last
   * good one (the counters, and the serial when both have it).
   */
  private async readElsewhere(): Promise<{
    address: P1Address;
    frame: P1Frame;
  } | null> {
    if (this.failures + 1 < P1_BACKOFF_AFTER_FAILURES) return null;
    let address: P1Address | null = null;
    try {
      address = this.deps.elsewhere?.(this.address) ?? null;
    } catch (error) {
      // Only a try: the failure itself must still count.
      this.deps.error('P1 meter: looking for a new address failed:', error);
    }
    if (address === null) return null;
    const read = await this.read(address);
    if (!read.ok) return null;
    const { frame } = read;
    const { serial } = frame;
    if (this.serial !== null && serial !== null && serial !== this.serial) {
      return null;
    }
    return judgeReading(this.judge, frame.reading, this.deps.now()).verdict ===
      'accept'
      ? { address, frame }
      : null;
  }

  // One line when the read interval or its reason changes: no address, no
  // serial; the DSMR version is a short number such as "4.2".
  private logPace(version: string | null = null): void {
    const ms = this.pace.intervalMs();
    const reason = this.pace.reason();
    const line = `${ms / 1000} s (${reason})`;
    if (line === this.loggedPace) return;
    this.loggedPace = line;
    this.deps.log(
      `P1 meter: reading every ${line}${version !== null ? `, DSMR ${version}` : ''}`
    );
  }

  private async fail(
    problem: P1Problem,
    detail: string,
    nowMs: number
  ): Promise<void> {
    this.failures += 1;
    if (!this.failureLogged) {
      this.deps.log(`P1 meter: no reading (${detail})`);
      this.failureLogged = true;
    }
    await this.checkOverdue(problem, nowMs);
  }

  private async checkOverdue(problem: P1Problem, nowMs: number): Promise<void> {
    const since = this.lastGoodAtMs ?? this.sinceMs;
    if (nowMs - since < P1_UNAVAILABLE_AFTER_MS) return;
    if (this.availability === 'unavailable' && this.shownProblem === problem) {
      return;
    }
    if (this.availability !== 'unavailable') {
      this.deps.log(
        `P1 meter: no good reading for ${Math.round((nowMs - since) / 1000)} s (${problem})`
      );
    }
    this.availability = 'unavailable';
    this.shownProblem = problem;
    await this.deps.onUnavailable(problem);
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
      await this.pollOnce(generation);
    } catch (error) {
      // A capability write that failed; the next poll tries again.
      this.deps.error('P1 meter: handling a reading failed:', error);
    }
    if (!this.running || generation !== this.generation) return;
    this.schedule(this.nextDelayMs(this.deps.now()));
  }

  private clearTimer(): void {
    if (this.timer === null) return;
    this.deps.clearTimeout(this.timer);
    this.timer = null;
  }
}
