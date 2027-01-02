import { describe, expect, it } from 'vitest';
import {
  FEED_IN_CHECKED,
  FEED_IN_PRESETS,
  readFeedIn,
} from '../../lib/ems/feed-in';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.0 (D3b): the symbols of tab Plan and Overzicht in more places of the
 * settings page, each with its word. Tab Zon en weer: today and tomorrow on
 * top (as tab Plan) and the weather of each day and hour with its drawing,
 * as the app chose it (`symbols.weather`, a clear hour after dark being the
 * night). Tab Prijzen en kosten: the step of the price now. Tab Accu: what
 * the battery does now, from the reading Overzicht shares. Without the new
 * data from the app every word stands as before.
 */

const NBSP = String.fromCharCode(160);
const NBH = String.fromCharCode(8209);
const read = (s: string): string =>
  s.split(NBSP).join(' ').split(NBH).join('-');
/** The drawings inside, by a class (an SVG has its class as an attribute). */
const svgs = (box: FakeEl, cls = 'ds-sym'): FakeEl[] =>
  [box, ...box.all()].filter(
    x =>
      x.tag === 'svg' &&
      (x.getAttribute('class') ?? '').split(' ').includes(cls)
  );
const kindOf = (svg: FakeEl): string =>
  (svg.getAttribute('class') ?? '').replace('ds-sym ', '');
/** Tue 15-12-2026 at a local time. */
const at = (h: number, m = 0, day = 15): number =>
  new Date(2026, 11, day, h, m).getTime();
const NOW = at(19, 5);

const weather = {
  at: NOW - 3_600_000,
  days: [
    { date: '2026-12-15', code: 3, tMin: 3.8, tMax: 7.9, cloud: 90, rain: 0 },
    {
      date: '2026-12-16',
      code: 61,
      tMin: 3.5,
      tMax: 7.6,
      cloud: 95,
      rain: 4.1,
    },
    { date: '2026-12-17', code: 1, tMin: 1, tMax: 5, cloud: 10, rain: 0 },
  ],
  // Every third hour is shown: 19:00 and 22:00.
  hours: [19, 20, 21, 22].map(h => ({
    t: at(h),
    temp: 5,
    cloud: 10,
    code: h === 22 ? 0 : 3,
    rain: 0,
  })),
};
const solar = {
  lastRunAt: NOW - 600_000,
  forecastAt: NOW - 600_000,
  lastError: null,
  notes: [],
  location: { source: 'homey', lat: 52.1, lon: 5.1 },
  planes: [
    {
      name: 'Dak',
      kind: 'ac',
      kwp: 2,
      tilt: 30,
      compass: 180,
      todayKwh: 0.3,
      tomorrowKwh: 0.46,
    },
  ],
  weights: null,
  backtest: null,
  weather,
};
/** As GET /ems/shadow sends them (lib/view/symbols.ts, pageSymbols). */
const symbols = {
  days: [
    {
      date: '2026-12-15',
      sunKwh: 0.3,
      sun: { step: 1, good: 2.1, pct: 14 },
      code: 3,
      weather: 'cloudy',
    },
    {
      date: '2026-12-16',
      sunKwh: 0.46,
      sun: { step: 1, good: 2.1, pct: 22 },
      code: 61,
      weather: 'rain',
    },
  ],
  price: { step: 4, flat: false, avg: 0.324, spread: 0.092 },
  weatherNow: 'night',
  weather: {
    days: [
      { date: '2026-12-15', kind: 'cloudy' },
      { date: '2026-12-16', kind: 'rain' },
      { date: '2026-12-17', kind: 'clear' },
    ],
    hours: [
      { t: at(19), kind: 'cloudy' },
      { t: at(20), kind: 'cloudy' },
      { t: at(21), kind: 'cloudy' },
      // Clear after dark: the night.
      { t: at(22), kind: 'night' },
    ],
  },
};
const prices = {
  intervalMin: 15,
  formula: null,
  exportFormula: null,
  now: { price: 0.349, rank: 76, of: 96 },
  days: [
    {
      date: '2026-12-15',
      avg: 0.324,
      min: 0.279,
      minAt: '03:00',
      max: 0.371,
      maxAt: '18:00',
      start: at(0),
      q: Array<number>(96).fill(0.33),
    },
  ],
};

