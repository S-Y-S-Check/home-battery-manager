import { messageHead } from '../app-name';
import { BRAND_LABELS } from '../protocol/brands';
import type { BrandId } from '../types';
import {
  BATTERY_MODELS,
  guessModels,
  modelById,
  OTHER_MODEL,
  readBatteryModel,
} from './battery-models';
import { pick, type TextLang } from './text-lang';

/**
 * 0.6.7: which batteries this app was tested with, in one place, for the
 * pairing, the page, the diagnostics and the tables of the README.
 *
 * - tested: one Sunpura S2400 on its own, the battery the app was built
 *   and measured on, with the firmware the app ran on (0.7.1);
 * - untested: every other Sunpura model, an unknown model, batteries that
 *   work together (Master and Slaves), and other or unknown firmware;
 * - unsupported: the other brands the connection can talk to. The plans,
 *   limits and charge tables were made for Sunpura.
 *
 * The maker asks the same (integration document of 22-12-2026, page 5):
 * keep the S2400 as the reference; other models, firmware versions and
 * parallel installations need their own tests before they are called
 * supported.
 *
 * Whatever is not tested asks for one tick ("I accept the risk") before
 * Live is started; the tick belongs to one `subject` (this model, this
 * brand), so another untested model asks again.
 *
 * What the words say everywhere (the owner, 25-12-2026): only
 * the S2400 was really tested, another model is at your own risk, and other
 * brands on the same platform are only considered once the app is tuned as
 * well as possible for Sunpura. They may be steered in Live, after that.
 *
 * Pure: no Homey, no clock, no I/O.
 */

export type SupportStatus = 'tested' | 'untested' | 'unsupported';

/** Why: `single` is the tested case, the others name what differs. */
export type SupportReason =
  'single' | 'model' | 'unknown' | 'firmware' | 'parallel' | 'brand';

export const TESTED_BRAND: BrandId = 'sunpura';
export const TESTED_MODEL = 'S2400';
/**
 * The firmware this app really ran on, and no other. Until 0.7.0 every version
 * that starts with 1.4.9.9 counted, and one that was not known. The battery had
 * 1.4.9.9.9.2.212 until 19-11-2026, ten days before this app: that was another
 * program. The maker's document names 1.4.9.9.9.4.0, 1.4.9.10.1 and 1.9.3.10.5:
 * never tried.
 */
export const TESTED_FIRMWARES: readonly string[] = ['1.4.9.9.9.3.8'];
/**
 * The improved S2400, sold since 19-11-2026 (Consumentenbond, 2-12-2026), by
 * the software version in the manufacturer's app. This app cannot read it.
 */
const IMPROVED_VERSION = '6.31-1.20';

/** "1.4.9.9.9.3.8" → "1.4.9.9"; null when it is no such number. */
export function firmwareFamily(firmware: unknown): string | null {
  const m =
    typeof firmware === 'string'
      ? /^\s*(\d+\.\d+\.\d+\.\d+)(?:\.|\s*$)/.exec(firmware)
      : null;
  return m === null ? null : m[1]!;
}

export interface SupportInput {
  /** The device setting; `other` = another brand, or never filled in. */
  brand: BrandId;
  /**
   * 0.7.1: the user said this brand (pairing, or the settings of the battery in
   * Homey). Then `other` is another brand, whatever model is chosen later.
   */
  brandSaid?: boolean;
  /** A model id, `other` (said: another one, or not known), or null. */
  model: string | null;
  /** As the battery reports it; absent or unreadable is not known. */
  firmware?: string | null;
  /** It works together with other batteries (Master and Slaves). */
  parallel?: boolean;
}

export interface Support {
  status: SupportStatus;
  reason: SupportReason;
  brand: BrandId;
  /** The model's name ("U6000 AC Pro"), or null when it is not known. */
  model: string | null;
  /** The firmware, only when that is the reason; null then: not known. */
  firmware: string | null;
  /** What a tick is given for; another subject asks again. */
  subject: string;
}

