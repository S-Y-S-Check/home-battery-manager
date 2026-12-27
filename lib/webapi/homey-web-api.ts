import { httpClient } from '../http-client';
import { describeError } from '../logger';
import { withTimeLimit } from '../time-limit';

/**
 * Read-only client for the Homey Web API, to read other devices (P1 meter,
 * smart plugs, sensors) and Insights. Needs the `homey:manager:api`
 * permission (owner, 30-11-2026).
 *
 * How it talks to Homey, from Athom's own sources:
 *  - SDK (`ManagerApi`): `getOwnerApiToken()` starts an API session on
 *    behalf of the owner, `getLocalUrl()` gives the local address; both
 *    require `homey:manager:api`.
 *  - Athom's `homey-api` package (v3.21.3, `HomeyAPIV3`): requests go to
 *    `<localUrl>/api/manager/<manager><path>` with `Authorization: Bearer
 *    <token>` and an `X-Homey-ID` header.
 *  - Paths from its local API specification: devices `GET /device`,
 *    `GET /device/:id`; zones `GET /zone`; insights `GET /log`,
 *    `GET /log/:uri/:id/entry`.
 *
 * The permission lets an app change all of Homey. This client cannot: it
 * has no method parameter, sends GET only, and refuses any path outside
 * the read-only list below. A test holds it to that. (0.2.9–0.3.1 had one
 * exception, running two Power by the Hour data cards; Homey refused it to
 * the app on every route. Removed in 0.3.2: the app reads only.)
 *
 * The token is a credential: kept in memory only, never logged, never in
 * settings, files or the database.
 */

export interface FetchResponseLike {
  status: number;
  ok: boolean;
  json(): Promise<unknown>;
}

export interface FetchInitLike {
  method: 'GET';
  headers: Record<string, string>;
  signal?: AbortSignal;
}

export type FetchLike = (
  url: string,
  init: FetchInitLike
) => Promise<FetchResponseLike>;

export interface HomeyWebApiDeps {
  getLocalUrl: () => Promise<string>;
  getOwnerApiToken: () => Promise<string>;
  getHomeyId: () => Promise<string | null>;
  /** Stand-in for the app's own client (`http-client.ts`) in the tests. */
  fetch?: FetchLike;
  timeoutMs?: number;
}

/**
 * One request, from the connection up to the last byte of the answer; and
 * (0.6.9) each question to Homey for the address, the token and its id.
 */
export const DEFAULT_TIMEOUT_MS = 10_000;

/**
 * 0.6.9: after a network failure the address and the token are asked again,
 * at most once in this time: with Homey away, every device of the minute
 * fails, and each question for a token starts a session at Homey.
 */
const ASK_AGAIN_MS = 30_000;

// Read-only endpoints this app may call. Anything else is refused before
// a request is made. Homey's own dynamic electricity prices (Homey
// Energie, scope homey.energy.readonly; 0.3.0), paths from the local API
// specification in Athom's homey-api 3.21.2.
const ALLOWED_PATHS: readonly RegExp[] = [
  /^\/api\/manager\/devices\/device\/?$/,
  /^\/api\/manager\/devices\/device\/[0-9A-Za-z-]{1,64}\/?$/,
  /^\/api\/manager\/zones\/zone\/?$/,
  /^\/api\/manager\/insights\/log\/?$/,
  /^\/api\/manager\/insights\/log\/[A-Za-z0-9:._-]{1,200}\/[A-Za-z0-9:._-]{1,200}\/entry$/,
  /^\/api\/manager\/energy\/price\/electricity\/(type|dynamic|dynamic\/zone|dynamic\/user-costs|dynamic\/exported-user-costs)$/,
  /^\/api\/manager\/energy\/currency$/,
];

export function isAllowedPath(pathname: string): boolean {
  return ALLOWED_PATHS.some(pattern => pattern.test(pathname));
}

const REASON_MAX = 160;

/**
 * Homey's own reason for a refused request (0.2.12): its error answer is
 * JSON with `error` and `error_description` (Athom's homey-api reads the
 * same two fields). Cut short; the token is blanked should it appear.
 */
export async function homeyReason(
  response: FetchResponseLike,
  token: string | null
): Promise<string> {
  let body: unknown;
  try {
    body = await response.json();
  } catch {
    return '';
  }
  if (typeof body !== 'object' || body === null) return '';
  const b = body as Record<string, unknown>;
  const parts = [b.error, b.error_description, b.message].filter(
    (x, i, all): x is string =>
      typeof x === 'string' && x.trim() !== '' && all.indexOf(x) === i
  );
  let text = parts.join(': ').replace(/\s+/g, ' ').trim();
  if (token) text = text.split(token).join('***');
  return text.length > REASON_MAX ? `${text.slice(0, REASON_MAX)}…` : text;
}

