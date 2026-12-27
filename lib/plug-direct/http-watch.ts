// A plug that is set to "http" while the app reads it through the battery.
// In that mode the battery gets nothing new and repeats its last values
// (measured on 17-12-2026), also when that is 0 W, which plug-state.ts cannot
// tell from a plug that is off.
//
// Certain only when the plug itself answers over http, with the serial number
// of this device: what mDNS shows can be from before the mode was changed
// back. And only when the values through the battery really stand still.
// Pure: no Homey, no network, no clock.

import type { PlugReading } from '../protocol/plugs';

/**
 * How long the battery's values must be the same. Short, as a plug on http
 * is certain by then; it only keeps a battery that does pass on new values,
 * should there be one, from being called stuck.
 */
export const HTTP_SAME_MS = 60_000;

export class HttpWatch {
  /** The plug answered over http when it was last asked. */
  answers = false;
  private missed = false;
  private values: string | null = null;
  private sinceMs = 0;

  /**
   * What came of asking it. 'no' is certain: its port is closed, as on "tcp",
   * or the network does not show it. One other failure says nothing yet: the
   * old values would be shown as live until it is asked again.
   */
  heard(answer: 'yes' | 'no' | 'unclear'): void {
    this.answers =
      answer === 'yes' ||
      (answer === 'unclear' && this.answers && !this.missed);
    this.missed = answer === 'unclear';
  }

  /** One good reading through the battery. */
  saw(plug: Pick<PlugReading, 'on' | 'raw'>, nowMs: number): void {
    const values = JSON.stringify([plug.on, plug.raw]);
    if (values === this.values && nowMs >= this.sinceMs) return;
    this.values = values;
    this.sinceMs = nowMs;
  }

  /** The battery repeats old values, because the plug is on http. */
  repeats(nowMs: number): boolean {
    return (
      this.answers &&
      this.values !== null &&
      nowMs - this.sinceMs >= HTTP_SAME_MS
    );
  }
}