export function supportOf(input: SupportInput): Support {
  const known = modelById(input.model);
  const out = (
    status: SupportStatus,
    reason: SupportReason,
    subject: string,
    firmware: string | null = null
  ): Support => ({
    status,
    reason,
    brand: input.brand,
    model: known?.name ?? null,
    firmware,
    subject,
  });
  // `other` is also what the brand says when nobody ever filled it in: with
  // one of the Sunpura models chosen, the model tells the brand.
  const otherBrand =
    input.brand !== TESTED_BRAND &&
    (input.brand !== 'other' ||
      input.brandSaid === true ||
      input.model === OTHER_MODEL);
  if (otherBrand) return out('unsupported', 'brand', `brand:${input.brand}`);
  if (known === null) return out('untested', 'unknown', 'model:?');
  if (known.id !== TESTED_MODEL) {
    return out('untested', 'model', `model:${known.id}`);
  }
  if (input.parallel === true) {
    return out('untested', 'parallel', `model:${known.id}/parallel`);
  }
  const firmware = firmwareSaid(input.firmware);
  if (firmware === null || !TESTED_FIRMWARES.includes(firmware)) {
    // One tick per family, as before 0.7.1: not again at every small update.
    const family = firmware === null ? '?' : firmwareFamily(firmware);
    return out(
      'untested',
      'firmware',
      `model:${known.id}/firmware:${family ?? firmware}`,
      firmware
    );
  }
  return out('tested', 'single', `model:${known.id}`);
}

/** A version is text with a digit in it; anything else says nothing. */
function firmwareSaid(raw: unknown): string | null {
  const text = typeof raw === 'string' ? raw.trim() : '';
  return /\d/.test(text) ? text : null;
}

/**
 * 0.7.1: behind a brand and a model in a list, before the battery itself is
 * known (the pairing, the README): as if it has the firmware the app ran on.
 * Once it answers, its own firmware counts.
 */
export const listedSupport = (brand: BrandId, model: string | null): Support =>
  supportOf({ brand, model, firmware: TESTED_FIRMWARES[0] });

/** Where the app has the model from, for tab System. */
export type ModelSource = 'chosen' | 'name' | 'capacity' | null;

export interface ModelFacts {
  brand: BrandId;
  /** Kept with the battery itself (pairing or tab Settings). */
  own: unknown;
  /** The choice on tab Settings from before it was kept per battery. */
  tab: unknown;
  /** The device setting "Model": typed, or what the battery reports. */
  reported: unknown;
  /** The capacity the plan counts with; null = never saved by the user. */
  capKwh: number | null;
}

const plainName = (s: string): string =>
  s
    .toUpperCase()
    .replace(/[^A-Z0-9]/g, '')
    .replace(/^SUNPURA/, '');

/**
 * Which model this is, as far as the app can tell. A choice of the user
 * goes first. Then the device setting, when it holds the name of a model.
 * What a battery reports there is the code of its network module: the
 * S2400 and a battery of another brand both say GTSW0000, so that code
 * proves nothing and is skipped. Then, for a Sunpura, a capacity that fits
 * one model only (7.2 kWh: a S2400 with three modules), so an install of
 * before 0.5.7 is not asked for what it already told.
 */
export function modelOf(f: ModelFacts): {
  model: string | null;
  from: ModelSource;
} {
  const chosen = readBatteryModel(f.own) ?? readBatteryModel(f.tab);
  if (chosen !== null) return { model: chosen, from: 'chosen' };
  const name = typeof f.reported === 'string' ? plainName(f.reported) : '';
  const named = BATTERY_MODELS.find(m => plainName(m.id) === name);
  if (named !== undefined) return { model: named.id, from: 'name' };
  // "S9999": it names a model, only not one the app knows.
  if (/^[A-Z]\d{4}/.test(name)) return { model: OTHER_MODEL, from: 'name' };
  if (f.brand === TESTED_BRAND && f.capKwh !== null) {
    const fits = guessModels(f.capKwh);
    if (fits.length === 1) return { model: fits[0]!, from: 'capacity' };
  }
  return { model: null, from: null };
}

