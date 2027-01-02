import { messageHead } from '../app-name';
import { FAST_W, type ExecWhy } from './exec';
import { decimalText } from './amount';
import { wText } from './group-guard';
import { chargePowerShort, switchedShort } from './live-short';
import {
  isNoPlan,
  isSilent,
  isSlowCharge,
  liveWhy,
  plainGuardIn,
} from './live-text';
import { NOT_CONNECTED, standOf, standText, type SelfMode } from './steer';
import { pick, textTone, type TextLang } from './text-lang';
import { usualWords, type Tell } from './wording';

/**
 * 0.6.10: the messages of Live (`live.ts`), each a sentence for people, in
 * two languages and two tones; the short tone has its own words for a switch
 * and another power (`live-short.ts`). The parts that also stand on the page by
 * themselves (why the app switched, what the guard saw) are in
 * `live-text.ts`. Words only: nothing here steers, and nothing reads them.
 *
 * 0.6.11: `tell` gives the same part in other words the next time
 * (`wording.ts`). It counts what it gives, so only the parts that are said
 * are made.
 *
 * Pure: no Homey, no state, no clock.
 */

/** What the battery was told: the mode and the setpoint (W). */
export interface Stand {
  mode: string;
  sp: number;
}

const watts = (sp: number, lang: TextLang): string => wText(Math.abs(sp), lang);

/** "de verkoop …" as a sentence: "De verkoop …." */
const sentence = (s: string): string =>
  `${s.charAt(0).toUpperCase()}${s.slice(1)}.`;

/** `parts` as one text; the empty ones left out. */
const text = (...parts: string[]): string =>
  parts.filter(p => p !== '').join(' ');

/** Reasons that say themselves that the battery runs itself now. */
const RUNS_ITSELF: ReadonlySet<ExecWhy> = new Set<ExecWhy>([
  'S',
  'D',
  'F',
  'X',
]);

/**
 * The reason: a changed plan behind the first sentence (`comma`), every other
 * one as the next sentence.
 */
function reasonOf(
  why: ExecWhy,
  lang: TextLang,
  tell: Tell
): { comma: string; own: string } {
  if (isSilent(why)) return { comma: '', own: '' };
  const words = tell(`why.${why}`, lang, liveWhy(why, lang));
  return why === 'V'
    ? { comma: `, ${words}`, own: '' }
    : { comma: '', own: sentence(words) };
}

/** Live switched the battery from one stand to another. */
export function switchedText(
  hm: string,
  now: Stand,
  before: Stand,
  why: ExecWhy,
  lang: TextLang,
  tell: Tell = usualWords,
  /** M194: until when, in the short tone only. */
  until: string | null = null
): string {
  if (textTone() === 'short') return switchedShort(hm, now, why, lang, until);
  const said: Switched = {
    to: standOf(now.mode, now.sp),
    from: standOf(before.mode, before.sp),
    w: watts(now.sp, lang),
    old: watts(before.sp, lang),
    why,
    r: reasonOf(why, lang, tell),
    lang,
    tell,
  };
  return `${messageHead(hm, lang)}${
    textTone() === 'fun' ? `${switchedFun(said)} 🔋` : switchedPlain(said)
  }`;
}

/** One switch, with what each of its sentences needs. */
interface Switched {
  to: ReturnType<typeof standOf>;
  from: ReturnType<typeof standOf>;
  /** The power now and before ("800 W"). */
  w: string;
  old: string;
  why: ExecWhy;
  r: { comma: string; own: string };
  lang: TextLang;
  tell: Tell;
}

/** What it did before, as the last sentence of the plain message. */
function wasPlain(s: Switched): string {
  const { lang, old, tell } = s;
  // Behind "the house takes …" the word "it" would be the house.
  const who = s.to === 'H' ? 'the battery' : 'it';
  const en = (t: string): string =>
    lang === 'en' ? t.replace(/\bit\b/, who) : t;
  switch (s.from) {
    case 'L':
      return tell(
        'live.was_charge',
        lang,
        pick(
          lang,
          `Het laden uit het net (${old}) is gestopt.`,
          `Charging from the grid (${old}) has stopped.`
        ),
        { old }
      );
    case 'D':
      return en(
        tell(
          'live.was_self',
          lang,
          pick(
            lang,
            'Daarvoor hielp hij het huis (NOM).',
            'Before that it was keeping the meter near zero.'
          )
        )
      );
    case 'H':
      return tell(
        'live.was_hold',
        lang,
        pick(
          lang,
          'Daarvoor bewaarde hij zijn lading.',
          'Before that it was holding its charge.'
        )
      );
    case 'N':
      return en(
        tell(
          'live.was_supply',
          lang,
          pick(
            lang,
            `Daarvoor leverde hij ${old}.`,
            `Before that it was supplying ${old}.`
          ),
          { old }
        )
      );
    default:
      return '';
  }
}

