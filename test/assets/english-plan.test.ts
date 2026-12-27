import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { memStepsIn, taskName, type MemStep } from '../../lib/diag/mem-probe';
import { describeError } from '../../lib/logger';
import { EXEC_CONFIG } from '../../lib/ems/exec';
import { PaperExec } from '../../lib/ems/exec-paper';
import { exportRule } from '../../lib/ems/export-price';
import { readPlanSettings } from '../../lib/ems/plan-settings';
import {
  BATTERY_HIDDEN_MESSAGE,
  NO_BATTERY_MESSAGES,
  NO_GRID_MESSAGE,
  NO_SOURCES_MESSAGE,
  noPlanError,
  noPricesError,
  PROFILE_WAIT_MESSAGE,
  statusCodeOf,
} from '../../lib/ems/profile-wait';
import { runRecord } from '../../lib/ems/shadow';
import { DEFAULT_LABEL, STEERING_LABELS } from '../../lib/ems/steering';
import { errorIn, TextError, type TextLang } from '../../lib/ems/text-lang';
import { parseSeries } from '../../lib/solar/open-meteo';
import { parsePlanes } from '../../lib/solar/planes';
import {
  failWords,
  NO_PLANES_NOTE,
  noSunNote,
  noteText,
  OpenMeteoError,
  runErrorText,
  solarRoute,
  type FailKind,
} from '../../lib/solar/resilience';
import { SolarService } from '../../lib/solar/service';
import { parseWeather } from '../../lib/solar/weather';
import {
  compileFormula,
  parseEnergyPrices,
  readUserCosts,
} from '../../lib/webapi/homey-energy';
import { parseDapPrices } from '../../lib/webapi/pbth-api';
import { AMS, NOW, world } from '../set-world';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from '../settings/page-runner';

/**
 * 0.6.7: the texts the app itself makes for tab Plan, tab Zon en weer, the
 * price calculator and tab Systeem that were still Dutch on an English
 * Homey. Here every English sentence, that the Dutch one is what it was,
 * and that the language changes words only: the same plan, the same orders
 * to the battery, the same codes. The lines of a plan run are in
 * lib/ems/plan-lines.test.ts, cold-plan.test.ts and group-plan.test.ts.
 */

const root = path.join(__dirname, '../..');

/** Dutch words that must not be left in an English text. */
const DUTCH =
  /\b(de|het|een|niet|geen|nog|accu|laden|ontladen|bewaren|stroom|prijs|prijzen|zon|zonder|dakvlak|dakvlakken|uit|voor|naar|van|met|kwartier|kwartieren|dag|dagen|uur|vast|weekschema|terugval|sinds|onbekend|onbekende|ongeldig|instelling|gebruikt|gestart|geleerd|verwachting|vergelijking|laadstand|bronnen|apparaten|formule|klopt|binnen|maar|ook|bij)\b/i;
const noDutch = (text: string): void => {
  expect(text, text).not.toMatch(DUTCH);
};

const english = (() => {
  const all = JSON.parse(
    readFileSync(path.join(root, 'locales/en.json'), 'utf8')
  ) as unknown;
  return (key: string): string => {
    const v = key
      .split('.')
      .reduce<unknown>((o, k) => (o as Record<string, unknown>)?.[k], all);
    if (typeof v !== 'string') throw new Error(`no English text for ${key}`);
    return v;
  };
})();
const NL = { __: nl };
const EN = { __: english };

/** What `f` throws, in both languages. */
const thrown = (f: () => unknown): [string, string] => {
  try {
    f();
  } catch (error) {
    expect(error).toBeInstanceOf(TextError);
    return [
      errorIn(error, 'nl', describeError),
      errorIn(error, 'en', describeError),
    ];
  }
  throw new Error('nothing thrown');
};

