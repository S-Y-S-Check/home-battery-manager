import { messageHead } from '../app-name';
import { SHARE_AT } from './gone-devices';
import { GROUP_KEY, readGroupSettings } from './group-guard';
import type { GridSeen } from './grid-moves';
import { MAINS_BEFORE_A, MAINS_KEY, readMains } from './mains';
import { pick, type TextLang } from './text-lang';
import { listText, wattText } from './words';

/**
 * 0.7.2: what the app has to know before Live can be switched on, next to the
 * tick for a battery it was not tested with (`battery-support.ts`). Without
 * these answers the app steers past its own checks, and says nothing:
 *
 *  - the group of the battery in the fuse box: never filled in counted as a
 *    group of its own. With a washing machine on it: 60 of 60 minutes 20.4 A
 *    over a 16 A breaker (replayed on the whole app), as the group of the owner
 *    went out on 13-12-2026. Shared without one device ticked is the same;
 *  - the connection of the house (`mains.ts`);
 *  - a grid meter that really measures (`grid-moves.ts`);
 *  - prices in euro: the thresholds of the plan are amounts in euro too;
 *  - a Homey that can run it: a Homey Pro of 2016 to 2019 (`platformVersion` 1
 *    in the SDK) is said to stop an app above some 80 MB, and this app uses
 *    more. Stopped, the battery goes on with its last order.
 *
 * Only for switching Live ON (`LiveGate`). Live that is on stays on: then each
 * of these is a line under "Moet ik iets doen?" and one message.
 *
 * Pure: no Homey, no clock, no I/O.
 */

export type NeedCode =
  'group' | 'group_plugs' | 'mains' | 'grid' | 'currency' | 'homey' | 'trial';

export interface LiveNeed {
  code: NeedCode;
  /** What is missing and why it matters, in Homey's language. */
  text: string;
  /** Only what is wrong, where it is not about steering (a grid meter). */
  what?: string;
  /** What the user can do about it; null: nothing. */
  todo: string | null;
  /** The sheet of Instellen where that is. */
  go: 'fuse' | 'sources' | 'backup' | null;
  /**
   * It may solve itself any moment (a meter that was only just chosen), or is
   * a fault that has a message of its own (one that gives nothing now): no
   * line and no message for who is in Live already.
   */
  soon?: true;
}

export interface NeedFacts {
  /** As stored: the group (`emsGroup`) and the connection (`emsMains`). */
  group: unknown;
  mains: unknown;
  grid: GridSeen;
  /** The money of the prices when it is not the euro (`price-money.ts`). */
  money: string | null;
  /** `homey.platformVersion`; absent on old versions, and then it is 1. */
  platform: number | null | undefined;
  /**
   * False: of the devices that were ticked for the group Homey shows the app
   * none any more (removed, or not shared). Absent: not known.
   */
  groupSeen?: boolean;
}

/** Was "own group" or "shared group" ever chosen? */
export const groupAnswered = (raw: unknown): boolean =>
  typeof raw === 'object' &&
  raw !== null &&
  typeof (raw as { shared?: unknown }).shared === 'boolean';

/**
 * Is an answer about the fuse box missing? By what is stored alone: also while
 * the app has only just started.
 */
export function fuseOpen(get: (key: string) => unknown): boolean {
  const raw = get(GROUP_KEY);
  const { shared, plugs } = readGroupSettings(raw);
  return (
    !groupAnswered(raw) ||
    (shared && plugs.length === 0) ||
    readMains(get(MAINS_KEY)) === null
  );
}

const SHEET = {
  fuse: { nl: 'Instellen, Meterkast', en: 'Set up, Fuse box' },
  sources: { nl: 'Instellen, Meters en zon', en: 'Set up, Meters and sun' },
} as const;

