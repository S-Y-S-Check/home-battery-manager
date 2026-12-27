import { describe, expect, it } from 'vitest';
import {
  adviceText,
  applianceDevices,
  bestStart,
  defaultRole,
  detectRuns,
  goodMomentText,
  goodNowNote,
  hourlyUse,
  idlePower,
  learnRuns,
  readApplianceSettings,
  shownSaving,
  whenText,
  type ApplianceView,
  type QuarterPower,
} from './appliances';
import { chargeRoom } from './group-plan';

const AMS = 'Europe/Amsterdam';
// Sunday 06-12-2026 13:15 local (CET = UTC + 1).
const SUN_1315 = Date.parse('2026-12-06T12:15:00Z') / 1000;
const ID = {
  dw: '11111111-1111-4111-8111-111111111111',
  wm: '22222222-2222-4222-8222-222222222222',
  srv: '33333333-3333-4333-8333-333333333333',
  lamp: '44444444-4444-4444-8444-444444444444',
  p1: '55555555-5555-4555-8555-555555555555',
};

/** A dishwasher run as at the owner (06-12): ± 1,95 kWh in 88 minutes. */
const DISHWASHER_W = [2200, 400, 200, 2400, 2000, 600];

function quarters(
  startS: number,
  watts: readonly (number | null)[]
): QuarterPower[] {
  return watts.map((w, i) => ({ ts: startS + i * 900, mean: w }));
}

describe('settings and devices (0.4.7)', () => {
  it('keeps only well-formed entries', () => {
    expect(readApplianceSettings(null)).toEqual({ devices: {} });
    expect(
      readApplianceSettings({
        devices: {
          [ID.dw]: { role: 'shift' },
          [ID.lamp]: { role: 'fixed', parent: ID.srv },
          [ID.srv]: { role: 'boss', parent: ID.srv },
          'bad id!': { role: 'off' },
          [ID.wm]: 'x',
        },
      })
    ).toEqual({
      devices: {
        [ID.dw]: { role: 'shift' },
        [ID.lamp]: { role: 'fixed', parent: ID.srv },
        [ID.srv]: {},
      },
    });
  });

  it('a dishwasher, washer or dryer can wait; the rest explains the use', () => {
    expect(defaultRole('dishwasher')).toBe('shift');
    expect(defaultRole('washer_and_dryer')).toBe('shift');
    expect(defaultRole('dryer')).toBe('shift');
    expect(defaultRole('oven_and_microwave')).toBe('fixed');
    expect(defaultRole(null)).toBe('fixed');
  });

  it('takes the recorded plugs with a power reading, not the EMS devices', () => {
    const sig = (
      id: number,
      deviceId: string,
      capability: string,
      deviceName: string
    ) => ({
      id,
      key: `${deviceId}/${capability}`,
      deviceId,
      capability,
      deviceName,
    });
    const list = applianceDevices(
      [
        sig(1, ID.wm, 'measure_power', 'Wasmachine'),
        sig(2, ID.wm, 'meter_power', 'Wasmachine'),
        sig(3, ID.dw, 'measure_power', 'Vaatwasser'),
        sig(4, ID.p1, 'measure_power', 'P1-meter'),
        sig(5, 'app', 'measure_power', 'app'),
        sig(6, ID.lamp, 'measure_power', 'Lamp 1'),
      ],
      new Map([
        [ID.wm, 'washer_and_dryer'],
        [ID.dw, 'dishwasher'],
        [ID.lamp, 'light'],
      ]),
      { devices: { [ID.lamp]: { parent: ID.srv }, [ID.wm]: { role: 'off' } } },
      new Set([ID.p1])
    );
    expect(list.map(d => [d.name, d.role, d.parent, d.signalId])).toEqual([
      ['Lamp 1', 'fixed', ID.srv, 6],
      ['Vaatwasser', 'shift', null, 3],
      ['Wasmachine', 'off', null, 1],
    ]);
  });
});

