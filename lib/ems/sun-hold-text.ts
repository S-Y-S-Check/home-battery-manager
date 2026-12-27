import { messageHead } from '../app-name';
import { wText } from './group-guard';
import { pick, type TextLang } from './text-lang';

/**
 * 0.6.7 (M8): the only messages of "store the sun while holding"
 * (`sun-hold.ts`): the battery does not confirm that it holds again, that
 * it does after all, and that its plug hangs in the hold after it. A switch
 * by itself is no message; the log is on tab Systeem. Pure.
 */
export const sunFailText = (lang: TextLang, hm: string): string =>
  `${messageHead(hm, lang)}${pick(
    lang,
    'De accu moet zijn lading weer bewaren, maar bevestigt dat niet. De app vroeg het 3 keer en blijft het elke minuut vragen. Misschien levert de accu nu nog stroom aan het huis. Kijk ook even in de app van de fabrikant.',
    'The battery should be holding its charge again, but does not confirm it. The app asked 3 times and keeps asking every minute. The battery may still be supplying power to the house. Also check the manufacturer’s app.',
    'De accu doet alsof hij niets hoort: hij moet z’n lading weer bewaren, maar bevestigt dat niet. De app vroeg het al 3 keer en blijft het elke minuut vragen. Misschien levert hij nu nog stroom aan het huis. Kijk ook even in de app van de fabrikant. ⚠️',
    'The battery is pretending not to hear: it should be holding its charge again, but does not confirm it. The app has asked 3 times already and keeps asking every minute. It may still be supplying power to the house. Have a look in the manufacturer’s app too. ⚠️'
  )}`;

export const sunOkText = (lang: TextLang, hm: string): string =>
  `${messageHead(hm, lang)}${pick(
    lang,
    'Opgelost: de accu bewaart zijn lading weer, zoals gevraagd.',
    'Solved: the battery is holding its charge again, as asked.',
    'Het kwartje is gevallen: de accu bewaart z’n lading weer, zoals gevraagd. Jij hoeft niets te doen. ✅',
    'The penny has dropped: the battery is holding its charge again, as asked. Nothing for you to do. ✅'
  )}`;

/** The plug still says `w` (W), its value when the sun ended at `from`. */
export const sunPlugText = (
  lang: TextLang,
  hm: string,
  w: number,
  from: string
): string =>
  `${messageHead(hm, lang)}${pick(
    lang,
    `De stekker van de accu lijkt te hangen: hij geeft nog steeds ${wText(w, lang)} aan, de waarde van rond ${from}, terwijl de accu nu zijn lading bewaart. De app let zolang op de lading van de accu. Zakt die 2 % of meer, dan telt de stekker weer mee en kan de app stoppen met sturen. Kijk in Homey of de stekker weer nieuwe waarden geeft.`,
    `The battery’s plug seems to be stuck: it still shows ${wText(w, lang)}, its value from around ${from}, while the battery is now holding its charge. Meanwhile the app watches the charge of the battery. If that drops by 2 % or more, the plug counts again and the app may stop steering. Check in Homey whether the plug gives new values again.`,
    `Voor de stekker van de accu is het nog steeds rond ${from}: hij blijft ${wText(w, lang)} aangeven, terwijl de accu nu z’n lading bewaart. De app let zolang op de lading van de accu. Zakt die 2 % of meer, dan telt de stekker weer mee en kan de app stoppen met sturen. Kijk in Homey of de stekker weer bij de tijd is en nieuwe waarden geeft. 🔌`,
    `For the battery’s plug it is still around ${from}: it keeps showing ${wText(w, lang)}, while the battery is now holding its charge. In the meantime the app watches the charge of the battery. If that drops by 2 % or more, the plug counts again and the app may stop steering. Check in Homey whether the plug has caught up and gives new values again. 🔌`
  )}`;
