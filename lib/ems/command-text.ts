import { messageHead } from '../app-name';
import type { CheckDiffers, CheckWhat } from '../diag/command-check';
import { wText } from './group-guard';
import { pick, type TextLang } from './text-lang';

/**
 * 0.6.7: a command that is not in the battery the way the app gave it, in
 * plain words (kind `problem`). The page says the same with its own words
 * (settings.command). Pure.
 */

const NAMES: Readonly<Record<CheckWhat, readonly [string, string]>> = {
  power: ['vermogen', 'power'],
  slot: ['periode 1', 'period 1'],
  times: ['tijden van periode 1', 'hours of period 1'],
  charge_to: ['laden tot', 'charge up to'],
  discharge_to: ['ontladen tot', 'discharge down to'],
  ems: ['energiebeheer van de accu', 'energy management of the battery'],
  ai: ['Sunpura AI', 'Sunpura AI'],
  meter: ['meter volgen', 'follow the meter'],
  schedule: ['periodes volgen', 'follow the periods'],
  register: ['register', 'register'],
};

const SWITCHES: ReadonlySet<CheckWhat> = new Set([
  'slot',
  'ems',
  'ai',
  'meter',
  'schedule',
]);

/** A setting as both languages show it; on and off are quoted in English. */
function value(what: CheckWhat, raw: string | number, lang: TextLang): string {
  if (what === 'charge_to' || what === 'discharge_to') return `${raw} %`;
  if (SWITCHES.has(what)) {
    if (String(raw) === '1') return pick(lang, 'aan', '“on”');
    if (String(raw) === '0') return pick(lang, 'uit', '“off”');
  }
  return String(raw);
}

/** "de app vroeg om te laden met 2 000 W, maar in de accu staat …". */
function powerText(d: CheckDiffers, lang: TextLang): string {
  const asked = Number(d.asked);
  const found = Number(d.found);
  const a = wText(Math.abs(asked), lang);
  const f = wText(Math.abs(found), lang);
  const nl =
    asked === 0
      ? 'om geen vermogen'
      : `om te ${asked > 0 ? 'laden' : 'ontladen'} met ${a}`;
  const en = `to ${asked > 0 ? 'charge' : 'discharge'} at ${a}`;
  const has =
    found === 0
      ? 'geen vermogen'
      : `${found > 0 ? 'laden' : 'ontladen'} met ${f}`;
  const hasEn =
    found === 0
      ? 'no power'
      : `${found > 0 ? 'charging' : 'discharging'} at ${f}`;
  return pick(
    lang,
    `de app vroeg ${nl}, maar in de accu staat ${has}`,
    `the app asked ${asked === 0 ? 'for no power' : `it ${en}`}, but the battery shows ${hasEn}`,
    undefined,
    `the app asked ${asked === 0 ? 'for no power' : `the battery ${en}`}, but the battery shows ${hasEn}`
  );
}

/** One thing that differs, as a part of a sentence. */
export function differsText(d: CheckDiffers, lang: TextLang = 'nl'): string {
  if (d.what === 'power') return powerText(d, lang);
  const [nl, en] = NAMES[d.what];
  const name =
    pick(lang, nl, en) + (d.what === 'register' ? ` ${d.register}` : '');
  const asked = value(d.what, d.asked, lang);
  const found = value(d.what, d.found, lang);
  return pick(
    lang,
    `bij “${name}” vroeg de app ${asked}, maar in de accu staat ${found}`,
    `for “${name}” the app asked for ${asked}, but the battery shows ${found}`
  );
}

/**
 * 0.7.1: on self-consumption the battery no longer stands as its tile says,
 * seen at a look long after the order (kind `problem`). `hm`: now. The page has
 * the last sentence about the AI too (settings.tell.cmd_ai).
 */