function switchedPlain(s: Switched): string {
  const { lang, w, r, tell } = s;
  const v = { w, why: r.comma };
  switch (s.to) {
    case 'L':
      return text(
        tell(
          'live.charge',
          lang,
          pick(
            lang,
            `De accu laadt nu met ${w} uit het net${r.comma}.`,
            `The battery is now charging from the grid at ${w}${r.comma}.`
          ),
          v
        ),
        r.own,
        wasPlain(s)
      );
    case 'D':
      return text(
        tell(
          'live.self',
          lang,
          pick(
            lang,
            `De accu helpt nu het huis (NOM)${r.comma}.`,
            `The battery now keeps the meter near zero${r.comma}.`
          ),
          v
        ),
        r.own,
        wasPlain(s)
      );
    case 'H': {
      const does = tell(
        'live.hold',
        lang,
        pick(
          lang,
          `De accu bewaart nu zijn lading${r.comma}.`,
          `The battery is now holding its charge${r.comma}.`
        ),
        v
      );
      return text(
        does,
        r.own === '' ? houseNow(lang, tell) : '',
        r.own,
        wasPlain(s)
      );
    }
    case 'N':
      return text(
        tell(
          'live.supply',
          lang,
          pick(
            lang,
            `De accu levert nu ${w}${r.comma}.`,
            `The battery is now supplying ${w}${r.comma}.`
          ),
          v
        ),
        r.own,
        wasPlain(s)
      );
    default:
      return text(
        pick(
          lang,
          'De stand van de accu is nu niet bekend.',
          'What the battery does now is not known.'
        ),
        r.own,
        wasPlain(s)
      );
  }
}

/** Where the house gets its power while the battery holds. */
const houseNow = (lang: TextLang, tell: Tell): string =>
  tell(
    'live.house',
    lang,
    pick(
      lang,
      'Het huis neemt zolang stroom uit het net.',
      'Meanwhile the house takes power from the grid.'
    )
  );

/** The charging that ended, as the first sentence of the playful message. */
const doneCharging = (s: Switched): string =>
  s.tell(
    'live.was_charge',
    s.lang,
    pick(
      s.lang,
      `Klaar met tanken (${s.old} uit het net).`,
      `Done filling up (${s.old} from the grid).`
    ),
    { old: s.old }
  );

