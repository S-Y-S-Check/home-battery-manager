import type { SessionSnapshot } from '../session';
import type { PlugReading } from '../protocol/plugs';
import type { CapabilityUpdate } from './capability-map';
import { formatLocalTimestamp } from './local-time';

/**
 * 0.5.0: what the plug device shows, from the battery's snapshot.
 * Pure: the device passes the snapshot, the clock and the little state it
 * carries (since when the plug looks bad), and applies the verdict.
 */

/**
 * The battery's own frame is too old after this, or after three of its poll
 * intervals when it polls slowly (the setting goes up to 300 s). Normally a
 * frame is a few seconds old; this only catches a session that stopped
 * polling without saying so.
 */
export const FRAME_MAX_AGE_MS = 120_000;
export const FRAME_AGE_POLLS = 3;

/**
 * The plug's own data is old after this (`DataAgeMs`, not documented by the
 * vendor ❓). How often a plug reports to the battery is unknown, so this is
 * generous: three minutes.
 */
export const PLUG_DATA_MAX_AGE_MS = 180_000;

/**
 * A plug that is missing from the list or flagged stale for one frame is
 * not yet gone: only after this long does the device go unavailable, so one
 * odd frame does not make it flicker.
 */
export const PLUG_BAD_GRACE_MS = 30_000;

/** How long the "another plug" warning stays on the device. */
export const REPLACED_WARNING_MS = 24 * 3600 * 1000;

/**
 * 0.5.1: values that no longer move. Seen on 17-12: after the plug was set
 * to "http" in the vendor app, the battery went on reporting its last power
 * (455.2 W) and energy for minutes, while `DataStale` and `DataAgeMs` did
 * not flag anything. A working plug with a load reports a power that moves
 * in its last digit, or an energy counter that rises; both exactly the
 * same as sent (not rounded) for this long means nothing new arrives.
 */
export const PLUG_FROZEN_MS = 10 * 60_000;

export type PlugDownReason = 'battery' | 'missing' | 'stale';

export interface PlugJudgeInput {
  // Null when this device holds no session.
  snapshot: Pick<
    SessionSnapshot,
    'available' | 'lastGoodPollAtMs' | 'plugs'
  > | null;
  devAddr: number;
  nowMs: number;
  pollIntervalMs: number;
  // Carried by the device between calls: since when the plug looked bad.
  badSinceMs: number | null;
}

export type PlugVerdict =
  | { kind: 'ok'; plug: PlugReading; badSinceMs: null }
  // Nothing to change yet: no frame so far, or a problem inside the grace.
  | { kind: 'wait'; badSinceMs: number | null }
  | { kind: 'down'; reason: PlugDownReason; badSinceMs: number | null };

function frameLimitMs(pollIntervalMs: number): number {
  const poll =
    Number.isFinite(pollIntervalMs) && pollIntervalMs > 0 ? pollIntervalMs : 0;
  return Math.max(FRAME_MAX_AGE_MS, FRAME_AGE_POLLS * poll);
}

function problemOf(plug: PlugReading | undefined): PlugDownReason | null {
  if (plug === undefined) return 'missing';
  if (plug.stale === true) return 'stale';
  if (plug.dataAgeMs !== null && plug.dataAgeMs > PLUG_DATA_MAX_AGE_MS) {
    return 'stale';
  }
  return null;
}

/**
 * The battery's own trouble shows at once, as on the solar device; trouble
 * of the plug alone only after PLUG_BAD_GRACE_MS.
 */
export function judgePlug(input: PlugJudgeInput): PlugVerdict {
  const { snapshot, nowMs } = input;
  if (snapshot === null || !snapshot.available) {
    return { kind: 'down', reason: 'battery', badSinceMs: null };
  }
  if (snapshot.lastGoodPollAtMs === null) {
    return { kind: 'wait', badSinceMs: input.badSinceMs };
  }
  if (nowMs - snapshot.lastGoodPollAtMs > frameLimitMs(input.pollIntervalMs)) {
    return { kind: 'down', reason: 'battery', badSinceMs: null };
  }

  const plug = snapshot.plugs?.find(p => p.devAddr === input.devAddr);
  const problem = problemOf(plug);
  if (problem === null && plug !== undefined) {
    return { kind: 'ok', plug, badSinceMs: null };
  }

  const since = input.badSinceMs ?? nowMs;
  if (problem !== null && nowMs - since >= PLUG_BAD_GRACE_MS) {
    return { kind: 'down', reason: problem, badSinceMs: since };
  }
  return { kind: 'wait', badSinceMs: since };
}

/**
 * The capability values of a good reading. Only power and on/off: voltage,
 * current and energy have unverified units and stay out of Homey.
 */
export function plugUpdates(plug: PlugReading): CapabilityUpdate[] {
  return [
    { id: 'measure_power', value: plug.powerW },
    { id: 'plug_on', value: plug.on },
  ];
}

export type ReplacementCheck =
  | { kind: 'same' }
  | { kind: 'first'; hash: string }
  | { kind: 'replaced'; hash: string };

/**
 * Compares the serial hash in the frame with the one the device stored. A
 * frame without a serial changes nothing; the first hash is only stored.
 */
