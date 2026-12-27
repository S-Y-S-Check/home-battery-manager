import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import {
  ALL,
  BOX,
  HOMEY,
  PAGE,
  Win,
  homeyWindow,
  linked,
  loadWide,
  read,
  settle,
  tabAt,
  tabOf,
  type Pair,
} from './wide-kit';

/**
 * 0.6.4: settings/wide.js, the link between the page in Homey (a frame that
 * is logged in) and the same page in a wide tab of the browser (that has no
 * access of its own). Who may link, what happens when a side goes away, and
 * that a change is done once or not at all: behind it stands a battery that
 * keeps doing what it was told last.
 */
const W = loadWide();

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

/** Lets time pass in steps, with the messages in between. */
async function pass(ms: number, step = 100): Promise<void> {
  for (let t = 0; t < ms; t += step) {
    vi.advanceTimersByTime(Math.min(step, ms - t));
    await settle(3);
  }
}
const outcome = (p: Promise<unknown>): Promise<unknown> =>
  p.then(
    v => ({ value: v }),
    (e: Error & { code?: string }) => ({ error: e.message, code: e.code })
  );
const number = (url: string): string => /#wide=([\w-]{22})/.exec(url)![1]!;

describe('where the page stands', () => {
  const at = (o: Record<string, unknown>): string => W.role(o);
  it('in Homey, on a phone, or in a tab of its own', () => {
    const top: Record<string, unknown> = { location: { href: PAGE } };
    top.parent = top;
    expect(at(top)).toBe('tab');
    expect(at({ location: { href: PAGE }, parent: {} })).toBe('frame');
    top.location = { href: `${PAGE}?webview=1` };
    expect(at(top)).toBe('app');
    expect(at({ location: { href: `${PAGE}?a=2&webview=1` } })).toBe('app');
    expect(at({})).toBe('frame'); // the tests of the page
  });

  it('the button is only there where it can work', () => {
    const { frame } = homeyWindow(W);
    expect(W.canOpen(frame)).toBe(true);
    frame.document.referrer = 'https://elsewhere.example/';
    expect(W.canOpen(frame)).toBe(false);
    frame.document.referrer = '';
    expect(W.canOpen(frame)).toBe(false);
    frame.document.referrer = `${HOMEY}/homeys/1`;
    for (const [width, height, room] of [
      [390, 844, false],
      [430, 932, false], // a large phone, upright and on its side
      [956, 440, false],
      [744, 1133, true], // a small tablet
      [1024, 768, true],
      [960, 540, true], // a laptop with everything drawn twice as large
      [0, 0, true], // not told
    ] as const) {
      frame.screen = { width, height };
      expect(W.canOpen(frame), `${width} x ${height}`).toBe(room);
    }
    frame.crypto = {} as Crypto;
    expect(W.canOpen(frame)).toBe(false);
  });

  it('is asked the same way before anything is drawn', () => {
    const html = read('settings/index.html');
    const head = html.slice(0, html.indexOf('<style>'));
    expect(head).toContain("'hbm-tab hbm-wait'");
    for (const page of [head, read('settings/wide.js')]) {
      expect(page).toMatch(/\w+\.parent === \w+/);
      expect(page).toContain('/[?&]webview=1(&|#|$)/');
    }
    expect(W.OPENERS).toEqual([HOMEY]);
  });
});