describe('an error with its text in both languages', () => {
  it('the message is the Dutch one; English only where it is asked for', () => {
    const e = new TextError('geen prijs', 'no price');
    expect(e.message).toBe('geen prijs');
    expect(describeError(e)).toBe('geen prijs');
    expect(errorIn(e, 'nl', describeError)).toBe('geen prijs');
    expect(errorIn(e, 'en', describeError)).toBe('no price');
    // Any other error as it is, in both.
    const other = new Error('ECONNRESET');
    expect(errorIn(other, 'en', describeError)).toBe('ECONNRESET');
    expect(errorIn('boom', 'en', describeError)).toBe('boom');
  });

  it('an address in the English text is hidden too', () => {
    const e = new TextError('x', 'prices: connect 10.0.0.7:80');
    expect(errorIn(e, 'en', describeError)).toBe('prices: connect <address>');
  });
});

describe('why there is no plan: the code does not depend on the language', () => {
  it('every known reason has an English text and keeps its code', () => {
    const all = [
      [PROFILE_WAIT_MESSAGE, 'profile_wait'],
      [NO_SOURCES_MESSAGE, 'no_sources'],
      [NO_GRID_MESSAGE, 'no_grid'],
      ...NO_BATTERY_MESSAGES.map(m => [m, 'no_battery']),
      [BATTERY_HIDDEN_MESSAGE, 'battery_hidden'],
    ] as const;
    for (const [message, code] of all) {
      const e = noPlanError(message);
      expect(describeError(e)).toBe(message);
      expect(statusCodeOf(describeError(e))).toBe(code);
      expect(e.en).not.toBe(message);
      noDutch(e.en);
    }
    expect(noPlanError(NO_SOURCES_MESSAGE).en).toBe(
      'no sources saved (Set up, Meters and sun)'
    );
  });

  it('no prices: every route it tried', () => {
    const e = noPricesError([
      { nl: 'Homey Energie: x', en: 'Homey Energy: x' },
      { nl: 'app-API: y', en: 'app API: y' },
    ]);
    expect(e.message).toBe('prijzen: Homey Energie: x · app-API: y');
    expect(e.en).toBe('prices: Homey Energy: x · app API: y');
    expect(statusCodeOf(e.message)).toBe('no_prices');
  });

  it('the plan that stays on the safe side says why', () => {
    const plan = {
      safe: true,
      reason: 'horizon 3 < 8; ongeldige prijs; SoC 45 min oud',
      n: 0,
      rows: [],
      blocks: [],
      plan: null,
      ref: null,
      inp: { soc: 40, socAgeS: 2700, houseNow: null },
    } as unknown as Parameters<typeof runRecord>[0];
    const learn = {
      n: { werkdag: 5, weekend: 2 },
      days: [],
      used: [],
    } as unknown as Parameters<typeof runRecord>[1];
    const safe = (reason: string | null, lang?: TextLang) =>
      runRecord({ ...plan, reason }, learn, null, null, null, lang).safe;
    // 0.6.9: "horizon 3 < 8" stood on tab Plan.
    expect(safe(plan.reason)).toBe(
      'er zijn nog te weinig stroomprijzen bekend; een van de stroomprijzen klopt niet; de laadstand van de accu is al 45 minuten niet bijgewerkt'
    );
    expect(safe(plan.reason, 'en')).toBe(
      'too few power prices are known yet; one of the power prices is not right; the battery’s charge level has not been updated for 45 minutes'
    );
    expect(safe('SoC onbekend', 'en')).toBe(
      'it is not known how full the battery is'
    );
    expect(safe(null, 'en')).toBe('?');
  });
});

