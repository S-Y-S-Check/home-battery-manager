// What a Smart Socket says about itself at GET /aecc/splug/data. The
// manufacturer's document of 22-12-2026 gives this example:
//
//   {"device":{"sn":"…","type":"SPlug-RC01","status":{"switch":true,
//    "voltage":220.1,"current":5.5,"power":1200.0,"electricity_usage":0.34}}}
//
// A real plug (SPlug-EC01) answered this on 22-12-2026, as text/html:
//
//   {"device":{"sn":"…","type":"SPlug-EC01","status":{"switch":"true",
//    "voltage":244.7,"current":0,"power":0,"electricity_usage":0,
//    "total_electricity_usage":23.437}}}
//
// voltage in V, current in A, power in W, total_electricity_usage in kWh.
// What `electricity_usage` counts is not known: it was 0 while the total was
// 23.4. So it is never shown, also not when a plug gives nothing else.
// The serial number never leaves this module: only a short hash of it does.

import { flag, hashPlugSerial, PLUG_POWER_LIMIT_W } from '../protocol/plugs';

/** More than any mains voltage in a house; beyond it is garbage. */
const VOLTAGE_LIMIT_V = 300;
/** A 16 A plug, with room for a short peak. */
const CURRENT_LIMIT_A = 25;
const ENERGY_LIMIT_KWH = 1_000_000;

export interface PlugDirectReading {
  /** device.sn as `serialHashes` gives it: the first one is stored. */
  snHashes: readonly [string, ...string[]];
  /** device.type, only letters, digits and dashes; '' when it has none. */
  type: string;
  /** null = the answer does not say: unknown, never a guess. */
  on: boolean | null;
  powerW: number | null;
  voltageV: number | null;
  currentA: number | null;
  /** The total of the plug itself; null when it gives none. */
  energyKwh: number | null;
  measured: PlugMeasured;
}

/** What it measured exactly as sent: only to see that it stands still. */
export interface PlugMeasured {
  voltage: number | null;
  current: number | null;
  power: number | null;
  usage: number | null;
  total: number | null;
}

export type PlugParse =
  | { ok: true; reading: PlugDirectReading }
  // Which part of the document's answer is not there, for one log line.
  | { ok: false; missing: 'json' | 'device' | 'sn' | 'status' };

function asRecord(value: unknown): Record<string, unknown> | null {
  return typeof value === 'object' && value !== null && !Array.isArray(value)
    ? (value as Record<string, unknown>)
    : null;
}

/**
 * A number, or a text that is nothing but a number ("12.5"): the real plug
 * also sends its switch as text (0.6.9). Anything else is unknown.
 */
function asSent(value: unknown): number | null {
  const num =
    typeof value === 'string' && /^\s*-?\d+(\.\d+)?\s*$/.test(value)
      ? Number(value)
      : value;
  return typeof num === 'number' && Number.isFinite(num) ? num : null;
}

/** true/false, "true"/"false" (the real plug) or 1/0; else unknown. */
function switchState(value: unknown): boolean | null {
  return flag(typeof value === 'string' ? value.trim().toLowerCase() : value);
}

function within(
  value: unknown,
  min: number,
  max: number,
  decimals: number
): number | null {
  const num = asSent(value);
  if (num === null || num < min || num > max) return null;
  const factor = 10 ** decimals;
  // + 0: a small negative value must not become "-0".
  return Math.round(num * factor) / factor + 0;
}

/**
 * The hashes a serial can be stored under. The battery, the plug itself and
 * the plug's mDNS record each send it; whether all three use the same case
 * was not measured, so capitals do not count.
 */
export function serialHashes(serial: string): readonly string[] {
  const clean = serial.trim();
  return clean === ''
    ? []
    : [
        ...new Set(
          [clean, clean.toUpperCase(), clean.toLowerCase()].map(hashPlugSerial)
        ),
      ];
}

/** The model the document describes, such as SPlug-RC01. */
export function isPlugModel(type: string): boolean {
  return /^splug/i.test(type);
}

export function parsePlugData(text: string): PlugParse {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return { ok: false, missing: 'json' };
  }
  const device = asRecord(asRecord(body)?.device);
  if (device === null) return { ok: false, missing: 'device' };
  const [first, ...others] =
    typeof device.sn === 'string' ? serialHashes(device.sn) : [];
  if (first === undefined) return { ok: false, missing: 'sn' };
  const status = asRecord(device.status);
  if (status === null) return { ok: false, missing: 'status' };

  const type = typeof device.type === 'string' ? device.type.trim() : '';
  return {
    ok: true,
    reading: {
      snHashes: [first, ...others],
      type: /^[A-Za-z0-9-]{1,24}$/.test(type) ? type : '',
      on: switchState(status.switch),
      powerW: within(status.power, -PLUG_POWER_LIMIT_W, PLUG_POWER_LIMIT_W, 1),
      voltageV: within(status.voltage, 0, VOLTAGE_LIMIT_V, 1),
      currentA: within(status.current, -CURRENT_LIMIT_A, CURRENT_LIMIT_A, 3),
      energyKwh: within(status.total_electricity_usage, 0, ENERGY_LIMIT_KWH, 3),
      measured: {
        voltage: asSent(status.voltage),
        current: asSent(status.current),
        power: asSent(status.power),
        usage: asSent(status.electricity_usage),
        total: asSent(status.total_electricity_usage),
      },
    },
  };
}
