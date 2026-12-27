// One request to a Smart Socket over plain http, and its answer.
//
// Not lib/http-client.ts, on purpose. That one follows redirects, sends a
// request once more when a kept connection turns out to be closed, and does
// it again with `fetch` when it fails itself: right for reading, wrong for a
// switch. Here every call is one connection and one request, never repeated.
//
// The plug's small web server refuses many headers ("Header fields are too
// long", seen on 17-12), so only what the document shows is sent.
// Nothing here logs, and no answer or address is ever put in an error.

import http from 'node:http';
import type { PlugAddress } from './address';

/** The document's answer is 0.3 kB; anything big is another device. */
export const PLUG_MAX_BODY_BYTES = 8 * 1024;

export interface PlugRequest {
  method: 'GET' | 'POST';
  path: string;
  /** JSON text, only with POST. */
  body?: string;
  /** From the connection up to the last byte of the answer. */
  timeoutMs: number;
}

export type PlugReply =
  | { ok: true; status: number; text: string }
  | {
      ok: false;
      reason:
        /** Something is there and says no: the port is closed. */
        | 'refused'
        | 'timeout'
        | 'network'
        | 'too_large'
        /** An answer, but not in http. */
        | 'garbled';
    };

export type PlugSend = (
  address: PlugAddress,
  request: PlugRequest
) => Promise<PlugReply>;

function reasonOf(error: unknown): 'refused' | 'garbled' | 'network' {
  const code = (error as { code?: unknown } | null)?.code;
  if (code === 'ECONNREFUSED') return 'refused';
  return typeof code === 'string' && code.startsWith('HPE_')
    ? 'garbled'
    : 'network';
}

/** Never throws; a redirect comes back as the status it is, not followed. */
export const sendToPlug: PlugSend = (address, request) =>
  new Promise<PlugReply>(resolve => {
    const chunks: Buffer[] = [];
    let size = 0;
    let over = false;
    let req: http.ClientRequest | null = null;

    const finish = (reply: PlugReply): void => {
      if (over) return;
      over = true;
      clearTimeout(timer);
      resolve(reply);
      req?.destroy();
    };
    const timer = setTimeout(
      () => finish({ ok: false, reason: 'timeout' }),
      request.timeoutMs
    );

    const headers: http.OutgoingHttpHeaders = {
      'Content-Type': 'application/json',
      Connection: 'close',
    };
    if (request.body !== undefined) {
      headers['Content-Length'] = Buffer.byteLength(request.body);
    }
    try {
      req = http.request({
        host: address.host,
        port: address.port,
        method: request.method,
        path: request.path,
        headers,
        // A connection of its own, closed after the answer.
        agent: false,
      });
    } catch {
      finish({ ok: false, reason: 'network' });
      return;
    }
    // Stays on for good: a connection can fail after its answer.
    req.on('error', error => finish({ ok: false, reason: reasonOf(error) }));
    req.on('response', res => {
      const cut = (): void => finish({ ok: false, reason: 'network' });
      res.on('data', (chunk: Buffer) => {
        size += chunk.length;
        if (size > PLUG_MAX_BODY_BYTES) {
          finish({ ok: false, reason: 'too_large' });
        } else if (!over) {
          chunks.push(chunk);
        }
      });
      res.on('end', () => {
        if (!res.complete) return cut();
        finish({
          ok: true,
          status: res.statusCode ?? 0,
          text: Buffer.concat(chunks).toString('utf8'),
        });
      });
      res.on('error', cut);
      res.on('close', cut);
    });
    req.end(request.body);
  });
