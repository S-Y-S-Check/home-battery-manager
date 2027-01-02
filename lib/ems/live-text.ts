import type { ExecWhy } from './exec';
import { intText } from './amount';
import { wText } from './group-guard';
import { pick, toned, type TextLang } from './text-lang';

/**
 * 0.4.27: what Live and the guard say, in plain Dutch. The guard
 * (`guard.ts`) keeps the words of the script it is compared with, which
 * name things a user never sees ("Flow 3 (ems-exec)", "setpoint", "device",
 * "het plan (B)"). Everything Live shows or sends goes through here first:
 * the timeline, the flow card, tab Sturing en schema and tab Plan.
 *
 * 0.6.0: the same in plain English for every other language of Homey
 * (`lang`); Dutch without it. The guard's own words stay as they are: they
 * are read here only, never shown.
 *
 * 0.6.10: also in the playful tone (`text-lang.ts`). Each text is a part of
 * a message and stands by itself on the page: no emoji, no capital and no
 * full stop at the end.
 *
 * Pure: no Homey, no clock.
 */

/** One text four times: Dutch, English, and both in the playful tone. */
type Four = readonly [nl: string, en: string, nlFun: string, enFun: string];

const say = (lang: TextLang, t: Four): string => pick(lang, ...t);

/** "20 min" → "20 minuten". */
const minutes = (n: string | number): string =>
  Number(n) === 1 ? '1 minuut' : `${intText(Number(n), 'nl')} minuten`;

/** "20 min" → "20 minutes". */
const minutesEn = (n: string | number): string =>
  Number(n) === 1 ? '1 minute' : `${intText(Number(n), 'en')} minutes`;

const watts = (n: string, lang: TextLang): string => wText(Number(n), lang);

/** The words of the planner, and the same for people. */
const PLAN_REASONS: ReadonlyArray<[RegExp, (n: string) => Four]> = [
  [
    /horizon \d+ < \d+/g,
    () => [
      'er zijn nog te weinig stroomprijzen bekend',
      'too few power prices are known yet',
      'er zijn nog te weinig stroomprijzen bekend om mee te puzzelen',
      'there are not enough power prices to puzzle with yet',
    ],
  ],
  [
    /ongeldige prijs/g,
    () => [
      'een van de stroomprijzen klopt niet',
      'one of the power prices is not right',
      'aan een van de stroomprijzen is geen touw vast te knopen',
      'one of the power prices makes no sense at all',
    ],
  ],
  [
    /SoC onbekend/g,
    () => [
      'het is niet bekend hoe vol de accu is',
      'it is not known how full the battery is',
      'hoe vol de accu is, is op dit moment een raadsel',
      'how full the battery is remains a mystery for now',
    ],
  ],
  [
    /SoC (\d+) min oud/g,
    n => [
      `de laadstand van de accu is al ${minutes(n)} niet bijgewerkt`,
      `the battery’s charge level has not been updated for ${minutesEn(n)}`,
      `de accu laat al ${minutes(n)} niet weten hoe vol hij is`,
      `the battery has been keeping its charge level to itself for ${minutesEn(n)}`,
    ],
  ],
];

const planReasonIn = (reason: string, lang: TextLang): string =>
  PLAN_REASONS.reduce(
    (text, [re, words]) =>
      text.replace(re, (_m, n: unknown) => say(lang, words(String(n)))),
    reason
  );

/** Why the planner made no plan (`PlanResult.reason`), in plain words. */
export function planReason(reason: string): string {
  return planReasonIn(reason, 'nl');
}

/** The same in English. */
export function planReasonEn(reason: string): string {
  return planReasonIn(reason, 'en').replace(
    /reden onbekend/g,
    'reason unknown'
  );
}

/** The planner gave no reason (guard.ts fills in these words). */
const NO_REASON = 'reden onbekend';