/** "I accept the risk", as it is kept with the battery. */
export interface RiskAccepted {
  subject: string;
  status: SupportStatus;
  brand: string;
  model: string | null;
  /** ISO time. */
  at: string;
  /** The version of the app at that moment. */
  app: string | null;
}

/** What the app keeps with each battery (device store, `SUPPORT_KEY`). */
export interface SupportKept {
  model: string | null;
  /** 0.7.1: the brand the user said himself; null = never, or not known. */
  brand: BrandId | null;
  parallel: boolean;
  risk: RiskAccepted | null;
}

export const SUPPORT_KEY = 'support';

const isObj = (v: unknown): v is Record<string, unknown> =>
  typeof v === 'object' && v !== null && !Array.isArray(v);
const textOr = (v: unknown): string | null =>
  typeof v === 'string' && v !== '' ? v : null;

export function readSupportKept(raw: unknown): SupportKept {
  const o = isObj(raw) ? raw : {};
  const r = isObj(o.risk) ? o.risk : {};
  const subject = textOr(r.subject);
  const at = textOr(r.at);
  const brand = textOr(o.brand);
  return {
    model: readBatteryModel(o.model),
    // Before 0.7.1 only the tick told that somebody chose "Other".
    brand:
      brand !== null && Object.hasOwn(BRAND_LABELS, brand)
        ? (brand as BrandId)
        : at !== null && subject === 'brand:other'
          ? 'other'
          : null,
    parallel: o.parallel === true,
    risk:
      subject === null || at === null
        ? null
        : {
            subject,
            status: r.status === 'unsupported' ? 'unsupported' : 'untested',
            brand: textOr(r.brand) ?? 'other',
            model: textOr(r.model),
            at,
            app: textOr(r.app),
          },
  };
}

export function riskFor(
  s: Support,
  atMs: number,
  app: string | null
): RiskAccepted {
  return {
    subject: s.subject,
    status: s.status,
    brand: s.brand,
    model: s.model,
    at: new Date(atMs).toISOString(),
    app,
  };
}

/** Is the tick still to be set for this battery as it is now? */
export function mustAccept(s: Support, risk: RiskAccepted | null): boolean {
  return s.status !== 'tested' && risk?.subject !== s.subject;
}

const BADGE: Record<SupportStatus, { nl: string; en: string }> = {
  tested: { nl: 'getest', en: 'tested' },
  untested: { nl: 'niet getest', en: 'not tested' },
  unsupported: { nl: 'niet ondersteund', en: 'not supported' },
};

/** The word behind a model or a brand. */
export function supportBadge(status: SupportStatus, lang: TextLang): string {
  return BADGE[status][lang === 'en' ? 'en' : 'nl'];
}

/** "Sunpura S4800", "Lunergy", "Sunpura, model onbekend". */
export function supportName(s: Support, lang: TextLang): string {
  if (s.reason === 'brand') {
    return s.brand === 'other'
      ? pick(lang, 'Ander merk', 'Another brand')
      : BRAND_LABELS[s.brand];
  }
  if (s.model !== null) return `Sunpura ${s.model}`;
  return s.brand === TESTED_BRAND
    ? pick(lang, 'Sunpura, model onbekend', 'Sunpura, model unknown')
    : pick(lang, 'Merk en model onbekend', 'Brand and model unknown');
}

export interface SupportText {
  title: string;
  /** What is known, what is not, and what to do; in this order. */
  known: string;
  unknown: string;
  advice: string;
  /** The words beside the tick. */
  tick: string;
  /** 0.7.1: the same in short, in the question of Live after the tick. */
  live: string;
}

