import { messageHead } from '../app-name';
import { PROTECT_END_PCT } from './protect';
import { pick, type TextLang } from './text-lang';
import { wattText } from './words';

/**
 * 0.7.2 (owner, 26-12): after "Stop de app" the battery is asked to help the
 * house by itself (self-consumption). It confirms that, and until 0.7.1 the
 * app then said that it does so, and never looked again: a battery that kept
 * charging from the grid was only seen on the bill.
 *
 * Now the app looks a few minutes later, once a minute for half an hour. Five
 * looks in a row that show something else than self-consumption give one
 * message: what the battery does, and what the user can do. Something else is:
 *  - it charges while the house takes power from the grid, or supplies while
 *    power goes to the grid, and its own reading says so too. A battery on
 *    self-consumption never does either for minutes; without a grid meter: it
 *    does exactly what the last order of the app was;
 *  - it does nothing while the house takes power from the grid, there is
 *    enough in it, and it was read back and holds another order.
 * The first look comes after four minutes and the message after eight: this
 * battery sometimes follows an order only after three and a half, and a slow
 * one is no disobedient one. Nor is one that is coming down, or a full one that
 * lets the sun of its own panels out. Three looks at another power than the
 * last order, and nothing wrong: it does as asked, and the app looks no
 * further. What it does after that is somebody else's.
 *
 * Only a look. The app writes nothing here, and it does nothing when the user
 * chose something else meanwhile (Live, another mode on the tile), when
 * Sunpura AI was asked to steer, or when a nearly empty battery charges
 * itself. In memory only: not after a restart of the app.
 */

export const FIRST_LOOK_MS = 4 * 60_000;
export const NEXT_LOOK_MS = 60_000;
export const LAST_LOOK_MS = 30 * 60_000;
const LOOKS = 5;
/** So many looks in a row that it does as asked are enough as well. */
const GOOD_LOOKS = 3;
/** Down to this part of what it was at the last look: on its way. */
const DOWN_PART = 0.9;
/** Less than this (W) is a meter that lags behind, or its stand-by. */
const STILL_W = 300;
/** So near the last order (part, W) is that order, when nothing else tells. */
const SAME_PART = 0.05;
const SAME_W = 50;
/** Up to this (W) it does nothing; from this charge (%) it could do more. */
const IDLE_W = 100;
const ENOUGH_PCT = 25;

/** What there is to see at one look. */
export interface StopLook {
  /** The battery at its plug, + = charging (W). */
  batteryW: number | null;
  /** What goes in or out of it by its own reading, + = charging (W). */
  ownW: number | null;
  /** The grid meter, + = from the grid (W). */
  gridW: number | null;
  soc: number | null;
  /** Read back: it holds what the app asked; null = not known. */
  holds: boolean | null;
}

export type StillDoes =
  { does: 'charge' | 'supply'; w: number } | { does: 'order' };

/** What it does that is no self-consumption, or null. */
export function stillDoes(
  x: StopLook,
  orderW: number | null
): StillDoes | null {
  const w = x.batteryW;
  if (w !== null && Math.abs(w) >= STILL_W) {
    const does = w > 0 ? 'charge' : 'supply';
    const itself = does === 'charge' && (x.soc ?? 100) <= PROTECT_END_PCT;
    const wrong =
      x.gridW !== null
        ? Math.abs(x.gridW) >= STILL_W && x.gridW > 0 === w > 0
        : orderW !== null &&
          Math.abs(w - orderW) <=
            Math.max(SAME_W, SAME_PART * Math.abs(orderW));
    // A full battery passes the sun of its own panels on, and its plug may
    // keep repeating an old number.
    const own =
      x.ownW === null
        ? does === 'charge'
        : Math.abs(x.ownW) >= STILL_W / 2 && x.ownW > 0 === w > 0;
    if (wrong && own && !itself) return { does, w: Math.abs(w) };
  }
  const idle =
    w !== null &&
    Math.abs(w) <= IDLE_W &&
    (x.gridW ?? 0) >= STILL_W &&
    (x.soc ?? 0) >= ENOUGH_PCT;
  return idle && x.holds === false ? { does: 'order' } : null;
}

/** Something else than the last order, and nothing wrong: it does as asked. */
const obeys = (x: StopLook, orderW: number | null): boolean =>
  x.batteryW !== null &&
  Math.abs(x.batteryW - (orderW ?? Infinity)) >
    Math.max(2 * SAME_W, Math.abs(orderW ?? 0) / 4);