describe('what the price readers refuse', () => {
  const at = '2026-12-21T00:00:00Z';
  const slot = { periodStart: at, value: 0.1 };

  it('Homey Energie and Power by the Hour', () => {
    const cases: Array<[() => unknown, string, string]> = [
      [
        () => parseEnergyPrices({}),
        'Homey Energie: geen lijst “pricesPerInterval”',
        'Homey Energy: no list “pricesPerInterval”',
      ],
      [
        () => parseEnergyPrices({ pricesPerInterval: [] }),
        'Homey Energie: nog geen prijzen voor deze dag',
        'Homey Energy: no prices for this day yet',
      ],
      [
        () => parseEnergyPrices({ pricesPerInterval: [{ a: 1, b: 2 }] }),
        'Homey Energie: geen prijs per interval (velden: a, b)',
        'Homey Energy: no price per interval (fields: a, b)',
      ],
      [
        () => parseEnergyPrices({ interval: 30, pricesPerInterval: [slot] }),
        'Homey Energie: interval 30 min onbekend',
        'Homey Energy: interval of 30 min unknown',
      ],
      [
        () => readUserCosts({ mathExpression: 3 }),
        'Homey Energie: formule is geen tekst',
        'Homey Energy: the formula is not a text',
      ],
      [
        () => readUserCosts({ mathExpression: '[[price]] + [[fee]]' }),
        'Homey Energie: formule gebruikt [[fee]]',
        'Homey Energy: the formula uses [[fee]]',
      ],
      [
        () => readUserCosts({ mathExpression: '1 / 0' }),
        'Homey Energie: formule geeft geen getal',
        'Homey Energy: the formula gives no number',
      ],
      [
        () => parseDapPrices({}),
        'Power by the Hour: geen lijst “prices” in het antwoord',
        'Power by the Hour: no list “prices” in the answer',
      ],
    ];
    for (const [f, dutch, en] of cases) expect(thrown(f)).toEqual([dutch, en]);
  });

  it('a formula, character by character', () => {
    const cases: Array<[string, string, string]> = [
      ['', 'lege formule', 'empty formula'],
      [
        '[[1x]]',
        'onbekende waarde bij teken 1',
        'unknown value at character 1',
      ],
      ['2 % 3', 'teken "%" niet ondersteund', 'character "%" not supported'],
      ['2 *', 'formule houdt te vroeg op', 'the formula stops too early'],
      ['(2', 'haakje ")" ontbreekt', 'the bracket ")" is missing'],
      ['* 2', 'onverwacht "*"', 'unexpected "*"'],
      ['2 3', 'formule bevat te veel', 'the formula contains too much'],
    ];
    for (const [raw, dutch, en] of cases) {
      expect(
        thrown(() => compileFormula(raw)),
        raw
      ).toEqual([dutch, en]);
    }
    expect(thrown(() => compileFormula('[[fee]]').apply({ price: 1 }))).toEqual(
      ['[[fee]] niet bekend', '[[fee]] not known']
    );
  });

  it('the feed-in formula the app does not use', () => {
    const notes = (text: string) => [
      exportRule(text).note,
      exportRule(text, 'en').note,
    ];
    expect(notes('2 *')).toEqual([
      'de app kan de terugleverformule niet lezen (formule houdt te vroeg op)',
      'the app cannot read the feed-in formula (the formula stops too early)',
    ]);
    expect(notes('[[importPrice]]')).toEqual([
      'de terugleverformule rekent met de inkoopprijs (saldering); na het einde van de saldering rekent de app met de vaste terugleverprijs tot je de formule in Homey Energie aanpast',
      'the feed-in formula uses the import price (net metering); after net metering ends the app uses the fixed feed-in price until you change the formula in Homey Energy',
    ]);
    expect(notes('[[fee]]')).toEqual([
      'de terugleverformule gebruikt onbekende waarden (fee)',
      'the feed-in formula uses unknown values (fee)',
    ]);
    const { note: _n, formula: _f, ...rest } = exportRule('[[fee]]', 'en');
    expect(exportRule('[[fee]]')).toMatchObject(rest);
  });
});

