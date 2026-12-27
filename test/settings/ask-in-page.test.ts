import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { pageScript } from '../widgets/page-runner';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.0: the page asks its questions on the page itself (askInPage), no
 * longer with the dialog of the browser: in some embedded browsers that
 * dialog never shows, and Live could then not be switched on from the page.
 */

const root = path.join(__dirname, '../..');
const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
const ask = (k: string): string => nl('settings.ask.' + k);
/** 0.7.0: something on this sheet is not whole yet. */
const openQ = (block: string): string =>
  nl(`settings.${block}.open`) + ' ' + nl('settings.change.open_q');

/** A page whose question boxes stay open; the browser's dialog fails. */
function open(): SettingsPage {
  const s = openSettings({ nested: true, askOpen: true });
  (s.homey as { confirm: unknown }).confirm = () => {
    throw new Error('the dialog of the browser must not be used');
  };
  // The app has answered: before that Live is not asked (steerLive).
  s.page.lastShadow = { status: null };
  return s;
}
const boxes = (s: SettingsPage): FakeEl[] =>
  s.page.document.querySelectorAll('.ask-box') as FakeEl[];
const radio = (s: SettingsPage, mode: string): FakeEl =>
  (s.page.document.querySelectorAll('input[name="emsMode"]') as FakeEl[]).find(
    i => i.value === mode
  )!;
const tapLive = (s: SettingsPage): void => {
  radio(s, 'live').checked = true;
  radio(s, 'live').fire('change');
};

