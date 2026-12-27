import { messageHead } from '../app-name';
import { decimalText } from './amount';
import { wText } from './group-text';
import { localTime } from './planner';
import { price } from './reasons';
import { pick, type TextLang } from './text-lang';
import { longWhen } from './words';

/**
 * 0.6.10: the weather in the messages of the app. Eight sentences go into the
 * plan message (at most one in a message, `weather-plan.ts`), eight are a
 * message of their own (kind "weather", `weather-own.ts`). Each in two
 * languages and two tones, word for word as the owner decided them; here one
 * emoji in the plain tone as well.
 *
 * Pure: no Homey, no clock. When each may be said is decided elsewhere.
 */

const kwh = (v: number, lang: TextLang): string =>
  `${decimalText(v, 1, lang)} kWh`;
const pct = (v: number): string => `${Math.round(v)} %`;

/** "6,2 °C", "−1,5 °C": one decimal, with a real minus and never "−0,0". */
export const degrees = (v: number, lang: TextLang): string => {
  const r = Math.round(v * 10) / 10;
  return `${decimalText(r === 0 ? 0 : r, 1, lang).replace('-', '−')} °C`;
};

/**
 * Outside: whole degrees, "−3 °C"; between −1 and 1 with a decimal, so a
 * light frost does not read as 0.
 */
export const degreesOut = (v: number, lang: TextLang): string =>
  Math.abs(v) < 1 && Math.round(v * 10) !== 0
    ? degrees(v, lang)
    : `${String(Math.round(v) || 0).replace('-', '−')} °C`;

/** "02:00–04:00", from two local times. */
export interface Span {
  from: string;
  to: string;
}
const span = (s: Span): string =>
  `${s.from}–${s.to === '00:00' ? '24:00' : s.to}`;

/** "45 minuten", "1 uur en 15 minuten". */
function minutesText(min: number, lang: TextLang): string {
  const h = Math.floor(min / 60);
  const m = Math.round(min % 60);
  return [
    ...(h > 0
      ? [pick(lang, `${h} uur`, `${h} ${h === 1 ? 'hour' : 'hours'}`)]
      : []),
    ...(m > 0 || h === 0 ? [pick(lang, `${m} minuten`, `${m} minutes`)] : []),
  ].join(pick(lang, ' en ', ' and '));
}

// --- in the plan message ----------------------------------------------------

/** weer.morgen_grijs */
export const greyText = (
  x: { sunKwh: number; charge: Span; eur: number },
  lang: TextLang
): string => {
  const e = price(x.eur, lang);
  const s = kwh(x.sunKwh, lang);
  const w = span(x.charge);
  return pick(
    lang,
    `Morgen wordt het grijs, met maar ${s} zon. Daarom laadt de accu vannacht (${w}) uit het net, voor gemiddeld ${e} per kWh. ☁️`,
    `Tomorrow will be grey, with only ${s} of sun. So the battery tops up from the grid tonight ${w}, for ${e} per kWh on average. ☁️`,
    `Morgen blijft de zon in bed (${s}), dus tankt de accu vannacht alvast ${w} bij uit het net, voor gemiddeld ${e} per kWh. ☁️`,
    `The sun is having a lie-in tomorrow (${s}), so the battery tops up from the grid tonight ${w}, for ${e} per kWh on average. ☁️`
  );
};

/** weer.morgen_zonnig */
export const sunnyText = (x: { sunKwh: number }, lang: TextLang): string => {
  const s = kwh(x.sunKwh, lang);
  return pick(
    lang,
    `Morgen komt er veel zon: ${s}. Daarom laadt de accu vannacht niet uit het net, zodat er plek is voor de zon. ☀️`,
    `Plenty of sun tomorrow: ${s}. So the battery does not charge from the grid tonight, to leave room for the sun. ☀️`,
    `Morgen zet de zon haar beste beentje voor (${s}), dus houdt de accu vannacht een plekje vrij voor gratis zonnestroom. ☀️`,
    `The sun is putting its best foot forward tomorrow (${s}), so the battery is saving some room tonight for free sunshine. ☀️`
  );
};

