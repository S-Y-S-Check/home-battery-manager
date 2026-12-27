import { describe, expect, it } from 'vitest';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.5.1: the small fixes from the owner's screenshots of 0.5.0
 * (17-12): Open-Meteo overloaded after a restart (tab Zon en weer, the row
 * Vandaag on Overzicht), the efficiency per day (tab Accu), the offer to
 * take the measured efficiency over (tab Instellingen), the "klaarzetten"
 * button (tab Apparaten) and the sun of today split (Overzicht). Times in
 * the local zone of the machine, as the page does.
 */

const NBSP = String.fromCharCode(160);
const read = (s: string): string => s.split(NBSP).join(' ');
const text = (x: unknown): string => read((x as FakeEl).textContent);
/** Thu 17-12-2026 at a local time. */
const at = (h: number, m = 0): number => new Date(2026, 11, 17, h, m).getTime();
const NOW = at(20, 38);

const busy = (status = 503) => ({
  okAt: null,
  failure: {
    kind: status === 429 ? 'limit' : 'busy',
    status,
    at: NOW - 60_000,
    text: 'Open-Meteo HTTP 503: The service is overloaded',
  },
  retryAt: at(20, 42),
});
const ok = { okAt: NOW, failure: null, retryAt: null };

/** The solar status right after the restart: planes, but nothing fetched. */
const failed = {
  location: { source: 'homey', lat: 52.1, lon: 5.2 },
  weather: null,
  planes: [],
  planesSet: 2,
  notes: [],
  lastRunAt: NOW - 60_000,
  lastError: 'Open-Meteo HTTP 503: The service is overloaded',
  forecastAt: null,
  models: [],
  weights: null,
  backtest: null,
  fetch: { weather: busy(), forecast: busy() },
};