function switchedFun(s: Switched): string {
  const { lang, w, old, r, tell } = s;
  const v = { w, old, why: r.comma };
  switch (s.to) {
    case 'L': {
      const does = tell(
        'live.charge',
        lang,
        pick(
          lang,
          `Tanken maar! De accu laadt nu met ${w} uit het net${r.comma}.`,
          `Fill ’er up! The battery is now charging from the grid at ${w}${r.comma}.`
        ),
        v
      );
      const was =
        s.from === 'D'
          ? tell(
              'live.was_self',
              lang,
              pick(
                lang,
                'Tot nu toe sprong hij in huis bij waar nodig.',
                'Until now it was helping out around the house.'
              )
            )
          : s.from === 'H'
            ? tell(
                'live.was_hold',
                lang,
                pick(
                  lang,
                  'Tot nu toe zat hij keurig op z’n lading te passen.',
                  'Until now it was sitting neatly on its charge.'
                )
              )
            : s.from === 'N'
              ? tell(
                  'live.was_supply',
                  lang,
                  pick(
                    lang,
                    `Net leverde hij nog ${old}, dus dat heeft hij wel verdiend.`,
                    `A moment ago it was still supplying ${old}, so it has earned this.`
                  ),
                  v
                )
              : '';
      return text(does, r.own, was);
    }
    case 'D': {
      if (s.from === 'L' && RUNS_ITSELF.has(s.why)) {
        return text(
          tell(
            'live.pause_charge',
            lang,
            pick(
              lang,
              `Even stoppen met tanken (${old} uit het net).`,
              `A short break from filling up (${old} from the grid).`
            ),
            v
          ),
          r.own
        );
      }
      const helps = pick(
        lang,
        `springt nu weer bij waar nodig om een recht lijntje rond de 0 W te houden${r.comma}.`,
        `helping out wherever needed and keeping the meter near zero${r.comma}.`
      );
      if (s.from === 'H') {
        return text(
          tell(
            'live.self_after_hold',
            lang,
            pick(
              lang,
              `Genoeg gespaard: de accu ${helps}`,
              `Enough saving for now: the battery is back to ${helps}`
            ),
            v
          ),
          r.own
        );
      }
      const first =
        s.from === 'L'
          ? doneCharging(s)
          : s.from === 'N'
            ? tell(
                'live.done_supply',
                lang,
                pick(
                  lang,
                  `De ${old} op bestelling zit erop.`,
                  `That was ${old}, made to order.`
                ),
                v
              )
            : '';
      const does = tell(
        'live.self',
        lang,
        pick(lang, `De accu ${helps}`, `The battery is back to ${helps}`),
        v
      );
      // What it did before is not known: nothing it does "again".
      return text(
        first,
        s.from === 'U'
          ? does.replace(/ (?:weer|back to|again)\b/, m =>
              m === ' back to' ? ' now' : ''
            )
          : does,
        r.own
      );
    }
    case 'H': {
      if (r.own !== '') {
        const done = s.from === 'L' ? doneCharging(s) : '';
        const does = tell(
          'live.hold_short',
          lang,
          // "Weer": only after a sale, for which it had left its charge.
          s.from === 'N'
            ? pick(
                lang,
                'De accu gaat weer op z’n lading zitten.',
                'The battery is settling down on its charge again.'
              )
            : pick(
                lang,
                'De accu gaat op z’n lading zitten.',
                'The battery is settling down on its charge.'
              )
        );
        const was =
          s.from === 'N'
            ? tell(
                'live.was_supply',
                lang,
                pick(
                  lang,
                  `Tot nu toe leverde hij ${old}.`,
                  `Until now it was supplying ${old}.`
                ),
                v
              )
            : s.from === 'D'
              ? tell(
                  'live.was_self',
                  lang,
                  pick(
                    lang,
                    'Tot nu toe sprong hij bij waar nodig.',
                    'Until now it was helping out wherever needed.'
                  )
                )
              : '';
        return text(done, does, r.own, was);
      }
      if (s.from === 'N') {
        return text(
          tell(
            'live.hold_after_sale',
            lang,
            pick(
              lang,
              `Genoeg uitgedeeld (${old}): de accu gaat lekker op z’n lading zitten en bewaart de rest voor later${r.comma}.`,
              `Enough handed out (${old}): the battery is settling down and holding the rest for later${r.comma}.`
            ),
            v
          ),
          houseNow(lang, tell)
        );
      }
      return text(
        s.from === 'L' ? doneCharging(s) : '',
        tell(
          'live.hold',
          lang,
          pick(
            lang,
            `De accu gaat lekker op z’n lading zitten en bewaart hem voor later${r.comma}.`,
            `The battery is settling down on its charge and holding it for later${r.comma}.`
          ),
          v
        ),
        s.from === 'D'
          ? tell(
              'live.house_was_self',
              lang,
              pick(
                lang,
                'Het huis neemt zolang stroom uit het net; tot nu toe sprong de accu bij waar nodig.',
                'Meanwhile the house takes power from the grid; until now the battery was helping out wherever needed.'
              )
            )
          : houseNow(lang, tell)
      );
    }
    case 'N': {
      if (s.from === 'L') {
        return text(
          tell(
            'live.supply_after_charge',
            lang,
            pick(
              lang,
              `Aan de bak! Het tanken (${old} uit het net) zit erop en de accu levert nu ${w}${r.comma}.`,
              `Time to earn its keep! Filling up (${old} from the grid) is done and the battery is now supplying ${w}${r.comma}.`
            ),
            v
          ),
          r.own
        );
      }
      const steady =
        s.from === 'D' ? pick(lang, `een vaste ${w}`, `a steady ${w}`) : w;
      return text(
        tell(
          'live.supply',
          lang,
          pick(
            lang,
            `Aan de bak! De accu levert nu ${steady}${r.comma}.`,
            `Time to earn its keep! The battery is now supplying ${steady}${r.comma}.`
          ),
          { ...v, w: steady }
        ),
        r.own,
        s.from === 'H'
          ? tell(
              'live.was_hold',
              lang,
              pick(
                lang,
                'Daar heeft hij z’n lading netjes voor bewaard.',
                'This is what it was holding its charge for.'
              )
            )
          : s.from === 'D'
            ? tell(
                'live.was_self',
                lang,
                pick(
                  lang,
                  'Tot nu toe sprong hij alleen bij waar nodig.',
                  'Until now it only helped out where needed.'
                )
              )
            : ''
      );
    }
    default:
      return text(
        pick(
          lang,
          'Wat de accu nu doet, is even een raadsel.',
          'What the battery does now is a bit of a mystery.'
        ),
        r.own,
        wasPlain(s)
      );
  }
}