const noPlanNow = (reason: string): Four =>
  reason === NO_REASON
    ? [
        'de app kan nu geen plan maken; de reden is niet bekend',
        'the app cannot make a plan now; the reason is not known',
        'de app kan nu geen plan maken, en weet zelf ook niet waarom',
        'the app cannot make a plan now, and does not know why either',
      ]
    : [
        `de app kan nu geen plan maken, want ${planReasonIn(reason, 'nl')}`,
        `the app cannot make a plan now, because ${planReasonIn(reason, 'en')}`,
        `de app kan nu geen plan maken, want ${planReasonIn(reason, 'nl')}`,
        `the app cannot make a plan now, because ${planReasonIn(reason, 'en')}`,
      ];

/** Out of " (sinds 14:05)": the begin of the sentence. Without it: now. */
const since = (raw: string | undefined): string => {
  const hm = /\(sinds ([^)]+)\)/.exec(raw ?? '')?.[1];
  return hm === undefined ? 'nu' : `sinds ${hm}`;
};
const sinceEn = (raw: string | undefined): string => {
  const hm = /\(sinds ([^)]+)\)/.exec(raw ?? '')?.[1];
  return hm === undefined ? '' : `since ${hm} `;
};
/** " (since 13:00)", behind a sentence. */
const sinceEnd = (raw: string | undefined): string =>
  (raw ?? '').replace(/\(sinds /g, '(since ');

/** What the battery does, and what was asked, when those differ too much. */
function deviates(
  lang: TextLang,
  sock: number,
  sp: number,
  raw: string | undefined
): Four {
  const still = Math.abs(sock) <= 60;
  const w = wText(Math.abs(sock), lang);
  const does = still
    ? 'hij staat stil'
    : sock > 0
      ? `hij laadt met ${w}`
      : `hij levert ${w}`;
  const doesEn = still
    ? 'it is doing nothing'
    : sock > 0
      ? `it is charging at ${w}`
      : `it is supplying ${w}`;
  const asked =
    sp > 0
      ? `om te laden met ${wText(sp, lang)}`
      : sp < 0
        ? `om ${wText(-sp, lang)} te leveren`
        : 'om de lading te bewaren';
  const askedEn =
    sp > 0
      ? `to charge at ${wText(sp, lang)}`
      : sp < 0
        ? `to supply ${wText(-sp, lang)}`
        : 'to hold its charge';
  const rest = `${does}, terwijl de app vroeg ${asked}`;
  const restEn = `${doesEn}, while the app asked it ${askedEn}`;
  const s = since(raw);
  const e = sinceEn(raw);
  return [
    `${s} doet de accu iets anders dan gevraagd: ${rest}`,
    `${e}the battery has been doing something other than asked: ${restEn}`,
    `${s} ${still ? 'komt de accu niet van zijn plek' : 'trekt de accu z’n eigen plan'}: ${rest}`,
    `${e}the battery has ${still ? 'not budged' : 'had a mind of its own'}: ${restEn}`,
  ];
}

/** Zero on the meter fails: what guard.ts saw (`nomText`). */
const NOM =
  /^nul op de meter werkt niet\. Het huis (haalt|levert) (\d+) W (?:uit het net|terug), terwijl de accu( \(\d+ %\))? (?:dat )?had kunnen (?:bijspringen|opvangen); de accu (?:(laadde|leverde)( zelf)? (\d+) W|deed niets)( \(sinds [^)]+\))?\. Homey stuurde op dat moment niet \(de accu stond op zelfconsumptie\)(, dus de oorzaak ligt buiten de EMS|: de accu volgt de meter niet|: de eigen regeling van de accu staat uit)/;

/**
 * 0.7.2: this warning of the guard rests on the grid meter: with one that
 * keeps its last number it says something that is not so.
 */
export const needsGrid = (text: string): boolean => NOM.test(text);

