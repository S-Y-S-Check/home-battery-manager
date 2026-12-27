import { describe, expect, it } from 'vitest';
import { nl, openSettings, type FakeEl } from './page-runner';
import type { SwitchRead } from '../../lib/diag/control-moment';

/**
 * 0.6.6: tab Systeem, card Accu's: the switches of the last press of the
 * diagnostics button in plain words, and the kept measuring moments as one
 * text to copy.
 */

const AT = '2026-12-22T21:10:00.000Z';

function open(extra: Record<string, unknown>, moments?: unknown) {
  const s = openSettings();
  if (moments !== undefined) s.settings.diagMoments = moments;
  s.page.renderDevices(s.homey, {
    'bat-1': {
      name: 'Thuisaccu',
      updatedAt: AT,
      inventory: null,
      registerWatch: null,
      ...extra,
    },
  });
  return Object.assign(s.byId('devices'), {
    result: s.byId('diagExportResult'),
  });
}

const rows = (box: FakeEl): string[][] =>
  box
    .querySelectorAll('tr')
    .map(tr =>
      tr.children.map(c => (typeof c === 'string' ? c : c.textContent))
    );

const read = (extra: Partial<SwitchRead> = {}): SwitchRead => ({
  at: AT,
  status: 'ok',
  fields: { FirmwareVersion: '1.4.9.10.1', AIEnabled: '0', MeterEnabled: '1' },
  missing: ['ZeroFeedEnabled'],
  ...extra,
});

describe('Hulp, Systeem: the switches of the battery', () => {
  it('before the first press of 0.6.6 there is nothing about them', () => {
    for (const switches of [undefined, null, 'rubbish', {}]) {
      const text = open({ switches }).textContent;
      expect(text).not.toContain(nl('settings.switches.title'));
    }
  });

  it('on, off, and not in the answer', () => {
    const box = open({ switches: read() });
    expect(box.textContent).toContain(nl('settings.switches.title'));
    expect(rows(box)).toEqual(
      expect.arrayContaining([
        [nl('settings.switches.ai'), nl('settings.switches.off')],
        [nl('settings.switches.meter'), nl('settings.switches.on')],
        [nl('settings.switches.zero'), nl('settings.switches.unknown')],
        [nl('settings.switches.firmware'), '1.4.9.10.1'],
      ])
    );
  });

  it('a firmware called 0 or 1 is no switch', () => {
    const box = open({ switches: read({ fields: { FirmwareVersion: '1' } }) });
    expect(rows(box)).toContainEqual([nl('settings.switches.firmware'), '1']);
  });

  it('no answer is said', () => {
    const box = open({
      switches: read({ status: 'no_answer', fields: {}, missing: [] }),
    });
    expect(box.textContent).toContain(nl('settings.switches.no_answer'));
  });
});

describe('Hulp, Systeem: the measuring moments', () => {
  const show = nl('settings.moments.show');

  it('no button without a moment', () => {
    for (const moments of [undefined, 0, 'x']) {
      expect(open({ moments }).buttons()).not.toContain(show);
    }
  });

  it('all of them in one text, newest first', () => {
    const box = open(
      { moments: 2 },
      { 'bat-1': [{ at: AT, text: 'second' }, { at: AT, text: 'first' }, null] }
    );
    expect(box.textContent).toContain('2 meetmomenten bewaard.');
    box
      .querySelectorAll('button')
      .find(b => b.textContent === show)!
      .click();
    // Not among the batteries: their refresh would wipe it while it is
    // being copied.
    expect(box.querySelectorAll('textarea')).toEqual([]);
    expect(box.result.querySelectorAll('textarea').map(a => a.value)).toEqual([
      'second\n\nfirst',
    ]);
    expect(box.result.textContent).toContain(nl('settings.moments.about'));
  });

  it('one moment, and a store without it', () => {
    const box = open({ moments: 1 });
    expect(box.textContent).toContain(nl('settings.moments.one'));
    box
      .querySelectorAll('button')
      .find(b => b.textContent === show)!
      .click();
    expect(box.result.querySelectorAll('textarea').map(a => a.value)).toEqual([
      '',
    ]);
  });
});