/**
 * Why it may not charge faster still. "The battery charges less" (`liveWhy`)
 * next to "charges faster" would contradict itself: the plan asked for more
 * than now, and a limit holds back a part of it.
 */
function heldBack(why: ExecWhy, lang: TextLang, tell: Tell): string | null {
  if (why === 'K') {
    return tell(
      'held.K',
      lang,
      pick(
        lang,
        'Meer kan nu niet: de groep van de accu in de meterkast zit aan zijn grens.',
        'No more for now: the battery’s circuit in the fuse box is at its limit.',
        'Meer zit er nu niet in: de groep van de accu in de meterkast zit aan z’n grens.',
        'That is all for now: the battery’s circuit in the fuse box is at its limit.'
      )
    );
  }
  if (why === 'P') {
    return tell(
      'held.P',
      lang,
      pick(
        lang,
        'Meer kan nu niet, want anders haalt je huis meer uit het net dan de grens die jij hebt ingesteld (Pieken afvlakken).',
        'More is not possible now, or your house would take more from the grid than the limit you set (Peak shaving).',
        'Meer zit er nu niet in, zodat je huis onder jouw eigen grens blijft (Pieken afvlakken).',
        'That is all it gets for now, so your house stays under your own limit (Peak shaving).'
      )
    );
  }
  if (why === 'O') {
    return tell(
      'held.O',
      lang,
      pick(
        lang,
        'Meer kan nu niet, om de hoofdzekering te sparen.',
        'More is not possible now, to spare the main fuse.',
        'Meer zit er nu niet in, zodat de hoofdzekering het uithoudt.',
        'That is all it gets for now, so the main fuse can cope.'
      )
    );
  }
  return null;
}

/** Live goes on charging, with another power (W). */
export function chargePowerText(
  hm: string,
  w: number,
  wasW: number,
  why: ExecWhy,
  lang: TextLang,
  tell: Tell = usualWords,
  /** M194: until when, in the short tone only. */
  until: string | null = null
): string {
  if (textTone() === 'short')
    return chargePowerShort(hm, w, wasW, why, lang, until);
  const up = w > wasW;
  const held = up ? heldBack(why, lang, tell) : null;
  const r =
    held === null ? reasonOf(why, lang, tell) : { comma: '', own: held };
  const a = watts(w, lang);
  const b = watts(wasW, lang);
  const does = tell(
    up ? 'live.faster' : 'live.slower',
    lang,
    pick(
      lang,
      `De accu laadt nu ${up ? 'sneller' : 'langzamer'}: met ${a} uit het net in plaats van ${b}${r.comma}.`,
      `The battery is now charging ${up ? 'faster' : 'more slowly'}: ${a} from the grid instead of ${b}${r.comma}.`,
      `Een tandje ${up ? 'erbij' : 'terug'}: de accu laadt nu met ${a} uit het net in plaats van ${b}${r.comma}.`,
      `${up ? 'Up' : 'Down'} a gear: the battery is now charging from the grid at ${a} instead of ${b}${r.comma}.`
    ),
    { w: a, old: b, why: r.comma }
  );
  return `${messageHead(hm, lang)}${text(does, r.own, pick(lang, '', '', '🔋', '🔋'))}`;
}

