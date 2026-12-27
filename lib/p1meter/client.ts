// Reads a P1 meter's web page: one GET of http://<host>:<port>/, nothing else.
// The fetch function and the timers come in as arguments (`nodeFetch` in the
// app, a fake in the tests); no extra packages are needed.
// Neither the address nor the answer is ever put in an error or a log line.

import {
  BodyTooLargeError,
  httpClient,
  readBounded,
  release,
  type ByteReader,
} from '../http-client';
import { parseP1Frame, type P1Frame } from './reading';

export const P1_DEFAULT_PORT = 80;
/** The meter answers in 0.2 to 0.5 s; 5 s leaves room for a busy network. */
export const P1_REQUEST_TIMEOUT_MS = 5_000;
/**
 * The meter's answer is under 1 kB; a big page is some other device. It is
 * counted in bytes (at least as strict as characters) and reading stops as
 * soon as it passes this, so a big page or an endless stream never has to
 * fit in memory.
 */
export const P1_MAX_BODY_CHARS = 64 * 1024;

/** The part of a web stream (Node's fetch: `response.body`) used here. */
export interface P1Body {
  getReader(): ByteReader;
  cancel(): Promise<void>;
}

export interface P1FetchResponse {
  ok: boolean;
  status: number;
  // Node's fetch has both. The app's own client (0.6.3) has no `body`: its
  // text() keeps to P1_MAX_BODY_CHARS itself.
  headers?: { get(name: string): string | null } | null;
  body?: P1Body | null;
  text(): Promise<string>;
}

export type P1Fetch = (
  url: string,
  init: { signal: AbortSignal }
) => Promise<P1FetchResponse>;

/** The app's own client on node:http, with this meter's limit (0.6.3). */
export const nodeFetch: P1Fetch = (url, init) =>
  httpClient.fetch(url, { ...init, maxBytes: P1_MAX_BODY_CHARS });

export interface P1Timers {
  setTimeout(handler: () => void, ms: number): unknown;
  clearTimeout(handle: unknown): void;
}

const GLOBAL_TIMERS: P1Timers = {
  setTimeout: (handler, ms) => setTimeout(handler, ms),
  clearTimeout: handle => clearTimeout(handle as ReturnType<typeof setTimeout>),
};

export interface P1Address {
  host: string;
  port: number;
}

