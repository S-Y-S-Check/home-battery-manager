import { describe, expect, it } from 'vitest';
import { type AskFacts, openAsks, readAsksLater } from './open-asks';

/** Someone who set all up and answered everything. */
const NONE: AskFacts = {
  mode: 'shadow',
  peaks: null,
  away: [],
  replacing: null,
  group: [],
  ticked: [],
  parents: new Map(),
  support: { reason: 'model', ask: false },
  model: 'S2400',
  capStored: true,
  noOther: true,
  roles: { grid: [{ deviceId: 'p1' }] },
  feedIn: { date: '2026-12-26', end: '2027-01-01', supplier: null, rule: null },
  later: null,
};
const KETTLE = { name: 'Kettle', plug: 'plug-1', plugName: 'Kitchen' };
const kinds = (more: Partial<AskFacts>): string[] =>
  openAsks({ ...NONE, ...more }).map(a => a.kind);

describe('the questions that wait on a sheet, for tab Vandaag', () => {
  it('none when everything is answered', () => {
    expect(openAsks(NONE)).toEqual([]);
  });

  it('a new plug on the device of a named peak', () => {
    expect(openAsks({ ...NONE, peaks: { ask: KETTLE } })).toEqual([
      { id: 'peak:plug-1', kind: 'peak', peak: 'Kettle', plug: 'Kitchen' },
    ]);
    // Peaks, and nothing to ask about them.
    expect(kinds({ peaks: {} })).toEqual([]);
  });

  it('one about peaks at a time, as on their own card', () => {
    const lost = { plug: 'plug-2', plugName: 'Oven' };
    expect(openAsks({ ...NONE, peaks: { lost } })).toEqual([
      { id: 'lost:plug-2', kind: 'lost', plug: 'Oven' },
    ]);
    expect(kinds({ peaks: { ask: KETTLE, lost } })).toEqual(['peak']);
  });

  it('days that looked empty are one question, by the newest of them', () => {
    const day = (date: string, dayText: string) => ({ date, dayText });
    const away = [day('2026-12-20', 'zo 20-12'), day('2026-12-19', 'za 19-12')];
    expect(openAsks({ ...NONE, away })).toEqual([
      { id: 'away:2026-12-20', kind: 'away', days: ['za 19-12', 'zo 20-12'] },
    ]);
  });

  it('a replacement that is not finished', () => {
    const replacing = { from: 'old-1', fromName: 'Meter', toName: 'P1' };
    expect(openAsks({ ...NONE, replacing })).toEqual([
      { id: 'replace:old-1', kind: 'replace', old: 'Meter', new: 'P1' },
    ]);
  });

  it('plugs behind one that shows less: one question per plug in front', () => {
    const plug = (id: string, name: string, front?: string) => ({
      id,
      name,
      odd: front ? { id: front, name: `front ${front}` } : null,
    });
    const group = [
      plug('a', 'Washer', 'strip'),
      plug('b', 'Dryer', 'strip'),
      plug('strip', 'Strip'),
      plug('c', 'TV', 'desk'),
    ];
    const ticked = [...group.map(p => p.id), 'desk'];
    const parents = new Map([
      ['a', 'strip'],
      ['b', 'strip'],
      ['c', 'desk'],
    ]);
    expect(openAsks({ ...NONE, group, ticked, parents })).toEqual([
      {
        id: 'behind:strip',
        kind: 'behind',
        plugs: ['Washer', 'Dryer'],
        front: 'front strip',
        device: 'a',
      },
      {
        id: 'behind:desk',
        kind: 'behind',
        plugs: ['TV'],
        front: 'front desk',
        device: 'c',
      },
    ]);
    // One that is set behind nothing any more, or off the group: answered.
    parents.delete('b');
    const left = ticked.filter(id => id !== 'c');
    expect(openAsks({ ...NONE, group, ticked: left, parents })).toMatchObject([
      { id: 'behind:strip', plugs: ['Washer'] },
    ]);
    // Behind it by way of a plug that is not on the group: a question still.
    parents.set('a', 'tv').set('tv', 'strip');
    expect(
      openAsks({ ...NONE, group, ticked: left, parents }).map(a => a.id)
    ).toEqual(['behind:strip']);
  });
});

describe('which model the battery is', () => {
  it('as long as nobody chose one', () => {
    expect(openAsks({ ...NONE, model: null })).toEqual([
      { id: 'model', kind: 'model' },
    ]);
    // Also in Live, for a battery the app recognised by itself.
    expect(kinds({ model: null, mode: 'live' })).toEqual(['model']);
  });

  it('not without a battery, nor for another brand: that sheet asks no model', () => {
    expect(kinds({ model: null, support: null })).toEqual([]);
    expect(
      kinds({ model: null, support: { reason: 'brand', ask: true } })
    ).toEqual([]);
  });

  it('not twice: Live that asks for the tick, or a capacity to choose, says it', () => {
    const support = { reason: 'unknown' as const, ask: true };
    expect(kinds({ model: null, support, mode: 'live' })).toEqual([]);
    expect(kinds({ model: null, support, mode: 'shadow' })).toEqual(['model']);
    expect(kinds({ model: null, capStored: null })).toEqual([]);
  });
});

