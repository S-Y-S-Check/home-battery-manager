import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { FakeEl, nl, openSettings } from './page-runner';

/**
 * 0.7.0, round 3, where its three parts meet: nothing moves under a finger,
 * Vandaag and Sturing, costs and Instellen. Each was right by itself; this is
 * what only shows with all of them in one page.
 */

const html = readFileSync('settings/index.html', 'utf8');
/** The rules of the page for a screen of at most `px` wide, as one text. */
const upTo = (px: number): string =>
  [...html.matchAll(/@media \(max-width: (\d+)px\) \{([\s\S]*?)\n {6}\}/g)]
    .filter(m => Number(m[1]) >= px)
    .map(m => m[2])
    .join('\n');

describe('the line at the top of a sheet, with Uitgebreid on a phone', () => {
  // One part made it one line of a fixed height, the other put a second button
  // in it: at 360 px "Alles uitklappen" lay over the time.
  it('gives up words, and keeps them for who hears the page', () => {
    const s = openSettings({ nested: true });
    for (const [id, key] of [
      ['shAllOpen', 'all_open'],
      ['shAllGo', 'all_close'],
    ] as const) {
      const button = s.byId(id);
      expect(button.textContent).toBe(nl(`settings.help.${key}`));
      expect(button.querySelector('.sh-all-w')!.textContent).toBe('Alles ');
    }
    // Which words where; whether they fit is measured in a browser
    // (tools/pagina-app/bovenrij.cjs).
    expect(upTo(480)).toMatch(/#shAll:not\(\[hidden\]\)\) #refreshed >/);
    expect(upTo(480)).not.toContain('#shAllGo > .sh-all-w');
    expect(upTo(420)).toContain('#shAllGo > .sh-all-w');
    expect(upTo(420)).not.toContain('#shAllOpen > .sh-all-w');
    // 375 px too: with the margin of the page the time lay 3.5 px under it.
    expect(upTo(395)).toContain('#shAllOpen > .sh-all-w');
    for (const rule of upTo(395).match(/sh-all-w \{[^}]*\}/g)!)
      expect(rule).not.toMatch(/display: none|visibility/);
  });
});

describe('the search on Hulp, on a Homey that takes seconds', () => {
  type Done = (err: string | null, v?: unknown) => void;
  type Ask = (m: string, u: string, b: unknown, done: Done) => void;
  /** Hulp with "Groep van de accu" found; from now on the app is slow. */
  function open() {
    const out: Array<() => void> = [];
    let slow = false;
    const s = openSettings({
      nested: true,
      first: page => {
        page.settings.pageLevel = 'full';
        page.api['GET /ems/shadow'] = () => ({ status: null, report: null });
        page.api['GET /group'] = () => ({ settings: null, plugs: [] });
        page.page.i18nStrings = JSON.parse(
          readFileSync('locales/nl.json', 'utf8')
        ) as object;
        const homey = page.homey as { api: Ask };
        const api = homey.api.bind(homey);
        homey.api = (m, u, b, done) => {
          const go = (): void => api(m, u, b, done);
          if (slow) out.push(go);
          else go();
        };
      },
    });
    s.page.showTab(s.homey, 'help');
    const field = s.byId('fiText');
    field.value = nl('settings.group.title');
    field.fire('input');
    const hit = s
      .byId('fiHits')
      .querySelectorAll('button')
      .find(b => b.attrs['data-find'] === 'place fuse group.title')!;
    s.timeouts();
    slow = true;
    // Of what the page puts off from now on, only the short waits come: a
    // sheet that is slow to come in shows after seconds all the same.
    let later: Array<{ f: () => void; ms: number }> = [];
    s.page.setTimeout = (f: () => void, ms = 0) => later.push({ f, ms });
    s.page.clearTimeout = () => undefined;
    const doc = s.page.document as { body: FakeEl; documentElement: FakeEl };
    return {
      s,
      hit,
      soon: () => {
        const now = later.filter(x => x.ms <= 200);
        later = later.filter(x => x.ms > 200);
        now.forEach(x => x.f());
      },
      answer: () => {
        while (out.length) out.shift()!();
      },
      lit: () => doc.body.querySelectorAll('.fi-lit').length,
      waits: () => doc.documentElement.classList.contains('hbm-unread'),
    };
  }

  // A sheet that is not read yet stands out of sight. The light went on in
  // there, and was out again by the time the sheet showed; the page stood at
  // the top of it.
  it('the light waits until the sheet is there', () => {
    const { s, hit, soon, answer, lit, waits } = open();
    hit.fire('click');
    expect(s.page.activeTab).toBe('fuse');
    for (let i = 0; i < 4; i++) {
      soon();
      expect([waits(), lit()]).toEqual([true, 0]);
    }
    expect(s.byId('fiGone').hidden).toBe(true); // nor that it is not there
    answer();
    expect(waits()).toBe(false);
    soon();
    expect(lit()).toBeGreaterThan(0);
  });

  it('back on Hulp the keyboard is at the result, once Hulp shows', () => {
    const { s, hit, soon, answer, waits } = open();
    // Left before Hulp itself was read: then it waits, too.
    (s.page.sheetRead as Record<string, boolean>).help = false;
    hit.fire('click');
    s.byId('fiBack').fire('click');
    expect(s.page.activeTab).toBe('help');
    hit.focused = false;
    soon();
    expect([waits(), hit.focused]).toEqual([true, false]);
    answer();
    expect(waits()).toBe(false);
    soon();
    expect(hit.focused).toBe(true);
  });
});

describe('"Naar het weekrapport", on a Homey that takes seconds', () => {
  // It asks three things one after the other; the page went there again only
  // at fixed moments, the last one after ten seconds.
  it('the page goes there as soon as the report is drawn', () => {
    const s = openSettings({ nested: true });
    s.api['GET /report/list/all'] = () => ({ ok: true, weeks: [], months: [] });
    let seen = 0;
    const out = s.byId('repOut') as FakeEl & { scrollIntoView?: () => void };
    out.scrollIntoView = () => {
      seen += 1;
    };
    Object.assign(s.page.HbmReport as object, {
      tree: () => [],
      toText: () => '',
      toDom: () => new FakeEl('div'),
      doc: () => '',
    });
    s.page.showTab(s.homey, 'report');
    s.page.ovJump('repOut');
    const before = seen;
    s.page.showReport(s.homey, {}, { lang: 'nl' });
    expect(out.children.length).toBeGreaterThan(0);
    expect(seen).toBe(before + 1);
    // He touched the page meanwhile: he stays where he is.
    s.page.ovJump('repOut');
    s.window('wheel');
    const then = seen;
    s.page.showReport(s.homey, {}, { lang: 'nl' });
    expect(seen).toBe(then);
  });
});