describe('runs ("beurten")', () => {
  it('finds a dishwasher run with its pauses as one run', () => {
    const runs = detectRuns(
      quarters(SUN_1315 - 900, [0, ...DISHWASHER_W, 0, 0, 0, 0])
    );
    expect(runs).toHaveLength(1);
    expect(runs[0]).toMatchObject({
      start: SUN_1315,
      quarters: 6,
      kwh: 1.95,
      peakW: 2400,
      open: false,
    });
    expect(runs[0]!.shape).toEqual([0.55, 0.1, 0.05, 0.6, 0.5, 0.15]);
  });

  it('a pause of more than two quarters makes two runs; a gap in the data ends one', () => {
    const two = detectRuns(quarters(0, [1000, 0, 0, 0, 1000, 0, 0, 0]));
    expect(two.map(r => r.quarters)).toEqual([1, 1]);
    const soak = detectRuns(quarters(0, [1000, 3, 3, 1000, 0, 0, 0]));
    expect(soak.map(r => r.quarters)).toEqual([4]);
    expect(soak[0]!.kwh).toBeCloseTo(0.5015, 2);
    const gap = detectRuns([
      { ts: 0, mean: 1000 },
      { ts: 2700, mean: 1000 },
      { ts: 3600, mean: 0 },
      { ts: 4500, mean: 0 },
      { ts: 5400, mean: 0 },
    ]);
    expect(gap).toHaveLength(2);
    const unknown = detectRuns(quarters(0, [1000, null, 1000, 0, 0, 0]));
    expect(unknown).toHaveLength(2);
  });

  it('a run still going at the end is open; small ones are dropped', () => {
    const r = detectRuns(quarters(0, [0, 0, 30, 2000, 2000]));
    expect(r).toHaveLength(1);
    expect(r[0]!.open).toBe(true);
    expect(detectRuns(quarters(0, [100, 0, 0, 0]))).toEqual([]);
  });
});

