import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { DEFAULT_NOTIFY } from '../../lib/ems/messages';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0 (third round): nothing moves under a finger. On a Homey that takes
 * seconds a sheet stood there at once, and every answer pushed down what was
 * in sight by then: a tap that was meant for Schaduw came on Uit, without a
 * question. (Whether it really stays in place is measured in a browser, with
 * real clicks: tools/pagina-app/verspring.cjs.)
 */

const html = readFileSync(
  path.join(__dirname, '../../settings/index.html'),
  'utf8'
);
type Done = (err: string | null, v?: unknown) => void;

/** Of every sheet of this test one answer: the app is there. */
const APP: Record<string, () => unknown> = {
  'GET /ems/shadow': () => ({ status: null, report: null }),
  'GET /ems/steer': () => ({ mode: 'shadow', steers: false }),
  'GET /group': () => ({ settings: null, plugs: [] }),
  'GET /messages': () => ({
    settings: DEFAULT_NOTIFY,
    defaults: DEFAULT_NOTIFY,
    recent: [],
    advice: [],
  }),
};
/** A Homey that answers when the test says so, one question at a time. */
function slow() {
  const out: Array<{ what: string; go: (err?: string) => void }> = [];
  const s = openSettings({
    nested: true,
    first: page => {
      page.settings.pageLevel = 'full';
      Object.assign(page.api, APP);
      const homey = page.homey as {
        api: (m: string, u: string, b: unknown, done: Done) => void;
        get: (k: string, done: Done) => void;
      };
      const api = homey.api.bind(homey);
      const get = homey.get.bind(homey);
      homey.api = (m, u, b, done) =>
        void out.push({
          what: m + ' ' + u,
          go: err => (err ? done(err) : api(m, u, b, done)),
        });
      homey.get = (k, done) =>
        void out.push({ what: k, go: err => (err ? done(err) : get(k, done)) });
    },
  });
  const answer = (
    which: (what: string) => boolean = () => true,
    err?: string
  ): number => {
    const now = out.filter(x => which(x.what));
    now.forEach(x => {
      out.splice(out.indexOf(x), 1);
      // The settings of Homey itself can be read without the app.
      x.go(/ /.test(x.what) ? err : undefined);
    });
    return now.length;
  };
  /** All of them, and what those ask in turn; err: the app is away. */
  const all = (err?: string): void => {
    while (answer(() => true, err));
  };
  return { s, out, answer, all };
}
const waits = (s: SettingsPage): boolean =>
  (
    s.page.document as { documentElement: FakeEl }
  ).documentElement.classList.contains('hbm-unread');

describe('a sheet that was never read waits until all it asked is in', () => {
  it('one line, and then the whole sheet at once', () => {
    const { s, out, answer, all } = slow();
    all();
    s.page.showTab(s.homey, 'setup');
    expect(waits(s)).toBe(true);
    expect(s.byId('shWait').hidden).toBe(false);
    // All but one: it still waits.
    const last = out[out.length - 1]!.what;
    answer(x => x !== last);
    expect(waits(s)).toBe(true);
    all();
    expect(waits(s)).toBe(false);
    expect(s.byId('shWait').hidden).toBe(true);
  });

  it('an answer that asks something in turn: that is waited for as well', () => {
    const { s, answer, all, out } = slow();
    all();
    s.page.showTab(s.homey, 'schedule');
    const before = out.length;
    expect(before).toBeGreaterThan(3);
    answer();
    expect(out.length).toBeGreaterThan(0);
    expect(waits(s)).toBe(true);
    all();
    expect(waits(s)).toBe(false);
  });

  it('opened again it is there at once: what was read keeps its place', () => {
    const { s, all } = slow();
    all();
    s.page.showTab(s.homey, 'fuse');
    all();
    s.page.showTab(s.homey, 'overview');
    s.page.showTab(s.homey, 'fuse');
    expect(waits(s)).toBe(false);
  });

  it('an answer that never comes: not for ever, and the rest is there', () => {
    const { s, answer, all } = slow();
    all();
    s.page.showTab(s.homey, 'contract');
    answer(x => x !== 'GET /feedin');
    expect(waits(s)).toBe(true);
    s.timeouts(); // fifteen seconds
    expect(waits(s)).toBe(false);
  });

  it('left before it was read: the next one waits for itself', () => {
    const { s, all } = slow();
    all();
    s.page.showTab(s.homey, 'notify');
    s.page.showTab(s.homey, 'fuse');
    expect(waits(s)).toBe(true);
    all();
    expect(waits(s)).toBe(false);
    s.page.showTab(s.homey, 'notify');
    expect(waits(s)).toBe(true);
  });

  it('a jump to a card lands as soon as the sheet is there', () => {
    const { s, all } = slow();
    all();
    let seen = 0;
    (
      s.byId('awayTitle') as unknown as { scrollIntoView: () => void }
    ).scrollIntoView = () => {
      seen += 1;
    };
    s.page.showTab(s.homey, 'schedule');
    s.page.ovJump('awayTitle');
    expect(seen).toBe(0);
    all();
    expect(seen).toBe(1);
  });
});