/** weer.dag_terugblik; `soc`: only when the sun made the difference. */
export function lookBackText(
  x: {
    gotKwh: number;
    wantKwh: number;
    soc?: { now: number; planned: number } | null;
  },
  lang: TextLang
): string {
  const share = pct((x.gotKwh / x.wantKwh) * 100);
  const got = decimalText(x.gotKwh, 1, lang);
  const want = kwh(x.wantKwh, lang);
  const more = x.gotKwh > x.wantKwh;
  const first = more
    ? pick(
        lang,
        `De zon viel vandaag mee: ${got} kWh, terwijl er ${want} verwacht was (${share}).`,
        `The sun did better than expected today: ${got} kWh, while ${want} was expected (${share}).`,
        `De zon maakte vandaag overuren: ${got} kWh, terwijl er ${want} verwacht was (${share}).`,
        `The sun put in some overtime today: ${got} kWh, while ${want} was expected (${share}).`
      )
    : pick(
        lang,
        `De zon viel vandaag tegen: ${got} van de verwachte ${want} (${share}).`,
        `The sun was disappointing today: ${got} of the expected ${want} (${share}).`,
        `De zon had vandaag een luie dag: ${got} van de verwachte ${want} (${share}).`,
        `The sun had a lazy day today: ${got} of the expected ${want} (${share}).`
      );
  const then = x.soc
    ? ` ${pick(
        lang,
        `Daardoor staat de accu op ${pct(x.soc.now)} in plaats van ${pct(x.soc.planned)}.`,
        `That is why the battery is at ${pct(x.soc.now)} instead of ${pct(x.soc.planned)}.`,
        `Daardoor staat de accu op ${pct(x.soc.now)} in plaats van ${pct(x.soc.planned)}.`,
        `That’s why the battery is at ${pct(x.soc.now)} instead of ${pct(x.soc.planned)}.`
      )}`
    : '';
  return `${first}${then} ${more ? '☀️' : '☁️'}`;
}

/** The next charge from the grid and what the cold does to it. */
export interface ColdCharge {
  cellC: number;
  /** The most it takes in the cold (W). */
  slowW: number;
  /** Null: the plan does not charge from the grid. */
  block: {
    /** Starts at night: "vannacht"; else the time, and tomorrow or not. */
    night: boolean;
    /** It is charging already: "nu", not a time that has passed. */
    now?: boolean;
    hm: string;
    tomorrow: boolean;
    /** Minutes at `slowW`; null = the whole block. */
    slowMin: number | null;
    /** The power after that, or without the cold (W). */
    fullW: number;
  } | null;
}

/** weer.koude_accu */
export function coldBatteryText(x: ColdCharge, lang: TextLang): string {
  const c = degrees(x.cellC, lang);
  const slow = wText(x.slowW, lang);
  const b = x.block;
  if (b === null) {
    return pick(
      lang,
      `De accu is koud (${c}) en kan nu met hooguit ${slow} laden. 🥶`,
      `The battery is cold (${c}) and can charge at no more than ${slow} now. 🥶`,
      `Brrr, de accu is maar ${c}. Harder laden dan ${slow} zit er nu niet in. 🥶`,
      `Brrr, the battery is only ${c}. Charging faster than ${slow} is not on the cards right now. 🥶`
    );
  }
  const full = wText(b.fullW, lang);
  const when = b.now
    ? 'nu'
    : b.night
      ? 'vannacht'
      : `${b.tomorrow ? 'morgen ' : ''}om ${b.hm}`;
  const whenEn = b.now
    ? 'now'
    : b.night
      ? 'tonight'
      : `${b.tomorrow ? 'tomorrow ' : ''}at ${b.hm}`;
  if (b.slowMin === null) {
    return pick(
      lang,
      `De accu is koud (${c}) en laadt ${when} trager: met ${slow} in plaats van ${full}. Het plan houdt er rekening mee. 🥶`,
      `The battery is cold (${c}) and will charge more slowly ${whenEn}: at ${slow} instead of ${full}. The plan takes that into account. 🥶`,
      b.night && !b.now
        ? `Brrr, de accu is maar ${c}. Hij blijft vannacht traag laden, met ${slow} in plaats van ${full}. Het plan houdt er rekening mee. 🥶`
        : `Brrr, de accu is maar ${c}. Hij laadt ${when} traag, met ${slow} in plaats van ${full}. Het plan houdt er rekening mee. 🥶`,
      `Brrr, the battery is only ${c}. It will take its time charging ${whenEn}, at ${slow} instead of ${full}. The plan takes that into account. 🥶`
    );
  }
  const long = minutesText(b.slowMin, lang);
  return pick(
    lang,
    `De accu is koud (${c}) en laadt ${when} eerst trager: ${long} met ${slow}, daarna met ${full}. Het plan houdt er rekening mee. 🥶`,
    `The battery is cold (${c}) and will charge more slowly at first ${whenEn}: ${long} at ${slow}, then at ${full}. The plan takes that into account. 🥶`,
    `Brrr, de accu is maar ${c}. Hij komt traag op gang: ${long} met ${slow}, daarna met ${full}. Het plan houdt er rekening mee. 🥶`,
    `Brrr, the battery is only ${c}. It’s slow to get going: ${long} at ${slow}, then at ${full}. The plan takes that into account. 🥶`
  );
}

