// What the Smart Socket says on the direct route, in Dutch and English, for
// `this.homey.__()`. Kept apart so a test can check that both languages are
// there and that no text carries an address or a serial number.

import { fillText, type P1Text } from '../p1meter/messages';
import type { PlugFailure } from '../../lib/plug-direct/client';
import type { SwitchResult } from '../../lib/plug-direct/switch';

export type PlugText = P1Text;

export const PLUG_TEXT = {
  // Why there is no reading. The same texts for the tile, the settings and
  // adding a plug, so each has to make sense in all three.
  badAddress: {
    en: 'Enter an IP address of your home network, for example 192.168.1.20, with a port from 1 to 65535 (usually 80). An address outside your home is not accepted.',
    nl: 'Vul een IP-adres van je thuisnetwerk in, bijvoorbeeld 192.168.1.20, met een poort van 1 tot 65535 (meestal 80). Een adres buiten je huis wordt niet aangenomen.',
  },
  refused: {
    en: "The connection is refused. The plug does that when its communication is set to “tcp”. Set it to “http” in the manufacturer's app and try again after a few minutes. Also check the IP address.",
    nl: 'De verbinding wordt geweigerd. Dat doet de stekker als zijn communicatie op “tcp” staat. Zet die in de app van de fabrikant op “http” en probeer het na een paar minuten opnieuw. Controleer ook het IP-adres.',
  },
  noAnswer: {
    en: 'The plug does not answer within 5 seconds. Is it plugged in, is it on the same network as Homey, and is the IP address right?',
    nl: 'De stekker antwoordt niet binnen 5 seconden. Zit hij in het stopcontact, zit hij op hetzelfde netwerk als Homey en klopt het IP-adres?',
  },
  notFound: {
    en: 'Something answers here, but it does not know the page with the readings (code 404). If this is definitely the plug, its firmware does not allow direct reading: set it back to “tcp” and choose “through the home battery”.',
    nl: 'Er antwoordt hier iets, maar het kent de pagina met de meetwaarden niet (code 404). Is dit zeker de stekker, dan kan rechtstreeks lezen niet met zijn firmware: zet hem terug op “tcp” en kies “via de thuisaccu”.',
  },
  http: {
    en: 'Something answers here, but with an error instead of readings (code __code__). The app keeps trying.',
    nl: 'Er antwoordt hier iets, maar met een foutmelding in plaats van meetwaarden (code __code__). De app blijft het proberen.',
  },
  notAPlug: {
    en: "Something answers here, but not the way a Smart Socket does according to the manufacturer's document. Check the IP address.",
    nl: 'Er antwoordt hier iets, maar niet zoals een Smart Socket dat doet volgens het document van de fabrikant. Controleer het IP-adres.',
  },
  otherPlug: {
    en: 'Another plug answers at this address: its serial number is not that of this device. The app does not show it. Check the IP address.',
    nl: 'Op dit adres antwoordt een andere stekker: het serienummer is niet dat van dit apparaat. De app toont er niets van. Controleer het IP-adres.',
  },
  notSeen: {
    en: "The app did not find this plug on your home network. It can only be found when its communication is set to “http” in the manufacturer's app. Wait a few minutes after changing that, or enter the IP address yourself (your router shows it).",
    nl: 'De app vond deze stekker niet op je thuisnetwerk. Hij is alleen te vinden als zijn communicatie in de app van de fabrikant op “http” staat. Wacht een paar minuten nadat je dat hebt gewijzigd, of vul zelf het IP-adres in (je router toont het).',
  },
  batteryAddress: {
    en: 'This address belongs to your home battery “__name__”. Enter the address of the plug.',
    nl: 'Dit adres hoort bij je thuisaccu “__name__”. Vul het adres van de stekker in.',
  },
  // The plug answers, but what it measures hangs.
  still: {
    en: 'The plug answers, but what it measures has been exactly the same since __time__. These are old values that got stuck, so they are not shown. Take the plug out of the wall for a moment and put it back (anything plugged into it goes off).',
    nl: 'De stekker antwoordt, maar wat hij meet is al sinds __time__ precies hetzelfde. Dat zijn oude waarden die zijn blijven hangen, dus ze worden niet getoond. Haal de stekker even uit het stopcontact en steek hem er weer in (alles erachter gaat dan uit).',
  },
  // On "http" while the app reads it through the battery.
  onHttp: {
    en: 'This plug is set to http: choose Connection: directly in the settings of the device.',
    nl: 'Deze stekker staat op http: kies bij de instellingen van het apparaat Verbinding: rechtstreeks.',
  },
  // The settings.
  alreadyDirect: {
    en: 'The device “__name__” already reads this plug directly. Two devices for one plug count its use twice. Remove the one you do not need.',
    nl: 'Het apparaat “__name__” leest deze stekker al rechtstreeks. Twee apparaten voor één stekker tellen het verbruik dubbel. Verwijder het apparaat dat je niet nodig hebt.',
  },
  alreadyAtBattery: {
    en: 'The device “__name__” already reads this plug through the home battery. Two devices for one plug count its use twice. Remove the one you do not need.',
    nl: 'Het apparaat “__name__” leest deze stekker al via de thuisaccu. Twee apparaten voor één stekker tellen het verbruik dubbel. Verwijder het apparaat dat je niet nodig hebt.',
  },
  noBattery: {
    en: "No battery in Homey reports this plug. Set it to “tcp” in the manufacturer's app, link it to the battery there, wait a minute and try again.",
    nl: 'Geen accu in Homey meldt deze stekker. Zet hem in de app van de fabrikant op “tcp”, koppel hem daar aan de accu, wacht een minuut en probeer het opnieuw.',
  },
  switchNeedsDirect: {
    en: 'Saved. Switching from Homey only works with the connection “directly”; through the home battery this device has no switch.',
    nl: 'Opgeslagen. Schakelen vanuit Homey werkt alleen met de verbinding “rechtstreeks”; via de thuisaccu heeft dit apparaat geen schakelaar.',
  },
  // The switch.
  switchOff: {
    en: 'Switching from Homey is off in the settings of this device.',
    nl: 'Schakelen vanuit Homey staat uit bij de instellingen van dit apparaat.',
  },
  notSent: {
    en: 'Not switched: nothing was sent to the plug. __why__',
    nl: 'Niet geschakeld: er is niets naar de stekker gestuurd. __why__',
  },
  whyOff: {
    en: 'Switching from Homey was turned off in the meantime.',
    nl: 'Schakelen vanuit Homey is intussen uitgezet.',
  },
  whyBusy: {
    en: 'It answers too slowly at the moment. Try again shortly.',
    nl: 'Hij antwoordt nu te traag. Probeer het zo nog eens.',
  },
  whyModel: {
    en: 'It reports a model for which the manufacturer does not describe switching. The app only reads it.',
    nl: 'Hij meldt een model waarvoor de fabrikant het schakelen niet beschrijft. De app leest hem alleen.',
  },
  whyState: {
    en: 'It does not say whether it is on or off now.',
    nl: 'Hij meldt niet of hij nu aan of uit staat.',
  },
  differsFail: {
    en: 'The plug reports that switching failed. It is still __state__.',
    nl: 'De stekker meldt dat schakelen niet is gelukt. Hij staat nog __state__.',
  },
  differsSucceed: {
    en: 'The plug reports that it switched, but it is still __state__. The device shows what the plug says now.',
    nl: 'De stekker meldt dat hij heeft geschakeld, maar hij staat nog __state__. Het apparaat toont wat de stekker nu zegt.',
  },
  differsUnclear: {
    en: 'The plug did not confirm the command and is still __state__. Look again in a few seconds before you try once more.',
    nl: 'De stekker heeft de opdracht niet bevestigd en staat nog __state__. Kijk over een paar seconden nog eens voordat je het opnieuw probeert.',
  },
  unknown: {
    en: 'The command was sent, but the plug does not answer now. So the app does not know whether it is on or off. Look at the plug itself.',
    nl: 'De opdracht is verstuurd, maar de stekker antwoordt nu niet. De app weet dus niet of hij aan of uit staat. Kijk bij de stekker zelf.',
  },
  stateOn: { en: 'on', nl: 'aan' },
  stateOff: { en: 'off', nl: 'uit' },
  // Adding a plug without a battery.
  noneFound: {
    en: "No Smart Socket found on your home network. It can only be found when its communication is set to “http” in the manufacturer's app. You can also enter its IP address below.",
    nl: 'Geen Smart Socket gevonden op je thuisnetwerk. Hij is alleen te vinden als zijn communicatie in de app van de fabrikant op “http” staat. Je kunt hieronder ook zelf het IP-adres invullen.',
  },
  allAdded: {
    en: 'Every Smart Socket that was found has already been added. To read one directly, choose “directly” at Connection in the settings of that device.',
    nl: 'Elke gevonden Smart Socket is al toegevoegd. Wil je er een rechtstreeks lezen, kies dan “rechtstreeks” bij Verbinding in de instellingen van dat apparaat.',
  },
  noneUsable: {
    en: 'A Smart Socket was found, but it cannot be read. __why__',
    nl: 'Er is een Smart Socket gevonden, maar hij is niet te lezen. __why__',
  },
  noChoice: {
    en: 'Pick a Smart Socket or enter an IP address.',
    nl: 'Kies een Smart Socket of vul een IP-adres in.',
  },
  duplicate: {
    en: 'This plug has already been added, as “__name__”. To read it directly, choose “directly” at Connection in the settings of that device.',
    nl: 'Deze stekker is al toegevoegd, als “__name__”. Wil je hem rechtstreeks lezen, kies dan “rechtstreeks” bij Verbinding in de instellingen van dat apparaat.',
  },
} satisfies Record<string, PlugText>;

