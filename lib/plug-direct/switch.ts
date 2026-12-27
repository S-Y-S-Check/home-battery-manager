// Switching a Smart Socket, and what may be shown afterwards. Follows the
// table on page 7 of the manufacturer's document: only a state that was read
// is shown, and a command is never repeated blindly.
//
// Used by one place: the on/off button of the device (drivers/plug), so a
// person or a flow of their own. The plan and the group guard never switch a
// plug; test/plug-switch-guard.test.ts holds that.

import type { PlugAddress } from './address';
import type { PlugAnswer, PlugClient, PlugFailure } from './client';
import { isPlugModel, type PlugDirectReading } from './reading';

/** Homey itself gives up on a button after 10 s. */
export const SWITCH_LIMIT_MS = 9_000;
/** Per request; the plug answers in well under a second when it is well. */
export const SWITCH_STEP_MS = 3_000;
/** Kept for reading the state after the command. */
const AFTER_MS = 1_500;
/** Before another look, when the plug still shows the old state. */
export const SWITCH_SETTLE_MS = 700;
/**
 * 0.6.9: so many more looks, and for so long. How soon a plug reports its new
 * state is not known; one that took 0.8 s was called failed, and that stops a
 * flow.
 */
export const SWITCH_LOOKS = 6;
export const SWITCH_LOOK_MS = 5_000;

/** The first command number, picked from here (0.6.9). */
const FIRST_NUMBER = { from: 1_000, to: 30_000 };

export type SwitchResult =
  /** Read after the command (or before it: nothing to do), as asked. */
  | { kind: 'done'; reading: PlugDirectReading; sent: boolean }
  /** Nothing was sent, so nothing changed. */
  | {
      kind: 'not_sent';
      reason: PlugFailure | 'model' | 'state' | 'busy' | 'off';
      status: number | null;
      reading: PlugDirectReading | null;
    }
  /** Read after the command: it is not as asked. */
  | { kind: 'differs'; reading: PlugDirectReading; answer: PlugAnswer }
  /** Sent, and the state could not be read afterwards. */
  | { kind: 'unknown'; answer: PlugAnswer };

export interface SwitchDeps {
  client: PlugClient;
  now(): number;
  wait(ms: number): Promise<void>;
  /** A number that was not used before; called once, just before sending. */
  nextNumber(): Promise<number>;
  /** Whether switching is still allowed: asked last, just before sending. */
  mayStillSend(): boolean;
}

/**
 * The command number after `last`: whole, rising, within 9 digits. The first
 * one is a random one (0.6.9): a plug may ignore a number it had before, and
 * after removing and adding the device the app no longer knows which.
 */
export function nextCommandNumber(
  last: unknown,
  random: () => number = Math.random
): number {
  return typeof last === 'number' &&
    Number.isInteger(last) &&
    last >= 1 &&
    last < 999_999_999
    ? last + 1
    : FIRST_NUMBER.from +
        Math.floor(random() * (FIRST_NUMBER.to - FIRST_NUMBER.from + 1));
}

/**
 * Read (is it this plug, which state), send once, then only read until it is
 * as asked, the plug says that it failed, or the time is up. A state that
 * is already as asked sends nothing: so asking again after a time-out reads
 * first, and does not switch twice.
 */
export function switchPlug(
  deps: SwitchDeps,
  address: PlugAddress,
  paired: string,
  on: boolean
): Promise<SwitchResult> {
  const { client } = deps;
  const end = deps.now() + SWITCH_LIMIT_MS;
  const left = (): number => end - deps.now();
  const step = (keep: number): number =>
    Math.max(1, Math.min(SWITCH_STEP_MS, left() - keep));
  const notSent = (
    reason: Extract<SwitchResult, { kind: 'not_sent' }>['reason'],
    reading: PlugDirectReading | null = null,
    status: number | null = null
  ): SwitchResult => ({ kind: 'not_sent', reason, status, reading });

  return client.turn(async () => {
    // The read before this one took almost all the time there was.
    if (left() < SWITCH_STEP_MS + AFTER_MS) return notSent('busy');
    const before = await client.readNow(address, paired, step(AFTER_MS));
    if (!before.ok) return notSent(before.reason, null, before.status);
    const { reading } = before;
    if (reading.on === null) return notSent('state', reading);
    if (reading.on === on) return { kind: 'done', reading, sent: false };
    if (!isPlugModel(reading.type)) return notSent('model', reading);

    const number = await deps.nextNumber();
    if (left() < 2 * AFTER_MS) return notSent('busy', reading);
    // The person may have turned switching off since the button was pressed.
    if (!deps.mayStillSend()) return notSent('off', reading);
    const answer = await client.commandNow(address, number, on, step(AFTER_MS));

    let after = await client.readNow(address, paired, step(0));
    const until = deps.now() + SWITCH_LOOK_MS;
    for (
      let looks = 0;
      looks < SWITCH_LOOKS &&
      answer !== 'fail' &&
      !(after.ok && after.reading.on === on) &&
      deps.now() < until &&
      left() > SWITCH_SETTLE_MS + AFTER_MS;
      looks++
    ) {
      await deps.wait(SWITCH_SETTLE_MS);
      // Also when this look fails: what an earlier one saw may be over by now.
      after = await client.readNow(address, paired, step(0));
    }
    if (!after.ok || after.reading.on === null) {
      return { kind: 'unknown', answer };
    }
    return after.reading.on === on
      ? { kind: 'done', reading: after.reading, sent: true }
      : { kind: 'differs', reading: after.reading, answer };
  });
}