export function selfDiffersText(
  hm: string,
  differs: readonly CheckDiffers[],
  lang: TextLang = 'nl'
): string {
  const list = differs.map(d => differsText(d, lang)).join('; ');
  const own = `${list.charAt(0).toUpperCase()}${list.slice(1)}`;
  const ai = differs.some(d => d.what === 'ai' && String(d.found) === '1')
    ? pick(
        lang,
        ' Zet Sunpura AI uit in de app van de fabrikant: anders sturen er twee tegelijk.',
        ' Switch Sunpura AI off in the manufacturer’s app: otherwise two systems steer at once.'
      )
    : '';
  return `${messageHead(hm, lang)}${pick(
    lang,
    `De accu staat anders dan zijn tegel zegt (Zelfconsumptie). ${own}. Iets of iemand anders kan dat veranderd hebben, bijvoorbeeld in de app van de fabrikant. Deze app zet het niet terug; bij zijn volgende opdracht zet hij alles weer goed.`,
    `The battery is not set the way its tile says (Self-consumption). ${own}. Something or somebody else may have changed that, for instance in the manufacturer’s app. This app does not put it back; its next command puts everything right again.`,
    `De accu doet iets anders dan zijn tegel zegt (Zelfconsumptie). ${own}. Misschien zat er iemand aan de knoppen, bijvoorbeeld in de app van de fabrikant. Deze app blijft eraf; bij zijn volgende opdracht zet hij alles weer goed. ⚠️`,
    `The battery is up to something other than its tile says (Self-consumption). ${own}. Perhaps somebody had their hands on the controls, for instance in the manufacturer’s app. This app leaves it alone; its next command puts everything right again. ⚠️`
  )}${ai}`;
}

/** 0.7.1: what is known besides what differs. */
export interface CommandTold {
  /** So often the app gave the order again, without help. */
  again?: number;
}

/** The message: `hm` now, `atHm` when the app gave the command. */
export function commandDiffersText(
  hm: string,
  atHm: string,
  differs: readonly CheckDiffers[],
  lang: TextLang = 'nl',
  known: CommandTold = {}
): string {
  const list = differs.map(d => differsText(d, lang)).join('; ');
  const own = `${list.charAt(0).toUpperCase()}${list.slice(1)}`;
  const fun = differs[0]?.what === 'power' ? `: ${list}` : `. ${own}`;
  if ((known.again ?? 0) > 0) {
    const one = known.again === 1;
    const nl = `De accu bevestigde de opdracht, en de app gaf hem nog ${one ? 'één' : 'twee'} keer, maar dat hielp niet. De app blijft gewoon sturen. Gebeurt dit vaker?`;
    const en = `The battery confirmed the command, and the app gave it ${one ? 'once' : 'twice'} more, but that did not help. The app simply keeps steering. Does this happen more often?`;
    return `${messageHead(hm, lang)}${pick(
      lang,
      `De opdracht van ${atHm} staat niet goed in de accu. ${own}. ${nl} Kijk dan of een andere app de accu ook bedient.`,
      `The command of ${atHm} is not in the battery the way the app gave it. ${own}. ${en} Then check whether another app is also controlling the battery.`,
      `De opdracht van ${atHm} is niet goed blijven hangen${fun}. ${nl} Kijk dan of er een andere app aan de knoppen zit. ⚠️`,
      `The command of ${atHm} did not stick${fun}. ${en} Then see whether another app has its hands on the controls. ⚠️`
    )}`;
  }
  return `${messageHead(hm, lang)}${pick(
    lang,
    `De opdracht van ${atHm} staat niet goed in de accu. ${own}. De app heeft dit meer dan één keer nagelezen en blijft gewoon sturen. Gebeurt dit vaker? Kijk dan of een andere app de accu ook bedient.`,
    `The command of ${atHm} is not in the battery the way the app gave it. ${own}. The app has checked this more than once and simply keeps steering. Does this happen more often? Then check whether another app is also controlling the battery.`,
    `De opdracht van ${atHm} is niet goed blijven hangen${fun}. De app heeft het meer dan één keer nagelezen en blijft gewoon sturen. Gebeurt dit vaker? Kijk dan of er een andere app aan de knoppen zit. ⚠️`,
    `The command of ${atHm} did not stick${fun}. The app has checked it more than once and simply keeps steering. Does this happen more often? Then see whether another app has its hands on the controls. ⚠️`
  )}`;
}