describe('linking', () => {
  it('gives the tab a Homey object, the texts and the tab that was open', async () => {
    const p = await linked(W);
    expect(p.failed).toBeNull();
    expect(p.hostStates).toEqual(['opening', 'connected']);
    expect(p.tabStates).toEqual(['connected']);
    expect(p.H.wideTab).toBe('plan');
    expect(p.H.__('settings.deep.x')).toBe('diep');
    expect(p.H.__('settings.hello', { name: 'A' })).toBe('Hallo A');
    expect(p.H.__('settings.none.x')).toBe('settings.none.x');
    expect(p.H.__('settings')).toBe('settings');
    expect(await p.H.getLanguage()).toBe('nl');
  });

  it('the number is never sent, and gone from the address at once', async () => {
    const p = await linked(W);
    p.homey.settings = { a: null, x: null };
    const url = p.homey.urls[0]!;
    expect(url.startsWith(`${PAGE}#wide=`)).toBe(true);
    expect(url.endsWith('&l=nl')).toBe(true);
    expect(JSON.stringify(Win.sent)).not.toContain(number(url));
    expect(p.tab.location.href).toBe(PAGE);
    expect(p.tab.name).toBe('');
    // What stays for F5 is another number.
    expect(p.tab.history.state.wide).toMatch(/^[\w-]{22}$/);
    expect(p.tab.history.state.wide).not.toBe(number(url));
    // After the first four messages everything goes over the private port.
    const steps = Win.sent.map(s => s.data.step);
    expect(new Set(steps)).toEqual(new Set(['hello', 'here', 'open']));
    const n = Win.sent.length;
    await p.H.get('x');
    expect(Win.sent.length).toBe(n);
  });

  it('0.7.0: the page in Homey is still that of before an update: no link', async () => {
    // Updated while Homey stood open: the tab gets the page of now, with the
    // texts the frame got before. It showed names like settings.shell.tab_today.
    const h = homeyWindow(W);
    h.host.open();
    const t = tabAt(W, h.homey.urls[0]!, h.shell, undefined, [
      'settings.title',
      'settings.shell.tab_today',
    ]);
    const got = outcome(t.connect());
    for (let i = 0; i < 20; i++) await settle();
    expect(await got).toMatchObject({ error: 'other_page' });
    expect(t.states).toEqual([]); // never linked
    // And the page in Homey goes on by itself, not lent out.
    expect(h.host.linked()).toBe(false);
    expect(h.hostStates).toEqual(['opening', 'connected', 'closed']);
  });

  it('0.7.0: with all its texts there it links, by any words', async () => {
    const h = homeyWindow(W);
    h.host.open();
    const needs = ['settings.title', 'settings.deep.x'];
    const t = tabAt(W, h.homey.urls[0]!, h.shell, undefined, needs);
    const got = outcome(t.connect());
    for (let i = 0; i < 20; i++) await settle();
    expect(await got).toHaveProperty('value');
    expect(h.host.linked()).toBe(true);
  });

  it('a wrong number: no link, and the frame stays as it was', async () => {
    const h = homeyWindow(W);
    h.host.open();
    const t = tabAt(W, `${PAGE}#wide=${'A'.repeat(22)}`, h.shell);
    const got = outcome(t.connect());
    await pass(10_500);
    expect(await got).toMatchObject({ error: 'no_answer' });
    expect(h.host.linked()).toBe(false);
    expect(h.hostStates).toEqual(['opening']);
  });

  it('a wrong proof uses the number up', async () => {
    const h = homeyWindow(W);
    h.host.open();
    const other = new Win('other tab', PAGE, BOX, `${HOMEY}/`);
    other.openerWin = h.shell;
    let b = '';
    other.addEventListener('message', e => (b = e.data.b));
    const a = 'B'.repeat(22);
    const say = (m: object, ports: unknown[] = []): void =>
      other.opener[1].postMessage({ tag: 'hbm-wide-1', ...m }, '*', ports);
    say({ step: 'hello', a });
    await settle();
    expect(b).toMatch(/^[\w-]{22}$/);
    say({ step: 'open', b, p: 'wrong' }, [new MessageChannel().port2]);
    await settle();
    expect(h.refused).toEqual(['wrong proof']);
    // The real tab comes too late now: better none than two.
    const t = tabAt(W, h.homey.urls[0]!, h.shell);
    const got = outcome(t.connect());
    await pass(10_500);
    expect(await got).toMatchObject({ error: 'no_answer' });
    expect(h.host.linked()).toBe(false);
  });

  it('the same value a second time: refused, the first tab goes on', async () => {
    const p = await linked(W);
    const second = tabAt(W, p.homey.urls[0]!, p.shell);
    const got = outcome(second.connect());
    await pass(10_500);
    expect(await got).toMatchObject({ error: 'no_answer' });
    expect(p.refused).toContain('other window');
    expect(p.host.linked()).toBe(true);
    p.homey.settings.a = 1;
    expect(await p.H.get('a')).toBe(1);
  });

  it('0.6.7: F5 pressed twice before there is a link: still the number', async () => {
    const p = await linked(W);
    p.homey.settings = { a: 1 };
    p.tab.fire('pagehide');
    void tabOf(W, p.tab)
      .connect()
      .catch(() => undefined);
    expect(p.tab.history.state.wide).toMatch(/^[\w-]{22}$/);
    // The second F5, at once: the page of the first is gone, its ears too.
    (p.tab as unknown as { on: object }).on = {};
    const again = tabOf(W, p.tab);
    const got = again.connect().then(
      () => 'linked',
      (e: Error) => e.message
    );
    await pass(1500);
    expect(await got).toBe('linked');
  });

  it('the number for F5 works in the same window, not in a copy', async () => {
    const p = await linked(W);
    const next = p.tab.history.state.wide;
    const copy = tabAt(W, PAGE, p.shell);
    copy.tab.history.state = { wide: next };
    const got = outcome(copy.connect());
    await pass(10_500);
    expect(await got).toMatchObject({ error: 'no_answer' });
    expect(p.host.linked()).toBe(true);

    p.tab.fire('pagehide'); // F5
    await settle();
    expect(p.hostStates.at(-1)).toBe('closed');
    const again = tabOf(W, p.tab);
    let H: { get: (k: string) => Promise<unknown> } | null = null;
    void again.connect().then(x => (H = x));
    await pass(1200); // the frame knocks at the tab
    expect(p.hostStates.at(-1)).toBe('connected');
    p.homey.settings.a = 2;
    expect(await H!.get('a')).toBe(2);
    expect(p.tab.history.state.wide).not.toBe(next);
  });

  it('the tab lets go of the window of Homey, linked or not', async () => {
    // Else every website opened in that tab later could send messages to
    // my.homey.app, which does not look at who sends them.
    const p = await linked(W);
    expect(p.failed).toBeNull();
    expect(p.tab.opener).toBeNull();
    p.homey.settings.a = 1;
    expect(await p.H.get('a')).toBe(1);
    for (const [url, referrer] of [
      [PAGE, `${HOMEY}/`],
      [`${PAGE}#wide=${'A'.repeat(22)}`, 'https://x.example/'],
      [`${PAGE}#wide=${'A'.repeat(22)}`, `${HOMEY}/`],
    ]) {
      const t = tabAt(W, url!, p.shell, referrer);
      void outcome(t.connect());
      expect(t.tab.opener, url).toBeNull();
    }
    await pass(10_500);
  });

  it('after F5 the frame knocks: only at its own address, for half a minute', async () => {
    const p = await linked(W);
    p.tab.fire('pagehide');
    const knocks = (): number =>
      Win.sent.filter(s => s.data.step === 'again').length;
    await pass(3000);
    expect(knocks()).toBeGreaterThan(3);
    // The browser gives it to that address only: another website in that
    // tab hears nothing.
    const to = Win.sent.filter(s => s.data.step === 'again');
    expect(new Set(to.map(s => `${s.from} ${s.to} ${s.target}`))).toEqual(
      new Set([`frame tab ${BOX}`])
    );
    await pass(31_000, 500);
    const n = knocks();
    await pass(5000, 500);
    expect(knocks()).toBe(n);
    // Back in that tab after this: a sentence.
    const late = tabOf(W, p.tab);
    const got = outcome(late.connect());
    await pass(10_500);
    expect(await got).toMatchObject({ error: 'no_answer' });
    expect(p.host.linked()).toBe(false);
  });

  it('a closed tab is not knocked at, a linked one neither', async () => {
    const p = await linked(W);
    await pass(3000);
    p.tab.close();
    await pass(3000);
    // Only the one at the very moment it went away.
    expect(
      Win.sent.filter(s => s.data.step === 'again').length
    ).toBeLessThanOrEqual(1);
  });

  it('after F5 the tab believes only who knows the number', async () => {
    const p = await linked(W);
    p.host.end();
    const kept = p.tab.history.state.wide;
    const t = tabAt(W, PAGE, null);
    t.tab.history.state = { wide: kept };
    const got = outcome(t.connect());
    const spy = new Win('spy', 'https://spy.example/', 'https://spy.example');
    const heard: { step: string; a: string }[] = [];
    spy.addEventListener('message', e => {
      heard.push(e.data);
      e.source.postMessage(
        {
          tag: 'hbm-wide-1',
          step: 'here',
          a: e.data.a,
          b: 'K'.repeat(22),
          i: 0,
          p: 'made up',
        },
        '*'
      );
    });
    spy.handle(t.tab).postMessage({ tag: 'hbm-wide-1', step: 'again' }, '*');
    await pass(10_500);
    expect(await got).toMatchObject({ error: 'no_answer' });
    expect(heard.map(x => x.step)).toEqual(['hello']);
    expect(JSON.stringify(heard)).not.toContain(kept);
  });

  it('stopped while the tab is away for a moment: its number is dead', async () => {
    const p = await linked(W);
    p.tab.fire('pagehide'); // left, or F5
    await settle();
    expect(p.hostStates.at(-1)).toBe('closed');
    p.host.end();
    expect(p.hostStates.at(-1)).toBe('closed ended');
    const again = tabOf(W, p.tab);
    const got = outcome(again.connect());
    await pass(10_500);
    expect(await got).toMatchObject({ error: 'no_answer' });
    expect(p.host.linked()).toBe(false);
    expect(p.hostStates.at(-1)).toBe('closed ended');
  });

  it('a number is of use for a minute', async () => {
    const h = homeyWindow(W);
    h.host.open();
    await pass(61_000, 1000);
    const t = tabAt(W, h.homey.urls[0]!, h.shell);
    const got = outcome(t.connect());
    await pass(10_500);
    expect(await got).toMatchObject({ error: 'no_answer' });
    expect(h.refused).toContain('no opening');
  });

  it('another website, or another frame, gets no answer', async () => {
    const h = homeyWindow(W);
    h.host.open();
    const evil = new Win(
      'evil',
      'https://evil.example/',
      'https://evil.example'
    );
    evil.openerWin = h.shell;
    const heard: unknown[] = [];
    evil.addEventListener('message', e => heard.push(e.data));
    const m = { tag: 'hbm-wide-1', step: 'hello', a: 'C'.repeat(22) };
    evil.opener[1].postMessage(m, '*');
    h.shell.frames[0]!.handle(h.frame).postMessage(m, '*');
    h.shell.handle(h.frame).postMessage(m, '*');
    await settle();
    expect(heard).toEqual([]);
    expect(h.refused).toEqual(['origin', 'origin', 'origin']);
    expect(Win.sent.filter(s => s.from === 'frame')).toEqual([]);
  });

  it('nobody is asked more than four times on one number', async () => {
    const h = homeyWindow(W);
    h.host.open();
    const t = new Win('tab', PAGE, BOX, `${HOMEY}/`);
    t.openerWin = h.shell;
    for (const c of 'DEFGHI')
      t.opener[1].postMessage(
        { tag: 'hbm-wide-1', step: 'hello', a: c.repeat(22) },
        '*'
      );
    await settle();
    expect(Win.sent.filter(s => s.from === 'frame')).toHaveLength(4);
    expect(h.refused).toEqual(['too many', 'too many']);
  });

  it('the tab believes only the frame with the number', async () => {
    const h = homeyWindow(W);
    h.host.open();
    const spy = h.shell.frames[0]!; // a frame of another app
    spy.addEventListener('message', e => {
      if (e.data.step !== 'hello') return;
      e.source.postMessage(
        {
          tag: 'hbm-wide-1',
          step: 'here',
          a: e.data.a,
          b: 'J'.repeat(22),
          i: 0,
          p: 'x',
        },
        '*'
      );
    });
    const t = tabAt(W, h.homey.urls[0]!, h.shell);
    void t.connect();
    await settle(80);
    expect(t.states).toEqual(['connected']);
    const opens = Win.sent.filter(s => s.data.step === 'open');
    expect(opens.map(s => s.to)).toEqual(['frame']);
  });

  it.each([
    ['by hand, without a number', 'no_number', PAGE, true, `${HOMEY}/`],
    ['the browser cut the tie', 'no_opener', 'number', false, `${HOMEY}/`],
    [
      'opened by another site',
      'wrong_opener',
      'number',
      true,
      'https://x.example/',
    ],
    ['the site is not told', 'wrong_opener', 'number', true, ''],
  ])('%s: one sentence', async (_n, code, url, tie, referrer) => {
    const h = homeyWindow(W);
    h.host.open();
    const t = tabAt(
      W,
      url === 'number' ? h.homey.urls[0]! : url,
      tie ? h.shell : null,
      referrer
    );
    expect(await outcome(t.connect())).toMatchObject({ error: code });
    expect(t.tab.location.href).toBe(PAGE);
    expect(t.states).toEqual([]);
    expect(Win.sent).toEqual([]);
    for (const lang of ['nl', 'en'])
      expect(W.say(t.tab, code, `#l=${lang}`)).toBe(W.SAY[lang][code]);
  });

  it('not inside another page, not without crypto', async () => {
    const h = homeyWindow(W);
    h.host.open();
    const t = tabAt(W, h.homey.urls[0]!, h.shell);
    new Win('outer', 'https://x.example/', 'https://x.example').addFrame(t.tab);
    expect(await outcome(t.connect())).toMatchObject({ error: 'framed' });
    const u = tabAt(W, h.homey.urls[0]!, h.shell);
    u.tab.crypto = {} as Crypto;
    expect(await outcome(u.connect())).toMatchObject({ error: 'no_crypto' });
  });

  it('stops the homey.js of the tab, which would talk to itself', async () => {
    const h = homeyWindow(W);
    h.host.open();
    const t = tabAt(W, h.homey.urls[0]!, h.shell);
    class Homey {
      _getOrigin(): Promise<string> {
        return Promise.resolve('goes on');
      }
    }
    t.tab.Homey = Homey;
    void t.connect();
    const first = await Promise.race([
      new Homey()._getOrigin(),
      settle().then(() => 'waits'),
    ]);
    expect(first).toBe('waits');
  });
});