describe('Open-Meteo overloaded after a restart (0.5.1)', () => {
  it('Overzicht keeps the sun and the weather in the row Vandaag, with "—" and why', () => {
    const s = openSettings({ nowMs: NOW });
    const card = s.page.dsTodayCard(
      s.homey,
      { status: {}, solar: failed, symbols: { days: [] } },
      NOW
    ) as FakeEl;
    expect(card).not.toBeNull();
    const cells = card.querySelectorAll('.ds-cell').map(text);
    expect(cells).toHaveLength(2);
    expect(cells[0]).toContain(nl('settings.overview.sun_expected'));
    expect(cells[1]).toContain(nl('settings.overview.weather'));
    for (const c of cells) {
      expect(c).toContain('—');
      expect(c).toContain('Open-Meteo overbelast · opnieuw om 20:42');
    }
    // Once in words in the fold, never in English.
    const all = text(card);
    expect(all.split('Open-Meteo is overbelast (HTTP 503)')).toHaveLength(2);
    expect(all).not.toContain('The service is overloaded');
  });

  it('a kept forecast and weather say from when they are', () => {
    const s = openSettings({ nowMs: NOW });
    const kept = at(17, 35);
    const solar = {
      ...failed,
      forecastAt: kept,
      planes: [
        {
          name: 'Dak',
          kwp: 2,
          tilt: 45,
          compass: 180,
          kind: 'ac',
          measured: false,
          factors: null,
          todayKwh: 1.4,
          tomorrowKwh: 0.8,
        },
      ],
      weather: {
        at: kept,
        days: [
          {
            date: '2026-12-17',
            tMin: 3,
            tMax: 6,
            cloud: 90,
            rain: 0,
            code: 3,
          },
        ],
        hours: [],
      },
    };
    const card = s.page.dsTodayCard(
      s.homey,
      { status: {}, solar, symbols: { days: [] } },
      NOW
    ) as FakeEl;
    const cells = card.querySelectorAll('.ds-cell').map(text);
    expect(cells).toHaveLength(2);
    expect(cells[0]).toContain('van 17:35');
    expect(cells[1]).toContain('van 17:35');
    // Fresh: nothing about the time.
    const fresh = s.page.dsTodayCard(
      s.homey,
      {
        status: {},
        solar: {
          ...solar,
          forecastAt: NOW - 60_000,
          weather: { ...solar.weather, at: NOW - 60_000 },
          fetch: { weather: ok, forecast: ok },
        },
        symbols: { days: [] },
      },
      NOW
    ) as FakeEl;
    expect(text(fresh)).not.toContain('van ');
  });

  it('nothing planned and nothing failed: still no row', () => {
    const s = openSettings({ nowMs: NOW });
    const card = s.page.dsTodayCard(
      s.homey,
      {
        status: {},
        solar: {
          ...failed,
          planesSet: 0,
          fetch: { weather: ok, forecast: ok },
        },
        symbols: { days: [] },
      },
      NOW
    );
    expect(card).toBeNull();
  });

  it('Inzicht, Zon: the error once, in Dutch, and the weather card names it', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderSun(s.homey, { solar: failed, status: {}, symbols: {} });
    const sun = text(s.byId('solar'));
    const weather = text(s.byId('weather'));
    const said =
      'Open-Meteo is overbelast (HTTP 503) en gaf geen antwoord. Nieuwe poging om 20:42.';
    // Once on the tab: the weather card says it short.
    expect((sun + weather).split(said)).toHaveLength(2);
    expect(weather).toContain(
      'Nog geen weersverwachting. Open-Meteo overbelast · opnieuw om 20:42'
    );
    expect(weather).not.toContain('locatie bij Instellen, Meters en zon');
    expect(sun + weather).not.toContain('The service is overloaded');
    expect(sun).not.toContain(`${nl('settings.solar.notes')}: weer:`);
  });

  it('only the weather failed: the weather card says it in full', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderSun(s.homey, {
      solar: {
        ...failed,
        lastError: null,
        fetch: { weather: busy(), forecast: ok },
      },
      status: {},
      symbols: {},
    });
    expect(text(s.byId('weather'))).toContain(
      'Nog geen weersverwachting. Open-Meteo is overbelast (HTTP 503) en gaf geen antwoord. Nieuwe poging om 20:42.'
    );
    expect(text(s.byId('solar'))).not.toContain('overbelast');
  });

  it('review: "counts with the forecast of" only while the plan uses it (24 h)', () => {
    const plane = {
      name: 'Dak',
      kwp: 2,
      tilt: 45,
      compass: 180,
      kind: 'ac',
      measured: false,
      factors: null,
      todayKwh: 1.4,
      tomorrowKwh: 0.8,
    };
    const shown = (forecastAt: number): string => {
      const s = openSettings({ nowMs: NOW });
      s.page.renderSun(s.homey, {
        solar: { ...failed, planes: [plane], forecastAt },
        status: {},
        symbols: {},
      });
      return text(s.byId('solar'));
    };
    expect(shown(at(17, 35))).toContain(
      'Tot dan rekent de app met de verwachting van 17:35.'
    );
    expect(shown(NOW - 25 * 3_600_000)).not.toContain('Tot dan rekent de app');
  });

  it('429 in words too; another error as it was', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderSun(s.homey, {
      solar: { ...failed, fetch: { weather: ok, forecast: busy(429) } },
      status: {},
      symbols: {},
    });
    expect(text(s.byId('solar'))).toContain(
      'Open-Meteo weigert even: te veel vragen (HTTP 429).'
    );
    const o = openSettings({ nowMs: NOW });
    o.page.renderSun(o.homey, {
      solar: { ...failed, fetch: null, lastError: 'database niet gestart' },
      status: {},
      symbols: {},
    });
    expect(text(o.byId('solar'))).toContain(
      `${nl('settings.solar.error')}: database niet gestart`
    );
  });
});

