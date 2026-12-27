import { createHmac, randomBytes } from 'node:crypto';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  HOMEY,
  LAN,
  LAN_TAB,
  Win,
  homeyWindow,
  linked,
  loadWide,
  settle,
  tabAt,
  tabOf,
  firstStop,
  read,
} from './wide-kit';

/**
 * 0.6.7: the wide window from the web app of Homey on the home network
 * (http://<number>:4859/web). That web app keeps the whole login at the
 * address where our page stands too, so the tab may never open there: it
 * opens at the https name of that same Homey, another origin.
 */
const W = loadWide();
const PATH = '/app/some.app/settings/';

beforeEach(() => {
  vi.useFakeTimers({
    toFake: [
      'setTimeout',
      'clearTimeout',
      'setInterval',
      'clearInterval',
      'Date',
    ],
  });
  Win.sent = [];
});
afterEach(() => {
  vi.useRealTimers();
});
async function pass(ms: number, step = 100): Promise<void> {
  for (let t = 0; t < ms; t += step) {
    vi.advanceTimersByTime(Math.min(step, ms - t));
    await settle(3);
  }
}
const code = (p: Promise<unknown>): Promise<string> =>
  p.then(
    () => 'linked',
    (e: Error) => e.message
  );

/** A browser that gets this back for the icon. */
const icon =
  (status = 200, type = 'image/svg+xml') =>
  (): Promise<unknown> =>
    Promise.resolve({ status, headers: { get: () => type } });
const asks = (home: string, get: unknown = icon()): Promise<string | null> => {
  const { frame } = homeyWindow(W, home);
  frame.fetch = get;
  return W.atHome(frame) as Promise<string | null>;
};

describe('HMAC-SHA-256 in plain script', () => {
  const bytes = (b: Buffer): Uint8Array => new Uint8Array(b);
  const mine = (key: Buffer, text: Buffer): string =>
    Buffer.from(W.hmac(bytes(key), bytes(text))).toString('hex');

  // RFC 4231, test cases 1, 2, 3, 4, 6 and 7 (5 is about cutting it short).
  it.each([
    [
      Buffer.alloc(20, 0x0b),
      Buffer.from('Hi There'),
      'b0344c61d8db38535ca8afceaf0bf12b881dc200c9833da726e9376c2e32cff7',
    ],
    [
      Buffer.from('Jefe'),
      Buffer.from('what do ya want for nothing?'),
      '5bdcc146bf60754e6a042426089575c75a003f089d2739839dec58b964ec3843',
    ],
    [
      Buffer.alloc(20, 0xaa),
      Buffer.alloc(50, 0xdd),
      '773ea91e36800e46854db8ebd09181a72959098b3ef8c122d9635514ced565fe',
    ],
    [
      Buffer.from(Array.from({ length: 25 }, (_x, i) => i + 1)),
      Buffer.alloc(50, 0xcd),
      '82558a389a443c0ea4cc819899f2083a85f0faa3e578f8077a2e3ff46729665b',
    ],
    [
      Buffer.alloc(131, 0xaa),
      Buffer.from('Test Using Larger Than Block-Size Key - Hash Key First'),
      '60e431591ee0b67f0d8a26aacbf5b77f8e0bc6213728c5140546040f0ee37f54',
    ],
    [
      Buffer.alloc(131, 0xaa),
      Buffer.from(
        'This is a test using a larger than block-size key and a larger than block-size data. The key needs to be hashed before being used by the HMAC algorithm.'
      ),
      '9b09ffa71b942fcb27635fbcd5b0e944bfdc63644f0713938a7f51535c3a35e2',
    ],
  ])('the published examples (%#)', (key, text, want) => {
    expect(mine(key, text)).toBe(want);
  });

  it('is what Node makes of it, whatever the length', () => {
    const wrong: string[] = [];
    const same = (key: Buffer, text: Buffer): void => {
      const want = createHmac('sha256', key).update(text).digest('hex');
      if (mine(key, text) !== want) wrong.push(`${key.length} ${text.length}`);
    };
    // Every length around the edges of a block, then 3000 by chance.
    for (let n = 0; n <= 200; n++) same(randomBytes(n), randomBytes(200 - n));
    for (let i = 0; i < 3000; i++) {
      const [a, b, c] = randomBytes(3);
      same(randomBytes(a! % 140), randomBytes(b! + (c! % 4) * 256));
    }
    expect(wrong).toEqual([]);
  });
});

