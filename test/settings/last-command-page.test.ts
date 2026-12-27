import { describe, expect, it } from 'vitest';
import type { CommandDiag } from '../../lib/diag/command-check';
import { nl, openSettings } from './page-runner';

/**
 * 0.6.7: tab Systeem, card of the battery: the last command of the app and
 * whether the battery holds it.
 */

const AT = '2026-12-22T20:17:47.000Z';
const plain = (text: string): string => text.replace(/\u00a0/g, ' ');

/** 0.7.1: what stands under it about 3020 with an own order. */
function showBase(base: unknown): string {
  const s = openSettings();
  s.page.renderDevices(s.homey, {
    'bat-1': {
      name: 'Thuisaccu',
      updatedAt: AT,
      inventory: null,
      registerWatch: null,
      command: command(),
      base,
    },
  });
  const p = s
    .byId('devices')
    .querySelectorAll('p')
    .find(d => d.textContent.includes('3020'));
  return p === undefined ? '' : plain(p.textContent);
}

function show(command: unknown): string {
  const s = openSettings();
  s.page.renderDevices(s.homey, {
    'bat-1': {
      name: 'Thuisaccu',
      updatedAt: AT,
      inventory: null,
      registerWatch: null,
      command,
    },
  });
  const box = s
    .byId('devices')
    .querySelectorAll('div')
    .find(d => d.className === 'last-command');
  return box === undefined ? '' : plain(box.textContent);
}

const command = (extra: Partial<CommandDiag> = {}): CommandDiag => ({
  at: AT,
  answered: true,
  asked: true,
  readAt: '2026-12-22T20:17:48.000Z',
  differs: [],
  missing: [],
  toldAt: null,
  ...extra,
});

describe('Hulp, Systeem: the last command', () => {
  it('nothing before the first command, and nothing for rubbish', () => {
    for (const raw of [undefined, null, 'x', {}, { at: 'never' }]) {
      expect(show(raw)).toBe('');
    }
  });

  it('it is in the battery', () => {
    expect(show(command())).toMatch(
      /^Laatste opdracht: .*\d\d:17 · nagelezen: staat zo in de accu$/
    );
    // Read again later: with that time.
    expect(show(command({ readAt: '2026-12-22T20:43:00.000Z' }))).toMatch(
      /:17 · nagelezen .*:43: staat zo in de accu$/
    );
  });

  it('what differs, in plain words, without a number of a register', () => {
    const text = show(
      command({
        differs: [
          { what: 'power', register: '3003', asked: 2000, found: -800 },
          { what: 'ai', register: '3021', asked: '0', found: '1' },
        ],
      })
    );
    expect(text).toContain('nagelezen: in de accu staat iets anders');
    expect(text).toContain(
      'Vermogen: gevraagd laden met 2.000 W, in de accu ontladen met 800 W'
    );
    expect(text).toContain('Sunpura AI: gevraagd uit, in de accu aan');
    expect(text).toContain(nl('settings.command.hint'));
    expect(text).not.toMatch(/30\d\d/);
    expect(
      show(
        command({
          differs: [
            { what: 'power', register: '3003', asked: 0, found: 500 },
            { what: 'register', register: '3020', asked: '6', found: '3' },
          ],
        })
      )
    ).toContain(
      'Vermogen: gevraagd geen vermogen, in de accu laden met 500 W' +
        'Register 3020: gevraagd 6, in de accu 3'
    );
  });

  it('how often it went out again, helped or not', () => {
    const again = { times: 1, at: '2026-12-22T20:18:50.000Z' };
    const helped = show(command({ again }));
    expect(helped).toMatch(/: staat zo in de accu/);
    expect(helped).toMatch(
      /De accu bevestigde hem, maar nam hem niet over. De app gaf hem daarom nog een keer \(.*:18\)\.$/
    );
    const text = show(
      command({
        again: { times: 2, at: '2026-12-22T20:21:50.000Z' },
        differs: [
          { what: 'schedule', register: '3030', asked: '0', found: '1' },
        ],
      })
    );
    expect(text).toMatch(/nog twee keer, de laatste keer .*:21\./);
    expect(show(command())).not.toContain('nog een keer');
  });

  it('an order that is only followed with another 3020', () => {
    const base = (said: string, choice = '3') => ({ said, choice, at: AT });
    expect(showBase(base('try'))).toMatch(
      /niet wat de app vroeg met register 3020 op 3\. .* met 6 \(.*:17\)\.$/
    );
    expect(showBase(base('day'))).toMatch(/24 uur lang 6.* daarna 3 weer/);
    expect(showBase(base('stays'))).toMatch(/blijft 6 gebruiken/);
    expect(showBase(base('nothing', '6'))).toMatch(/op 6 en ook niet met 3/);
    for (const raw of [undefined, null, {}, base('x'), { said: 'try' }]) {
      expect(showBase(raw)).toBe('');
    }
  });

  it('no order since the app started: what its tile said', () => {
    const text = show(
      command({ kept: true, readAt: '2026-12-22T20:30:00.000Z' })
    );
    expect(text).toMatch(
      /^Zelfconsumptie, volgens de tegel van de accu · nagelezen .*:30: staat zo in de accu$/
    );
  });

  it('a limit of the slot that differs', () => {
    const limit = { register: '3003', asked: 100, found: 1 };
    const text = show(
      command({
        differs: [
          { ...limit, what: 'charge_to' },
          { ...limit, what: 'discharge_to', asked: 0 },
        ],
      })
    );
    expect(text).toContain(
      'Laden tot: gevraagd 100 %, in de accu 1 %' +
        'Ontladen tot: gevraagd 0 %, in de accu 1 %'
    );
  });

  it('not read is said, and never as in order', () => {
    const none = { readAt: null };
    expect(show(command({ ...none, asked: false }))).toContain(
      nl('settings.command.not_yet')
    );
    const text = show(command({ ...none, answered: false }));
    expect(text).toContain(nl('settings.command.no_answer'));
    expect(text).toContain('(de accu bevestigde hem niet)');
    expect(text).not.toContain(nl('settings.command.same'));
  });

  it('what the battery left out of its answer', () => {
    expect(show(command({ missing: ['ai', 'meter'] }))).toContain(
      'Niet in het antwoord van de accu: Sunpura AI, Meter volgen.'
    );
  });
});