describe('settings the app does not use', () => {
  it('a number bij Instellen, Accu', () => {
    const raw = { chargeW: 'x', reservePct: 20 };
    expect(readPlanSettings(raw).notes).toEqual([
      'instelling chargeW ongeldig: standaard gebruikt',
    ]);
    const en = readPlanSettings(raw, 'en');
    expect(en.notes).toEqual(['setting chargeW not valid: default used']);
    expect(en.values).toEqual(readPlanSettings(raw).values);
  });

  it('a roof plane', () => {
    const ok = { kwp: 1, tilt: 30, compass: 180 };
    const raw = [{ kwp: 1 }, ...Array<object>(20).fill(ok)];
    const dutch = parsePlanes(raw);
    const en = parsePlanes(raw, 'en');
    expect(dutch.notes[0]).toBe(
      'Dakvlak 1: helling, richting ontbreekt of klopt niet'
    );
    expect(en.notes[0]).toBe(
      'Roof plane 1: tilt, direction missing or not right'
    );
    expect(dutch.notes[1]).toMatch(/^Dakvlak \d+: meer dan \d+ dakvlakken$/);
    expect(en.notes[1]).toMatch(/^Roof plane \d+: more than \d+ roof planes$/);
    expect(en.notes).toHaveLength(dutch.notes.length);
    expect(en.planes[0]).toEqual({ ...dutch.planes[0], name: 'Roof plane 2' });
    expect(parsePlanes('{', 'en').notes).toEqual([
      'roof planes: setting not readable',
    ]);
    expect(parsePlanes('{').notes).toEqual([
      'dakvlakken: instelling onleesbaar',
    ]);
  });
});

