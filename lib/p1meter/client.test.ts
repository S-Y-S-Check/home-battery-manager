import { describe, expect, it, vi } from 'vitest';
import sample from '../../test/fixtures/p1meter-smeter.json';
import {
  fetchP1Json,
  isUnreachable,
  normalizeP1Host,
  normalizeP1Port,
  P1_MAX_BODY_CHARS,
  P1_REQUEST_TIMEOUT_MS,
  p1Url,
  probeP1Meter,
  sameHost,
  type P1Fetch,
  type P1FetchResponse,
} from './client';

const ADDRESS = { host: '192.168.1.20', port: 80 };

function respond(body: string, ok = true, status = 200): P1Fetch {
  return vi.fn(async (): Promise<P1FetchResponse> => ({
    ok,
    status,
    text: async () => body,
  }));
}

// A fetch that only settles when its signal aborts, like a meter that never
// answers.
const hanging: P1Fetch = (_url, init) =>
  new Promise((_resolve, reject) => {
    init.signal.addEventListener('abort', () =>
      reject(new Error('This operation was aborted'))
    );
  });

describe('normalizeP1Host', () => {
  it('accepts IPv4 addresses and host names as typed', () => {
    expect(normalizeP1Host('192.168.1.20')).toBe('192.168.1.20');
    expect(normalizeP1Host('  192.168.1.20 ')).toBe('192.168.1.20');
    expect(normalizeP1Host('p1-meter.local')).toBe('p1-meter.local');
  });

  it('accepts a pasted web address', () => {
    expect(normalizeP1Host('http://192.168.1.20/')).toBe('192.168.1.20');
    expect(normalizeP1Host('HTTPS://meter.local')).toBe('meter.local');
  });

  it('accepts IPv6, with or without brackets', () => {
    expect(normalizeP1Host('fd00::1')).toBe('fd00::1');
    expect(normalizeP1Host('[FD00::1]')).toBe('fd00::1');
  });

  it('refuses anything that could change the URL', () => {
    for (const input of [
      '',
      '   ',
      '192.168.1.20:80',
      '192.168.1.20/admin',
      'user@192.168.1.20',
      'evil.example/?x=',
      'a b',
      '-bad.local',
      'x'.repeat(300),
      null,
      42,
      undefined,
    ]) {
      expect(normalizeP1Host(input)).toBeNull();
    }
  });
});

describe('normalizeP1Port', () => {
  it('accepts whole numbers from 1 to 65535', () => {
    expect(normalizeP1Port(80)).toBe(80);
    expect(normalizeP1Port('8080')).toBe(8080);
    expect(normalizeP1Port(65535)).toBe(65535);
  });

  it('refuses everything else', () => {
    for (const input of [0, -1, 65536, 80.5, '80a', '', null, NaN]) {
      expect(normalizeP1Port(input)).toBeNull();
    }
  });
});

describe('p1Url', () => {
  it('builds the address of the web page', () => {
    expect(p1Url('192.168.1.20', 80)).toBe('http://192.168.1.20:80/');
    expect(p1Url('fd00::1', 8080)).toBe('http://[fd00::1]:8080/');
  });
});

describe('sameHost', () => {
  it('ignores case and spaces', () => {
    expect(sameHost('Meter.Local ', 'meter.local')).toBe(true);
    expect(sameHost('192.168.1.20', '192.168.1.21')).toBe(false);
    expect(sameHost(undefined, '192.168.1.20')).toBe(false);
  });
});