function gridNeed(seen: GridSeen, lang: TextLang): LiveNeed | null {
  if (seen.state === 'moves') return null;
  const sheet = SHEET.sources[lang];
  const choose = pick(
    lang,
    `Kies bij ${sheet} een meter die het hele huis meet, zoals een P1-meter.`,
    `At ${sheet} choose a meter that measures the whole house, such as a P1 meter.`
  );
  if (seen.state === 'none') {
    return {
      code: 'grid',
      text: pick(
        lang,
        'Er is geen netmeting gekozen. Zonder die meting ziet de app niet hoeveel stroom je huis vraagt, en laadt de accu door als het te veel wordt.',
        'No grid meter is chosen. Without it the app cannot see how much power your house takes, and the battery keeps charging when it gets too much.'
      ),
      todo: choose,
      go: 'sources',
    };
  }
  const blind = pick(
    lang,
    'Zonder echte meting ziet de app niet hoeveel stroom je huis vraagt, en laadt de accu door als het te veel wordt.',
    'Without a real reading the app cannot see how much power your house takes, and the battery keeps charging when it gets too much.'
  );
  if (seen.state === 'hidden') {
    return {
      code: 'grid',
      text: `${pick(
        lang,
        'De app mag je netmeter niet zien, want je deelt hem niet met deze app.',
        'Homey does not let the app see your grid meter, because you do not share it with this app.'
      )} ${blind}`,
      todo: pick(
        lang,
        `Deel hem in Homey, ${SHARE_AT.nl}. Of kies bij ${sheet} een andere die het hele huis meet, zoals een P1-meter.`,
        `Share it in Homey, ${SHARE_AT.en}. Or at ${sheet} choose another one that measures the whole house, such as a P1 meter.`
      ),
      go: 'sources',
      soon: true,
    };
  }
  if (seen.state === 'gone') {
    return {
      code: 'grid',
      text: `${pick(
        lang,
        'De netmeting werkt nu niet: er komt geen nieuwe waarde binnen.',
        'The grid meter is not working now: no new value is coming in.'
      )} ${blind}`,
      todo: pick(
        lang,
        `Kijk of die meter in Homey nog werkt, of kies bij ${sheet} een andere die het hele huis meet, zoals een P1-meter.`,
        `See whether that meter still works in Homey, or at ${sheet} choose another one that measures the whole house, such as a P1 meter.`
      ),
      go: 'sources',
      soon: true,
    };
  }
  const at = seen.w === null ? null : wattText(seen.w, lang);
  const still =
    at === null
      ? pick(
          lang,
          'De netmeting gaf nog geen waarde.',
          'The grid meter has not given a value yet.'
        )
      : seen.state === 'new'
        ? pick(
            lang,
            `De app zag de netmeting nog niet bewegen: hij staat op ${at}.`,
            `The app has not seen the grid meter move yet: it stands at ${at}.`
          )
        : pick(
            lang,
            `De netmeting staat al langer dan een uur stil op ${at}.`,
            `The grid meter has stood still at ${at} for over an hour.`
          );
  return {
    code: 'grid',
    text: `${still} ${blind}`,
    what: still,
    todo: `${pick(
      lang,
      'Zet een waterkoker aan en wacht twee minuten: beweegt de meter mee, dan is dit opgelost. Zo niet:',
      'Switch on a kettle and wait two minutes: if the meter moves too, this is solved. If not:'
    )} ${choose.charAt(0).toLowerCase()}${choose.slice(1)}`,
    go: 'sources',
    ...(seen.state === 'new' ? { soon: true as const } : {}),
  };
}