/** The battery did not take the new stand; `error`: what it said, if any. */
export function switchFailedText(
  hm: string,
  s: Stand,
  error: string | null,
  lang: TextLang,
  tell: Tell = usualWords
): string {
  const to = standText(s.mode, s.sp, lang);
  const said = error === null ? '' : error.replace(/\.$/, '');
  const usual = pick(
    lang,
    `Omschakelen naar ${to} lukte niet${error === null ? ': de accu bevestigt het niet' : ` (melding: ${said})`}. De app probeert het elke 5 minuten opnieuw.`,
    `Switching to ${to} failed${error === null ? ': the battery does not confirm it' : ` (message: ${said})`}. The app tries again every 5 minutes.`,
    `Omschakelen naar ${to} lukte niet${error === null ? ': de accu geeft geen kik' : `. De accu had er dit over te zeggen: ${said}`}. De app houdt vol en vraagt het elke 5 minuten opnieuw. ⚠️`,
    `Switching to ${to} failed${error === null ? ': not a sound from the battery' : `. This is what the battery had to say about it: ${said}`}. The app does not give up and asks again every 5 minutes. ⚠️`
  );
  return `${messageHead(hm, lang)}${
    error === null ? tell('switch_failed', lang, usual, { to }) : usual
  }`;
}

/**
 * How the hand-back to self-consumption went. `away`: the battery cannot be
 * reached now, it is done later; `failed`: it did not confirm, it is asked
 * again; `given`: it did not confirm, and another steering has it now.
 */
export type HandedBack = 'ok' | 'away' | 'failed' | 'given';

/** What is said when Live ends: `was` = it was steering until now. */
export type EndText = (back: HandedBack, was: boolean) => string;

/** The message when Live is refused (`interlock`), in Homey's language. */
export const liveStoppedText =
  (why: string, lang: TextLang = 'nl'): EndText =>
  (back, was) => {
    const head = messageHead(null, lang);
    if (back === 'given') {
      return `${head}${pick(
        lang,
        'Live is gestopt, want de andere sturing staat aan (Instellen, Meters en zon). De accu terugzetten op zelfconsumptie lukte niet; kijk in de app van de fabrikant.',
        'Live has stopped, because the other control system is on (Set up, Meters and sun). Setting the battery back to self-consumption failed; check the manufacturer’s app.',
        'Live is gestopt, want de andere sturing staat aan (Instellen, Meters en zon) en er kan er maar één aan het stuur. De accu wilde ook niet terug naar zelfconsumptie; kijk even in de app van de fabrikant. ⚠️',
        'Live has stopped, because the other control system is on (Set up, Meters and sun) and only one can sit at the wheel. The battery would not go back to self-consumption either; have a look in the manufacturer’s app. ⚠️'
      )}`;
    }
    const start = `${head}${pick(
      lang,
      was ? 'Live is gestopt' : 'Live kan nu niet aan',
      was ? 'Live has stopped' : 'Live cannot be switched on now'
    )}: ${why}`;
    if (back === 'failed') {
      return `${start}. ${pick(
        lang,
        'De accu terugzetten op zelfconsumptie lukte niet. De app probeert het elke 5 minuten opnieuw; kijk ook in de app van de fabrikant.',
        'Setting the battery back to self-consumption failed. The app tries again every 5 minutes; also check the manufacturer’s app.',
        'De accu wilde ook niet terug naar zelfconsumptie. De app probeert het elke 5 minuten opnieuw; kijk ook even in de app van de fabrikant. ⚠️',
        'The battery would not go back to self-consumption either. The app tries again every 5 minutes; have a look in the manufacturer’s app too. ⚠️'
      )}`;
    }
    if (back === 'away') {
      return `${start}. ${pick(
        lang,
        'Zodra de accu weer bereikbaar is, zet de app hem op zelfconsumptie.',
        'As soon as it can be reached again, the app sets it to self-consumption.',
        'Zodra hij weer opduikt, zet de app hem op zelfconsumptie. ⚠️',
        'As soon as it turns up again, the app sets it to self-consumption. ⚠️'
      )}`;
    }
    const alone = why === NOT_CONNECTED[lang];
    return `${start}${pick(
      lang,
      '',
      '',
      alone ? ', en zonder accu valt er weinig te sturen' : '',
      alone ? ', and without a battery there is little to steer' : ''
    )}. ${pick(
      lang,
      'De app rekent nu alleen mee (Schaduw).',
      'The app now only plans (Shadow).',
      'De app rekent nu alleen vanaf de zijlijn mee (Schaduw). ⚠️',
      'The app now only watches from the sidelines (Shadow). ⚠️'
    )}`;
  };

