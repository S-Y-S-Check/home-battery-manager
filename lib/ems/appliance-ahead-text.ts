import { messageHead } from '../app-name';
import { cents, type AheadPart, type AheadRun } from './appliance-ahead';
import { durText, eurText } from './appliances';
import { localTime } from './planner';
import { firstCapital, pick, textTone, type TextLang } from './text-lang';

/**
 * The words of the advice ahead of time (`appliance-ahead.ts`), in the plain,
 * the playful and the short tone. Pure: no Homey, no state, no clock.
 */

export interface AheadWhen {
  part: AheadPart;
  nowMs: number;
  zone: string;
}

interface Said {
  name: string;
  /** "04:15" and "05:45". */
  from: string;
  to: string;
  /** "over 8 u 15 min". */
  wait: string;
  /** What it saves over starting now, "€ 0,18"; null when it does not. */
  saves: string | null;
  /** "€ 0,42", and whether that is money that comes in. */
  cost: string;
  earns: boolean;
  run: AheadRun;
}

function saidOf(r: AheadRun, i: AheadWhen, lang: TextLang): Said {
  const hm = (ms: number): string => localTime(ms, i.zone).hm;
  const wait = durText(r.startMs - i.nowMs, lang);
  const saved = cents(r.nowCost) - cents(r.cost);
  return {
    name: r.name,
    from: hm(r.startMs),
    to: hm(r.endMs),
    wait: pick(lang, `over ${wait}`, `in ${wait}`),
    saves: saved > 0 ? eurText(saved / 100, lang) : null,
    cost: eurText(Math.abs(r.cost), lang),
    earns: cents(r.cost) < 0,
    run: r,
  };
}

/** From here on a start is no longer in the night. */
const NIGHT_END = '07:00';

/** A start after the night that follows this evening. */
function inMorning(ms: number, i: AheadWhen): boolean {
  const at = localTime(ms, i.zone);
  return at.date !== localTime(i.nowMs, i.zone).date && at.hm >= NIGHT_END;
}

/**
 * Until the next message: "vannacht", "vandaag". With a day report later than
 * 07:00 the evening looks further than the night: "morgenochtend" (owner,
 * 01-01-2027). The runs come in order of time, so the words do too.
 */
function partWord(
  runs: readonly AheadRun[],
  i: AheadWhen,
  lang: TextLang
): string {
  if (i.part === 'morning') return pick(lang, 'vandaag', 'today');
  const today = localTime(i.nowMs, i.zone).date;
  const words = new Set(
    runs.map(r =>
      localTime(r.startMs, i.zone).date === today
        ? pick(lang, 'vanavond', 'tonight')
        : inMorning(r.startMs, i)
          ? pick(lang, 'morgenochtend', 'tomorrow morning')
          : pick(lang, 'vannacht', 'tonight')
    )
  );
  const all = [...words];
  const last = all.pop() ?? '';
  return all.length === 0
    ? last
    : `${all.join(', ')} ${pick(lang, 'en', 'and')} ${last}`;
}

const perRun = (s: Said, lang: TextLang): string =>
  s.earns
    ? pick(
        lang,
        `dat levert ± ${s.cost} per beurt op`,
        `that earns you ± ${s.cost} per run`
      )
    : pick(lang, `± ${s.cost} per beurt`, `± ${s.cost} per run`);

/** "Scheelt ± € 0,18 met nu starten.", or what the run costs. */
function savesText(s: Said, i: AheadWhen, lang: TextLang): string {
  if (s.saves === null) return `${firstCapital(perRun(s, lang))}.`;
  const { overNight, nightMs } = s.run;
  const night = overNight > 0 ? eurText(overNight / 100, lang) : null;
  const than =
    nightMs !== null && inMorning(nightMs, i)
      ? pick(lang, 'morgenochtend', 'tomorrow morning')
      : pick(lang, 'vannacht', 'tonight');
  return pick(
    lang,
    `Scheelt ± ${s.saves} met nu starten${night === null ? '' : `, en ${night} meer dan ${than}`}.`,
    `Saves ± ${s.saves} compared with starting now${night === null ? '' : `, and ${night} more than ${than}`}.`
  );
}