describe('when one side goes away', () => {
  const lost = async (act: (p: Pair) => void, why: string): Promise<void> => {
    const p = await linked(W);
    p.homey.answers['GET /slow'] = new Promise(() => undefined);
    p.homey.answers['set b'] = new Promise(() => undefined);
    const reading = outcome(p.H.api('GET', '/slow', null));
    const saving = outcome(p.H.set('b', 1));
    await settle();
    act(p);
    await pass(2500);
    expect(p.tabStates.at(-1)).toBe(`gone ${why}`);
    expect(await reading).toEqual({ error: 'sentence gone', code: 'gone' });
    // It was on its way: it may have arrived.
    expect(await saving).toEqual({ error: 'sentence unsure', code: 'unsure' });
    const n = p.homey.calls.length;
    expect(await outcome(p.H.set('c', 1))).toMatchObject({ code: 'gone' });
    expect(await outcome(p.H.api('POST', '/x', {}))).toMatchObject({
      code: 'gone',
    });
    await pass(3000);
    expect(p.homey.calls.length).toBe(n);
    expect(p.homey.settings.c).toBeUndefined();
  };

  it('the frame says goodbye: closed, loaded again, another page', () =>
    lost(p => p.frame.fire('pagehide'), 'page_closed'));
  it('the frame is gone without a word', () =>
    lost(p => (p.frame.closed = true), 'page_closed'));
  it('the tab of Homey is closed', () =>
    lost(p => (p.shell.closed = true), 'homey_closed'));
  it('the button on the page in Homey', () => lost(p => p.host.end(), 'ended'));
  it('a new wide window takes the place of this one', () =>
    lost(p => p.host.open(), 'replaced'));

  it('the frame knows it when the tab closes', async () => {
    const p = await linked(W);
    p.tab.close();
    await settle();
    expect(p.hostStates).toEqual(['opening', 'connected', 'closed']);
    // Without the last word: found out once in sight again.
    const q = await linked(W);
    q.tab.closed = true;
    await pass(10_000, 1000);
    expect(q.host.linked()).toBe(true); // out of sight no timer runs
    q.frame.show(true);
    expect(q.host.linked()).toBe(false);
  });

  // 0.7.0: one tap saves, and who taps may close the tab right after it.
  describe('a tap that still waits in the frame', () => {
    /** The line in the frame is held up; then a tap and more behind it. */
    const waiting = async (): Promise<Pair> => {
      const p = await linked(W);
      p.homey.answers['GET /slow'] = new Promise(() => undefined);
      void outcome(p.H.api('GET', '/slow', null));
      await settle();
      const post = (uri: string, body: unknown): void =>
        void outcome(p.H.api('POST', uri, body));
      post('/page/change', { id: 'one' });
      post('/quick/charge', { w: 2400 });
      void outcome(p.H.set('emsMode', 'live'));
      post('/page/change', { id: 'two' });
      void outcome(p.H.api('GET', '/state', null));
      await settle();
      expect(p.homey.asked()).toEqual(['GET /slow']);
      return p;
    };
    const bodies = (p: Pair): unknown[] =>
      p.homey.calls.map(c => c.args[2] as unknown).filter(Boolean);

    it('is done when the tab closes, in order, and nothing else is', async () => {
      const p = await waiting();
      p.tab.close();
      await pass(4000);
      expect(p.hostStates.at(-1)).toBe('closed');
      expect(p.homey.asked()).toEqual([
        'GET /slow',
        'POST /page/change',
        'POST /page/change',
      ]);
      expect(bodies(p)).toEqual([{ id: 'one' }, { id: 'two' }]);
      expect(p.homey.settings.emsMode).toBeUndefined();
    });
    it('also when the tab went away without a word', async () => {
      const p = await waiting();
      p.tab.closed = true;
      p.frame.show(true);
      await pass(4000);
      expect(bodies(p)).toEqual([{ id: 'one' }, { id: 'two' }]);
    });
    it('what the tab says after its goodbye: the last taps, nothing else', async () => {
      const p = await linked(W);
      p.tab.fire('pagehide'); // the bridge first, then the page (hurry)
      void outcome(p.H.api('POST', '/page/change', { id: 'last' }));
      void outcome(p.H.api('POST', '/quick/charge', { w: 2400 }));
      void outcome(p.H.set('emsMode', 'live'));
      void outcome(p.H.api('GET', '/state', null));
      await pass(3000);
      expect(p.hostStates.at(-1)).toBe('closed');
      expect(bodies(p)).toEqual([{ id: 'last' }]);
      expect(p.homey.asked()).toEqual(['POST /page/change']);
      expect(p.homey.settings.emsMode).toBeUndefined();
    });
    it('is not done long after it was asked', async () => {
      const p = await linked(W);
      const wake = holdFrame();
      void outcome(p.H.api('POST', '/page/change', { id: 'one' }));
      await settle();
      p.tab.close();
      await pass(16_000, 500);
      wake();
      await pass(3000);
      expect(p.homey.calls).toEqual([]);
    });
    it('is not done when the page in Homey ended it: the tab says so', async () => {
      const p = await waiting();
      p.host.end();
      await pass(4000);
      expect(p.tabStates.at(-1)).toBe('gone ended');
      expect(p.homey.asked()).toEqual(['GET /slow']);
    });
  });

  it('a silent Homey is called asleep, and wakes again', async () => {
    const p = await linked(W);
    p.homey.settings = { x: null };
    const real = p.H;
    await pass(4000);
    expect(p.tabStates).toEqual(['connected']);
    // The browser holds the frame: nothing answers for a while.
    const hold = holdFrame();
    await pass(9000);
    expect(p.tabStates.at(-1)).toBe('asleep');
    hold();
    await pass(2500);
    expect(p.tabStates.at(-1)).toBe('connected');
    expect(await real.get('x')).toBeNull();
  });

  it('back from the memory of the browser: a fresh start', async () => {
    const p = await linked(W);
    p.tab.fire('pageshow', { persisted: false });
    expect(p.tab.reloaded).toBe(0);
    p.tab.fire('pageshow', { persisted: true });
    expect(p.tab.reloaded).toBe(1);
  });

  it('a jump within the page keeps the number for F5', async () => {
    const p = await linked(W);
    const kept = p.tab.history.state.wide;
    p.tab.history.state = null; // what #help-… does
    p.tab.fire('popstate');
    expect(p.tab.history.state).toEqual({ wide: kept });
  });
});

