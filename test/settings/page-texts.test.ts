import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SETTING_DEFS } from '../../lib/ems/plan-settings';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.4.28: what stands on the tabs of the settings page must be true, also in
 * the dark theme, and no line may break between a sign, "€" and the number.
 */

const html = readFileSync('settings/index.html', 'utf8');
const NBSP = String.fromCharCode(160);
const WJ = String.fromCharCode(8288);
/** The text with plain spaces, as it reads. */
const read = (s: string): string => s.split(NBSP).join(' ').split(WJ).join('');
/** A line may break at a plain space and, without a joiner, before "€". */
const pieces = (s: string): string[] =>
  s.split(' ').flatMap(x => x.split(/(?<=[+−±-])(?=€)/));

describe('a number stays with its sign and its unit', () => {
  const keep = (s: string): string => openSettings().page.keepUnits(s);

  it.each([
    'met de app −€ 1,55',
    'gem. € 0,331',
    'ICON 27 % · KNMI (automatisch) 43 %',
    'van wat een dag eerder was verwacht. Het was 102 %, dus',
    'de start scheelt +€ 0,05 per beurt, € 0,34 per beurt',
    '± € 1,26 per maand, −800 W, 2,92 kWh en 36 W',
    'wat het huis vraagt (verwacht ± 0,9 kWh)',
    'betaal je € 0,10 × 1,21 + € 0,1270 = € 0,2480 per kWh',
    'teruglevering € −0,02',
    'met hooguit 1.590 W laden (2.490 W nodig), 1.234.567 Wh',
    'op “Importprijs” met “Verschil € 0”',
  ])('%s', text => {
    const out = keep(text);
    expect(read(out)).toBe(text);
    pieces(out).forEach((p, i, all) => {
      expect(p).not.toMatch(/€$/);
      expect(p).not.toMatch(/^[+−±-]$/);
      const after = /[0-9]$/.test(all[i - 1] ?? '');
      const loose = after && /^(%|W|kWh|[0-9]{3}(?![0-9]))/.test(p);
      expect(loose, `${all[i - 1]} / ${p}`).toBe(false);
    });
    // Twice is the same as once: some texts pass two helpers.
    expect(keep(out)).toBe(out);
  });

  it('0.7.0: a message stored before it had a space in the thousands', () => {
    const s = openSettings();
    const old = 'met 1 590 W (2 490 W nodig), 1 234 567 Wh; 16 230 V';
    expect(read(s.page.keepUnits(old))).toBe(
      'met 1.590 W (2.490 W nodig), 1.234.567 Wh; 16 230 V'
    );
    s.page.NUM_EN = true;
    expect(read(s.page.keepUnits('at 1 590 W'))).toBe('at 1,590 W');
  });

  it('0.7.2: what holds until net metering ends is not said after it', () => {
    const old = (day: string): unknown =>
      openSettings({ nowMs: Date.parse(day) }).page.feedOld();
    expect(old('2026-12-31T12:00:00+01:00')).toBe(true);
    expect(old('2027-01-01T12:00:00+01:00')).toBe(false);
  });

  it('0.7.2: a connection stays on one line, "1 x 35 A"', () => {
    const { keepUnits } = openSettings().page;
    expect(keepUnits('met 1 x 35 A.')).toBe('met 1\u00a0x\u00a035\u00a0A.');
    expect(keepUnits('2 x per dag')).toBe('2 x per dag');
  });

  it('in the plan blocks, the tiles, the weights and the messages', () => {
    const s = openSettings();
    const { page, homey } = s;
    const block = page.blockEl(
      homey,
      '15-12 18:45-19:00 SELF 18',
      0,
      10,
      20,
      'Stroom is nu duur (gem. € 0,331).'
    ) as FakeEl;
    expect(block.textContent).toContain(`accu naar 18${NBSP}%`);
    expect(block.textContent).toContain(`gem. €${NBSP}0,331`);
    const tile = page.tile('Net', '−€ 1,55', 'gem. € 0,331') as FakeEl;
    expect(tile.textContent).toContain(`−${WJ}€${NBSP}1,55`);
    expect(tile.textContent).toContain(`gem. €${NBSP}0,331`);
    page.renderNotifyRecent(homey, [
      { ts: 1, text: 'plan (tijdlijn): laden (nu gem. € 0,34)' },
    ]);
    expect(s.byId('ntRecent').textContent).toContain(`gem. €${NBSP}0,34`);
    const box = page.el('div') as FakeEl;
    page.renderSolar(homey, box, {
      lastRunAt: 1,
      planes: [
        {
          name: 'Dak',
          kind: 'ac',
          kwp: 3,
          tilt: 35,
          compass: 180,
          todayKwh: 0,
        },
      ],
      weights: { best_match: 0.73, icon_seamless: 0.27 },
    });
    // 0.5.6: the weights stand in the fold that checks the forecast.
    expect(s.byId('solarMore').textContent).toContain(
      `KNMI (automatisch) 73${NBSP}% · ICON 27${NBSP}%`
    );
  });
});