describe('what a typical run is', () => {
  it('median energy and length, the shape, start hours and runs per week', () => {
    const week = 7 * 86400;
    const runs = [
      ...detectRuns(
        quarters(SUN_1315 - 2 * week - 900, [0, ...DISHWASHER_W, 0, 0, 0])
      ),
      ...detectRuns(
        quarters(
          SUN_1315 - week - 900,
          [0, 2400, 400, 200, 2400, 2000, 600, 0, 0, 0]
        )
      ),
      ...detectRuns(quarters(SUN_1315 - 900, [0, ...DISHWASHER_W, 0, 0, 0])),
    ];
    const l = learnRuns(runs, 28, AMS)!;
    expect(l.n).toBe(3);
    expect(l.kwh).toBe(1.95);
    expect(l.quarters).toBe(6);
    expect(l.shape.reduce((s, x) => s + x, 0)).toBeCloseTo(1.95, 2);
    expect(l.startHours[13]).toBe(3);
    expect(l.perWeek).toBe(0.8);
    expect(l.peakW).toBe(2400);
  });

  it('0.4.27: the most it draws per quarter, not the mean', () => {
    // The owner's washing machine on 05-12, 06-12 and 09-12 (quarter means, W).
    const washes = [
      [1256, 520, 2348, 848, 96, 112, 128],
      [1264, 376, 2288, 956, 76, 120, 132],
      [896, 512, 2256, 652, 72, 152, 72],
    ];
    const runs = washes.flatMap((w, i) =>
      detectRuns(quarters(i * 86400, [0, ...w, 0, 0, 0]))
    );
    const l = learnRuns(runs, 28, AMS)!;
    expect(l.heatW).toEqual([1264, 2348, 2348, 2348, 956, 152, 152]);
    // The mean shape stays as it was: the heating smeared out.
    expect(Math.round(l.shape[1]! * 4000)).toBeLessThan(500);
  });

  it('0.4.28: the busiest quarter is of the same runs as the shape', () => {
    // The same three washes in the app's own quarters, and four older ones
    // as Insights had them: hour means, spread over four quarters.
    const fine = [
      [1256, 520, 2348, 848, 96, 112, 128],
      [1264, 376, 2288, 956, 76, 120, 132],
      [896, 512, 2256, 652, 72, 152, 72],
    ].flatMap((w, i) =>
      detectRuns(quarters((30 + i) * 86400, [0, ...w, 0, 0, 0]))
    );
    const hours = [1546, 1120, 1546, 1210].flatMap((w, i) =>
      detectRuns(
        quarters(i * 86400, [0, w, w, w, w, 110, 110, 110, 110, 0, 0, 0])
      )
    );
    const l = learnRuns([...hours, ...fine], 28, AMS, fine)!;
    expect(l.n).toBe(7);
    // The card said "piek 1546 W".
    expect(l.peakW).toBe(2288);
    // What the group is planned with was right already and stays so.
    const own = learnRuns(fine, 28, AMS)!;
    expect(l.heatW).toEqual(own.heatW);
    expect(chargeRoom(16 * 230, Math.max(...l.heatW!))).toBe(1100);
    expect(own.peakW).toBe(2288);
  });

  it('0.4.27: a run cut by missing data (the outage of 13-12) is not learned', () => {
    const whole = detectRuns(quarters(0, [0, ...DISHWASHER_W, 0, 0, 0]));
    expect(whole[0]!.cut).toBeUndefined();
    // The group went out after three quarters and came back later.
    const out = detectRuns(
      quarters(86400, [
        0,
        120,
        2080,
        2300,
        null,
        null,
        2400,
        2000,
        600,
        0,
        0,
        0,
      ])
    );
    expect(out.map(r => r.cut)).toEqual([true, true]);
    expect(learnRuns([...whole, ...out], 28, AMS)).toMatchObject({
      n: 1,
      kwh: 1.95,
      quarters: 6,
    });
    expect(learnRuns(out, 28, AMS)).toBeNull();
    // Quarters left out of the data altogether (the app was off) too.
    const gap = detectRuns([
      ...quarters(0, [0, 2000, 2000]),
      ...quarters(9000, [2000, 0, 0, 0]),
    ]);
    expect(gap.map(r => r.cut)).toEqual([true, true]);
  });

  it('0.4.27: what the plug draws when the device is still', () => {
    const day = [...Array<number>(60).fill(0.4), ...DISHWASHER_W, null, 3];
    expect(idlePower(quarters(0, day))).toBe(0.4);
    expect(idlePower(quarters(0, day.slice(30)))).toBeNull();
  });

  it('nothing to learn from an open run alone', () => {
    expect(
      learnRuns(detectRuns(quarters(0, [0, 2000, 2000])), 28, AMS)
    ).toBeNull();
    expect(learnRuns([], 28, AMS)).toBeNull();
  });

  it('use per hour for a plug that explains the house load', () => {
    // TV on Friday 04-12 19:00–20:00 local at 160 W, Saturday 05-12 at 80 W.
    const fri19 = Date.parse('2026-12-04T18:00:00Z') / 1000;
    const sat19 = fri19 + 86400;
    const h = hourlyUse(
      [
        ...quarters(fri19, [160, 160, 160, 160]),
        ...quarters(sat19, [80, 80, 80, 80, null]),
      ],
      AMS
    );
    expect(h.werkdag[19]).toBe(0.16);
    expect(h.weekend[19]).toBe(0.08);
    expect(h.werkdag[18]).toBe(0);
  });
});

