import { messageHead } from '../app-name';
import { wText } from './group-guard';
import { pick, type TextLang } from './text-lang';
import { usualWords, type Tell } from './wording';

/**
 * 0.6.10: what stands behind a message of the group guard about a ceiling on
 * the charging (`shadow.ts`). Pure.
 */

/** Shadow: the app steers for the ceiling only; `mode`: what comes back. */
export function capHomeyText(
  mode: string | null,
  lang: TextLang,
  tell: Tell = usualWords
): string {
  const back =
    mode === 'self'
      ? pick(
          lang,
          'helpt de accu weer het huis (NOM)',
          'the battery keeps the meter near zero again',
          'mag de accu weer z’n eigen gang gaan (NOM)',
          'the battery is free to keep the meter near zero again'
        )
      : mode === 'device'
        ? pick(
            lang,
            'gaat de accu terug naar Sunpura AI',
            'the battery goes back to Sunpura AI',
            'mag Sunpura AI er weer achter',
            'Sunpura AI may have it back'
          )
        : pick(
            lang,
            'gaat de accu terug naar de vorige stand',
            'the battery goes back to its previous state'
          );
  const usual = pick(
    lang,
    `Daarvoor stuurt de app de accu even zelf; daarna ${back}.`,
    `For that the app steers the battery itself for a while; after that ${back}.`,
    `Daarvoor neemt de app even het stuur over; daarna ${back}.`,
    `For that the app takes the wheel for a while; after that ${back}.`
  );
  return mode === 'self' ? tell('group.cap_note.self', lang, usual) : usual;
}

/** A ceiling that did not get through before is on the battery after all. */
export const capOkText = (
  hm: string,
  w: number,
  lang: TextLang,
  tell: Tell = usualWords
): string =>
  `${messageHead(hm, lang)}${
    w > 0
      ? tell(
          'group.cap_ok',
          lang,
          pick(
            lang,
            `Het lukte alsnog: de accu laadt nu met hooguit ${wText(w, lang)}.`,
            `It worked after all: the battery now charges at no more than ${wText(w, lang)}.`,
            `De aanhouder wint: de accu laadt nu alsnog met hooguit ${wText(w, lang)}. ✅`,
            `Persistence pays off: the battery now charges at no more than ${wText(w, lang)} after all. ✅`
          ),
          { w: wText(w, lang) }
        )
      : tell(
          'group.cap_ok_stop',
          lang,
          pick(
            lang,
            'Het lukte alsnog: de accu is gestopt met laden.',
            'It worked after all: the battery has stopped charging.',
            'De aanhouder wint: de accu is nu alsnog gestopt met laden. ✅',
            'Persistence pays off: the battery has now stopped charging after all. ✅'
          )
        )
  }`;

/** It did not get through. `alone`: a message of its own, else behind one. */
export const capFailedText = (
  hm: string,
  alone: boolean,
  lang: TextLang
): string =>
  alone
    ? `${messageHead(hm, lang)}${pick(
        lang,
        'De accu langzamer laten laden lukte niet. De app probeert het elke minuut opnieuw; kijk ook in de app van de fabrikant.',
        'Getting the battery to charge more slowly failed. The app tries again every minute; also check the manufacturer’s app.',
        'De accu laat zich niet afremmen: langzamer laden lukte niet. De app houdt vol en probeert het elke minuut opnieuw; kijk ook even in de app van de fabrikant. ⚠️',
        'The battery will not hit the brakes: getting it to charge more slowly failed. The app does not give up and tries again every minute; have a look in the manufacturer’s app too. ⚠️'
      )}`
    : pick(
        lang,
        'Afremmen lukte niet. De app probeert het elke minuut opnieuw; kijk ook in de app van de fabrikant.',
        'Slowing it down failed. The app tries again every minute; also check the manufacturer’s app.',
        'Alleen laat de accu zich nog niet afremmen. De app houdt vol en probeert het elke minuut opnieuw; kijk ook even in de app van de fabrikant.',
        'Only, the battery will not hit the brakes yet. The app does not give up and tries again every minute; have a look in the manufacturer’s app too.'
      );

const EMOJI_END = / (\p{Extended_Pictographic}\uFE0F?)$/u;

/**
 * A message with such a sentence behind it. The emoji at the end of the
 * message goes to the end of the whole, unless the sentence has its own.
 */
export function withNote(message: string, note: string | null): string {
  if (note === null) return message;
  const mark = EMOJI_END.exec(message);
  return mark === null || EMOJI_END.test(note)
    ? `${message} ${note}`
    : `${message.slice(0, mark.index)} ${note} ${mark[1]}`;
}