/** weer.koud_verbruik */
export const coldUseText = (
  x: { tempC: number; kwh: number },
  lang: TextLang
): string => {
  const c = degreesOut(x.tempC, lang);
  const k = kwh(x.kwh, lang);
  return pick(
    lang,
    `Morgen wordt het koud (gemiddeld ${c}). Het huis gebruikt naar verwachting ${k} meer; het plan houdt er rekening mee. 🥶`,
    `It will be cold tomorrow (${c} on average). The house is expected to use ${k} more; the plan takes that into account. 🥶`,
    `Morgen een extra trui aan (gemiddeld ${c}): het huis vraagt naar verwachting ${k} meer en het plan telt dat al mee. 🥶`,
    `Time for an extra jumper tomorrow (${c} on average): the house is expected to ask for ${k} more, and the plan already counts that in. 🥶`
  );
};

/** weer.mist; `waits`: the plan does not charge from the grid before it. */
export function fogText(
  x: { untilHm: string; sunKwh: number; mostly: Span; waits: boolean },
  lang: TextLang
): string {
  const k = kwh(x.sunKwh, lang);
  const w = span(x.mostly);
  const end = x.waits
    ? pick(
        lang,
        '; het plan wacht daarop',
        '; the plan waits for it',
        '; het plan wacht er geduldig op',
        '; the plan is waiting patiently'
      )
    : '';
  return pick(
    lang,
    `Vanochtend is het mistig tot ongeveer ${x.untilHm}. Daarna komt er nog ${k} zon, vooral ${w}${end}. 🌫️`,
    `It is foggy this morning until about ${x.untilHm}. After that another ${k} of sun is expected, mostly ${w}${end}. 🌫️`,
    `De zon houdt de gordijnen nog even dicht: mist tot ongeveer ${x.untilHm}. Daarna komt er nog ${k}, vooral ${w}${end}. 🌫️`,
    `The sun still has its curtains drawn: fog until about ${x.untilHm}. After that another ${k} is on its way, mostly ${w}${end}. 🌫️`
  );
}

/** weer.accu_vol_zon; `eur` null: what feeding in gives is not known. */
export function fullOfSunText(
  x: { hm: string; restKwh: number; lost: boolean; eur: number | null },
  lang: TextLang
): string {
  const k = `± ${kwh(x.restKwh, lang)}`;
  if (x.lost) {
    return pick(
      lang,
      `Zonnige dag: de accu is om ${x.hm} vol. De rest van de zon, ${k}, past er niet meer bij en gaat verloren. ☀️`,
      `Sunny day: the battery is full at ${x.hm}. It cannot store the rest of the sun, ${k}, and that is lost. ☀️`,
      `Om ${x.hm} heeft de accu z’n buikje al vol. De rest van de zon (${k}) past er niet meer bij en gaat helaas verloren. ☀️`,
      `By ${x.hm} the battery has already eaten its fill. The rest of the sun (${k}) won’t fit and sadly goes to waste. ☀️`
    );
  }
  const e = x.eur === null ? '' : `${price(x.eur, lang)} per kWh`;
  const [nl, en, nlFun, enFun] = e
    ? [` voor ${e}`, ` for ${e}`, `, voor ${e}`, `, for ${e}`]
    : ['', '', '', ''];
  return pick(
    lang,
    `Zonnige dag: de accu is om ${x.hm} vol. De rest van de zon, ${k}, gaat naar het net${nl}. ☀️`,
    `Sunny day: the battery is full at ${x.hm}. The rest of the sun, ${k}, goes to the grid${en}. ☀️`,
    `Om ${x.hm} heeft de accu z’n buikje al vol. De rest van de zon (${k}) gaat het net op${nlFun}. ☀️`,
    `By ${x.hm} the battery has already eaten its fill. The rest of the sun (${k}) goes to the grid${enFun}. ☀️`
  );
}

