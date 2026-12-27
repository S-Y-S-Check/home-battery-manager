import { describe, expect, it } from 'vitest';
import { EXAMPLE_AT, widgetExamples } from '../../lib/widgets/examples';
import {
  WIDGET_KINDS,
  type AppliancesWidget,
  type BatteryWidget,
  type CostWidget,
  type EnergyWidget,
  type WidgetKind,
  type WidgetLang,
} from '../../lib/widgets/view';
import {
  FakeNode,
  pageHtml,
  runPage,
  textsOf,
  type PageRun,
} from './page-runner';

/**
 * 0.4.27: the nine widgets in Dutch and in English. Each page's own
 * script draws the example numbers (lib/widgets/examples.ts) and some rare
 * states; here stands what the user reads. The Dutch texts are those of
 * before 0.4.27, word for word.
 */

const translate =
  (lang: string) =>
  (key: unknown): unknown =>
    (key as Record<string, string>)[lang];

function example(kind: WidgetKind, lang: WidgetLang = 'nl') {
  return widgetExamples(lang).find(x => x.kind === kind)!;
}

/** The widget with these data, as a Homey in this language shows it. */
function draw(
  kind: WidgetKind,
  lang: WidgetLang,
  data: unknown = example(kind, lang).data,
  settings: unknown = example(kind, lang).settings
): Promise<PageRun> {
  return runPage(
    pageHtml(kind),
    {
      __: translate(lang),
      // As over the line: plain data.
      api: () => Promise.resolve(JSON.parse(JSON.stringify(data))),
      getSettings: () => settings,
    },
    { nowMs: EXAMPLE_AT }
  );
}

/**
 * The texts with letters in them (not the hours under a chart), with an
 * ordinary space where the page has one that never breaks.
 */
const words = (run: PageRun): string[] =>
  textsOf(run.root)
    .filter(t => /[a-z]/i.test(t))
    .map(t => t.replace(/\u00a0/g, ' ').trim());

