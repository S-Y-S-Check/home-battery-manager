import { describe, expect, it } from 'vitest';
import type { Aggregate, Storage } from '../db/types';
import type { ApplianceDevice } from './appliances';
import type { DayLoad } from './learner';
import { behindLines, type BehindLine } from './usage-behind';
import { usageFrom, usageView, type UsageView } from './usage';

/**
 * 0.6.10: what sits behind another plug stands under that plug, and changes
 * no total, share or "not measured".
 */

const say = (lines: BehindLine[] | undefined): string[] =>
  (lines ?? []).map(
    l =>
      `${l.odd ? 'odd ' : ''}${l.name}: ${l.list
        .map(p => `${p.name} ${p.v}`)
        .join(', ')}`
  );

describe('behindLines: what sits behind a plug (0.6.10)', () => {
  const front = [{ id: 'f', name: 'Strip', v: 100 }];
  const kid = (id: string, v: number | null, parent = 'f') => ({
    id,
    name: id,
    parent,
    v,
  });

  it('one line per plug in front, the biggest first, also at 0 W', () => {
    const lines = behindLines(front, [kid('a', 0), kid('b', 6)], 1);
    expect(say(lines.get('f'))).toEqual(['Strip: b 6, a 0']);
  });

  it('a plug behind a plug behind a plug: each in its own line', () => {
    const lines = behindLines(
      front,
      [kid('c', 4, 'b'), kid('b', 40), kid('d', 3, 'c')],
      1
    );
    expect(say(lines.get('f'))).toEqual(['Strip: b 40', 'b: c 4', 'c: d 3']);
  });

  it('one in between without a value is skipped, not taken as 0', () => {
    const lines = behindLines(front, [kid('b', null), kid('c', 4, 'b')], 1);
    expect(say(lines.get('f'))).toEqual(['Strip: c 4']);
  });

  it('together more than the one in front: that cannot be right', () => {
    expect(
      say(behindLines(front, [kid('a', 60), kid('b', 50)], 1).get('f'))
    ).toEqual(['odd Strip: a 60, b 50']);
    // Two good plugs in a row differ a little.
    expect(say(behindLines(front, [kid('a', 104)], 1).get('f'))).toEqual([
      'Strip: a 104',
    ]);
    // Right behind it fits, but not what hangs on that one: only the line of
    // that one says so, the 5 W named here is not more than 100 W.
    expect(
      say(behindLines(front, [kid('a', 5), kid('b', 130, 'a')], 1).get('f'))
    ).toEqual(['Strip: a 5', 'odd a: b 130']);
  });

  it('a circle, or a plug in front that is not there, gives nothing', () => {
    const lines = behindLines(
      front,
      [kid('a', 5, 'b'), kid('b', 5, 'a'), kid('c', 5, 'gone')],
      1
    );
    expect(lines.size).toBe(0);
  });
});

const AMS = 'Europe/Amsterdam';
const Q = 900;
/** 06-12 (Sunday) 00:00 in Amsterdam. */
const FIRST = Date.parse('2026-12-05T23:00:00Z') / 1000;

function dev(
  id: string,
  signalId: number,
  parent: string | null = null,
  role: ApplianceDevice['role'] = 'fixed'
): ApplianceDevice {
  return { id, name: id, className: 'socket', signalId, role, parent };
}

/** Seven days; `wOf` = the power of a signal in quarter k of day d. */
function view(
  plugs: readonly ApplianceDevice[],
  wOf: (signal: number, d: number, k: number) => number | null
): UsageView {
  const s = {
    readAggregatesFor: (_l: string, ids: number[], from: number, to: number) =>
      ids.flatMap(signalId => {
        const out: Partial<Aggregate>[] = [];
        for (let ts = from; ts < to; ts += Q) {
          const n = (ts - FIRST) / Q;
          const mean = wOf(signalId, Math.floor(n / 96), n % 96);
          if (mean !== null) out.push({ signalId, ts, n: 15, mean });
        }
        return out;
      }),
    readContextFor: () => [],
  } as unknown as Storage;
  const learned = Array.from({ length: 7 }, (_, d): DayLoad => ({
    date: `2026-12-${String(6 + d).padStart(2, '0')}`,
    wd: '',
    load: Array.from({ length: 96 }, (_x, k) => (k < 24 ? 200 + d : 500)),
    fallbackQuarters: 0,
    badQuarters: 0,
    source: 'quarters',
  }));
  return usageView(s, learned, plugs, AMS);
}

/** The view as it was before: without the new fields. */
const bare = (v: unknown): unknown =>
  JSON.parse(
    JSON.stringify(v, (k, x: unknown) =>
      k === 'behind' || k === 'loose' ? undefined : x
    )
  );