/** "an S4800", "a U6000" (as it is said aloud). */
const an = (model: string, first = false): string =>
  (/^[SFLMNRX]/.test(model) ? 'an ' : 'a ').replace('a', first ? 'A' : 'a') +
  model;

/** The explanation with the tick; null for the tested battery. */
export function supportText(s: Support, lang: TextLang): SupportText | null {
  const say = (nl: string, en: string): string => pick(lang, nl, en);
  if (s.reason === 'single') return null;
  if (s.reason === 'brand') {
    const named = s.brand !== 'other';
    const brand = BRAND_LABELS[s.brand];
    return {
      title: named
        ? say(
            `Een accu van ${brand} wordt niet ondersteund`,
            `A battery of ${brand} is not supported`
          )
        : say(
            'Een accu van een ander merk wordt niet ondersteund',
            'A battery of another brand is not supported'
          ),
      known: say(
        'Dit weten we: alleen de Sunpura S2400 is echt getest. Sommige accu’s van andere merken praten dezelfde taal op het thuisnetwerk. Daarom kun je hem wel toevoegen, op eigen risico.',
        'What we know: only the Sunpura S2400 was really tested. Some batteries of other brands speak the same language on the home network. That is why you can add it, at your own risk.'
      ),
      unknown: say(
        'Dit weten we niet: of het plan voor jouw accu klopt. De plannen, grenzen en laadtabellen van deze app zijn gemaakt voor Sunpura. Hij kan op een verkeerd moment of met een verkeerd vermogen laden of ontladen.',
        'What we do not know: whether the plan is right for your battery. The plans, limits and charge tables of this app were made for Sunpura. It may charge or discharge at the wrong moment or with the wrong power.'
      ),
      advice:
        say(
          'De app AECC Battery is voor deze accu de betere keuze. Gebruik niet beide apps tegelijk.',
          'The app AECC Battery is the better choice for this battery. Do not use both apps at the same time.'
        ) +
        ' ' +
        otherBrandsLater(lang) +
        (named
          ? ''
          : ' ' +
            say(
              'Is het toch een Sunpura? Kies dan dat merk (later kan dat in Homey, bij de instellingen van de accu).',
              'Is it a Sunpura after all? Then choose that brand (later you can do that in Homey, in the settings of the battery).'
            )),
      tick: say(
        'Ik weet dat deze accu niet ondersteund wordt en ik accepteer het risico.',
        'I know this battery is not supported and I accept the risk.'
      ),
      live:
        say(
          `Alleen de Sunpura S2400 is echt getest met deze app. Een accu van ${named ? brand : 'een ander merk'} laten sturen doe je op eigen risico.`,
          `Only the Sunpura S2400 was really tested with this app. Letting it steer a battery of ${named ? brand : 'another brand'} is at your own risk.`
        ) +
        ' ' +
        otherBrandsLater(lang),
    };
  }
  const known = say(
    'Dit weten we: alleen de Sunpura S2400 is echt getest. De app is gemaakt met één losse, van de eerste uitvoering.',
    'What we know: only the Sunpura S2400 was really tested. The app was built with one on its own, of the first version.'
  );
  const wrong = say(
    'Hij kan dus op een verkeerd moment of met een verkeerd vermogen laden of ontladen.',
    'So it may charge or discharge at the wrong moment or with the wrong power.'
  );
  const advice = say(
    'Ons advies: laat de app eerst een paar dagen meekijken in Schaduw en vergelijk wat je ziet met de app van de fabrikant. Sturen begint pas als jij Live aanzet.',
    'Our advice: first let the app watch in Shadow for a few days and compare what you see with the manufacturer’s app. Steering starts only when you switch Live on.'
  );
  const tick = say(
    'Ik weet dat deze accu niet getest is en ik accepteer het risico.',
    'I know this battery is not tested and I accept the risk.'
  );
  if (s.reason === 'unknown') {
    return {
      title: say(
        'De app weet niet welk model accu dit is',
        'The app does not know which battery model this is'
      ),
      known:
        known +
        ' ' +
        say(
          'Heb je een S2400, kies die dan als model: heeft hij de firmware die getest is, dan is dit vinkje niet nodig.',
          'If you have an S2400, choose it as the model: when it has the firmware that was tested, this tick is not needed.'
        ),
      unknown:
        say(
          'Dit weten we niet: of de app een ander model goed uitleest, of het een opdracht goed opvolgt en of de grenzen voor laden en ontladen kloppen.',
          'What we do not know: whether the app reads another model correctly, whether it follows a command correctly and whether the limits for charging and discharging are right.'
        ) +
        ' ' +
        wrong,
      advice,
      // "I know it is not tested" is more than anybody knows here.
      tick: say(
        'De app kent het model van mijn accu niet, dus misschien is het niet getest, en ik accepteer het risico.',
        'The app does not know the model of my battery, so it may not be tested, and I accept the risk.'
      ),
      live: say(
        'De app weet niet welk model accu dit is. Alleen de S2400 is echt getest; een ander model laten sturen doe je op eigen risico.',
        'The app does not know which battery model this is. Only the S2400 was really tested; letting it steer another model is at your own risk.'
      ),
    };
  }
  if (s.reason === 'firmware') {
    const ran = TESTED_FIRMWARES.join(lang === 'en' ? ' and ' : ' en ');
    const none = s.firmware === null;
    return {
      title: none
        ? say(
            'De app weet niet welke firmware deze S2400 heeft',
            'The app does not know which firmware this S2400 has'
          )
        : say(
            'Deze firmware van de S2400 is niet getest met deze app',
            'This firmware of the S2400 is not tested with this app'
          ),
      known:
        known +
        ' ' +
        say(
          `Dat was met firmware (de software in de accu) ${ran}.`,
          `That was with firmware (the software inside the battery) ${ran}.`
        ) +
        ' ' +
        (none
          ? say(
              'Welke jouw accu heeft, is nog niet bekend.',
              'Which one your battery has is not known yet.'
            )
          : say(
              `Jouw accu meldt ${s.firmware}.`,
              `Your battery reports ${s.firmware}.`
            )),
      unknown:
        say(
          'Dit weten we niet: of de accu met andere firmware dezelfde gegevens geeft en een opdracht hetzelfde uitvoert.',
          'What we do not know: whether the battery gives the same data with other firmware and carries out a command in the same way.'
        ) +
        ' ' +
        wrong,
      advice,
      tick: none
        ? say(
            'De app kent de firmware van mijn accu niet, dus misschien is die niet getest, en ik accepteer het risico.',
            'The app does not know the firmware of my battery, so it may not be tested, and I accept the risk.'
          )
        : tick,
      live:
        say(
          `De S2400 is alleen getest met firmware ${ran}.`,
          `The S2400 was only tested with firmware ${ran}.`
        ) +
        ' ' +
        (none
          ? say(
              'Welke jouw accu heeft, weet de app niet: hem laten sturen doe je op eigen risico.',
              'The app does not know which one your battery has: letting it steer is at your own risk.'
            )
          : say(
              `Jouw accu meldt ${s.firmware}: hem laten sturen doe je op eigen risico.`,
              `Your battery reports ${s.firmware}: letting it steer is at your own risk.`
            )),
    };
  }
  if (s.reason === 'parallel') {
    return {
      title: say(
        'Accu’s die samenwerken (Master en Slave) zijn niet getest met deze app',
        'Batteries that work together (Master and Slave) are not tested with this app'
      ),
      known,
      unknown:
        say(
          'Dit weten we niet: hoe een Slave een opdracht van de app opvolgt, en of de laadstand en het vermogen van alles samen kloppen.',
          'What we do not know: how a Slave follows a command from the app, and whether the charge and the power of everything together are right.'
        ) +
        ' ' +
        wrong,
      advice,
      tick,
      live: say(
        'Alleen een losse S2400 is echt getest met deze app. Accu’s die samenwerken (Master en Slave) laten sturen doe je op eigen risico.',
        'Only an S2400 on its own was really tested with this app. Letting it steer batteries that work together (Master and Slave) is at your own risk.'
      ),
    };
  }
  const m = s.model ?? '?';
  return {
    title: say(
      `Een ${m} is niet getest met deze app`,
      `${an(m, true)} is not tested with this app`
    ),
    known:
      known +
      ' ' +
      say(
        `Een ${m} is ook van Sunpura, maar je gebruikt hem met deze app op eigen risico. Wat de app over hem weet, staat op de productpagina van de fabrikant.`,
        `${an(m, true)} is also a Sunpura, but you use it with this app at your own risk. What the app knows about it comes from the manufacturer’s product page.`
      ),
    unknown:
      say(
        `Dit weten we niet: of de app een ${m} goed uitleest, of hij een opdracht goed opvolgt en of de grenzen voor laden en ontladen kloppen.`,
        `What we do not know: whether the app reads ${an(m)} correctly, whether it follows a command correctly and whether the limits for charging and discharging are right.`
      ) +
      ' ' +
      wrong,
    advice,
    tick,
    live: say(
      `Alleen de S2400 is echt getest met deze app. Een ${m} laten sturen doe je op eigen risico.`,
      `Only the S2400 was really tested with this app. Letting it steer ${an(m)} is at your own risk.`
    ),
  };
}