describe('what stands above the three modes never changes height', () => {
  it('Vernieuwen first and the time behind it, on one line', () => {
    const bar = html.slice(
      html.indexOf('<div class="in-bar in-top">'),
      html.indexOf('id="shWait"')
    );
    expect(bar.indexOf('id="refresh"')).toBeLessThan(
      bar.indexOf('id="refreshed"')
    );
    expect(bar).toContain('id="shAllGo"');
    expect(html).toMatch(
      /\.in-top,\s*\.in-top #refreshBar \{\s*flex-wrap: nowrap;/
    );
  });
  it('"Even geduld …" of the modes stands under them', () => {
    const { s, all } = slow();
    all();
    const kids = s.byId('steerModes').parent!.children as FakeEl[];
    expect(kids.indexOf(s.byId('steerWait'))).toBeGreaterThan(
      kids.indexOf(s.byId('steerModes'))
    );
    expect(kids.indexOf(s.byId('steerModes'))).toBe(0);
  });
});

describe('the app gives no answer: every sheet says the same, and nothing is green', () => {
  const ERR = 'Timeout after 10000ms';
  const box = (s: SettingsPage): FakeEl => s.byId('shWaitGone');
  const plain = (x: FakeEl): string => x.textContent.replace(/\u00a0/g, ' ');
  const root = (s: SettingsPage): FakeEl =>
    (s.page.document as { documentElement: FakeEl }).documentElement;

  it.each(['prices', 'settings', 'fuse', 'help', 'setup', 'notify'])(
    '%s, from the start: the sentence, and the code behind "Technisch"',
    sheet => {
      const { s, all } = slow();
      all(ERR);
      s.page.showTab(s.homey, sheet);
      all(ERR);
      expect(s.byId('shWait').hidden).toBe(false);
      expect(plain(box(s).querySelector('.es-why')!)).toBe(
        nl('settings.notice.no_answer')
      );
      expect(plain(box(s).querySelector('.es-todo')!)).toBe(
        nl('settings.notice.no_answer_do')
      );
      expect(plain(box(s).querySelector('.es-tech')!)).toContain(ERR);
      expect(s.byId('shWaitText').hidden).toBe(true);
      expect(s.byId('shMode').hidden).toBe(true);
      expect(root(s).classList.contains('hbm-mute')).toBe(true);
      // The explanation on Hulp and the list of Instellen stay; the others
      // have nothing to show.
      expect(waits(s)).toBe(!/help|setup/.test(sheet));
    }
  );

  it('after it was read: what stood there stays, with the time it was read', () => {
    const { s, all } = slow();
    all();
    s.page.showTab(s.homey, 'prices');
    all();
    const at = s.byId('refreshed').textContent;
    expect(at).toMatch(/\d/);
    s.intervals();
    all(ERR);
    expect(plain(box(s))).toContain(nl('settings.notice.no_answer'));
    expect(waits(s)).toBe(false);
    expect(s.byId('prices').querySelector('.es-error')).toBeNull();
    expect(s.byId('refreshed').textContent).toBe(at);
    // Once a minute it is asked again; there again, and it is as it was.
    s.intervals();
    all();
    expect(s.byId('shWait').hidden).toBe(true);
    expect(root(s).classList.contains('hbm-mute')).toBe(false);
  });

  it('Sturing does not go on saying that the app steers', () => {
    const { s, all } = slow();
    s.api['GET /ems/shadow'] = () => ({
      mode: 'live',
      status: {
        lastRunAt: 1,
        steer: { mode: 'live', live: { active: true } },
      },
    });
    all();
    s.page.showTab(s.homey, 'schedule');
    all();
    const status = (): string => plain(s.byId('steerStatus'));
    const steers = nl('settings.steer.now_live').slice(0, 30);
    expect(status()).toContain(steers);
    s.intervals();
    all(ERR);
    expect(status()).not.toContain(steers);
    expect(status()).toContain(nl('settings.notice.no_answer'));
    // Its three modes are there: Uit can always be chosen. Not twice the same.
    expect(waits(s)).toBe(false);
    expect(s.byId('shWait').hidden).toBe(true);
  });

  it('one answer of several is an error: only that part says so', () => {
    const { s, answer, all } = slow();
    all();
    s.page.showTab(s.homey, 'fuse');
    answer(x => x === 'GET /group', ERR);
    s.page.showTab(s.homey, 'setup');
    answer(x => x === 'GET /messages', ERR);
    all();
    expect(s.byId('shWait').hidden).toBe(true);
    expect(root(s).classList.contains('hbm-mute')).toBe(false);
    expect(plain(s.byId('setHead'))).toBe(nl('settings.shell.some_unread'));
    expect(s.byId('setHead').className).not.toContain('sh-ok');
  });

  // Vandaag asks how it is now every ten seconds. On a Homey that takes three
  // to answer that was under way when the ten seconds of the sheet were over:
  // "Homey antwoordt traag" came above it, and everything went down 105 px.
  it('a later look that is under way is no sheet that is slow to come in', () => {
    const { s, out, all } = slow();
    all();
    s.page.showTab(s.homey, 'fuse');
    all();
    expect(s.byId('shWait').hidden).toBe(true);
    const homey = s.homey as {
      api: (m: string, u: string, b: unknown, done: Done) => void;
    };
    homey.api('GET', '/ems/now', null, () => undefined);
    expect(out.map(x => x.what)).toEqual(['GET /ems/now']);
    s.timeouts();
    expect(s.byId('shWait').hidden).toBe(true);
  });

  it('no answer at all: after ten seconds that is said, with a button', () => {
    const { s, all, out } = slow();
    all();
    s.page.showTab(s.homey, 'notify');
    expect(plain(s.byId('shWaitText'))).toBe(nl('settings.notice.wait'));
    expect(s.byId('shWaitAgain').hidden).toBe(true);
    s.timeouts();
    expect(plain(s.byId('shWaitText'))).toBe(nl('settings.steady.slow'));
    expect(s.byId('shWaitAgain').hidden).toBe(false);
    expect(s.byId('shWait').hidden).toBe(false);
    out.length = 0; // those never come
    s.byId('shWaitAgain').fire('click');
    expect(out.map(x => x.what)).toContain('GET /messages');
    all();
    expect(s.byId('shWait').hidden).toBe(true);
    expect(waits(s)).toBe(false);
  });
});

