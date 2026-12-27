import http from 'node:http';
import type { AddressInfo } from 'node:net';
import type { PlugAddress } from '../../lib/plug-direct/address';
import { sendToPlug, type PlugSend } from '../../lib/plug-direct/http';
import type { PlugDirectReading } from '../../lib/plug-direct/reading';

/**
 * 0.6.7: a stand-in for a Smart Socket on the home network, on 127.0.0.1.
 * It answers as a real SPlug-EC01 did on 22-12-2026 ("http" mode, port 80):
 * text/html, the switch as text, a second energy counter, a voltage that
 * keeps moving, and the number of a command back as a number. With
 * `like = 'document'` it answers as the manufacturer's document says, which
 * differs in all of these. Also measured: in its "tcp" mode the port is
 * closed, unknown addresses give a 404 with "This URI does not exist", and
 * too many headers are refused. Not measured: switching off.
 */

export const PLUG_SERIAL = 'TESTPLUG01';

/** Everything beyond this the plug calls too long (512 bytes is a common limit). */
const MAX_HEADER_BYTES = 512;

export interface PlugFaults {
  /** 404 on the documented addresses: a firmware without them. */
  noInterface?: boolean;
  /** Another status on every request, for example 500. */
  status?: number;
  /** A redirect to here. */
  redirect?: string;
  /** Before every answer. */
  delayMs?: number;
  /** An answer of this many bytes. */
  hugeBytes?: number;
  /** The answer to a read, instead of the plug's own. */
  data?: unknown;
  /** The switch command: what happens to it. */
  post?: {
    /** false = the relay does not move. */
    applies?: boolean;
    /** The relay moves this long after the answer. */
    appliesAfterMs?: number;
    result?: string;
    /** The number in the reply, instead of the one that was sent. */
    number?: unknown;
    /** No answer at all (the relay follows `applies`). */
    silent?: boolean;
    /** The plug says nothing any more after the command. */
    thenDead?: boolean;
  };
}

export interface PlugRequestSeen {
  method: string;
  url: string;
  headers: string[];
  body: string;
}

export class PlugSimulator {
  like: 'real' | 'document' = 'real';
  on = true;
  power = 1200;
  voltage = 244.5;
  /** The real voltage moves this much all the time; 0 = its meter hangs. */
  wobble = 0.1;
  current = 5.5;
  /** electricity_usage: 0 on the real plug; what it counts is not known. */
  usage = 0;
  /** total_electricity_usage, in kWh; undefined = not in the answer. */
  total: number | undefined = 23.437;
  serial = PLUG_SERIAL;
  type = 'SPlug-EC01';
  faults: PlugFaults = {};
  /** Set: a command with a number in here is confirmed, but does nothing. */
  usedNumbers: Set<number> | null = null;
  requests: PlugRequestSeen[] = [];
  /** The most requests that were open at the same time. */
  mostAtOnce = 0;

  private open = 0;
  private dead = false;
  private server: http.Server | null = null;
  port = 0;

  static async start(): Promise<PlugSimulator> {
    const sim = new PlugSimulator();
    await sim.setMode('http');
    return sim;
  }

  /** "tcp" as measured: nothing listens, so a connection is refused. */
  async setMode(mode: 'tcp' | 'http'): Promise<void> {
    if (mode === 'tcp') return this.close();
    if (this.server !== null) return;
    this.dead = false;
    const server = http.createServer((req, res) => {
      void this.handle(req, res);
    });
    await new Promise<void>((resolve, reject) => {
      server.once('error', reject);
      server.listen(this.port, '127.0.0.1', () => resolve());
    });
    this.port = (server.address() as AddressInfo).port;
    this.server = server;
  }

  async close(): Promise<void> {
    const server = this.server;
    this.server = null;
    if (server === null) return;
    server.closeAllConnections();
    await new Promise<void>(resolve => server.close(() => resolve()));
  }

  get switches(): PlugRequestSeen[] {
    return this.requests.filter(r => r.method === 'POST');
  }

  get reads(): PlugRequestSeen[] {
    return this.requests.filter(r => r.method === 'GET');
  }