describe('Inzicht, Zon', () => {
  const open = () => openSettings({ nowMs: NOW });

  it('today and tomorrow on top: the weather and the sun, each with its symbol', () => {
    const s = open();
    s.page.renderSun(s.homey, { solar, symbols, status: {} });
    const box = s.byId('solar');
    const days = box.children[0] as FakeEl;
    expect(days.className).toBe('ds-days');
    expect(read(days.textContent)).toContain('vandaag di 15-12');
    expect(read(days.textContent)).toContain('morgen wo 16-12');
    expect(svgs(days).map(kindOf)).toEqual([
      'ds-wx',
      'ds-sun',
      'ds-wx',
      'ds-sun',
    ]);
    expect(read(days.textContent)).toContain(
      nl('settings.planview.day_sun').replace(
        '{word}',
        nl('settings.symbols.sun_1')
      )
    );
  });

  // 0.7.7 (M183): in the evening it still said "1,48 kWh", and 0,39 came.
  it('today: how much came of what was expected', () => {
    const line = (today: object | null, nowMs = NOW): string => {
      const s = openSettings({ nowMs });
      s.page.renderSun(s.homey, { solar, symbols, status: { today } });
      return read((s.byId('solar').children[0] as FakeEl).textContent);
    };
    const dayS = Math.floor(NOW / 86_400_000) * 86_400 - 3600;
    const d = { quarters: 40, sunKwh: 0.39, dayS };
    const plain = line(null);
    const kwh = /(\d+,\d\d) kWh/.exec(plain)![1]!;
    expect(line(d)).toContain(`0,39 van ${kwh} kWh`);
    // Only today; tomorrow has a forecast and nothing else.
    expect(line(d).match(/ van [\d,]+ kWh/g)).toHaveLength(1);
    // Not measured, no quarter yet, or still of yesterday: as it was.
    expect(line({ ...d, sunKwh: null })).toBe(plain);
    expect(line({ ...d, quarters: 0 })).toBe(plain);
    expect(line({ ...d, dayS: dayS - 86_400 })).toBe(plain);
    expect(line({ ...d, dayS: undefined })).toBe(plain);
    // Nothing came: in the morning it still can, in the evening it says so.
    const at = (h: number): number => (dayS + h * 3600) * 1000;
    expect(line({ ...d, sunKwh: 0 }, at(9))).not.toMatch(/ van [\d,]+ kWh/);
    expect(line({ ...d, sunKwh: 0 }, at(20))).toContain(`0,00 van ${kwh} kWh`);
  });

  it('the weather of each day and hour with the drawing the app chose', () => {
    const s = open();
    s.page.renderSun(s.homey, { solar, symbols, status: {} });
    const box = s.byId('weather');
    const [days, hours] = box.querySelectorAll('table');
    // 0.6.0: on a phone the column Neerslag was cut off: both tables keep
    // to the width of the page (tbl-fit) and have short column names.
    expect(days!.className).toBe('tbl-fit wx-tbl');
    expect(hours!.className).toBe('tbl-fit wx-tbl');
    const names = (t: FakeEl): string[] =>
      (t.querySelector('tr')!.children as FakeEl[]).map(c => c.textContent);
    expect(names(days!)).toEqual([
      'Dag',
      'Weer',
      'Temp.',
      'Wolken',
      'Neerslag',
    ]);
    expect(names(hours!)).toEqual(['Tijd', 'Weer', '°C', 'Wolken', 'Neerslag']);
    for (const n of [...names(days!), ...names(hours!)])
      expect(n.length).toBeLessThanOrEqual(8);
    // The day in the language of the page, whatever the browser speaks.
    for (const tr of hours!.querySelectorAll('tr').slice(1))
      expect((tr.children[0] as FakeEl).textContent).toMatch(
        /^(zo|ma|di|wo|do|vr|za) \d\d:00$/
      );
    // The second column: drawing and words of Open-Meteo's code.
    const col = (t: FakeEl): FakeEl[] =>
      t
        .querySelectorAll('tr')
        .slice(1)
        .map(r => r.children[1] as FakeEl);
    const dayCells = col(days!);
    expect(dayCells.map(c => c.textContent)).toEqual([
      nl('settings.weather.wmo_3'),
      nl('settings.weather.wmo_61'),
      nl('settings.weather.wmo_1'),
    ]);
    expect(dayCells.map(c => svgs(c).map(kindOf))).toEqual([
      ['ds-wx'],
      ['ds-wx'],
      ['ds-wx'],
    ]);
    const hourCells = col(hours!);
    expect(hourCells.map(c => c.textContent)).toEqual([
      nl('settings.weather.wmo_3'),
      nl('settings.weather.wmo_0'),
    ]);
    // The same drawing as the help card shows for "nacht (helder)".
    const night = s.page.dsSymbol('wx', 'night') as FakeEl;
    const at22 = svgs(hourCells[1]!)[0]!;
    expect(at22.all().map(x => x.attrs)).toEqual(night.all().map(x => x.attrs));
    const cloudy = s.page.dsSymbol('wx', 'cloudy') as FakeEl;
    expect(
      svgs(hourCells[0]!)[0]!
        .all()
        .map(x => x.attrs)
    ).toEqual(cloudy.all().map(x => x.attrs));
  });

  it('an answer without the drawings (an older app): the words as before', () => {
    const s = open();
    const old = {
      days: symbols.days,
      price: symbols.price,
      weatherNow: 'night',
    };
    s.page.renderSun(s.homey, { solar, symbols: old, status: {} });
    const box = s.byId('weather');
    expect(svgs(box)).toHaveLength(0);
    const first = box.querySelectorAll('tr')[1]!;
    expect((first.children[1] as FakeEl).textContent).toBe(
      nl('settings.weather.wmo_3')
    );
    // Nothing at all: no row of days, no error.
    const none = open();
    none.page.renderSun(none.homey, { solar: null, status: {} });
    expect(none.byId('solar').querySelectorAll('.ds-days')).toHaveLength(0);
    expect(none.byId('weather').textContent).toBe(nl('settings.weather.none'));
    // Garbage in the drawings: words only.
    const odd = open();
    odd.page.renderSun(odd.homey, {
      solar,
      symbols: { weather: { days: [null, { date: 7 }], hours: 'x' } },
      status: {},
    });
    expect(svgs(odd.byId('weather'))).toHaveLength(0);
  });
});

