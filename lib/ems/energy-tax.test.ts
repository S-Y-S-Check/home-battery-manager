import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SqliteStorage, type SqliteModule } from '../db/sqlite-storage';
import { compileFormula } from '../webapi/homey-energy';
import type { DeviceSnapshot } from '../webapi/devices';
import {
  ENERGY_TAX_NL,
  energyTaxChange,
  energyTaxText,
  FORMULA_SEEN_META,
  readFormulaSeen,
  seeFormula,
  type EnergyTaxInput,
} from './energy-tax';
import { FEED_IN_PRESETS } from './feed-in';
import { dueEnergyTax } from './messages';
import { ShadowService } from './shadow';
import { setTone } from './text-lang';

const AMS = 'Europe/Amsterdam';
const OLD = '(0.1081 + [[price]]) * 1.21'; // € 0.02 of markup with VAT
const NEW = '(0.1045 + [[price]]) * 1.21';
const look = (formula: string | null, over: Partial<EnergyTaxInput> = {}) =>
  energyTaxChange({ formula, date: '2027-01-01', timeZone: AMS, ...over });
const since = (text: string, date: string, prev?: string) => ({
  seen: { text, since: date, ...(prev === undefined ? {} : { prev }) },
});

describe('the energy tax of last year in the purchase formula (0.6.9)', () => {
  it('writes the formula of the user with the new tax', () => {
    expect(look(OLD)).toEqual({
      year: 2027,
      from: 0.09161,
      to: 0.08802,
      formula: `{{ ${OLD} }}`,
      next: `{{ ${NEW} }}`,
      extraEur: 0.00436,
    });
    for (const [now, next] of [
      [
        '(0.09161 + 0.0165 + [[price]]) * 1.21',
        '(0.08802 + 0.0165 + [[price]]) * 1.21',
      ],
      ['([[price]]+0.02+0.0916)*1.21', '([[price]]+0.02+0.0880)*1.21'],
      ['[[price]] * 1.21 + 0.1308', '[[price]] * 1.21 + 0.1265'],
      [
        '[[price]] * 1.21 + 0.11085 + 0.02',
        '[[price]] * 1.21 + 0.10651 + 0.02',
      ],
      [
        '(0.1081 + [[price]]) * 1.21 - 0.01',
        '(0.1045 + [[price]]) * 1.21 - 0.01',
      ],
      [
        '1.21 * [[price]] + 1.21 * 0.10814',
        '1.21 * [[price]] + 1.21 * 0.10455',
      ],
      ['[[price]] + 0.09161', '[[price]] + 0.08802'],
    ] as const) {
      const c = look(now)!;
      expect(c?.next, now).toBe(`{{ ${next} }}`);
      // And it really is the tax less, at any price.
      const f = compileFormula(c.formula);
      const g = compileFormula(c.next);
      for (const price of [-0.05, 0, 0.3]) {
        const less = f.apply({ price }) - g.apply({ price });
        expect(Math.abs(less - 0.00359 * 1.21), now).toBeLessThan(0.0008);
      }
    }
  });

  it('31 December: nothing; from 1 January on, all year', () => {
    expect(look(OLD, { date: '2026-12-31' })).toBeNull();
    expect(look(OLD, { date: '2027-01-01' })).not.toBeNull();
    expect(look(OLD, { date: '2027-08-20' })).not.toBeNull();
    // No table of 2028 yet: nothing is claimed.
    expect(look(OLD, { date: '2028-01-01' })).toBeNull();
  });

  it('a formula with the new tax, no formula, another country: nothing', () => {
    for (const f of [
      NEW,
      '(0.08802 + 0.0165 + [[price]]) * 1.21',
      '[[price]] * 1.21 + 0.1065 + 0.02',
      '[[price]]',
      '[[price]] * 1.21',
      '([[price]] + 0.02) * 1.21',
      '[[price]] * 1.06 + 0.1081', // no Dutch VAT
      '([[price]] + 0.3) * 1.21',
      '2 ^ [[price]]',
      'kapot',
    ]) {
      expect(look(f), f).toBeNull();
      expect(look(f, since(f, '2026-12-24')), f).toBeNull();
    }
    expect(look(null)).toBeNull();
    expect(look(OLD, { timeZone: 'Europe/Brussels' })).toBeNull();
    expect(look(OLD, { priceZone: '10YBE----------2' })).toBeNull();
    // The zone of the prices goes before the clock.
    expect(
      look(OLD, { priceZone: '10YNL----------L', timeZone: 'Europe/Brussels' })
    ).not.toBeNull();
  });

  it('changed is done: this year, or already in December', () => {
    // An odd markup, which says nothing by itself.
    const odd = '(0.1077 + [[price]]) * 1.21';
    expect(look(odd)).toBeNull();
    expect(look(odd, since(odd, '2026-11-24'))).not.toBeNull();
    // In December it may be the new tax with another odd markup: silence.
    expect(look(odd, since(odd, '2026-12-24'))).toBeNull();
    const filled = `(${(0.08802 + 0.0165 / 1.21).toFixed(5)} + [[price]]) * 1.21`;
    expect(look(filled, since(filled, '2026-12-24'))).toBeNull();
    expect(look(odd, since(odd, '2027-01-01', OLD))).toBeNull();
    const ahead = '(0.1041 + [[price]]) * 1.21';
    expect(look(ahead, since(ahead, '2026-12-30', odd))).toBeNull();
    // The tax on its own is still the old one: the markup was changed only.
    const half = '(0.09161 + 0.0182 + [[price]]) * 1.21';
    expect(look(half, since(half, '2027-01-03', OLD))).not.toBeNull();
  });

  it('every supplier of the calculator: old found, new left alone', () => {
    const formula = (tax: number, incl: number): string =>
      `(${(tax + incl / 1.21).toFixed(4)} + [[price]]) * 1.21`;
    for (const p of FEED_IN_PRESETS) {
      if (p.buyIncl === null) continue;
      const old = formula(0.09161, p.buyIncl);
      const now = formula(0.08802, p.buyIncl2027 ?? p.buyIncl);
      const saw = since(old, '2026-12-24');
      expect(look(old, { supplier: p.id }), p.id).not.toBeNull();
      expect(look(old, { ...saw }), p.id).not.toBeNull();
      expect(look(now, { supplier: p.id }), p.id).toBeNull();
      expect(look(now), p.id).toBeNull();
      expect(look(now, since(now, '2027-01-01', old)), p.id).toBeNull();
      // What the message told him to fill in is right the next time.
      const told = look(old, saw)!.next.slice(3, -3);
      expect(look(told, since(told, '2027-01-01', old)), p.id).toBeNull();
    }
  });

  it('remembers when it first saw the formula', () => {
    const a = seeFormula(null, OLD, '2026-12-24');
    expect(a).toEqual({ text: OLD, since: '2026-12-24' });
    expect(seeFormula(a, OLD, '2027-01-05')).toBe(a);
    const b = seeFormula(a, NEW, '2027-01-05');
    expect(b).toEqual({ text: NEW, since: '2027-01-05', prev: OLD });
    expect(readFormulaSeen(JSON.stringify(b))).toEqual(b);
    for (const bad of [null, '', '{', 'null', '{"text":1}']) {
      expect(readFormulaSeen(bad)).toBeNull();
    }
  });

  it('is due once a year, from the report hour on', () => {
    const c = { year: 2027 };
    expect(dueEnergyTax({}, c, 6, 7)).toBe(false);
    expect(dueEnergyTax({}, c, 7, 7)).toBe(true);
    expect(dueEnergyTax({ energyTax: '2027' }, c, 9, 7)).toBe(false);
    expect(dueEnergyTax({}, null, 9, 7)).toBe(false);
  });

  it('the words, in both languages', () => {
    const c = look(OLD)!;
    expect(energyTaxText(c)).toBe(
      'Per 1 januari 2027 is de energiebelasting lager: € 0,08802 per kWh (was € 0,09161, zonder btw). Zet in de Homey-app bij Energie → stroomprijs de inkoop op {{ (0.1045 + [[price]]) * 1.21 }}. Tot dan rekent de app elke kWh 0,44 cent te duur.'
    );
    expect(energyTaxText(c, 'nl', true)).toMatch(
      /^Ook de inkoop verandert: .* Zet op dezelfde plek de inkoop op /
    );
    expect(energyTaxText(c, 'en')).toMatch(
      /^From 1 January 2027 the energy tax is lower: € 0\.08802 per kWh/
    );
  });

  it('the page has the same taxes', () => {
    const html = readFileSync('settings/index.html', 'utf8');
    const m = /var EB_YEAR = \{([^}]*)\}/.exec(html)![1]!;
    const page = Object.fromEntries(
      m.split(',').map(x => x.split(':').map(Number) as [number, number])
    );
    expect(page).toEqual(ENERGY_TAX_NL);
  });
});