/**
 * What a browser does with a page it put to sleep: its messages wait, and
 * come all at once when it wakes. Node's ports have no switch for that, so
 * the port of the host gets one.
 */
function holdFrame(): () => void {
  const port = Win.ports.at(-1)!;
  const f = port.onmessage;
  const kept: MessageEvent[] = [];
  port.onmessage = e => kept.push(e);
  return () => {
    port.onmessage = f;
    kept.forEach(e => f!.call(port, e));
  };
}

describe('questions and answers', () => {
  it('every kind of call, with a promise and with a callback', async () => {
    const p = await linked(W);
    const cb = (f: (done: (e: unknown, v?: unknown) => void) => void) =>
      new Promise(r => f((e, v) => r([e, v])));
    for (const m of ['GET', 'POST', 'PUT', 'DELETE']) {
      p.homey.answers[`${m} /p`] = { did: m };
      const one = p.H.api(m, '/p', { x: 1 });
      const two = cb(d => p.H.api(m.toLowerCase(), '/p', { x: 1 }, d));
      await pass(400);
      expect(await one).toEqual({ did: m });
      expect(await two).toEqual([null, { did: m }]);
      expect(p.homey.calls.at(-1)).toEqual({
        op: 'api',
        args: [m, '/p', { x: 1 }],
      });
    }
    const set = cb(d => p.H.set('k', { a: [1, null] }, d));
    await pass(200);
    expect(await set).toEqual([null, null]);
    expect(p.homey.settings.k).toEqual({ a: [1, null] });
    const get = cb(d => p.H.get('k', d));
    await pass(200);
    expect(await get).toEqual([null, { a: [1, null] }]);
    const off = cb(d => p.H.unset('k', d));
    await pass(200);
    expect(await off).toEqual([null, null]);
    expect(p.homey.settings).toEqual({});
    const none = p.H.get('k');
    await pass(200);
    expect(await none).toBeNull();
  });

  it('an error of the app or of Homey comes over as it was', async () => {
    const p = await linked(W);
    p.homey.answers['GET /bad'] = new Error('Timeout after 10000ms');
    p.homey.answers['GET /text'] = Symbol('App Not Ready');
    p.homey.answers['set s'] = new Error('no');
    const a = outcome(p.H.api('GET', '/bad', null));
    const b = outcome(p.H.api('GET', '/text', null));
    const c = outcome(p.H.set('s', 1));
    await pass(400);
    expect(await a).toEqual({
      error: 'Timeout after 10000ms',
      code: undefined,
    });
    expect(await b).toEqual({ error: 'App Not Ready', code: undefined });
    expect(await c).toEqual({ error: 'no', code: undefined });
    // As in the frame: an Error, so the page shows the same line.
    const e = await p.H.api('GET', '/bad', null).catch((x: Error) => x);
    expect(String(e)).toBe('Error: Timeout after 10000ms');
  });

  it('our own sentences come without the word Error', async () => {
    const p = await linked(W);
    p.host.end();
    await settle();
    const e = await p.H.get('x').catch((x: Error) => x);
    expect(String(e)).toBe('sentence gone');
  });

  it('nothing but the four methods and a path of the app', async () => {
    const p = await linked(W);
    for (const [m, u] of [
      ['PATCH', '/x'],
      ['GET', 'https://evil.example/'],
      ['GET', undefined],
    ])
      expect(await outcome(p.H.api(m, u, null))).toMatchObject({
        code: 'not_allowed',
      });
    expect(await outcome(p.H.set(undefined, 1))).toMatchObject({
      code: 'not_allowed',
    });
    expect(p.homey.calls).toEqual([]);
  });

  it('a value is sent as it was at the moment of asking', async () => {
    const p = await linked(W);
    const v = { list: [1] };
    const done = p.H.set('v', v);
    v.list.push(2);
    await pass(200);
    await done;
    expect(p.homey.settings.v).toEqual({ list: [1] });
  });
});