/** 0.7.1 (owner, 25-12-2026): what others may expect, and when. */
const otherBrandsLater = (lang: TextLang): string =>
  pick(
    lang,
    'Andere merken op hetzelfde platform worden pas overwogen als deze app voor Sunpura zo goed mogelijk is afgesteld.',
    'Other brands on the same platform will only be considered once this app is tuned as well as possible for Sunpura.'
  );

/** 0.7.1: what "tested" is about, and what the app cannot see. */
function testedNote(lang: TextLang): string {
  const ran = TESTED_FIRMWARES.join(lang === 'en' ? ' or ' : ' of ');
  return pick(
    lang,
    `Getest is de eerste uitvoering van de S2400, met firmware (de software in de accu) ${ran}. De verbeterde uitvoering is niet getest, en de app kan niet zien welke je hebt: in de app van de fabrikant staat bij de verbeterde softwareversie ${IMPROVED_VERSION}.`,
    `The first version of the S2400 was tested, with firmware (the software inside the battery) ${ran}. The improved version was not, and the app cannot see which one you have: in the manufacturer’s app the improved one shows software version ${IMPROVED_VERSION}.`
  );
}

/** What is not known about the battery, as one sentence of that message. */
function askWhy(s: Support, lang: TextLang): string {
  if (s.reason === 'unknown') {
    return pick(
      lang,
      'De app weet niet welk model accu dit is.',
      'The app does not know which battery model this is.',
      'De app weet niet welk model accu dit is, en stuurt liever niet op de gok.',
      'The app does not know which battery model this is, and would rather not steer on a guess.'
    );
  }
  if (s.reason === 'firmware' && s.firmware === null) {
    return pick(
      lang,
      'De app weet niet welke firmware deze S2400 heeft.',
      'The app does not know which firmware this S2400 has.',
      'De app weet niet welke firmware deze S2400 heeft, en stuurt liever niet op de gok.',
      'The app does not know which firmware this S2400 has, and would rather not steer on a guess.'
    );
  }
  if (s.reason === 'firmware') {
    return pick(
      lang,
      'Deze app is niet getest met de firmware van deze S2400.',
      'This app has not been tested with the firmware of this S2400.',
      'Met de firmware van deze S2400 heeft deze app nog geen proefrit gemaakt (niet getest dus).',
      'This app has never taken the firmware of this S2400 for a test drive (so: not tested).'
    );
  }
  if (s.reason === 'parallel') {
    return pick(
      lang,
      'Deze app is niet getest met accu’s die samenwerken (Master en Slave).',
      'This app has not been tested with batteries that work together (Master and Slave).',
      'Met accu’s die samenwerken (Master en Slave) heeft deze app nog geen proefrit gemaakt (niet getest dus).',
      'This app has never taken batteries that work together (Master and Slave) for a test drive (so: not tested).'
    );
  }
  const other = s.brand === 'other';
  const nl = `accu van ${other ? 'een ander merk' : BRAND_LABELS[s.brand]} wordt niet ondersteund.`;
  const art = !other && /^[AO]/.test(BRAND_LABELS[s.brand]) ? 'An' : 'A';
  const en = other
    ? 'battery of another brand is not supported.'
    : `${BRAND_LABELS[s.brand]} battery is not supported.`;
  return pick(
    lang,
    `Een ${nl}`,
    `${art} ${en}`,
    `Deze app is gemaakt voor Sunpura; een ${nl}`,
    `This app was made for Sunpura; ${art.toLowerCase()} ${en}`
  );
}

