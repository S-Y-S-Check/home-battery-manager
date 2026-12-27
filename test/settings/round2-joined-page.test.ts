import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, round 2, where the three parts meet: Vandaag and the faults, Inzicht
 * and Instellen, one style with Eenvoudig. Each was right by itself; this is
 * what only shows with all of them in one page.
 */

const html = readFileSync('settings/index.html', 'utf8');
type Done = (err: string | null, v?: unknown) => void;

/** The page with a Homey whose settings come when the test says so. */
function slow(level?: string) {
  const held: Array<(err?: string) => void> = [];
  const s = openSettings({
    nested: true,
    first: page => {
      if (level !== undefined) page.settings.pageLevel = level;
      // The app itself is there, and quick.
      page.api['GET /ems/shadow'] = () => ({ status: null, report: null });
      const homey = page.homey as { get: (k: string, done: Done) => void };
      const get = homey.get.bind(homey);
      homey.get = (k, done) =>
        k === 'pageLevel'
          ? void held.push(err => (err ? done(err) : get(k, done)))
          : get(k, done);
    },
  });
  return { s, answer: (err?: string) => held.splice(0).forEach(h => h(err)) };
}
const waits = (s: SettingsPage): boolean =>
  s.byId('shLevel').getAttribute('data-wait') === '1';
const on = (s: SettingsPage): string | null =>
  s.byId('shLevel').getAttribute('aria-checked');