describe('the solar forecast', () => {
  const kinds: FailKind[] = [
    'busy',
    'limit',
    'timeout',
    'network',
    'http',
    'location',
    'answer',
  ];

  it('every kind of failure', () => {
    expect(kinds.map(kind => failWords({ kind, status: 500 }, 'en'))).toEqual([
      'Open-Meteo gave no answer (overloaded)',
      'Open-Meteo refused for a moment: too many requests',
      'Open-Meteo gave no answer within 20 s',
      'Open-Meteo could not be reached',
      'Open-Meteo gave an error (HTTP 500)',
      'Homey gives no location (Set up, Meters and sun)',
      'the answer of Open-Meteo could not be used',
    ]);
    const busy = new OpenMeteoError('Open-Meteo HTTP 503', 'busy', 503);
    expect(noteText(busy, 'x', 'en')).toBe(
      'Open-Meteo gave no answer (overloaded)'
    );
  });

  it('why the plan has no sun', () => {
    const retryAt = Date.parse('2026-12-21T11:35:00Z');
    const base = { lastRunAt: NOW, forecastAt: null };
    const failed = {
      ...base,
      fetch: {
        forecast: {
          okAt: null,
          retryAt,
          failure: { kind: 'busy' as const, status: 503, at: NOW, text: '' },
        },
      },
    };
    const say = (s: Parameters<typeof noSunNote>[0], lang?: TextLang) =>
      noSunNote(s, NOW, AMS, lang);
    expect(say(failed)).toBe(
      'geen eigen zonverwachting: Open-Meteo gaf geen antwoord (overbelast); de app probeert het om 12:35 opnieuw: plan zonder zon'
    );
    expect(say(failed, 'en')).toBe(
      'no solar forecast of its own: Open-Meteo gave no answer (overloaded); the app tries again at 12:35: plan without sun'
    );
    expect(say({ ...base, planesSet: 0 }, 'en')).toBe(
      'no solar forecast of its own: no roof planes filled in (Set up, Meters and sun): plan without sun'
    );
    expect(say({ ...base, lastRunAt: null }, 'en')).toBe(
      'no solar forecast of its own yet: the app fetches it 2 minutes after its start: plan without sun'
    );
    expect(say({ ...base, forecastAt: NOW - 25 * 3_600_000 }, 'en')).toBe(
      'no solar forecast of its own: the last one is older than 24 hours: plan without sun'
    );
    for (const s of [null, base]) {
      expect(say(s)).toBe(
        'geen eigen zonverwachting (dakvlakken bij Instellen, Meters en zon?): plan zonder zon'
      );
      expect(say(s, 'en')).toBe(
        'no solar forecast of its own (roof planes under Set up, Meters and sun?): plan without sun'
      );
    }
  });

  it('what the forecast counts with ("Read via")', () => {
    const all = {
      models: 5,
      days: 40,
      position: true,
      ratio: 1.23,
      fromHm: '12:15',
    };
    expect(solarRoute(all)).toBe(
      'eigen zonverwachting (Open-Meteo, 5 modellen, geleerd uit 40 dagen; per zonnestand; laatste uur × 1,2; verwachting van 12:15)'
    );
    expect(solarRoute(all, 'en')).toBe(
      'own solar forecast (Open-Meteo, 5 models, learned from 40 days; per position of the sun; last hour × 1.2; forecast of 12:15)'
    );
    const few = { models: 4, days: null, position: false, ratio: null };
    expect(solarRoute({ ...few, fromHm: null })).toBe(
      'eigen zonverwachting (Open-Meteo, 4 modellen, nog niet geleerd: factor 0,8)'
    );
    expect(solarRoute({ ...few, fromHm: null }, 'en')).toBe(
      'own solar forecast (Open-Meteo, 4 models, not learned yet: factor 0.8)'
    );
  });

  it('an answer without what the app needs', () => {
    const hourly = { time: [1, 2] };
    const cases: Array<[() => unknown, string, string]> = [
      [
        () => parseSeries(null, 'x'),
        'Open-Meteo: geen antwoord',
        'Open-Meteo: no answer',
      ],
      [
        () => parseWeather({ error: true }),
        'Open-Meteo: fout',
        'Open-Meteo: error',
      ],
      [
        () => parseSeries({}, 'x'),
        'Open-Meteo: geen uurreeks',
        'Open-Meteo: no hourly series',
      ],
      [
        () => parseSeries({ hourly: { time: ['a'] } }, 'x'),
        'Open-Meteo: tijden onleesbaar',
        'Open-Meteo: times not readable',
      ],
      [
        () => parseSeries({ hourly }, 'gti'),
        'Open-Meteo: geen gti per model',
        'Open-Meteo: no gti per model',
      ],
      [
        () => parseWeather({}),
        'Open-Meteo: geen uurreeks (weer)',
        'Open-Meteo: no hourly series (weather)',
      ],
    ];
    for (const [f, dutch, en] of cases) expect(thrown(f)).toEqual([dutch, en]);
    // What Open-Meteo says itself stays as it is.
    expect(() => parseWeather({ error: true, reason: 'Bad unit' })).toThrow(
      'Open-Meteo: Bad unit'
    );
  });

  /** The service as app.ts makes it, with this language. */
  const solar = (
    language: string | undefined,
    planes: unknown[],
    located: boolean
  ) =>
    new SolarService({
      ...(language === undefined ? {} : { language: () => language }),
      settings: () => ({
        get: (k: string) => (k === 'solarPlanes' ? planes : undefined),
      }),
      storage: () => null,
      location: () => (located ? { lat: 52.1, lon: 5.2 } : null),
      fetch: async () => ({ ok: true, status: 200, json: async () => ({}) }),
      timeZone: () => AMS,
      now: () => NOW,
      setTimeout: () => null,
      clearTimeout: () => undefined,
      log: () => undefined,
      error: () => undefined,
    });

  it('Inzicht, Zon: no roof planes, no database, no location', async () => {
    const seen = async (
      language: string | undefined,
      planes: unknown[],
      located = true
    ) => {
      const s = solar(language, planes, located);
      await s.runOnce();
      const { notes, lastError } = s.status();
      return { notes, lastError, plan: s.noSunNote(NOW) };
    };
    const plane = { name: 'Roof', kwp: 1, tilt: 30, compass: 180 };
    expect((await seen(undefined, [])).notes).toEqual([NO_PLANES_NOTE.nl]);
    expect((await seen('nl', [])).notes).toEqual([NO_PLANES_NOTE.nl]);
    for (const language of ['en', 'de']) {
      const none = await seen(language, []);
      expect(none.notes).toEqual([NO_PLANES_NOTE.en]);
      noDutch(none.plan);
    }
    // Dutch: the error as it was, in full.
    const dutch = await seen('nl', [plane]);
    expect(dutch.notes).toEqual(['database niet gestart: niet geleerd']);
    expect(dutch.lastError).toBe('Open-Meteo: geen uurreeks');
    const en = await seen('en', [plane]);
    expect(en.notes).toEqual(['database not started: nothing learned']);
    expect(en.lastError).toBe('Open-Meteo: no hourly series');
    expect((await seen('nl', [plane], false)).lastError).toBe(
      'Homey geeft geen locatie'
    );
    expect((await seen('en', [plane], false)).lastError).toBe(
      'Homey gives no location (Set up, Meters and sun)'
    );
    const slow = new OpenMeteoError('Open-Meteo: geen antwoord', 'timeout');
    expect(runErrorText(slow, slow.message, 'nl')).toBe(slow.message);
    noDutch(runErrorText(slow, slow.message, 'en'));
  });
});

