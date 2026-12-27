import { describe, expect, it } from 'vitest';
import type { OwnDevice } from './inside';
import { codeOf, linkOwn } from './link';

/**
 * 0.7.2 [S]: which device of the back-up is which one of now. A wrong plug at
 * the battery is wrong steering, so every case of the design and of the two
 * rounds of attack on it is here, in one line of words.
 */

const d = (
  id: string,
  kind: OwnDevice['kind'],
  name: string,
  ...codes: string[]
): OwnDevice => ({ id, kind, name, codes });

const four = [
  d('b1', 'battery', 'S2400', 'aa'),
  d('p1', 'pv', 'S2400 PV', 'bb'),
  d('m1', 'p1meter', 'P1-meter', 'cc'),
  d('s1', 'plug', 'Kettle', 'dd'),
];
const again = (more: (x: OwnDevice) => Partial<OwnDevice>): OwnDevice[] =>
  four.map(x => ({ ...x, id: `${x.id}n`, ...more(x) }));

/** "name:number" · "name:ask(names)" · "!" must · "*" battery · "=now". */
function words(
  then: OwnDevice[],
  now: OwnDevice[],
  said: Array<[string, string | null]> = [],
  at: string[] = []
): string {
  const r = linkOwn(then, now, new Map(said), new Set(at));
  return r.own
    .map(o => {
      const where =
        o.state === 'linked' || o.state === 'same'
          ? (r.ids.get(o.id) ?? o.id)
          : o.state +
            (o.choices ? `(${o.choices.map(c => c.name).join('/')})` : '');
      return `${o.name}:${where}${o.must ? '!' : ''}${o.atBattery ? '*' : ''}${o.now ? `=${o.now}` : ''}`;
    })
    .join(' ');
}

const two = [
  d('b1', 'battery', 'Shed', 'aa'),
  d('b2', 'battery', 'Attic', 'bb'),
];
const A = d('a', 'plug', 'Battery plug', 'sn1');
const W = d('b', 'plug', 'Kettle', 'sn2');

describe('battery, panels and P1 meter', () => {
  it.each<[string, string, string]>([
    [
      'nothing was added again',
      words(four, four),
      'S2400:b1 S2400 PV:p1 P1-meter:m1 Kettle:s1',
    ],
    [
      'all four again, the things themselves the same',
      words(
        four,
        again(() => ({}))
      ),
      'S2400:b1n S2400 PV:p1n P1-meter:m1n Kettle:s1n',
    ],
    [
      'battery, panels and P1 under another number, the plug by its own code',
      words(
        four,
        again(x => (x.kind === 'plug' ? {} : { codes: [`zz${x.id}`] }))
      ),
      'S2400:b1n S2400 PV:p1n P1-meter:m1n Kettle:s1n',
    ],
    [
      'the plug is not added yet',
      words(four, again(() => ({})).slice(0, 3)),
      'S2400:b1n S2400 PV:p1n P1-meter:m1n Kettle:missing',
    ],
    [
      'another battery in its place, one on one',
      words([two[0]!], [d('x', 'battery', 'S2400', 'c7')]),
      'Shed:x=S2400',
    ],
    [
      'panels after a new number of their battery',
      words([four[1]!], [d('q', 'pv', 'PV', 'x9')]),
      'S2400 PV:q=PV',
    ],
    [
      'no battery in the back-up: nothing holds it up',
      words([W], []),
      'Kettle:missing',
    ],
  ])('%s', (_, got, want) => expect(got).toBe(want));
});

describe('two batteries', () => {
  it.each<[string, string, string]>([
    [
      'their numbers known, their names swapped',
      words(two, [
        d('x', 'battery', 'Attic', 'aa'),
        d('y', 'battery', 'Shed', 'bb'),
      ]),
      'Shed:x=Attic Attic:y=Shed',
    ],
    [
      'other numbers, the same names',
      words(two, [
        d('x', 'battery', 'Attic', 'c1'),
        d('y', 'battery', 'Shed', 'c2'),
      ]),
      'Shed:y Attic:x',
    ],
    [
      'one is back with another name: no guess',
      words(two, [d('x', 'battery', 'Battery', 'c1')]),
      'Shed:missing! Attic:missing!',
    ],
    [
      'one is back: the other one need not be',
      words(two, [d('x', 'battery', 'Attic', 'bb')]),
      'Shed:missing Attic:x',
    ],
    [
      'both there, other numbers and other names: no guess',
      words(two, [
        d('x', 'battery', 'Home', 'c8'),
        d('y', 'battery', 'Home 2', 'c9'),
      ]),
      'Shed:missing! Attic:missing!',
    ],
    [
      'and then given the names of then',
      words(two, [
        d('x', 'battery', 'Shed', 'c8'),
        d('y', 'battery', 'Attic', 'c9'),
      ]),
      'Shed:x Attic:y',
    ],
    [
      'two of then with the name of one of now: no guess',
      words(
        [two[0]!, { ...two[1]!, name: 'Shed' }],
        [d('x', 'battery', 'Shed', 'c8'), d('y', 'battery', 'Home', 'c9')]
      ),
      'Shed:missing! Shed:missing!',
    ],
  ])('%s', (_, got, want) => expect(got).toBe(want));
});

