import { describe, expect, it } from 'vitest';
import { openSettings, type FakeEl, type SettingsPage } from './page-runner';

/**
 * P20 (owner: "open delen blijven open als je terugkomt"). The tab the user
 * leaves folds up (foldTab in settings/index.html): the folds he opened
 * close, a fold open by default opens again, a fold marked data-keep stays
 * as it is, the enlarged widget examples go back to small and the page goes
 * to the top. Pressing the tab that is already open changes nothing; a jump
 * to a part of another tab still opens its target.
 */

function page(): SettingsPage & { scrolls: Array<[number, number]> } {
  const s = openSettings({ nested: true }) as SettingsPage & {
    scrolls: Array<[number, number]>;
  };
  s.scrolls = [];
  s.page.scrollTo = (x: number, y: number) => s.scrolls.push([x, y]);
  return s;
}
const go = (s: SettingsPage, tab: string): void => s.page.showTab(s.homey, tab);
/** A fold the script makes (dsFold), put on a tab as a drawing does. */
function scriptFold(s: SettingsPage, tab: string, key: string): FakeEl {
  const det = s.page.dsFold(key, key) as FakeEl;
  s.byId('tab-' + tab).appendChild(det);
  return det;
}
/** What the user does: a tap on the title of a fold. */
function tap(det: FakeEl, open: boolean): void {
  det.open = open;
  det.fire('toggle');
}

describe('leaving a tab folds it up', () => {
  it('closes a fold written in the page that the user opened', () => {
    const s = page();
    go(s, 'system');
    const fold = s.byId('sysDbSec');
    tap(fold, true);
    go(s, 'overview');
    expect(fold.open).toBe(false);
    go(s, 'system');
    expect(fold.open).toBe(false);
  });

  it('closes a fold the script made, and it stays closed when drawn again', () => {
    const s = page();
    go(s, 'plan');
    const fold = scriptFold(s, 'plan', 'test|a');
    tap(fold, true);
    expect(s.page.dsOpen['test|a']).toBe(true);
    go(s, 'prices');
    expect(fold.open).toBe(false);
    expect(s.page.dsOpen['test|a']).toBe(false);
    go(s, 'plan');
    // The next drawing makes the fold anew: closed.
    expect(scriptFold(s, 'plan', 'test|a').open).toBe(false);
  });

  it('keeps a fold open while the user stays on the tab (a refresh)', () => {
    const s = page();
    go(s, 'plan');
    tap(scriptFold(s, 'plan', 'test|b'), true);
    expect(scriptFold(s, 'plan', 'test|b').open).toBe(true);
  });

  it('opens a fold that is open by default again', () => {
    const s = page();
    go(s, 'battery');
    const fold = s.page.ux4Fold('test|c', 'Titel', 'kort', true) as FakeEl;
    s.byId('tab-battery').appendChild(fold);
    expect(fold.open).toBe(true);
    expect(fold.getAttribute('data-open-default')).toBe('1');
    tap(fold, false);
    go(s, 'overview');
    expect(fold.open).toBe(true);
    // One closed by default has no mark and closes.
    const shut = s.page.ux4Fold('test|d', 'Titel', 'kort') as FakeEl;
    expect(shut.getAttribute('data-open-default')).toBeNull();
  });

  it('leaves a fold marked data-keep as it is', () => {
    const s = page();
    go(s, 'plan');
    const fold = scriptFold(s, 'plan', 'test|e');
    fold.setAttribute('data-keep', '1');
    tap(fold, true);
    go(s, 'overview');
    expect(fold.open).toBe(true);
  });

  it('folds the help too, and the enlarged widget examples go back', () => {
    const s = page();
    go(s, 'help');
    const topic = s.page.document.createElement('details') as FakeEl;
    s.byId('tab-help').appendChild(topic);
    tap(topic, true);
    const fig = s.page.document.createElement('figure') as FakeEl;
    fig.className = 'wx-fig wx-big';
    fig.setAttribute('aria-expanded', 'true');
    s.byId('tab-help').appendChild(fig);
    go(s, 'overview');
    expect(topic.open).toBe(false);
    expect(fig.classList.contains('wx-big')).toBe(false);
    expect(fig.classList.contains('wx-fig')).toBe(true);
    expect(fig.getAttribute('aria-expanded')).toBe('false');
  });

  it('goes to the top of the page on a switch only', () => {
    const s = page();
    go(s, 'prices');
    expect(s.scrolls).toEqual([[0, 0]]);
    const fold = scriptFold(s, 'prices', 'test|f');
    tap(fold, true);
    // The tab that is open, pressed again: nothing folds, nothing scrolls.
    go(s, 'prices');
    expect(fold.open).toBe(true);
    expect(s.scrolls).toHaveLength(1);
  });

  it('the group fold opens by itself again after the user closed it', () => {
    const s = page();
    go(s, 'fuse');
    const grp = s.byId('grpFold');
    // It stands open on its own sheet; the user closed it.
    grp.open = true;
    tap(grp, false);
    expect(s.page.grpFoldUser).toBe(false);
    go(s, 'overview');
    expect(s.page.grpFoldUser).toBeNull();
    // What the page itself set stays: open, so a 'toggle' is no user tap.
    expect(grp.open).toBe(true);
    expect(s.page.grpFoldSet).toBe(true);
  });
});

describe('a jump still opens its target', () => {
  it('“Wat had elke strategie gekost?” opens the strategies on Prijzen', () => {
    const s = page();
    go(s, 'prices');
    const fold = s.byId('pxStrategiesFold');
    tap(fold, true);
    go(s, 'schedule');
    expect(fold.open).toBe(false);
    s.byId('schBaseGo').fire('click');
    s.timeouts();
    expect(s.page.activeTab).toBe('prices');
    expect(fold.open).toBe(true);
  });

  it('a button of Overzicht opens its card on the other tab', () => {
    const s = page();
    go(s, 'prices');
    const fold = s.byId('pxStrategiesFold');
    tap(fold, true);
    go(s, 'overview');
    expect(fold.open).toBe(false);
    s.page.ovGo(s.homey, 'prices', 'strategies').fire('click');
    s.timeouts();
    expect(s.page.activeTab).toBe('prices');
    expect(fold.open).toBe(true);
  });
});