describe('Inzicht, Kosten: the price now', () => {
  const line = (sym: unknown): FakeEl => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderPrices(s.homey, { prices }, sym);
    return s.byId('prices').querySelector('p')!;
  };

  it('its step first, with the symbol, as on Overzicht', () => {
    const p = line(symbols);
    expect(read(p.textContent)).toBe(
      // 0.6.0: the place in words (was "plek 76 van 96 (1 = goedkoopst)").
      'Nu: duur · € 0,3490 · 75 van de 96 kwartieren vandaag zijn goedkoper'
    );
    expect(svgs(p).map(kindOf)).toEqual(['ds-price']);
    const flat = line({ ...symbols, price: { step: 3, flat: true } });
    expect(read(flat.textContent)).toContain('Nu: gemiddeld · € 0,3490');
  });

  it('without a step: the line of before 0.5.0', () => {
    // 0.6.0: the place in words here too.
    const before =
      'Nu: € 0,3490 · 75 van de 96 kwartieren vandaag zijn goedkoper';
    for (const sym of [
      null,
      undefined,
      {},
      { price: null },
      { price: { step: 'x' } },
    ]) {
      const p = line(sym);
      expect(read(p.textContent), JSON.stringify(sym)).toBe(before);
      expect(svgs(p)).toHaveLength(0);
    }
  });

  it('keeps its step when the suppliers come in and the tab is drawn again', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.lastShadow = { status: { prices }, symbols };
    // The answer of GET /feedin redraws the tab (the calculator with it).
    s.api['GET /feedin'] = () => ({
      presets: FEED_IN_PRESETS,
      checked: FEED_IN_CHECKED,
      unclear: [],
      choice: readFeedIn(null),
      rule: null,
      end: '2027-01-01',
      status: null,
    });
    s.page.loadFeedIn(s.homey);
    expect(s.asked).toContain('GET /feedin');
    const p = s.byId('prices').querySelector('p')!;
    expect(read(p.textContent)).toContain('Nu: duur · € 0,3490');
    expect(svgs(p).map(kindOf)).toEqual(['ds-price']);
  });
});

