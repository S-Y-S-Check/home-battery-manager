import { describe, expect, it } from 'vitest';
import type { ShadowStatus } from '../ems/shadow';
import type { PlanTrade } from '../ems/reasons';
import { planWidget, tradeText } from './view';

/**
 * 0.5.4: the widget Energieplan says in one sentence when the plan
 * charges, when the house uses that power and what a kWh brings.
 */

const zone = 'Europe/Amsterdam';
// Friday 18-12-2026 14:11 local.
const NOW = Date.parse('2026-12-18T13:11:00Z');
const at = (iso: string): number => Date.parse(iso);

/** The plan of the sketch: charge Saturday 06:00, use from 17:00. */
const SKETCH: PlanTrade = {
  charge: {
    from: at('2026-12-19T05:00:00Z'),
    to: at('2026-12-19T06:00:00Z'),
    price: 0.235,
  },
  use: {
    from: at('2026-12-19T16:00:00Z'),
    to: at('2026-12-19T21:00:00Z'),
    price: 0.328,
  },
  lossCt: 4.81,
  cheapest: true,
};

describe('tradeText', () => {
  it('the sentence of the sketch, in Dutch and in English', () => {
    expect(tradeText(SKETCH, NOW, zone)).toBe(
      'Laadt za 06:00 (goedkoopst), levert 17:00: ± 4 ct per kWh.'
    );
    expect(tradeText(SKETCH, NOW, zone, 'en')).toBe(
      'Charges Sat 06:00 (cheapest), supplies 17:00: ± 4 ct per kWh.'
    );
  });

  it('0.6.9: a gain on a guessed price says so, and the widget knows from when', () => {
    expect(tradeText({ ...SKETCH, g: 1 }, NOW, zone)).toBe(
      'Laadt za 06:00 (goedkoopst), levert 17:00: ± 4 ct per kWh (geschat).'
    );
    const rows = [0, 1, 2].map(i => ({
      t: NOW - (NOW % 900_000) + i * 900_000,
      a: 'SELF',
      soc: 50,
      p: 0.3,
      ...(i > 0 ? { g: 1 } : {}),
    }));
    const widget = (r: unknown) =>
      planWidget({
        nowMs: NOW,
        timeZone: zone,
        measured: [],
        status: { plan: { rows: r, blocks: [] } } as unknown as ShadowStatus,
      } as unknown as Parameters<typeof planWidget>[0]);
    expect(widget(rows).guessFrom).toBe(rows[1]!.t);
    expect('guessFrom' in widget(rows.slice(0, 1))).toBe(false);
  });

  it('the gain as it is, in whole ct: 9,3 − 4,81 = 4,49 is ± 4', () => {
    // The chart shows its parts rounded (9,3 − 4,8 = 4,5); the widget says
    // the gain itself, as the sketch does.
    const t = { ...SKETCH, use: { ...SKETCH.use, price: 0.3305 } };
    expect(tradeText(t, NOW, zone)).toContain('± 5 ct per kWh');
  });

  it('the day only where it is not the day before; "nu" while it charges', () => {
    const today = {
      ...SKETCH,
      charge: { ...SKETCH.charge, from: at('2026-12-18T15:00:00Z') },
      use: { ...SKETCH.use, from: at('2026-12-19T16:00:00Z') },
    };
    expect(tradeText(today, NOW, zone)).toBe(
      'Laadt 16:00 (goedkoopst), levert za 17:00: ± 4 ct per kWh.'
    );
    const busy = {
      ...SKETCH,
      charge: { ...SKETCH.charge, from: at('2026-12-18T13:00:00Z') },
      use: { ...SKETCH.use, from: at('2026-12-18T16:00:00Z') },
      cheapest: false,
    };
    expect(tradeText(busy, NOW, zone)).toBe(
      'Laadt nu, levert 17:00: ± 4 ct per kWh.'
    );
    expect(tradeText(busy, NOW, zone, 'en')).toBe(
      'Charges now, supplies 17:00: ± 4 ct per kWh.'
    );
  });

  it('no gain below half a ct; nothing without a trade or with garbage', () => {
    const small = { ...SKETCH, use: { ...SKETCH.use, price: 0.284 } };
    expect(tradeText(small, NOW, zone)).toBe(
      'Laadt za 06:00 (goedkoopst), levert 17:00.'
    );
    expect(tradeText(null, NOW, zone)).toBeNull();
    expect(tradeText(undefined, NOW, zone)).toBeNull();
    const bad = { ...SKETCH, lossCt: NaN };
    expect(tradeText(bad, NOW, zone)).toBeNull();
  });

  it('planWidget passes it on from the status', () => {
    const base = {
      nowMs: NOW,
      timeZone: zone,
      now: null,
      measured: [],
      evaluation: [],
      solar: null,
      solarMeasuredKwh: null,
    };
    const st = { planNotes: { trade: SKETCH, hold: null } };
    expect(
      planWidget({ ...base, status: st as unknown as ShadowStatus }).tradeText
    ).toBe('Laadt za 06:00 (goedkoopst), levert 17:00: ± 4 ct per kWh.');
    expect(planWidget({ ...base, status: null }).tradeText).toBeNull();
  });
});