describe('where the tab opens', () => {
  it.each([
    [
      'http://192.168.1.20:4859',
      'https://192-168-1-20.homey.homeylocal.com:4860',
    ],
    ['http://10.0.0.5', 'https://10-0-0-5.homey.homeylocal.com'],
    ['http://172.16.0.9:4859', 'https://172-16-0-9.homey.homeylocal.com:4860'],
    ['http://172.31.255.1', 'https://172-31-255-1.homey.homeylocal.com'],
  ])('from %s: at the https name of that same Homey', async (home, tab) => {
    expect(await asks(home)).toBe('yes');
    const h = homeyWindow(W, home);
    h.host.open();
    // The first stop is at the address of the web app, for one thing only:
    // to empty the copy of its login that the browser gave to this tab.
    const url = h.homey.urls[0]!;
    expect(url.startsWith(`${home}${PATH}#wide=`)).toBe(true);
    const stop = firstStop(url);
    expect(stop.did).toEqual(['clear', 'stop', 'replace']);
    expect(stop.went).toBe(url.replace(home, tab));
  });

  // Seen in Edge and Firefox: the next stop then took that site for Homey.
  it('opened there by another website: the number does not go on', () => {
    const url = `${LAN}${PATH}#wide=${'A'.repeat(22)}&l=nl`;
    for (const referrer of [
      'http://evil.test/',
      '',
      'http://192.168.1.20:4859.evil.test/',
      'http://192.168.1.200:4859/',
      'http://192.168.1.20:8080/',
      `${HOMEY}/`,
    ]) {
      const stop = firstStop(url, { referrer });
      expect(stop.went, referrer).toBe(`${LAN_TAB}${PATH}`);
      expect(stop.did).toContain('clear');
    }
    expect(firstStop(url, { referrer: `${LAN}/` }).went).toContain('#wide=A');
  });

  it('the first stop is no stop for any other page', () => {
    for (const href of [
      `${LAN}${PATH}`, // the page in the web app, or opened by hand
      `${LAN}${PATH}#help-plan`,
      `${LAN_TAB}${PATH}#wide=x`, // the tab itself
      'https://192.168.1.20:4859/app/a/settings/#wide=x',
      'http://192.168.1.20:8080/app/a/settings/#wide=x',
      'http://homey.local:4859/app/a/settings/#wide=x',
      `${HOMEY}/app/a/settings/#wide=x`,
    ])
      expect(firstStop(href), href).toEqual({ went: null, did: [] });
    // Nor in a frame: the web app itself keeps its login.
    expect(firstStop(`${LAN}${PATH}#wide=x`, { framed: true })).toEqual({
      went: null,
      did: [],
    });
  });

  it('comes before every other script of the page', () => {
    const html = read('settings/index.html');
    const first = html.indexOf('<script');
    expect(html.slice(first, first + 900)).toContain('sessionStorage.clear()');
    expect(first).toBeLessThan(html.indexOf('/homey.js'));
  });

  it.each([
    'http://172.15.0.9:4859', // just outside the numbers for at home
    'http://172.32.0.9:4859',
    'http://192.169.1.20:4859',
    'http://8.8.8.8:4859',
    'http://127.0.0.1:4859',
    'http://169.254.3.4:4859',
    'http://localhost:4859',
    'http://homey.local:4859',
    'http://10.0.0.5.example.com',
    'http://[fd00::5]:4859',
    'http://10.0.0.5:8080', // a port without a known https port
    'http://10.0.0.5:4860',
    'https://10.0.0.5:4860',
    LAN_TAB, // the web app itself over https: the tab would share its login
    'https://10-0-0-5.homey.homeylocal.com',
  ])('from %s: nowhere, and no look around either', async home => {
    const get = vi.fn(icon());
    expect(await asks(home, get)).toBe('address');
    expect(get).not.toHaveBeenCalled();
    const h = homeyWindow(W, home);
    h.host.open();
    expect(h.homey.urls).toEqual([]);
    expect(h.refused).toEqual(['no address']);
    expect(h.hostStates).toEqual([]);
  });

  it.each([
    ['another website', 'http://evil.example/'],
    ['another port of this number', 'http://10.0.0.5:8080/'],
    ['the same value over https', 'https://10.0.0.5:4859/'],
    ['nobody says', ''],
  ])('around the page: %s: nothing at all', async (_n, referrer) => {
    const h = homeyWindow(W, LAN);
    const get = vi.fn(icon());
    h.frame.fetch = get;
    h.frame.document.referrer = referrer;
    expect(await W.atHome(h.frame)).toBeNull();
    expect(W.canOpen(h.frame)).toBe(false);
    expect(get).not.toHaveBeenCalled();
    const { frame, homey } = h;
    const host = W.host({
      win: frame,
      Homey: homey,
      about: () => ({}),
      state: () => undefined,
    });
    host.open();
    expect(homey.urls).toEqual([]);
  });

  it('not on a phone, not in the phone app, not without random numbers', async () => {
    const none = async (change: (f: Win) => void): Promise<void> => {
      const { frame } = homeyWindow(W, LAN);
      frame.fetch = icon();
      expect(await W.atHome(frame)).toBe('yes');
      change(frame);
      expect(await W.atHome(frame)).toBeNull();
    };
    await none(f => (f.screen = { width: 390, height: 844 }));
    await none(f => (f.location.href += '?webview=1'));
    await none(f => (f.crypto = {} as Crypto));
    await none(f => (f.parentWin = f)); // in a tab of its own
    expect(await W.atHome({})).toBeNull(); // the tests of the page
  });

  it('my.homey.app is as it was: at once, at the address of the page', async () => {
    const h = homeyWindow(W);
    const get = vi.fn(icon());
    h.frame.fetch = get;
    expect(W.canOpen(h.frame)).toBe(true);
    expect(await W.atHome(h.frame)).toBeNull();
    expect(get).not.toHaveBeenCalled();
    h.host.open();
    expect(new URL(h.homey.urls[0]!).origin).toBe(
      new URL(h.frame.location.href).origin
    );
    // There a browser without crypto.subtle gets no button, as before.
    h.frame.crypto = homeyWindow(W, LAN).frame.crypto;
    expect(W.canOpen(h.frame)).toBe(false);
  });
});