describe('what moves all the same: a tap that was meant for another button', () => {
  type Box = { left: number; top: number; right: number; bottom: number };
  /** The three modes at a place, and everything else without one. */
  function modes() {
    const s = openSettings({ nested: true });
    const at = new Map<FakeEl, number>();
    const all = (s.page.document as { body: FakeEl }).body.all();
    for (const x of all)
      (
        x as unknown as { getBoundingClientRect: () => Box }
      ).getBoundingClientRect = () => {
        const top = at.get(x);
        const box = { left: 16, right: 112 };
        return top === undefined
          ? { left: 0, right: 0, top: 0, bottom: 0, width: 0, height: 0 }
          : { ...box, top, bottom: top + 44, width: 96, height: 44 };
      };
    const pill = (mode: string): FakeEl =>
      s.page.document
        .querySelectorAll('input[name="emsMode"]')
        .find((x: FakeEl) => x.value === mode).parent as FakeEl;
    /** Drawn with Uit at this height, the others under it. */
    const draw = (top: number): void => {
      ['off', 'shadow', 'live'].forEach((m, i) =>
        at.set(pill(m), top + 50 * i)
      );
      s.page.tapDue = true;
      s.page.tapLook();
    };
    /** Does a tap at this height, that comes on this mode, do nothing? */
    const lost = (y: number, mode: string): boolean =>
      s.page.tapWrong({ target: pill(mode), clientX: 60, clientY: y });
    // A label is its field.
    for (const m of ['off', 'shadow', 'live'])
      (pill(m) as unknown as { control: FakeEl }).control =
        pill(m).querySelector('input')!;
    return { s, draw, lost };
  }

  it('aimed at Schaduw, and Uit came under the finger: nothing is done', () => {
    const { s, draw, lost } = modes();
    draw(340);
    expect(lost(412, 'shadow')).toBe(false); // nothing moved
    draw(384);
    expect(lost(412, 'off')).toBe(true); // where Schaduw stood
    expect(lost(440, 'shadow')).toBe(true); // where Live stood
    // Long enough to have seen it: then it is meant so.
    s.page.tapWas[0].until -= 500;
    expect(lost(412, 'off')).toBe(false);
  });

  it('a few pixels, or scrolled since: the tap counts', () => {
    const { s, draw, lost } = modes();
    draw(340);
    draw(343);
    expect(lost(365, 'off')).toBe(false);
    draw(390);
    expect(lost(415, 'off')).toBe(true);
    s.page.scrollY = 200;
    expect(lost(415, 'off')).toBe(false);
  });
});