/**
 * An SDK error in one line (0.2.13): its code, status and message, each
 * once (describeError alone would give only the code).
 */
export function sdkErrorText(error: unknown): string {
  const e = (typeof error === 'object' && error !== null ? error : {}) as {
    code?: unknown;
    statusCode?: unknown;
    message?: unknown;
  };
  const parts = [e.code, e.statusCode, e.message ?? String(error)]
    .filter(
      x => (typeof x === 'string' && x.trim() !== '') || typeof x === 'number'
    )
    .map(x => String(x).replace(/\s+/g, ' ').trim());
  const unique = parts.filter((x, i) => parts.indexOf(x) === i);
  return unique.length > 0 ? unique.join(': ') : describeError(error);
}

function withReason(message: string, reason: string): string {
  return reason ? `${message} (${reason})` : message;
}

export class WebApiError extends Error {
  readonly status: number | null;
  constructor(message: string, status: number | null) {
    super(message);
    this.name = 'WebApiError';
    this.status = status;
  }
}

/**
 * 0.7.1: Homey's answer that it has no such device for this app: it was
 * removed (404), or the user does not let the app see it (403 "Device Not
 * Allowed", since Homey 13.7.1). Any other error is about Homey itself, or
 * the way to it, and says nothing about the device.
 */
export const isDeviceGone = (error: unknown): boolean =>
  error instanceof WebApiError &&
  (error.status === 404 || error.status === 403);

/**
 * 0.7.2: of these the one the user does not share with this app; it is still
 * there. Only of a question about one device (`device-sight.ts`).
 */
export const isDeviceHidden = (error: unknown): boolean =>
  error instanceof WebApiError && error.status === 403;

/**
 * 0.7.2: Homey's "there is none of that": a 404, or its 500 "NotFound" (as for
 * prices that are not published yet).
 */
export const isNotThere = (error: unknown): boolean =>
  error instanceof WebApiError &&
  (error.status === 404 || /\bNot ?Found\b/i.test(error.message));

export class HomeyWebApi {
  private readonly deps: HomeyWebApiDeps;
  private token: Promise<string> | null = null;
  private baseUrl: Promise<string> | null = null;
  private homeyId: Promise<string | null> | null = null;
  private forgotAtMs: number | null = null;

  constructor(deps: HomeyWebApiDeps) {
    this.deps = deps;
  }

  private limited<T>(what: string, call: () => Promise<T>): Promise<T> {
    return withTimeLimit(call, this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS, what);
  }

  // 0.6.9: Homey can move to another address or drop the session. Until
  // 0.6.8 both were kept until the app started again.
  private forget(): void {
    const now = Date.now();
    if (
      this.forgotAtMs !== null &&
      Math.abs(now - this.forgotAtMs) < ASK_AGAIN_MS
    ) {
      return;
    }
    this.forgotAtMs = now;
    this.token = null;
    this.baseUrl = null;
    this.homeyId = null;
  }

  /** Base URL as Homey gives it; for the Data page (no token in it). */
  async localUrl(): Promise<string> {
    if (!this.baseUrl) {
      const asked = this.limited('address of Homey', () =>
        this.deps.getLocalUrl()
      ).then(url => url.replace(/\/+$/, ''));
      this.baseUrl = asked;
      asked.catch(() => {
        if (this.baseUrl === asked) this.baseUrl = null;
      });
    }
    return this.baseUrl;
  }

  private ownerToken(): Promise<string> {
    if (!this.token) {
      const asked = this.limited('token of Homey', () =>
        this.deps.getOwnerApiToken()
      );
      this.token = asked;
      asked.catch(() => {
        if (this.token === asked) this.token = null;
      });
    }
    return this.token;
  }

  /** The token in use, only to blank it out of error texts. */
  private async knownToken(): Promise<string | null> {
    return this.token ? this.token.catch(() => null) : null;
  }

  private id(): Promise<string | null> {
    if (!this.homeyId) {
      this.homeyId = this.limited('id of Homey', () =>
        this.deps.getHomeyId()
      ).catch(() => null);
    }
    return this.homeyId;
  }