describe('the look at the https name', () => {
  it('asks for the icon of the app there, without login', async () => {
    const get = vi.fn((_url: string, _how: Record<string, unknown>) =>
      icon()()
    );
    expect(await asks(LAN, get)).toBe('yes');
    expect(get).toHaveBeenCalledTimes(1);
    const [url, how] = get.mock.calls[0]!;
    expect(url).toBe(`${LAN_TAB}/app/some.app/assets/icon.svg`);
    expect(how).toMatchObject({
      credentials: 'omit',
      cache: 'no-store',
      redirect: 'error',
      referrerPolicy: 'no-referrer',
    });
  });

  it.each([
    ['not there', icon(404)],
    ['something else', icon(200, 'text/html; charset=utf-8')],
    ['no type', () => Promise.resolve({ status: 200, headers: new Headers() })],
    ['the router stops it', () => Promise.reject(new TypeError('failed'))],
    ['an old browser', undefined],
  ])('%s: no button', async (_n, get) => {
    const { frame } = homeyWindow(W, LAN);
    frame.fetch = get;
    expect(await W.atHome(frame)).toBe('reach');
  });

  it('no answer: no button after three seconds, and it stops asking', async () => {
    let signal: AbortSignal | undefined;
    const { frame } = homeyWindow(W, LAN);
    (frame as unknown as Record<string, unknown>).AbortController =
      AbortController;
    frame.fetch = (_u: string, how: { signal: AbortSignal }) => {
      signal = how.signal;
      return new Promise(() => undefined);
    };
    let got: string | null = 'waits';
    void W.atHome(frame).then((x: string | null) => (got = x));
    await pass(2900);
    expect(got).toBe('waits');
    expect(signal?.aborted).toBe(false);
    await pass(200);
    expect(got).toBe('reach');
    expect(signal?.aborted).toBe(true);
  });
});

