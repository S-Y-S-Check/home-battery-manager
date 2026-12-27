import { messageHead } from '../app-name';
import { decimalText, intText } from './amount';
import { pick, type TextLang } from './text-lang';
import { listText } from './words';
import { usualWords, type Tell } from './wording';

/**
 * 0.6.10: what the guard of the group of the battery says (`group-guard.ts`):
 * plain and playful, Dutch and English. Pure.
 */

/** "2.450 W"; in English "2,450 W". */
export const wText = (w: number, lang: TextLang): string =>
  `${intText(w, lang)} W`;

/** From this many watts a device, or the battery, is named as the cause. */
export const NAMED_W = 300;

export interface NamedW {
  name: string;
  w: number;
}

export interface OverFacts {
  hm: string;
  /** What the plugs measure together (A). */
  amps: number;
  /** The same with what the silent plugs drew last (A). */
  withSilentA?: number;
  limitA: number;
  batteryW: number;
  /** What runs on the group, the biggest first. */
  devices: readonly NamedW[];
  /** No reading now; what they drew last. */
  silent: readonly NamedW[];
}

const big = (f: OverFacts): string[] =>
  f.devices.filter(d => d.w >= NAMED_W).map(d => d.name);

/** "de accu en Waterkoker"; without the battery when it hardly counts. */
function cause(f: OverFacts, lang: TextLang): string {
  const names = big(f);
  const battery =
    names.length === 0 || f.batteryW >= NAMED_W
      ? [pick(lang, 'de accu', 'the battery')]
      : [];
  return listText([...battery, ...names], lang);
}

/** " Van Wasdroger is er nu geen meting (laatst 2 100 W)."; else nothing. */
function silentText(f: OverFacts, lang: TextLang): string {
  if (f.silent.length === 0) return '';
  if (f.silent.length === 1) {
    const { name, w } = f.silent[0]!;
    return pick(
      lang,
      ` Van ${name} is er nu geen meting (laatst ${wText(w, lang)}).`,
      ` There is no reading from ${name} now (last ${wText(w, lang)}).`
    );
  }
  const list = listText(
    f.silent.map(
      s => `${s.name} (${pick(lang, 'laatst', 'last')} ${wText(s.w, lang)})`
    ),
    lang
  );
  return pick(
    lang,
    ` Van ${list} is er nu geen meting.`,
    ` There is no reading from ${list} now.`
  );
}

/**
 * "16,4 A (grens 16 A)". What is measured can be under the limit when a plug
 * is silent: then "± 19,6 A", with what that one drew last.
 */
const draws = (f: OverFacts, lang: TextLang): string =>
  `${f.amps <= f.limitA && f.withSilentA !== undefined && f.withSilentA > f.amps ? `± ${decimalText(f.withSilentA, 1, lang)}` : decimalText(f.amps, 1, lang)} A (${pick(lang, 'grens', 'limit')} ${f.limitA} A)`;

/** The battery charges less, or not at all (`capW` 0). */
export function capText(
  f: OverFacts,
  capW: number,
  lang: TextLang,
  tell: Tell = usualWords
): string {
  const a = draws(f, lang);
  const by = cause(f, lang);
  const gap = silentText(f, lang);
  const w = wText(capW, lang);
  const stop = capW <= 0;
  const usual = pick(
    lang,
    `De accu ${stop ? 'stopt met laden' : `laadt nu met hooguit ${w}`}, want de groep van de accu in de meterkast trekt ${a}. Dat komt vooral door ${by}.${gap} De apparaten gaan gewoon door.`,
    `The battery ${stop ? 'stops charging' : `now charges at no more than ${w}`}, because the battery’s circuit in the fuse box draws ${a}. That is mainly ${by}.${gap} The appliances simply carry on.`,
    `Even te veel op één groep: ${a}, vooral door ${by}.${gap} De accu maakt plaats en ${stop ? 'stopt met laden' : `laadt nu met hooguit ${w}`}; de apparaten gaan gewoon door. ⚠️`,
    `A bit too much on one circuit: ${a}, mainly ${by}.${gap} The battery makes room and ${stop ? 'stops charging' : `now charges at no more than ${w}`}; the appliances simply carry on. ⚠️`
  );
  return `${messageHead(f.hm, lang)}${tell(stop ? 'group.stop' : 'group.cap', lang, usual, { a, by, gap, w })}`;
}

/** Instead of `capText` when the battery did not take the ceiling. */
export function capRefusedText(
  f: OverFacts,
  capW: number,
  lang: TextLang
): string {
  const head = messageHead(f.hm, lang);
  const a = draws(f, lang);
  const by = cause(f, lang);
  const gap = silentText(f, lang);
  const w = wText(capW, lang);
  const stop = capW <= 0;
  return pick(
    lang,
    `${head}De groep van de accu in de meterkast trekt ${a}. Dat komt vooral door ${by}.${gap} De app vroeg de accu om ${stop ? 'te stoppen met laden' : `met hooguit ${w} te laden`}, maar dat lukte niet. De app probeert het elke minuut opnieuw; kijk ook in de app van de fabrikant.`,
    `${head}The battery’s circuit in the fuse box draws ${a}. That is mainly ${by}.${gap} The app asked the battery to ${stop ? 'stop charging' : `charge at no more than ${w}`}, but that failed. The app tries again every minute; also check the manufacturer’s app.`,
    `${head}Even te veel op één groep: ${a}, vooral door ${by}.${gap} De accu moet ${stop ? 'stoppen met laden' : `terug naar hooguit ${w}`}, maar laat zich nog niet afremmen. De app houdt vol en probeert het elke minuut opnieuw; kijk ook even in de app van de fabrikant. ⚠️`,
    `${head}A bit too much on one circuit: ${a}, mainly ${by}.${gap} The battery should ${stop ? 'stop charging' : `slow down to ${w} at most`}, but will not hit the brakes yet. The app does not give up and tries again every minute; have a look in the manufacturer’s app too. ⚠️`
  );
}

