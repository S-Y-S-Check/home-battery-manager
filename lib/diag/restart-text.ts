import { messageHead } from '../app-name';
import { pick, type TextLang } from '../ems/text-lang';
import type { EndHow, WarnKind } from './restarts';

/**
 * 0.7.2: what the app says when it was stopped too often (`restarts.ts`), and
 * when Homey is about to stop it. Pure.
 */

function because(how: EndHow, lang: TextLang): string {
  switch (how) {
    case 'memory':
      return pick(
        lang,
        ', de laatste keer omdat hij te veel geheugen gebruikte',
        ', the last time because it used too much memory'
      );
    case 'cpu':
      return pick(
        lang,
        ', de laatste keer omdat hij te veel rekenkracht vroeg',
        ', the last time because it asked for too much processor time'
      );
    case 'crash':
      return pick(
        lang,
        ', de laatste keer door een fout',
        ', the last time because of an error'
      );
    default:
      return '';
  }
}

/** Three stops in a day that nobody asked for: Live is off now. */
export function liveOffText(
  count: number,
  how: EndHow,
  lang: TextLang
): string {
  const why = because(how, lang);
  const n = pick(
    lang,
    count === 3 ? 'drie' : String(count),
    count === 3 ? 'three' : String(count)
  );
  return `${messageHead(null, lang)}${pick(
    lang,
    `Live staat uit. De app is ${n} keer in 24 uur onverwacht gestopt${why}. De accu gaat dan telkens door met zijn laatste opdracht. De app zet de accu terug op zelfconsumptie zodra hij hem bereikt, en kijkt dan alleen mee (Schaduw). Live weer aanzetten kan bij Sturing.`,
    `Live is off. The app stopped unexpectedly ${n} times in 24 hours${why}. Each time the battery goes on with its last command. The app sets the battery back to self-consumption as soon as it can reach it, and then only watches (Shadow). You can switch Live on again on the Steering tab.`,
    `Live staat uit. De app ging ${n} keer in 24 uur onverwacht onderuit${why}, en dan gaat de accu telkens door met zijn laatste opdracht. De app zet de accu terug op zelfconsumptie zodra hij hem bereikt, en kijkt dan mee vanaf de bank (Schaduw). Live weer aanzetten kan bij Sturing. ⚠️`,
    `Live is off. The app fell over ${n} times in 24 hours${why}, and each time the battery goes on with its last command. The app sets the battery back to self-consumption as soon as it can reach it, and then watches from the bench (Shadow). You can switch Live on again on the Steering tab. ⚠️`
  )}`;
}

/** The same in short, for the flow card "the app fell back". */
export const liveOffReason = (lang: TextLang): string =>
  pick(
    lang,
    'de app stopte drie keer in 24 uur onverwacht',
    'the app stopped unexpectedly three times in 24 hours'
  );

/** Homey is about to stop the app, while it steers. */
export function warningText(kind: WarnKind, lang: TextLang): string {
  const memory = kind === 'memory';
  const nl = memory ? 'geheugen gebruikt' : 'rekenkracht vraagt';
  const en = memory
    ? 'uses too much memory'
    : 'asks for too much processor time';
  const tip = memory
    ? pick(
        lang,
        ' Een herstart van de app maakt geheugen vrij (in Homey, bij de instellingen van deze app).',
        ' A restart of the app frees memory (in Homey, in the settings of this app).'
      )
    : '';
  return `${messageHead(null, lang)}${pick(
    lang,
    `Homey waarschuwt dat deze app te veel ${nl}, en kan hem stoppen. De accu gaat dan door met zijn laatste opdracht tot de app weer draait.${tip}`,
    `Homey warns that this app ${en}, and may stop it. The battery then goes on with its last command until the app runs again.${tip}`,
    `Homey vindt dat deze app te veel ${nl}, en kan hem stoppen. De accu gaat dan door met zijn laatste opdracht tot de app weer draait.${tip} ⚠️`,
    `Homey thinks this app ${en}, and may stop it. The battery then goes on with its last command until the app runs again.${tip} ⚠️`
  )}`;
}