describe('0.4.28: an empty battery in the plan and in "Nu"', () => {
  const s = openSettings();
  const block = (prev: number | undefined, soc: number, code = 'SELF') =>
    read(
      (
        s.page.blockEl(
          s.homey,
          `16-12 00:00-00:00 ${code} ${soc}`,
          null,
          10,
          prev,
          null
        ) as FakeEl
      ).textContent
    );

  it('is empty from the start, or is used until it is', () => {
    const until = 'tot de accu leeg is (ondergrens 10 %)';
    expect(block(18, 10)).toContain(until);
    expect(block(undefined, 10)).toContain(until);
    // P20 (question A): starting and staying at the limit is "Leeg".
    for (const prev of [10, 10.4, 11]) {
      expect(block(prev, 10)).toMatch(/^Leeg/);
      expect(block(prev, 10)).toContain(' · minimum bereikt (10 %)');
      expect(block(prev, 10)).not.toContain(until);
    }
    // With charge left at the end: nothing about empty.
    expect(block(10, 30)).not.toContain('leeg');
  });

  it('the same in the tile with the charge of now', () => {
    const now = (soc: number): string =>
      read(
        (
          s.page.nowCard(s.homey, {
            status: {
              lastRunAt: 1,
              last: { a0: 'SELF', soc, soc0: 10, res: null, min: 10 },
            },
          }) as FakeEl
        ).textContent
      );
    expect(now(10)).toContain('Leeg minimum bereikt (10 %)');
    expect(now(13)).toContain('tot de accu leeg is (ondergrens 10 %)');
  });
});