// --- the plan run --------------------------------------------------------

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

describe('the reminder of 1 January, in the plan run (0.6.9)', () => {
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

  /** An app that runs from 24 December on, over restarts. */
  function app(
    first: { buy: string | null; back?: string | null; supplier?: string },
    zone: string = AMS,
    priceZone = '10YNL----------L'
  ) {
    const s = new SqliteStorage(sqlite, null);
    const day0 = Date.parse('2026-12-22T23:00:00Z') / 1000;
    const ids = ['p1', 'sock'].map(id =>
      s.ensureSignal(
        {
          key: `${id}/measure_power`,
          deviceId: id,
          capability: 'measure_power',
          deviceName: id,
          title: id,
          units: 'W',
          kind: 'gauge',
        },
        day0
      )
    );
    for (let d = 0; d < 80; d++) {
      s.writeAggregates(
        'quarter',
        Array.from({ length: 96 }, (_, k) =>
          [300, 37].map((mean, i) => ({
            signalId: ids[i]!,
            ts: day0 + d * 86400 + k * 900,
            n: 15,
            mean,
            min: mean,
            max: mean,
            first: mean,
            last: mean,
            delta: null,
            rise: null,
          }))
        ).flat()
      );
    }
    const now = { ...first };
    const sent: string[] = [];
    const at = async (iso: string, lang = 'nl') => {
      const ms = Date.parse(iso);
      const settings: Record<string, unknown> = {
        roles: {
          current: {
            grid: [{ deviceId: 'p1', capability: 'measure_power' }],
            'battery_meter:bat': [
              { deviceId: 'sock', capability: 'measure_power' },
            ],
          },
          history: [],
        },
        ...(now.supplier ? { feedIn: { supplier: now.supplier } } : {}),
      };
      const math = (x: string | null | undefined) => ({
        mathExpression: x ? `{{ ${x} }}` : null,
      });
      const service = new ShadowService({
        settings: () => ({ get: (k: string) => settings[k] ?? null }),
        storage: () => s,
        devices: async () => [
          dev('p1', 'homey:app:x:p1', { measure_power: 300 }, ms),
          dev('sock', 'homey:app:x:socket', { measure_power: 37 }, ms),
          dev(
            'bat',
            'homey:app:nl.syscheck.ems:battery',
            {
              measure_battery: 50,
              battery_last_update: 'x',
              battery_min_soc: 10,
              measure_power: 0,
            },
            ms
          ),
        ],
        energy: () => ({
          getDynamicElectricityUserCosts: async () => math(now.buy),
          getDynamicElectricityExportedUserCosts: async () => math(now.back),
          getDynamicElectricityPrices: async (date: string) => {
            const from = Date.parse(`${date}T00:00:00+01:00`);
            if (from > ms) throw new Error('NotFoundError');
            return {
              zoneId: priceZone,
              interval: 15,
              pricesPerInterval: Array.from({ length: 96 }, (_, i) => ({
                periodStart: new Date(from + i * 900_000).toISOString(),
                periodEnd: new Date(from + (i + 1) * 900_000).toISOString(),
                value: 0.1,
              })),
            };
          },
        }),
        timeZone: () => zone,
        language: () => lang,
        now: () => ms,
        setTimeout: () => null,
        clearTimeout: () => undefined,
        log: () => undefined,
        error: () => undefined,
        message: async (kind, text) => {
          if (kind === 'problem') sent.push(text);
        },
      } as ConstructorParameters<typeof ShadowService>[0]);
      await service.runOnce();
      const st = service.status();
      expect(st.lastError).toBeNull();
      return st.energyTax ?? null;
    };
    return { s, now, sent, at };
  }
  const RIGHT = '([[price]] + 0.0165) * 1.1';
  const NETS = '[[importPrice]] + 0';

  it('feed-in is right already: one message about the purchase only', async () => {
    const x = app({ buy: OLD, back: RIGHT });
    expect(await x.at('2026-12-24T09:00:10+01:00')).toBeNull();
    expect(await x.at('2026-12-31T23:55:10+01:00')).toBeNull();
    // The page says it from midnight on, the message comes in the morning.
    expect(await x.at('2027-01-01T00:05:10+01:00')).toMatchObject({
      next: `{{ ${NEW} }}`,
    });
    expect(x.sent).toEqual([]);
    await x.at('2027-01-01T07:00:10+01:00');
    await x.at('2027-01-01T07:05:10+01:00');
    await x.at('2027-01-02T09:00:10+01:00');
    expect(x.sent).toEqual([`${energyTaxText(look(OLD)!, 'nl')}`]);
    // Changed: gone from the page, and no message ever again.
    x.now.buy = NEW;
    expect(await x.at('2027-01-02T10:00:10+01:00')).toBeNull();
    expect(await x.at('2027-03-02T10:00:10+01:00')).toBeNull();
    expect(x.sent).toHaveLength(1);
  });

  it('feed-in still nets: one message with both, with and without a supplier', async () => {
    for (const supplier of [undefined, 'zonneplan']) {
      const x = app({
        buy: OLD,
        back: NETS,
        ...(supplier ? { supplier } : {}),
      });
      await x.at('2026-12-24T09:00:10+01:00');
      await x.at('2027-01-01T07:00:10+01:00');
      await x.at('2027-01-01T07:05:10+01:00');
      await x.at('2027-01-03T07:05:10+01:00');
      expect(x.sent, supplier).toHaveLength(1);
      expect(x.sent[0]).toContain(
        'Sinds 01-01-2027 krijg je voor teruglevering wat je leverancier betaalt'
      );
      expect(x.sent[0]).toContain(energyTaxText(look(OLD)!, 'nl', true));
      expect(x.sent[0]).not.toContain('  ');
    }
    // 0.6.10: in the playful tone one emoji, at the end of both.
    setTone('fun');
    const y = app({ buy: OLD, back: NETS });
    await y.at('2026-12-24T09:00:10+01:00');
    await y.at('2027-01-01T07:00:10+01:00');
    const both = energyTaxText(look(OLD)!, 'nl', true);
    setTone('plain');
    expect(y.sent).toHaveLength(1);
    expect(y.sent[0]!.endsWith(` ${both} 💶`)).toBe(true);
    expect(y.sent[0]!.split('💶')).toHaveLength(2);
  });

  it('changed before the report hour or in December, or no formula: none', async () => {
    const x = app({ buy: OLD, back: RIGHT });
    await x.at('2026-12-24T09:00:10+01:00');
    x.now.buy = NEW;
    await x.at('2027-01-01T06:40:10+01:00');
    await x.at('2027-01-01T07:00:10+01:00');
    expect(x.sent).toEqual([]);
    const y = app({ buy: null, back: RIGHT });
    await y.at('2026-12-24T09:00:10+01:00');
    expect(await y.at('2027-01-01T07:00:10+01:00')).toBeNull();
    expect(y.sent).toEqual([]);
  });

  it('the first look is later in January: then; another country: never', async () => {
    const x = app({ buy: OLD, back: RIGHT });
    await x.at('2027-01-14T11:00:10+01:00', 'en');
    // 0.6.10: after the first week "since", and no New Year wishes.
    const late = look(OLD, { date: '2027-01-14' })!;
    expect(late.late).toBe(true);
    expect(x.sent).toEqual([`${energyTaxText(late, 'en')}`]);
    const be = app(
      { buy: OLD, back: RIGHT },
      'Europe/Brussels',
      '10YBE----------2'
    );
    await be.at('2026-12-24T09:00:10+01:00');
    expect(await be.at('2027-01-01T09:00:10+01:00')).toBeNull();
    expect(be.sent).toEqual([]);
    expect(be.s.getMeta(FORMULA_SEEN_META)).toContain('2026-12-24');
  });
});