describe('the two lists with plugs behind others (0.6.10)', () => {
  const servers = dev('servers', 1);
  const watt: Record<number, number> = { 1: 100, 2: 6, 3: 0, 4: 30 };
  const flat = (sig: number): number | null => watt[sig] ?? null;

  it('under the one in front: W at night, kWh in the periods', () => {
    const v = view(
      [servers, dev('boiler', 2, 'servers'), dev('lamp', 3, 'servers')],
      flat
    );
    expect(v.basePlugs.map(p => p.name)).toEqual(['servers']);
    expect(say(v.basePlugs[0]!.behind)).toEqual(['servers: boiler 6, lamp 0']);
    expect(say(v.perDay[0]!.plugs![0]!.behind)).toEqual([
      'servers: boiler 6, lamp 0',
    ]);
    expect(say(v.yesterday!.plugs[0]!.behind)).toEqual([
      'servers: boiler 0.144, lamp 0',
    ]);
    expect(say(v.week!.plugs[0]!.behind)).toEqual([
      'servers: boiler 1.008, lamp 0',
    ]);
  });

  it('with prices each has its amount, without one none', () => {
    const day = {
      date: '2026-12-11',
      house: Array<number>(96).fill(400),
      plugs: [{ id: 'f', name: 'f', w: Array<number>(96).fill(100) }],
      behind: [
        { id: 'a', name: 'a', parent: 'f', w: Array<number>(96).fill(50) },
      ],
    };
    const eur = (prices: number[] | null) =>
      usageFrom([{ ...day, prices }]).week!.plugs[0]!.behind![0]!.list[0]!.eur;
    expect(eur(Array<number>(96).fill(0.25))).toBe(0.3);
    expect(eur(null)).toBeNull();
  });

  it('no value at all is not 0 W: it is left out', () => {
    const v = view([servers, dev('new', 9, 'servers')], flat);
    expect(v.basePlugs[0]!.behind).toBeUndefined();
    expect(v.week!.plugs[0]!.behind).toBeUndefined();
  });

  it('“Niet gebruiken” is not named, what sits behind it is', () => {
    const v = view(
      [servers, dev('strip', 4, 'servers', 'off'), dev('boiler', 2, 'strip')],
      flat
    );
    expect(say(v.basePlugs[0]!.behind)).toEqual(['servers: boiler 6']);
  });

  it('the one in front has no reading: no row, but the line that says so', () => {
    const v = view([servers, dev('boiler', 2, 'servers')], sig =>
      sig === 1 ? null : flat(sig)
    );
    expect(v.basePlugs).toEqual([]);
    expect(v.week!.plugs).toEqual([]);
    expect(say(v.perDay[0]!.loose)).toEqual(['odd servers: boiler 6']);
    expect(say(v.week!.loose)).toEqual(['odd servers: boiler 1.008']);
  });

  it('moved behind it halfway the week: the days before do not fit', () => {
    // Until day 3 the heater (4) was on its own: servers did not hold it.
    const v = view([servers, dev('heater', 4, 'servers')], (sig, d) =>
      sig === 1 ? (d < 4 ? 10 : 100) : flat(sig)
    );
    expect(v.perDay.map(d => d.plugs![0]!.behind![0]!.odd === true)).toEqual([
      true,
      true,
      true,
      true,
      false,
      false,
      false,
    ]);
    expect(v.yesterday!.plugs[0]!.behind![0]!.odd).toBeUndefined();
  });

  it('no total, share or rest changes, whatever sits behind what', () => {
    let seed = 7;
    const rnd = (n: number): number => {
      seed = (seed * 1103515245 + 12345) % 2147483648;
      return Math.floor((seed / 2147483648) * n);
    };
    let named = 0;
    for (let round = 0; round < 60; round++) {
      const n = 1 + rnd(7);
      const ids = Array.from({ length: n }, (_, i) => 'p' + i);
      const plugs = ids.map((id, i) =>
        dev(
          id,
          i + 1,
          rnd(2) === 0 ? null : rnd(8) === 0 ? 'gone' : ids[rnd(n)]!,
          rnd(6) === 0 ? 'off' : 'fixed'
        )
      );
      const w = ids.map(() => rnd(120));
      const holes = ids.map(() => rnd(5));
      const wOf = (sig: number, d: number, k: number): number | null =>
        holes[sig - 1] === 0 || (holes[sig - 1] === 1 && (d + k) % 3 === 0)
          ? null
          : w[sig - 1]! + (k % 4);
      const now = view(plugs, wOf);
      if (JSON.stringify(now).includes('"behind"')) named++;
      const counted = plugs.filter(p => p.parent === null);
      expect(bare(now)).toEqual(bare(view(counted, wOf)));
    }
    expect(named).toBeGreaterThan(10);
  });
});