export function checkReplacement(
  stored: unknown,
  seen: string | null
): ReplacementCheck {
  if (seen === null) return { kind: 'same' };
  if (typeof stored !== 'string' || stored === '') {
    return { kind: 'first', hash: seen };
  }
  return stored === seen ? { kind: 'same' } : { kind: 'replaced', hash: seen };
}

/** Whether the "another plug" warning should still show. */
export function replacementWarningActive(
  replacedAtMs: unknown,
  nowMs: number
): boolean {
  return (
    typeof replacedAtMs === 'number' &&
    Number.isFinite(replacedAtMs) &&
    nowMs - replacedAtMs < REPLACED_WARNING_MS
  );
}

/**
 * What the device carries from frame to frame to notice values that no
 * longer move: the last power and energy, and since when exactly these.
 */
export interface PlugFreezeTrack {
  // PlugActvePower as sent (scale 1, so W), not rounded to a tenth.
  powerW: number;
  // PlugElectricity as sent (unit unverified); null when the frame has none.
  energy: number | null;
  // 0.6.9: PlugVol as sent; null when the frame has none. Not there in a
  // track that an older version stored.
  voltage?: number | null;
  // Time of the first frame with exactly these values.
  sinceMs: number;
  // DataAgeMs of the last frame, and whether it changed while the values
  // stayed the same: only for the log, so the field's meaning can be
  // learned. It does not decide anything (see PLUG_FROZEN_MS).
  dataAgeMs: number | null;
  ageMoved: boolean;
}

export type FreezeCheck =
  | { frozen: false; track: PlugFreezeTrack | null }
  | { frozen: true; track: PlugFreezeTrack };

/**
 * Judges one good reading. Frozen = power, energy and voltage (0.6.9)
 * exactly the same for PLUG_FROZEN_MS while the power is not 0. The voltage
 * because a small steady load of 6 W on a counter in tenths of a kWh leaves
 * the other two the same for hours. A plug at exactly 0 W never
 * counts (a switched-off plug reports 0 W for hours, as a grid meter does
 * at zero on the meter), nor does a reading without a power. Any change
 * starts a new track, so the device is back on the next new value. A clock
 * that went back also starts a new track rather than guessing.
 */
export function checkFrozen(
  track: PlugFreezeTrack | null,
  plug: PlugReading,
  nowMs: number
): FreezeCheck {
  if (plug.powerW === null || plug.powerW === 0) {
    return { frozen: false, track: null };
  }
  // Compared as sent (review fix): the rounded powerW would hide a real
  // change below a tenth of a watt and call a live plug frozen.
  const powerW = plug.raw.activePower ?? plug.powerW;
  const { energy, voltage } = plug.raw;
  const same =
    track !== null &&
    track.powerW === powerW &&
    track.energy === energy &&
    (track.voltage === undefined || track.voltage === voltage) &&
    nowMs >= track.sinceMs;
  if (!same) {
    return {
      frozen: false,
      track: {
        powerW,
        energy,
        voltage,
        sinceMs: nowMs,
        dataAgeMs: plug.dataAgeMs,
        ageMoved: false,
      },
    };
  }
  const next: PlugFreezeTrack = {
    ...track,
    voltage,
    dataAgeMs: plug.dataAgeMs,
    ageMoved: track.ageMoved || plug.dataAgeMs !== track.dataAgeMs,
  };
  return nowMs - track.sinceMs >= PLUG_FROZEN_MS
    ? { frozen: true, track: next }
    : { frozen: false, track: next };
}

function finiteOrNull(value: unknown): number | null | undefined {
  if (value === null) return null;
  return typeof value === 'number' && Number.isFinite(value)
    ? value
    : undefined;
}

/**
 * A track the device stored when it went frozen, so a restart does not
 * show the old value as live for another ten minutes. Anything that is not
 * a complete track reads as none.
 */
export function parseFreezeTrack(stored: unknown): PlugFreezeTrack | null {
  if (typeof stored !== 'object' || stored === null) return null;
  const record = stored as Record<string, unknown>;
  const powerW = finiteOrNull(record.powerW);
  const energy = finiteOrNull(record.energy);
  const sinceMs = finiteOrNull(record.sinceMs);
  const dataAgeMs = finiteOrNull(record.dataAgeMs);
  const voltage = finiteOrNull(record.voltage);
  if (typeof powerW !== 'number' || powerW === 0) return null;
  if (energy === undefined || typeof sinceMs !== 'number') return null;
  return {
    powerW,
    energy,
    ...(voltage === undefined ? {} : { voltage }),
    sinceMs,
    dataAgeMs: dataAgeMs ?? null,
    ageMoved: record.ageMoved === true,
  };
}

/**
 * "HH:MM" of a moment on the Homey's own clock, for the frozen message.
 * Uses the cached formatter of local-time.ts; UTC for a zone Intl refuses.
 */
export function clockTime(atMs: number, timeZone: string): string {
  const stamp = formatLocalTimestamp(atMs, timeZone);
  return stamp === null ? '--:--' : stamp.slice(11, 16);
}
