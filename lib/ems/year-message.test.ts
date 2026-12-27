import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import type { Aggregate, SignalDef } from '../db/types';
import type { DeviceSnapshot } from '../webapi/devices';
import { EVAL_VERSION } from './evaluate';
import { messageEvent } from './message-event';
import { SENT_META, ShadowService } from './shadow';
import { shadowReport } from './shadow-report';
import { yearReportText } from './year-overview';

/**
 * 0.4.29: the shadow run around the turn of the year: the year
 * overview on 1 January, once, also over a restart; the card with the same
 * numbers; and the public holidays in the plan.
 */

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

const AMS = 'Europe/Amsterdam';
const [P1, SOCK, BAT, PRICE] = ['p1', 'sock', 'bat', 'price'];
const ROLES = {
  current: {
    grid: [{ deviceId: P1, capability: 'measure_power' }],
    [`battery_meter:${BAT}`]: [{ deviceId: SOCK, capability: 'measure_power' }],
    price: [{ deviceId: PRICE, capability: 'meter_price_h0' }],
  },
  history: [],
};
const ms = (iso: string): number => Date.parse(iso);
/** Local midnight of 20 December 2026 (a Sunday). */
const DEC20 = ms('2026-12-19T23:00:00Z') / 1000;

const def = (key: string): SignalDef => ({
  key,
  deviceId: key.split('/')[0]!,
  capability: key.split('/')[1]!,
  deviceName: key,
  title: key,
  units: 'W',
  kind: 'gauge',
});

const dev = (
  id: string,
  driverId: string,
  caps: Record<string, unknown>,
  now: number
): DeviceSnapshot => ({
  id,
  name: id,
  zoneId: null,
  className: null,
  driverId,
  available: true,
  capabilities: Object.fromEntries(
    Object.entries(caps).map(([k, value]) => [
      k,
      {
        id: k,
        type: 'number',
        title: k,
        units: null,
        value: value as number,
        getable: true,
        lastUpdated: new Date(now - 12_000).toISOString(),
      },
    ])
  ),
});

/** 20 up to and including 31 December measured, 300 W of which 37 W own use. */
function world(days = 12) {
  const s = new SqliteStorage(sqlite, null);
  const ids = [`${P1}/measure_power`, `${SOCK}/measure_power`].map(k =>
    s.ensureSignal(def(k), DEC20)
  );
  const rows: Aggregate[] = [];
  for (let k = 0; k < days * 96; k++) {
    for (const [i, mean] of [300, 37].entries()) {
      rows.push({
        signalId: ids[i]!,
        ts: DEC20 + k * 900,
        n: 15,
        mean,
        min: mean,
        max: mean,
        first: mean,
        last: mean,
        delta: null,
        rise: null,
      });
    }
  }
  s.writeAggregates('quarter', rows);
  return s;
}

/** The days worked out, as the comparison per day keeps them. */
function evaluated(s: SqliteStorage, from: number, to: number): void {
  s.writeContext(
    Array.from({ length: to - from + 1 }, (_, i) => ({
      ts: DEC20 + (from + i - 19) * 86400 + 1200,
      source: 'ems:eval',
      key: 'day',
      value: JSON.stringify({
        v: EVAL_VERSION,
        date: `2026-12-${from + i}`,
        quarters: 96,
        planned: 96,
        prices: 'x',
        socStart: 30,
        measured: { cost: 2.1, net: 2, socEnd: 30 },
        app: { cost: 2, net: 2, socEnd: 30 },
        self: { cost: 2, net: 2, socEnd: 30 },
        none: { cost: 2.1 },
        houseKwh: 6.31,
        meanPrice: 0.33,
      }),
    }))
  );
}

