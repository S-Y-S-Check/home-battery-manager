import { describe, expect, it } from 'vitest';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';
import { read } from './wide-kit';

/**
 * 0.6.4: what the settings page makes of the wide window (settings/wide.js,
 * tested by itself in wide-bridge.test.ts): the button in Homey, the page
 * lent out, and the page in a tab of its own.
 */
const w = (k: string): string => nl(`settings.wide.${k}`);
const html = read('settings/index.html');

interface Host {
  opened: number;
  ended: number;
  state: (s: string, why?: string) => void;
  about: () => { saves?: boolean; exp?: unknown };
}
/** The page in the frame at my.homey.app, with a link we hold ourselves. */
function inHomey(): SettingsPage & { host: Host; note: () => FakeEl } {
  const s = openSettings();
  const host: Host = {
    opened: 0,
    ended: 0,
    state: () => undefined,
    about: () => ({}),
  };
  s.page.HbmWide.canOpen = () => true;
  s.page.HbmWide.host = (o: { state: Host['state']; about: Host['about'] }) => {
    host.state = o.state;
    host.about = o.about;
    return {
      open: () => {
        host.opened++;
        o.state('opening');
      },
      end: () => {
        host.ended++;
        o.state('closed', 'ended');
      },
    };
  };
  s.page.wideDoor(s.homey);
  return { ...s, host, note: () => s.byId('wideNote') };
}
const htmlClass = (s: SettingsPage): string =>
  (s.page.document as { documentElement: FakeEl }).documentElement.className;