function zeroMeter(lang: TextLang, ...m: Array<string | undefined>): Four {
  const takes = m[1] === 'haalt';
  const grid = watts(m[2]!, lang);
  const pct = m[3] ?? '';
  const verb = m[4];
  const own = m[5] !== undefined;
  const w = verb === undefined ? '' : watts(m[6]!, lang);
  const s = since(m[7]);
  const e = sinceEn(m[7]);
  const house = takes
    ? `${s} haalt het huis ${grid} uit het net`
    : `${s} gaat er ${grid} terug naar het net`;
  const houseEn = takes
    ? `${e}the house has been taking ${grid} from the grid`
    : `${e}the house has been feeding ${grid} back to the grid`;
  const charges = verb === 'laadde';

  if (m[8]!.startsWith(', dus')) {
    const nl = takes
      ? `${house}, terwijl de accu${pct} uit zichzelf met ${w} laadt.`
      : `${house}, terwijl de accu${pct} die had kunnen opvangen en zelf ook nog ${w} levert.`;
    const en = takes
      ? `${houseEn}, while the battery${pct} is charging at ${w} by itself.`
      : `${houseEn}, while the battery${pct} could have absorbed that and is even supplying ${w} itself.`;
    const nlFun = takes
      ? `${house}, terwijl de accu${pct} op eigen houtje met ${w} laadt.`
      : `${house}, terwijl de accu${pct} die had kunnen opvangen. In plaats daarvan doet hij er op eigen houtje nog ${w} bij.`;
    const enFun = takes
      ? `${houseEn}, while the battery${pct} is charging at ${w} off its own bat.`
      : `${houseEn}, while the battery${pct} could have absorbed that. Instead it adds another ${w} off its own bat.`;
    return [
      `${nl} De app liet hem toen zelf regelen (NOM). De oorzaak ligt dus niet bij het plan, maar waarschijnlijk bij de accu of de app van de fabrikant`,
      `${en} The app was letting it run itself at the time. So the cause is not the plan, but probably the battery or the manufacturer’s app`,
      `${nlFun} Het plan treft geen blaam: de app liet hem toen zelf regelen (NOM). Waarschijnlijk zit het in de accu of in de app van de fabrikant`,
      `${enFun} Don’t blame the plan: the app was letting it run itself at the time. It is probably the battery or the manufacturer’s app`,
    ];
  }

  // What it does helps, but not enough; or it is the wrong way round.
  const helps = verb !== undefined && charges !== takes;
  const only = helps ? 'maar ' : '';
  const does =
    verb === undefined
      ? 'niets doet'
      : charges
        ? `${own ? 'uit zichzelf ' : ''}${only}met ${w} laadt`
        : `${own ? 'zelf ook nog ' : ''}${only}${w} levert`;
  const doesEn =
    verb === undefined
      ? 'does nothing'
      : charges
        ? `is charging at ${helps ? 'only ' : ''}${w}${own ? ' by itself' : ''}`
        : helps
          ? `supplies only ${w}`
          : `is supplying ${w}${own ? ' itself' : ''}`;
  const doesFun =
    verb === undefined
      ? 'staat erbij en kijkt ernaar'
      : helps
        ? `laat het bij ${w}${charges ? ' laden' : ''}`
        : charges
          ? `laadt op eigen houtje met ${w}`
          : `doet er op eigen houtje nog ${w} bij`;
  const doesFunEn =
    verb === undefined
      ? 'just stands there watching'
      : helps
        ? `leaves it at ${charges ? 'charging at ' : ''}${w}`
        : charges
          ? `is charging at ${w} off its own bat`
          : `adds another ${w} off its own bat`;
  const nl = `${house}, terwijl de accu${pct} ${does}.`;
  const en = `${houseEn}, while the battery${pct} ${doesEn}.`;
  const nlFun = `${house}, en de accu${pct} ${doesFun}.`;
  const enFun = `${houseEn}, and the battery${pct} ${doesFunEn}.`;

  if (m[8]!.endsWith('staat uit')) {
    return [
      `de eigen regeling van de accu staat uit: ${nl} Zet die regeling aan in de app van de fabrikant, of gebruik de flowkaart “Opdracht opnieuw geven” van de accu`,
      `the battery’s own control is off: ${en} Switch that control on in the manufacturer’s app, or use the battery’s flow card “Give the command again”`,
      `de accu heeft z’n eigen regeling uit staan: ${nlFun} Zet die regeling aan in de app van de fabrikant, of geef hem een zetje met de flowkaart “Opdracht opnieuw geven” van de accu`,
      `the battery has its own control switched off: ${enFun} Switch that control on in the manufacturer’s app, or give it a nudge with the battery’s flow card “Give the command again”`,
    ];
  }
  const well = verb === undefined ? '' : ' goed';
  const wellEn = verb === undefined ? '' : ' properly';
  return [
    `de accu volgt de slimme meter niet${well}: ${nl} Kijk in de app van de fabrikant of de accu de P1-meter nog ziet`,
    `the battery is not following the smart meter${wellEn}: ${en} Check the manufacturer’s app to see whether the battery still sees the P1 meter`,
    `de accu lijkt de slimme meter kwijt: ${nlFun} Kijk even in de app van de fabrikant of hij de P1-meter nog ziet`,
    `the battery seems to have lost sight of the smart meter: ${enFun} Have a look in the manufacturer’s app to see whether it still sees the P1 meter`,
  ];
}