describe('fetchP1Json', () => {
  it('returns the parsed answer', async () => {
    const fetchFn = respond(JSON.stringify(sample));
    const outcome = await fetchP1Json(fetchFn, ADDRESS);
    expect(outcome).toEqual({ ok: true, body: sample });
    expect(fetchFn).toHaveBeenCalledWith(
      'http://192.168.1.20:80/',
      expect.objectContaining({ signal: expect.any(AbortSignal) })
    );
  });

  it('never sends a request to an address that could change the URL', async () => {
    const fetchFn = respond(JSON.stringify(sample));
    for (const address of [
      { host: 'evil.example/steal?x=', port: 80 },
      { host: 'user@192.168.1.20', port: 80 },
      { host: '192.168.1.20', port: 0 },
    ]) {
      expect(await fetchP1Json(fetchFn, address)).toEqual({
        ok: false,
        reason: 'bad_address',
      });
    }
    expect(fetchFn).not.toHaveBeenCalled();
    expect(isUnreachable('bad_address')).toBe(true);
  });

  it('reports a network error without its text', async () => {
    const fetchFn: P1Fetch = async () => {
      throw new Error('connect ECONNREFUSED 192.168.1.20:80');
    };
    expect(await fetchP1Json(fetchFn, ADDRESS)).toEqual({
      ok: false,
      reason: 'network',
    });
  });

  it('gives up after the time limit', async () => {
    vi.useFakeTimers();
    const pending = fetchP1Json(hanging, ADDRESS);
    await vi.advanceTimersByTimeAsync(P1_REQUEST_TIMEOUT_MS);
    expect(await pending).toEqual({ ok: false, reason: 'timeout' });
  });

  it('also limits a body that stalls', async () => {
    vi.useFakeTimers();
    const fetchFn: P1Fetch = async (_url, init) => ({
      ok: true,
      status: 200,
      text: () =>
        new Promise((_resolve, reject) => {
          init.signal.addEventListener('abort', () =>
            reject(new Error('aborted'))
          );
        }),
    });
    const pending = fetchP1Json(fetchFn, ADDRESS, { timeoutMs: 1000 });
    await vi.advanceTimersByTimeAsync(1000);
    expect(await pending).toEqual({ ok: false, reason: 'timeout' });
  });

  it('reports an HTTP error, a big page and text that is not JSON', async () => {
    expect(await fetchP1Json(respond('', false, 404), ADDRESS)).toEqual({
      ok: false,
      reason: 'http',
    });
    expect(
      await fetchP1Json(respond('x'.repeat(P1_MAX_BODY_CHARS + 1)), ADDRESS)
    ).toEqual({ ok: false, reason: 'too_large' });
    expect(await fetchP1Json(respond('<html>login</html>'), ADDRESS)).toEqual({
      ok: false,
      reason: 'not_json',
    });
  });

  describe('a streamed answer (as Node fetch gives it)', () => {
    const KB = new Uint8Array(1024).fill(0x20);

    // Where a stream that "never ends" ends after all, so a read that does
    // not stop fails the test instead of looping on microtasks forever.
    const ENDLESS_READS = 10_000;

    // A body that hands out the given chunks, then ends, or (when `chunks`
    // is null) 1 kB chunks as long as it is read. text() must not be used
    // when there is a body: it reads everything into memory first.
    function streamed(chunks: Uint8Array[] | null, contentLength?: string) {
      let index = 0;
      const reads = vi.fn(async () => {
        if (chunks === null) {
          index += 1;
          return index > ENDLESS_READS
            ? { done: true }
            : { done: false, value: KB };
        }
        const value = chunks[index++];
        return value === undefined ? { done: true } : { done: false, value };
      });
      const reader = { read: reads, cancel: vi.fn(async () => undefined) };
      const body = {
        getReader: vi.fn(() => reader),
        cancel: vi.fn(async () => undefined),
      };
      const text = vi.fn(async (): Promise<string> => {
        throw new Error('the whole body was read into memory');
      });
      const fetchFn: P1Fetch = async () => ({
        ok: true,
        status: 200,
        headers: {
          get: (name: string) =>
            name.toLowerCase() === 'content-length'
              ? (contentLength ?? null)
              : null,
        },
        body,
        text,
      });
      return { fetchFn, reads, reader, body, text };
    }

    it('reads a small answer chunk by chunk, a character split over two chunks', async () => {
      const bytes = Buffer.from(JSON.stringify({ ...sample, note: 'één' }));
      const cut = bytes.indexOf(0xc3) + 1; // inside the two bytes of 'é'
      const { fetchFn, text } = streamed([
        bytes.subarray(0, cut),
        bytes.subarray(cut),
      ]);
      expect(await fetchP1Json(fetchFn, ADDRESS)).toEqual({
        ok: true,
        body: { ...sample, note: 'één' },
      });
      expect(text).not.toHaveBeenCalled();
    });

    it('drops a byte order mark at the start, as text() does', async () => {
      const json = JSON.stringify(sample);
      const page = Buffer.concat([
        Buffer.from([0xef, 0xbb, 0xbf]),
        Buffer.from(json),
      ]);
      // What the read replaces: Node's own text() drops the mark.
      expect(await new Response(page).text()).toBe(json);
      // Whole, and with the mark split over two chunks.
      for (const chunks of [[page], [page.subarray(0, 2), page.subarray(2)]]) {
        const { fetchFn } = streamed(chunks);
        expect(await fetchP1Json(fetchFn, ADDRESS)).toEqual({
          ok: true,
          body: sample,
        });
      }
      expect(
        await fetchP1Json(async () => new Response(page), ADDRESS)
      ).toEqual({ ok: true, body: sample });
    });

    it('stops reading a big page as soon as it passes the limit', async () => {
      const { fetchFn, reads, reader, text } = streamed(
        Array.from({ length: 80 }, () => KB)
      );
      expect(await fetchP1Json(fetchFn, ADDRESS)).toEqual({
        ok: false,
        reason: 'too_large',
      });
      // 64 chunks fit exactly; the 65th passes the limit and is the last.
      expect(reads).toHaveBeenCalledTimes(P1_MAX_BODY_CHARS / 1024 + 1);
      expect(reader.cancel).toHaveBeenCalledTimes(1);
      expect(text).not.toHaveBeenCalled();
    });

    it('stops an endless stream at the limit, long before the time limit', async () => {
      const { fetchFn, reads, reader } = streamed(null);
      expect(await fetchP1Json(fetchFn, ADDRESS)).toEqual({
        ok: false,
        reason: 'too_large',
      });
      expect(reads).toHaveBeenCalledTimes(P1_MAX_BODY_CHARS / 1024 + 1);
      expect(reader.cancel).toHaveBeenCalledTimes(1);
    });

    it('accepts a page of exactly the limit', async () => {
      const page = Buffer.from(
        `"${'x'.repeat(P1_MAX_BODY_CHARS - 2)}"`,
        'utf8'
      );
      const { fetchFn } = streamed([page]);
      expect(await fetchP1Json(fetchFn, ADDRESS)).toEqual({
        ok: true,
        body: 'x'.repeat(P1_MAX_BODY_CHARS - 2),
      });
    });

    it('does not read a page that announces it is too big', async () => {
      const { fetchFn, body, text } = streamed(null, '31457280');
      expect(await fetchP1Json(fetchFn, ADDRESS)).toEqual({
        ok: false,
        reason: 'too_large',
      });
      expect(body.getReader).not.toHaveBeenCalled();
      expect(body.cancel).toHaveBeenCalledTimes(1);
      expect(text).not.toHaveBeenCalled();
    });

    it('reads on when the announced size is small or not a number', async () => {
      for (const length of ['120', 'abc', '']) {
        const { fetchFn } = streamed(
          [Buffer.from(JSON.stringify(sample))],
          length
        );
        expect(await fetchP1Json(fetchFn, ADDRESS)).toEqual({
          ok: true,
          body: sample,
        });
      }
    });

    it('still gives up after the time limit when the stream stalls', async () => {
      vi.useFakeTimers();
      const fetchFn: P1Fetch = async (_url, init) => ({
        ok: true,
        status: 200,
        body: {
          getReader: () => ({
            read: () =>
              new Promise((_resolve, reject) => {
                init.signal.addEventListener('abort', () =>
                  reject(new Error('aborted'))
                );
              }),
            cancel: async () => undefined,
          }),
          cancel: async () => undefined,
        },
        text: async () => '',
      });
      const pending = fetchP1Json(fetchFn, ADDRESS, { timeoutMs: 1000 });
      await vi.advanceTimersByTimeAsync(1000);
      expect(await pending).toEqual({ ok: false, reason: 'timeout' });
    });

    it('works with the Response and stream objects of Node itself', async () => {
      const ok = await fetchP1Json(
        async () => new Response(JSON.stringify(sample)),
        ADDRESS
      );
      expect(ok).toEqual({ ok: true, body: sample });

      // A stream of 4 kB chunks that would go on for 4 MB. It ends there
      // (and not never) on purpose: a stream fed this way never yields to
      // the timers, so a read without a limit would loop until memory runs
      // out instead of failing this test.
      let pulls = 0;
      const big: P1Fetch = async () => {
        const stream = new ReadableStream<Uint8Array>({
          pull(controller) {
            pulls += 1;
            if (pulls > 1000) controller.close();
            else controller.enqueue(new Uint8Array(4096));
          },
        });
        return new Response(stream);
      };
      expect(await fetchP1Json(big, ADDRESS)).toEqual({
        ok: false,
        reason: 'too_large',
      });
      // 64 kB is 16 chunks; a few more may be asked for ahead of the read.
      expect(pulls).toBeLessThan(40);
    });
  });

  it('clears its timer and releases the connection', async () => {
    const timers = {
      setTimeout: vi.fn(() => 'handle'),
      clearTimeout: vi.fn(),
    };
    let signal: AbortSignal | null = null;
    const fetchFn: P1Fetch = async (_url, init) => {
      signal = init.signal;
      return { ok: false, status: 500, text: async () => '' };
    };
    await fetchP1Json(fetchFn, ADDRESS, { timers });
    expect(timers.clearTimeout).toHaveBeenCalledWith('handle');
    expect((signal as AbortSignal | null)?.aborted).toBe(true);
  });
});