/** The guard lets Live fall back; `problems` in the words of `live-text.ts`. */
export const fallbackText =
  (hm: string, problems: readonly string[], lang: TextLang): EndText =>
  back => {
    const start = `${messageHead(hm, lang)}${pick(
      lang,
      'Live is gestopt',
      'Live has stopped'
    )}: ${problems.join('; ')}.`;
    const then =
      back === 'away'
        ? pick(
            lang,
            'Zodra de accu weer bereikbaar is, zet de app hem op zelfconsumptie. De app rekent nu alleen mee (Schaduw).',
            'As soon as the battery can be reached again, the app sets it to self-consumption. The app now only plans (Shadow).',
            'Zodra hij weer opduikt, zet de app hem op zelfconsumptie. De app rekent nu vanaf de zijlijn mee (Schaduw).',
            'As soon as it turns up again, the app sets it to self-consumption. The app now watches from the sidelines (Shadow).'
          )
        : back === 'ok'
          ? pick(
              lang,
              'De accu helpt nu zelf het huis (NOM) en de app rekent alleen mee (Schaduw).',
              'The battery now keeps the meter near zero by itself and the app only plans (Shadow).',
              'De accu redt zich nu zelf (NOM) en de app rekent vanaf de zijlijn mee (Schaduw).',
              'The battery now looks after itself, keeping the meter near zero, and the app watches from the sidelines (Shadow).'
            )
          : pick(
              lang,
              'De accu terugzetten op zelfconsumptie lukte niet. De app probeert het elke 5 minuten opnieuw en rekent verder alleen mee (Schaduw). Kijk ook in de app van de fabrikant.',
              'Setting the battery back to self-consumption failed. The app tries again every 5 minutes and otherwise only plans (Shadow). Also check the manufacturer’s app.',
              'De accu wil ook nog niet terug naar zelfconsumptie. De app probeert het elke 5 minuten opnieuw en rekent verder alleen mee (Schaduw). Kijk ook even in de app van de fabrikant.',
              'The battery will not go back to self-consumption yet either. The app tries again every 5 minutes and otherwise only plans (Shadow). Have a look in the manufacturer’s app too.'
            );
    const again = 'Is het opgelost? Zet Live dan weer aan op tab Sturing.';
    const againEn = 'Is it solved? Then switch Live on again on tab Steering.';
    return `${start} ${then} ${pick(lang, again, againEn, `${again} ⚠️`, `${againEn} ⚠️`)}`;
  };

/** The guard saw something, and Live goes on; `seen` in its own words. */
export function guardWarningText(
  hm: string,
  seen: readonly string[],
  lang: TextLang
): string {
  const only = seen.length === 1 ? seen[0]! : '';
  const words = isNoPlan(only)
    ? pick(
        lang,
        'er is geen plan, dus de app kan nu niet sturen',
        'there is no plan, so the app cannot steer now',
        'er ligt geen plan klaar, en zonder plan kan de app nu niet sturen',
        'there is no plan on the table, and without a plan the app cannot steer now'
      )
    : seen.map(s => plainGuardIn(s, lang)).join('; ');
  const mark = isSlowCharge(only) ? '🔋' : '⚠️';
  return `${messageHead(hm, lang)}${pick(
    lang,
    `Let op: ${words}.`,
    `Please note: ${words}.`,
    `Let op: ${words}. ${mark}`,
    `Heads up: ${words}. ${mark}`
  )}`;
}

/**
 * The battery is given back because the user switched Live off, or because
 * there is no plan yet after a restart in Live (`noPlan`; Live stays on).
 */
