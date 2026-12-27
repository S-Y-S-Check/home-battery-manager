import { afterEach, beforeEach, describe, expect, it } from 'vitest';
import { FakeEl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.7.0, round 2 of the review: "Wat had elke strategie gekost?" on Sturing
 * landed 300 px too low, with the title of the block out of sight above the
 * tabs that stay in view, and so did the calculator (20 px). Every jump puts
 * the title of its part right under them, also when Homey answers late.
 * (In a browser: tools/pagina-app/controle/sprong.cjs presses all of them.)
 */

type Seen = { id: string; tag: string; block: string | undefined };
type Proto = {
  scrollIntoView?: (this: FakeEl, how?: { block?: string }) => void;
  previousElementSibling?: FakeEl | null;
};
const proto = FakeEl.prototype as Proto;
let seen: Seen[] = [];
beforeEach(() => {
  seen = [];
  // As in a browser: the page looks for the heading above a part.
  Object.defineProperty(proto, 'previousElementSibling', {
    configurable: true,
    get(this: FakeEl) {
      const all = (this.parent?.children ?? []).filter(
        (c): c is FakeEl => c instanceof FakeEl
      );
      return all[all.indexOf(this) - 1] ?? null;
    },
  });
  proto.scrollIntoView = function (this: FakeEl, how) {
    seen.push({ id: this.id, tag: this.tag, block: how?.block });
  };
});
afterEach(() => {
  delete proto.scrollIntoView;
  delete proto.previousElementSibling;
});

/** Everything the page put off, a few times over. */
const settle = (s: SettingsPage): void => {
  for (let i = 0; i < 4; i++) s.timeouts();
};
const open = (): SettingsPage => openSettings({ nested: true });
const last = (): Seen => seen.at(-1)!;

describe('a jump puts the title of its part under the tabs', () => {
  it('Sturing: “Wat had elke strategie gekost?” to the top of that block', () => {
    const s = open();
    s.page.showTab(s.homey, 'schedule');
    s.byId('schBaseGo').fire('click');
    settle(s);
    expect(s.page.activeTab).toBe('prices');
    expect(s.byId('pxStrategiesFold').open).toBe(true);
    expect(last()).toMatchObject({ id: 'pxStrategiesFold', block: 'start' });
    expect(seen.map(x => x.block)).not.toContain('center');
  });

  it('Vandaag, “Moet ik iets doen?”: to the line that names the part', () => {
    const s = open();
    s.page.showTab(s.homey, 'prices');
    s.page.ovJump('steering');
    settle(s);
    expect(s.byId('pxSteeringFold').open).toBe(true);
    expect(last()).toMatchObject({ tag: 'summary', block: 'start' });
  });

  it('the calculator: its heading, from the steps and from Hulp', () => {
    const s = open();
    s.page.showTab(s.homey, 'contract');
    s.page.ovJump('priceHelp');
    settle(s);
    expect(last()).toMatchObject({ id: 'priceHelpTitle', block: 'start' });
    seen = [];
    s.page.showTab(s.homey, 'help');
    s.byId('helpBody')
      .querySelectorAll('button')
      .find(b => b.textContent === 'Naar de rekenhulp')!
      .fire('click');
    settle(s);
    expect(s.page.activeTab).toBe('contract');
    expect(last()).toMatchObject({ id: 'priceHelpTitle', block: 'start' });
  });

  it('a heading with a line of explanation in between belongs to it too', () => {
    const s = open();
    s.page.showTab(s.homey, 'sources');
    s.page.ovJump('srcPlanes');
    settle(s);
    // "Dakvlakken", a sentence, "Meer uitleg", and then the planes.
    expect(last().tag).toBe('h3');
  });

  it('a fold has its own title: not the heading above it', () => {
    const s = open();
    s.page.showTab(s.homey, 'prices');
    s.page.ovJump('pxSteeringFold');
    settle(s);
    expect(last().id).toBe('pxSteeringFold');
  });

  it('a Homey that answers after many seconds: it lands again', () => {
    const s = open();
    const at = s.page.OV_JUMP_AT as number[];
    expect(at[0]).toBeLessThanOrEqual(400);
    expect(at.at(-1)).toBeGreaterThanOrEqual(9000);
    s.page.showTab(s.homey, 'prices');
    s.page.ovJump('pxStrategiesFold');
    settle(s);
    expect(
      seen.filter(x => x.id === 'pxStrategiesFold').length
    ).toBeGreaterThanOrEqual(at.length);
    // Touched in between: then the page stays where the user put it.
    seen = [];
    s.page.ovJump('pxStrategiesFold');
    s.window('wheel');
    settle(s);
    expect(seen).toEqual([]);
  });
});