describe('0.4.28: the example day on tab Uitleg', () => {
  const s = openSettings();
  const { now, use, r } = s.page.sampleDay() as {
    now: number;
    use: (t: number) => number;
    r: {
      today: Array<{ t: number; w: number; soc: number }>;
      status: {
        last: { soc: number; res: number };
        plan: { rows: Array<{ t: number; a: string; soc: number }> };
        prices: { days: Array<{ start: number; q: number[] }> };
        planNotes: {
          trade: Record<
            'charge' | 'use',
            Record<'from' | 'to' | 'price', number>
          >;
          hold: { from: number; to: number; socPct: number };
        };
      };
    };
  };
  const { start, q } = r.status.prices.days[0]!;
  const Q = 900_000;
  const price = (t: number): number => q[(t - start) / Q]!;
  const { rows } = r.status.plan;
  const of = (a: string): typeof rows => rows.filter(x => x.a.startsWith(a));

  it('is cheap when it charges and dear when the house uses it', () => {
    const buys = of('G').map(x => price(x.t));
    const gives = of('SELF').map(x => price(x.t));
    // Cheaper than any quarter that is left of the day, but one of the same.
    expect(Math.max(...buys)).toBeLessThan(Math.min(...gives));
    expect(Math.min(...buys)).toBe(Math.min(...q));
    expect(Math.max(...gives)).toBe(Math.max(...q));
    // The use is the most in the evening, too.
    expect(use(start + 18.5 * 3_600_000)).toBeGreaterThan(
      2 * use(start + 13 * 3_600_000)
    );
  });

  it('is measured before "nu" and planned after it, with one charge', () => {
    expect(now).toBe(start + 11.5 * 3_600_000);
    expect(r.today).toHaveLength(46);
    expect(r.today.every(m => m.t < now)).toBe(true);
    expect(rows[0]!.t).toBe(now);
    expect(r.status.last.soc).toBe(rows[0]!.soc);
    const cls = (s.page.tdSample(s.homey) as FakeEl)
      .querySelectorAll('rect')
      .map(x => x.getAttribute('class') ?? '')
      .filter(x => /^td-f /.test(x));
    expect(cls).toEqual([
      'td-f td-out td-past',
      'td-f td-keep td-past',
      'td-f td-keep',
      'td-f td-in',
      'td-f td-keep',
      'td-f td-out',
      'td-f td-res-f',
    ]);
  });

  it('says of itself what the notes above it say', () => {
    const { trade, hold } = r.status.planNotes;
    const mean = (from: number, to: number): number => {
      const some = q.slice((from - start) / Q, (to - start) / Q);
      return some.reduce((a, b) => a + b, 0) / some.length;
    };
    for (const [k, a] of [
      ['charge', 'G'],
      ['use', 'SELF'],
    ] as const) {
      const x = trade[k];
      const its = of(a).filter(y => y.t >= now);
      expect([x.from, x.to], k).toEqual([its[0]!.t, its.at(-1)!.t + Q]);
      expect(x.price, k).toBeCloseTo(mean(x.from, x.to), 6);
    }
    // It holds what it charged until the house uses it.
    expect([hold.from, hold.to]).toEqual([trade.charge.to, trade.use.from]);
    expect(hold.socPct).toBe(rows.find(x => x.t === hold.from)!.soc);
    // And ends at the reserve, as the text above it says.
    expect(rows.at(-1)!.soc).toBeGreaterThanOrEqual(r.status.last.res);
    expect(rows.at(-1)!.soc).toBeLessThanOrEqual(r.status.last.res + 3);
  });
});

describe('0.4.28: one line is not "1 regels"', () => {
  it.each([
    [1, '1 regel'],
    [2, '2 regels'],
  ])('%i', (n, text) => {
    const s = openSettings();
    const det = s.page.foldList(
      s.homey,
      'di 15-12',
      Array<string>(n).fill('x'),
      'app'
    ) as FakeEl;
    const head = det.querySelectorAll('summary')[0]!.textContent;
    expect(head).toBe(`di 15-12 · ${text}`);
  });
});

