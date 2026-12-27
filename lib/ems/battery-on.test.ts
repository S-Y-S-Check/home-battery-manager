import { describe, expect, it } from 'vitest';
import {
  emptyControlWatch,
  type ControlWatchRecord,
} from '../diag/control-history';
import { encodeSlot } from '../protocol/slot';
import { batteryOn, orderAloneText } from './battery-on';

/** 0.7.2 [S]: what a battery does that nobody steers (`battery-on.ts`). */

const ADDED = Date.parse('2027-03-13T10:00:00Z');
const said = (
  fields: ControlWatchRecord['lastFields'],
  at = ADDED + 5 * 60_000
): ControlWatchRecord => ({
  ...emptyControlWatch(),
  lastAnswerAt: new Date(at).toISOString(),
  lastFields: fields,
});
const period = (w: number, on = 1, mode = 6): string =>
  `${on},0:0,23:59,${w},0,${mode},100,10`;
const EMPTY = { mode: null, watts: 0 };

describe('the tile says it', () => {
  it.each([
    ['self', 0, { on: 'self' }],
    ['device', -300, { on: 'self' }],
    ['homey', 1500, { on: 'fixed', watts: 1500 }],
    ['homey', -800, { on: 'fixed', watts: -800 }],
    ['homey', 0, { on: 'fixed', watts: 0 }],
    ['homey', null, { on: 'fixed', watts: 0 }],
    ['homey', 'x', { on: 'fixed', watts: 0 }],
  ])('%s at %s W', (mode, watts, want) => {
    // Whatever the battery said before: the tile is newer.
    const old = said({
      EnergyManagement: 1,
      PowerControlPeriod1: period(-2000),
    });
    expect(batteryOn({ mode, watts }, old, ADDED)).toEqual(want);
  });
});

describe('an empty tile: the battery itself says it', () => {
  it.each([
    ['charges (there minus is charging)', 1, period(-1500), 1500],
    ['supplies', '1', period(800), -800],
    ['is held at 0 W', true, period(0), 0],
    ['does nothing: its own control is off', 0, period(-1500), 0],
    ['the same, as a text', '0', period(0, 0), 0],
    ['the same, as yes or no', false, period(0, 0), 0],
  ])('%s', (_, EnergyManagement, PowerControlPeriod1, watts) => {
    const record = said({ EnergyManagement, PowerControlPeriod1 });
    expect(batteryOn(EMPTY, record, ADDED)).toEqual({ on: 'fixed', watts });
  });

  it.each<[string, string, Record<string, string | number | boolean>]>([
    ['no order in it', period(-1500, 0), {}],
    ['no schedule on', period(0, 0), { ScheduledModeEnabled: '0' }],
    ['the same, as yes or no', period(0, 0), { ScheduledModeEnabled: false }],
    ['a schedule of the maker', period(0, 1, 3), { ScheduledModeEnabled: 1 }],
    [
      'the same, in another period',
      period(0, 0),
      { ScheduledModeEnabled: '1', PowerControlPeriod4: period(0, 1, 1) },
    ],
  ])('runs itself: %s', (_, PowerControlPeriod1, more) => {
    const record = said({ EnergyManagement: 1, PowerControlPeriod1, ...more });
    expect(batteryOn(EMPTY, record, ADDED)).toEqual({ on: 'self' });
  });

  it.each([['1'], [1], [true], ['2']])(
    'held at 0 W by this app: a schedule that is on (%j) with nothing in it',
    ScheduledModeEnabled => {
      // What the app writes for it, as the battery gives it back.
      const slot = encodeSlot({
        direction: 'idle',
        powerW: 0,
        brand: 'sunpura',
        field7: 5,
        chargeSoc: 100,
        dischargeSoc: 10,
      }).split(',');
      const PowerControlPeriod1 = [...slot.slice(0, 6), slot[9], slot[10]];
      const record = said({
        EnergyManagement: '1',
        ScheduledModeEnabled,
        PowerControlPeriod1: PowerControlPeriod1.join(','),
        PowerControlPeriod2: period(500, 0),
      });
      expect(batteryOn(EMPTY, record, ADDED)).toEqual({
        on: 'fixed',
        watts: 0,
      });
    }
  );

  it.each([
    ['nothing read yet', null],
    ['no answer yet', emptyControlWatch()],
    ['an answer without fields', said(null)],
    ['it has no such field', said({ EnergyManagement: 1 })],
    [
      'an answer of before it was added: another battery, or another time',
      said({ PowerControlPeriod1: period(-1500) }, ADDED - 1),
    ],
  ])('not known: %s', (_, record) => {
    expect(batteryOn(EMPTY, record, ADDED)).toEqual({ on: 'unknown' });
    expect(batteryOn({ mode: '', watts: 0 }, record, ADDED)).toEqual({
      on: 'unknown',
    });
  });

  it.each([[''], [' '], [null]])('a period without a word in it (%j)', p => {
    const fields = { PowerControlPeriod1: p, PowerControlPeriod2: p };
    const on = (ScheduledModeEnabled: number) =>
      batteryOn(EMPTY, said({ ...fields, ScheduledModeEnabled }), ADDED);
    expect(on(1)).toEqual({ on: 'fixed', watts: 0 });
    expect(on(0)).toEqual({ on: 'self' });
  });

  it('a battery that does not say whether its schedule is on: on its own', () => {
    const record = said({
      EnergyManagement: 1,
      PowerControlPeriod1: period(0, 0),
      ScheduledModeEnabled: null as never,
    });
    expect(batteryOn(EMPTY, record, ADDED)).toEqual({ on: 'self' });
  });

  it('a period that cannot be read: not known', () => {
    const record = said({
      ScheduledModeEnabled: 1,
      PowerControlPeriod1: '1,2,3',
    });
    expect(batteryOn(EMPTY, record, ADDED)).toEqual({ on: 'unknown' });
  });

  it('added before the app kept when: every answer counts', () => {
    const record = said({ PowerControlPeriod1: period(-1500) }, 1);
    expect(batteryOn(EMPTY, record, null)).toEqual({
      on: 'fixed',
      watts: 1500,
    });
  });
});

describe('the message', () => {
  it('says what it does, how that ends and what to choose', () => {
    expect(orderAloneText(2000, 'nl')).toBe(
      'Je accu laadt met een vaste opdracht van 2.000 W en niemand stuurt hem. Hij gaat dus door tot hij vol is. Kies in Homey bij je accu Zelfconsumptie, dan regelt hij zichzelf.'
    );
    expect(orderAloneText(-800, 'nl')).toBe(
      'Je accu levert met een vaste opdracht van 800 W en niemand stuurt hem. Hij gaat dus door tot hij leeg is. Kies in Homey bij je accu Zelfconsumptie, dan regelt hij zichzelf.'
    );
    expect(orderAloneText(0, 'nl')).toBe(
      'Je accu staat vast op 0 W en niemand stuurt hem. Hij doet dus niets voor je huis. Kies in Homey bij je accu Zelfconsumptie, dan regelt hij zichzelf.'
    );
  });

  it('in English', () => {
    expect(orderAloneText(2000, 'en')).toBe(
      'Your battery is charging at a fixed 2,000 W and nobody is steering it. So it goes on until it is full. In Homey choose Self-consumption for your battery, then it runs itself.'
    );
    expect(orderAloneText(-800, 'en')).toContain('is supplying at a fixed');
    expect(orderAloneText(0, 'en')).toContain('fixed at 0 W and nobody');
  });
});