const wattOf = (x: StillDoes | null): number => (x && 'w' in x ? x.w : 0);

export interface AfterStopDeps {
  /**
   * One look, at an order given at or after `askedMs`; null: the app has
   * nothing to do with it any more.
   */
  look: (askedMs: number) => Promise<StopLook | null>;
  tell: (x: StillDoes, stoppedMs: number) => void;
  now: () => number;
  setTimeout: (fn: () => void, ms: number) => unknown;
  clearTimeout: (timer: unknown) => void;
  error: (...args: unknown[]) => void;
}

export class AfterStop {
  private timer: unknown = null;
  /** Which stop the running looks are of. */
  private turn = 0;

  constructor(private readonly deps: AfterStopDeps) {}

  /**
   * The battery was asked at `at` to help the house by itself, and confirmed
   * that. `orderW`: what it was asked to do until then (W), when known.
   */
  begin(at: number, orderW: number | null): void {
    this.end();
    const turn = this.turn;
    let seen: StillDoes | null = null;
    let n = 0;
    let good = 0;
    const next = (ms: number): void => {
      this.timer = this.deps.setTimeout(() => void look(), ms);
    };
    const look = async (): Promise<void> => {
      this.timer = null;
      try {
        const x = await this.deps.look(at);
        if (x === null || turn !== this.turn) return;
        const now = stillDoes(x, orderW);
        const was = wattOf(seen);
        const down = was > 0 && wattOf(now) <= DOWN_PART * was;
        n = now !== null && now.does === seen?.does && !down ? n + 1 : 1;
        seen = now;
        if (now !== null && n >= LOOKS) {
          this.deps.tell(now, at);
          return;
        }
        good = now === null && obeys(x, orderW) ? good + 1 : 0;
        if (good >= GOOD_LOOKS) return;
      } catch (error) {
        this.deps.error('Look after Stop failed:', error);
        seen = null;
        good = 0;
      }
      if (turn !== this.turn) return;
      if (this.deps.now() - at < LAST_LOOK_MS) next(NEXT_LOOK_MS);
    };
    next(FIRST_LOOK_MS);
  }

  /** Nothing to look at (any more). */
  end(): void {
    this.turn += 1;
    if (this.timer !== null) this.deps.clearTimeout(this.timer);
    this.timer = null;
  }
}

/** The one message. `hm`: when the app stopped. */
export function stillDoesText(
  x: StillDoes,
  hm: string,
  lang: TextLang
): string {
  const w = 'w' in x ? wattText(Math.round(x.w / 10) * 10, lang) : '';
  const does =
    x.does === 'charge'
      ? pick(
          lang,
          `hij laadt nog met ${w}, ook uit het net`,
          `it is still charging at ${w}, from the grid as well`
        )
      : x.does === 'supply'
        ? pick(
            lang,
            `hij levert nog ${w}, en een deel daarvan gaat het net op`,
            `it is still supplying ${w}, and part of that goes to the grid`
          )
        : pick(
            lang,
            'er staat nog een andere opdracht in de accu, en hij helpt het huis niet',
            'there is still another command in the battery, and it does not help the house'
          );
  const todo = pick(
    lang,
    'De app laat de accu nu met rust. Kies op zijn tegel in Homey nog eens Zelfconsumptie (zo nodig eerst even iets anders), of zet hem goed in de app van de fabrikant.',
    'The app leaves the battery alone now. Set it to Self-consumption once more on its tile in Homey (choose something else first if need be), or put it right in the manufacturer’s app.'
  );
  return `${messageHead(null, lang)}${pick(
    lang,
    `Let op: de accu doet niet wat de app vroeg. Om ${hm} stopte de app en vroeg hij de accu om zelf het huis te helpen (NOM), maar ${does}. ${todo}`,
    `Please note: the battery is not doing what the app asked. At ${hm} the app stopped and asked the battery to keep the meter near zero by itself, but ${does}. ${todo}`,
    `Let op: de accu is eigenwijs. Om ${hm} stopte de app en vroeg hij de accu om zelf het huis te helpen (NOM), maar ${does}. ${todo} ⚠️`,
    `Heads up: the battery has a mind of its own. At ${hm} the app stopped and asked the battery to keep the meter near zero by itself, but ${does}. ${todo} ⚠️`
  )}`;
}
