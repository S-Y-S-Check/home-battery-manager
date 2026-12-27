import * as net from 'node:net';
import type { Scheduler } from '../../lib/session';
import type { SocketFactory, SocketLike } from '../../lib/transport/connection';

/**
 * How long a session on this clock waits for an answer (ms of the computer):
 * long enough for a busy one. An answer that a test leaves out costs that time,
 * and no time of the app.
 */
const ANSWER_MS = 800;
/** Longer than that: the clock goes on after the session gave up. */
const OWED_MS = ANSWER_MS + 100;

/**
 * 0.7.1: a clock for a session on the simulator that runs `faster` times as
 * fast as the one of the computer, and stands still as long as the battery owes
 * an answer. On a busy computer such a test takes longer and still sees the
 * same moments: with a clock that runs on, the first look after an order could
 * come seconds too late there.
 */
export class PacedClock {
  private nowMs = Date.now();
  /** How far it may go: it only gets further while nothing is owed. */
  private untilMs = this.nowMs;
  private lastMs = performance.now();
  private stopped = false;
  private readonly timers = new Set<{ atMs: number; fn: () => void }>();
  /** Connections that wait for the battery, and since when. */
  private readonly owed = new Map<net.Socket, number>();
  private readonly beat: NodeJS.Timeout;

  constructor(private readonly faster = 1000) {
    this.beat = setInterval(() => this.turn(), 1);
  }

  readonly now = (): number => this.nowMs;

  readonly scheduler: Scheduler = {
    now: this.now,
    setTimeout: (fn, ms) => {
      const timer = { atMs: this.nowMs + Math.max(0, ms), fn };
      this.timers.add(timer);
      return timer;
    },
    clearTimeout: handle =>
      void this.timers.delete(handle as { atMs: number; fn: () => void }),
  };

  /** So this clock knows when an answer is on its way. */
  private readonly socketFactory: SocketFactory = (host, port) => {
    const socket = net.createConnection({ host, port });
    const asks = (): void => void this.owed.set(socket, performance.now());
    const told = (): void => {
      if (this.owed.delete(socket)) setImmediate(() => this.turn());
    };
    asks();
    for (const event of ['connect', 'data', 'close', 'error']) {
      socket.on(event, told);
    }
    const write = socket.write.bind(socket) as (...a: unknown[]) => boolean;
    socket.write = ((...a: unknown[]) => {
      asks();
      return write(...a);
    }) as typeof socket.write;
    return socket as unknown as SocketLike;
  };

  /** The options of a session on this clock. */
  readonly session = {
    scheduler: this.scheduler,
    socketFactory: this.socketFactory,
    connectTimeoutMs: ANSWER_MS,
    readTimeoutMs: ANSWER_MS,
    checkTimeoutMs: ANSWER_MS,
    deviceManagementTimeoutMs: ANSWER_MS,
    backoffBaseMs: 10,
    backoffMaxMs: 40,
    closeGraceMs: 20,
  };

  /** So many seconds of the app. */
  wait(appS: number): Promise<void> {
    return new Promise(resolve =>
      this.scheduler.setTimeout(resolve, appS * 1000)
    );
  }

  /** Until this holds, `maxS` seconds of the app at most. */
  async until(holds: () => boolean, maxS: number): Promise<void> {
    const endMs = this.nowMs + maxS * 1000;
    while (!holds()) {
      if (this.nowMs > endMs) throw new Error(`not within ${maxS} s`);
      await this.wait(0.2);
    }
  }

  stop(): void {
    this.stopped = true;
    clearInterval(this.beat);
  }

  private turn(): void {
    if (this.stopped) return;
    const realMs = performance.now();
    const passedMs = realMs - this.lastMs;
    this.lastMs = realMs;
    for (const since of this.owed.values()) {
      if (realMs - since < OWED_MS) return;
    }
    this.untilMs += passedMs * this.faster;
    let next: { atMs: number; fn: () => void } | null = null;
    for (const timer of this.timers) {
      if (timer.atMs <= this.untilMs && timer.atMs < (next?.atMs ?? Infinity)) {
        next = timer;
      }
    }
    if (next === null) {
      this.nowMs = this.untilMs;
      return;
    }
    // One at a time: what it asks the battery goes before the next one.
    this.timers.delete(next);
    this.nowMs = Math.max(this.nowMs, next.atMs);
    next.fn();
    setImmediate(() => this.turn());
  }
}