/** weer.negatieve_prijs_zon; `eur`: the whole price the user pays. */
export function negativePriceText(
  x: { span: Span; eur: number },
  lang: TextLang
): string {
  const w = span(x.span);
  const e = `${price(x.eur, lang)} per kWh`;
  const zero = !/[1-9]/.test(x.eur.toFixed(2));
  return pick(
    lang,
    `Morgen ${w} is er zon en is de stroomprijs ${zero ? e : `negatief (${e})`}. De accu levert ’s ochtends, zodat hij daarna kan laden. 💶`,
    `Tomorrow ${w} there is sun and the electricity price is ${zero ? e : `negative (${e})`}. The battery discharges in the morning, so that it can charge later. 💶`,
    `${zero ? 'Morgen krijg je stroom voor nop' : 'Morgen betaalt het net jóú'}: ${w} is de prijs ${e}. De accu maakt er ’s ochtends alvast plaats voor. 💶`,
    `${zero ? 'Tomorrow there’s power for nothing' : 'Tomorrow the grid pays you for a change'}: ${w} the price is ${e}. The battery is already making room for it in the morning. 💶`
  );
}

// --- messages of their own --------------------------------------------------

const head = (lang: TextLang): string => messageHead(null, lang);

/**
 * weer.zon_valt_tegen. `edge`: the app counts with this number at the lowest,
 * so it was at most that.
 */
export const lessSunText = (
  x: { pct: number; edge: boolean },
  lang: TextLang
): string => {
  const p = pct(x.pct);
  const [only, onlyEn] = x.edge ? ['hooguit', 'at most'] : ['maar', 'only'];
  return `${head(lang)}${pick(
    lang,
    `Minder zon dan verwacht: het laatste uur ${only} ${p} van de verwachting. Het plan houdt er de komende 3 uur rekening mee. ☁️`,
    `Less sun than expected: ${onlyEn} ${p} of the forecast in the last hour. The plan takes that into account for the next 3 hours. ☁️`,
    `De wolken waren het weerbericht te slim af: het laatste uur kwam er ${only} ${p} van de verwachte zon. Het plan houdt er de komende 3 uur rekening mee. ☁️`,
    `The clouds outsmarted the weather forecast: ${onlyEn} ${p} of the expected sun turned up in the last hour. The plan takes that into account for the next 3 hours. ☁️`
  )}`;
};

/** weer.zon_meevaller; `edge`: the highest number the app counts with. */
export const moreSunText = (
  x: { pct: number; edge: boolean },
  lang: TextLang
): string => {
  const p = pct(x.pct);
  const [nl, en] = x.edge ? ['minstens ', 'at least '] : ['', ''];
  return `${head(lang)}${pick(
    lang,
    `Meer zon dan verwacht: het laatste uur ${nl}${p} van de verwachting. Het plan houdt er de komende 3 uur rekening mee. ☀️`,
    `More sun than expected: ${en}${p} of the forecast in the last hour. The plan takes that into account for the next 3 hours. ☀️`,
    `De zon heeft er zin in: het laatste uur gaf ze ${nl}${p} van de verwachting. Het plan rekent de komende 3 uur op wat extra’s. ☀️`,
    `The sun is in a good mood: it gave ${en}${p} of the forecast in the last hour. The plan counts on a little extra for the next 3 hours. ☀️`
  )}`;
};

/** weer.vorstnacht */
export const frostText = (
  x: { outC: number; cellC: number; hm: string },
  lang: TextLang
): string => {
  const o = degreesOut(x.outC, lang);
  const c = degrees(x.cellC, lang);
  return `${head(lang)}${pick(
    lang,
    `Vannacht vriest het (${o}). De accu koelt af tot ${c} rond ${x.hm} en laadt dan trager. 🥶`,
    `It will freeze tonight (${o}). The battery cools down to ${c} around ${x.hm} and charges more slowly then. 🥶`,
    `Vannacht vriest het (${o}) en daar wordt de accu niet vrolijk van: rond ${x.hm} is hij nog maar ${c} en laadt hij trager. 🥶`,
    `It will freeze tonight (${o}), and the battery isn’t thrilled about it: around ${x.hm} it’s down to ${c} and charges more slowly. 🥶`
  )}`;
};

/**
 * weer.accu_onder_nul. `hm` null: it is so now. `free`: the cold does not
 * hold the discharging of this battery back; else that is left out.
 */
