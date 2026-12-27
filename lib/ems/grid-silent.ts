import { messageHead } from '../app-name';
import type { QuarterData } from './evaluate';
import type { GridSeen } from './grid-moves';
import type { LiveNeed } from './live-needs';
import { pick, type TextLang } from './text-lang';

/**
 * 0.7.2: a grid meter that gives 0 W, hour after hour. That is the number of a
 * battery without a meter linked to it, and somebody without a P1 meter has no
 * other. The page said so (`live-needs.ts`), but who waits for his first plan
 * was told there is nothing to do, and does not look. He got a message every
 * morning instead that his power had cost € 0,000 per kWh, and after five days
 * the answer that the app was dearer (a walk through the app as a new user).
 *
 * So: one message in Schaduw, and such a day is not worked out. A meter that
 * measures moves by some watts, also when the battery keeps it at zero
 * (`grid-moves.ts`). Pure, except for since when it stands still.
 */

/** `grid-moves.ts` calls it still after an hour; told two hours later. */
const TELL_AFTER_MS = 2 * 3_600_000;
/** Not in the night (hours of the day, local). */
const TELL_FROM = 7;
const TELL_TO = 22;
/** Three hours: less than that is no day. */
const SILENT_QUARTERS = 12;

/** Not one quarter of the day in which anything came from the grid or went to it. */
export const gridSilent = (qs: readonly QuarterData[]): boolean =>
  qs.length >= SILENT_QUARTERS &&
  qs.every(q => q.gridKwh === 0 && !q.takenKwh && !q.backKwh);

export class SilentGrid {
  private sinceMs: number | null = null;

  /**
   * `told`: the meter it was told of last, '' = none. Told once per meter, and
   * again after that meter was seen to move.
   */
  step(i: {
    /** "<device>/<capability>" of the meter in use. */
    key: string;
    seen: GridSeen;
    told: string;
    nowMs: number;
    /** The hour of the day, local. */
    hour: number;
  }): { told: string; tell: boolean } {
    // Exactly 0 W, for hours: a battery that keeps a real meter at zero is
    // always some watts beside it.
    const silent =
      i.seen.state === 'still' && i.seen.w === 0 && i.seen.flat === true;
    if (!silent) {
      this.sinceMs = null;
      return { told: i.seen.state === 'moves' ? '' : i.told, tell: false };
    }
    this.sinceMs ??= i.nowMs;
    const tell =
      i.told !== i.key &&
      i.nowMs - this.sinceMs >= TELL_AFTER_MS &&
      i.hour >= TELL_FROM &&
      i.hour < TELL_TO;
    return { told: tell ? i.key : i.told, tell };
  }
}

/** `need`: what the page says of it (`gridNeed` in `live-needs.ts`). */
export function silentText(need: LiveNeed, lang: TextLang): string {
  return `${messageHead(null, lang)}${need.what ?? need.text} ${pick(
    lang,
    'Zo leert de app je verbruik niet, en tellen deze dagen niet mee.',
    'The app does not learn your consumption that way, and these days do not count.'
  )} ${need.todo ?? ''}`.trimEnd();
}
