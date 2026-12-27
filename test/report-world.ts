/**
 * 0.6.2: a small recorded house for the tests of the report: a database
 * with a grid meter (power and counters), roof sun, a battery with a meter
 * and plugs, filled per quarter.
 */
import { SqliteStorage, type SqliteModule } from '../lib/db/sqlite-storage';
import type { Aggregate, SignalDef } from '../lib/db/types';
import type { EnergyKeys } from '../lib/ems/day-energy';
import type { ReportDayInput } from '../lib/report/day';

const sqlite = (
  process as unknown as { getBuiltinModule(id: string): unknown }
).getBuiltinModule('node:sqlite') as SqliteModule;

export const AMS = 'Europe/Amsterdam';
/** Thursday 10-12-2026, 00:00 local. */
export const DEC10 = 1796857200;
export const DAY_S = 86_400;

export const KEYS: EnergyKeys = {
  grid: 'p1/measure_power',
  consumed: 'p1/meter_power.consumed',
  returned: 'p1/meter_power.returned',
  pvAc: ['roof/measure_power'],
  pvDc: [],
  batteryAc: ['sock/measure_power'],
  cells: 'bat/measure_power',
};

/** What is recorded in one quarter, W (soc: %); null or absent = nothing. */
export interface Quarter {
  grid?: number | null;
  /** What the counters rose, kWh; absent = as the power. */
  took?: number;
  gave?: number;
  roof?: number | null;
  dc?: number | null;
  sock?: number | null;
  sock2?: number | null;
  cells?: number | null;
  soc?: number | null;
  /** Watts per plug (or "lamp:<id>"). */
  plugs?: Record<string, number>;
}

const signal = (key: string): SignalDef => {
  const [deviceId = '', capability = ''] = key.split('/');
  return {
    key,
    deviceId,
    capability,
    deviceName: deviceId,
    title: capability,
    units: null,
    kind: capability.startsWith('meter') ? 'counter' : 'gauge',
  };
};

export function reportWorld(firstS = DEC10) {
  const s = new SqliteStorage(sqlite, null);
  const id = (key: string, atS = firstS): number =>
    s.ensureSignal(signal(key), atS);
  let taken = 1000;
  let back = 50;
  const row = (
    signalId: number,
    ts: number,
    mean: number,
    over: Partial<Aggregate> = {}
  ): Aggregate => ({
    signalId,
    ts,
    n: 15,
    mean,
    min: mean,
    max: mean,
    first: mean,
    last: mean,
    delta: null,
    rise: null,
    ...over,
  });
  const fill = (
    startS: number,
    count: number,
    at: (k: number) => Quarter
  ): void => {
    const rows: Aggregate[] = [];
    for (let k = 0; k < count; k++) {
      const q = at(k);
      const ts = startS + k * 900;
      const put = (key: string, v: number | null | undefined): void => {
        if (v !== null && v !== undefined) rows.push(row(id(key), ts, v));
      };
      put('p1/measure_power', q.grid);
      if (q.grid !== null && q.grid !== undefined) {
        const took = q.took ?? Math.max(0, q.grid) / 4000;
        const gave = q.gave ?? Math.max(0, -q.grid) / 4000;
        taken += took;
        back += gave;
        const counter = (last: number, delta: number) => ({
          first: last - delta,
          last,
          delta,
          rise: delta,
        });
        rows.push(
          row(id(KEYS.consumed!), ts, taken, counter(taken, took)),
          row(id(KEYS.returned!), ts, back, counter(back, gave))
        );
      }
      put('roof/measure_power', q.roof);
      put('dc/measure_power', q.dc);
      put('sock/measure_power', q.sock);
      put('sock2/measure_power', q.sock2);
      put('bat/measure_power', q.cells);
      put('bat/measure_battery', q.soc);
      for (const [name, w] of Object.entries(q.plugs ?? {})) {
        put(
          name.startsWith('lamp:')
            ? `${name.slice(5)}/lamp_w`
            : `${name}/measure_power`,
          w
        );
      }
    }
    s.writeAggregates('quarter', rows);
  };
  return { s, id, fill, row };
}

/** Fixture 1 of the report: Thursday 10-12-2026, per quarter. */
export function fixture1(k: number): Quarter & { price: number } {
  const h = k / 4;
  const plugs = { fridge: 100, dishwasher: h >= 16 && h < 17 ? 800 : 0 };
  const q = (
    grid: number,
    roof: number,
    sock: number,
    cells: number,
    price: number
  ) => ({ grid, roof, sock, cells, price, plugs });
  if (h < 6) return q(1200, 0, 800, 750, 0.2);
  if (h < 10) return q(500, 0, 0, 0, 0.3);
  if (h < 16) return q(-600, 1500, 300, 250, 0.25);
  if (h < 22) return q(200, 0, -700, -720, 0.4);
  return q(450, 0, 0, 0, 0.3);
}

/** What `reportDay` needs, for the plugs that were filled. */
export function dayInput(
  s: SqliteStorage,
  over: Partial<ReportDayInput> = {}
): ReportDayInput {
  const uses = (capability: string) =>
    s
      .listSignals()
      .filter(
        x =>
          x.capability === capability &&
          !['p1', 'roof', 'dc', 'sock', 'sock2', 'bat'].includes(x.deviceId)
      )
      .map(x => ({ id: x.deviceId, name: x.deviceName, signalId: x.id }));
  return {
    date: '2026-12-10',
    keys: KEYS,
    batteryId: 'bat',
    batteryMeter: true,
    batteryAcExtra: [],
    plugs: uses('measure_power'),
    lamps: uses('lamp_w'),
    prices: null,
    spots: null,
    salderingEnd: '2027-01-01',
    worth: { at: () => 0.05 },
    ...over,
  };
}
