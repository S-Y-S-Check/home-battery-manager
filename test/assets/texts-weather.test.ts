import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { setTone, type TextLang } from '../../lib/ems/text-lang';
import {
  belowZeroText,
  coldBatteryText,
  coldUseText,
  degrees,
  degreesOut,
  fogText,
  frostText,
  fullOfSunText,
  greyText,
  heatText,
  lessSunText,
  lookBackText,
  moreSunText,
  negativePriceText,
  noWeatherText,
  sinceText,
  snowText,
  stormText,
  sunnyText,
  type ColdCharge,
} from '../../lib/ems/weather-text';

/**
 * 0.6.10: the approved texts about the weather, word for word, in two tones
 * and two languages. The fixture is the list the owner approved, with its
 * example values.
 */
interface Approved {
  case: string;
  nl: string;
  nlFun: string;
  en: string;
  enFun: string;
}
const APPROVED = JSON.parse(
  readFileSync(join(__dirname, '../fixtures/texts-weather.json'), 'utf8')
) as Record<string, Approved[]>;

const ZONE = 'Europe/Amsterdam';
const at = (iso: string): number => Date.parse(`${iso}+01:00`);
type Say = (lang: TextLang) => string;

const cold = (block: Partial<ColdCharge['block']> | null): ColdCharge => ({
  cellC: 6.2,
  slowW: 1440,
  block:
    block === null
      ? null
      : {
          night: true,
          hm: '02:00',
          tomorrow: true,
          slowMin: 45,
          fullW: 2400,
          ...block,
        },
});
const day = (gotKwh: number, now: number | null): Say => {
  const soc = now === null ? null : { now, planned: 70 };
  return l => lookBackText({ gotKwh, wantKwh: 3.2, soc }, l);
};
const fog =
  (waits: boolean): Say =>
  l =>
    fogText(
      {
        untilHm: '11:00',
        sunKwh: 2.4,
        mostly: { from: '12:00', to: '15:00' },
        waits,
      },
      l
    );
const full =
  (lost: boolean, eur: number | null): Say =>
  l =>
    fullOfSunText({ hm: '12:30', restKwh: 2.1, lost, eur }, l);
const free =
  (eur: number): Say =>
  l =>
    negativePriceText({ span: { from: '12:00', to: '15:00' }, eur }, l);
const zero =
  (hm: string | null): Say =>
  l =>
    belowZeroText({ cellC: -1.5, hm, w: 720, free: true }, l);
const storm =
  (soc: number): Say =>
  l =>
    stormText({ hm: '16:00', reservePct: 20, reserveKwh: 1.4, soc }, l);
const NOW = at('2026-12-24T10:15:00');
const out =
  (nowMs: number, from: string | null, error: boolean): Say =>
  l =>
    noWeatherText(
      {
        since: sinceText(at('2026-12-24T09:15:00'), nowMs, ZONE, l),
        from,
        error,
      },
      l
    );

const SAID: Record<string, Say[]> = {
  'weer.morgen_grijs': [
    l =>
      greyText(
        { sunKwh: 0.8, charge: { from: '02:00', to: '04:00' }, eur: 0.21 },
        l
      ),
  ],
  'weer.morgen_zonnig': [l => sunnyText({ sunKwh: 5.6 }, l)],
  'weer.zon_valt_tegen': [l => lessSunText({ pct: 50, edge: false }, l)],
  'weer.zon_meevaller': [l => moreSunText({ pct: 140, edge: false }, l)],
  'weer.dag_terugblik': [day(1.6, 42), day(4.5, 95), day(1.6, null)],
  'weer.koude_accu': [
    l => coldBatteryText(cold({}), l),
    l => coldBatteryText(cold({ slowMin: null }), l),
    l => coldBatteryText(cold(null), l),
  ],
  'weer.vorstnacht': [l => frostText({ outC: -3, cellC: 4.5, hm: '06:00' }, l)],
  'weer.accu_onder_nul': [zero(null), zero('06:00')],
  'weer.koud_verbruik': [l => coldUseText({ tempC: 1, kwh: 1.2 }, l)],
  'weer.sneeuw': [l => snowText({ hm: '13:00', gotKwh: 0.2, wantKwh: 2.1 }, l)],
  'weer.mist': [fog(true), fog(false)],
  'weer.accu_vol_zon': [full(false, 0.05), full(true, null), full(false, null)],
  'weer.negatieve_prijs_zon': [free(-0.03), free(0)],
  'weer.hitte': [l => heatText({ outC: 33, cellC: 46, w: 1200 }, l)],
  'weer.onweer': [storm(65), storm(15)],
  'weer.geen_weerbericht': [
    out(NOW, '08:30', false),
    out(NOW + 86_400_000, null, false),
    out(NOW, '08:30', true),
  ],
};