export function belowZeroText(
  x: { cellC: number; hm: string | null; w: number; free: boolean },
  lang: TextLang
): string {
  const c = degrees(x.cellC, lang);
  const w = wText(x.w, lang);
  const now = x.hm === null;
  const [nl, en, nlFun, enFun] = x.free
    ? [
        '. Leveren werkt gewoon.',
        '. Discharging works as usual.',
        '; leveren werkt gewoon.',
        '; discharging works as usual.',
      ]
    : ['.', '.', '.', '.'];
  const isNl = now
    ? `de accu is onder nul (${c}). Laden gaat nu heel traag, met hooguit ${w}`
    : `de accu zakt rond ${x.hm} onder nul (${c}). Laden gaat dan heel traag, met hooguit ${w}`;
  const isEn = now
    ? `the battery is below zero (${c}). Charging is very slow now, at no more than ${w}`
    : `the battery drops below zero around ${x.hm} (${c}). Charging is very slow then, at no more than ${w}`;
  return `${head(lang)}${pick(
    lang,
    `Let op: ${isNl}${nl} 🥶`,
    `Please note: ${isEn}${en} 🥶`,
    `Let op: ${isNl}${nlFun} Een warmer plekje zou hem goed doen. 🥶`,
    `Heads up: ${isEn}${enFun} A warmer spot would do it good. 🥶`
  )}`;
}

/** weer.sneeuw */
export const snowText = (
  x: { hm: string; gotKwh: number; wantKwh: number },
  lang: TextLang
): string => {
  const got = decimalText(x.gotKwh, 1, lang);
  const want = kwh(x.wantKwh, lang);
  return `${head(lang)}${pick(
    lang,
    `Ligt er sneeuw op de panelen? Tot ${x.hm} kwam er maar ${got} van de verwachte ${want}, terwijl de lucht vrij helder was. ❄️`,
    `Is there snow on the panels? Until ${x.hm} only ${got} of the expected ${want} came in, while the sky was fairly clear. ❄️`,
    `Liggen je panelen onder een sneeuwdekentje te slapen? Tot ${x.hm} kwam er maar ${got} van de verwachte ${want}, terwijl de lucht vrij helder was. ❄️`,
    `Are your panels asleep under a blanket of snow? Until ${x.hm} only ${got} of the expected ${want} came in, while the sky was fairly clear. ❄️`
  )}`;
};

/** weer.hitte */
export const heatText = (
  x: { outC: number; cellC: number; w: number },
  lang: TextLang
): string => {
  const o = degreesOut(x.outC, lang);
  const c = degreesOut(x.cellC, lang);
  const w = wText(x.w, lang);
  return `${head(lang)}${pick(
    lang,
    `Heet vandaag (${o}): de accu is ${c} en laadt daarom met hooguit ${w}. Het plan houdt er rekening mee. 🥵`,
    `Hot today (${o}): the battery is ${c} and therefore charges at no more than ${w}. The plan takes that into account. 🥵`,
    `Tropisch vandaag (${o}): de accu is ${c} en doet het daarom kalm aan, met hooguit ${w} laden. Het plan houdt er rekening mee. 🥵`,
    `Tropical today (${o}): the battery is ${c} and is taking it easy, charging at no more than ${w}. The plan takes that into account. 🥵`
  )}`;
};

/** weer.onweer */
export function stormText(
  x: { hm: string; reservePct: number; reserveKwh: number; soc: number },
  lang: TextLang
): string {
  const r = `${pct(x.reservePct)} (${kwh(x.reserveKwh, lang)})`;
  const s = pct(x.soc);
  const below = Math.round(x.soc) < Math.round(x.reservePct);
  return `${head(lang)}${
    below
      ? pick(
          lang,
          `Onweer verwacht rond ${x.hm}. De accu zit nu op ${s}, onder je noodstroomreserve van ${r}. ⛈️`,
          `Thunderstorm expected around ${x.hm}. The battery is at ${s} now, below your backup reserve of ${r}. ⛈️`,
          `Rond ${x.hm} kan het gaan rommelen daar boven. Het noodstroompotje is niet helemaal gevuld: de accu zit nu op ${s}, en de reserve hoort ${r} te zijn. ⛈️`,
          `It may start rumbling up there around ${x.hm}. The backup piggy bank isn’t quite full: the battery is at ${s} now, and the reserve should be ${r}. ⛈️`
        )
      : pick(
          lang,
          `Onweer verwacht rond ${x.hm}. Je noodstroomreserve staat op ${r}; de accu zit nu op ${s}. ⛈️`,
          `Thunderstorm expected around ${x.hm}. Your backup reserve is set to ${r}; the battery is at ${s} now. ⛈️`,
          `Rond ${x.hm} kan het gaan rommelen daar boven. De noodstroomreserve staat klaar voor ’t geval het net gek doet: ${r}; de accu zit nu op ${s}. ⛈️`,
          `It may start rumbling up there around ${x.hm}. The backup reserve is ready in case the grid acts up: ${r}; the battery is at ${s} now. ⛈️`
        )
  }`;
}

