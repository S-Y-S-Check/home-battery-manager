import { describe, expect, it } from 'vitest';
import type { WeatherHour } from '../solar/weather';
import type { ColdRun } from './cold-plan';
import { PLAN_B_CONFIG, type PlanResult, type PlanRow } from './planner';
import { coldCharge, weatherLine, type WeatherPlanInput } from './weather-plan';

/** 0.6.10: which sentence about the weather the plan message gets, and when. */

const Q = 900_000;
const HOUR = 4 * Q;
const ZONE = 'Europe/Amsterdam';
const at = (iso: string): number => Date.parse(`${iso}+01:00`);
const EVENING = at('2026-12-24T20:00:00');
const MORNING = at('2026-12-24T08:00:00');
const battery = { ...PLAN_B_CONFIG.battery, capKwh: 7, minSoc: 0, maxSoc: 1 };

/** Quarter k of a stretch of hours after the start of the plan. */
type Edit = Partial<PlanRow> & { from: number; to: number };

/** 30 hours at rest, with stretches changed; `to` in hours, not included. */
function plan(now: number, soc: number, edits: Edit[]): PlanResult {
  const rows: PlanRow[] = Array.from({ length: 120 }, (_, k) => ({
    t: now + k * Q,
    a: 'SELF',
    x: 0,
    soc: -1,
    p: 0.25,
    rw: 0,
    dw: 0,
  }));
  for (const { from, to, ...e } of edits) {
    for (let k = from * 4; k < to * 4; k++) Object.assign(rows[k]!, e);
  }
  // A charge stays until a stretch says otherwise.
  let last = soc;
  for (const r of rows) {
    if (r.soc < 0) r.soc = last;
    last = r.soc;
  }
  return {
    safe: false,
    reason: null,
    rows,
    inp: { soc },
  } as unknown as PlanResult;
}
/** Charging from the grid over some hours, evenly up to `soc`. */
function charge(
  p: PlanResult,
  fromH: number,
  toH: number,
  soc: number
): PlanResult {
  const a = fromH * 4;
  const n = (toH - fromH) * 4;
  const s0 = a === 0 ? p.inp.soc! : p.rows[a - 1]!.soc;
  p.rows.forEach((r, k) => {
    if (k < a) return;
    const f = Math.min(1, (k - a + 1) / n);
    r.soc = s0 + (soc - s0) * f;
    if (k < a + n) Object.assign(r, { a: 'G2400', x: 2400 });
  });
  return p;
}
const input = (
  now: number,
  p: PlanResult,
  more: Partial<WeatherPlanInput> = {}
): WeatherPlanInput => ({
  now,
  zone: ZONE,
  plan: p,
  battery,
  firstPart: 1,
  chargeW: 2400,
  cold: null,
  houseW: p.rows.map(() => 200),
  exportEur: p.rows.map(() => null),
  hours: [],
  tomorrowKwh: null,
  cloudTomorrow: null,
  tempTomorrow: null,
  day: null,
  ...more,
});
const said = (i: WeatherPlanInput): string | null =>
  weatherLine(i, 'nl')?.text ?? null;
const idOf = (i: WeatherPlanInput): string | null =>
  weatherLine(i, 'nl')?.id ?? null;