type Rule = [RegExp, (lang: TextLang, ...m: string[]) => Four];

/** What guard.ts says, and the same for people. */
const RULES: readonly Rule[] = [
  [
    /^er is geen EMS-plan \([AB]\)$/,
    () => [
      'er is geen plan',
      'there is no plan',
      'er ligt geen plan klaar',
      'there is no plan on the table',
    ],
  ],
  [
    /^de accu is niet uit te lezen$/,
    () => [
      'de app kan de accu niet uitlezen',
      'the app cannot read the battery',
      'de accu geeft geen antwoord, dus de app kan hem niet uitlezen',
      'the battery gives no answer, so the app cannot read it',
    ],
  ],
  [
    /^het plan \([AB]\) is (-?\d+) min oud$/,
    (_lang, _m, n) => [
      `het plan is al ${minutes(n!)} niet bijgewerkt`,
      `the plan has not been updated for ${minutesEn(n!)}`,
      `het plan is al ${minutes(n!)} niet ververst en dus over de datum`,
      `the plan has not been refreshed for ${minutesEn(n!)}, so it is past its sell-by date`,
    ],
  ],
  [
    /^het plan \([AB]\) staat in de veilige stand \((.*)\)$/,
    (_lang, _m, r) => noPlanNow(r!),
  ],
  [
    /^de accu-gegevens zijn onbekend oud$/,
    () => [
      'de app weet niet hoe recent de gegevens van de accu zijn',
      'the app does not know how recent the battery’s data is',
      'de app heeft geen idee van wanneer de laatste gegevens van de accu zijn',
      'the app has no idea when the battery’s latest data is from',
    ],
  ],
  [
    /^de accu-gegevens zijn (\d+) s oud$/,
    (_lang, _m, s) => {
      const n = Math.round(Number(s) / 60);
      return [
        `de app kreeg al ${minutes(n)} geen nieuwe gegevens van de accu`,
        `the app has had no new data from the battery for ${minutesEn(n)}`,
        `de accu zwijgt al ${minutes(n)} in alle talen: er komen geen nieuwe gegevens binnen`,
        `not a peep from the battery for ${minutesEn(n)}: no new data is coming in`,
      ];
    },
  ],
  [
    /^Flow 3 \(ems-exec\) heeft (\d+) min niet gedraaid$/,
    (_lang, _m, n) => [
      `de app heeft de accu al ${minutes(n!)} niet aangestuurd`,
      `the app has not steered the battery for ${minutesEn(n!)}`,
      `de accu heeft al ${minutes(n!)} niets van de app gehoord`,
      `the battery has not heard from the app for ${minutesEn(n!)}`,
    ],
  ],
  [
    /^Flow 3 \(ems-exec\) heeft onbekend lang niet gedraaid$/,
    () => [
      'de app weet niet wanneer hij de accu voor het laatst aanstuurde',
      'the app does not know when it last steered the battery',
      'de app is even kwijt wanneer hij de accu voor het laatst aanstuurde',
      'the app has lost track of when it last steered the battery',
    ],
  ],
  [
    /^de accu staat op Homey control terwijl Flow 3 device wil(.*)$/,
    (_lang, _m, t) => [
      `${since(t)} staat de accu nog op een vast vermogen, terwijl de app om zelfconsumptie vroeg`,
      `${sinceEn(t)}the battery has still been on a fixed power, while the app asked for self-consumption`,
      `${since(t)} blijft de accu koppig op een vast vermogen staan, terwijl de app om zelfconsumptie vroeg`,
      `${sinceEn(t)}the battery has stubbornly stuck to a fixed power, while the app asked for self-consumption`,
    ],
  ],
  [
    /^de accu staat op device terwijl Flow 3 Homey control wil(.*)$/,
    (_lang, _m, t) => [
      `${since(t)} staat de accu op zelfconsumptie, terwijl de app om laden, bewaren of leveren vroeg`,
      `${sinceEn(t)}the battery has been on self-consumption, while the app asked it to charge, hold or discharge`,
      `${since(t)} doet de accu waar hij zelf zin in heeft (zelfconsumptie), terwijl de app om laden, bewaren of leveren vroeg`,
      `${sinceEn(t)}the battery has been doing its own thing (self-consumption), while the app asked it to charge, hold or discharge`,
    ],
  ],
  [
    /^de socket \((-?\d+) W\) wijkt meer dan \d+ W af van setpoint (-?\d+) W \+ eigen verbruik(.*)$/,
    (lang, _m, sock, sp, t) => deviates(lang, Number(sock), Number(sp), t),
  ],
  [
    // May be a fault of the battery: no joke.
    /^de accu laadt al langer dan \d+ min bijna niet: (\d+) W in plaats van het setpoint (\d+) W \+ eigen verbruik(.*)$/,
    (lang, _m, w, sp, t) => {
      const nl = `de accu laadt al langer dan een uur bijna niet: ${watts(w!, lang)} in plaats van ${watts(sp!, lang)}${t}.`;
      const en = `the battery has hardly charged for more than an hour: ${watts(w!, lang)} instead of ${watts(sp!, lang)}${sinceEnd(t)}.`;
      return [
        `${nl} Kijk in de app van de fabrikant of de accu een storing heeft`,
        `${en} Check the manufacturer’s app to see whether the battery has a fault`,
        `${nl} Kijk even in de app van de fabrikant of de accu een storing heeft`,
        `${en} Please have a look in the manufacturer’s app to see whether the battery has a fault`,
      ];
    },
  ],
  [
    /^de accu laadt (-?\d+) W in plaats van het setpoint (\d+) W \+ eigen verbruik(.*?); waarschijnlijk .*$/,
    (lang, _m, w, sp, t) => {
      const nl = `${since(t)} laadt de accu met ${watts(w!, lang)} in plaats van ${watts(sp!, lang)}`;
      const en = `${sinceEn(t)}the battery has been charging at ${watts(w!, lang)} instead of ${watts(sp!, lang)}`;
      return [
        `${nl}, waarschijnlijk door de kou of omdat hij bijna leeg is. De app stuurt gewoon door`,
        `${en}, probably because of the cold or because it is nearly empty. The app simply keeps steering`,
        `${nl}. Waarschijnlijk heeft hij het koud, of is hij zo leeg dat hij traag op gang komt. De app stuurt gewoon door`,
        `${en}. It is probably feeling the cold, or so empty that it is slow to get going. The app simply keeps steering`,
      ];
    },
  ],
  [
    /^de accu levert (-?\d+) W in plaats van het setpoint (\d+) W(.*?); waarschijnlijk .*$/,
    (lang, _m, w, sp, t) => {
      const nl = `${since(t)} levert de accu ${watts(w!, lang)} in plaats van ${watts(sp!, lang)}.`;
      const en = `${sinceEn(t)}the battery has been supplying ${watts(w!, lang)} instead of ${watts(sp!, lang)}.`;
      return [
        `${nl} Waarschijnlijk staat het uitgangsvermogen in de app van de fabrikant lager. De app stuurt gewoon door`,
        `${en} The output power is probably set lower in the manufacturer’s app. The app simply keeps steering`,
        `${nl} Waarschijnlijk staat de kraan (het uitgangsvermogen) in de app van de fabrikant niet helemaal open. De app stuurt gewoon door`,
        `${en} The tap (the output power) is probably not fully open in the manufacturer’s app. The app simply keeps steering`,
      ];
    },
  ],
  [NOM, zeroMeter],
];

