import { modelById, unitsFor } from '../ems/battery-models';

/**
 * 0.7.2: what the drawing of the battery needs to know (settings/tower.js):
 * which model stands there, and how many modules under its head. Never a
 * guess: without a model, with another brand, or with a capacity that is no
 * whole stack of its modules nothing is known, and the page draws a plain
 * cabinet without a number. Pure.
 */
export interface BatteryShape {
  /** The id of the model, as SHAPES in settings/tower.js has it. */
  model: string | null;
  /** How the maker writes it ("U6000 AC Pro"). */
  name: string | null;
  units: number | null;
}

/** One closed cabinet with the inverter in it: nothing stacks on it. */
const CLOSED: ReadonlySet<string> = new Set(['U8000AC']);

export function batteryShape(i: {
  /** As the app knows it (`modelOf`), or null. */
  model: unknown;
  /** The capacity the user gave (kWh); null = never. */
  capKwh: number | null;
}): BatteryShape {
  const model = modelById(i.model);
  const units =
    model === null
      ? null
      : CLOSED.has(model.id)
        ? 1 // whatever the capacity says
        : unitsFor(model, i.capKwh ?? 0);
  return model === null || units === null
    ? { model: null, name: null, units: null }
    : { model: model.id, name: model.name, units };
}
