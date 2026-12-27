// What the P1 meter driver and device say to the user, in Dutch and
// English, for `this.homey.__()`. Kept apart so a test can check that both
// languages are there and that no text carries an address or serial.

export interface P1Text {
  en: string;
  nl: string;
}

export const P1_TEXT = {
  deviceName: { en: 'P1 meter', nl: 'P1-meter' },
  // 0.7.2: the button is that of the first screen (pair.p1meter.start.manual).
  noneFound: {
    en: 'No P1 meter found. Does your P1 meter have its own app for Homey? Then add it with that app. If not: go back to search again, or choose “Not found? Enter the IP address” there.',
    nl: 'Geen P1-meter gevonden. Heeft jouw P1-meter een eigen app voor Homey? Voeg hem dan met die app toe. Zo niet: ga terug om opnieuw te zoeken, of kies daar “Niet gevonden? Vul het IP-adres in”.',
  },
  invalidHost: {
    en: 'Enter a valid IP address, for example 192.168.1.20 (without http:// and without a port).',
    nl: 'Vul een geldig IP-adres in, bijvoorbeeld 192.168.1.20 (zonder http:// en zonder poort).',
  },
  invalidPort: {
    en: 'The port must be a whole number from 1 to 65535. It is usually 80.',
    nl: 'De poort moet een heel getal van 1 tot 65535 zijn. Meestal is het 80.',
  },
  unreachable: {
    en: 'Nothing answers at this address within 5 seconds. Check the IP address, that the meter is on, and that it is on the same network as Homey.',
    nl: 'Op dit adres antwoordt niets binnen 5 seconden. Controleer het IP-adres, of de meter aanstaat en of hij op hetzelfde netwerk zit als Homey.',
  },
  notAMeter: {
    en: 'Something answers at this address, but it is not a P1 meter with this web page. Look up the address of the P1 meter in your router.',
    nl: 'Op dit adres antwoordt wel iets, maar het is geen P1-meter met deze webpagina. Zoek het adres van de P1-meter op in je router.',
  },
  // Tags are written as Homey writes them (__name__, Athom docs,
  // ManagerI18n#__) and filled in by fillText; a {{name}} is not filled in
  // by Homey and would reach the user as typed.
  batteryAddress: {
    en: 'This address belongs to your home battery “__name__”. Enter the address of the P1 meter.',
    nl: 'Dit adres hoort bij je thuisaccu “__name__”. Vul het adres van de P1-meter in.',
  },
  duplicate: {
    en: 'This P1 meter has already been added as “__name__”.',
    nl: 'Deze P1-meter is al toegevoegd als “__name__”.',
  },
  unavailableUnreachable: {
    en: 'No data from the P1 meter: it does not answer. Check that it is on and that the IP address in the settings of this device is right.',
    nl: 'Geen gegevens van de P1-meter: hij antwoordt niet. Controleer of hij aanstaat en of het IP-adres bij de instellingen van dit apparaat klopt.',
  },
  unavailableInvalid: {
    en: 'No usable data from the P1 meter: it answers, but with values that do not add up. The app keeps trying.',
    nl: 'Geen bruikbare gegevens van de P1-meter: hij antwoordt wel, maar met waarden die niet kloppen. De app blijft het proberen.',
  },
  unavailableStill: {
    en: 'No new data from the P1 meter: its web page keeps giving the same old values. Check the cable between the smart meter and the P1 meter, or unplug the P1 meter for a moment.',
    nl: 'Geen nieuwe gegevens van de P1-meter: zijn webpagina geeft steeds dezelfde oude waarden. Controleer de kabel tussen de slimme meter en de P1-meter, of haal de P1-meter even van de stroom.',
  },
} satisfies Record<string, P1Text>;

export type P1TextKey = keyof typeof P1_TEXT;

/** The text for a failed probe of a typed or discovered address. */
export function probeFailureText(
  reason: 'unreachable' | 'not_a_meter'
): P1Text {
  return reason === 'unreachable' ? P1_TEXT.unreachable : P1_TEXT.notAMeter;
}

/** The text for a typed address that could not be read. */
export function addressInputText(reason: 'host' | 'port'): P1Text {
  return reason === 'host' ? P1_TEXT.invalidHost : P1_TEXT.invalidPort;
}

/** The unavailable message for why there is no reading. */
export function unavailableText(
  problem: 'unreachable' | 'invalid' | 'still'
): P1Text {
  if (problem === 'still') return P1_TEXT.unavailableStill;
  return problem === 'unreachable'
    ? P1_TEXT.unavailableUnreachable
    : P1_TEXT.unavailableInvalid;
}

/**
 * The text with its tags (__name__) filled in, in both languages, before it
 * goes to homey.__(): what the user reads then does not depend on how Homey
 * treats tags of a text given as an object. A tag without a value stays.
 */
export function fillText(
  message: P1Text,
  tokens: Record<string, string> = {}
): P1Text {
  const fill = (text: string): string =>
    text.replace(/__([A-Za-z]+)__/g, (whole, key: string) =>
      Object.prototype.hasOwnProperty.call(tokens, key)
        ? (tokens[key] as string)
        : whole
    );
  return { en: fill(message.en), nl: fill(message.nl) };
}