describe('the best start', () => {
  const shape = [0.55, 0.1, 0.05, 0.6, 0.5, 0.15];

  it('picks the cheapest window and says what waiting saves', () => {
    // € 0,40 now, € 0,20 from quarter 8 to 20, then € 0,42.
    const prices = Array.from({ length: 40 }, (_, i) =>
      i < 8 ? 0.4 : i < 20 ? 0.2 : 0.42
    );
    const a = bestStart(shape, prices)!;
    expect(a.startQ).toBe(8);
    expect(a.cost).toBe(0.39);
    expect(a.nowCost).toBe(0.78);
    expect(a.saving).toBe(0.39);
    expect(a.worstCost).toBe(0.819);
    expect(a.goodNow).toBe(false);
  });

  it('now is good when it costs at most € 0,02 more', () => {
    const flat = Array.from({ length: 20 }, (_, i) => (i === 10 ? 0.39 : 0.4));
    const a = bestStart(shape, flat)!;
    expect(a.goodNow).toBe(true);
    expect(bestStart(shape, [0.3, 0.3])).toBeNull();
    expect(bestStart([], flat)).toBeNull();
  });

  it('0.4.27: only the allowed starts, when asked', () => {
    const prices = Array.from({ length: 40 }, (_, i) =>
      i < 8 ? 0.4 : i < 20 ? 0.2 : 0.42
    );
    const plain = bestStart(shape, prices)!;
    expect(bestStart(shape, prices, { allowed: () => true })).toEqual(plain);
    const late = bestStart(shape, prices, { allowed: s => s >= 20 })!;
    expect(late).toMatchObject({ startQ: 20, nowCost: plain.nowCost });
    expect(bestStart(shape, prices, { allowed: () => false })).toBeNull();
  });

  it('after net metering, the solar surplus is worth only the feed-in price', () => {
    const prices = Array.from({ length: 30 }, () => 0.3);
    const surplus = prices.map((_, i) => (i >= 12 && i < 20 ? 1 : 0));
    const before = bestStart(shape, prices, { surplusKwh: surplus });
    expect(before!.startQ).toBe(0);
    const exp = prices.map(() => 0.05);
    const after = bestStart(shape, prices, {
      surplusKwh: surplus,
      exportPrice: exp,
    })!;
    expect(after.startQ).toBe(12);
    expect(after.cost).toBeCloseTo(1.95 * 0.05, 2);
  });

  it('says it in words', () => {
    const base: ApplianceView = {
      id: ID.dw,
      name: 'Vaatwasser',
      role: 'shift',
      parent: null,
      className: 'dishwasher',
      learn: {
        n: 4,
        kwh: 1.95,
        quarters: 6,
        shape,
        peakW: 2685,
        startHours: Array(24).fill(0),
        perWeek: 1,
        last: null,
      },
      advice: null,
      hours: null,
    };
    expect(adviceText(base, AMS)).toBeNull();
    expect(goodMomentText(base, AMS)).toBe(
      'Nu is een goed moment om Vaatwasser te starten.'
    );
    const t0 = Date.parse('2026-12-06T12:15:00Z');
    const later: ApplianceView = {
      ...base,
      advice: {
        startQ: 8,
        cost: 0.39,
        nowCost: 0.78,
        saving: 0.39,
        worstCost: 0.82,
        goodNow: false,
        startMs: t0 + 8 * 900_000,
        endMs: t0 + 14 * 900_000,
      },
    };
    expect(adviceText(later, AMS)).toBe(
      'Vaatwasser: beste start 15:15 (klaar ± 16:45), € 0,39 per beurt tegen € 0,78 als je nu start: € 0,39 goedkoper.'
    );
    // 0.4.17: with the time now, the delay for the machine itself.
    expect(adviceText(later, AMS, t0)).toBe(
      'Vaatwasser: beste start vanmiddag 15:15 (klaar ± 16:45), € 0,39 per beurt tegen € 0,78 als je nu start: € 0,39 goedkoper. Uitgestelde start op het apparaat: start over 2 u (of klaar over 3 u 30 min).'
    );
    expect(adviceText(later, AMS, t0 + 7 * 900_000 + 60_000)).not.toContain(
      'Uitgestelde'
    );
    const now: ApplianceView = {
      ...later,
      advice: {
        ...later.advice!,
        startQ: 0,
        cost: 0.78,
        saving: 0,
        goodNow: true,
        startMs: t0,
        endMs: t0 + 6 * 900_000,
      },
    };
    expect(adviceText(now, AMS)).toBe(
      'Vaatwasser: nu is een goed moment (€ 0,78 per beurt; op het goedkoopste moment van de komende uren € 0,78 per beurt).'
    );
    expect(goodMomentText(now, AMS)).toBe(
      'Goed moment voor Vaatwasser: nu starten kost ± € 0,78 per beurt (klaar ± 14:45). Op het duurste moment van de komende uren is dat € 0,82.'
    );
    // 0.6.10: a price below zero is money in, no "kost ± −€ 0,10".
    const paid = (cost: number, worstCost: number, lang: 'nl' | 'en') =>
      goodMomentText(
        { ...now, advice: { ...now.advice!, cost, worstCost } },
        AMS,
        lang
      );
    expect(paid(-0.1, 0.43, 'nl')).toBe(
      'Goed moment voor Vaatwasser: nu starten levert ± € 0,10 per beurt op (klaar ± 14:45). Op het duurste moment van de komende uren kost dat € 0,43.'
    );
    expect(paid(-0.1, -0.02, 'en')).toBe(
      'Good moment for Vaatwasser: starting now earns you ± € 0.10 per run (done ± 14:45).'
    );
    expect(paid(-0.004, 0.43, 'nl')).not.toContain('levert');
  });
});