  private async handle(
    req: http.IncomingMessage,
    res: http.ServerResponse
  ): Promise<void> {
    this.open += 1;
    this.mostAtOnce = Math.max(this.mostAtOnce, this.open);
    res.on('close', () => (this.open -= 1));
    let body = '';
    for await (const chunk of req) body += String(chunk);
    const seen = {
      method: req.method ?? '',
      url: req.url ?? '',
      headers: req.rawHeaders.filter((_h, i) => i % 2 === 0),
      body,
    };
    this.requests.push(seen);
    if (this.dead) return;
    const { faults } = this;
    if (faults.delayMs) await new Promise(r => setTimeout(r, faults.delayMs));

    if (req.rawHeaders.join(': ').length > MAX_HEADER_BYTES) {
      return this.plain(res, 431, 'Header fields are too long');
    }
    if (faults.redirect !== undefined) {
      res.writeHead(302, { Location: faults.redirect });
      res.end();
      return;
    }
    if (faults.status !== undefined) {
      return this.plain(res, faults.status, 'Server has encountered an error');
    }
    if (faults.hugeBytes !== undefined) {
      return this.json(res, { filler: 'x'.repeat(faults.hugeBytes) });
    }
    const known = faults.noInterface !== true;
    if (known && seen.method === 'GET' && seen.url === '/aecc/splug/data') {
      return this.json(res, 'data' in faults ? faults.data : this.answer());
    }
    if (known && seen.method === 'POST' && seen.url === '/aecc/splug/post') {
      return this.command(res, body);
    }
    this.plain(res, 404, 'This URI does not exist');
  }

  /** The answer to a read. */
  answer(): unknown {
    const moved = this.voltage + (this.reads.length % 3) * this.wobble;
    const real = this.like === 'real';
    return {
      device: {
        sn: this.serial,
        type: this.type,
        status: {
          switch: real ? String(this.on) : this.on,
          voltage: Math.round(moved * 10) / 10,
          current: this.on ? this.current : 0,
          power: this.on ? this.power : 0,
          electricity_usage: this.usage,
          ...(real ? { total_electricity_usage: this.total } : {}),
        },
      },
    };
  }

  private command(res: http.ServerResponse, body: string): void {
    const post = this.faults.post ?? {};
    const sent = JSON.parse(body) as {
      serial_number: number[];
      switch: boolean[];
    };
    const wanted = sent.switch[0] === true;
    const known = this.usedNumbers?.has(sent.serial_number[0]!) === true;
    this.usedNumbers?.add(sent.serial_number[0]!);
    if (post.applies !== false && !known) {
      if (post.appliesAfterMs === undefined) this.on = wanted;
      else setTimeout(() => (this.on = wanted), post.appliesAfterMs);
    }
    if (post.thenDead) this.dead = true;
    if (post.silent) return;
    const [number] = sent.serial_number;
    const echoed = this.like === 'real' ? number : String(number);
    this.json(res, {
      serial_number: 'number' in post ? post.number : echoed,
      result: post.result ?? 'succeed',
    });
  }

  private json(res: http.ServerResponse, body: unknown): void {
    res.writeHead(200, {
      'Content-Type': this.like === 'real' ? 'text/html' : 'application/json',
    });
    res.end(JSON.stringify(body));
  }

  private plain(res: http.ServerResponse, status: number, text: string): void {
    res.writeHead(status, { 'Content-Type': 'text/html' });
    res.end(text);
  }
}

/** One reading as the app has it, for the tests without a plug. */
export function plugReading(
  more: Partial<PlugDirectReading> = {}
): PlugDirectReading {
  return {
    snHashes: ['hash'],
    type: 'SPlug-EC01',
    on: true,
    powerW: 35,
    voltageV: 230,
    currentA: 0.2,
    energyKwh: 1,
    measured: { voltage: 230, current: 0.2, power: 35, usage: 0, total: 1 },
    ...more,
  };
}

/**
 * The app's own sender, with the home network replaced: a request for one of
 * these addresses goes to that stand-in, and one for any other address gets
 * no answer. So the real rule "only home addresses" stays on in the tests.
 */
export function homeNetwork(
  plugs: Record<string, PlugSimulator>,
  seen: PlugAddress[] = []
): PlugSend {
  return (address, request) => {
    seen.push(address);
    const sim = plugs[address.host];
    return sim === undefined
      ? Promise.resolve({ ok: false, reason: 'network' })
      : sendToPlug({ host: '127.0.0.1', port: sim.port }, request);
  };
}