describe('whom the tab believes', () => {
  const NAME = 'https://192-168-1-20.homey.homeylocal.com';
  const opened = async (
    own: string,
    referrer: string,
    look?: (shell: Win) => void
  ): Promise<string> => {
    const shell = new Win('shell', 'http://x.test/', 'http://x.test');
    look?.(shell);
    const t = tabAt(W, `${own}${PATH}#wide=${'A'.repeat(22)}`, shell, referrer);
    const got = code(t.connect());
    await pass(10500, 500);
    expect(t.tab.opener).toBeNull();
    return got;
  };

  // Believed: it asks the frames there, and nobody knows this number.
  it.each([
    [`${NAME}:4860`, 'http://192.168.1.20:4859/'],
    [NAME, 'http://192.168.1.20/web/homeys/1'],
    [`${NAME}:4860`, `${HOMEY}/`],
    ['https://some.cloud.example', `${HOMEY}/`],
  ])('%s, opened from %s: goes on', async (own, referrer) => {
    expect(await opened(own, referrer)).toBe('no_answer');
  });

  it.each([
    [`${NAME}:4860`, `${NAME}:4860/web/`], // its own origin
    [HOMEY, `${HOMEY}/`], // that rule goes before every other
    [`${NAME}:4860`, 'http://192.168.1.21:4859/'], // another number
    // Another service at that number, or the port of the other kind of Homey.
    [`${NAME}:4860`, 'http://192.168.1.20/'],
    [`${NAME}:4860`, 'http://192.168.1.20:8080/'],
    [NAME, 'http://192.168.1.20:4859/'],
    [`${NAME}:4860`, 'https://192.168.1.20:4859/'],
    [`${NAME}:4860`, 'http://evil.example/'],
    [`${NAME}:4860`, 'http://192.168.1.20.evil.example/'],
    [`${NAME}:4860`, ''],
    // This page at another address than the https name of a Homey at home.
    ['http://192.168.1.20:4859', 'http://192.168.1.20:4859/'],
    ['http://192.168.1.20:4859', 'http://192.168.1.20:8080/'],
    ['http://192-168-1-20.homey.homeylocal.com', 'http://192.168.1.20/'],
    [`${NAME}.evil.example`, 'http://192.168.1.20/'],
    ['https://192-168-1-20.homeylocal.com', 'http://192.168.1.20/'],
    ['https://8-8-8-8.homey.homeylocal.com', 'http://8.8.8.8/'],
    ['https://some.cloud.example', 'http://192.168.1.20:4859/'],
  ])('%s, opened from %s: stays empty', async (own, referrer) => {
    expect(await opened(own, referrer)).toBe('wrong_opener');
    expect(Win.sent).toEqual([]);
  });

  it('never a window at its own origin, whatever the referrer says', async () => {
    // Only such a window lets a page look inside it.
    for (const referrer of ['http://192.168.1.20:4859/', `${HOMEY}/`]) {
      const shell = new Win('shell', 'http://x.test/', 'http://x.test');
      const t = tabAt(W, `${NAME}:4860${PATH}#wide=${'A'.repeat(22)}`, shell);
      t.tab.document.referrer = referrer;
      Object.defineProperty(t.tab, 'opener', {
        value: { closed: false, length: 1, document: {} },
        writable: true,
      });
      expect(await code(t.connect())).toBe('wrong_opener');
    }
    expect(Win.sent).toEqual([]);
  });
});

describe('the link from the web app on the home network', () => {
  it('a frame without crypto.subtle links to a tab that has it', async () => {
    const p = await linked(W, LAN);
    expect(p.frame.crypto.subtle).toBeUndefined();
    expect(p.tab.crypto.subtle).toBeDefined();
    expect(p.failed).toBeNull();
    expect(p.hostStates).toEqual(['opening', 'connected']);
    expect(p.tab.location.href).toBe(`${LAN_TAB}${PATH}`);
    expect(p.tab.opener).toBeNull();
    p.homey.settings.a = 1;
    expect(await p.H.get('a')).toBe(1);
    const set = p.H.set('a', 2);
    await pass(200);
    await set;
    expect(p.homey.settings.a).toBe(2);
  });

  it('what the frame says goes to the https name only, also after F5', async () => {
    const p = await linked(W, LAN);
    p.tab.fire('pagehide'); // F5
    await pass(1200);
    const again = tabOf(W, p.tab);
    const got = code(again.connect());
    await pass(1200);
    expect(await got).toBe('linked');
    expect(p.hostStates.at(-1)).toBe('connected');
    const said = Win.sent.filter(s => s.from === 'frame');
    expect(said.map(s => s.data.step)).toContain('here');
    expect(said.map(s => s.data.step)).toContain('again');
    expect(new Set(said.map(s => s.target))).toEqual(new Set([LAN_TAB]));
  });

  it('a page at the address of the web app gets no answer', async () => {
    // Another app stands there too, and even our own page would.
    const h = homeyWindow(W, LAN);
    h.host.open();
    for (const origin of [
      LAN,
      'https://10-0-0-5.homey.homeylocal.com',
      HOMEY,
    ]) {
      const other = new Win('other', `${origin}${PATH}`, origin);
      other.openerWin = h.shell;
      other.opener[1].postMessage(
        { tag: 'hbm-wide-1', step: 'hello', a: 'C'.repeat(22) },
        '*'
      );
    }
    await settle();
    expect(h.refused).toEqual(['origin', 'origin', 'origin']);
    expect(Win.sent.filter(s => s.from === 'frame')).toEqual([]);
  });

  it('a page of another app at the https name does not know the number', async () => {
    const h = homeyWindow(W, LAN);
    h.host.open();
    const other = new Win('other', `${LAN_TAB}/app/other/`, LAN_TAB);
    other.openerWin = h.shell;
    let b = '';
    other.addEventListener('message', e => (b = e.data.b));
    const say = (m: object, ports: unknown[] = []): void =>
      other.opener[1].postMessage({ tag: 'hbm-wide-1', ...m }, '*', ports);
    say({ step: 'hello', a: 'B'.repeat(22) });
    await settle();
    say({ step: 'open', b, p: 'made up' }, [new MessageChannel().port2]);
    await settle();
    expect(h.refused).toEqual(['wrong proof']);
    expect(h.host.linked()).toBe(false);
  });
});