// 0.6.0: English says "expensive", not "dear" (wording changed on purpose).
const TEXTS: Record<WidgetKind, Record<WidgetLang, string[]>> = {
  battery: {
    nl: [
      'laadstand', // 0.7.2: the battery itself stands first
      'Schaduw · de app rekent mee, stuurt niet',
      // 0.5.3: the example is in Schaduw: the app's plan.
      'Plan: zelfconsumptie tot 19:30',
      'Daarna: bewaren vanaf 19:30',
      // 0.5.4: the plan says self-consumption, the battery gives.
      'gelijk: de accu doet dit nu ook',
      'Zon',
      '0 W',
      'Huis',
      '600 W',
      'Net',
      '+7 W',
      'Accu',
      'levert 593 W',
    ],
    en: [
      'state of charge',
      'Shadow · the app plans, does not steer',
      'Plan: self-consumption until 19:30',
      'Then: hold from 19:30',
      'same: the battery is doing this now',
      'Sun',
      '0 W',
      'House',
      '600 W',
      'Grid',
      '+7 W',
      'Battery',
      'delivering 593 W',
    ],
  },
  energy: {
    nl: [
      'energie nu',
      '0 W',
      'Zon',
      '7 W',
      'Net · afname',
      '593 W',
      'Accu · 45 %',
      '600 W',
      'Huis',
      'de accu levert · Schaduw · de app rekent mee, stuurt niet',
      // 0.5.4: today as a bar of 100 %, from the example's flows
      // (its separate figures 34 % and 98 % do not come from them).
      'Vandaag · zelfvoorzienend 30 %',
      'vandaag draaide het huis op zon 10 %, accu 20 %, net 70 %',
      'zon 10 %',
      'accu 20 %',
      'net 70 %',
      'eigen zon gebruikt 97 %',
    ],
    en: [
      'energy now',
      '0 W',
      'Sun',
      '7 W',
      'Grid · import',
      '593 W',
      'Battery · 45 %',
      '600 W',
      'House',
      'the battery is delivering · Shadow · the app plans, does not steer',
      'Today · self-sufficient 30 %',
      'today the house ran on sun 10 %, battery 20 %, grid 70 %',
      'sun 10 %',
      'battery 20 %',
      'grid 70 %',
      'own solar used 97 %',
    ],
  },
  flows: {
    nl: [
      'Energiestromen',
      'nu',
      'energiestromen',
      'Accu',
      '593 W',
      'Server',
      '163 W',
      'Tv',
      '128 W',
      'Koelkast',
      '83 W',
      'Lampen',
      '80 W',
      'Slaapkamer',
      '71 W',
      'Rest van het huis',
      '68 W',
      'Breedte = vermogen nu. Schaduw · de app rekent mee, stuurt niet',
    ],
    en: [
      'Energy flows',
      'now',
      'energy flows',
      'Battery',
      '593 W',
      'Server',
      '163 W',
      'Tv',
      '128 W',
      'Koelkast',
      '83 W',
      'Lampen',
      '80 W',
      'Slaapkamer',
      '71 W',
      'Rest of the house',
      '68 W',
      'Width = power now. Shadow · the app plans, does not steer',
    ],
  },
  plan: {
    nl: [
      'Energieplan',
      'de komende 24 uur',
      'energieplan',
      'Prijs',
      'Accu',
      'Laadst.',
      'Zon',
      '0,31 – 0,41 €/kWh',
      'zelfconsumptie',
      'laden',
      'bewaren',
      // 0.6.0: no "ontladen": the example plan has no block that
      // discharges, and the legend names only what the plan holds.
    ],
    en: [
      'Energy plan',
      'the next 24 hours',
      'energy plan',
      'Price',
      'Battery',
      'Charge',
      'Sun',
      '0.31 – 0.41 €/kWh',
      'self-consumption',
      'charging',
      'hold',
    ],
  },
  prices: {
    nl: [
      'Nu € 0,361',
      // 0.5.0 (D3b): the step of the price (with its symbol) says which
      // way places count.
      'duur',
      '· 70 van 96 kwartieren goedkoper',
      'prijs per kwartier',
      // 0.5.4: what the five colours of the bars say.
      'goedkoop → duur, binnen de dag',
      'vandaag vr 11-12: gem. € 0,346 · laagst € 0,303 om 04:00',
      'Goedkoopste 2 uur: 21:00–23:00 (gem. € 0,328)',
      'morgen za 12-12: gem. € 0,356 · laagst € 0,313 om 04:00',
      'Goedkoopste 2 uur: 03:00–05:00 (gem. € 0,319)',
    ],
    en: [
      'Now € 0.361',
      'expensive',
      '· 70 of 96 quarter-hours cheaper',
      'price per 15 minutes',
      'cheap → expensive, within the day',
      'today Fri 11-12: avg. € 0.346 · lowest € 0.303 at 04:00',
      'Cheapest 2 hours: 21:00–23:00 (avg. € 0.328)',
      'tomorrow Sat 12-12: avg. € 0.356 · lowest € 0.313 at 04:00',
      'Cheapest 2 hours: 03:00–05:00 (avg. € 0.319)',
    ],
  },
  cost: {
    nl: [
      'Wat kostte een kWh',
      '4 van de 7 dagen',
      // 0.7.0: what the large number says, with a coin before it.
      'duurder dan zonder accu',
      'do 10-12 (gemeten) · zonder accu € 0,338 · gem. prijs € 0,346',
      'prijs per kWh per dag',
      'ma',
      'di',
      'wo',
      'do',
      'Samen € 0,411 per kWh · zonder accu € 0,407 · 2 dagen goedkoper, 2 duurder dan zonder accu',
      // 0.5.4: the bridge, small (the amounts have no letters);
      // 0.5.5: a word and an amount at each bar, all of it in the label.
      'Waarom duurder dan zonder accu',
      'van zonder accu naar wat de meter zei, in stappen: stand-by +€ 1,47, verlies +€ 1,06, verschuiven −€ 2,42, samen +€ 0,11',
      'stand-by',
      'verlies',
      'verschuiven',
      'samen',
      'goedkoper dan zonder accu',
      'duurder',
      'zonder accu',
    ],
    en: [
      'What a kWh cost',
      '4 of the 7 days',
      'more expensive than without a battery',
      'Thu 10-12 (measured) · without a battery € 0.338 · average price € 0.346',
      'price per kWh per day',
      'Mo',
      'Tu',
      'We',
      'Th',
      'Total € 0.411 per kWh · without a battery € 0.407 · 2 days cheaper, 2 more expensive than without a battery',
      'Why more expensive than without a battery',
      'from no battery to what the meter said, in steps: stand-by +€ 1.47, loss +€ 1.06, shifting −€ 2.42, together +€ 0.11',
      'stand-by',
      'loss',
      'shifting',
      'together',
      'cheaper than without a battery',
      'more expensive',
      'without a battery',
    ],
  },
  sun: {
    nl: [
      'Zon vandaag',
      'morgen 1,3 kWh',
      '1,4 van 1,6 kWh',
      'gemeten tegen verwacht',
      // 0.5.0 (D3b): the sun in four steps and the weather, per day.
      'Vandaag',
      'goed',
      'half bewolkt',
      'Morgen',
      'matig',
      'regen',
      'Dak',
      '1,0 · morgen 0,8 kWh',
      'Accu-panelen (op de accu)',
      '0,6 · morgen 0,5 kWh',
      'zon verwacht per kwartier',
      'verwacht per kwartier, de komende 24 uur (max. 295 W)',
    ],
    en: [
      'Sun today',
      'tomorrow 1.3 kWh',
      '1.4 of 1.6 kWh',
      'measured against expected',
      'Today',
      'good',
      'partly cloudy',
      'Tomorrow',
      'some',
      'rain',
      'Dak',
      '1.0 · tomorrow 0.8 kWh',
      'Accu-panelen (on the battery)',
      '0.6 · tomorrow 0.5 kWh',
      'sun expected per 15 minutes',
      'expected per 15 minutes, the next 24 hours (max. 295 W)',
    ],
  },
  appliances: {
    nl: [
      'Grootverbruikers',
      'beste starttijd',
      'Vaatwasser',
      'Beste start vannacht 03:00 (klaar ± 04:30) · € 0,60 per beurt (nu starten € 0,70)',
      'Wasmachine',
      'Beste start vannacht 04:30 (klaar ± 06:00) · € 0,38 per beurt (nu starten € 0,44)',
      'Droger',
      'Nog geen beurt geleerd.',
    ],
    en: [
      'Big consumers',
      'best time to start',
      'Vaatwasser',
      'Best start tonight 03:00 (ready ± 04:30) · € 0.60 per run (starting now € 0.70)',
      'Wasmachine',
      'Best start tonight 04:30 (ready ± 06:00) · € 0.38 per run (starting now € 0.44)',
      'Droger',
      'No run learned yet.',
    ],
  },
  base: {
    nl: [
      'Sluipverbruik',
      'altijd aan',
      '150 W',
      '± 1.314 kWh · ± € 517 per jaar',
      'sluipverbruik per nacht',
      ...['za', 'zo', 'ma', 'di', 'wo', 'do', 'vr'],
      'Server',
      '66 W',
      // 0.5.4: the battery itself, at its place by W.
      'Thuisaccu zelf',
      '36 W',
      '± 315 kWh · ± € 124 per jaar · apart, niet in het huis',
      ...['Modem', '22 W', 'Pc', '13 W', 'Tv', '9 W'],
      'de rest',
      '40 W',
    ],
    en: [
      'Standby use',
      'always on',
      '150 W',
      '± 1,314 kWh · ± € 517 a year',
      'standby use per night',
      ...['Sa', 'Su', 'Mo', 'Tu', 'We', 'Th', 'Fr'],
      'Server',
      '66 W',
      'Home battery itself',
      '36 W',
      '± 315 kWh · ± € 124 a year · separate, not in the house',
      ...['Modem', '22 W', 'Pc', '13 W', 'Tv', '9 W'],
      'the rest',
      '40 W',
    ],
  },
};