/** What is still open, in the order the user is asked. */
export function liveNeeds(f: NeedFacts, lang: TextLang): LiveNeed[] {
  const out: LiveNeed[] = [];
  // First what nobody can change: then the rest is not worth asking.
  if ((f.platform ?? 1) < 2) {
    out.push({
      code: 'homey',
      text: pick(
        lang,
        'Dit is een Homey Pro van 2016 tot 2019. Die heeft waarschijnlijk te weinig geheugen voor deze app. Stopt Homey de app, dan gaat de accu door met zijn laatste opdracht, ook met laden.',
        'This is a Homey Pro from 2016 to 2019. It probably has too little memory for this app. If Homey stops the app, the battery goes on with its last command, even charging.'
      ),
      todo: null,
      go: null,
    });
  }
  if (f.money !== null) {
    out.push({
      code: 'currency',
      text: pick(
        lang,
        `Homey geeft de stroomprijzen in ${f.money}. Deze app kent alleen euro’s, ook in de grenzen waarmee hij beslist. Zijn plan klopt dan niet.`,
        `Homey gives the power prices in ${f.money}. This app only works in euros, including the limits it decides by. So its plan is wrong.`
      ),
      todo: null,
      go: null,
    });
  }
  const fuse = pick(
    lang,
    `Kies het bij ${SHEET.fuse.nl}.`,
    `Choose it at ${SHEET.fuse.en}.`
  );
  const group = readGroupSettings(f.group);
  if (!groupAnswered(f.group)) {
    out.push({
      code: 'group',
      text: pick(
        lang,
        'De app weet nog niet of de accu een eigen groep in de meterkast heeft. Zit er ook een wasmachine op, dan kan die groep uitvallen als de accu laadt.',
        'The app does not know yet whether the battery has a circuit of its own in the fuse box. With a washing machine on it as well, that circuit can trip while the battery charges.'
      ),
      todo: fuse,
      go: 'fuse',
    });
  } else if (
    group.shared &&
    (group.plugs.length === 0 || f.groupSeen === false)
  ) {
    // Ticked once, and gone since: that has a message of its own.
    const gone = group.plugs.length > 0;
    out.push({
      code: 'group_plugs',
      ...(gone ? { soon: true as const } : {}),
      text: gone
        ? pick(
            lang,
            'De accu deelt zijn groep in de meterkast, maar de app ziet geen van de aangevinkte apparaten meer. Zo kan hij die groep niet bewaken.',
            'The battery shares its circuit in the fuse box, but the app no longer sees any of the ticked devices. It cannot guard that circuit this way.'
          )
        : pick(
            lang,
            'De accu deelt zijn groep in de meterkast, maar de app weet nog niet waarmee. Zo kan hij die groep niet bewaken.',
            'The battery shares its circuit in the fuse box, but the app does not know yet with what. It cannot guard that circuit this way.'
          ),
      todo: pick(
        lang,
        `Vink de apparaten van die groep aan bij ${SHEET.fuse.nl}. Alleen wat een slimme stekker meet, kan hij meetellen.`,
        `Tick the devices on that circuit at ${SHEET.fuse.en}. It can only count what a smart plug measures.`
      ),
      go: 'fuse',
    });
  }
  if (readMains(f.mains) === null) {
    out.push({
      code: 'mains',
      text: pick(
        lang,
        'De app weet nog niet welke hoofdaansluiting je huis heeft. Daarmee weet hij wanneer laden te veel wordt voor de hoofdzekering.',
        'The app does not know yet which main connection your house has. That tells it when charging gets too much for the main fuse.'
      ),
      todo: fuse,
      go: 'fuse',
    });
  }
  const grid = gridNeed(f.grid, lang);
  if (grid !== null) out.push(grid);
  return out;
}

/**
 * [S] A back-up was put back, and the app looks whether that goes well
 * (`lib/backup/side.ts`): `until` then, or null: it never came to a plan. Not
 * in `liveNeeds`: that list is also for who is in Live already.
 */
export const trialNeed = (until: string | null, lang: TextLang): LiveNeed => ({
  code: 'trial',
  text:
    until === null
      ? pick(
          lang,
          'De app krijgt met je teruggezette back-up geen plan gemaakt. Ga eerst terug naar hoe het was: Instellen, Back-up.',
          'The app cannot make a plan with your restored backup. First go back to how it was: Set up, Backup.'
        )
      : pick(
          lang,
          `De app kijkt nog tot ${until} of alles goed gaat na het terugzetten van je back-up. Daarna kan Live aan.`,
          `The app is checking until ${until} whether all goes well after restoring your backup. Then you can switch Live on.`
        ),
  todo: null,
  // The ten minutes pass by themselves; without a plan he goes back there.
  go: until === null ? 'backup' : null,
  soon: true,
});