describe('one question at a time', () => {
  it('settings that wait are one question, and only what was asked comes back', async () => {
    const p = await linked(W);
    p.homey.settings = { a: 1, b: 2, secret: 's' };
    const got = Promise.all([p.H.get('a'), p.H.get('b'), p.H.get('no')]);
    await pass(200);
    expect(await got).toEqual([1, 2, null]);
    // What the app does not give is asked by its key.
    expect(p.homey.asked()).toEqual([`GET ${ALL}`, 'get no']);
  });

  it('in sight one setting is asked by itself', async () => {
    const p = await linked(W);
    p.frame.show(true);
    p.homey.settings = { a: 1 };
    const got = p.H.get('a');
    await pass(200);
    expect(await got).toBe(1);
    expect(p.homey.asked()).toEqual(['get a']);
  });

  it('all at once refused: one by one', async () => {
    const p = await linked(W);
    p.homey.noAll = true;
    p.homey.settings = { a: 1, b: 2 };
    const got = Promise.all([p.H.get('a'), p.H.get('b')]);
    await pass(600);
    expect(await got).toEqual([1, 2]);
    expect(p.homey.asked()).toEqual([`GET ${ALL}`, 'get a', 'get b']);
  });

  it('an answer is used for two seconds, never across a change', async () => {
    const p = await linked(W);
    p.homey.settings = { a: 1, b: 2 };
    void p.H.get('a');
    await pass(300);
    p.homey.settings.b = 3; // by the app itself
    expect(await p.H.get('b')).toBe(2);
    expect(p.homey.asked()).toEqual([`GET ${ALL}`]);
    const save = p.H.set('b', 9);
    const after = p.H.get('b');
    await pass(400);
    await save;
    expect(await after).toBe(9);
    void p.H.get('a');
    await pass(2500);
    p.homey.settings.a = 5;
    const late = p.H.get('a');
    await pass(300);
    expect(await late).toBe(5);
  });

  it('0.6.6: a change made elsewhere is seen, and saving does not undo it', async () => {
    const p = await linked(W);
    p.homey.settings = { plan: { charge: 2400 }, week: 'mon' };
    // The start of the page; the web app keeps a copy of all settings then.
    const start = Promise.all([p.H.get('plan'), p.H.get('week')]);
    p.homey.get(() => undefined);
    await pass(300);
    expect(await start).toEqual([{ charge: 2400 }, 'mon']);
    // Changed in the narrow page, and one in this window.
    p.homey.settings.plan = { charge: 2000, reserve: 10 };
    const save = p.H.set('week', 'sun');
    await pass(3000);
    await save;
    const again = Promise.all([p.H.get('plan'), p.H.get('week')]);
    await pass(300);
    expect(await again).toEqual([{ charge: 2000, reserve: 10 }, 'sun']);
    // Read, change one value, save: as every form of the page does.
    const [plan] = await again;
    const tariff = p.H.set('plan', { ...plan, tariff: 0.03 });
    await pass(300);
    await tariff;
    expect(p.homey.settings.plan).toEqual({
      charge: 2000,
      reserve: 10,
      tariff: 0.03,
    });
    expect(p.homey.asked().filter(x => x === 'get all')).toHaveLength(1);
  });

  it('0.6.6: a slow failure still ends with an answer by key', async () => {
    for (const answer of [new Error('App Not Ready'), { b: 2 }]) {
      const p = await linked(W);
      p.homey.settings = { a: 1, b: 2 };
      let give: (v: unknown) => void = () => undefined;
      p.homey.answers[`GET ${ALL}`] = new Promise(r => (give = r));
      const got = Promise.all([p.H.get('a'), p.H.get('b')]);
      await pass(4000); // longer than the line waits for one answer
      give(answer);
      await pass(500);
      expect(await got).toEqual([1, 2]);
    }
  });

  it('0.6.6: a setting just saved is asked of Homey, not of the app', async () => {
    const p = await linked(W);
    p.homey.settings = { a: 1, b: 1 };
    const save = p.H.set('a', 2);
    await pass(200);
    await save;
    // The app does not have it yet.
    p.homey.answers[`GET ${ALL}`] = { a: 1, b: 1 };
    const soon = Promise.all([p.H.get('a'), p.H.get('b')]);
    await pass(400);
    expect(await soon).toEqual([2, 1]);
    delete p.homey.answers[`GET ${ALL}`];
    await pass(6000);
    const later = p.H.get('a');
    await pass(200);
    expect(await later).toBe(2);
    expect(p.homey.asked().filter(x => x === 'get a')).toHaveLength(1);
  });

  it('0.6.6: the two seconds count from the question', async () => {
    const p = await linked(W);
    p.homey.settings = { a: 'old' };
    let give: (v: unknown) => void = () => undefined;
    p.homey.answers[`GET ${ALL}`] = new Promise(r => (give = r));
    const first = p.H.get('a');
    await pass(3000);
    p.homey.settings.a = 'new'; // on another device, while it was slow
    delete p.homey.answers[`GET ${ALL}`];
    give({ a: 'old' });
    await pass(200);
    expect(await first).toBe('old');
    const again = p.H.get('a');
    await pass(300);
    expect(await again).toBe('new');
  });

  it('0.6.6: never asks Homey for all settings, not even when the tab does', async () => {
    const p = await linked(W);
    const all = p.H.get().catch((e: Error & { code: string }) => e.code);
    await pass(300);
    expect(await all).toBe('not_allowed');
    expect(p.homey.asked()).toEqual([]);
  });

  it('an answer that crossed a change is not kept', async () => {
    const p = await linked(W);
    p.homey.settings = { a: 'old' };
    let give: (v: unknown) => void = () => undefined;
    p.homey.answers[`GET ${ALL}`] = new Promise(r => (give = r));
    const first = p.H.get('a');
    await settle();
    const save = p.H.api('POST', '/change', {}); // changes a in the app
    await pass(1600); // the slow question no longer holds it up
    p.homey.settings.a = 'new';
    delete p.homey.answers[`GET ${ALL}`];
    give({ a: 'old' });
    await pass(200);
    expect(await first).toBe('old');
    await save;
    const again = p.H.get('a');
    await pass(300);
    expect(await again).toBe('new');
  });

  it('the app first, then the settings, a change before all reads', async () => {
    const p = await linked(W);
    p.homey.settings = { a: 1 };
    void p.H.get('a');
    void p.H.api('GET', '/one', null);
    void p.H.api('GET', '/two', null);
    void p.H.api('GET', '/two', null); // the same twice is one question
    void p.H.set('x', 1);
    void p.H.set('x', 2);
    await pass(1500);
    expect(p.homey.asked()).toEqual([
      'set x',
      'set x',
      'GET /one',
      `GET ${ALL}`,
      'GET /two',
    ]);
    expect(p.homey.settings.x).toBe(2);
  });

  it('what was asked last goes before what still waits', async () => {
    const p = await linked(W);
    for (const n of [1, 2, 3]) void p.H.api('GET', `/old${n}`, null);
    await settle();
    void p.H.api('GET', '/new', null);
    await settle();
    await pass(1000);
    expect(p.homey.asked()).toEqual([
      'GET /old1',
      'GET /new',
      'GET /old2',
      'GET /old3',
    ]);
  });

  it('a slow answer does not hold up the next', async () => {
    const p = await linked(W);
    let give: (v: unknown) => void = () => undefined;
    p.homey.answers['GET /slow'] = new Promise(r => (give = r));
    const slow = p.H.api('GET', '/slow', null);
    const quick = p.H.api('GET', '/quick', null);
    await pass(1000);
    expect(p.homey.asked()).toEqual(['GET /slow']);
    await pass(800);
    expect(await quick).toEqual({ uri: '/quick' });
    give('at last');
    await settle();
    expect(await slow).toBe('at last');
  });

  it('a frame that slept never does an old change', async () => {
    const p = await linked(W);
    const wake = holdFrame();
    const save = outcome(p.H.set('charge', 2400));
    const read = p.H.api('GET', '/state', null);
    await pass(16_000, 500);
    wake();
    await pass(500);
    expect(await save).toMatchObject({ code: 'too_late' });
    expect(p.homey.asked()).toEqual(['GET /state']);
    expect(await read).toEqual({ uri: '/state' });
  });

  it('no answer at all: not sure, and never done after that', async () => {
    const p = await linked(W);
    const wake = holdFrame();
    const save = outcome(p.H.api('POST', '/start', {}));
    const read = outcome(p.H.api('GET', '/state', null));
    await pass(31_000, 500);
    expect(await save).toMatchObject({ code: 'unsure' });
    await pass(90_000, 1000);
    expect(await read).toMatchObject({ code: 'no_answer' });
    wake();
    await pass(1000);
    expect(p.homey.calls).toEqual([]);
  });
});