// A hostname or an IPv4 address: letters, digits, '-' and '.', nothing that
// could change the URL (no '/', '@', '?', '#', ':' or spaces).
const HOSTNAME =
  /^(?=.{1,253}$)[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?(?:\.[A-Za-z0-9](?:[A-Za-z0-9-]{0,61}[A-Za-z0-9])?)*$/;
const IPV6 = /^[0-9A-Fa-f.]*:[0-9A-Fa-f.]*:[0-9A-Fa-f:.]*$/;

/**
 * The host as typed, made safe for a URL, or null when it is not a host.
 * A pasted "http://192.168.1.20/" is accepted as "192.168.1.20".
 */
export function normalizeP1Host(input: unknown): string | null {
  if (typeof input !== 'string') return null;
  let host = input
    .trim()
    .replace(/^https?:\/\//i, '')
    .replace(/\/+$/, '');
  if (host.startsWith('[') && host.endsWith(']')) host = host.slice(1, -1);
  if (HOSTNAME.test(host)) return host;
  if (host.length <= 45 && IPV6.test(host)) return host.toLowerCase();
  return null;
}

/** A whole port number from 1 to 65535 (number or digits), or null. */
export function normalizeP1Port(input: unknown): number | null {
  const value =
    typeof input === 'string' && /^\s*[0-9]+\s*$/.test(input)
      ? Number(input)
      : input;
  return typeof value === 'number' &&
    Number.isInteger(value) &&
    value >= 1 &&
    value <= 65535
    ? value
    : null;
}

export function p1Url(host: string, port: number): string {
  const bracketed = host.includes(':') ? `[${host}]` : host;
  return `http://${bracketed}:${port}/`;
}

/** Whether two hosts are the same, ignoring case and spaces. */
export function sameHost(a: unknown, b: unknown): boolean {
  return (
    typeof a === 'string' &&
    typeof b === 'string' &&
    a.trim().toLowerCase() === b.trim().toLowerCase()
  );
}

export type P1FetchFailure =
  'bad_address' | 'timeout' | 'network' | 'http' | 'too_large' | 'not_json';

export type P1FetchOutcome =
  { ok: true; body: unknown } | { ok: false; reason: P1FetchFailure };

export interface P1FetchOptions {
  timeoutMs?: number;
  timers?: P1Timers;
}

/** The size the answer announces, or null when it announces none. */
function announcedLength(response: P1FetchResponse): number | null {
  const value = response.headers?.get('content-length');
  if (typeof value !== 'string' || !/^\s*[0-9]+\s*$/.test(value)) return null;
  return Number(value);
}

/** Whether a failure means nothing answered, rather than a wrong answer. */
export function isUnreachable(reason: P1FetchFailure): boolean {
  return (
    reason === 'timeout' || reason === 'network' || reason === 'bad_address'
  );
}

/**
 * One GET with a time limit that covers the body too. Never throws: every
 * failure comes back as a reason without the address or the answer in it.
 * The host is checked again here, because a discovered address comes from
 * the network (an mDNS record) and must not be able to change the URL.
 */
export async function fetchP1Json(
  fetchFn: P1Fetch,
  address: P1Address,
  options: P1FetchOptions = {}
): Promise<P1FetchOutcome> {
  const host = normalizeP1Host(address.host);
  const port = normalizeP1Port(address.port);
  if (host === null || port === null) {
    return { ok: false, reason: 'bad_address' };
  }
  const timers = options.timers ?? GLOBAL_TIMERS;
  const controller = new AbortController();
  const handle = timers.setTimeout(
    () => controller.abort(),
    options.timeoutMs ?? P1_REQUEST_TIMEOUT_MS
  );
  const lost = (): P1FetchOutcome => ({
    ok: false,
    reason: controller.signal.aborted ? 'timeout' : 'network',
  });
  try {
    let response: P1FetchResponse;
    try {
      response = await fetchFn(p1Url(host, port), {
        signal: controller.signal,
      });
    } catch {
      return lost();
    }
    if (!response.ok) return { ok: false, reason: 'http' };

    // A page that says up front it is too big is not read at all.
    const announced = announcedLength(response);
    if (announced !== null && announced > P1_MAX_BODY_CHARS) {
      const body = response.body;
      if (body) release(() => body.cancel());
      return { ok: false, reason: 'too_large' };
    }

    let text: string | null;
    try {
      text = response.body
        ? await readBounded(response.body, P1_MAX_BODY_CHARS)
        : await response.text();
    } catch (error) {
      if (error instanceof BodyTooLargeError) {
        return { ok: false, reason: 'too_large' };
      }
      return lost();
    }
    if (text === null || text.length > P1_MAX_BODY_CHARS) {
      return { ok: false, reason: 'too_large' };
    }
    try {
      return { ok: true, body: JSON.parse(text) as unknown };
    } catch {
      return { ok: false, reason: 'not_json' };
    }
  } finally {
    timers.clearTimeout(handle);
    // Releases an unread body (an error page) instead of leaving the
    // connection to the garbage collector. A no-op after a full read.
    controller.abort();
  }
}

export type P1ProbeOutcome =
  | { ok: true; frame: P1Frame }
  | { ok: false; reason: 'unreachable' | 'not_a_meter' };

/**
 * Whether a P1 meter with this web page answers at the address: the one
 * check pairing and a changed address both rely on.
 */
export async function probeP1Meter(
  fetchFn: P1Fetch,
  address: P1Address,
  options: P1FetchOptions = {}
): Promise<P1ProbeOutcome> {
  const outcome = await fetchP1Json(fetchFn, address, options);
  if (!outcome.ok) {
    return {
      ok: false,
      reason: isUnreachable(outcome.reason) ? 'unreachable' : 'not_a_meter',
    };
  }
  const parsed = parseP1Frame(outcome.body);
  return parsed.ok
    ? { ok: true, frame: parsed.frame }
    : { ok: false, reason: 'not_a_meter' };
}