describe('Inzicht, Accu: the efficiency per day with the change of charge (0.5.1)', () => {
  const day = (date: string, over: object) => ({
    date,
    quarters: 96,
    meterInKwh: 0.87,
    meterOutKwh: 0,
    batteryInKwh: 0.36,
    batteryOutKwh: 0.01,
    pvDcKwh: 0.36,
    standbyW: 36,
    socStart: 30,
    socEnd: 30,
    ...over,
  });

  it('a number, or “—” with the reason', () => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderBalance(s.homey, [
      {
        name: 'accu',
        meterName: 'stekker',
        days: [
          day('2026-12-11', { efficiency: null }),
          day('2026-12-12', { efficiency: null, effWhy: 'little' }),
          day('2026-12-17', { efficiency: 0.969, effWhy: null }),
        ],
        periods: [],
      },
    ]);
    const cards = s
      .byId('balance')
      .all()
      .filter(x => x.className === 'card')
      .map(text);
    expect(cards[0]).toContain(`${nl('settings.balance.efficiency')} 97 %`);
    expect(cards[1]).toContain(`${nl('settings.balance.efficiency')} —`);
    expect(cards[1]).toContain(nl('settings.solarfix.eff_why_little'));
    // A day kept before 0.5.1: no number and no reason, as before.
    expect(cards[2]).not.toContain(nl('settings.balance.efficiency'));
    const all = text(s.byId('balance'));
    expect(all).toContain(nl('settings.solarfix.balance_intro').slice(0, 40));
    expect(all).not.toContain(
      'Eindigt hij leger, dan kan het zelfs meer dan 100 %'
    );
  });
});

describe('Instellen, Accu: take the measured efficiency over (0.5.1)', () => {
  const offer = (etaPct: number, c = 91, d = 91): string[] => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderBalance(s.homey, [
      {
        name: 'accu',
        meterName: 'stekker',
        days: [],
        periods: [],
        eff: {
          plan: { etaCPct: c, etaDPct: d, rtePct: (c * d) / 100, ownW: 36 },
          measured: {
            by: 'trips',
            etaPct,
            rtePct: (etaPct * etaPct) / 100,
            n: 3,
          },
          trips: [],
          skipped: 0,
          restW: null,
        },
      },
    ]);
    const box = s.page.measuredEta(s.homey, {
      etaCPct: c,
      etaDPct: d,
    }) as FakeEl;
    return [
      text(box),
      ...box
        .all()
        .filter(x => x.tag === 'button')
        .map(text),
    ];
  };

  it('not for 92 against 91 %; from 2 points on', () => {
    const [close, ...none] = offer(91.6);
    expect(none).toEqual([]);
    expect(close).toContain('minder dan 2 procentpunt');
    expect(offer(91.2)[0]).toContain(nl('settings.plan_settings.eta_same'));
    expect(offer(93.4).slice(1)).toEqual(['Overnemen: 93 %']);
    expect(offer(89).slice(1)).toEqual(['Overnemen: 89 %']);
    // One of the two 2 points off: offered.
    expect(offer(92, 92, 90).slice(1)).toEqual(['Overnemen: 92 %']);
  });
});

describe('Inzicht, Accu: the verdict agrees with the offer (0.5.1)', () => {
  const verdict = (etaPct: number): string => {
    const s = openSettings({ nowMs: NOW });
    s.page.renderEfficiency(s.homey, [
      {
        name: 'accu',
        eff: {
          plan: { etaCPct: 91, etaDPct: 91, rtePct: 82.8, ownW: 36 },
          measured: {
            by: 'trips',
            etaPct,
            rtePct: Math.round(etaPct * etaPct) / 100,
            n: 3,
          },
          trips: [],
          skipped: 0,
          restW: null,
        },
      },
    ]);
    return text(s.byId('battEff'));
  };

  it('"take it over" only where Instellen, Accu offers it', () => {
    expect(verdict(91.6)).toContain(nl('settings.eff.equal'));
    // 92,2 % each way is 85 % there and back: 2,2 points over the plan,
    // but each way only 1: no offer, so no "neem het over" either.
    expect(verdict(92.2)).toContain(nl('settings.eff.equal'));
    expect(verdict(93.4)).toContain(nl('settings.eff.better'));
    expect(verdict(88.4)).toContain(nl('settings.eff.worse'));
  });
});