describe('the switch at the top, on a slow Homey', () => {
  it('shows no state before it is read, as the switches on Sturing', () => {
    const { s, answer } = slow('simple');
    expect(waits(s)).toBe(true);
    expect(html).toMatch(
      /input\[data-wait='1'\],\s*\.sh-switch\[data-wait='1'\] \{\s*visibility: hidden;/
    );
    answer();
    expect(waits(s)).toBe(false);
    expect(on(s)).toBe('false');
  });
  it('a fault: it is there to choose with; no answer: it never guesses', () => {
    const fault = slow();
    fault.answer('Timeout');
    expect(waits(fault.s)).toBe(false);
    // It said Uitgebreid after five seconds, to who has Eenvoudig.
    const { s, answer } = slow('simple');
    s.timeouts();
    expect(waits(s)).toBe(true);
    s.page.showTab(s.homey, 'view');
    expect(
      s
        .byId('lvPick')
        .querySelectorAll('button')
        .map(b => b.getAttribute('aria-pressed'))
    ).toEqual(['false', 'false']);
    answer();
    expect(waits(s)).toBe(false);
    expect(on(s)).toBe('false');
  });
  it('chosen elsewhere on the page in the meantime: known from then on', () => {
    const { s, answer } = slow('full');
    s.page.showTab(s.homey, 'view');
    s.byId('lvPick').querySelectorAll('button')[0]!.fire('click');
    expect(waits(s)).toBe(false);
    expect(on(s)).toBe('false');
    answer();
    expect(on(s)).toBe('false');
  });
  it('read once: the same question later hides nothing', () => {
    const { s, answer } = slow('simple');
    answer();
    s.page.showTab(s.homey, 'view');
    expect(waits(s)).toBe(false);
  });
});

describe('the sheets, on a slow Homey', () => {
  const unread = (s: SettingsPage): boolean =>
    (
      s.page.document as { documentElement: FakeEl }
    ).documentElement.classList.contains('hbm-unread');

  it('wait till it is known, and do not begin with the long version', () => {
    const { s, answer } = slow('simple');
    for (const x of ['setup', 'schedule', 'prices']) {
      s.page.showTab(s.homey, x);
      expect(unread(s), x).toBe(true);
      expect(s.byId('shWait').hidden, x).toBe(false);
    }
    expect(html).toMatch(/\.hbm-unread section\.sheet > \*,/);
    answer();
    expect(unread(s)).toBe(false);
    expect(s.byId('shWait').hidden).toBe(true);
  });
  it('Vandaag too: one line that says so, till all is in', () => {
    const { s, answer } = slow('simple');
    expect(s.page.activeTab).toBe('overview');
    expect(s.byId('shWait').hidden).toBe(false);
    answer();
    expect(s.byId('shWait').hidden).toBe(true);
  });
  it('no longer than five seconds: Uit can always be chosen', () => {
    const { s, answer } = slow('full');
    s.page.showTab(s.homey, 'schedule');
    s.timeouts();
    expect(unread(s)).toBe(false);
    expect(s.byId('shWait').hidden).toBe(true);
    const parts = (): boolean[] =>
      s
        .byId('tab-schedule')
        .querySelectorAll('.sh-part')
        .map(x => x.open);
    expect(parts().length).toBeGreaterThan(3);
    expect(parts()).toContain(false);
    answer();
    expect(parts()).not.toContain(false);
  });
  it('Instellen says nothing of the level till then', () => {
    const { s, answer } = slow('simple');
    s.page.showTab(s.homey, 'setup');
    s.page.setupDraw(s.homey);
    const line = (): string => s.byId('tabbtn-view').textContent;
    expect(line()).not.toMatch(/Uitgebreid,|Eenvoudig,/);
    answer();
    s.page.setupDraw(s.homey);
    expect(line()).toContain('Eenvoudig,');
  });
});

describe('one look and one word for the same thing', () => {
  it('"Even geduld …" is one text, in both languages', () => {
    for (const lang of ['nl', 'en']) {
      const all = JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as {
        settings: Record<string, Record<string, string>>;
      };
      const same = Object.entries(all.settings).flatMap(([group, texts]) =>
        Object.entries(texts)
          .filter(([, v]) => v === all.settings.notice!.wait)
          .map(([k]) => `${group}.${k}`)
      );
      expect(same).toEqual(['notice.wait']);
    }
    // 0.7.2: not "Even laden …": beside the battery that reads as charging.
    expect(nl('settings.notice.wait')).toBe('Even geduld …');
  });
  it('the small links on Vandaag are those of the other sheets', () => {
    // One rule for the look; the line of Vandaag only keeps each in one piece.
    expect(html).toMatch(/\bbutton\.in-link \{[^}]*min-height: 44px;/);
    expect(html).toMatch(
      /\.td-jumps button\.in-link \{\s*font-family: inherit;\s*white-space: nowrap;\s*\}/
    );
    expect(html).not.toContain('td-jump ');
  });
  it('Costs in English: three lines in a day stay off those of the next', () => {
    // "€ 0.43", "more", "expensive", since the letters are 14 px everywhere.
    // The room is around those lines, not around the day: two lines of Dutch
    // stay within the 44 px it has.
    expect(html).toMatch(/\.sheet \.dr-diff \{\s*padding: 4px 0;/);
  });
  it('Costs: the stroke of “zonder accu” stands beside its words', () => {
    // On a narrow phone it stood alone on a line, with the words under it.
    expect(html).toContain("el('div', null, 'dr-legend dr-one muted')");
    expect(html).toMatch(
      /\.dr-legend\.dr-one \{\s*flex-wrap: nowrap;\s*align-items: flex-start;/
    );
  });
  it('the refresh line without a time does not begin with a gap', () => {
    expect(html).toMatch(
      /#refreshBar\[hidden\],\s*#refreshed:empty \{\s*display: none;/
    );
  });
});

describe('the drawing of the efficiency on Hulp', () => {
  it('the label stays off the line it is about, with the larger letters', () => {
    const s = openSettings({ nested: true });
    const pics = s.page.HELP_PICTURES as Record<
      string,
      (homey: unknown) => FakeEl
    >;
    const drawing = pics.rte!(s.homey);
    const label = drawing
      .querySelectorAll('text')
      .find(x => x.textContent === nl('settings.helppic.rte_slow'))!;
    const at = (name: string): number => Number(label.getAttribute(name));
    // From C, where the charging begins, to where it goes slower.
    const line = drawing
      .querySelectorAll('polyline')[0]!
      .getAttribute('points')!
      .split(' ')
      .map(x => x.split(',').map(Number) as [number, number]);
    const [from, to] = [line[3]!, line[4]!];
    const xAt = (y: number): number =>
      from[0] + ((y - from[1]) / (to[1] - from[1])) * (to[0] - from[0]);
    // It ends left of the line, at the foot of its letters as well.
    expect(label.getAttribute('text-anchor')).toBe('end');
    expect(at('x')).toBeLessThan(xAt(at('y') + 2) - 1);
  });
});
