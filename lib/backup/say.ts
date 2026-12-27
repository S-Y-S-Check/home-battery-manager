import { pick, type TextLang } from '../ems/text-lang';
import type { BackupLine } from './types';

/**
 * 0.7.2: the messages of the app about putting a back-up back (M177). The
 * sheet and tab Vandaag have their own words in the locales; where a message
 * says the same as the line on Vandaag it says it in the same words.
 *
 * Pure: words only, nothing here decides anything.
 */

const AT = { nl: 'Instellen, Back-up', en: 'Set up, Backup' } as const;
const SHADOW = {
  nl: 'De app staat in Schaduw en stuurt je accu niet.',
  en: 'The app is in Shadow and does not steer your battery.',
} as const;

/** The more careful of two answers about the fuse box (`lists.ts`). */
const FUSE = {
  nl: 'Bij Instellen, Meterkast staat nu het voorzichtigste van toen en nu: kijk of dat klopt.',
  en: 'Under Set up, Fuse box, the app kept the more careful answer of then and now: check whether it is right.',
} as const;

/**
 * The back-up is back; `n`: how many things there are to do; `fuse`: the fuse
 * box is not just as it was in the back-up.
 */
export function changedText(n: number, lang: TextLang, fuse = false): string {
  const back = `${pick(
    lang,
    'Je back-up staat terug.',
    'Your backup has been restored.'
  )}${fuse ? ` ${FUSE[lang]}` : ''}`;
  if (n === 0) return `${back} ${SHADOW[lang]}`;
  const todo =
    n === 1
      ? pick(lang, 'Nog 1 ding te doen', '1 thing left to do')
      : pick(lang, `Nog ${n} dingen te doen`, `${n} things left to do`);
  return `${back} ${todo}: ${pick(lang, 'open de app', 'open the app')}, ${AT[lang]}. ${SHADOW[lang]}`;
}

/** Half an hour later there still is no plan. */
export const lateText = (lang: TextLang): string =>
  pick(
    lang,
    `De app krijgt met je teruggezette back-up geen plan gemaakt. Ga liever terug naar hoe het was: open de app, ${AT.nl}.`,
    `The app cannot make a plan with your restored backup. Better go back to how it was: open the app, ${AT.en}.`
  );

/** The user went to his other set; `day`: when that was left ("zo 27-12"). */
export const undoneText = (day: string, lang: TextLang, fuse = false): string =>
  `${pick(
    lang,
    `De vorige gegevens staan terug, zoals op ${day}.`,
    `The previous data has been put back, as on ${day}.`
  )}${fuse ? ` ${FUSE[lang]}` : ''} ${SHADOW[lang]}`;

/** Nothing came of it, or it went back by itself. */
export function notDoneText(
  line: Extract<
    BackupLine,
    { k: 'failed' | 'expired' | 'refused' | 'no_room' }
  >,
  lang: TextLang
): string {
  if (line.k === 'failed') {
    return pick(
      lang,
      'Terugzetten is niet gelukt. Alles staat weer zoals het was, in Schaduw. Je bestand is nog goed: probeer het nog een keer.',
      'The restore did not work. Everything is as it was, in Shadow. Your file is still good: try it once more.'
    );
  }
  const what =
    line.of === 'take'
      ? pick(
          lang,
          'Je back-up is niet teruggezet',
          'Your backup was not restored'
        )
      : pick(
          lang,
          'De vorige gegevens zijn niet teruggezet',
          'The previous data was not put back'
        );
  const why = {
    expired: pick(
      lang,
      'de app is niet op tijd opnieuw gestart',
      'the app was not restarted in time'
    ),
    refused: pick(
      lang,
      'de app stuurde je accu',
      'the app was steering your battery'
    ),
    no_room: pick(
      lang,
      'de schijf van je Homey is vol',
      'the disk of your Homey is full'
    ),
  }[line.k];
  return `${what}: ${why}.`;
}

/** The flow card that asks for Live while only the user may choose it. */
export const liveByHandText = (lang: TextLang): string =>
  pick(
    lang,
    'Na het terugzetten van een back-up zet je Live de eerste keer zelf aan, in de app bij Sturing.',
    'After restoring a backup you switch Live on yourself the first time, in the app, on the Steering tab.'
  );