describe('Hulp, Systeem: which task raised the memory', () => {
  /** Every task the app measures, as the source names it. */
  const tasks = (() => {
    const out = new Set<string>(['tussen taken']);
    const files: string[] = ['app.ts', 'api.ts'];
    const walk = (dir: string): void => {
      for (const f of readdirSync(path.join(root, dir), {
        withFileTypes: true,
      })) {
        const p = `${dir}/${f.name}`;
        if (f.isDirectory()) walk(p);
        else if (/\.ts$/.test(f.name) && !/\.test\.ts$/.test(f.name)) {
          files.push(p);
        }
      }
    };
    walk('lib');
    walk('drivers');
    for (const f of files) {
      const src = readFileSync(path.join(root, f), 'utf8');
      for (const m of src.matchAll(
        /memProbe\s*\.run(?:Async)?\(\s*(?:'([^']+)'|`([^`$]+)\$)/g
      )) {
        out.add(m[1] ?? `${m[2]}x`);
      }
    }
    return [...out];
  })();

  it('every task has an English name; Dutch as it was', () => {
    expect(tasks.length).toBeGreaterThan(35);
    for (const t of tasks) {
      expect(taskName(t, 'nl')).toBe(t);
      const en = taskName(t, 'en');
      noDutch(en);
      // A part that reads the same is a word of both languages.
      const same = t
        .split(' · ')
        .filter(p => en.split(' · ').includes(p) && p !== 'x');
      for (const p of same) {
        expect(['database', 'start', 'widget', 'plan'], t).toContain(p);
      }
    }
    // An older name, or one of a later version: as it is.
    expect(taskName('iets nieuws', 'en')).toBe('iets nieuws');
  });

  it('what ran beside it, and "part of", still fit together on the page', () => {
    const step = (task: string, beside: string[]): MemStep => ({
      at: NOW,
      task,
      fromMb: 100,
      toMb: 110,
      heapUsedMb: 20,
      heapTotalMb: 30,
      ms: 5,
      with: beside,
    });
    const steps = [
      step('planrun · kou leren', ['planrun', 'zon · terugrekenen', 'zon']),
      step('tussen taken', ['na pagina · x']),
    ];
    expect(memStepsIn(steps, 'nl')).toEqual(steps);
    const s = openSettings();
    const said = memStepsIn(steps, 'en').map(m => [
      m.task,
      s.page.memWith(EN, m.task, m.with),
    ]);
    expect(said).toEqual([
      [
        'plan run · learning the cold',
        'part of plan run · at the same time: sun · recalculation',
      ],
      ['between tasks', 'after page · x'],
    ]);
  });
});

describe('the guard on paper (tab Plan)', () => {
  it('its line in the language of Homey, the same trip', () => {
    const run = (lang?: TextLang) => {
      const paper = new PaperExec(EXEC_CONFIG);
      const input = {
        nowMs: NOW,
        plan: null,
        battery: { mode: 'homey', targetPower: 600, soc: 50, dataAgeS: 5 },
        p1W: 100,
        socketW: 600,
        pvW: null,
      };
      const first = paper.run({ ...input, ...(lang ? { lang } : {}) }).record;
      const again = paper.runWithoutPlan(NOW + 300_000, lang)!.record;
      return [first, again];
    };
    const dutch = run();
    const en = run('en');
    expect(dutch.map(r => r.gp)).toEqual([
      'er is geen plan',
      'er is geen plan',
    ]);
    expect(en.map(r => r.gp)).toEqual(['there is no plan', 'there is no plan']);
    const rest = (list: typeof dutch) => list.map(r => ({ ...r, gp: '' }));
    expect(rest(en)).toEqual(rest(dutch));
  });
});