/** 0.5.4: a bridge of a week that earned (costBridge's form). */
const EARNED = {
  steps: [
    { part: 'shift', eur: -0.6, from: 0, to: -0.6 },
    { part: 'sun', eur: -0.2, from: -0.6, to: -0.8 },
  ],
  total: -0.8,
  main: 'shift',
  even: null,
  lo: -0.8,
  hi: 0,
};

/** The states an example does not show: no data yet, odd days, "today". */
function rareStates(lang: WidgetLang): Array<[WidgetKind, unknown, unknown]> {
  const of = <T>(kind: WidgetKind): T => example(kind, lang).data as T;
  const energy = of<EnergyWidget>('energy');
  const cost = of<CostWidget>('cost');
  const list = of<AppliancesWidget>('appliances').list;
  const own = lang === 'en' ? 'own use' : 'eigen verbruik';
  return [
    ...WIDGET_KINDS.map(k => [k, {}, {}] as [WidgetKind, unknown, unknown]),
    ...WIDGET_KINDS.map(
      k => [k, { error: 'x' }, {}] as [WidgetKind, unknown, unknown]
    ),
    [
      'battery',
      { ...of<BatteryWidget>('battery'), batteryW: 37, batteryText: own },
      {},
    ],
    [
      'energy',
      { ...energy, batteryW: 37, batteryOwnW: 37, gridW: -400, sunDcW: 20 },
      {},
    ],
    ['energy', { ...energy, batteryW: 1500 }, {}],
    ['energy', { ...energy, batteryW: 0 }, {}],
    ['flows', of('flows'), { period: 'today', plugs: '3' }],
    ['flows', { ...energy, flows: [], todayFlows: [] }, { period: 'today' }],
    ['flows', { ...energy, flows: [] }, {}],
    ['flows', { ...energy, flows: [{ from: 'sun', to: 'house', w: 300 }] }, {}],
    ['plan', {}, { day: 'tomorrow' }],
    ['plan', of('plan'), { day: 'today' }],
    ['prices', {}, { day: 'tomorrow' }],
    [
      'cost',
      {
        days: [{ ...cost.days[0]!, measured: null }],
        week: { n: 1, measured: null, none: 0.4, cheaper: 1, dearer: 0 },
      },
      {},
    ],
    // 0.5.4: a week in which the battery earned: shifting and
    // the stored sun brought more than nothing cost.
    ['cost', { ...cost, bridge: EARNED }, {}],
    ['appliances', { none: true }, {}],
    ['appliances', { list: [{ ...list[0]!, goodNow: true }] }, {}],
    // 0.4.28: now costs the same as the best moment.
    [
      'appliances',
      { list: [{ ...list[0]!, goodNow: true, nowCost: list[0]!.cost }] },
      {},
    ],
    ['base', { ...of<object>('base'), baseEurYear: null }, {}],
    // 0.5.4: the battery's stand-by from the setting, in the house
    // (no meter at its socket), without a price; and without plugs.
    [
      'base',
      {
        ...of<object>('base'),
        battery: {
          w: 36,
          measured: false,
          apart: false,
          kwhYear: 315,
          eurYear: null,
        },
      },
      {},
    ],
    ['base', { ...of<object>('base'), parts: [] }, {}],
  ];
}