describe('Inzicht, Accu: what the battery does now', () => {
  const card = (n: unknown): FakeEl | null => {
    const s = openSettings({ nowMs: NOW });
    return s.page.batteryNowCard(s.homey, n) as FakeEl | null;
  };
  const reading = {
    at: NOW - 12_000,
    socPct: 45,
    socketW: -593,
    batteryW: -600,
  };

  // 0.5.6: the same first line as "Nu" on tab Overzicht. 0.7.2: the battery
  // itself beside it, with the sign of that action in its head.
  it('delivering, charging or idle: one line, and the battery with that sign', () => {
    for (const [w, kind, words] of [
      [-593, 'self', 'levert 593 W aan het huis'],
      [1500, 'charge', 'laadt 1.500 W'],
      [37, 'hold', 'staat stil'],
      [-15, 'hold', 'staat stil'],
      [61, 'charge', 'laadt 61 W'],
    ] as const) {
      const c = card({ ...reading, socketW: w })!;
      const line = c.querySelector('.ux1-now-head')!;
      expect(line.className, String(w)).toBe(`ux1-now-head ux1-k-${kind}`);
      expect(svgs(line)).toEqual([]); // not a second time
      expect(c.querySelector('.bt')!.className, String(w)).toBe(
        `bt bt-${kind}`
      );
      expect(read(c.textContent)).toBe(
        `Nubijgewerkt 12 s geleden${'Accu 45 % vol · '}${words}`
      );
    }
    // From the grid, or with the own sun, as on Overzicht.
    expect(
      read(card({ ...reading, socketW: 1094, p1W: 3702 })!.textContent)
    ).toContain('Accu 45 % vol · laadt 1.094 W uit het net');
    // The sign of that action is the one of the top of Vandaag.
    const s = openSettings({ nowMs: NOW });
    s.page.ovNow = reading;
    const top = s.page.nowCard(s.homey, {
      status: { lastRunAt: NOW, last: { a0: 'SELF', soc: 45, min: 10 } },
    }) as FakeEl;
    const sign = (c: FakeEl): unknown[] =>
      c.querySelectorAll('.bt-sign').map(x => x.attrs.d);
    expect(sign(card(reading)!)).toHaveLength(1);
    expect(sign(card(reading)!)).toEqual(sign(top));
  });

  it('0.7.2: which battery it is, once the app knows, and how to read it', () => {
    const s = openSettings({ nowMs: NOW });
    const says = (battery: object | null): string => {
      s.page.lastShadow = { battery };
      return read(
        (s.page.batteryNowCard(s.homey, reading) as FakeEl).textContent
      );
    };
    const none = { model: null, name: null, units: null };
    for (const b of [null, none]) expect(says(b)).not.toMatch(/module|S2400/);
    expect(says({ model: 'S2400', name: 'S2400', units: 3 })).toContain(
      'S2400 met 3 modules'
    );
    expect(says({ model: 'S2400AC', name: 'S2400 AC', units: 1 })).toContain(
      'S2400 AC met 1 module'
    );
    // One closed cabinet has no modules.
    const u8 = says({ model: 'U8000AC', name: 'U8000 AC', units: 1 });
    expect(u8).toContain('U8000 AC');
    expect(u8).not.toContain('module');
    // Its two lines, in words as well: the reserve only when there is one,
    // the lower limit until the limits have a line of their own.
    const lines = (last: object): string => {
      s.page.lastShadow = { battery: none, status: { last } };
      const c = s.page.batteryNowCard(s.homey, reading) as FakeEl;
      return c
        .querySelectorAll('.bt-side > .muted')
        .map(x => read(x.textContent))
        .join(' | ');
    };
    expect(lines({ min: 10, res: 30 })).toBe(
      'Ondergrens 10 %, reserve voor stroomuitval 30 %'
    );
    expect(lines({ min: 10, res: 0 })).toBe('Ondergrens 10 %');
    s.page.planDevice = { minPct: 10, maxPct: 100 };
    expect(lines({ min: 10, res: 30 })).toBe('Reserve voor stroomuitval 30 %');
    s.page.planDevice = null;
    // The fold under it, for who wants to know what the lines are.
    s.api['GET /ems/now'] = () => reading;
    s.page.activeTab = 'battery';
    s.page.load(s.homey);
    const how = s
      .byId('battNow')
      .querySelectorAll('details')
      .find(x => read(x.textContent).startsWith('Zo lees je deze tekening'))!;
    expect(how.open).toBe(false);
    expect(read(how.textContent)).toContain(
      'de stippellijn de reserve voor stroomuitval (noodstroomreserve)'
    );
  });

  it('the same words as the top of tab Vandaag', () => {
    const s = openSettings({ nowMs: NOW });
    const now = { ...reading, socketW: 1094, p1W: 3702 };
    s.page.ovNow = now;
    const ov = s.page.nowCard(s.homey, {
      status: {
        lastRunAt: NOW,
        last: { a0: 'SELF', soc: 45, soc0: 45, res: null, min: 10 },
      },
    }) as FakeEl;
    const accu = s.page.batteryNowCard(s.homey, now) as FakeEl;
    // 0.7.0: there the charge stands at the battery, not in the line.
    const does = 'laadt 1.094 W uit het net';
    expect(read(ov.querySelector('.ux1-now-head')!.textContent)).toBe(
      `Je accu ${does}`
    );
    expect(read(ov.querySelector('.td-cell strong')!.textContent)).toBe('45 %');
    // 0.7.2: the same battery beside both, smaller here.
    expect(ov.querySelector('.bt')!.className).toBe('bt bt-charge');
    expect(accu.querySelector('.bt')!.className).toBe('bt bt-charge');
    expect(read(accu.querySelector('.ux1-now-head')!.textContent)).toBe(
      `Accu 45 % vol · ${does}`
    );
  });

  it('the socket first, else the cells; without a reading nothing', () => {
    const cells = card({ at: NOW, socPct: 50, socketW: null, batteryW: 900 })!;
    expect(cells.querySelector('.ux1-now-head')!.className).toBe(
      'ux1-now-head ux1-k-charge'
    );
    expect(card(null)).toBeNull();
    expect(card('x')).toBeNull();
    expect(card({ at: NOW })).toBeNull();
    // Only the charge: no label, and nothing it does.
    const soc = card({ socPct: 61 })!;
    expect(soc.querySelector('.ds-sym')).toBeNull();
    expect(soc.querySelector('.bt')!.className).toBe('bt');
    expect(read(soc.textContent)).toBe('NuAccu 61 % vol');
  });

  it('asked only while Inzicht, Accu is open, and drawn above the days', () => {
    const s = openSettings({ nowMs: NOW });
    s.api['GET /ems/now'] = () => reading;
    // The days of the battery (GET /recorder/status) are not answered here.
    s.page.activeTab = 'battery';
    s.page.load(s.homey);
    expect(s.asked).toContain('GET /ems/now');
    expect(read(s.byId('battNow').textContent)).toContain(
      'levert 593 W aan het huis'
    );
    // An error of the app: the card goes, the tab stays. P20: one
    // line says that there is no reading, the raw error folded.
    delete s.api['GET /ems/now'];
    s.page.load(s.homey);
    const left = s.byId('battNow').children as FakeEl[];
    expect(left).toHaveLength(1);
    expect(left[0]!.className).toContain('es-box');
    expect(left[0]!.textContent).toContain(
      nl('settings.firstuse.batt_none_why')
    );
    const other = openSettings({ nowMs: NOW });
    other.page.activeTab = 'prices';
    other.page.load(other.homey);
    expect(other.asked).not.toContain('GET /ems/now');
  });
});

describe('the help card says where the symbols are', () => {
  it('on this page and in the widgets', () => {
    expect(nl('settings.symbols.help_1')).toContain(
      'op deze pagina en in de widgets'
    );
  });
});