/**
 * 0.5.5 (the maker, 18-12; protect.ts): why the battery charges from the
 * grid by itself, for the timeline. No deviation, no other app that steers.
 */
export const PROTECT_WORDS =
  'beveiliging van de accu: onder 8 % laadt hij zelf uit het net';

/** One problem or warning of the guard, in plain Dutch. */
export function plainGuard(text: string): string {
  return plainGuardIn(text, 'nl');
}

/** 0.6.0: the same, in the language of Homey. */
export function plainGuardIn(text: string, lang: TextLang): string {
  for (const [re, words] of RULES) {
    const m = re.exec(text);
    if (m) return say(lang, words(lang, ...(m as unknown as string[])));
  }
  return text;
}

/** Words of the guard that Live's own message needs to know (`live-say.ts`). */
export const isNoPlan = (guard: string): boolean =>
  /^er is geen EMS-plan /.test(guard);
export const isSlowCharge = (guard: string): boolean =>
  /^de accu laadt -?\d+ W in plaats van/.test(guard);

/** Why the app switched, for the timeline (the script's WHY, in plain words). */
export const LIVE_WHY: Record<ExecWhy, string> = {
  Q: 'zoals gepland voor dit kwartier',
  V: 'omdat het plan is bijgesteld',
  W: 'het plan vraagt meer vermogen; dat gaat in vanaf het volgende kwartier',
  U: 'het laadvermogen volgt het plan',
  H: 'er verandert niets',
  S: 'er is nu geen bruikbaar plan, dus de accu regelt het zelf',
  D: 'de app krijgt geen verse gegevens van de accu, dus die regelt het zelf',
  O: 'de accu laadt minder om de hoofdzekering te sparen',
  F: 'het huis gebruikte te veel stroom, dus de accu regelt het zelf tot het volgende kwartier',
  X: 'de accu is buiten de app om op zelfconsumptie gezet; dat blijft zo tot het volgende kwartier',
  Z: 'de accu laadde of leverde uit zichzelf, dus hij bewaart zijn lading tot het volgende hele uur',
  K: 'de groep van de accu in de meterkast zit aan zijn grens, dus de accu laadt minder',
  P: 'de accu laadt even minder, want anders haalt je huis meer uit het net dan de grens die jij hebt ingesteld (Pieken afvlakken)',
  // A sale Live stopped (before: 'U', "het laadvermogen is
  // aangepast aan het plan"); the page has them as `settings.trade.why_*`.
  R: 'de verkoop is gestopt, want de reserve is bijna bereikt',
  T: 'de verkoop is gestopt, want de gemeten laadstand van de accu verandert niet meer',
};