describe('isUnreachable', () => {
  it('separates "nothing answered" from "a wrong answer"', () => {
    expect(isUnreachable('timeout')).toBe(true);
    expect(isUnreachable('network')).toBe(true);
    expect(isUnreachable('http')).toBe(false);
    expect(isUnreachable('not_json')).toBe(false);
  });
});

describe('probeP1Meter', () => {
  it('finds the meter and its serial', async () => {
    const outcome = await probeP1Meter(
      respond(JSON.stringify(sample)),
      ADDRESS
    );
    expect(outcome.ok).toBe(true);
    if (outcome.ok) expect(outcome.frame.serial).toBe('TEST-SN-0001');
  });

  it('says "not a meter" for another web page or JSON without the power', async () => {
    for (const body of ['<html></html>', '{"Storage_list":[]}', '[]']) {
      expect(await probeP1Meter(respond(body), ADDRESS)).toEqual({
        ok: false,
        reason: 'not_a_meter',
      });
    }
    expect(await probeP1Meter(respond('', false, 401), ADDRESS)).toEqual({
      ok: false,
      reason: 'not_a_meter',
    });
  });

  it('says "unreachable" when nothing answers', async () => {
    const fetchFn: P1Fetch = async () => {
      throw new TypeError('fetch failed');
    };
    expect(await probeP1Meter(fetchFn, ADDRESS)).toEqual({
      ok: false,
      reason: 'unreachable',
    });
  });
});
