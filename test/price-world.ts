/**
 * 0.6.9: the world of `quick-world.ts` with Homey Energie as the source of
 * the prices: it gives each day from the moment the test says. 0.7.0: with
 * hours it leaves out, per quarter or per hour. Used by
 * lib/ems/price-guess-shadow.test.ts and price-gap-shadow.test.ts.
 */
import { localDateStart } from '../lib/db/time';
import { localTime } from '../lib/ems/planner';
import { actualRow } from '../lib/ems/price-log';
import type { EnergyPriceSource } from '../lib/ems/shadow';
import { compileFormula, parseEnergyPrices } from '../lib/webapi/homey-energy';
import { quickWorld } from './quick-world';
import { AMS } from './set-world';

export const at = (s: string): number => Date.parse(s);
export const add = (d: string, n: number): string =>
  new Date(at(`${d}T12:00:00Z`) + n * 864e5).toISOString().slice(0, 10);
/** Cheap at night, dear in the evening; `x` more on the peak. */
export const market = (date: string, h: number): number =>
  h < 6 ? 0.05 : h >= 17 && h < 21 ? 0.4 + Number(date.slice(9)) / 100 : 0.2;

/** At 13:00 the day before; the days named here at another moment. */
export const pub =
  (other: Record<string, string> = {}) =>
  (date: string): number =>
    other[date] !== undefined
      ? at(other[date])
      : localDateStart(add(date, -1), AMS)! * 1000 + 13 * 36e5;
export const NEVER = '2100-01-01T00:00:00Z';

const FORMULA = '(0.1081 + [[price]]) * 1.21';
/** Midnight at the start of a local day (ms). */
export const dayMs = (date: string): number =>
  localDateStart(date, AMS)! * 1000;

export function late(
  published: (date: string) => number,
  set: Record<string, unknown> = {},
  o: Parameters<typeof quickWorld>[0] = {},
  price: (date: string, h: number) => number = market
) {
  const w = quickWorld({ soc: 40, houseW: 400, ...o }, set);
  const s = {
    /** Homey Energie does not answer at all. */
    down: false,
    pub: published,
    /** Quarters Homey leaves out of a day. */
    holes: {} as Record<string, (i: number) => boolean>,
    /** 0.7.0: hours Homey has no price for: from, to (ms). */
    gaps: [] as Array<readonly [number, number]>,
    /** 0.7.0: Homey gives its prices per hour. */
    hourly: false,
    asked: 0,
  };
  const day = (date: string) => {
    const len = s.hourly ? 36e5 : 9e5;
    const a = dayMs(date);
    return {
      interval: len / 6e4,
      pricesPerInterval: Array.from(
        { length: (dayMs(add(date, 1)) - a) / len },
        (_, i) => ({
          periodStart: new Date(a + i * len).toISOString(),
          value: price(
            date,
            Number(localTime(a + i * len, AMS).hm.slice(0, 2))
          ),
        })
      ).filter(
        (_x, i) =>
          s.holes[date]?.(i) !== true &&
          !s.gaps.some(([f, t]) => a + i * len >= f && a + i * len < t)
      ),
    };
  };
  const energy = (): EnergyPriceSource => ({
    getDynamicElectricityUserCosts: async () => ({
      mathExpression: `{{ ${FORMULA} }}`,
    }),
    getDynamicElectricityExportedUserCosts: async () => ({
      mathExpression: '{{ [[price]] * 0.5 }}',
    }),
    getDynamicElectricityPrices: async (date: string) => {
      s.asked++;
      if (s.down || w.x.w.now < s.pub(date)) throw new Error('NotFoundError');
      return day(date);
    },
  });
  const wire = (): void => {
    const d = (w.x.service as unknown as { deps: Record<string, unknown> })
      .deps;
    d.energy = energy;
    d.dapPrices = undefined;
  };
  wire();
  /** A plan run at this moment, with fresh data of the battery. */
  const run = async (t: string | number) => {
    w.x.w.now = typeof t === 'number' ? t : at(t);
    await w.x.service.runOnce();
    return w.x.service.status();
  };
  const kept = () =>
    w.x.s
      .readContextFor(['ems:prices'], 0, 4e9, 'actual')
      .map(r => (JSON.parse(r.value!) as { date: string }).date);
  const mode = () => w.x.settings.get('emsMode');
  return {
    ...w,
    s,
    run,
    kept,
    mode,
    /** 0.7.0: the app ran the day before and kept what Homey gave then. */
    keep: (date: string): void => {
      const [from, to] = [dayMs(date), dayMs(add(date, 1))];
      w.x.s.writeContext([
        actualRow(
          parseEnergyPrices(day(date)),
          compileFormula(FORMULA),
          date,
          from,
          to,
          from - 11 * 36e5
        ),
      ]);
    },
    restart: () => {
      w.restart();
      wire();
    },
  };
}