describe('the widget pages in Dutch and English (0.4.27)', () => {
  it.each(WIDGET_KINDS)('%s: what the user reads', async kind => {
    expect(words(await draw(kind, 'nl'))).toEqual(TEXTS[kind].nl);
    expect(words(await draw(kind, 'en'))).toEqual(TEXTS[kind].en);
  });

  it('no Dutch stays in the English widgets, in no state', async () => {
    // Words of the pages and of view.ts; the plugs keep their own names.
    const dutch =
      /\b(accu|app rekent|stuurt|laden|laadt|laadstand|levert|stil|verbruik|zon|huis|net|terug|afname|nu|vandaag|morgen|tot|vanaf|daarna|prijs|prijzen|gem|laagst|goedkoop\w*|duurder|zonder|dagen|uur|kwartier|uitgerekend|gemeten|geen|meting|beurt|beste|klaar|jaar|nacht|altijd|rest van|breedte|bezig|gegevens|van|op de)\b/i;
    const nl = rareStates('nl');
    for (const [k, [kind, data, settings]] of rareStates('en').entries()) {
      const run = await draw(kind, 'en', data, settings);
      const en = words(run);
      expect(en.length, kind).toBeGreaterThan(0);
      for (const t of [run.atReady, ...en]) expect(t).not.toMatch(dutch);
      const [, nlData, nlSettings] = nl[k]!;
      const inDutch = words(await draw(kind, 'nl', nlData, nlSettings));
      expect(inDutch).toHaveLength(en.length);
      // A text that is the same in both is a number or a plug's name.
      const same = en.filter((t, i) => t === inDutch[i]);
      for (const t of same)
        expect(t).toMatch(
          /^([+\d]+ k?W|Server|Koken|Koelkast|Modem|Pc|Tv|Vaatwasser)$/
        );
    }
  });

  it('0.4.28: "a good moment" only when later is not cheaper', async () => {
    const said = async (nowCost: number): Promise<string> => {
      const { list } = example('appliances', 'nl').data as AppliancesWidget;
      const one = { ...list[0]!, goodNow: true, cost: 0.041, nowCost };
      return words(await draw('appliances', 'nl', { list: [one] }, {})).join();
    };
    expect(await said(0.058)).toContain('Nu starten kan gewoon · € 0,06');
    expect(await said(0.044)).toContain('Nu is een goed moment · € 0,04');
  });

  it('asks its data in the language it draws, and loads in it', async () => {
    for (const kind of WIDGET_KINDS) {
      const nl = await draw(kind, 'nl');
      const en = await draw(kind, 'en');
      expect([nl.uris, en.uris]).toEqual([['/?lang=nl'], ['/?lang=en']]);
      // These two show their labels at once instead.
      if (kind === 'battery' || kind === 'energy') continue;
      expect([nl.atReady, en.atReady]).toEqual(['Even geduld …', 'Loading…']);
    }
  });

  it('without translations: the language of the phone, else Dutch', async () => {
    const run = (
      __: (() => unknown) | undefined,
      phoneLanguage?: string
    ): Promise<PageRun> =>
      runPage(
        pageHtml('prices'),
        { __, api: () => Promise.resolve({}) },
        { phoneLanguage }
      );
    const failing = (): never => {
      throw new Error('no translations');
    };
    // P20: with what to do.
    const nl = [
      'Stroomprijs',
      'Geen prijzen: zet dynamische prijzen aan in Homey Energie.',
    ];
    const en = [
      'Electricity price',
      'No prices: turn on dynamic prices in Homey Energy.',
    ];
    expect(words(await run(failing))).toEqual(nl);
    expect(words(await run(undefined, 'nl-NL'))).toEqual(nl);
    expect(words(await run(failing, 'en-GB'))).toEqual(en);
    expect(words(await run(() => undefined, 'de-DE'))).toEqual(en);
  });

  it('says in its own language that the app does not answer', async () => {
    const run = (lang: string): Promise<PageRun> =>
      runPage(pageHtml('sun'), {
        __: translate(lang),
        api: () => Promise.reject(new Error('timeout')),
      });
    // P20: where to look, in words; the raw text only as the tooltip.
    const nl = await run('nl');
    expect(words(nl)).toEqual([
      'Nog geen gegevens. Open de app-instellingen, tab Vandaag, voor wat er nog nodig is.',
    ]);
    expect(words(await run('en'))).toEqual([
      'No data yet. Open the app settings, the Today tab, to see what is still needed.',
    ]);
    const tip: string[] = [];
    const walk = (n: FakeNode): void => {
      if (n.attrs.title) tip.push(n.attrs.title);
      n.children.forEach(c => {
        if (typeof c !== 'string') walk(c);
      });
    };
    walk(nl.root);
    expect(tip).toEqual(['timeout']);
  });

  it('P20: every widget says where to look when the app gives an error', async () => {
    for (const kind of WIDGET_KINDS) {
      const run = await draw(kind, 'en', { error: 'no plan' });
      expect(words(run)).toEqual([
        'No data yet. Open the app settings, the Today tab, to see what is still needed.',
      ]);
    }
  });

  it('P20: the plan widget says that the app first learns a day', async () => {
    const data = { now: EXAMPLE_AT, reservePct: null, days: [], modeText: '' };
    const wait = await draw('plan', 'nl', { ...data, firstPlanWait: true });
    expect(words(wait)).toContain(
      'Nog geen plan: de app meet eerst een dag je verbruik.'
    );
    const plain = await draw('plan', 'en', data);
    expect(words(plain)).toContain('No plan yet.');
  });
});