describe('Inzicht, Apparaten: no “klaarzetten” for a few cents (0.5.1)', () => {
  const buttons = (cost: number, nowCost: number, alt?: object): string[] => {
    const s = openSettings({ nowMs: NOW });
    const card = s.page.document.createElement('div') as FakeEl;
    const start = NOW + 6 * 3600_000;
    s.page.applPlanned(s.homey, card, {
      id: 'dw',
      advice: { startMs: start, cost, nowCost },
      group: alt ? { alt: { startMs: start + 3600_000, ...alt } } : null,
    });
    return card
      .all()
      .filter(x => x.tag === 'button')
      .map(text);
  };

  it('only when waiting saves € 0,05 or more', () => {
    expect(buttons(0.1, 0.12)).toEqual([]);
    // As the text shows it, in whole cents: 0,14 − 0,10.
    expect(buttons(0.1, 0.144)).toEqual([]);
    expect(buttons(0.1, 0.149)).toHaveLength(1);
    expect(buttons(0.1, 0.15)).toHaveLength(1);
    expect(buttons(0.4, 1.2)).toHaveLength(1);
    // The other start (not next to another machine): its own saving counts.
    expect(buttons(0.1, 0.16, { extraEur: 0.03 })).toHaveLength(1);
    expect(buttons(0.1, 0.2, { extraEur: 0.03 })).toHaveLength(2);
    expect(buttons(0.1, 0.12, { extraEur: 0 })).toEqual([]);
  });
});

describe('Overzicht, Vandaag tot nu: the sun split (0.5.1)', () => {
  const sub = (td: object): string => {
    const s = openSettings({ nowMs: NOW });
    const card = s.page.todayCard(s.homey, {
      selfPct: 50,
      sunUsedPct: 80,
      importKwh: 2,
      exportKwh: 0.1,
      houseKwh: 5,
      batteryInKwh: 1,
      batteryOutKwh: 3,
      ...td,
    }) as FakeEl;
    const tile = card
      .all()
      .find(
        x =>
          /\bov-tile\b/.test(x.className) &&
          text(x).startsWith(nl('settings.today.sun'))
      )!;
    return text(tile);
  };

  it('“dak x · accu-panelen y kWh” as the tile Nu', () => {
    expect(sub({ sunKwh: 1.62, sunAcKwh: 1.4, sunDcKwh: 0.22 })).toContain(
      'dak 1,40 · accu-panelen 0,22 kWh'
    );
    expect(sub({ sunKwh: 1.4, sunAcKwh: 1.4, sunDcKwh: 0 })).toContain(
      nl('settings.overview.sun_roof')
    );
    expect(sub({ sunKwh: 0, sunAcKwh: 0, sunDcKwh: 0 })).not.toContain(
      nl('settings.overview.sun_roof')
    );
  });

  it('review: roof + battery is exactly the Zon shown, also after rounding', () => {
    // 0,125 + 0,125 kWh: each rounded on its own 0,13 + 0,13 = 0,26 ≠ 0,25.
    expect(sub({ sunKwh: 0.25, sunAcKwh: 0.13, sunDcKwh: 0.13 })).toContain(
      'dak 0,13 · accu-panelen 0,12 kWh'
    );
    // From 10 kWh on the total has one decimal, and so have the parts.
    const big = sub({ sunKwh: 10.43, sunAcKwh: 9.9, sunDcKwh: 0.53 });
    expect(big).toContain('10,4 kWh');
    expect(big).toContain('dak 9,9 · accu-panelen 0,5 kWh');
  });
});
