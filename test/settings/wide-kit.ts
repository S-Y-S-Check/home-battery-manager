import { readFileSync } from 'node:fs';
import path from 'node:path';
import vm from 'node:vm';

/**
 * 0.6.4: a small stand-in for windows, to test settings/wide.js: who sends,
 * from which address, to which window. As in a browser a window sees
 * another one as a handle (one and the same each time), and a message has
 * the handle of its sender and the origin of its address. Messages arrive
 * a moment later and as a copy. The clock is that of vi.useFakeTimers.
 */

const root = path.join(__dirname, '../..');
export const read = (f: string): string =>
  readFileSync(path.join(root, f), 'utf8');

/* eslint-disable @typescript-eslint/no-explicit-any */
export const loadWide = (): any => {
  vm.runInThisContext(read('settings/wide.js'));
  return (globalThis as any).HbmWide;
};

export interface Sent {
  from: string;
  to: string;
  /** The address it is meant for ('*': any). */
  target: string;
  data: any;
}

export const HOMEY = 'https://my.homey.app';
export const BOX = 'https://10-0-0-5.example.test';
const PATH = '/app/some.app/settings/';
export const PAGE = `${BOX}${PATH}`;
/** 0.6.7: the web app of Homey on the home network, and the https name. */
export const LAN = 'http://10.0.0.5:4859';
export const LAN_TAB = 'https://10-0-0-5.homey.homeylocal.com:4860';

type Listener = (e: any) => void;

export class Win {
  frames: Win[] = [];
  parentWin: Win;
  openerWin: Win | null = null;
  closed = false;
  name = 'a name';
  private on: Record<string, Listener[]> = {};
  private handles = new Map<Win, any>();
  private docOn: Record<string, Listener[]> = {};
  document: any;
  location: any;
  history: any;
  screen = { width: 1920, height: 1080 };
  navigator = { language: 'nl-NL' };
  reloaded = 0;
  /** The far end of every channel a window made; the last is the frame's. */
  static ports: MessagePort[] = [];
  /** Everything posted between windows, of all windows together. */
  static sent: Sent[] = [];

  constructor(
    readonly label: string,
    href: string,
    readonly origin: string,
    referrer = ''
  ) {
    this.parentWin = this;
    this.document = {
      referrer,
      hidden: false,
      addEventListener: (t: string, f: Listener) =>
        (this.docOn[t] ??= []).push(f),
    };
    this.go(href);
    this.history = {
      state: null,
      replaceState: (state: unknown, _t: string, url?: string) => {
        this.history.state = state;
        if (url !== undefined) this.go(new URL(url, this.location.href).href);
      },
    };
  }
  private go(href: string): void {
    const u = new URL(href);
    this.location = {
      href,
      hash: u.hash,
      pathname: u.pathname,
      search: u.search,
      origin: u.origin,
      reload: () => this.reloaded++,
    };
  }

  // What the script of this window finds under these names.
  get parent(): any {
    return this.handle(this.parentWin);
  }
  get top(): any {
    const up = (w: Win): Win => (w.parentWin === w ? w : up(w.parentWin));
    return this.handle(up(this));
  }
  get opener(): any {
    return this.openerWin && this.handle(this.openerWin);
  }
  /** As in a browser: null cuts the tie for good, also after F5. */
  set opener(v: null) {
    this.openerWin = v;
  }
  crypto: Crypto = globalThis.crypto;
  fetch: any = undefined;
  MessageChannel = class extends globalThis.MessageChannel {
    constructor() {
      super();
      Win.ports.push(this.port2);
    }
  };
  TextEncoder = TextEncoder;
  Homey: any = undefined;
  setTimeout = (f: () => void, ms: number): any => setTimeout(f, ms);
  clearTimeout = (id: any): void => clearTimeout(id);
  setInterval = (f: () => void, ms: number): any => setInterval(f, ms);
  clearInterval = (id: any): void => clearInterval(id);
  addEventListener(type: string, f: Listener): void {
    (this.on[type] ??= []).push(f);
  }
  removeEventListener(type: string, f: Listener): void {
    this.on[type] = (this.on[type] ?? []).filter(x => x !== f);
  }

  fire(type: string, e: any = {}): void {
    [...(this.on[type] ?? [])].forEach(f => f(e));
  }
  show(visible: boolean): void {
    this.document.hidden = !visible;
    (this.docOn.visibilitychange ?? []).forEach(f => f({}));
  }
  addFrame(w: Win): Win {
    w.parentWin = this;
    this.frames.push(w);
    return w;
  }
  close(): void {
    this.fire('pagehide');
    this.closed = true;
    this.frames.forEach(f => (f.closed = true));
  }