describe('what a kWh cost: dearer in red (0.4.27)', () => {
  it('draws a dearer day red, a cheaper one green, never in the blue of charging', async () => {
    const { days } = example('cost').data as CostWidget;
    const run = await draw('cost', 'nl');
    const fills: string[] = [];
    const dots: string[] = [];
    // 0.5.4: the bridge under it has bars of its own; here only
    // those of the days (the first chart).
    let charts = 0;
    const walk = (n: FakeNode): void => {
      if (n.tag === 'svg' && n.attrs.role) charts += 1;
      if (n.tag === 'rect' && charts === 1) fills.push(n.attrs.fill!);
      if (n.className === 'dot') dots.push(n.style.background!);
      for (const c of n.children) if (c instanceof FakeNode) walk(c);
    };
    walk(run.root);
    expect(fills.filter(f => f !== 'var(--c-bar)')).toEqual(
      days.map(d =>
        (d.measured ?? d.app) <= d.none ? 'var(--c-self)' : 'var(--c-bad)'
      )
    );
    expect(fills).toContain('var(--c-bad)');
    // The legend: cheaper, dearer, without a battery.
    expect(dots).toEqual(['var(--c-self)', 'var(--c-bad)', 'var(--c-bar)']);
    const html = pageHtml('cost');
    // A red for the light theme, a lighter one for the dark.
    expect(html).toMatch(/:root \{[^}]*--c-bad: #c62828;/);
    expect(html).toMatch(/\.homey-dark-mode \{\s*--c-bad: #ff8a80;/);
  });
});

describe('the widget APIs (0.4.27)', () => {
  it('pass the language of the page on to the app', async () => {
    for (const kind of WIDGET_KINDS) {
      const asked: unknown[][] = [];
      const widgetData = (...a: unknown[]): Promise<unknown> => {
        asked.push(a);
        return Promise.resolve('data');
      };
      const mod = (await import(`../../widgets/${kind}/api.ts`)) as {
        default: {
          getData(o: {
            homey: { app: unknown };
            query?: { lang?: unknown };
          }): Promise<unknown>;
        };
      };
      const homey = { app: { widgetData } };
      await mod.default.getData({ homey, query: { lang: 'en' } });
      await mod.default.getData({ homey });
      expect(asked).toEqual([
        [kind, 'en'],
        [kind, undefined],
      ]);
    }
  });
});