/** "09:15" today, "gisteren 09:15", "maandag 21-12 om 09:15" before that. */
export function sinceText(
  ms: number,
  nowMs: number,
  zone: string,
  lang: TextLang
): string {
  const L = localTime(ms, zone);
  if (L.date === localTime(nowMs, zone).date) return L.hm;
  // Noon of today a day back: the date of yesterday, also when the clock
  // changes.
  const noon = Date.parse(`${localTime(nowMs, zone).date}T12:00:00Z`);
  const yesterday = new Date(noon - 86_400_000).toISOString().slice(0, 10);
  return L.date === yesterday
    ? `${pick(lang, 'gisteren', 'yesterday')} ${L.hm}`
    : longWhen(ms, zone, lang);
}

/** weer.geen_weerbericht; `from` null: the plan has no sun any more. */
export function noWeatherText(
  x: { since: string; from: string | null; error: boolean },
  lang: TextLang
): string {
  const { since, from } = x;
  const say = (nl: string, en: string, nlFun: string, enFun: string) =>
    `${head(lang)}${pick(lang, nl, en, nlFun, enFun)}`;
  if (from === null) {
    return x.error
      ? say(
          `Al ruim 24 uur geen weerbericht: Open-Meteo geeft sinds ${since} een fout. Het plan rekent nu zonder zon. 📡`,
          `No weather forecast for over 24 hours: Open-Meteo has been giving an error since ${since}. The plan now works without any sun. 📡`,
          `Het weerbericht is al ruim 24 uur zoek: Open-Meteo geeft sinds ${since} een fout. Tot het weer opduikt rekent het plan zonder zon. 📡`,
          `The weather forecast has been missing for over 24 hours: Open-Meteo has been giving an error since ${since}. Until it turns up, the plan works without any sun. 📡`
        )
      : say(
          `Al ruim 24 uur geen weerbericht: Open-Meteo is sinds ${since} niet bereikbaar. Het plan rekent nu zonder zon. 📡`,
          `No weather forecast for over 24 hours: Open-Meteo has been unreachable since ${since}. The plan now works without any sun. 📡`,
          `Het weerbericht is al ruim 24 uur zoek: Open-Meteo reageert sinds ${since} niet. Tot het weer opduikt rekent het plan zonder zon. 📡`,
          `The weather forecast has been missing for over 24 hours: Open-Meteo hasn’t responded since ${since}. Until it turns up, the plan works without any sun. 📡`
        );
  }
  return x.error
    ? say(
        `Geen weerbericht: Open-Meteo geeft sinds ${since} een fout. Het plan gebruikt de verwachting van ${from}. 📡`,
        `No weather forecast: Open-Meteo has been giving an error since ${since}. The plan uses the forecast from ${from}. 📡`,
        `Het weerbericht is de weg kwijt: Open-Meteo geeft sinds ${since} een fout. Het plan gebruikt zolang de verwachting van ${from}. 📡`,
        `The weather forecast has lost its way: Open-Meteo has been giving an error since ${since}. Until that’s sorted, the plan uses the forecast from ${from}. 📡`
      )
    : say(
        `Geen weerbericht: Open-Meteo is sinds ${since} niet bereikbaar. Het plan gebruikt de verwachting van ${from}. 📡`,
        `No weather forecast: Open-Meteo has been unreachable since ${since}. The plan uses the forecast from ${from}. 📡`,
        `Het weerbericht heeft zich verstopt: Open-Meteo reageert sinds ${since} niet. Als ’ie klaar is met verstoppertje spelen weten we meer. Het plan gebruikt tot die tijd de verwachting van ${from}. 📡`,
        `The weather forecast has gone into hiding: Open-Meteo hasn’t responded since ${since}. Once it’s done playing hide and seek we’ll know more. Until then the plan uses the forecast from ${from}. 📡`
      );
}