/** That it will not get cheaper, and the most it can cost. */
function notCheaper(s: Said, i: AheadWhen, lang: TextLang): string {
  const { run } = s;
  // Not its cheapest start: that one was taken.
  if (run.apartFrom !== null) return '';
  const worst =
    cents(run.worstCost) > Math.max(0, cents(run.cost))
      ? eurText(run.worstCost, lang)
      : null;
  const day = i.part === 'morning';
  return pick(
    lang,
    `${day ? 'Overdag' : 'Vannacht'} wordt het niet goedkoper${worst === null ? '' : `, op het duurst ${worst}`}.`,
    `It will not get cheaper ${day ? 'today' : 'tonight'}${worst === null ? '' : `; at its most expensive it costs ${worst}`}.`
  );
}

/**
 * Which device a time was moved for, when that one is not in the message: it
 * runs or is set ready. Of two in the message the times say enough (owner,
 * 01-01-2027: no warning about the group).
 */
function apartText(runs: readonly AheadRun[], lang: TextLang): string {
  const names = new Set(
    runs.flatMap(({ apartFrom }) =>
      apartFrom === null || runs.some(r => r.name === apartFrom)
        ? []
        : [apartFrom]
    )
  );
  if (names.size === 0) return '';
  const who = [...names].join(pick(lang, ' en ', ' and '));
  return textTone() === 'short'
    ? pick(
        lang,
        `Houdt rekening met ${who} (zelfde groep).`,
        `Takes ${who} into account (same circuit).`
      )
    : pick(
        lang,
        `De app houdt hierbij rekening met ${who}, op dezelfde groep.`,
        `This takes ${who} into account, on the same circuit.`
      );
}

function plainBody(
  runs: readonly AheadRun[],
  i: AheadWhen,
  lang: TextLang
): string[] {
  const of = (when: AheadRun['when']): Said[] =>
    runs.filter(r => r.when === when).map(r => saidOf(r, i, lang));
  const now = of('now').flatMap(s => [
    pick(
      lang,
      `Start ${s.name} nu: ${perRun(s, lang)}, klaar ± ${s.to}.`,
      `Start ${s.name} now: ${perRun(s, lang)}, done ± ${s.to}.`
    ),
    notCheaper(s, i, lang),
  ]);
  const later = of('later');
  const word = partWord(
    later.map(s => s.run),
    i,
    lang
  );
  const head = pick(lang, `Zet klaar voor ${word}: `, `Schedule for ${word}: `);
  const at = (s: Said): string =>
    pick(
      lang,
      `${s.name} om ${s.from} (${s.wait})`,
      `${s.name} at ${s.from} (${s.wait})`
    );
  const [first] = later;
  const ready =
    later.length === 1 && first !== undefined
      ? [
          `${head}${at(first)}, ${pick(lang, 'klaar', 'done')} ± ${first.to}.`,
          savesText(first, i, lang),
        ]
      : later.map((s, k) => {
          const gives =
            s.saves === null
              ? perRun(s, lang)
              : pick(lang, `scheelt ± ${s.saves}`, `saves ± ${s.saves}`);
          const line = `${at(s)}, ${gives}.`;
          return k === 0 ? `${head}${line}` : firstCapital(line);
        });
  const wait = of('tomorrow').flatMap(s => [
    pick(
      lang,
      `Wacht met ${s.name} tot morgen ${s.from} (${s.wait}), klaar ± ${s.to}.`,
      `Hold ${s.name} until tomorrow ${s.from} (${s.wait}), done ± ${s.to}.`
    ),
    savesText(s, i, lang),
  ]);
  return [...now, ...ready, ...wait, apartText(runs, lang)];
}