describe('the page in Homey', () => {
  it('without my.homey.app around it nothing is added', () => {
    const s = openSettings();
    const body = (s.page.document as { body: FakeEl }).body;
    expect(body.querySelector('.wide-door')).toBeNull();
    expect(body.querySelector('.wide-bar')).toBeNull();
    // The app does not answer in this test (hbm-mute).
    expect(htmlClass(s)).toBe('hbm-mute');
    expect(s.page.WIDE).toBe('frame');
  });

  it('has the button on top, and a press opens the window', () => {
    const s = inHomey();
    const b = s.byId('wideOpen');
    expect(b.textContent).toBe('Open in een breed venster');
    expect(b.className).toContain('hy-nostyle');
    const door = b.parent!;
    const all = door.parent!.children as FakeEl[];
    expect(all.indexOf(door)).toBeLessThan(
      all.indexOf(door.parent!.querySelector('.tabs')!)
    );
    expect(s.note().hidden).toBe(true);
    b.fire('click');
    expect(s.host.opened).toBe(1);
    expect(s.note().textContent).toBe(w('opening'));
  });

  it('no tab after ten seconds: one sentence, and the page goes on', () => {
    const s = inHomey();
    s.byId('wideOpen').fire('click');
    s.timeouts();
    expect(s.note().textContent).toBe(w('no_tab'));
    expect(s.byId('wideLent').hidden).toBe(true);
    s.asked.length = 0;
    s.intervals();
    expect(s.asked).toContain('GET /ems/shadow');
  });

  it('changes that are not saved come first', () => {
    const s = inHomey();
    s.page.dirtyTab = 'settings';
    s.byId('wideOpen').fire('click');
    expect(s.host.opened).toBe(0);
    expect(s.note().textContent).toBe(w('unsaved'));
    s.page.dirtyTab = null;
    s.byId('wideOpen').fire('click');
    expect(s.host.opened).toBe(1);
  });

  it('while a tab is linked it says so and asks nothing for itself', () => {
    const s = inHomey();
    s.page.showTab(s.homey, 'schedule'); // the group, every 30 s
    s.byId('wideOpen').fire('click');
    s.host.state('connected');
    expect(s.byId('wideLent').hidden).toBe(false);
    expect(s.byId('wideLent').textContent).toContain(w('lent_text'));
    expect(htmlClass(s)).toContain('hbm-lent');
    s.timeouts();
    s.asked.length = 0;
    s.intervals();
    s.intervals();
    expect(s.asked).toEqual([]);
  });

  it('Eenvoudig or Uitgebreid chosen in the tab counts here as well', () => {
    const s = inHomey();
    s.byId('wideOpen').fire('click');
    s.host.state('connected');
    s.settings.pageLevel = 'simple';
    s.byId('wideStop').fire('click');
    expect(htmlClass(s)).toContain('hbm-simple');
  });

  it('the stop button gives the page back, with everything read again', () => {
    const s = inHomey();
    s.page.showTab(s.homey, 'settings');
    s.page.planDefs = [{ old: true }];
    s.byId('wideOpen').fire('click');
    s.host.state('connected');
    s.asked.length = 0;
    s.byId('wideStop').fire('click');
    expect(s.host.ended).toBe(1);
    expect(s.byId('wideLent').hidden).toBe(true);
    expect(htmlClass(s)).not.toContain('hbm-lent');
    expect(s.asked).toContain('GET /plan/settings');
    s.page.showTab(s.homey, 'overview');
    s.asked.length = 0;
    s.intervals();
    expect(s.asked).toContain('GET /ems/shadow');
  });

  it('a tab that is gone may come back after F5: wait a moment', () => {
    const s = inHomey();
    s.byId('wideOpen').fire('click');
    s.host.state('connected');
    s.host.state('closed');
    expect(s.byId('wideLent').hidden).toBe(false);
    s.host.state('connected');
    s.timeouts();
    expect(s.byId('wideLent').hidden).toBe(false);
    s.host.state('closed');
    s.timeouts();
    expect(s.byId('wideLent').hidden).toBe(true);
  });

  describe('0.6.7: in the web app on the home network', () => {
    const atHome = async (why: string | null): Promise<SettingsPage> => {
      const s = openSettings();
      s.page.HbmWide.atHome = () => Promise.resolve(why);
      s.page.HbmWide.host = () => ({ open: () => undefined });
      s.page.wideDoor(s.homey);
      await new Promise(r => setImmediate(r));
      return s;
    };
    const doors = (s: SettingsPage): FakeEl[] =>
      (s.page.document as { body: FakeEl }).body.querySelectorAll('.wide-door');

    it('the button, once this browser gets at the https name', async () => {
      const s = await atHome('yes');
      expect(doors(s)).toHaveLength(1);
      expect(s.byId('wideOpen').textContent).toBe(w('open'));
      expect(() => s.byId('wideHome')).toThrow();
    });

    it.each(['reach', 'address'])(
      'no button but a line, and the way to my.homey.app (%s)',
      async why => {
        const s = await atHome(why);
        expect(doors(s)).toHaveLength(1);
        expect(() => s.byId('wideOpen')).toThrow();
        expect(s.byId('wideHome').textContent).toBe(w(`home_${why}`));
        expect(w(`home_${why}`)).toContain('my.homey.app');
        const urls: string[] = [];
        (s.homey as { openURL?: (u: string) => void }).openURL = u =>
          void urls.push(u);
        const go = s.byId('wideGo');
        expect(go.className).toContain('hy-nostyle');
        expect(go.textContent).toBe('Naar my.homey.app');
        go.fire('click');
        expect(urls).toEqual(['https://my.homey.app/']);
      }
    );

    it('nothing at all where a wide window makes no sense', async () => {
      expect(doors(await atHome(null))).toEqual([]);
    });
  });

  it('charts keep the width of a phone, whatever the window says', () => {
    const s = openSettings();
    for (const width of [375, 480, 1440]) {
      s.page.innerWidth = width;
      for (const cols of [0, 1, 2]) expect(s.page.chartW(cols)).toBe(360);
    }
  });
});

/** The page in a tab of its own, as if the link is there. */
function inTab(width = 1440): SettingsPage {
  const s = openSettings({ tab: width });
  s.page.wideState = 'connected';
  s.page.wideBegin(s.homey);
  return s;
}
const bar = (s: SettingsPage): string => s.byId('wideBar').textContent;
/** Is a press on this stopped before the page gets it? */
function stops(s: SettingsPage, target: FakeEl): boolean {
  let n = 0;
  const no = (): number => n++;
  s.page.wideStopped({
    target,
    preventDefault: no,
    stopImmediatePropagation: no,
  });
  return n === 2;
}