describe('the plan run in English: the same plan and orders, other words', () => {
  const SCHEDULE = {
    base: 'no_grid_charge',
    blocks: [
      {
        days: ['za'],
        from: '00:00',
        to: '02:00',
        action: { kind: 'charge', w: 1200 },
      },
      { days: ['za'], from: 'x', to: '02:00', action: null },
    ],
  };
  const NAMES = /Accu stekker|Stroomprijs|Thuisaccu PV|Thuisaccu|Zonnepanelen/g;

  const ran = async (language?: string) => {
    const x = world({
      mode: 'live',
      plan: { chargeW: 'x' },
      ...(language === undefined ? {} : { language }),
    });
    x.settings.set('emsSchedule', SCHEDULE);
    for (let i = 0; i < 4; i++) await x.run();
    return x;
  };
  /** Every text in it, with where it stands; the names of devices left out. */
  const textsOf = (o: unknown, at = ''): string[] =>
    typeof o === 'string'
      ? [`${at} = ${o.replace(NAMES, '')}`]
      : typeof o === 'object' && o !== null
        ? Object.entries(o).flatMap(([k, v]) => textsOf(v, `${at}.${k}`))
        : [];

  it('nothing but words differs', async () => {
    const dutch = await ran();
    const en = await ran('en');
    expect(en.w.a.writes).toEqual(dutch.w.a.writes);
    expect(dutch.w.a.writes.length).toBeGreaterThan(0);
    const a = dutch.service.status();
    const b = en.service.status();
    expect(b.plan).toEqual(a.plan);
    expect(b.errorCode).toBe(a.errorCode);
    expect(b.paper?.record).toEqual(a.paper?.record);
    const {
      sch: schNl,
      safe: _a,
      ...lastNl
    } = a.last as unknown as Record<string, unknown>;
    const {
      sch: schEn,
      safe: _b,
      ...lastEn
    } = b.last as unknown as Record<string, unknown>;
    expect(lastEn).toEqual(lastNl);
    expect(schNl).toMatch(/^nu: laden 1\.200 W · .* u.* vast$/);
    expect(schEn).toMatch(/^now: charging 1,200 W · fixed for .* h/);
    expect(a.notes).toEqual([
      'instelling chargeW ongeldig: standaard gebruikt',
      'geen eigen zonverwachting (dakvlakken bij Instellen, Meters en zon?): plan zonder zon',
      'weekschema: blok 2: ongeldig (dagen, tijden of actie)',
    ]);
    expect(b.notes).toEqual([
      'setting chargeW not valid: default used',
      'no solar forecast of its own (roof planes under Set up, Meters and sun?): plan without sun',
      'weekly schedule: block 2: not valid (days, times or action)',
    ]);
    expect(a.routes!.price).toMatch(/kwartieren markt/);
    expect(b.routes!.price).toMatch(/market quarter-hours/);
  });

  it('no Dutch in any text of the status, nor on tab Plan', async () => {
    const x = await ran('en');
    const status = x.service.status();
    for (const text of textsOf(status)) {
      // `how` is a code: the page has its words (PAPER_HOW, TRADE_HOW).
      if (!/^\S+\.how = /.test(text)) noDutch(text.replace(/^\S+ = /, ''));
    }
    const s = openSettings({ nowMs: x.w.now });
    s.page.renderShadow(EN, { status, report: null });
    const box: FakeEl = s.byId('shadow');
    const shown = box.textContent.replace(NAMES, '');
    expect(shown).toContain('Weekly schedule');
    expect(shown).toContain('market quarter-hours');
    noDutch(shown);
  });

  it('no sources, no database, no prices: the text, and the code as in Dutch', async () => {
    const failed = async (
      language: string | undefined,
      change: (x: ReturnType<typeof world>) => void
    ) => {
      const x = world({ ...(language === undefined ? {} : { language }) });
      change(x);
      await x.run();
      const { lastError, errorCode } = x.service.status();
      return [lastError, errorCode];
    };
    const noRoles = (x: ReturnType<typeof world>): void =>
      void x.settings.delete('roles');
    expect(await failed(undefined, noRoles)).toEqual([
      NO_SOURCES_MESSAGE,
      'no_sources',
    ]);
    expect(await failed('en', noRoles)).toEqual([
      'no sources saved (Set up, Meters and sun)',
      'no_sources',
    ]);
    // Long after the last price: neither route has one from now on.
    const late = (x: ReturnType<typeof world>): void => {
      x.w.now += 40 * 86_400_000;
    };
    expect(await failed(undefined, late)).toEqual([
      'prijzen: app-API: geen marktprijzen vanaf nu',
      'no_prices',
    ]);
    expect(await failed('en', late)).toEqual([
      'prices: app API: no market prices from now on',
      'no_prices',
    ]);
  });

  it('switched off', async () => {
    const off = async (language?: string) => {
      const x = world({ ...(language === undefined ? {} : { language }) });
      x.settings.set('emsMode', 'off');
      await x.run();
      return x.service.status().notes;
    };
    expect(await off()).toEqual([
      'de app staat op Uit (tab Sturing): hij plant en stuurt niet',
    ]);
    expect(await off('en')).toEqual([
      'Steering is off (Steering tab): the app does not plan and does not steer',
    ]);
  });
});

