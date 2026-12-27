// Where the app may look for a Smart Socket: only an IPv4 address of the
// home network, with a port. Pure: no Homey, no network.

import { normalizeP1Port } from '../p1meter/client';

/** The manufacturer's document names no port, so the one of plain http. */
export const PLUG_DEFAULT_PORT = 80;

export interface PlugAddress {
  host: string;
  port: number;
}

const OCTET = '(25[0-5]|2[0-4][0-9]|1[0-9][0-9]|[1-9]?[0-9])';
const IPV4 = new RegExp(`^${OCTET}\\.${OCTET}\\.${OCTET}\\.${OCTET}$`);

/**
 * The address when it is one of the home network (10.x, 172.16 to 172.31,
 * 192.168.x), else null. No names, no IPv6 and nothing on the internet: a
 * switch command must not be able to leave the house. A pasted
 * "http://192.168.1.20/" is accepted as "192.168.1.20".
 */
export function privateIpv4(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  const host = input
    .trim()
    .replace(/^http:\/\//i, '')
    .replace(/\/+$/, '');
  const match = IPV4.exec(host);
  if (match === null) return null;
  const [a, b] = [Number(match[1]), Number(match[2])];
  return a === 10 ||
    (a === 172 && b >= 16 && b <= 31) ||
    (a === 192 && b === 168)
    ? host
    : null;
}

/** A typed or found address, checked; an empty port is the usual 80. */
export function plugAddress(host: unknown, port: unknown): PlugAddress | null {
  const cleanHost = privateIpv4(host);
  const empty =
    port === undefined ||
    port === null ||
    (typeof port === 'string' && port.trim() === '');
  const cleanPort = empty ? PLUG_DEFAULT_PORT : normalizeP1Port(port);
  return cleanHost === null || cleanPort === null
    ? null
    : { host: cleanHost, port: cleanPort };
}

export function sameAddress(
  a: PlugAddress | null,
  b: PlugAddress | null
): boolean {
  return a !== null && b !== null && a.host === b.host && a.port === b.port;
}

/** The place to look after `failed`, all of them in turn; null = no other. */
export function nextPlace(
  places: readonly PlugAddress[],
  failed: PlugAddress
): PlugAddress | null {
  const at = places.findIndex(place => sameAddress(place, failed));
  const rest = [...places.slice(at + 1), ...places.slice(0, at + 1)];
  return rest.find(place => !sameAddress(place, failed)) ?? null;
}

/** An address out of the device's store, or null. */
export function parseStoredAddress(stored: unknown): PlugAddress | null {
  if (typeof stored !== 'object' || stored === null) return null;
  const record = stored as Record<string, unknown>;
  return plugAddress(record.host, record.port);
}