describe('the page in a tab of its own', () => {
  it('opened by hand: a sentence and nothing else', async () => {
    const s = openSettings({ tab: 1440 });
    // homey.js of the tab says "ready": that is not a Homey.
    s.page.onHomeyReady(s.homey);
    await new Promise(r => setImmediate(r));
    expect(s.byId('wideShut').textContent).toBe(
      s.page.HbmWide.SAY.nl.no_number
    );
    expect(s.asked).toEqual([]);
    expect(s.byId('overview').children).toEqual([]);
    // 0.7.0: not even the tabs are drawn.
    const body = (s.page.document as { body: FakeEl }).body;
    expect(body.querySelector('.tabs')!.children).toEqual([]);
  });

  it('0.7.0: tells the link which texts it is drawn with', () => {
    // Every text in the page itself; all are in the app of now, and some of
    // them were not in the app before it: so a frame of then does not fit.
    let needs: string[] = [];
    const s = openSettings({ tab: 1440 });
    s.page.HbmWide.tab = (o: { needs: () => string[] }) => {
      needs = [...o.needs()];
      return { connect: () => Promise.reject(new Error('other_page')) };
    };
    s.page.wideStart();
    expect(needs.length).toBeGreaterThan(150);
    expect(needs).toContain('settings.shell.setup_intro');
    expect(needs.filter(k => nl(k) === k)).toEqual([]);
  });

  it('linked: the page itself, with a line about the link', () => {
    const s = inTab();
    expect(() => s.byId('wideShut')).toThrow();
    expect(bar(s)).toBe(w('connected') + w('connected_text'));
    expect(s.byId('tabbtn-overview').textContent).toBe(
      nl('settings.tab_overview')
    );
    expect((s.page.document as { title: string }).title).toBe(
      nl('settings.title')
    );
    expect(
      (s.page.document as { body: FakeEl }).body.querySelector('.wide-door')
    ).toBeNull();
    s.page.wideState = 'asleep';
    s.page.wideSay(s.homey);
    expect(bar(s)).toBe(w('asleep') + w('asleep_text'));
  });

  it('begins at the tab that was open in Homey', () => {
    const s = openSettings({ tab: 1440 });
    (s.homey as { wideTab?: string }).wideTab = 'report';
    s.page.wideState = 'connected';
    s.page.wideBegin(s.homey);
    expect(s.page.activeTab).toBe('report');
  });

  it.each([
    ['homey_closed', 'why_homey_closed', true],
    ['page_closed', 'why_homey_closed', true],
    ['ended', 'why_ended', true],
    ['replaced', 'why_replaced', false],
  ])('link gone (%s): why, and what to do', (why, text, go) => {
    const s = inTab();
    s.page.wideState = 'gone';
    s.page.wideWhy = why;
    s.page.wideSay(s.homey);
    expect(bar(s)).toBe(w('gone') + w(text) + (go ? w('gone_text') : ''));
    // 0.7.0: a tap that was on its way is not something typed that stays:
    // the line at the bottom tells of it (change-page.test.ts).
    const { busy } = s.page.chg;
    s.page.chg.busy = () => true;
    s.page.wideSay(s.homey);
    expect(bar(s)).not.toContain(w('gone_typed'));
    s.page.chg.busy = busy;
    s.page.dirtyTab = 'settings';
    s.page.wideSay(s.homey);
    if (go) expect(bar(s)).toContain(w('gone_typed'));
  });

  it('link gone: no questions any more, and buttons only point at the line', () => {
    const s = inTab();
    s.asked.length = 0;
    s.intervals();
    expect(s.asked).not.toEqual([]);
    s.page.wideState = 'gone';
    s.page.wideWhy = 'ended';
    s.page.wideSay(s.homey);
    s.asked.length = 0;
    s.intervals();
    expect(s.asked).toEqual([]);
    expect(stops(s, s.byId('psReset'))).toBe(true);
    expect(s.byId('wideBar').className).toContain('wide-look');
    expect(htmlClass(s)).toContain('hbm-gone');
    s.page.wideState = 'connected';
    expect(stops(s, s.byId('psReset'))).toBe(false);
  });

  it('link gone: a pill or a tick does not change either, a list is locked', () => {
    const s = inTab();
    const doc = s.page.document as { body: FakeEl };
    const off = doc.body.querySelector('input[value="off"]')!;
    const pill = s.page.el('label', null, 'pill') as FakeEl & {
      control?: FakeEl;
    };
    pill.control = off; // as a browser says it
    const typed = s.page.el('label') as typeof pill;
    typed.control = s.byId('locInput');
    const list = s.byId('schBase');
    // Linked: everything goes on as always.
    for (const x of [off, pill, s.byId('emsNoOther'), typed])
      expect(stops(s, x)).toBe(false);
    expect(list.disabled).toBe(false);
    for (const why of ['homey_closed', 'replaced']) {
      list.disabled = false;
      s.page.wideState = 'gone';
      s.page.wideWhy = why;
      s.page.wideSay(s.homey);
      for (const x of [off, pill, s.byId('emsNoOther')])
        expect(stops(s, x)).toBe(true);
      // What was typed can still be picked up and copied.
      for (const x of [typed, s.byId('locInput'), s.byId('overview')])
        expect(stops(s, x)).toBe(false);
      expect(list.disabled).toBe(true);
    }
  });

  it('F5 or closing with something typed: the browser asks first', () => {
    const s = openSettings({ tab: 1440, askOpen: true });
    const on: Record<string, (ev: object) => void> = {};
    s.page.addEventListener = (type: string, f: (ev: object) => void) =>
      (on[type] = f);
    s.page.wideState = 'connected';
    s.page.wideBegin(s.homey);
    const asks = (): boolean => {
      let stopped = false;
      on.beforeunload!({ preventDefault: () => (stopped = true) });
      return stopped;
    };
    expect(asks()).toBe(false);
    s.page.dirtyTab = 'settings';
    expect(asks()).toBe(true);
    s.page.dirtyTab = null;
    // Save was pressed and the page asks: nothing is saved yet.
    const ask = (opts?: object): void =>
      s.page.askInPage(s.homey, 'q', () => undefined, null, 'yes', opts);
    ask({ bar: true });
    expect(asks()).toBe(true);
    s.page.askOpen.answer(false);
    ask(); // a question about something else
    expect(asks()).toBe(false);
    // Back from the memory of the browser: that start is not asked.
    s.page.dirtyTab = 'settings';
    on.pagehide!({});
    expect(asks()).toBe(false);
    // In Homey and on a phone the page does not mix in this at all.
    expect(html.match(/'beforeunload'/g)).toHaveLength(1);
  });

  it('link gone while Save asks: what was changed is not saved', () => {
    const s = openSettings({ tab: 1440, askOpen: true });
    s.page.wideState = 'connected';
    s.page.wideBegin(s.homey);
    s.page.askInPage(s.homey, 'q', () => undefined, null, 'yes', { bar: true });
    s.page.wideState = 'gone';
    s.page.wideWhy = 'homey_closed';
    s.page.wideSay(s.homey);
    expect(s.page.dirtyTab).toBeNull();
    expect(bar(s)).toContain(w('gone_typed'));
  });

  it('out of sight it asks nothing', () => {
    const s = inTab();
    (s.page.document as { hidden: boolean }).hidden = true;
    s.asked.length = 0;
    s.intervals();
    expect(s.asked).toEqual([]);
    (s.page.document as { hidden: boolean }).hidden = false;
    s.intervals();
    expect(s.asked).toContain('GET /ems/shadow');
  });

  it('charts are as wide as their card', () => {
    const at = (width: number, cols: number): number => {
      const s = openSettings({ tab: width });
      return s.page.chartW(cols) as number;
    };
    expect(at(700, 1)).toBe(360);
    expect(at(1024, 1)).toBe(526);
    expect(at(1024, 2)).toBe(526); // one card on a row there
    expect(at(1440, 1)).toBe(834);
    expect(at(1440, 2)).toBe(401);
    expect(at(1920, 1)).toBe(988);
    expect(at(3000, 1)).toBe(988);
    expect(at(1920, 0)).toBe(360);
  });

  it('a file is one click, a report too, with a button to print', () => {
    const hint = (s: SettingsPage): string => s.page.downloadHint(s.homey);
    expect(hint(inTab())).toBe(nl('settings.db.download_hint_wide'));
    expect(hint(openSettings())).toBe(nl('settings.db.download_hint'));

    const s = inTab();
    const box = s.page.el('div') as FakeEl;
    s.page.repPrint(s.homey, box, 'blob:x');
    const b = box.querySelector('button')!;
    expect(b.textContent).toBe('Afdrukken of bewaren als PDF');
    // The report opens in its own tab; printed once it is there.
    const did: string[] = [];
    const doc = { readyState: 'loading' };
    const win = {
      closed: false,
      document: doc,
      location: { href: 'about:blank' },
      opener: {} as object | null,
      focus: () => did.push('focus'),
      print: () => did.push('print'),
    };
    s.page.open = (u: string, n: string) => (did.push(`${u} ${n}`), win);
    b.fire('click');
    // A website opened there later has no way back to this page.
    expect(win.opener).toBeNull();
    s.timeouts();
    expect(did).toEqual(['blob:x _blank']);
    doc.readyState = 'complete';
    s.timeouts();
    expect(did).toHaveLength(1); // still the empty page
    win.location.href = 'blob:x';
    s.timeouts();
    expect(did).toEqual(['blob:x _blank', 'focus', 'print']);
    s.page.open = () => null;
    b.fire('click');
    expect(box.textContent).toContain(nl('settings.report.print_no'));
  });
});