afterEach(() => void setTone('plain'));

describe('the texts about the weather', () => {
  it('has every approved text, and no other', () => {
    expect(Object.keys(SAID).sort()).toEqual(Object.keys(APPROVED).sort());
    expect(Object.keys(APPROVED)).toHaveLength(16);
  });

  for (const [id, cases] of Object.entries(APPROVED)) {
    cases.forEach((want, k) => {
      it(`${id}${want.case ? ` (${want.case})` : ''}`, () => {
        const say = SAID[id]![k]!;
        expect(say('nl')).toBe(want.nl);
        expect(say('en')).toBe(want.en);
        setTone('fun');
        expect(say('nl')).toBe(want.nlFun);
        expect(say('en')).toBe(want.enFun);
      });
    });
    it(`${id}: every case`, () => {
      expect(SAID[id]).toHaveLength(cases.length);
    });
  }
});

describe('cases the list has no example of', () => {
  it('a charge by day names its time', () => {
    const b = { night: false, hm: '13:00', tomorrow: false };
    expect(coldBatteryText(cold(b), 'nl')).toContain(
      'laadt om 13:00 eerst trager: 45 minuten met 1.440 W, daarna'
    );
    expect(
      coldBatteryText(cold({ ...b, tomorrow: true, slowMin: null }), 'en')
    ).toContain('more slowly tomorrow at 13:00: at 1,440 W instead of 2,400 W');
    expect(coldBatteryText(cold({ slowMin: 75 }), 'nl')).toContain(
      '1 uur en 15 minuten met'
    );
  });

  it('the lowest and the highest number the app counts with', () => {
    expect(lessSunText({ pct: 30, edge: true }, 'nl')).toContain(
      'het laatste uur hooguit 30 % van de verwachting'
    );
    expect(moreSunText({ pct: 150, edge: true }, 'en')).toContain(
      'at least 150 % of the forecast'
    );
  });

  it('a battery whose discharging the cold does hold back: not a word', () => {
    const x = { cellC: -1.5, hm: null, w: 240, free: false };
    expect(belowZeroText(x, 'nl')).toBe(
      'Let op: de accu is onder nul (−1,5 °C). Laden gaat nu heel traag, met hooguit 240 W. 🥶'
    );
    setTone('fun');
    expect(belowZeroText(x, 'nl')).toContain('240 W. Een warmer plekje');
  });

  it('degrees: a real minus, never "−0"', () => {
    expect(degrees(-0.04, 'nl')).toBe('0,0 °C');
    expect(degreesOut(-0.4, 'nl')).toBe('−0,4 °C');
    expect(degreesOut(-0.04, 'en')).toBe('0 °C');
    expect(degreesOut(-3.4, 'en')).toBe('−3 °C');
  });

  it('since when: today, yesterday, or the day in words', () => {
    const since = at('2026-12-24T23:15:00');
    const say = (iso: string, l: TextLang): string =>
      sinceText(since, at(iso), ZONE, l);
    expect(say('2026-12-24T23:50:00', 'nl')).toBe('23:15');
    expect(say('2026-12-25T07:00:00', 'nl')).toBe('gisteren 23:15');
    expect(say('2026-12-26T07:00:00', 'nl')).toBe('donderdag 24-12 om 23:15');
    expect(say('2026-12-26T07:00:00', 'en')).toBe('Thursday 24-12 at 23:15');
  });
});