describe('in the evening', () => {
  // 20:00 + 6 h = 02:00.
  const night = (): PlanResult => charge(plan(EVENING, 20, []), 6, 8, 80);

  it('grey: little sun tomorrow, and a charge tonight', () => {
    const i = input(EVENING, night(), { tomorrowKwh: 0.8 });
    expect(said(i)).toBe(
      'Morgen wordt het grijs, met maar 0,8 kWh zon. Daarom laadt de accu vannacht (02:00–04:00) uit het net, voor gemiddeld € 0,25 per kWh. ☁️'
    );
    expect(idOf({ ...i, tomorrowKwh: 4 })).toBeNull();
    expect(idOf({ ...i, tomorrowKwh: 3, cloudTomorrow: 90 })).toBe(
      'morgen_grijs'
    );
    // Two small panels in December: little sun from a clear sky is not grey.
    expect(idOf({ ...i, cloudTomorrow: 10 })).toBeNull();
    expect(idOf({ ...i, cloudTomorrow: 60 })).toBe('morgen_grijs');
    // Said today already: another sentence, or none.
    expect(idOf({ ...i, told: ['morgen_grijs'] })).toBeNull();
    expect(
      idOf({
        ...i,
        told: ['morgen_grijs'],
        tempTomorrow: { tempC: -2, kwh: 1.5 },
      })
    ).toBe('koud_verbruik');
    // Clouds, but still more than half a battery.
    expect(idOf({ ...i, tomorrowKwh: 5, cloudTomorrow: 90 })).toBeNull();
    // Not known, no charge tonight, a guessed price, or not yet evening.
    expect(idOf({ ...i, tomorrowKwh: null })).toBeNull();
    expect(idOf({ ...i, plan: plan(EVENING, 20, []) })).toBeNull();
    const guessed = night();
    guessed.rows.forEach(r => (r.g = 1));
    expect(idOf({ ...i, plan: guessed })).toBeNull();
    const day = charge(plan(EVENING, 20, []), 16, 18, 80);
    expect(idOf({ ...i, plan: day })).toBeNull();
  });

  // 09:00–15:00 tomorrow = 13–19 h after 20:00.
  const sun = { from: 13, to: 19, rw: 900 };
  it('sunny: no charge from the grid, and room for the sun', () => {
    const i = input(EVENING, plan(EVENING, 30, [sun]), { tomorrowKwh: 5.6 });
    expect(idOf(i)).toBe('morgen_zonnig');
    // Not enough for the room there is.
    expect(idOf({ ...i, tomorrowKwh: 3 })).toBeNull();
    // Full already: nothing is kept free.
    expect(idOf({ ...i, plan: plan(EVENING, 96, [sun]) })).toBeNull();
    // It does charge from the grid tonight.
    const p = charge(plan(EVENING, 20, [sun]), 6, 8, 50);
    expect(idOf({ ...i, plan: p })).toBeNull();
  });

  it('a negative price with sun: it makes room before and charges then', () => {
    // 12:00–15:00 tomorrow = 16–19 h.
    const p = plan(EVENING, 80, [
      { from: 13, to: 19, rw: 900 },
      { from: 13, to: 16, a: 'SELF', soc: 40 },
      { from: 16, to: 19, p: -0.03, soc: 95 },
      { from: 19, to: 30, soc: 95 },
    ]);
    const i = input(EVENING, p, { tomorrowKwh: 5 });
    expect(said(i)).toBe(
      'Morgen 12:00–15:00 is er zon en is de stroomprijs negatief (€ −0,03 per kWh). De accu levert ’s ochtends, zodat hij daarna kan laden. 💶'
    );
    p.rows.forEach(r => r.p < 0 && (r.p = 0));
    expect(said(i)).toContain('stroomprijs € 0,00 per kWh.');
    // A guessed price is no price.
    p.rows.forEach(r => (r.g = 1));
    expect(idOf(i)).not.toBe('negatieve_prijs_zon');
    // Nothing given in the morning: that would not be true.
    const still = plan(EVENING, 40, [
      { from: 13, to: 19, rw: 900 },
      { from: 16, to: 19, p: -0.03, soc: 95 },
    ]);
    expect(idOf({ ...i, plan: still })).not.toBe('negatieve_prijs_zon');
  });

  it('the day looked back on: from a quarter off, and why the charge differs', () => {
    const day = { gotKwh: 1.6, wantKwh: 3.2, socNow: 42, socPlanned: 70 };
    const i = input(EVENING, plan(EVENING, 42, []), { day });
    const short =
      'De zon viel vandaag tegen: 1,6 van de verwachte 3,2 kWh (50 %).';
    expect(said(i)).toBe(
      `${short} Daardoor staat de accu op 42 % in plaats van 70 %. ☁️`
    );
    // Not known, or more than the sun explains: only the sun.
    for (const socPlanned of [null, 95, 30]) {
      expect(said({ ...i, day: { ...day, socPlanned } })).toBe(`${short} ☁️`);
    }
    expect(idOf({ ...i, day: { ...day, gotKwh: 2.6 } })).toBeNull();
    expect(idOf({ ...i, day: { ...day, gotKwh: 0, wantKwh: 0.3 } })).toBeNull();
    expect(idOf({ ...i, day: null })).toBeNull();
  });

  it('cold tomorrow: from half a kWh, and only when it is cold', () => {
    const i = input(EVENING, plan(EVENING, 50, []), {
      tempTomorrow: { tempC: 1, kwh: 1.2 },
    });
    expect(idOf(i)).toBe('koud_verbruik');
    expect(idOf({ ...i, tempTomorrow: { tempC: 1, kwh: 0.4 } })).toBeNull();
    expect(idOf({ ...i, tempTomorrow: { tempC: 12, kwh: 1 } })).toBeNull();
  });

  const cold = (p: PlanResult, capW: (k: number) => number): ColdRun => ({
    sensor: p.rows.map(() => 6.5),
    caps: p.rows.map((_, k) => capW(k)),
    kw: p.rows.map(r => r.x / 1000),
  });
  it('a cold battery: the first quarters, all of it, or no charge', () => {
    const p = night();
    const i = input(EVENING, p, {
      cold: cold(p, k => (k < 27 ? 1440 : Infinity)),
    });
    expect(said(i)).toBe(
      'De accu is koud (6,2 °C) en laadt vannacht eerst trager: 45 minuten met 1.440 W, daarna met 2.400 W. Het plan houdt er rekening mee. 🥶'
    );
    expect(said({ ...i, cold: cold(p, () => 1440) })).toContain(
      'vannacht trager: met 1.440 W in plaats van 2.400 W'
    );
    // Charging already: "om 20:00" at 20:01 would be a time that has passed.
    const busy = charge(plan(EVENING, 20, []), 0, 8, 80);
    const going = input(EVENING + 60_000, busy, {
      cold: cold(busy, () => 1440),
    });
    expect(said(going)).toContain(
      'en laadt nu trager: met 1.440 W in plaats van 2.400 W'
    );
    expect(weatherLine(going, 'en')!.text).toContain(
      'more slowly now: at 1,440'
    );
    const rest = plan(EVENING, 50, []);
    const none = { ...i, plan: rest, cold: cold(rest, () => 1440) };
    expect(said(none)).toContain('kan nu met hooguit 1.440 W laden');
    // Nothing held back, or the heat of summer: the same table, other words.
    expect(coldCharge({ ...i, cold: cold(p, () => Infinity) })).toBeNull();
    const hot = { ...cold(p, () => 1200), sensor: p.rows.map(() => 46) };
    expect(coldCharge({ ...i, cold: hot })).toBeNull();
  });

  it('one sentence: what is new goes before what is so all winter', () => {
    const p = night();
    const i = input(EVENING, p, {
      tomorrowKwh: 0.8,
      cold: cold(p, () => 1440),
      tempTomorrow: { tempC: 1, kwh: 1.2 },
      day: { gotKwh: 1, wantKwh: 3, socNow: null, socPlanned: null },
    });
    expect(idOf(i)).toBe('morgen_grijs');
    expect(idOf({ ...i, tomorrowKwh: null })).toBe('dag_terugblik');
    expect(idOf({ ...i, tomorrowKwh: null, day: null })).toBe('koude_accu');
  });
});