  /**
   * GET a read-only path, e.g. `/api/manager/devices/device`. `query` is
   * added URL-encoded. Retries once with a fresh token on 401.
   */
  async get(
    pathname: string,
    query: Record<string, string> = {}
  ): Promise<unknown> {
    if (!isAllowedPath(pathname)) {
      throw new WebApiError(`path not allowed: ${pathname}`, null);
    }
    const search = new URLSearchParams(query).toString();
    const url = `${await this.localUrl()}${pathname}${search ? `?${search}` : ''}`;
    const read = async (response: FetchResponseLike): Promise<unknown> => {
      if (response.ok) return response.json();
      throw new WebApiError(
        withReason(
          `GET ${pathname}: HTTP ${response.status}`,
          await homeyReason(response, await this.knownToken())
        ),
        response.status
      );
    };
    const first = await this.request(url, async response =>
      response.status === 401 ? null : { body: await read(response) }
    );
    if (first !== null) return first.body;
    this.token = null;
    return this.request(url, read);
  }

  /**
   * One GET, and `read` on its answer, both within the time limit (0.6.3:
   * before, the answer itself could take minutes).
   */
  private async request<T>(
    url: string,
    read: (response: FetchResponseLike) => Promise<T>
  ): Promise<T> {
    const fetchImpl: FetchLike = this.deps.fetch ?? httpClient.fetch;
    const token = await this.ownerToken();
    const headers: Record<string, string> = {
      Authorization: `Bearer ${token}`,
    };
    const homeyId = await this.id();
    if (homeyId) headers['X-Homey-ID'] = homeyId;
    const controller = new AbortController();
    const timer = setTimeout(
      () => controller.abort(),
      this.deps.timeoutMs ?? DEFAULT_TIMEOUT_MS
    );
    try {
      const response = await fetchImpl(url, {
        method: 'GET',
        headers,
        signal: controller.signal,
      });
      return await read(response);
    } catch (error) {
      // An HTTP status, or an answer that is not JSON: as it is.
      if (error instanceof WebApiError || error instanceof SyntaxError) {
        throw error;
      }
      // Never pass the request on: its headers hold the token. And should
      // the error text quote it, blank it out.
      this.forget();
      const text = token
        ? describeError(error).split(token).join('***')
        : describeError(error);
      throw new WebApiError(`request failed: ${text}`, null);
    } finally {
      clearTimeout(timer);
      // Closes the connection of an answer that was not read (a 401). A
      // no-op after a full read.
      controller.abort();
    }
  }

  getDevices(): Promise<unknown> {
    return this.get('/api/manager/devices/device');
  }

  getDevice(id: string): Promise<unknown> {
    return this.get(`/api/manager/devices/device/${id}`);
  }

  /** 0.7.1: the same, null when Homey has no such device for this app. */
  async findDevice(id: string): Promise<unknown> {
    try {
      return await this.getDevice(id);
    } catch (error) {
      if (isDeviceGone(error)) return null;
      throw error;
    }
  }

  getZones(): Promise<unknown> {
    return this.get('/api/manager/zones/zone');
  }

  getInsightLogs(): Promise<unknown> {
    return this.get('/api/manager/insights/log');
  }

  getInsightEntries(
    uri: string,
    id: string,
    resolution: string
  ): Promise<unknown> {
    // Path parameters go in as they are, like Athom's client does (an
    // Insights uri reads "homey:device:<id>"); the allow-list above only
    // admits letters, digits and ":._-" in them.
    return this.get(`/api/manager/insights/log/${uri}/${id}/entry`, {
      resolution,
    });
  }

  // Homey Energie (0.3.0): read only.

  /** Homey's dynamic prices of one local date, `YYYY-MM-DD`. */
  getDynamicElectricityPrices(date: string): Promise<unknown> {
    if (!/^\d{4}-\d{2}-\d{2}$/.test(date)) {
      return Promise.reject(new WebApiError(`bad date: ${date}`, null));
    }
    return this.get('/api/manager/energy/price/electricity/dynamic', { date });
  }

  getDynamicElectricityUserCosts(): Promise<unknown> {
    return this.get('/api/manager/energy/price/electricity/dynamic/user-costs');
  }

  /**
   * The feed-in formula (✅ answers on the owner's HSS, probe 0.3.0:
   * `{{[[importPrice]] + 0}}`). Path from the open-source app PELS; not in
   * Athom's docs.
   */
  getDynamicElectricityExportedUserCosts(): Promise<unknown> {
    return this.get(
      '/api/manager/energy/price/electricity/dynamic/exported-user-costs'
    );
  }

  /** 0.7.2: the money of this Homey; "EUR" as a text (seen 06-12-2026). */
  getCurrency(): Promise<unknown> {
    return this.get('/api/manager/energy/currency');
  }
}