// 0.7.7 (M186): an export was a right click away.
describe('an export saved at one click', () => {
  const ASKED = { table: 'quarter', from: '2026-12-28', to: '2027-01-02' };
  /** The test page has the list without its lines. */
  const tables = (s: SettingsPage): void => {
    for (const k of ['day', 'quarter']) {
      const o = s.page.el('option', k) as FakeEl;
      o.value = k;
      s.byId('exportTable').appendChild(o);
    }
  };
  const fill = (s: SettingsPage, x = ASKED): void => {
    tables(s);
    s.byId('exportTable').value = x.table;
    s.byId('exportFrom').value = x.from;
    s.byId('exportTo').value = x.to;
  };
  /** The app answers in two parts; what the page saved lands in `files`. */
  const answers = (s: SettingsPage): { asked: string[]; files: string[] } => {
    const asked: string[] = [];
    const files: string[] = [];
    for (const k of [0, 1])
      s.api[`GET /export/quarter/2026-12-28/2027-01-02/${k}`] = () => {
        asked.push(String(k));
        return {
          csv: `part${k}\n`,
          rows: 1,
          parts: 2,
          truncated: false,
          fileName: 'quarter.csv',
        };
      };
    s.page.URL = { createObjectURL: () => 'blob:1' };
    s.page.Blob = class {
      constructor(readonly parts: string[]) {}
    };
    const body = (s.page.document as { body: FakeEl }).body;
    const add = body.appendChild.bind(body);
    body.appendChild = ((x: FakeEl) => {
      const a = x as unknown as { download?: string; click: () => void };
      if (a.download) a.click = () => void files.push(a.download!);
      return add(x);
    }) as typeof body.appendChild;
    return { asked, files };
  };

  it('in the wide window: made and saved on the spot', () => {
    const s = inTab();
    const { asked, files } = answers(s);
    fill(s);
    expect(s.byId('exportSave').hidden).toBe(false);
    s.byId('exportSave').fire('click');
    expect(asked).toEqual(['0', '1']);
    expect(files).toEqual(['quarter.csv']);
    const box = s.byId('exportResult');
    expect(box.textContent).toContain(nl('settings.db.export_saved'));
    expect(box.querySelector('textarea')!.value).toBe('part0\npart1\n');
    // The old button shows it, and saves nothing by itself.
    s.byId('exportBtn').fire('click');
    expect(files).toHaveLength(1);
    expect(box.textContent).not.toContain(nl('settings.db.export_saved'));
  });

  it('in Homey: the wide window gets the table and the days, once', () => {
    const s = inHomey();
    const { asked } = answers(s);
    fill(s);
    expect(s.byId('exportSave').hidden).toBe(false);
    s.byId('exportSave').fire('click');
    expect(s.host.opened).toBe(1);
    expect(s.host.about().exp).toEqual(ASKED);
    expect(asked).toEqual([]); // that window asks, not this one
    expect(s.byId('exportResult').textContent).toBe(
      nl('settings.db.export_there')
    );
    // The browser stopped that tab: said here too, not only at the top.
    s.timeouts();
    expect(s.byId('exportResult').textContent).toBe(w('no_tab'));
    s.host.state('connected');
    expect(s.host.about().exp).toBeNull(); // not again after F5 there
    // Opened by its own button: no file.
    s.host.state('closed', 'ended');
    s.byId('wideOpen').fire('click');
    expect(s.host.about().exp).toBeNull();
  });

  it('pressed twice while it is being made: one file', () => {
    const s = inTab();
    const { files } = answers(s);
    fill(s);
    const wait: Array<() => void> = [];
    const api = (s.homey as { api: (...x: unknown[]) => void }).api;
    (s.homey as { api: unknown }).api = (...x: unknown[]) =>
      void wait.push(() => api.apply(s.homey, x));
    const press = s.byId('exportSave') as FakeEl & { disabled?: boolean };
    press.fire('click');
    expect(press.disabled).toBe(true); // a browser gives no click then
    while (wait.length) wait.shift()!();
    expect(files).toHaveLength(1);
    expect(press.disabled).toBe(false);
  });

  it('something not saved yet: says so, and opens nothing', () => {
    const s = inHomey();
    fill(s);
    s.page.dirtyTab = 'settings';
    s.byId('exportSave').fire('click');
    expect(s.host.opened).toBe(0);
    expect(s.byId('exportResult').textContent).toBe(w('unsaved'));
  });

  it('that window makes it by itself; never for what is not a table or a day', () => {
    const begin = (exp: unknown): { asked: string[]; files: string[] } => {
      const s = openSettings({ tab: 1440 });
      const got = answers(s);
      tables(s);
      (s.homey as { wideExport?: unknown }).wideExport = exp;
      Object.assign(s.byId('exportResult'), { scrollIntoView: () => 0 });
      s.page.wideState = 'connected';
      s.page.wideBegin(s.homey);
      return got;
    };
    expect(begin(ASKED)).toEqual({ asked: ['0', '1'], files: ['quarter.csv'] });
    for (const exp of [
      null,
      undefined,
      {},
      { ...ASKED, table: 'password' },
      { ...ASKED, from: '../../x' },
      { ...ASKED, to: '2027-01-02/0?x=1' },
    ])
      expect(begin(exp)).toEqual({ asked: [], files: [] });
  });

  it('not on a phone, and not where no wide window opens', () => {
    expect(openSettings().byId('exportSave').hidden).toBe(true);
    const s = openSettings();
    s.page.location = { href: '/settings/index.html?webview=1' };
    s.page.exportDoor();
    expect(s.byId('exportSave').hidden).toBe(true);
  });
});