describe('a plug is never guessed', () => {
  it.each<[string, string, string]>([
    [
      'the kettle is back, and there is a new one at the dryer',
      words(
        [A, W],
        [d('b2', 'plug', 'Kettle', 'sn2'), d('n', 'plug', 'Dryer', 'sn9')],
        [],
        ['a']
      ),
      'Battery plug:ask(Dryer)* Kettle:b2',
    ],
    [
      '… and the answer is no',
      words(
        [A, W],
        [d('b2', 'plug', 'Kettle', 'sn2'), d('n', 'plug', 'Dryer', 'sn9')],
        [['a', null]],
        ['a']
      ),
      'Battery plug:missing* Kettle:b2',
    ],
    [
      'only another plug',
      words([A], [d('n', 'plug', 'Kettle', 'sn2')], [], ['a']),
      'Battery plug:ask(Kettle)*',
    ],
    [
      '… and the answer is yes',
      words([A], [d('n', 'plug', 'Kettle', 'sn2')], [['a', 'n']], ['a']),
      'Battery plug:n*=Kettle',
    ],
    [
      'a code that something else has too: only a plug can be the plug',
      words(
        [d('a', 'plug', 'Kettle', 'k1'), d('p', 'pv', 'Panels', 'k1')],
        [d('n', 'plug', 'Kettle', 'k1')]
      ),
      'Kettle:n Panels:missing',
    ],
    [
      'the same name is no proof',
      words([A], [d('n', 'plug', 'Battery plug', 'sn7')], [], ['a']),
      'Battery plug:ask(Battery plug)*',
    ],
    [
      'read through the battery, places swapped: the code of the plug counts',
      words(
        [A, W],
        [
          d('a2', 'plug', 'Kettle', 'sn2'),
          d('b2', 'plug', 'Battery plug', 'sn1'),
        ],
        [],
        ['a']
      ),
      'Battery plug:b2* Kettle:a2',
    ],
    [
      'no codes known: asked, the same name first',
      words(
        [
          { ...A, codes: [] },
          { ...W, codes: [] },
        ],
        [d('x', 'plug', 'Another', 'q1'), d('y', 'plug', 'Kettle', 'q2')],
        [],
        ['a']
      ),
      'Battery plug:ask(Another/Kettle)* Kettle:ask(Kettle/Another)',
    ],
    [
      'the same plug chosen twice: the second is asked again',
      words(
        [A, W],
        [d('x', 'plug', 'Dryer', 'q1'), d('y', 'plug', 'Lamp', 'q2')],
        [
          ['a', 'x'],
          ['b', 'x'],
        ],
        ['a']
      ),
      'Battery plug:x*=Dryer Kettle:ask(Lamp)',
    ],
    [
      'the chosen plug is gone from Homey meanwhile: asked again',
      words([A], [d('y', 'plug', 'Lamp', 'q2')], [['a', 'x']], ['a']),
      'Battery plug:ask(Lamp)*',
    ],
    [
      'chosen, but that number is no plug: asked again',
      words(
        [A],
        [d('y', 'plug', 'Lamp', 'q2'), d('b9', 'battery', 'S2400', 'zz')],
        [['a', 'b9']],
        ['a']
      ),
      'Battery plug:ask(Lamp)*',
    ],
    [
      'it writes its number another way now: one code in common is enough',
      words(
        [d('a', 'plug', 'Battery plug', 'k1')],
        [d('n', 'plug', 'Something', 'k9', 'k1')],
        [],
        ['a']
      ),
      'Battery plug:n*=Something',
    ],
    [
      'two of then with one code (a plug that was replaced): no guess',
      words(
        [d('a', 'plug', 'One', 'k1'), d('b', 'plug', 'Two', 'k1')],
        [d('n', 'plug', 'Three', 'k1')]
      ),
      'One:ask(Three) Two:ask(Three)',
    ],
    [
      'two of now with the code of one of then: no guess',
      words(
        [d('a', 'plug', 'One', 'k1')],
        [d('n', 'plug', 'Three', 'k1'), d('m', 'plug', 'Four', 'k1')]
      ),
      'One:ask(Four/Three)',
    ],
  ])('%s', (_, got, want) => expect(got).toBe(want));

  it('the number it always had: that is the one, also without a code', () => {
    const bare = [d('a', 'plug', 'Battery plug'), d('b', 'battery', 'S2400')];
    const r = linkOwn(bare, bare, new Map(), new Set());
    expect(r.own.map(o => o.state)).toEqual(['same', 'same']);
    expect(r.ids.size).toBe(0);
  });

  it('a code of its own kind counts, whatever else has it too', () => {
    const now = [
      d('n', 'plug', 'Lamp', 'aa'),
      d('m', 'battery', 'Attic', 'aa'),
      d('o', 'battery', 'Barn', 'bb'),
    ];
    expect(words([d('b1', 'battery', 'Shed', 'aa')], now)).toBe('Shed:m=Attic');
  });

  it('a battery that is not there is never a plug, whoever says so', () => {
    const then = [d('b1', 'battery', 'S2400', 'aa')];
    const now = [d('n', 'plug', 'S2400', 'aa'), d('m', 'pv', 'Panels', 'aa')];
    expect(words(then, now)).toBe('S2400:missing!');
    expect(words(then, now, [['b1', 'n']])).toBe('S2400:missing!');
  });

  it('says which one the user chose, so he can change his mind', () => {
    const at = new Set<string>();
    const now = [d('n', 'plug', 'Kettle', 'sn2')];
    const yes = linkOwn([A], now, new Map([['a', 'n']]), at);
    expect(yes.own).toEqual([
      {
        id: 'a',
        name: 'Battery plug',
        kind: 'plug',
        state: 'linked',
        now: 'Kettle',
        said: true,
      },
    ]);
    // Linked by itself: nothing to change.
    expect(linkOwn([W], now, new Map(), at).own[0]).not.toHaveProperty('said');
  });
});

it('a code is twelve figures, and never the number itself', () => {
  expect(codeOf('SN0123456789')).toMatch(/^[0-9a-f]{12}$/);
  expect(codeOf('SN0123456789')).not.toBe(codeOf('SN0123456780'));
});