export function handBackText(
  back: HandedBack,
  selfMode: SelfMode,
  noPlan: boolean,
  lang: TextLang
): string {
  const head = messageHead(null, lang);
  if (back === 'away') {
    return `${head}${pick(
      lang,
      'De app stuurt de accu niet meer, maar de accu is nu niet bereikbaar. Zodra hij terug is, zet de app hem op zelfconsumptie.',
      'The app is no longer steering the battery, but the battery cannot be reached right now. As soon as it is back, the app sets it to self-consumption.',
      'De app stuurt de accu niet meer, maar de accu is nu even nergens te bekennen (niet bereikbaar). Zodra hij weer opduikt, zet de app hem op zelfconsumptie. 📡',
      'The app is no longer steering the battery, but the battery is nowhere to be found right now (cannot be reached). As soon as it turns up, the app sets it to self-consumption. 📡'
    )}`;
  }
  if (back !== 'ok') {
    return `${head}${
      noPlan
        ? pick(
            lang,
            'Er is nog geen plan, en de accu terugzetten op zelfconsumptie lukte niet.',
            'There is no plan yet, and setting the battery back to self-consumption failed.',
            'Er is nog geen plan, en de accu wil ook nog niet terug naar zelfconsumptie.',
            'There is no plan yet, and the battery will not go back to self-consumption either.'
          )
        : pick(
            lang,
            'De accu terugzetten op zelfconsumptie lukte niet, en de app stuurt hem niet meer.',
            'Setting the battery back to self-consumption failed, and the app is no longer steering it.',
            'De accu wil nog niet terug naar zelfconsumptie, en de app stuurt hem niet meer.',
            'The battery will not go back to self-consumption yet, and the app is no longer steering it.'
          )
    } ${pick(
      lang,
      'De app probeert het elke 5 minuten opnieuw. Kijk ook in de app van de fabrikant.',
      'The app tries again every 5 minutes. Also check the manufacturer’s app.',
      'De app houdt vol en probeert het elke 5 minuten opnieuw. Kijk ook even in de app van de fabrikant. ⚠️',
      'The app does not give up and tries again every 5 minutes. Have a look in the manufacturer’s app too. ⚠️'
    )}`;
  }
  const ai = selfMode === 'self' ? 'zonder AI' : 'met Sunpura AI';
  const aiEn = selfMode === 'self' ? 'without AI' : 'with Sunpura AI';
  return `${head}${
    noPlan
      ? pick(
          lang,
          `Er is nog geen plan, dus de accu helpt zolang zelf het huis (NOM, ${ai}). Live blijft aan en neemt het over zodra er een plan is.`,
          `There is no plan yet, so for now the battery keeps the meter near zero by itself (${aiEn}). Live stays on and takes over as soon as there is a plan.`,
          `Het plan laat nog even op zich wachten. Tot die tijd redt de accu zich prima zelf (NOM, ${ai}). Live blijft aan en neemt het over zodra er een plan is. 🔋`,
          `The plan is keeping us waiting. Until it turns up, the battery manages fine by itself: it keeps the meter near zero (${aiEn}). Live stays on and takes over as soon as there is a plan. 🔋`
        )
      : pick(
          lang,
          `De app stuurt de accu niet meer. De accu helpt nu zelf het huis (NOM, ${ai}).`,
          `The app is no longer steering the battery. The battery now keeps the meter near zero by itself (${aiEn}).`,
          `Handen los! De app stuurt de accu niet meer. Die houdt het lijntje rond de 0 W nu zelf recht (NOM, ${ai}). 🔋`,
          `Look, no hands! The app is no longer steering the battery. It now keeps the meter near zero all by itself (${aiEn}). 🔋`
        )
  }`;
}