/** Why the plug could not be read, in words. */
export function failureText(
  reason: PlugFailure | 'not_seen',
  status: number | null = null
): PlugText {
  switch (reason) {
    case 'bad_address':
      return PLUG_TEXT.badAddress;
    case 'refused':
      return PLUG_TEXT.refused;
    case 'no_answer':
      return PLUG_TEXT.noAnswer;
    case 'not_found':
      return PLUG_TEXT.notFound;
    case 'http':
      return fillText(PLUG_TEXT.http, { code: String(status ?? '?') });
    case 'not_a_plug':
      return PLUG_TEXT.notAPlug;
    case 'other_plug':
      return PLUG_TEXT.otherPlug;
    case 'not_seen':
      return PLUG_TEXT.notSeen;
  }
}

/** `text` with another text in the place of `__key__`, per language. */
export function withText(
  text: PlugText,
  key: string,
  part: PlugText
): PlugText {
  return {
    en: fillText(text, { [key]: part.en }).en,
    nl: fillText(text, { [key]: part.nl }).nl,
  };
}

/** What a person reads when the plug is not as asked; null when it is. */
export function switchText(result: SwitchResult): PlugText | null {
  switch (result.kind) {
    case 'done':
      return null;
    case 'unknown':
      return PLUG_TEXT.unknown;
    case 'not_sent': {
      const { reason } = result;
      const why =
        reason === 'busy'
          ? PLUG_TEXT.whyBusy
          : reason === 'off'
            ? PLUG_TEXT.whyOff
            : reason === 'model'
              ? PLUG_TEXT.whyModel
              : reason === 'state'
                ? PLUG_TEXT.whyState
                : failureText(reason, result.status);
      return withText(PLUG_TEXT.notSent, 'why', why);
    }
    case 'differs': {
      const text =
        result.answer === 'fail'
          ? PLUG_TEXT.differsFail
          : result.answer === 'succeed'
            ? PLUG_TEXT.differsSucceed
            : PLUG_TEXT.differsUnclear;
      return withText(
        text,
        'state',
        result.reading.on === true ? PLUG_TEXT.stateOn : PLUG_TEXT.stateOff
      );
    }
  }
}