describe('whether anything else steers the battery', () => {
  it('until it is answered, with yes or with no', () => {
    expect(openAsks({ ...NONE, noOther: null })).toEqual([
      { id: 'other', kind: 'other' },
    ]);
    for (const noOther of [true, false]) expect(kinds({ noOther })).toEqual([]);
  });

  it('not when its switch was chosen: then the answer is known', () => {
    const roles = { ems_switch: [{ deviceId: 'x' }] };
    expect(kinds({ noOther: null, roles })).toEqual([]);
    // An empty role is no choice.
    expect(kinds({ noOther: null, roles: { ems_switch: [] } })).toEqual([
      'other',
    ]);
  });

  it('only in Schaduw: Live says itself why it waits, and Uit does nothing', () => {
    for (const mode of ['live', 'off', null] as const)
      expect(kinds({ noOther: null, mode })).toEqual([]);
    expect(kinds({ noOther: null, support: null })).toEqual([]);
  });
});

describe('what fed-in power is worth once net metering has ended', () => {
  const FIXED = { usable: false };
  const at = (date: string, more: object = {}): string[] =>
    kinds({
      feedIn: { date, end: '2027-01-01', supplier: null, rule: FIXED, ...more },
    });

  it('from that day on, as long as no supplier is chosen', () => {
    // Until then "Moet ik iets doen?" says it by itself (setupEnds).
    expect(at('2026-12-31')).toEqual([]);
    expect(at('2027-01-01')).toEqual(['supplier']);
    expect(at('2027-03-14')).toEqual(['supplier']);
    expect(at('2027-01-01', { supplier: 'zonneplan' })).toEqual([]);
  });

  it('only when the app has to do with a fixed amount', () => {
    expect(at('2027-01-01', { rule: { usable: true } })).toEqual([]);
    // Not read yet, as right after a start.
    expect(at('2027-01-01', { rule: null })).toEqual([]);
    expect(at('2027-01-01', { end: '' })).toEqual([]);
  });
});

describe('the order, and what was put away', () => {
  const ALL: Partial<AskFacts> = {
    peaks: { ask: KETTLE },
    away: [{ date: '2026-12-20', dayText: 'zo 20-12' }],
    replacing: { from: 'old-1', fromName: 'Meter', toName: 'P1' },
    group: [{ id: 'a', name: 'A', odd: { id: 'b', name: 'B' } }],
    ticked: ['a', 'b'],
    parents: new Map([['a', 'b']]),
    model: null,
    noOther: null,
    feedIn: {
      date: '2027-01-02',
      end: '2027-01-01',
      supplier: null,
      rule: { usable: false },
    },
  };

  it('first what goes on being wrong meanwhile', () => {
    expect(kinds(ALL)).toEqual([
      'supplier',
      'replace',
      'behind',
      'away',
      'peak',
      'model',
      'other',
    ]);
  });

  it('"Later": that one does not come back, the others stay', () => {
    expect(kinds({ ...ALL, later: ['peak:plug-1', 'other'] })).toEqual([
      'supplier',
      'replace',
      'behind',
      'away',
      'model',
    ]);
    // Another plug, another day: another question.
    expect(
      kinds({
        later: ['peak:plug-1', 'away:2026-12-20'],
        peaks: { ask: { ...KETTLE, plug: 'plug-9' } },
        away: [{ date: '2026-12-21', dayText: 'ma 21-12' }],
      })
    ).toEqual(['away', 'peak']);
  });

  it('empty days: once put away only newer ones are asked about', () => {
    const day = (date: string): { date: string; dayText: string } => ({
      date,
      dayText: date.slice(8),
    });
    const later = ['away:2026-12-20', 'model', 'away:2026-12-11'];
    // The newest of them answered on its own card: the older ones stay away.
    expect(kinds({ later, away: [day('2026-12-19')] })).toEqual([]);
    expect(
      openAsks({
        ...NONE,
        later,
        away: [day('2026-12-22'), day('2026-12-20'), day('2026-12-19')],
      })
    ).toEqual([{ id: 'away:2026-12-22', kind: 'away', days: ['22'] }]);
  });

  it('every question can be put away: its id is one the app keeps', () => {
    const odd = { ...KETTLE, plug: 'homey:device:x y/1' };
    const all = openAsks({ ...NONE, ...ALL, peaks: { ask: odd } });
    expect(readAsksLater(all.map(a => a.id))).toEqual(all.map(a => a.id));
  });

  it('what is stored is read with care, the newest hundred of it', () => {
    for (const raw of [null, undefined, 'x', { model: true }])
      expect(readAsksLater(raw)).toEqual([]);
    expect(readAsksLater(['model', 5, '', 'a b', 'model', 'peak:1'])).toEqual([
      'model',
      'peak:1',
    ]);
    const many = Array.from({ length: 130 }, (_, i) => `peak:${i}`);
    expect(readAsksLater(many)).toEqual(many.slice(30));
  });
});