/** Live asked for without the tick: for the timeline and the flow. */
export function liveAskText(s: Support, lang: TextLang): string {
  const m = s.model ?? '?';
  // A model: the reason goes on behind "not on yet" in the playful tone.
  const why =
    s.reason === 'model'
      ? pick(
          lang,
          `. Deze app is niet getest met een ${m}.`,
          `. This app has not been tested with ${an(m)}.`,
          `: met een ${m} heeft deze app nog geen proefrit gemaakt (niet getest dus).`,
          `: this app has never taken ${an(m)} for a test drive (so: not tested).`
        )
      : `. ${askWhy(s, lang)}`;
  const nl =
    'Zet Live één keer aan in de app (tab Sturing): daar lees je wat dat betekent en zet je een vinkje. Uit en Schaduw werken gewoon.';
  const en =
    'Switch Live on once in the app (Steering tab): there you can read what that means and tick the box. Off and Shadow work as usual.';
  return `${messageHead(null, lang)}${pick(
    lang,
    'Live staat nog niet aan',
    'Live is not on yet'
  )}${why} ${pick(lang, nl, en, `${nl} ⚠️`, `${en} ⚠️`)}`;
}

/** The answer in the first moments after a start of the app. */
export function liveStartingText(lang: TextLang): string {
  return `${messageHead(null, lang)}${pick(
    lang,
    'Live staat nog niet aan: de app is net gestart en ziet je accu nog niet. Probeer het over een minuut opnieuw.',
    'Live is not on yet: the app has just started and does not see your battery yet. Try again in a minute.',
    'Rustig aan: de app heeft net z’n ogen open en ziet je accu nog niet. Live staat dus nog niet aan; probeer het over een minuut opnieuw. ⏰',
    'Easy does it: the app has only just opened its eyes and does not see your battery yet. So Live is not on yet; try again in a minute. ⏰'
  )}`;
}

/** Everything the page and the pairing show about one battery. */
export interface SupportView extends Partial<SupportText> {
  status: SupportStatus;
  reason: SupportReason;
  badge: string;
  name: string;
  subject: string;
  /** 0.7.1: only for the tested battery: what "tested" is about. */
  note?: string;
  /** The tick is still to be set. */
  ask: boolean;
  /** When it was set for this subject, and with which version. */
  accepted: { at: string; app: string | null } | null;
}

export function supportView(
  s: Support,
  risk: RiskAccepted | null,
  lang: TextLang
): SupportView {
  const ask = mustAccept(s, risk);
  return {
    status: s.status,
    reason: s.reason,
    badge: supportBadge(s.status, lang),
    name: supportName(s, lang),
    subject: s.subject,
    ...(supportText(s, lang) ?? { note: testedNote(lang) }),
    ask,
    accepted:
      s.status === 'tested' || ask || risk === null
        ? null
        : { at: risk.at, app: risk.app },
  };
}