  /** How this window sees another one. */
  handle(w: Win): any {
    if (w === this) return this;
    let h = this.handles.get(w);
    if (!h) {
      const post = (data: unknown, to: string, ports: any[] = []): void =>
        this.post(w, data, to, ports);
      const see = (x: Win): any => this.handle(x);
      h = new Proxy(
        {},
        {
          get: (_t, k) => {
            if (k === 'postMessage') return post;
            if (k === 'closed') return w.closed;
            if (k === 'length') return w.frames.length;
            if (typeof k === 'string' && /^\d+$/.test(k))
              return w.frames[Number(k)]
                ? see(w.frames[Number(k)]!)
                : undefined;
            return undefined;
          },
        }
      );
      this.handles.set(w, h);
    }
    return h;
  }
  private post(w: Win, data: unknown, to: string, ports: any[]): void {
    const copy = structuredClone(data);
    Win.sent.push({ from: this.label, to: w.label, target: to, data: copy });
    if (w.closed || (to !== '*' && to !== w.origin)) return;
    setImmediate(() =>
      w.fire('message', {
        data: copy,
        origin: this.origin,
        source: w.handle(this),
        ports,
      })
    );
  }
}

// How much work of crypto is under way: it is done on other threads, so on
// a busy computer it takes longer than a few turns of the event loop.
let sums = 0;
for (const name of ['importKey', 'sign'] as const) {
  const real = crypto.subtle[name].bind(crypto.subtle) as (
    ...a: unknown[]
  ) => Promise<unknown>;
  Object.defineProperty(crypto.subtle, name, {
    configurable: true,
    value: (...a: unknown[]) => {
      sums++;
      return real(...a).finally(() => sums--);
    },
  });
}
/** Lets messages, ports and the work of crypto go on; no clock moves. */
export async function settle(rounds = 30): Promise<void> {
  for (let i = 0; i < rounds; i++) {
    do await new Promise(r => setImmediate(() => setImmediate(r)));
    while (sums > 0);
  }
}

/** The question for all settings of the page (lib/view/page-settings.ts). */
export const ALL = '/page/settings';

export interface Call {
  op: string;
  args: any[];
}

/** The Homey object of the frame: callbacks, answers on order. */
export class FakeHomey {
  calls: Call[] = [];
  urls: string[] = [];
  settings: Record<string, any> = {};
  /** "GET /x" -> the answer, an Error, or a promise of one. */
  answers: Record<string, any> = {};
  noAll = false;
  /** What the web app keeps of all settings, from the first question on. */
  private copy: Record<string, any> | null = null;

  private async give(
    what: string,
    value: any,
    done: (e: unknown, v?: unknown) => void
  ): Promise<void> {
    let v = what in this.answers ? this.answers[what] : value;
    if (typeof v === 'function') v = v();
    v = await v;
    if (v instanceof Error || typeof v === 'symbol')
      done(typeof v === 'symbol' ? v.description : v);
    else done(null, v);
  }
  api(method: string, uri: string, body: unknown, done: any): void {
    this.calls.push({ op: 'api', args: [method, uri, body] });
    if (uri === ALL && this.noAll) return void done(new Error('too much'));
    // The app reads its settings at that moment.
    void this.give(
      `${method} ${uri}`,
      uri === ALL ? structuredClone(this.settings) : { uri },
      done
    );
  }
  get(key: any, done?: any): void {
    const all = typeof key === 'function';
    this.calls.push({ op: 'get', args: [all ? null : key] });
    // 0.6.6: as the web app of Homey does (homey-api, crud getOne of
    // AppSettings): all settings come from a copy that no change refreshes.
    if (all) this.copy ??= structuredClone(this.settings);
    void this.give(
      all ? 'get' : `get ${key}`,
      all ? this.copy : (this.settings[key] ?? null),
      all ? key : done
    );
  }
  set(key: string, value: unknown, done: any): void {
    this.calls.push({ op: 'set', args: [key, value] });
    if (!(`set ${key}` in this.answers)) this.settings[key] = value;
    void this.give(`set ${key}`, null, done);
  }
  unset(key: string, done: any): void {
    this.calls.push({ op: 'unset', args: [key] });
    delete this.settings[key];
    void this.give(`unset ${key}`, null, done);
  }
  openURL(url: string): void {
    this.urls.push(url);
  }
  asked(): string[] {
    return this.calls.map(c =>
      [c.op === 'api' ? '' : c.op, ...c.args.slice(0, c.op === 'api' ? 2 : 1)]
        .map(x => (x === null ? 'all' : String(x)))
        .filter(Boolean)
        .join(' ')
    );
  }
}