/** One device in the playful tone. */
function funOne(r: AheadRun, i: AheadWhen, lang: TextLang): string[] {
  const s = saidOf(r, i, lang);
  if (r.when === 'now') {
    return [
      pick(lang, `${s.name}, aan de slag!`, `${s.name}, off to work!`),
      s.earns
        ? pick(
            lang,
            `Nu starten levert ± ${s.cost} per beurt op, klaar ± ${s.to}.`,
            `Starting now earns you ± ${s.cost} per run, done ± ${s.to}.`
          )
        : pick(
            lang,
            `Nu starten kost ± ${s.cost} per beurt, klaar ± ${s.to}.`,
            `Starting now costs ± ${s.cost} per run, done ± ${s.to}.`
          ),
      notCheaper(s, i, lang),
      apartText([r], lang),
    ];
  }
  const hello =
    r.when === 'tomorrow'
      ? pick(
          lang,
          `${s.name}, neem vannacht maar vrij!`,
          `${s.name}, take the night off!`
        )
      : i.part === 'evening'
        ? pick(lang, `${s.name}, zet je wekker!`, `${s.name}, set your alarm!`)
        : pick(
            lang,
            `${s.name}, je mag nog even uitslapen!`,
            `${s.name}, you can sleep in for a while!`
          );
  const time =
    r.when === 'tomorrow'
      ? pick(lang, `Morgen om ${s.from}`, `Tomorrow at ${s.from}`)
      : pick(lang, `Om ${s.from}`, `At ${s.from}`);
  const saves = savesText(s, i, lang);
  return [
    hello,
    r.apartFrom === null
      ? pick(
          lang,
          `${time} (${s.wait}) ben je het goedkoopst uit.`,
          `${time} (${s.wait}) you run at your cheapest.`
        )
      : pick(
          lang,
          `${time} (${s.wait}) ben je aan de beurt.`,
          `${time} (${s.wait}) it is your turn.`
        ),
    `${pick(lang, 'Klaar', 'Done')} ± ${s.to}, ${saves.charAt(0).toLowerCase()}${saves.slice(1)}`,
    apartText([r], lang),
  ];
}

function funBody(
  runs: readonly AheadRun[],
  i: AheadWhen,
  lang: TextLang
): string[] {
  const [one] = runs;
  const said =
    runs.length === 1 && one !== undefined
      ? funOne(one, i, lang)
      : [
          pick(lang, 'Hier is het draaiboek!', 'Here is the line-up!'),
          ...plainBody(runs, i, lang),
        ];
  return [...said, '⏰'];
}

function shortBody(
  runs: readonly AheadRun[],
  i: AheadWhen,
  lang: TextLang
): string[] {
  const list = (when: AheadRun['when'], word: string): string => {
    const said = runs
      .filter(r => r.when === when)
      .map(r => {
        const s = saidOf(r, i, lang);
        const cost = s.earns
          ? pick(lang, `levert ${s.cost} op`, `earns ${s.cost}`)
          : s.cost;
        if (when === 'now') return `${s.name}, ${cost}.`;
        const gives =
          s.saves === null
            ? cost
            : pick(lang, `scheelt ${s.saves}`, `saves ${s.saves}`);
        return `${s.name} ${s.from} (${s.wait}), ${gives}.`;
      });
    return said.length === 0
      ? ''
      : `${firstCapital(word)}: ${said.map((t, k) => (k === 0 ? t : firstCapital(t))).join(' ')}`;
  };
  const later = runs.filter(r => r.when === 'later');
  return [
    list('now', pick(lang, 'nu starten', 'start now')),
    list('later', partWord(later, i, lang)),
    list('tomorrow', pick(lang, 'morgen', 'tomorrow')),
    apartText(runs, lang),
  ];
}

/** The whole message; `runs` holds at least one. */
export function aheadText(
  runs: readonly AheadRun[],
  i: AheadWhen,
  lang: TextLang = 'nl'
): string {
  const tone = textTone();
  const body = (
    tone === 'fun' ? funBody : tone === 'short' ? shortBody : plainBody
  )(runs, i, lang);
  return `${messageHead(localTime(i.nowMs, i.zone).hm, lang)}${firstCapital(
    body.filter(Boolean).join(' ')
  )}`;
}