describe('the tab can do all the page asks of Homey', () => {
  const html = read('settings/index.html');
  const script = html
    .slice(html.lastIndexOf('<script'))
    .replace(
      /\/\/ wide\.js: start of the copy[\s\S]*wide\.js: end of the copy/,
      ''
    );
  const used = [
    ...new Set(
      [...script.matchAll(/\bHomey\.([a-zA-Z_]\w*)\s*\(/g)].map(m => m[1]!)
    ),
  ].sort();

  /** 0.7.2: asked in the frame only: the tab opens a website by itself. */
  const frameOnly = ['openURL'];

  it('knows which those are', () => {
    expect(used).toEqual(['__', 'api', 'get', 'openURL', 'ready', 'set']);
    expect(script.match(/\bHomey\.openURL\(/g)).toHaveLength(1);
    expect(script).toMatch(
      /if \(WIDE !== 'tab' && typeof Homey\.openURL === 'function'\) \{\s*ev\.preventDefault\(\);\s*Homey\.openURL\(/
    );
    // Not hidden under another name either.
    expect(script).not.toMatch(/\bHomey\[|=\s*Homey\.\w+\s*[;,)]/);
  });

  it('has every one', async () => {
    const p = await linked(W);
    const here = used.filter(x => !frameOnly.includes(x));
    for (const name of [...here, 'unset', 'confirm', 'alert', 'getLanguage'])
      expect(typeof p.H[name], name).toBe('function');
    expect(p.H.ready()).toBeUndefined();
  });

  it('each answer is the same as in the frame', async () => {
    const p = await linked(W);
    p.homey.settings = { a: { x: [1] }, f: false, z: 0 };
    for (const key of ['a', 'f', 'z', 'none']) {
      const here = await new Promise(r =>
        p.homey.get(key, (e: unknown, v: unknown) => r([e, v]))
      );
      const there = new Promise(r =>
        p.H.get(key, (e: unknown, v: unknown) => r([e, v]))
      );
      await pass(200);
      expect(await there, key).toEqual(here);
    }
  });

  it('asks in the box of the browser when it has to', async () => {
    const p = await linked(W);
    const seen: string[] = [];
    Object.assign(p.tab, {
      confirm: (t: string) => (seen.push(t), true),
      alert: (t: string) => seen.push(t),
    });
    expect(await p.H.confirm('Sure?', 'warning')).toBe(true);
    p.H.alert('Hello');
    expect(seen).toEqual(['Sure?', 'Hello']);
  });
});

describe('the sentences before there is a link', () => {
  const texts = (l: string): Record<string, string> =>
    JSON.parse(read(`locales/${l}.json`)).settings.wide;

  it('are there in both languages', () => {
    expect(Object.keys(W.SAY.nl)).toEqual(Object.keys(W.SAY.en));
    for (const l of ['nl', 'en'])
      for (const [k, v] of Object.entries<string>(W.SAY[l]))
        expect(v.length, `${l} ${k}`).toBeGreaterThan(8);
  });

  it('name the button by what is on it', () => {
    for (const l of ['nl', 'en'])
      for (const k of ['no_number', 'no_answer', 'other_page'])
        expect(W.SAY[l][k]).toContain(`“${texts(l).open}”`);
  });

  it('are in the language of the page in Homey, else of the browser', () => {
    const en = { navigator: { language: 'en-US' } };
    expect(W.say(en, 'title', '#wide=x&l=nl')).toBe(W.SAY.nl.title);
    expect(W.say(en, 'title', '')).toBe(W.SAY.en.title);
    expect(W.say({ navigator: { language: 'nl-BE' } }, 'title', '')).toBe(
      W.SAY.nl.title
    );
    expect(W.say(en, 'what is this', '#l=nl')).toBe(W.SAY.nl.no_answer);
  });
});