function run(
  s: SqliteStorage,
  now: number,
  sent: string[],
  over: {
    message?: (text: string) => Promise<void>;
    /** 0.6.10: the words as another tone could have them. */
    words?: (text: string) => string;
    quarters?: number;
    // 0.5.8: Homey's language; left out = no reader, as before.
    language?: string;
  } = {}
) {
  return new ShadowService({
    settings: () => ({ get: (k: string) => (k === 'roles' ? ROLES : null) }),
    storage: () => s,
    devices: async () => [
      dev(P1, 'homey:app:x:p1', { measure_power: 300 }, now),
      dev(
        PRICE,
        'homey:app:com.gruijter.powerhour:dap15',
        { meter_price_h0: 0.3 },
        now
      ),
      dev(SOCK, 'homey:app:x:socket', { measure_power: 37 }, now),
      dev(
        BAT,
        'homey:app:nl.syscheck.ems:battery',
        {
          measure_battery: 50,
          battery_last_update: 'x',
          battery_min_soc: 10,
          measure_power: 0,
        },
        now
      ),
    ],
    dapPrices: async () => ({
      prices: [
        {
          deviceName: PRICE,
          driverType: 'dap15',
          priceInterval: 15,
          slots: Array.from({ length: over.quarters ?? 60 }, (_, i) => ({
            time: new Date(now - (now % 900_000) + i * 900_000).toISOString(),
            importPrice: 0.3,
            isForecast: false,
          })),
        },
      ],
    }),
    timeZone: () => AMS,
    ...(over.language === undefined
      ? {}
      : { language: () => over.language as string }),
    now: () => now,
    setTimeout: () => null,
    clearTimeout: () => undefined,
    log: () => undefined,
    error: () => undefined,
    message: async (kind, plain, mark) => {
      if (kind !== 'week') return;
      const text = over.words ? over.words(plain) : plain;
      // As app.ts does: in the events first, then to the timeline.
      s.writeEvent(
        messageEvent(
          { kind, where: 'tijdlijn', text, ...(mark ? { mark } : {}) },
          now
        )
      );
      await over.message?.(text);
      sent.push(text);
    },
  } as ConstructorParameters<typeof ShadowService>[0]);
}