/** The user removed the battery from Homey; `live`: Live was on until now. */
export function removedText(
  failed: boolean,
  live: boolean,
  lang: TextLang
): string {
  const shadow = live ? ' De app stuurt nu niet meer (Schaduw).' : '';
  const and = live ? ' en stuurt nu niet meer (Schaduw)' : '';
  const shadowEn = live ? ' The app no longer steers now (Shadow).' : '';
  const andEn = live ? ' and no longer steers now (Shadow)' : '';
  return `${messageHead(null, lang)}${
    failed
      ? pick(
          lang,
          `De accu is uit Homey gehaald, maar terugzetten op zelfconsumptie lukte niet: kijk in de app van de fabrikant.${shadow}`,
          `The battery was removed from Homey, but setting it back to self-consumption failed: check the manufacturer’s app.${shadowEn}`,
          `De accu is uit Homey gehaald, maar hij wilde niet terug naar zelfconsumptie: kijk even in de app van de fabrikant.${shadow} ⚠️`,
          `The battery was removed from Homey, but it would not go back to self-consumption: have a look in the manufacturer’s app.${shadowEn} ⚠️`
        )
      : pick(
          lang,
          `De accu is uit Homey gehaald. De app zette hem eerst terug op zelfconsumptie${and}.`,
          `The battery was removed from Homey. The app first set it back to self-consumption${andEn}.`,
          `De accu is uit Homey gehaald. De app zette hem eerst nog netjes terug op zelfconsumptie${and}. Bedankt voor de samenwerking, accu! 🔋`,
          `The battery was removed from Homey. The app first set it neatly back to self-consumption${andEn}. It was a pleasure working with you, battery! 🔋`
        )
  }`;
}

/**
 * Charging would take too much for the main fuse: `estW` expected (W).
 * 0.7.2: `limitW`, the limit of this connection (`fastLimitW` of exec.ts);
 * `phase`: three phases, and then it is about the one of the battery.
 */
export function overloadText(
  hm: string,
  estW: number,
  stopped: boolean,
  lang: TextLang,
  tell: Tell = usualWords,
  limitW: number = FAST_W,
  phase = false
): string {
  const kw = decimalText(estW / 1000, 1, lang);
  const max = decimalText(limitW / 1000, 1, lang);
  if (phase && stopped) {
    return `${messageHead(hm, lang)}${pick(
      lang,
      `Te veel stroom voor één fase: het kan ${kw} kW worden en de grens is ${max} kW. De accu stopt met laden en regelt het zelf tot het volgende kwartier.`,
      `Too much power for one phase: it can get to ${kw} kW and the limit is ${max} kW. The battery stops charging and runs itself until the next quarter of an hour.`,
      `Dat wordt wat veel voor één fase: het kan ${kw} kW worden en de grens is ${max} kW. De accu stopt met laden, geeft het huis voorrang en regelt het zelf tot het volgende kwartier. ⚠️`,
      `That is asking a bit much of one phase: it can get to ${kw} kW and the limit is ${max} kW. The battery stops charging, gives way to the house and runs itself until the next quarter of an hour. ⚠️`
    )}`;
  }
  const nl = `Te veel stroom uit het net: de app verwacht ${kw} kW en de grens is ${max} kW.`;
  const en = `Too much power from the grid: the app expects ${kw} kW and the limit is ${max} kW.`;
  return `${messageHead(hm, lang)}${
    stopped
      ? tell(
          'overload.stopped',
          lang,
          pick(
            lang,
            `${nl} De accu stopt met laden en regelt het zelf tot het volgende kwartier.`,
            `${en} The battery stops charging and runs itself until the next quarter of an hour.`,
            `Het wordt wat veel van het net: de app verwacht ${kw} kW en de grens is ${max} kW. De accu stopt met laden, geeft het huis voorrang en regelt het zelf tot het volgende kwartier. ⚠️`,
            `That is asking a bit much of the grid: the app expects ${kw} kW and the limit is ${max} kW. The battery stops charging, gives way to the house and runs itself until the next quarter of an hour. ⚠️`
          ),
          { kw, max }
        )
      : pick(
          lang,
          `${nl} De accu laten stoppen met laden lukte niet. Zet grote verbruikers even uit.`,
          `${en} Getting the battery to stop charging failed. Please switch off heavy appliances for a while.`,
          `Let op: de app verwacht ${kw} kW uit het net en de grens is ${max} kW. De accu laten stoppen met laden lukte niet. Zet daarom even een paar grote verbruikers uit, dan krijgt het net weer lucht. ⚠️`,
          `Heads up: the app expects ${kw} kW from the grid and the limit is ${max} kW. Getting the battery to stop charging failed. Please switch off a few heavy appliances for a while, to give the grid some room. ⚠️`
        )
  }`;
}