describe('the colours (light and dark)', () => {
  it('a legend box gets the colour of its bars in the dark theme', () => {
    const bars = [
      ...html.matchAll(/svg \[fill='(#\w+)'\] \{\s*fill: (#\w+);/g),
    ];
    expect(bars.length).toBeGreaterThan(3);
    for (const [, light, dark] of bars) {
      const at = html.indexOf(`.ov-sw[data-fill='${light}']`);
      expect(at, `legend box ${light}`).toBeGreaterThan(0);
      expect(html.slice(at, html.indexOf('}', at))).toContain(dark);
    }
  });

  const start = new Date().setHours(0, 0, 0, 0);
  const days = [
    {
      date: '2026-12-15',
      start,
      q: Array.from({ length: 96 }, (_, i) => 0.3 + (i % 7) / 100),
      avg: 0.331,
      min: 0.3,
      max: 0.36,
      minAt: '00:00',
      maxAt: '01:30',
    },
  ];
  // 0.5.4: the colour of every quarter is its step within the day (the
  // coin); the cheapest and dearest quarter are in the table below.
  it('every quarter in the colour of its step, also in the legend', () => {
    const s = openSettings();
    const chart = s.page.priceChart(s.homey, {
      intervalMin: 15,
      days,
    }) as FakeEl;
    const fills = chart
      .querySelectorAll('rect')
      .map(r => r.getAttribute('fill'));
    const coin = ['#17663e', '#38a169', '#8c96a5', '#e07b00', '#c62828'];
    expect(new Set(fills)).toEqual(new Set(coin));
    const legend = chart
      .all()
      .filter(x => x.className === 'ov-sw')
      .map(x => x.getAttribute('data-fill'));
    expect(legend).toEqual(coin);
    // 0.4.28: "nu" in the strip above the bars, not on the dearest one.
    const y = (tag: string, of: (x: FakeEl) => boolean): number[] =>
      chart
        .querySelectorAll(tag)
        .filter(of)
        .map(x => Number(x.getAttribute('y')));
    const word = nl('settings.overview.now_short');
    const now = y('text', x => x.textContent === word);
    expect(now).toHaveLength(1);
    expect(now[0]).toBeLessThan(Math.min(...y('rect', () => true)));
  });

  it('says nothing that holds in the light theme only', () => {
    for (const lang of ['nl', 'en']) {
      const t = JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8'));
      for (const text of [
        t.settings.day.how_1,
        t.settings.day.how_2,
        t.settings.help.colors_2,
        t.settings.help.colors_3,
        t.settings.help.plan_pic,
        t.settings.charts.sun_forecast,
      ]) {
        expect(text).not.toMatch(/lichter|donker|lighter|dark/);
      }
    }
  });
});

// 0.5.8: the app knows more models than the S2400. A text may name it only
// where the S2400 itself is meant (a measured fact, the model list, the default).
describe('0.5.8: "S2400" only where that model is meant', () => {
  const allowed = [
    'settings.help.rte_7',
    // 0.6.7: which battery was tested.
    'pair.brand.intro',
    'settings.help.support_1',
    'settings.help.support_2',
    'settings.steer.lock_ok_model',
    'settings.plan_settings.cap_unset',
    'settings.plan_settings.cap_unset_other',
    'settings.plan_settings.capKwh_help',
    'settings.sources.battery_meter_missing',
    // 0.7.2: what the maker of the app tested, on his website.
    'settings.maker.help_6',
  ].sort();
  const keysWith = (lang: string): string[] => {
    const found: string[] = [];
    const walk = (node: unknown, path: string): void => {
      if (typeof node === 'string') {
        if (/S2400/i.test(node)) found.push(path);
      } else if (node && typeof node === 'object') {
        for (const [k, v] of Object.entries(node))
          walk(v, path ? `${path}.${k}` : k);
      }
    };
    walk(JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')), '');
    return found.sort();
  };

  it('names it in the same few texts in Dutch and English', () => {
    expect(keysWith('nl')).toEqual(allowed);
    expect(keysWith('en')).toEqual(allowed);
  });

  it('calls the device in Homey “the battery” at the two limits', () => {
    for (const lang of ['nl', 'en']) {
      const ps = JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8'))
        .settings.plan_settings;
      const word =
        lang === 'nl' ? 'van de accu in Homey' : 'of the battery in Homey';
      for (const key of [
        'minSocPct_help',
        'maxSocPct_help',
        'device_minSocPct',
        'device_maxSocPct',
      ]) {
        expect(ps[key]).toContain(word);
      }
    }
  });
});

describe('tab Vandaag', () => {
  it('says that the sun is a forecast and what place 75 means', () => {
    const s = openSettings();
    s.page.renderOverview(s.homey, {
      status: {
        prices: {
          now: { price: 0.356, rank: 75, of: 96 },
          days: [{ avg: 0.331 }],
        },
      },
      solar: {
        planes: [
          { todayKwh: 0.21, tomorrowKwh: 0.48 },
          { todayKwh: 0.09, tomorrowKwh: 0.23 },
        ],
      },
    });
    const text = read(s.byId('overviewMore').textContent);
    // 0.5.0: in the row "Zon, prijs en weer", and how to read it.
    expect(text).toContain('Zon (verwacht)0,30 kWhmorgen 0,71 kWh');
    expect(text).toContain(
      // 0.6.0: the place in words (was "plek 75 van 96 vandaag (1 = goedkoopst)").
      '(74 van de 96 kwartieren vandaag zijn goedkoper); gemiddeld vandaag € 0,331'
    );
  });
});

describe('tab Plan: the own settings', () => {
  const own = (set: string | null, feedIn: unknown = null): string => {
    const s = openSettings();
    return read(s.page.ownSettings(s.homey, set, feedIn));
  };

  it('with their unit and a comma', () => {
    expect(own('dischargeW=1100 · ownW=36 · reservePct=0')).toBe(
      'Ontlaadvermogen 1.100 W · Stand-by van de accu (eigen verbruik) 36 W · ' +
        'Reserve voor stroomuitval 0 %'
    );
    expect(own('exportEur=0.02')).toBe(
      'Terugleververgoeding na de saldering € 0,02 per kWh'
    );
    expect(own('switchEur=0.01')).toBe('Drempel om te wisselen € 0,01');
    expect(own(null)).toBe('');
  });

  it('names the supplier instead of the fixed amount that does not count', () => {
    const name = 'Zonneplan';
    expect(
      own('ownW=36 · exportEur=0.02', { supplier: 'zonneplan', name })
    ).toBe(
      'Stand-by van de accu (eigen verbruik) 36 W · ' +
        'Teruglevering na de saldering volgens de regels van Zonneplan'
    );
  });

  it('gives every setting the unit it has bij Instellen, Accu', () => {
    for (const d of SETTING_DEFS.filter(x => x.kind === 'number')) {
      const unit = d.unit.startsWith('€') ? '€' : d.unit;
      const text = own(`${d.id}=1.5`);
      expect(text, d.id).toContain('1,5');
      expect(text, d.id).toContain(unit);
    }
  });
});

describe('tab Sturing: what Schaduw writes', () => {
  const said = (group: object | null, view: object | null = null): string => {
    const s = openSettings();
    s.page.renderSteer(s.homey, {
      steer: {
        mode: 'shadow',
        selfMode: 'self',
        live: { interlock: { ok: true, reasons: [] } },
      },
    });
    if (group) {
      // The group comes after the steering, as on the phone.
      s.api['GET /group'] = () => ({ settings: group, plugs: [], view });
      s.page.loadGroup(s.homey);
    }
    return s.byId('steerStatus').textContent;
  };
  const group = { shared: true, amps: 16, plugs: ['wash'], intervene: true };
  const exception = nl('settings.steer.now_group');

  it('names the exception when the app may step in on the group', () => {
    expect(said(group)).toContain(nl('settings.steer.now_shadow'));
    expect(said(group)).toContain(exception);
  });

  it('and not when it may not', () => {
    expect(said(null)).not.toContain(exception);
    expect(said({ ...group, intervene: false })).not.toContain(exception);
    expect(said({ ...group, shared: false })).not.toContain(exception);
    expect(said(group, { mayAct: false, whyNot: 'x' })).not.toContain(
      exception
    );
  });

  it('does not claim that nothing steers', () => {
    expect(said(null)).toContain('neemt het sturen dan over');
    expect(said(null)).not.toContain('stuurt niets anders');
  });
});

describe('Instellen, Opnemen and Instellen, Meters en zon', () => {
  it('counts the first year with the minute values', () => {
    const s = openSettings();
    const caps = Array.from({ length: 113 }, (_, i) => `x${i}`);
    s.page.recOptions = [
      {
        id: 'a',
        name: 'a',
        available: true,
        capabilities: caps.map(id => ({ id, title: id, use: 'none' })),
      },
    ];
    s.page.recSelection = { devices: { a: { name: 'a', caps } } };
    s.page.recEstimate = {
      rawRowsPerSignalPerDay: 301,
      rawBytesPerRow: 24,
      summaryRowsPerSignalPerDay: 121,
      summaryBytesPerRow: 74,
    };
    s.byId('retention').value = '365';
    s.page.renderSummary(s.homey);
    expect(s.byId('recAdvice').textContent).toContain(
      '± 667 MB opslag in het eerste jaar'
    );
    // Six columns on a phone: the unit may go onto the next line, and it
    // still reads as one name.
    const names = (s.byId('recEstimate').children[1] as FakeEl)
      .children[0] as FakeEl;
    expect(read((names.children[1] as FakeEl).textContent)).toBe('30 dagen');
    expect(names.querySelectorAll('wbr')).toHaveLength(4);
    // The chosen values without an upper limit that is never reached.
    expect(s.byId('recSummary').textContent).toBe(
      'Gekozen: 113 waarden van 1 apparaten'
    );
  });

  it('shows a switch as uit and a number with a comma', () => {
    const s = openSettings();
    const text = (c: object): string =>
      read(s.page.candidateText(s.homey, { name: 'EMS', ...c }));
    expect(text({ value: false })).toBe('EMS · uit');
    expect(text({ value: true })).toBe('EMS · aan');
    expect(text({ value: 0.56, units: 'kWh' })).toBe('EMS · 0,56 kWh');
    expect(text({ value: null })).toBe('EMS · —');
  });
});

describe('Inzicht, Accu', () => {
  it('says that today is not over yet', () => {
    const s = openSettings();
    const day = (date: string) => ({
      date,
      meterInKwh: 2.92,
      meterOutKwh: 5.63,
      pvDcKwh: 0.06,
      efficiency: 1.89,
    });
    s.page.renderBalance(s.homey, [
      {
        name: 'accu',
        meterName: 'stekker',
        days: [day(s.page.localIso(-1)), day(s.page.localIso(0))],
      },
    ]);
    // 0.5.6: the day stands in the line that opens its card.
    const heads = s
      .byId('balance')
      .all()
      .filter(x => x.className === 'ux4-ft')
      .map(x => x.textContent);
    expect(heads[0]).toContain(`(${nl('settings.balance.so_far')})`);
    expect(heads[1]).not.toContain(nl('settings.balance.so_far'));
  });
});

describe('Hulp, Systeem: the events', () => {
  const title = (n: number): string => {
    const s = openSettings();
    s.page.renderDatabase(s.homey, {
      storage: { layer: 1, attempts: [] },
      recorder: { errors: [] },
      growth: {},
      webApi: {},
      summary: {},
      lastValues: [],
      events: Array.from({ length: n }, (_, i) => ({
        ts: i,
        kind: 'write',
        text: 'ok',
      })),
    });
    // 0.5.6: the events have their own part of the tab.
    return s.byId('sysEvents').querySelectorAll('p')[0]!.textContent;
  };

  it('says it when there are more than it shows', () => {
    expect(title(59)).toBe(nl('settings.db.events'));
    expect(title(60)).toBe(nl('settings.db.events_last'));
  });
});

describe('rows of buttons', () => {
  it('get their space from the row, not from the margin of a button', () => {
    const css = html
      .slice(html.indexOf('<style>') + 7, html.indexOf('</style>'))
      .replace(/\/\*[\s\S]*?\*\//g, '');
    /** Every declaration of a selector, as written in the page. */
    const of = (selector: string): string =>
      [...css.matchAll(/([^{}]+)\{([^{}]*)\}/g)]
        .filter(([, names]) =>
          names!.split(',').some(x => x.trim() === selector)
        )
        .map(([, , body]) => body)
        .join('');
    for (const row of ['.buttons', '.seg', '.ov-days']) {
      expect(of(row), row).toContain('gap: 0.5em;');
      expect(of(`${row} button`), row).toContain('margin: 0 !important;');
    }
  });
});

describe('Hulp, Kleuren en de grafiek', () => {
  // A sunny day has blue stripes in the band; the text named only plain blue.
  it('names every colour and stripe of the band', () => {
    for (const [lang, words] of [
      ['nl', ['gestreept: met eigen zon', 'grijs gestreept']],
      ['en', ['striped: from the sun', 'grey stripes']],
    ] as const) {
      const all = JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
        settings: { help: Record<string, string> };
      };
      for (const x of words) expect(all.settings.help.colors_2).toContain(x);
    }
  });
});
