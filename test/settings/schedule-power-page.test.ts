import { describe, expect, it } from 'vitest';
import { readSchedule } from '../../lib/ems/schedule';
import {
  nl,
  openSettings,
  said,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.6.0: week schedule on tab Sturing en schema. A block whose action is a
 * strategy (Bewaren, Nul op de meter, ...) has no power: the field W is
 * away and empty, and the block is saved without a power. Laden and
 * Ontladen keep their field.
 */

function open(action: object): { s: SettingsPage; row: FakeEl } {
  const s = openSettings();
  s.settings.emsSchedule = {
    base: 'ems',
    blocks: [{ days: ['ma'], from: '17:00', to: '20:00', action }],
  };
  s.page.loadSchedule(s.homey);
  const row = s.byId('schBlocks').querySelectorAll('.row')[1]!;
  return { s, row };
}
const parts = (row: FakeEl) => {
  const box = row.querySelector('.sch-w')!;
  return {
    box,
    w: box.querySelector('input')!,
    act: row.querySelectorAll('select')[2]!,
  };
};
const choose = (act: FakeEl, value: string): void => {
  act.value = value;
  act.fire('change');
};
/** 0.7.0: a changed block goes into the schedule with its own button. */
const save = (s: SettingsPage): unknown => {
  s.byId('schBlocks').press(nl('settings.schedule.put'));
  return (s.settings.emsSchedule as { blocks: Array<{ action: unknown }> })
    .blocks[0]!.action;
};

describe('week schedule: the power of a block', () => {
  it.each([
    ['2.400', false, 2400],
    ['2,400', true, 2400],
    // The sign of the other language: refused in words, never 2.4 W.
    ['2,400', false, 1000],
    ['2.400', true, 1000],
  ])('%j typed, English %s: %d W in the schedule', (raw, en, w) => {
    const { s, row } = open({ kind: 'charge', w: 1000 });
    s.page.NUM_EN = en;
    const field = parts(row).w;
    field.value = raw;
    field.fire('input');
    expect(save(s)).toEqual({ kind: 'charge', w });
    expect(said(s).includes(nl('settings.schedule.invalid'))).toBe(w === 1000);
  });

  it('a strategy: no field W in view, also when an old power was stored', () => {
    const { s, row } = open({ kind: 'strategy', strategy: 'hold', w: 1000 });
    const { box, w } = parts(row);
    expect(box.hidden).toBe(true);
    expect(w.disabled).toBe(true);
    expect(w.value).toBe('');
    // The "W" stands inside the part that is away.
    expect(box.textContent).toContain('W');
    expect(
      row.children.filter(c => typeof c === 'string').join('')
    ).not.toMatch(/\bW\b/);
    // Another end, and the old power is gone too.
    choose(row.querySelectorAll('select')[1]!, '21:00');
    expect(save(s)).toEqual({ kind: 'strategy', strategy: 'hold' });
    expect(s.settings.emsSchedule).toMatchObject({ blocks: [{ to: '21:00' }] });
  });

  it('Laden: the field with its power', () => {
    const { s, row } = open({ kind: 'charge', w: 2400 });
    const { box, w } = parts(row);
    expect(box.hidden).toBe(false);
    expect(w.disabled).toBe(false);
    expect(w.value).toBe('2400');
    w.value = '1800';
    w.fire('input');
    expect(save(s)).toEqual({ kind: 'charge', w: 1800 });
  });

  it('from Laden to a strategy: the field goes away and empties', () => {
    const { s, row } = open({ kind: 'charge', w: 1000 });
    const { box, w, act } = parts(row);
    choose(act, 's:self');
    expect(box.hidden).toBe(true);
    expect(w.value).toBe('');
    const saved = save(s);
    expect(saved).toEqual({ kind: 'strategy', strategy: 'self' });
    // What the app reads back is the same block, nothing refused.
    expect(readSchedule(s.settings.emsSchedule).notes).toEqual([]);
  });

  it('from a strategy to Ontladen: the field comes back with 1000 W', () => {
    const { s, row } = open({ kind: 'strategy', strategy: 'hold' });
    const { box, w, act } = parts(row);
    choose(act, 'discharge');
    expect(box.hidden).toBe(false);
    expect(w.disabled).toBe(false);
    expect(w.value).toBe('1000');
    expect(save(s)).toEqual({ kind: 'discharge', w: 1000 });
  });
});