describe('questions on the page itself', () => {
  it('the page no longer uses the dialog of the browser', () => {
    const script = pageScript(html);
    expect(script).not.toMatch(/Homey\.confirm\s*\(/);
    expect(script).not.toMatch(/window\.confirm\s*\(|[^.\w]confirm\s*\(/);
    // 0.7.0: one more: a power above what the model can. 0.7.2: and why Live
    // cannot go on yet.
    expect(script.match(/askInPage\(\s*Homey,/g)).toHaveLength(15); // 14 + itself
  });

  it('Live asks in a box under the three modes, with two buttons', () => {
    const s = open();
    s.api['GET /ems/shadow'] = () => ({ mode: 'shadow', status: null });
    s.page.showTab(s.homey, 'schedule');
    tapLive(s);
    const [box] = boxes(s);
    expect(boxes(s)).toHaveLength(1);
    expect(box!.querySelector('p')!.textContent).toBe(
      nl('settings.steer.confirm_live')
    );
    expect(box!.buttons()).toEqual(['Ja, Live aan', 'Annuleren']);
    expect(box!.attrs.role).toBe('alertdialog');
    // Right after the modes, inside the card.
    const card = s.byId('steerModes').parent!;
    expect(card.closest('#steerCard')).not.toBeNull();
    expect(card.children.indexOf(box!)).toBe(
      card.children.indexOf(s.byId('steerModes')) + 1
    );
    // Nothing is saved yet, and the pills still show the mode of before.
    expect(s.settings.emsMode).toBeUndefined();
    expect(radio(s, 'live').checked).toBe(false);
    expect(radio(s, 'shadow').checked).toBe(true);
  });

  it('“Annuleren” saves nothing; "Ja, Live aan" switches Live on', () => {
    const s = open();
    tapLive(s);
    boxes(s)[0]!.press(ask('cancel'));
    expect(boxes(s)).toHaveLength(0);
    expect(s.settings.emsMode).toBeUndefined();
    tapLive(s);
    boxes(s)[0]!.press(ask('yes_live'));
    expect(boxes(s)).toHaveLength(0);
    expect(s.settings.emsMode).toBe('live');
  });

  it('a second question answers the first with no: one box at a time', () => {
    const s = open();
    tapLive(s);
    tapLive(s);
    expect(boxes(s)).toHaveLength(1);
    expect(s.settings.emsMode).toBeUndefined();
  });

  // 0.6.0 (review): "no" to "do it now?" throws away what is open. Another
  // question asked meanwhile must not give that answer.
  it('a second question does not answer "do it now?": what is open stays', () => {
    const s = open();
    s.page.showTab(s.homey, 'schedule');
    s.byId('schAdd').fire('click');
    s.page.showTab(s.homey, 'overview');
    const [box] = boxes(s);
    expect(box!.querySelector('p')!.textContent).toBe(openQ('schedule'));
    tapLive(s);
    // Still the same one question, the tab is not left, Live is not on.
    expect(boxes(s)).toEqual([box]);
    expect(s.page.activeTab).toBe('schedule');
    expect(s.settings.emsMode).toBeUndefined();
    box!.press(nl('settings.words.not_kept'));
    expect(s.page.activeTab).toBe('overview');
    expect(s.settings.emsSchedule).toBeUndefined();
  });

  // 0.6.0 (review): a screen reader hears the question, the keyboard stands
  // on Cancel, and "yes" cannot be hit by a second tap right away.
  it('the box has a name, Cancel has the focus, yes waits a moment', () => {
    const s = open();
    s.page.showTab(s.homey, 'schedule');
    tapLive(s);
    const [box] = boxes(s);
    expect(box!.attrs['aria-label']).toBe(nl('settings.steer.confirm_live'));
    const yes = box!.querySelector('.ask-yes')!;
    const no = box!.querySelector('.ask-no')!;
    expect(no.focused).toBe(true);
    expect(yes.focused).toBe(false);
    expect(yes.disabled).toBe(true);
    expect(no.disabled).toBe(false);
    s.timeouts();
    expect(yes.disabled).toBe(false);
  });

  it('leaving a tab with something open on it asks under the tabs', () => {
    const s = open();
    s.page.showTab(s.homey, 'schedule');
    s.byId('schAdd').fire('click');
    s.page.showTab(s.homey, 'overview');
    const [box] = boxes(s);
    expect(box!.querySelector('p')!.textContent).toBe(openQ('schedule'));
    expect(box!.buttons()).toEqual(['Zet in het schema', 'Niet opslaan']);
    const body = s.page.document.body as FakeEl;
    const tabs = body.querySelector('.tabs')!;
    expect(body.children.indexOf(box!)).toBe(body.children.indexOf(tabs) + 1);
    // Not left yet; another tab pressed meanwhile only changes the goal.
    expect(s.page.activeTab).toBe('schedule');
    s.page.showTab(s.homey, 'prices');
    expect(s.page.activeTab).toBe('schedule');
    expect(boxes(s)).toHaveLength(1);
    box!.press(nl('settings.words.not_kept'));
    expect(boxes(s)).toHaveLength(0);
    expect(s.page.activeTab).toBe('prices');
    expect(s.page.dirtyTab).toBeNull();
    expect(s.settings.emsSchedule).toBeUndefined();
  });

  // 0.7.0
  it('"Zet in het schema" there does it, and then leaves', () => {
    const s = open();
    s.page.showTab(s.homey, 'schedule');
    s.byId('schAdd').fire('click');
    s.page.showTab(s.homey, 'overview');
    boxes(s)[0]!.press(nl('settings.schedule.put'));
    expect(s.page.activeTab).toBe('overview');
    expect(
      (s.settings.emsSchedule as { blocks: unknown[] }).blocks
    ).toHaveLength(1);
    expect(s.page.dirtyTab).toBeNull();
  });

  it('a question whose card is drawn anew goes under the tabs', () => {
    const s = open();
    s.settings.emsSchedule = {
      base: 'ems',
      blocks: [
        {
          days: ['ma'],
          from: '17:00',
          to: '20:00',
          action: { kind: 'strategy', strategy: 'self' },
        },
      ],
    };
    s.page.showTab(s.homey, 'schedule');
    s.byId('schBlocks').press(nl('settings.schedule.remove'));
    const [box] = boxes(s);
    expect(box!.querySelector('p')!.textContent).toBe(
      'Blok 1 (17:00–20:00) uit het weekschema halen?'
    );
    s.byId('schAdd').fire('click'); // the cards are drawn anew
    expect(boxes(s)).toEqual([box]);
    expect(box!.parent).toBe(s.page.document.body);
    box!.press(ask('remove'));
    expect(
      (s.settings.emsSchedule as { blocks: unknown[] }).blocks
    ).toHaveLength(0);
  });

  // Until 0.7.0 it went along, under the tabs (see ask-lapse-page.test.ts).
  it('a question asked on a tab that is then left is gone', () => {
    const s = open();
    s.page.showTab(s.homey, 'schedule');
    tapLive(s);
    expect(boxes(s)[0]!.closest('#steerCard')).toBe(s.byId('steerCard'));
    s.page.dirtyTab = null;
    s.page.showTab(s.homey, 'overview');
    expect(boxes(s)).toHaveLength(0);
    expect(s.settings.emsMode).toBeUndefined();
  });

  it('both languages have the words on the buttons', () => {
    for (const lang of ['nl', 'en']) {
      const t = (
        JSON.parse(
          readFileSync(path.join(root, `locales/${lang}.json`), 'utf8')
        ) as { settings: { ask: Record<string, string> } }
      ).settings.ask;
      expect(Object.keys(t)).toEqual([
        'yes',
        'yes_live',
        'save',
        'reset',
        'remove',
        'cancel',
      ]);
    }
  });
});
