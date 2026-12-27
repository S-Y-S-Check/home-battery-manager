// Reads one Smart Socket, and switches it, over the home network, as the
// manufacturer's document of 22-12-2026 describes and a real plug answered
// that evening (reading.ts). Its content-type is text/html, so that says
// nothing about the answer and is not looked at. Every failure comes back
// as a reason with a meaning of its own; nothing here throws.
//
// The serial number is compared at every read, so another device that got
// the plug's address is never shown and never switched.

import { plugAddress, type PlugAddress } from './address';
import { sendToPlug, type PlugReply, type PlugSend } from './http';
import { parsePlugData, type PlugDirectReading } from './reading';

export const PLUG_READ_PATH = '/aecc/splug/data';
export const PLUG_SWITCH_PATH = '/aecc/splug/post';
export const PLUG_TIMEOUT_MS = 5_000;

export type PlugFailure =
  /** Not an IPv4 address of the home network, or no port. */
  | 'bad_address'
  /** Port closed: so far always the plug's "tcp" mode (measured 22-12). */
  | 'refused'
  | 'no_answer'
  /** 404: this firmware does not know the documented address. */
  | 'not_found'
  /** Any other http status, a redirect included. */
  | 'http'
  /** An answer, but not the one in the document. */
  | 'not_a_plug'
  /** A Smart Socket, but with another serial number. */
  | 'other_plug';

export interface PlugProblem {
  reason: PlugFailure;
  /** The http status when there was one. */
  status: number | null;
  /** For the log: no address, no serial, no part that could be one. */
  detail: string;
}

export type PlugReadOutcome =
  { ok: true; reading: PlugDirectReading } | ({ ok: false } & PlugProblem);

/** What came back on a switch command, before the state is read again. */
export type PlugAnswer =
  | 'succeed'
  | 'fail'
  /** An answer to another command number: not ours. */
  | 'other_number'
  | 'bad_answer'
  | 'no_answer';

/**
 * The words of an error page, for the log ("This URI does not exist"). Only
 * plain words: anything with a digit, a dot or a slash in it is left out, so
 * no address or serial gets through.
 */
export function plainWords(text: string): string {
  return text
    .slice(0, 200)
    .split(/\s+/)
    .filter(word => /^[A-Za-z][a-zA-Z'-]*[.,!]?$/.test(word))
    .join(' ')
    .slice(0, 60);
}

function problem(
  reason: PlugFailure,
  detail: string,
  status: number | null = null
): { ok: false } & PlugProblem {
  return { ok: false, reason, status, detail };
}

function notRead(
  reply: Exclude<PlugReply, { ok: true }>
): { ok: false } & PlugProblem {
  switch (reply.reason) {
    case 'refused':
      return problem('refused', 'connection refused');
    case 'timeout':
      return problem('no_answer', 'no answer in time');
    case 'network':
      return problem('no_answer', 'no connection');
    case 'too_large':
      return problem('not_a_plug', 'answer too large');
    case 'garbled':
      return problem('not_a_plug', 'no http answer');
  }
}

/**
 * One request at a time per plug: its web server is small, and how many
 * connections it can handle is not known. A switch waits for the read that
 * is running, and the next read waits for the switch.
 */
export class PlugClient {
  private chain: Promise<unknown> = Promise.resolve();

  constructor(private readonly send: PlugSend = sendToPlug) {}

  /** Everything in `task` as one turn; other work waits for it. */
  turn<T>(task: () => Promise<T>): Promise<T> {
    const run = this.chain.then(task);
    this.chain = run.catch(() => undefined);
    return run;
  }

  /**
   * One read. `paired` is the stored hash of the plug this must be; null
   * only while adding a plug, when there is nothing to compare with yet.
   */
  read(
    address: PlugAddress,
    paired: string | null,
    timeoutMs = PLUG_TIMEOUT_MS
  ): Promise<PlugReadOutcome> {
    return this.turn(() => this.readNow(address, paired, timeoutMs));
  }

  /** As `read`, for a caller that already has its turn. */
  async readNow(
    address: PlugAddress,
    paired: string | null,
    timeoutMs = PLUG_TIMEOUT_MS
  ): Promise<PlugReadOutcome> {
    // Checked here again: a found address comes from the network (mDNS).
    const target = plugAddress(address.host, address.port);
    if (target === null) return problem('bad_address', 'no home address');
    const reply = await this.send(target, {
      method: 'GET',
      path: PLUG_READ_PATH,
      timeoutMs,
    });
    if (!reply.ok) return notRead(reply);
    if (reply.status !== 200) {
      const words = plainWords(reply.text);
      return problem(
        reply.status === 404 ? 'not_found' : 'http',
        `HTTP ${reply.status}${words === '' ? '' : ` (${words})`}`,
        reply.status
      );
    }
    const parsed = parsePlugData(reply.text);
    if (!parsed.ok) {
      return problem('not_a_plug', `no ${parsed.missing} in the answer`, 200);
    }
    if (paired !== null && !parsed.reading.snHashes.includes(paired)) {
      return problem('other_plug', 'another serial number', 200);
    }
    return { ok: true, reading: parsed.reading };
  }

  /** One switch command, sent once whatever happens. Only for switch.ts. */
  async commandNow(
    address: PlugAddress,
    number: number,
    on: boolean,
    timeoutMs: number
  ): Promise<PlugAnswer> {
    const target = plugAddress(address.host, address.port);
    if (target === null) return 'no_answer';
    const reply = await this.send(target, {
      method: 'POST',
      path: PLUG_SWITCH_PATH,
      body: JSON.stringify({ serial_number: [number], switch: [on] }),
      timeoutMs,
    });
    if (!reply.ok) return 'no_answer';
    if (reply.status !== 200) return 'bad_answer';
    return answerTo(reply.text, number);
  }
}

/**
 * The reply counts only with our own number and "succeed". The document has
 * that number as text, {"serial_number":"1","result":"succeed"}; the real
 * plug sent it as a number (22-12-2026). Both are good.
 */
export function answerTo(text: string, number: number): PlugAnswer {
  let body: unknown;
  try {
    body = JSON.parse(text);
  } catch {
    return 'bad_answer';
  }
  if (typeof body !== 'object' || body === null) return 'bad_answer';
  const { serial_number: echoed, result } = body as Record<string, unknown>;
  if (typeof echoed !== 'string' && typeof echoed !== 'number') {
    return 'bad_answer';
  }
  if (String(echoed) !== String(number)) return 'other_number';
  if (result === 'succeed') return 'succeed';
  return result === 'fail' ? 'fail' : 'bad_answer';
}