/** 0.6.0: the same reasons in English. */
export const LIVE_WHY_EN: Record<ExecWhy, string> = {
  Q: 'as planned for this quarter of an hour',
  V: 'because the plan was adjusted',
  W: 'the plan asks for more power; that starts in the next quarter of an hour',
  U: 'the charging power follows the plan',
  H: 'nothing changes',
  S: 'there is no usable plan right now, so the battery runs itself',
  D: 'the app is not getting fresh data from the battery, so the battery runs itself',
  O: 'the battery is charging less to spare the main fuse',
  F: 'the house used too much power, so the battery runs itself until the next quarter of an hour',
  X: 'the battery was set to self-consumption outside this app; it stays that way until the next quarter of an hour',
  Z: 'the battery charged or discharged by itself, so it holds its charge until the next full hour',
  K: 'the battery’s circuit in the fuse box is at its limit, so the battery is charging less',
  P: 'the battery is charging a little less, or your house would take more from the grid than the limit you set (Peak shaving)',
  R: 'the sale has stopped, because the reserve is almost reached',
  T: 'the sale has stopped, because the battery’s charge reading no longer changes',
};

/** 0.6.10: the same reasons in the playful tone. */
const LIVE_WHY_FUN: Record<ExecWhy, string> = {
  Q: 'precies volgens plan',
  V: 'want het plan is even bijgeschaafd',
  W: 'het plan wil er een schepje bovenop, en dat mag vanaf het volgende kwartier',
  U: 'het plan geeft het tempo aan en de accu loopt netjes mee',
  H: 'alles blijft lekker bij het oude',
  S: 'een bruikbaar plan is er even niet, dus de accu redt zich zolang zelf',
  D: 'de app hoort even niets van de accu, en blind sturen doet hij niet: de accu regelt het zolang zelf',
  O: 'de accu doet rustiger aan, zodat de hoofdzekering het uithoudt',
  F: 'het huis had flink trek in stroom, dus de accu regelt het zelf tot het volgende kwartier',
  X: 'de accu kreeg buiten de app om de opdracht zelfconsumptie; de app wacht netjes op z’n beurt, tot het volgende kwartier',
  Z: 'de accu laadde of leverde op eigen houtje; tot het volgende hele uur blijft hij netjes op z’n lading zitten',
  K: 'de groep van de accu in de meterkast zit aan z’n grens, dus de accu neemt kleinere happen',
  P: 'de accu doet even kalm aan, zodat je huis onder jouw eigen grens blijft (Pieken afvlakken)',
  R: 'uitverkocht: de reserve is bijna bereikt, en die blijft lekker thuis',
  T: 'de verkoop is gestopt: de laadstand blijft op hetzelfde getal staan, en gokken met jouw stroom doet de app niet',
};