describe('Dutch texts the page knows by heart', () => {
  const at = (s: SettingsPage, id: string): FakeEl => s.byId(id);

  it('no roof planes: the same two notes as the app, and one of its own', () => {
    const s = openSettings({ nowMs: NOW });
    expect([...(s.page.SOLAR_NO_PLANES as string[])].sort()).toEqual(
      Object.values(NO_PLANES_NOTE).sort()
    );
    expect(nl('settings.solar.no_planes')).toBe(NO_PLANES_NOTE.nl);
    expect(english('settings.solar.no_planes')).toBe(NO_PLANES_NOTE.en);
    for (const note of Object.values(NO_PLANES_NOTE)) {
      at(s, 'solar').textContent = '';
      s.page.renderSolar(
        EN,
        at(s, 'solar'),
        { lastRunAt: NOW, lastError: null, planesSet: 0, notes: [note] },
        null
      );
      const text = at(s, 'solar').textContent;
      noDutch(text);
      // Only in the fold "Technical", not as a note above the card.
      expect(text.split(NO_PLANES_NOTE.en)).toHaveLength(2);
      expect(text).not.toContain(english('settings.solar.notes') + ': ');
    }
  });

  it('who steered: kept in Dutch, shown in the language of the page', () => {
    const s = openSettings();
    const codes = [...STEERING_LABELS, DEFAULT_LABEL];
    expect([...(s.page.STEER_LABELS as string[])]).toEqual([
      ...STEERING_LABELS,
    ]);
    expect(codes.map(l => s.page.steerName(NL, l))).toEqual(codes);
    expect(codes.map(l => s.page.steerName(EN, l))).toEqual([
      'Sunpura AI',
      'self-consumption of the battery',
      'another app or flows',
      'by hand',
      'the app (Live)',
      'another system',
    ]);
    // A name the user typed, whatever the language.
    expect(s.page.steerName(EN, 'mijn flows')).toBe('mijn flows');
    // A day may have had more than one, in order.
    expect(s.page.steerDay(EN, `mijn flows → ${codes[0]} → ${codes[1]}`)).toBe(
      `mijn flows → ${s.page.steerName(EN, codes[0])} → ${s.page.steerName(EN, codes[1])}`
    );
  });

  it('a write under the ceiling of the group', () => {
    const s = openSettings();
    const w = 'groepsgrens 1150 W';
    expect(s.page.writeWords(NL, w)).toBe('groepsgrens 1.150 W');
    s.page.NUM_EN = true;
    expect(s.page.writeWords(EN, w)).toBe('circuit limit 1,150 W');
  });
});