describe('the year overview on 1 January (0.4.29)', () => {
  const at = (hm: string): number => ms(`2027-01-01T${hm}:30+01:00`);

  it('comes once, from the report hour on, and the card says the same', async () => {
    const s = world();
    evaluated(s, 20, 31);
    const sent: string[] = [];
    // The days are kept 4 per run; nothing before the report hour (07:00).
    const night = run(s, at('00:31'), sent);
    for (let i = 0; i < 4; i++) await night.runOnce();
    expect(night.status().lastError).toBeNull();
    expect(sent).toEqual([]);
    const morning = run(s, at('07:01'), sent);
    await morning.runOnce();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toBe(
      'Jaaroverzicht 2026, vanaf 20 december. ' +
        'Het huis gebruikte 75,7 kWh. Je nam 86,4 kWh uit het net en leverde niets terug (0,0 kWh). ' +
        'Je betaalde € 24,00 voor 75,7 kWh, gemiddeld € 0,317 per kWh (gemeten). ' +
        'Dat is € 1,20 minder dan zonder accu (€ 25,20). ' +
        'De goedkoopste dag was zondag 20 december (€ 2,00), de duurste donderdag 31 december (€ 2,00).'
    );
    // Later that day, also after a restart: not again.
    await morning.runOnce();
    await run(s, at('09:06'), sent).runOnce();
    await run(s, at('15:06'), sent).runOnce();
    expect(sent).toHaveLength(1);
    expect(JSON.parse(s.getMeta(SENT_META)!)).toMatchObject({ year: '2026' });
    const card = shadowReport(s, ROLES, at('15:06'), AMS, BAT).year!;
    expect(yearReportText(card)).toBe(sent[0]);
    // The year in "Wat kostte een kWh?".
    expect(
      shadowReport(s, ROLES, at('15:06'), AMS, BAT).costPeriods!.year[0]
    ).toMatchObject({
      measured: card.cost!.eur,
      houseKwh: card.cost!.houseKwh,
    });
  });

  it('a restart while it is sent does not double it', async () => {
    const s = world();
    evaluated(s, 20, 31);
    const sent: string[] = [];
    let begun = 0;
    const first = run(s, at('07:01'), sent, {
      message: async () => {
        begun++;
        throw new Error('the app stops here');
      },
    });
    for (let i = 0; i < 4; i++) await first.runOnce();
    expect(begun).toBe(1);
    await run(s, at('07:06'), sent).runOnce();
    expect(begun + sent.length).toBe(1);
    expect(JSON.parse(s.getMeta(SENT_META)!)).toMatchObject({ year: '2026' });
  });

  it('0.6.10: nor when its words are others, or the tone changes meanwhile', async () => {
    const s = world();
    evaluated(s, 20, 31);
    const sent: string[] = [];
    let begun = 0;
    const first = run(s, at('07:01'), sent, {
      words: () => 'Het jaar van je accu in cijfers. 🎆',
      message: async () => {
        begun++;
        throw new Error('the app stops here');
      },
    });
    for (let i = 0; i < 4; i++) await first.runOnce();
    expect(begun).toBe(1);
    await run(s, at('07:06'), sent).runOnce();
    expect(sent).toEqual([]);
  });

  it('waits for 31 December, and after three hours no longer', async () => {
    const s = world();
    evaluated(s, 20, 30);
    const sent: string[] = [];
    const svc = run(s, at('07:01'), sent);
    for (let i = 0; i < 4; i++) await svc.runOnce();
    await run(s, at('09:56'), sent).runOnce();
    expect(sent).toEqual([]);
    await run(s, at('10:01'), sent).runOnce();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('Dagen in de kosten: 11; 1 dag telt niet mee');
  });

  it('late: never with half of the days; and on 2 January when the 1st failed', async () => {
    const s = world();
    evaluated(s, 20, 31);
    const sent: string[] = [];
    // The first run at 13:01 (no prices before) has four of the twelve days.
    const svc = run(s, at('13:01'), sent);
    await svc.runOnce();
    expect(sent).toEqual([]);
    for (let i = 0; i < 4; i++) await svc.runOnce();
    expect(sent).toHaveLength(1);
    expect(sent[0]).toContain('Het huis gebruikte 75,7 kWh');

    const next: string[] = [];
    const t = world();
    evaluated(t, 20, 31);
    const day2 = run(t, at('09:10') + 86_400_000, next);
    for (let i = 0; i < 6; i++) await day2.runOnce();
    expect(next).toHaveLength(1);
    expect(next[0]).toContain('Jaaroverzicht 2026');
  });

  it('0.5.8: in English when Homey is not Dutch', async () => {
    const s = world();
    evaluated(s, 20, 31);
    const sent: string[] = [];
    const svc = run(s, at('07:01'), sent, { language: 'de' });
    for (let i = 0; i < 4; i++) await svc.runOnce();
    expect(sent).toEqual([
      'Year overview 2026, from 20 December. ' +
        'The house used 75.7 kWh. You took 86.4 kWh from the grid and fed nothing back (0.0 kWh). ' +
        'You paid € 24.00 for 75.7 kWh, € 0.317 per kWh on average (measured). ' +
        'That is € 1.20 less than without a battery (€ 25.20). ' +
        'The cheapest day was Sunday 20 December (€ 2.00), the most expensive Thursday 31 December (€ 2.00).',
    ]);
    const nl: string[] = [];
    const t = world();
    evaluated(t, 20, 31);
    const dutch = run(t, at('07:01'), nl, { language: 'nl' });
    for (let i = 0; i < 4; i++) await dutch.runOnce();
    expect(nl).toHaveLength(1);
    expect(nl[0]).toContain('Jaaroverzicht 2026, vanaf 20 december');
  });

  it.each([
    ['en', 'nl'],
    ['nl', 'en'],
  ])(
    '0.5.8: sent in %s, the language changed to %s, the mark lost: not again',
    async (first, second) => {
      const s = world();
      evaluated(s, 20, 31);
      const sent: string[] = [];
      const svc = run(s, at('07:01'), sent, { language: first });
      for (let i = 0; i < 4; i++) await svc.runOnce();
      expect(sent).toHaveLength(1);
      // As after a stop between the message and its mark: only the event
      // in the list of messages says it was sent.
      const meta = JSON.parse(s.getMeta(SENT_META)!) as { year?: string };
      delete meta.year;
      s.setMeta(SENT_META, JSON.stringify(meta));
      const again = run(s, at('09:06'), sent, { language: second });
      for (let i = 0; i < 4; i++) await again.runOnce();
      expect(sent).toHaveLength(1);
      expect(JSON.parse(s.getMeta(SENT_META)!)).toMatchObject({
        year: '2026',
      });
    }
  );

  it('says nothing after two days of use, and never asks again', async () => {
    const s = world(2);
    const sent: string[] = [];
    const svc = run(s, at('10:01'), sent);
    for (let i = 0; i < 5; i++) await svc.runOnce();
    expect(sent).toEqual([]);
    expect(JSON.parse(s.getMeta(SENT_META)!)).toMatchObject({ year: '2026' });
  });
});

describe('a public holiday in the plan (0.4.29)', () => {
  it('is in the status, and trains the weekend afterwards', async () => {
    const s = world(5); // Sunday 20 up to and including Thursday 24 December
    const noon = run(s, ms('2026-12-24T12:01:30Z'), [], { quarters: 140 });
    await noon.runOnce();
    expect(noon.status().lastError).toBeNull();
    expect(noon.status().holidays).toEqual([
      {
        date: '2026-12-25',
        nl: 'Eerste kerstdag',
        en: 'Christmas Day',
        inPlan: true,
      },
    ]);
    // An ordinary Friday: nothing to say.
    const before = run(s, ms('2026-12-18T09:01:30Z'), []);
    await before.runOnce();
    expect(before.status().holidays ?? []).toEqual([]);
    // Two days later Friday 25 and Saturday 26 trained the weekend.
    const later = run(world(7), ms('2026-12-27T09:01:30Z'), []);
    await later.runOnce();
    expect(later.status().last!.prof).toBe('w4 e3');
  });
});