describe('advice in words (0.4.18)', () => {
  const at = (iso: string): number => Date.parse(iso);
  it('names the moment with its part of the day', () => {
    const now = at('2026-12-13T13:00:00+01:00');
    expect(whenText(at('2026-12-13T15:15:00+01:00'), now, AMS)).toBe(
      'vanmiddag 15:15'
    );
    expect(whenText(at('2026-12-13T19:00:00+01:00'), now, AMS)).toBe(
      'vanavond 19:00'
    );
    expect(whenText(at('2026-12-14T03:30:00+01:00'), now, AMS)).toBe(
      'vannacht 03:30'
    );
    expect(whenText(at('2026-12-14T07:15:00+01:00'), now, AMS)).toBe(
      'morgenochtend 07:15'
    );
    expect(whenText(at('2026-12-14T13:15:00+01:00'), now, AMS)).toBe(
      'morgenmiddag 13:15'
    );
    expect(whenText(at('2026-12-14T19:00:00+01:00'), now, AMS)).toBe(
      'morgenavond 19:00'
    );
    // In the morning the coming night is not "vannacht" (that was last night).
    const morning = at('2026-12-13T09:00:00+01:00');
    expect(whenText(at('2026-12-14T03:30:00+01:00'), morning, AMS)).toBe(
      'komende nacht 03:30'
    );
    expect(whenText(at('2026-12-13T10:00:00+01:00'), morning, AMS)).toBe(
      'vanochtend 10:00'
    );
  });

  it('says until when "now" holds, or that the prices of tomorrow are still to come', () => {
    const now = at('2026-12-13T13:00:00+01:00');
    const v = (pricesEnd: string): ApplianceView => ({
      id: 'dw',
      name: 'Wasmachine',
      role: 'shift',
      parent: null,
      className: null,
      learn: null,
      hours: null,
      advice: {
        startQ: 0,
        cost: 0.39,
        nowCost: 0.39,
        saving: 0,
        worstCost: 0.6,
        goodNow: true,
        startMs: now,
        endMs: now + 6 * 900_000,
        pricesEndMs: at(pricesEnd),
      },
    });
    const today = v('2026-12-14T00:00:00+01:00');
    expect(goodNowNote(today, now, AMS)).toBe(
      'De rest van vandaag wordt het niet goedkoper; de prijzen van morgen komen in de middag, dan rekent de app opnieuw.'
    );
    expect(adviceText(today, AMS, now)).toMatch(
      /nu is een goed moment .*De rest van vandaag/
    );
    // Tomorrow known (until 24:00 tomorrow): the next 24 hours.
    expect(goodNowNote(v('2026-12-15T00:00:00+01:00'), now, AMS)).toBe(
      'Tot morgenmiddag 13:00 wordt het niet goedkoper.'
    );
    // Not "now": no note.
    const later = v('2026-12-15T00:00:00+01:00');
    later.advice!.goodNow = false;
    expect(goodNowNote(later, now, AMS)).toBeNull();
    // 0.4.27: the same for the widgets in English.
    expect(goodNowNote(today, now, AMS, 'en')).toBe(
      'It will not get cheaper for the rest of today; tomorrow’s prices arrive in the afternoon, then the app works it out again.'
    );
    expect(goodNowNote(v('2026-12-15T00:00:00+01:00'), now, AMS, 'en')).toBe(
      'It will not get cheaper until tomorrow afternoon 13:00.'
    );
    expect(goodNowNote(later, now, AMS, 'en')).toBeNull();
  });

  it('0.4.28: a little cheaper later: what waiting saves at most', () => {
    // 15-12 17:40, Kitchen: 0,15 kWh in 30 minutes.
    const now = at('2026-12-15T17:40:00+01:00');
    const v = (
      nowCost: number,
      cost: number,
      end = '2026-12-17T00:00:00+01:00'
    ): ApplianceView => ({
      id: 'kh',
      name: 'Kitchen',
      role: 'shift',
      parent: null,
      className: null,
      learn: null,
      hours: null,
      advice: {
        startQ: 41,
        cost,
        nowCost,
        saving: nowCost - cost,
        worstCost: 0.062,
        goodNow: true,
        startMs: at('2026-12-16T03:45:00+01:00'),
        endMs: at('2026-12-16T04:15:00+01:00'),
        pricesEndMs: at(end),
      },
    });
    expect(adviceText(v(0.058, 0.041), AMS, now)).toBe(
      'Kitchen: nu starten kan gewoon (€ 0,06 per beurt; op het goedkoopste moment van de komende uren € 0,04 per beurt). Wachten scheelt hooguit € 0,02 per beurt.'
    );
    expect(goodNowNote(v(0.058, 0.041), now, AMS, 'en')).toBe(
      'Waiting saves at most € 0.02 per run.'
    );
    // Tomorrow's prices not known yet: only today is sure.
    const today = v(0.058, 0.041, '2026-12-16T00:00:00+01:00');
    expect(goodNowNote(today, now, AMS)).toBe(
      'Wachten scheelt vandaag hooguit € 0,02 per beurt; de prijzen van morgen komen in de middag, dan rekent de app opnieuw.'
    );
    expect(goodNowNote(today, now, AMS, 'en')).toBe(
      'Waiting saves at most € 0.02 per run today; tomorrow’s prices arrive in the afternoon, then the app works it out again.'
    );
    // A big run within 5 %: the real amount, not € 0,02.
    expect(goodNowNote(v(3.1, 3), now, AMS)).toBe(
      'Wachten scheelt hooguit € 0,10 per beurt.'
    );
    // The same amount on the card: then it does not get cheaper.
    expect(shownSaving({ nowCost: 0.044, cost: 0.041 })).toBe(0);
    // Also when waiting does pay: € 0,52 − € 0,44, not the exact 0,0898.
    const wait = v(0.5249, 0.4351);
    wait.advice!.goodNow = false;
    expect(adviceText(wait, AMS)).toContain(
      '€ 0,44 per beurt tegen € 0,52 als je nu start: € 0,08 goedkoper.'
    );
    expect(adviceText(v(0.044, 0.041), AMS, now)).toBe(
      'Kitchen: nu is een goed moment (€ 0,04 per beurt; op het goedkoopste moment van de komende uren € 0,04 per beurt). Tot morgenmiddag 17:40 wordt het niet goedkoper.'
    );
  });

  it('0.4.27: names the moment in English the same way', () => {
    const now = at('2026-12-13T13:00:00+01:00');
    const en = (iso: string, from = now): string =>
      whenText(at(iso), from, AMS, 'en');
    expect(en('2026-12-13T15:15:00+01:00')).toBe('this afternoon 15:15');
    expect(en('2026-12-13T19:00:00+01:00')).toBe('this evening 19:00');
    expect(en('2026-12-14T03:30:00+01:00')).toBe('tonight 03:30');
    expect(en('2026-12-14T07:15:00+01:00')).toBe('tomorrow morning 07:15');
    expect(en('2026-12-14T13:15:00+01:00')).toBe('tomorrow afternoon 13:15');
    expect(en('2026-12-14T19:00:00+01:00')).toBe('tomorrow evening 19:00');
    expect(en('2026-12-15T09:00:00+01:00')).toBe('09:00');
    const morning = at('2026-12-13T09:00:00+01:00');
    expect(en('2026-12-13T10:00:00+01:00', morning)).toBe('this morning 10:00');
    expect(en('2026-12-14T03:30:00+01:00', morning)).toBe(
      'the coming night 03:30'
    );
    const night = at('2026-12-13T01:00:00+01:00');
    expect(en('2026-12-13T04:00:00+01:00', night)).toBe('tonight 04:00');
  });
});