describe('the style of the wide window', () => {
  const from = html.indexOf('<style id="wideCss"');
  const block = html.slice(from, html.indexOf('</style>', from));
  const css = block
    .slice(block.indexOf('>') + 1)
    .replace(/\/\*[\s\S]*?\*\//g, '');

  it('is only there from 900 px', () => {
    expect(
      block.startsWith('<style id="wideCss" media="(min-width: 900px)">')
    ).toBe(true);
  });

  it('only holds for the page in its own tab', () => {
    const heads: string[] = [];
    let start = 0;
    for (let i = 0; i < css.length; i++) {
      if (css[i] === '{') heads.push(css.slice(start, i).trim());
      if (css[i] === '{' || css[i] === '}' || css[i] === ';') start = i + 1;
    }
    const rules = heads.filter(h => !h.startsWith('@'));
    expect(rules.length).toBeGreaterThan(50);
    // A comma between two selectors, not one inside :is() or :not().
    const parts = rules.flatMap(r =>
      r.split(/,(?![^(]*\))/).map(x => x.trim())
    );
    expect(parts.filter(p => !/^(html)?\.hbm-tab\b/.test(p))).toEqual([]);
    expect([...css].filter(c => c === '{').length).toBe(
      [...css].filter(c => c === '}').length
    );
  });

  it('knows the sizes the charts count with', () => {
    expect(css).toContain('width: 232px;');
    expect(css).toContain('max-width: 1360px;');
    expect(css).toContain('@media (min-width: 1180px)');
    expect(html).toContain('var WIDE_NAV = 232;');
    expect(html).toContain('var WIDE_MAX = 1360;');
    expect(html).toContain('var WIDE_TWO = 1180;');
  });

  it('what works at one tap does not move when a fold or a question opens', () => {
    // Two balanced columns would even out again; these are two real ones, with
    // the strategy and the reserve under the mode (it was empty there).
    expect(css).toMatch(/#steerCard \{\s*display: contents;/);
    expect(css).toMatch(/#steerFine \{\s*grid-column: 2;/);
    expect(css).toMatch(/#steerFineTitle \{\s*grid-column: 2;/);
    expect(css).toMatch(/\.steer-mode,\s*#schBaseTitle,\s*#schBaseCard,/);
    // The last round: the other choices have a card of their own, last.
    const card = html.slice(html.indexOf('id="steerFine"'));
    const upTo = card.slice(0, card.indexOf('</section>'));
    expect(upTo.match(/class="row ux3-choice"/g)).toHaveLength(1);
  });

  it('gone: the tabs in the left column look it too', () => {
    // The column has its own look for a button (opacity 1).
    expect(html).toMatch(
      /\.hbm-gone body :is\(.*\{\s*opacity: 0\.45 !important;/
    );
  });

  it('the rest of the page has no rule for it but the first moments', () => {
    const first = html.slice(html.indexOf('<style>'), html.indexOf('</style>'));
    expect(
      first.match(/\.hbm-(tab|wait|lent|gone)[^{]*/g)?.map(x => x.trim())
    ).toEqual([
      '.hbm-lent body > :not(.wide-lent)',
      '.hbm-wait body > :not(.wide-shut)',
      ".hbm-gone body :is(button, .pill, [type='radio'], [type='checkbox'])",
      '.hbm-tab body *',
    ]);
  });
});
