import type { EventRow } from '../db/types';

/**
 * 0.6.10: how a message of the app is kept (event "notify"), and how one is
 * found again. Its text comes in two languages and two tones (text-lang.ts)
 * and both can change in between, so the app never looks for words in it: a
 * message that must not come twice gets a mark next to its text.
 *
 * Pure: no Homey, no clock.
 */

/**
 * The longest text that is kept. A playful plan message with the blocks of
 * tomorrow has up to 1 350 characters: at 1000 tab Meldingen lost its end.
 */
export const EVENT_CHARS = 2000;

/** At most `max` long, never with half an emoji at the end. */
export function cutText(text: string, max: number): string {
  if (text.length <= max) return text;
  const last = text.charCodeAt(max - 1);
  return text.slice(0, last >= 0xd800 && last <= 0xdbff ? max - 1 : max);
}

/**
 * "plan (tijdlijn): …": the kind and where it went, in fixed words that tab
 * Meldingen reads (renderNotifyRecent), then the text as it was sent.
 */
export function messageEvent(
  m: { kind: string; where: string; text: string; mark?: string },
  nowMs: number
): EventRow {
  return {
    ts: Math.floor(nowMs / 1000),
    kind: 'notify',
    text: cutText(`${m.kind} (${m.where}): ${m.text}`, EVENT_CHARS),
    ...(m.mark === undefined ? {} : { data: JSON.stringify({ mark: m.mark }) }),
  };
}

/** The mark of a kept message; null without one (as all until 0.6.9). */
export function eventMark(data: string | null | undefined): string | null {
  if (typeof data !== 'string') return null;
  try {
    const mark = (JSON.parse(data) as { mark?: unknown } | null)?.mark;
    return typeof mark === 'string' ? mark : null;
  } catch {
    return null;
  }
}
