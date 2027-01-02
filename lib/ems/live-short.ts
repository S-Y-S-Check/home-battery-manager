import { messageHead } from '../app-name';
import type { ExecWhy } from './exec';
import { wText } from './group-guard';
import type { Stand } from './live-say';
import { isSilent, type SilentWhy } from './live-text';
import type { PlanAction, PlanRow } from './planner';
import { standOf } from './steer';
import { pick, type TextLang } from './text-lang';

/**
 * The messages of Live in the short tone (owner, 31-12-2026): what the
 * battery does, how hard, and a real reason in a few words. Not what it did
 * before, nor where the house gets its power. The words are fixed, so the
 * same sentence may come back on a day; the other tones keep turning theirs
 * (`wording.ts`).
 *
 * Words only: nothing here steers. Pure: no Homey, no state, no clock.
 */

/** In Dutch and in English. */
type Both = readonly [nl: string, en: string];

const WHY: Record<Exclude<ExecWhy, SilentWhy>, Both> = {
  V: ['Het plan is bijgesteld.', 'The plan was adjusted.'],
  W: [
    'Vanaf het volgende kwartier komt er meer vermogen.',
    'More power from the next quarter of an hour.',
  ],
  S: ['Er is nu geen bruikbaar plan.', 'There is no usable plan right now.'],
  D: [
    'De app krijgt geen verse gegevens van de accu.',
    'The app is not getting fresh data from the battery.',
  ],
  O: ['Dat spaart de hoofdzekering.', 'That spares the main fuse.'],
  F: [
    'Het huis gebruikte te veel stroom; dit blijft zo tot het volgende kwartier.',
    'The house used too much power; it stays this way until the next quarter of an hour.',
  ],
  X: [
    'Dat is buiten de app om ingesteld en blijft zo tot het volgende kwartier.',
    'That was set outside this app and stays this way until the next quarter of an hour.',
  ],
  Z: [
    'Hij laadde of leverde uit zichzelf; dit blijft zo tot het volgende hele uur.',
    'It charged or discharged by itself; it stays this way until the next full hour.',
  ],
  K: [
    'De groep in de meterkast zit aan zijn grens.',
    'The circuit in the fuse box is at its limit.',
  ],
  P: [
    'Zo blijft je huis onder jouw eigen grens (Pieken afvlakken).',
    'That keeps your house under your own limit (Peak shaving).',
  ],
  R: [
    'De verkoop is gestopt: de reserve is bijna bereikt.',
    'The sale has stopped: the reserve is almost reached.',
  ],
  T: [
    'De verkoop is gestopt: de gemeten laadstand verandert niet meer.',
    'The sale has stopped: the charge reading no longer changes.',
  ],
};

/** It charges faster, but a limit holds back a part (`heldBack`). */
const HELD: Partial<Record<ExecWhy, Both>> = {
  K: [
    'Meer kan niet: de groep in de meterkast zit aan zijn grens.',
    'No more than that: the circuit in the fuse box is at its limit.',
  ],
  P: [
    'Meer kan niet: dan komt je huis boven jouw eigen grens (Pieken afvlakken).',
    'No more than that: your house would go over your own limit (Peak shaving).',
  ],
  O: [
    'Meer kan niet, om de hoofdzekering te sparen.',
    'No more than that, to spare the main fuse.',
  ],
};

const message = (
  hm: string,
  lang: TextLang,
  does: string,
  reason: Both | null
): string =>
  `${messageHead(hm, lang)}${does}${reason === null ? '' : ` ${pick(lang, ...reason)}`}`;

const reasonOf = (why: ExecWhy): Both | null =>
  isSilent(why) ? null : WHY[why];

const watts = (sp: number, lang: TextLang): string => wText(Math.abs(sp), lang);

const QUARTER_MS = 900_000;
/** A charging quarter in which the charge rises less than this (%): full. */
const FULL_RISE_PCT = 0.05;

/** The stand the plan asks for, as `standOf` names them. */
const standIn = (a: PlanAction): 'D' | 'H' | 'L' | 'N' =>
  a === 'SELF' ? 'D' : a === 'HOLD' ? 'H' : a.startsWith('G') ? 'L' : 'N';

/**
 * M194 (owner, 31-12-2026): until when the battery goes on with this, by the
 * plan (ms). Null when it is not the plan that decides (a fuse, a limit, a hand
 * outside the app), and when the plan ends before something else comes.
 */
export function shortUntil(
  rows: readonly PlanRow[],
  nowMs: number,
  now: Stand,
  why: ExecWhy
): number | null {
  if (!isSilent(why) && why !== 'V') return null;
  const stand = standOf(now.mode, now.sp);
  let t = nowMs - (nowMs % QUARTER_MS);
  const at = rows.findIndex(r => r.t === t);
  if (at < 0) return null;
  for (let i = at; i < rows.length; i++) {
    const r = rows[i]!;
    if (r.t !== t) return null; // a gap: what comes there is not known
    // The plan keeps the word "charge" when the battery is full.
    const full =
      stand === 'L' && i > at && r.soc - rows[i - 1]!.soc < FULL_RISE_PCT;
    if (full || standIn(r.a) !== stand) return i === at ? null : t;
    t += QUARTER_MS;
  }
  return null;
}

/** What the battery does now; `until`: a time ("05:00", "morgen 17:00"). */
function doesNow(now: Stand, lang: TextLang, until: string | null): string {
  const w = watts(now.sp, lang);
  const nl = until === null ? '' : ` tot ${until}`;
  const en = until === null ? '' : ` until ${until}`;
  switch (standOf(now.mode, now.sp)) {
    case 'L':
      return pick(
        lang,
        `De accu laadt${nl}: ${w} uit het net.`,
        `The battery is charging${en}: ${w} from the grid.`
      );
    case 'D':
      return pick(
        lang,
        `De accu helpt het huis${nl} (NOM).`,
        `The battery keeps the meter near zero${en}.`
      );
    case 'H':
      return pick(
        lang,
        `De accu bewaart zijn lading${nl}.`,
        `The battery is holding its charge${en}.`
      );
    case 'N':
      return pick(
        lang,
        `De accu levert ${w}${nl}.`,
        `The battery is supplying ${w}${en}.`
      );
    default:
      return pick(
        lang,
        'De stand van de accu is niet bekend.',
        'What the battery does is not known.'
      );
  }
}

/** `switchedText` in the short tone. */
export const switchedShort = (
  hm: string,
  now: Stand,
  why: ExecWhy,
  lang: TextLang,
  until: string | null = null
): string => message(hm, lang, doesNow(now, lang, until), reasonOf(why));

/** `chargePowerText` in the short tone. */
export function chargePowerShort(
  hm: string,
  w: number,
  wasW: number,
  why: ExecWhy,
  lang: TextLang,
  until: string | null = null
): string {
  const up = w > wasW;
  const a = watts(w, lang);
  const b = watts(wasW, lang);
  return message(
    hm,
    lang,
    pick(
      lang,
      `De accu laadt ${up ? 'sneller' : 'langzamer'}${until === null ? '' : `, tot ${until}`}: ${a} (was ${b}).`,
      `The battery is charging ${up ? 'faster' : 'more slowly'}${until === null ? '' : `, until ${until}`}: ${a} (was ${b}).`
    ),
    (up ? HELD[why] : undefined) ?? reasonOf(why)
  );
}
