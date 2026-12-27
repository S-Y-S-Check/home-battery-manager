import {
  activePeriods,
  type ControlWatchRecord,
} from '../diag/control-history';
import { decodePeriod, OWN_COMMAND_MODE } from '../diag/control-periods';
import { MODE_HOMEY } from '../homey/ems-command';
import { pick, type TextLang } from './text-lang';
import { wattText } from './words';

/**
 * 0.7.2 [S]: does the battery regulate itself, or is it on an order that
 * nobody watches (M177, C2)?
 *
 * There is no dead man's switch: a battery keeps its last order when the app is
 * removed. Added again its tile in Homey is empty, and nothing on the page told
 * that it went on charging. But the battery itself says it: within minutes after
 * it was added the app reads its control settings by name (`control-watch.ts`),
 * and an order of Homey stands there as `PowerControlPeriod1` in mode 6. But
 * not the order the app gives most, 0 W: that is written as a schedule that is
 * on with not one period in it (`encodeSlot`; measured on a S2400, 22-12-2026).
 *
 * Only a look. The tile is not filled in with what is read here: the steering
 * reads it, and an empty tile makes Live begin with an order whatever happens
 * (`tileMode`). An answer that was read wrong would leave out that first order.
 *
 * Pure: no Homey, no clock, no I/O.
 */
export type BatteryOn =
  /** It regulates itself. */
  | { on: 'self' }
  /** A fixed order: + charges, - supplies, 0 does nothing (W). */
  | { on: 'fixed'; watts: number }
  /** Added just now, and it has not said yet. */
  | { on: 'unknown' };

/** The two values of its tile, as Homey has them. */
export interface TileNow {
  mode: unknown;
  watts: unknown;
}

const FIXED = (watts: number): BatteryOn => ({ on: 'fixed', watts });
/** A period with nothing in it; a battery that has no such field: no. */
const blank = (period: unknown): boolean =>
  period === null || (typeof period === 'string' && period.trim() === '');
/** "0", 0 and no are the same switch; a battery that does not say it: null. */
const isOff = (value: unknown): boolean | null =>
  value === undefined || value === null
    ? null
    : ['0', 'false'].includes(String(value));

/**
 * `record`: the last answer of the battery. `addedMs`: when it was added to
 * Homey; null: before the app kept that. An answer of before it was added says
 * nothing: that can be the battery of an earlier time.
 */
export function batteryOn(
  tile: TileNow,
  record: ControlWatchRecord | null,
  addedMs: number | null
): BatteryOn {
  if (typeof tile.mode === 'string' && tile.mode !== '') {
    if (tile.mode !== MODE_HOMEY) return { on: 'self' };
    const w = Number(tile.watts);
    return FIXED(Number.isFinite(w) ? w : 0);
  }
  const said = Date.parse(record?.lastAnswerAt ?? '');
  if (!(said > (addedMs ?? 0)) || !record?.lastFields) {
    return { on: 'unknown' };
  }
  const fields = record.lastFields;
  // Its own control is off, as after a power cut: it does nothing at all.
  if (isOff(fields.EnergyManagement) === true) return FIXED(0);
  const first = fields.PowerControlPeriod1;
  const own = decodePeriod(first);
  if (own === null && !blank(first)) return { on: 'unknown' };
  if (own?.enabled && own.mode === OWN_COMMAND_MODE) {
    return FIXED(-own.forcedW || 0);
  }
  // By a schedule, and there is nothing in it: held at 0 W.
  const held =
    isOff(fields.ScheduledModeEnabled) === false &&
    activePeriods(fields).every(([, period]) => blank(period));
  return held ? FIXED(0) : { on: 'self' };
}

/** One message: it does something, and nobody watches it. */
export function orderAloneText(watts: number, lang: TextLang): string {
  const w = wattText(Math.abs(watts), lang);
  const todo = pick(
    lang,
    'Kies in Homey bij je accu Zelfconsumptie, dan regelt hij zichzelf.',
    'In Homey choose Self-consumption for your battery, then it runs itself.'
  );
  if (watts > 0) {
    return `${pick(
      lang,
      `Je accu laadt met een vaste opdracht van ${w} en niemand stuurt hem. Hij gaat dus door tot hij vol is.`,
      `Your battery is charging at a fixed ${w} and nobody is steering it. So it goes on until it is full.`
    )} ${todo}`;
  }
  if (watts < 0) {
    return `${pick(
      lang,
      `Je accu levert met een vaste opdracht van ${w} en niemand stuurt hem. Hij gaat dus door tot hij leeg is.`,
      `Your battery is supplying at a fixed ${w} and nobody is steering it. So it goes on until it is empty.`
    )} ${todo}`;
  }
  return `${pick(
    lang,
    'Je accu staat vast op 0 W en niemand stuurt hem. Hij doet dus niets voor je huis.',
    'Your battery is fixed at 0 W and nobody is steering it. So it does nothing for your house.'
  )} ${todo}`;
}