export interface Pair {
  shell: Win;
  frame: Win;
  tab: Win;
  homey: FakeHomey;
  host: any;
  hostStates: string[];
  refused: string[];
  tabStates: string[];
  /** The Homey object the tab got, or the code why not. */
  H: any;
  failed: string | null;
  link: () => Promise<void>;
}

/**
 * my.homey.app with the settings in a frame (and other frames around it).
 * With an origin: the web app of Homey at that address, where the page has
 * the same address and, over http, a browser without crypto.subtle.
 */
export function homeyWindow(
  W: any,
  home?: string
): Omit<Pair, 'tab' | 'H' | 'failed' | 'link' | 'tabStates'> {
  const at = home ? `${home}/web/homeys/1` : `${HOMEY}/homeys/1`;
  const shell = new Win('shell', at, home ?? HOMEY);
  const box = home ?? BOX;
  shell.addFrame(new Win('other app', `${box}/app/other/widget/`, 'null'));
  const frame = shell.addFrame(
    // A sandboxed frame: its origin is "null", its address is not.
    new Win('frame', `${box}${PATH}`, 'null', home ? at : `${HOMEY}/`)
  );
  if (home?.startsWith('http:'))
    frame.crypto = {
      getRandomValues: (b: Uint8Array<ArrayBuffer>) =>
        crypto.getRandomValues(b),
    } as Crypto;
  const homey = new FakeHomey();
  const hostStates: string[] = [];
  const refused: string[] = [];
  const host = W.host({
    win: frame,
    Homey: homey,
    about: () => ({ language: 'nl', strings: TEXTS, tab: 'plan' }),
    state: (s: string, why?: string) =>
      hostStates.push(why ? `${s} ${why}` : s),
    log: (t: string) => refused.push(t),
  });
  return { shell, frame, homey, host, hostStates, refused };
}

export const TEXTS = {
  settings: { title: 'Titel', hello: 'Hallo __name__', deep: { x: 'diep' } },
};

/** A tab opened at an address by a window; not linked yet. */
export function tabAt(
  W: any,
  url: string,
  opener: Win | null,
  referrer = `${HOMEY}/`,
  needs?: string[]
): { tab: Win; states: string[]; connect: () => Promise<any> } {
  const tab = new Win('tab', url, new URL(url).origin, referrer);
  tab.openerWin = opener;
  return { tab, ...tabOf(W, tab, needs) };
}
/** `needs`: the texts the page in the tab is drawn with. */
export function tabOf(
  W: any,
  tab: Win,
  needs?: string[]
): { states: string[]; connect: () => Promise<any> } {
  const states: string[] = [];
  const t = W.tab({
    win: tab,
    words: (c: string) => `sentence ${c}`,
    state: (s: string, why?: string) => states.push(why ? `${s} ${why}` : s),
    ...(needs === undefined ? {} : { needs: () => needs }),
  });
  return { states, connect: () => t.connect() };
}

/**
 * 0.6.7: the first script of the page, before every other: what it does with
 * a tab at this address. `went`: where it sends the tab, null when it stays.
 */
export function firstStop(
  href: string,
  o: { framed?: boolean; referrer?: string } = {}
): { went: string | null; did: string[] } {
  const script = /<script>([\s\S]*?)<\/script>/.exec(
    read('settings/index.html')
  )![1]!;
  const u = new URL(href);
  const out: { went: string | null; did: string[] } = { went: null, did: [] };
  const window: any = {
    location: {
      href: u.href,
      origin: u.origin,
      hash: u.hash,
      pathname: u.pathname,
      search: u.search,
      replace: (to: string) => {
        out.did.push('replace');
        out.went = to;
      },
    },
    document: { referrer: o.referrer ?? `${u.origin}/web/` },
    sessionStorage: { clear: () => out.did.push('clear') },
    stop: () => out.did.push('stop'),
  };
  window.parent = o.framed ? {} : window;
  vm.runInNewContext(script, { window });
  return out;
}

/** The whole way: click, new tab, link. */
export async function linked(W: any, home?: string): Promise<Pair> {
  const h = homeyWindow(W, home);
  h.host.open();
  // Another origin gets the address of Homey without the path. From the web
  // app at home the tab has its first stop there and goes on.
  const url = h.homey.urls.at(-1)!;
  const t = tabAt(W, firstStop(url).went ?? url, h.shell, `${home ?? HOMEY}/`);
  const p: Pair = {
    ...h,
    tab: t.tab,
    tabStates: t.states,
    H: null,
    failed: null,
    link: async () => {
      await settle();
    },
  };
  h.frame.show(false);
  t.connect().then(
    H => (p.H = H),
    e => (p.failed = e.message)
  );
  for (let i = 0; i < 20 && !p.H && !p.failed; i++) await settle();
  return p;
}
/* eslint-enable @typescript-eslint/no-explicit-any */