const LIVE_WHY_FUN_EN: Record<ExecWhy, string> = {
  Q: 'right on plan',
  V: 'because the plan has had a little polish',
  W: 'the plan wants to turn it up a notch, and it may from the next quarter of an hour',
  U: 'the plan sets the pace and the battery keeps in step',
  H: 'everything stays just as it was',
  S: 'there is no usable plan just now, so the battery fends for itself for a while',
  D: 'the app has not heard from the battery for a bit and will not steer blind, so the battery runs itself for now',
  O: 'the battery is taking it easy, so the main fuse can cope',
  F: 'the house was very hungry for power, so the battery runs itself until the next quarter of an hour',
  X: 'the battery got its self-consumption command from outside this app; the app politely waits its turn, until the next quarter of an hour',
  Z: 'the battery charged or discharged off its own bat; until the next full hour it stays put on its charge',
  K: 'the battery’s circuit in the fuse box is at its limit, so the battery is taking smaller bites',
  P: 'the battery is taking it slow for a bit, so your house stays under your own limit (Peak shaving)',
  R: 'sold out: the reserve is almost reached, and that stays at home',
  T: 'the sale has stopped: the charge reading is stuck on one number, and the app does not gamble with your power',
};

/**
 * Reasons a message leaves out (owner, 31-12-2026): "as planned" and "the
 * charging power follows the plan" say nothing the message does not say, and
 * "nothing changes" next to a change would contradict it.
 */
export type SilentWhy = 'Q' | 'U' | 'H';
export const isSilent = (why: ExecWhy): why is SilentWhy =>
  why === 'Q' || why === 'U' || why === 'H';

/** 0.6.0: why the app switched, in the language of the message. */
export const liveWhy = (why: ExecWhy, lang: TextLang = 'nl'): string =>
  lang === 'en'
    ? toned(LIVE_WHY_EN[why], LIVE_WHY_FUN_EN[why])
    : toned(LIVE_WHY[why], LIVE_WHY_FUN[why]);