describe('in the morning', () => {
  const hours = (fogUntil: number): WeatherHour[] =>
    Array.from({ length: 24 }, (_, k) => ({
      t: at('2026-12-24T00:00:00') + k * HOUR,
      temp: 3,
      cloud: 50,
      code: k >= 6 && k < fogUntil ? 45 : 2,
      rain: 0,
    }));
  // 11:00–16:00 = 3–8 h after 08:00; most of it 12:00–15:00.
  const sun: Edit[] = [
    { from: 3, to: 8, rw: 200 },
    { from: 4, to: 7, rw: 700 },
  ];

  it('fog until 11:00, with most of the sun after it', () => {
    const i = input(MORNING, plan(MORNING, 40, sun), { hours: hours(11) });
    expect(said(i)).toBe(
      'Vanochtend is het mistig tot ongeveer 11:00. Daarna komt er nog 2,5 kWh zon, vooral 12:00–15:00; het plan wacht daarop. 🌫️'
    );
    // It charges from the grid before that: not waiting.
    const p = charge(plan(MORNING, 40, sun), 1, 2, 60);
    expect(said({ ...i, plan: p })).toContain('vooral 12:00–15:00. 🌫️');
    expect(idOf({ ...i, hours: hours(10) })).toBeNull(); // gone too soon
    expect(idOf({ ...i, hours: [] })).toBeNull();
    const none = plan(MORNING, 40, [{ from: 1, to: 3, rw: 900 }]);
    expect(idOf({ ...i, plan: none })).toBeNull(); // the sun is before it
  });

  /** Full at 12:30, and 1,000 W more than the house until 15:00. */
  const full = (kind: 'rw' | 'dw'): PlanResult => {
    const p = plan(MORNING, 40, [{ from: 2, to: 7, [kind]: 1200 }]);
    p.rows.forEach((r, k) => {
      r.soc = Math.min(100, 40 + (Math.max(0, k - 7) * 60) / 10);
    });
    return p;
  };
  it('full of sun before 14:00: to the grid, or lost', () => {
    const roof = input(MORNING, full('rw'));
    expect(said(roof)).toBe(
      'Zonnige dag: de accu is om 12:30 vol. De rest van de zon, ± 2,5 kWh, gaat naar het net. ☀️'
    );
    const eur = roof.plan.rows.map(() => 0.05);
    expect(said({ ...roof, exportEur: eur })).toContain(
      'gaat naar het net voor € 0,05 per kWh.'
    );
    expect(said({ ...roof, plan: full('dw') })).toContain('en gaat verloren.');
    // Filled by the grid at night: not a sunny day.
    const p = full('rw');
    p.rows.forEach((r, k) => {
      if (k < 18) Object.assign(r, { a: 'G2400', x: 2400, rw: 100 });
    });
    expect(idOf({ ...roof, plan: p })).toBeNull();
    // The house uses all of it.
    const used = roof.houseW.map(() => 1200);
    expect(idOf({ ...roof, houseW: used })).toBeNull();
  });

  it('nothing in a plan that is not one', () => {
    const p = { ...full('rw'), safe: true };
    expect(weatherLine(input(MORNING, p), 'nl')).toBeNull();
  });
});