/** The battery charges on above what the app asked for. */
export function notFollowingText(
  f: OverFacts,
  capW: number,
  lang: TextLang
): string {
  const head = messageHead(f.hm, lang);
  const a = draws(f, lang);
  const by = cause(f, lang);
  const gap = silentText(f, lang);
  const nl = `de accu laadt door, terwijl de app ${capW > 0 ? `om hooguit ${wText(capW, lang)} vroeg` : 'vroeg om te stoppen'}. Zijn groep in de meterkast trekt ${a}, vooral door ${by}.${gap}`;
  const en = `the battery keeps charging, while the app asked it ${capW > 0 ? `for no more than ${wText(capW, lang)}` : 'to stop'}. Its circuit in the fuse box draws ${a}, mainly ${by}.${gap}`;
  return pick(
    lang,
    `${head}Let op: ${nl} De app vraagt het steeds opnieuw. Kijk ook in de app van de fabrikant.`,
    `${head}Please note: ${en} The app keeps asking. Also check the manufacturer’s app.`,
    `${head}Let op: ${nl} De app blijft het netjes vragen; kijk jij ook even in de app van de fabrikant? ⚠️`,
    `${head}Heads up: ${en} The app keeps asking politely; could you have a look in the manufacturer’s app too? ⚠️`
  );
}

/**
 * Over the limit and the app does nothing. `why`: 'self' = on
 * self-consumption the battery runs itself; else the words of the reason
 * (`interlock`), or null when acting is simply not switched on.
 */
export function overText(
  f: OverFacts,
  why: { self: true } | string | null,
  lang: TextLang
): string {
  const head = messageHead(f.hm, lang);
  const a = draws(f, lang);
  const gap = silentText(f, lang);
  const wait =
    big(f)[0] ?? pick(lang, 'een zwaar apparaat', 'a heavy appliance');
  const nl = `Let op: de groep van de accu in de meterkast trekt ${a} en kan uitvallen als dit lang duurt.${gap}`;
  const en = `the battery’s circuit in the fuse box draws ${a} and can trip if this goes on for long.${gap}`;
  const no =
    why === null || why === ''
      ? ''
      : typeof why === 'string'
        ? ` ${pick(
            lang,
            'De app grijpt niet in',
            'The app does not step in',
            'De app kan nu niet helpen',
            'The app cannot help now'
          )}: ${why}.`
        : ` ${pick(
            lang,
            'De app grijpt niet in, want de accu staat op zelfconsumptie.',
            'The app does not step in: on self-consumption the battery runs itself.',
            'De app grijpt niet in: bij zelfconsumptie is de accu eigen baas.',
            'The app does not step in: on self-consumption the battery is its own boss.'
          )}`;
  return pick(
    lang,
    `${head}${nl} Laad met minder vermogen of wacht even met ${wait}.${no}`,
    `${head}Please note: ${en} Charge at a lower power or hold off on using ${wait} for a while.${no}`,
    `${head}${nl} Gun de groep wat rust: laad met minder vermogen of laat ${wait} even wachten.${no} ⚠️`,
    `${head}Heads up: ${en} Give the circuit a break: charge at a lower power or let ${wait} wait a while.${no} ⚠️`
  );
}

/** The group seems to have gone out: most of its plugs measure nothing. */
export function groupOutText(
  hm: string,
  names: readonly string[],
  atHm: string,
  lang: TextLang
): string {
  const head = messageHead(hm, lang);
  const more = names.length - 5;
  const list = listText(
    more > 0
      ? [...names.slice(0, 5), pick(lang, `nog ${more} andere`, `${more} more`)]
      : names,
    lang
  );
  return pick(
    lang,
    `${head}De groep van de accu lijkt om ${atHm} uitgevallen: ${list} meten niets meer. Zet eerst zware apparaten uit en zet dan de groep in de meterkast weer aan.`,
    `${head}The battery’s circuit seems to have tripped at ${atHm}: ${list} no longer measure anything. First switch off heavy appliances, then switch the circuit in the fuse box back on.`,
    `${head}De groep van de accu lijkt om ${atHm} uitgevallen: van ${list} komt geen meting meer. Rustig aan: zet eerst zware apparaten uit en zet dan de groep in de meterkast weer aan. ⚠️`,
    `${head}The battery’s circuit seems to have tripped at ${atHm}: there are no more readings from ${list}. Take it easy: first switch off heavy appliances, then switch the circuit in the fuse box back on. ⚠️`
  );
}

/** "12 minuten", "1 u 12 min". */
function offText(ms: number, lang: TextLang): string {
  const min = Math.max(1, Math.round(ms / 60_000));
  const h = Math.floor(min / 60);
  if (h > 0) return `${h} ${pick(lang, 'u', 'h')} ${min % 60} min`;
  return min === 1
    ? pick(lang, '1 minuut', '1 minute')
    : `${min} ${pick(lang, 'minuten', 'minutes')}`;
}

export function groupOnText(hm: string, offMs: number, lang: TextLang): string {
  const head = messageHead(hm, lang);
  const t = offText(offMs, lang);
  return pick(
    lang,
    `${head}De groep van de accu is weer aan; hij was ${t} uit.`,
    `${head}The battery’s circuit is on again; it was off for ${t}.`,
    `${head}Er zit weer leven in de meterkast: de groep van de accu is na ${t} weer aan. ✅`,
    `${head}There is life in the fuse box again: the battery’s circuit is back on after ${t}. ✅`
  );
}