/** The same in a few words, for one sentence with all of them. */
function shortOf(code: NeedCode, lang: TextLang): string {
  const say = (nl: string, en: string): string => pick(lang, nl, en);
  switch (code) {
    case 'group':
      return say(
        'of de accu een eigen groep in de meterkast heeft',
        'whether the battery has a circuit of its own in the fuse box'
      );
    case 'group_plugs':
      return say(
        'welke apparaten op de groep van de accu zitten',
        'which devices are on the battery’s circuit'
      );
    case 'mains':
      return say(
        'welke hoofdaansluiting je huis heeft',
        'which main connection your house has'
      );
    case 'grid':
      return say(
        'hoeveel stroom je huis van het net vraagt',
        'how much power your house takes from the grid'
      );
    default:
      return '';
  }
}

const ANSWERED_THERE: ReadonlySet<NeedCode> = new Set<NeedCode>([
  'group',
  'mains',
]);

/** Live asked for while something is open: for the timeline and the flow. */
export function needsRefusalText(
  needs: readonly LiveNeed[],
  lang: TextLang
): string {
  const head = `${messageHead(null, lang)}${pick(
    lang,
    'Live staat nog niet aan',
    'Live is not on yet'
  )}`;
  const works = pick(
    lang,
    'Uit en Schaduw werken gewoon.',
    'Off and Shadow work as usual.',
    'Uit en Schaduw werken gewoon. ⚠️',
    'Off and Shadow work as usual. ⚠️'
  );
  const never = needs.find(n => n.go === null);
  if (never !== undefined) return `${head}. ${never.text} ${works}`;
  if (needs.length === 1 && !ANSWERED_THERE.has(needs[0]!.code)) {
    const [one] = needs;
    return `${head}. ${one!.text} ${one!.todo ?? ''} ${works}`;
  }
  const what = listText(
    needs.map(n => shortOf(n.code, lang)),
    lang
  );
  return `${head}. ${pick(
    lang,
    `De app weet nog niet ${what}. Zet Live één keer aan in de app (tab Sturing): daar vraagt hij het, en lees je waarom.`,
    `The app does not know yet ${what}. Switch Live on once in the app (Steering tab): there it asks for it, and you can read why.`,
    `De app wil eerst weten ${what}. Zet Live één keer aan in de app (tab Sturing): daar vraagt hij het, en lees je waarom.`,
    `The app first wants to know ${what}. Switch Live on once in the app (Steering tab): there it asks for it, and you can read why.`
  )} ${works}`;
}

/** Once, for who was on Live already when the app began to ask for this. */
export function needsToldText(
  needs: readonly LiveNeed[],
  lang: TextLang
): string {
  const stays = pick(
    lang,
    'Live blijft gewoon aan.',
    'Live simply stays on.',
    'Live blijft gewoon aan. 👍',
    'Live simply stays on. 👍'
  );
  const lines = needs.map(n =>
    n.code === 'mains'
      ? pick(
          lang,
          `Welke hoofdaansluiting heeft je huis? Kies hem bij ${SHEET.fuse.nl}. Tot dan rekent de app met 1 x ${MAINS_BEFORE_A} A, zoals hij al deed.`,
          `Which main connection does your house have? Choose it at ${SHEET.fuse.en}. Until then the app assumes 1 x ${MAINS_BEFORE_A} A, as it did.`
        )
      : `${n.text}${n.todo === null ? '' : ` ${n.todo}`}`
  );
  return `${messageHead(null, lang)}${lines.join(' ')} ${stays}`;
}
