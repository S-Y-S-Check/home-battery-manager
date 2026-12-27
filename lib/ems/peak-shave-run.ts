import type { MetaStore } from './grid-failover';
import {
  readShaveKept,
  SHAVE_NOTHING,
  shaveOver,
  shavePlugHangs,
  shaveRun,
  shaveStep,
  shaveText,
  type ShaveAsk,
  type ShaveDay,
  type ShaveEnd,
  type ShaveKept,
  type ShaveLook,
  type ShaveMonth,
  type ShaveRow,
  type ShaveSettings,
  type ShaveStep,
} from './peak-shave';

/**
 * Peak shaving (M71): keeps the state of `peak-shave.ts`, also over a
 * restart (the meta table). One for the app: Live and Schaduw share it.
 *
 * With the option off and nothing kept it reads the table once and writes
 * nothing.
 */

export const SHAVE_META = 'peakShave';
/** Counters alone are kept at most this often. */
const KEEP_EVERY_MS = 5 * 60_000;

/** For the page (`status.steer.shave`). */
export interface ShaveView extends ShaveSettings {
  /** More than one battery: the help does nothing. */
  blocked: boolean;
  /** On paper (Schaduw). */
  paper: boolean;
  /** The ceiling now (W, 0 = no charging), since when, for what house (W). */
  cap: { w: number; sinceMs: number; topW: number } | null;
  /** On paper it would help now, since. */
  helpMs: number | null;
  /** What the house takes on an ordinary moment (W); null: not learned. */
  usualW: number | null;
  /** The most the battery charges with, and gives (W). */
  fullW: number;
  giveW: number;
  rows: ShaveRow[];
  days: ShaveDay[];
  months: ShaveMonth[];
}

export interface ShaveRunDeps {
  store: () => MetaStore | null;
  error: (...args: unknown[]) => void;
}

export class PeakShaveRun {
  private kept: ShaveKept | null = null;
  private text: string | null = null;
  private keptMs = 0;

  constructor(private readonly deps: ShaveRunDeps) {}

  /** What was kept, read once; nothing while the database still opens. */
  private get(): ShaveKept {
    if (this.kept !== null) return this.kept;
    try {
      const store = this.deps.store();
      if (store === null) return SHAVE_NOTHING;
      this.text = store.getMeta(SHAVE_META);
      this.kept = readShaveKept(this.text);
    } catch (error) {
      this.deps.error('Peak shaving not read:', error);
      return SHAVE_NOTHING;
    }
    return this.kept;
  }

  private put(next: ShaveKept, nowMs: number): void {
    const was = this.get();
    this.kept = next;
    const moved =
      next.st.cap?.w !== was.st.cap?.w || next.st.helpMs !== was.st.helpMs;
    if (!moved && Math.abs(nowMs - this.keptMs) < KEEP_EVERY_MS) return;
    const text = shaveText(next);
    if (text === this.text) return;
    try {
      const store = this.deps.store();
      if (store === null) return;
      store.setMeta(SHAVE_META, text);
      this.text = text;
      this.keptMs = nowMs;
    } catch (error) {
      // The rule goes on from memory; only a restart would not know.
      this.deps.error('Peak shaving not kept:', error);
    }
  }

  /** A ceiling, or the help on paper, goes on. */
  busy(): boolean {
    const { st } = this.get();
    return st.cap !== null || st.helpMs !== null;
  }

  /** The plug still says what it said before the ceiling: no reading. */
  plugHangs(socketW: number | null, nowMs: number): boolean {
    return shavePlugHangs(this.get().st, socketW, nowMs);
  }

  look(l: ShaveLook): Omit<ShaveStep, 'kept'> {
    const r = shaveStep(this.get(), l);
    this.put(r.kept, l.nowMs);
    return { capW: r.capW, again: r.again, overW: r.overW };
  }

  /** The ceiling for what a plan run is about to ask (W), or null. */
  run(l: ShaveAsk): number | null {
    const r = shaveRun(this.get(), l);
    this.put(r.kept, l.nowMs);
    return r.capW;
  }

  /** Over: switched off, or nobody steers. */
  over(why: ShaveEnd, nowMs: number): void {
    if (this.busy()) this.put(shaveOver(this.get(), why, nowMs), nowMs);
  }

  view(
    settings: ShaveSettings,
    more: Pick<ShaveView, 'blocked' | 'paper' | 'usualW' | 'fullW' | 'giveW'>
  ): ShaveView | null {
    const k = this.get();
    if (!settings.on && !this.busy() && k.rows.length + k.days.length === 0) {
      return null;
    }
    const { cap, helpMs } = k.st;
    return {
      ...settings,
      ...more,
      cap: cap && {
        w: cap.w,
        sinceMs: cap.sinceMs,
        topW: k.rows[0]?.top ?? 0,
      },
      helpMs,
      rows: k.rows,
      days: k.days,
      months: k.months,
    };
  }
}
