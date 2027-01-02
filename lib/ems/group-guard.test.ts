import { describe, expect, it } from 'vitest';
import {
  CAP_HOLD_MS,
  DEFAULT_GROUP,
  doubted,
  GROUP_IDLE,
  groupPlugViews,
  groupReading,
  groupStep,
  readGroupSettings,
  type GroupInput,
  type GroupPlugReading,
  type GroupState,
} from './group-guard';

const MIN = 60_000;
const T0 = Date.parse('2026-12-13T03:30:00+01:00');
const T = (min: number): number => T0 + min * MIN;
const hmOf = (ms: number): string => {
  const d = new Date(ms + 60 * MIN); // UTC + 1
  return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
};
const SHARED = {
  shared: true,
  amps: 16,
  plugs: ['w', 'v', 'k'],
  intervene: false,
};

function input(
  min: number,
  socket: number | null,
  plugs: { w?: number | null; v?: number | null; k?: number | null },
  extra: Partial<GroupInput> = {}
): GroupInput {
  const list: GroupPlugReading[] = [
    { id: 'w', name: 'Wasmachine', w: plugs.w === undefined ? 0 : plugs.w },
    { id: 'v', name: 'Vaatwasser', w: plugs.v === undefined ? 0 : plugs.v },
    { id: 'k', name: 'Kitchen', w: plugs.k === undefined ? 0 : plugs.k },
  ];
  return {
    nowMs: T0 + min * MIN,
    hmOf,
    settings: SHARED,
    batteryW: socket,
    batteryName: 'S2400 socket',
    plugs: list,
    p1W: null,
    others: { withValue: 10, total: 10 },
    mayAct: true,
    fullW: 2400,
    ...extra,
  };
}

/** Runs the minutes in order and returns every result. */
function replay(steps: GroupInput[], start: GroupState | null = null) {
  let s = start;
  return steps.map(i => {
    const r = groupStep(i, s);
    s = r.state;
    return r;
  });
}

describe('group settings', () => {
  it('reads only what it knows', () => {
    expect(readGroupSettings(null)).toEqual(DEFAULT_GROUP);
    expect(
      readGroupSettings({
        shared: true,
        amps: 16,
        plugs: ['a', 'a', '', 3, 'b'],
        intervene: true,
      })
    ).toEqual({ shared: true, amps: 16, plugs: ['a', 'b'], intervene: true });
    expect(readGroupSettings({ amps: 17 }).amps).toBe(16);
  });
});

describe('group reading', () => {
  it('adds the plugs and the socket, and names what is missing', () => {
    const r = groupReading(input(2, 2451, { w: 2286, v: null }));
    expect(r.limitW).toBe(3680);
    expect(r.othersW).toBe(2286);
    expect(r.groupW).toBe(4737);
    expect(r.amps).toBe(20.6);
    expect(r.pct).toBe(129);
    expect(r.missing).toEqual(['Vaatwasser']);
  });
});

describe('group guard, the night of 13-12', () => {
  it('lowers the charging at once while the washing machine heats (Live)', () => {
    const [a, b] = replay([
      input(0, 540, { w: 34 }),
      input(2, 2451, { w: 2286 }),
    ]);
    expect(a!.action).toBeNull();
    // 3 680 − 2 286 − 200 = 1 194 → 1 150 W.
    expect(b!.action).toEqual({ kind: 'cap', w: 1150 });
    expect(b!.message).toContain('20,6 A');
    expect(b!.message).toContain('hooguit 1.150 W');
    expect(b!.message).toContain('De apparaten gaan gewoon door');
    expect(b!.overload).toMatchObject({
      amps: 20.6,
      watts: 4737,
      batteryW: 2451,
    });
  });

  it('stops charging when the dishwasher heats too, raises later, lifts with room', () => {
    const steps = [
      input(2, 2451, { w: 2286 }), // cap 1 150
      input(3, 1200, { w: 2286 }), // battery follows: nothing new
      input(45, 1200, { w: 2189, v: 2454 }), // room < 300 → hold
      input(46, 40, { w: 136, v: 2479 }), // room 850, but changed 1 min ago
      input(56, 40, { w: 136, v: 2479 }), // 10 min later → raised to 850
      input(80, 900, { w: 0, v: 5 }), // room for full charging …
      input(84, 900, { w: 0, v: 5 }),
      input(85, 900, { w: 0, v: 5 }), // … for 5 min → lifted
    ];
    const r = replay(steps);
    expect(r.map(x => x.action)).toEqual([
      { kind: 'cap', w: 1150 },
      null,
      { kind: 'cap', w: 0 },
      null,
      { kind: 'cap', w: 850 },
      null,
      null,
      { kind: 'release' },
    ]);
    expect(r[2]!.message).toBeNull();
  });

  it('does not lift a ceiling within its first 10 minutes', () => {
    const r = replay([
      input(0, 2451, { w: 2286 }),
      input(1, 1200, { w: 0 }),
      input(6, 1200, { w: 0 }),
      input(9, 1200, { w: 0 }),
      input(10, 1200, { w: 0 }),
    ]);
    expect(r.map(x => x.action?.kind ?? null)).toEqual([
      'cap',
      null,
      null,
      null,
      'release',
    ]);
    expect(CAP_HOLD_MS).toBe(10 * MIN);
  });

  it('only warns while it may not act: after 2 minutes, then every 30', () => {
    const steps = [0, 1, 2, 3, 20, 32].map(m =>
      input(m, 2451, { w: 2286 }, { mayAct: false })
    );
    const r = replay(steps);
    expect(r.map(x => x.action)).toEqual([null, null, null, null, null, null]);
    expect(r.map(x => x.message !== null)).toEqual([
      false,
      false,
      true,
      false,
      false,
      true,
    ]);
    expect(r[2]!.message).toContain(
      'Laad met minder vermogen of wacht even met Wasmachine.'
    );
    expect(r[2]!.overload?.amps).toBe(20.6);
  });

  it('says why it does not act when the option is on but blocked', () => {
    const r = replay(
      [0, 2].map(m =>
        input(
          m,
          2451,
          { w: 2286 },
          { mayAct: false, whyNot: 'de scripts sturen' }
        )
      )
    );
    expect(r[1]!.message).toContain(
      'De app grijpt niet in: de scripts sturen.'
    );
  });

  it('says nothing when only the devices are over the limit (not the battery)', () => {
    // 07:52–08:07: washing machine and dishwasher together, battery 34 W.
    const r = replay(
      [0, 2, 5, 15].map(m => input(m, 34, { w: 2297, v: 2475 }))
    );
    expect(r.every(x => x.action === null && x.message === null)).toBe(true);
  });

  it('lifts a ceiling when it may no longer act', () => {
    const r = replay([
      input(0, 2451, { w: 2286 }),
      input(1, 1200, { w: 2286 }, { mayAct: false }),
    ]);
    expect(r[1]!.action).toEqual({ kind: 'release' });
  });

  it('does nothing without a shared group, and lifts what was on', () => {
    const on = replay([input(0, 2451, { w: 2286 })])[0]!.state;
    const r = groupStep(
      input(1, 2451, { w: 2286 }, { settings: { ...SHARED, shared: false } }),
      on
    );
    expect(r.action).toEqual({ kind: 'release' });
    expect(r.state).toEqual(GROUP_IDLE);
  });
});

describe('0.4.27: a ceiling in shadow is a charge power', () => {
  /** Minutes with the same load; `socket` gets the ceiling (W). */
  function run(
    mins: number,
    plugs: Parameters<typeof input>[2],
    socket: (capW: number) => number,
    start: GroupState,
    from: number,
    wasW: number | null
  ) {
    let s = start;
    const out: Array<{ min: number; action: unknown }> = [];
    for (let m = from; m < from + mins && s.cap !== null; m++) {
      const r = groupStep(input(m, socket(s.cap.w), plugs, { wasW }), s);
      s = r.state;
      if (r.action) out.push({ min: m, action: r.action });
    }
    return { s, out };
  }
  const first = (w: number, plugs: Parameters<typeof input>[2]) =>
    groupStep(input(0, w, plugs), null).state;

  it('never asks more than the battery drew: back instead of a higher power', () => {
    // Sunpura AI charges 1 000 W of sun beside 3 200 W: stop. One machine
    // is done: 1 500 W left. Before: "charge 1 950 W" from the grid.
    const s0 = first(1000, { w: 1700, v: 1500 });
    expect(s0.cap?.w).toBe(0);
    const { out } = run(20, { v: 1500 }, c => c + 38, s0, 1, 1000);
    expect(out).toEqual([{ min: 10, action: { kind: 'release' } }]);
  });

  it('a load that stays on: lifted after an hour when it fits, in Live not', () => {
    const s0 = first(2438, { w: 2286 });
    const { out } = run(180, { k: 1150 }, c => c + 38, s0, 1, 2438);
    expect(out).toEqual([
      { min: 10, action: { kind: 'cap', w: 2300 } },
      { min: 65, action: { kind: 'release' } },
    ]);
    const live = run(180, { k: 1150 }, c => c + 38, s0, 1, null);
    expect(live.out).toEqual([{ min: 10, action: { kind: 'cap', w: 2300 } }]);
  });

  it('a full battery is given back, so that it can help the house again', () => {
    const s0 = first(2438, { w: 2286 });
    const { out } = run(30, { w: 2286 }, () => 38, s0, 1, 2438);
    expect(out).toEqual([
      { min: 10, action: { kind: 'release', why: 'idle' } },
    ]);
  });

  it('a battery that gives power was changed in its own app: never a charge power', () => {
    const s0 = first(2438, { w: 2286 });
    // Neither higher (1 500 W) nor lower (two machines): only back.
    for (const plugs of [{ w: 1500 }, { w: 2286, v: 2400 }]) {
      const { out } = run(30, plugs, () => -600, s0, 1, 2438);
      expect(out).toEqual([
        { min: 10, action: { kind: 'release', why: 'idle' } },
      ]);
    }
  });
});

describe('0.4.27: what the guard cannot take for granted', () => {
  it('a silent plug keeps its last power: the ceiling stays until it reports', () => {
    let s = groupStep(input(0, 2451, { w: 2286 }), null).state;
    const actions: string[] = [];
    const at = (from: number, to: number, w: number | null): void => {
      for (let m = from; m < to; m++) {
        const r = groupStep(input(m, (s.cap?.w ?? 2400) + 38, { w }), s);
        s = r.state;
        expect(r.reading.othersW).toBe(w ?? 0); // the page: only what is measured
        if (r.action) actions.push(`${m} ${r.action.kind}`);
      }
    };
    at(1, 3, 2286);
    at(3, 33, null);
    expect(actions).toEqual([]);
    at(33, 40, 5);
    expect(actions).toEqual(['38 release']);
  });

  it('a plug that stays silent counts for two hours', () => {
    let s = groupStep(input(0, 2451, { w: 2286 }), null).state;
    let lifted = 0;
    for (let m = 1; m < 180 && s.cap !== null; m++) {
      const r = groupStep(input(m, s.cap.w + 38, { w: null }), s);
      s = r.state;
      if (r.action?.kind === 'release') lifted = m;
    }
    expect(lifted).toBe(126);
  });

  it('a battery that does not follow its ceiling is asked again, with a message every half hour', () => {
    let s = groupStep(input(0, 2451, { w: 2286 }), null).state;
    const again: number[] = [];
    const told: number[] = [];
    for (let m = 1; m <= 62; m++) {
      const r = groupStep(input(m, 2451, { w: 2286 }), s);
      s = r.state;
      if (r.action) {
        expect(r.action).toEqual({ kind: 'cap', w: 1150, again: true });
        again.push(m);
      }
      if (r.message) {
        told.push(m);
        expect(r.message).toMatch(
          /de accu laadt door, terwijl de app om hooguit 1\.150 W vroeg\. .* door de accu en Wasmachine\./
        );
        expect(r.overload?.amps).toBe(20.6);
      }
    }
    expect(again.slice(0, 3)).toEqual([2, 4, 6]);
    expect(told).toEqual([30, 60]);
  });
});

describe('group out (13-12 04:24)', () => {
  it('sees the group out once most of its plugs fall silent, and back', () => {
    const live = { w: 133, v: 2491, k: 0 };
    const gone = { w: null, v: null, k: null };
    const steps = [
      input(53, 2464, live, { p1W: 5043 }), // 04:23
      input(54, 2462, live, { p1W: 221 }), // 04:24: the meter falls 4,8 kW
      input(56, null, live, { p1W: 218 }), // 04:26: the socket is silent
      input(65, null, gone, { p1W: 242, mayAct: false }), // 04:35: all silent
      input(70, null, gone, { p1W: 233 }),
      input(261, 34, { w: 2297, v: 2475, k: 0 }, { p1W: 4588 }), // 07:51
    ];
    const r = replay(steps);
    expect(r[2]!.message).toBeNull();
    expect(r[3]!.message).toContain('lijkt om 04:24 uitgevallen');
    expect(r[3]!.message).toContain(
      'S2400 socket, Wasmachine, Vaatwasser en Kitchen meten niets meer'
    );
    expect(r[3]!.state.out?.dropW).toBe(4822);
    expect(r[4]!.message).toBeNull();
    expect(r[5]!.message).toBe(
      `07:51 – De groep van de accu is weer aan; hij was 3 u 27 min uit.`
    );
  });

  it('is not an outage when the other plugs fall silent too (a radio glitch)', () => {
    const live = { w: 133, v: 10, k: 0 };
    const gone = { w: null, v: null, k: null };
    const r = replay([
      input(0, 40, live),
      input(5, null, gone, { others: { withValue: 1, total: 10 } }),
    ]);
    expect(r[1]!.message).toBeNull();
    expect(r[1]!.state.out).toBeNull();
  });
});

describe('0.7.8: the plug of the battery cannot be reached', () => {
  const none = { w: null, v: null, k: null };
  const away = { plugAway: true };

  it('its own number counts for the limit, not for an outage', () => {
    const r = replay([
      input(0, 38, { w: 2300 }),
      // Everything silent, and the battery answers on its own cells.
      input(1, 0, none, away),
      input(2, 0, none, away),
      input(3, 2400, none, away),
      input(4, 2400, none, away),
      input(5, 0, none, away),
      input(6, 0, none, away),
    ]);
    expect(r[1]!.message).toContain('uitgevallen');
    expect(r[1]!.reading.batteryW).toBe(0);
    expect(r[2]!.message).toBeNull();
    // It charges, so there is power: the guard goes on at once.
    expect(r[3]!.message).toContain('is weer aan');
    expect(r[3]!.action).toEqual({ kind: 'cap', w: 1150 });
    expect(r[3]!.state.out).toBeNull();
    for (const x of r.slice(4)) {
      expect(x.message ?? '').not.toContain('uitgevallen');
      expect(x.state.out).toBeNull();
    }
  });

  it('while it charges, plugs that fall silent are no outage', () => {
    const r = replay([
      input(0, 2438, { w: 300 }),
      input(1, 2400, none, away),
      input(2, 2400, none, away),
      // The fuse: now the charging stops as well.
      input(3, 0, none, away),
    ]);
    expect(r[1]!.state.out).toBeNull();
    expect(r[2]!.state.out).toBeNull();
    expect(r[3]!.message).toContain('uitgevallen');
  });
});

describe('0.4.28: a plug behind another plug counts once', () => {
  // The owner, 15-12: the clock sits behind the desk, the shed behind the garden
  // socket; all ticked on the group.
  const NAMES: Array<[string, string]> = [
    ['cook', 'Kitchen'],
    ['garden', 'Buitenstekker'],
    ['shed', 'Schuur'],
    ['desk', 'Desk'],
    ['clock', 'Lights'],
    ['dining', 'Dining area'],
    ['wash', 'Wasmachine'],
  ];
  const PARENTS = new Map([
    ['clock', 'desk'],
    ['shed', 'garden'],
  ]);
  type Watts = Record<string, number | null>;
  const at = (
    min: number,
    socket: number,
    w: Watts,
    extra: Partial<GroupInput> = {}
  ): GroupInput => ({
    ...input(min, socket, {}),
    plugs: NAMES.map(([id, name]) => ({
      id,
      name,
      w: w[id] === undefined ? 0 : w[id],
    })),
    parents: PARENTS,
    ...extra,
  });
  const EVENING: Watts = {
    cook: 1669,
    garden: 60,
    desk: 30,
    clock: 24,
    dining: 6,
    wash: 1,
  };

  it('the evening of 15-12: 1,196 W, without the 24 W of the clock on top', () => {
    const now = at(0, -570, EVENING);
    expect(groupReading(now).groupW).toBe(1196);
    // Not known what sits behind what: every plug on its own, as before.
    for (const parents of [undefined, new Map<string, string>()]) {
      expect(groupReading({ ...now, parents }).groupW).toBe(1220);
    }
  });

  it('a heavy load in the shed no longer takes the charging down', () => {
    // 2 000 W in the shed, so 2 060 W at the garden socket, and 1 500 W of
    // charging: 3 560 W under the 3 680 W, where 0.4.27 counted 5 560 W.
    const w = { garden: 2060, shed: 2000 };
    const [r] = replay([at(0, 1500, w)]);
    expect(r!.reading).toMatchObject({ groupW: 3560, over: false });
    expect(r!.action).toBeNull();
    const [was] = replay([at(0, 1500, w, { parents: undefined })]);
    expect(was!.action).toEqual({ kind: 'cap', w: 0 });
  });

  it('really too much: the ceiling leaves what is measured, named once', () => {
    const w = { garden: 2060, shed: 2000 };
    const [r] = replay([at(0, 2451, w)]);
    // 3 680 − 2 060 − 200 = 1 420 → 1 400 W.
    expect(r!.action).toEqual({ kind: 'cap', w: 1400 });
    expect(r!.overload!.devices).toBe('Buitenstekker 2.060 W');
    expect(r!.message).toContain('vooral door de accu en Buitenstekker. De');
  });

  it('the plug in front lags behind: the one behind it counts and is named', () => {
    const [r] = replay([at(0, 2451, { garden: 60, shed: 2000, desk: 70 })]);
    expect(r!.reading.othersW).toBe(2070);
    // 3 680 − 2 070 − 200 = 1 410 → 1 400 W.
    expect(r!.action).toEqual({ kind: 'cap', w: 1400 });
    expect(r!.overload!.devices).toBe('Schuur 2.000 W, Desk 70 W');
  });

  it('the plug in front has no reading: the one behind it counts', () => {
    const r = groupReading(at(0, 2451, { garden: null, shed: 2000 }));
    expect(r).toMatchObject({ othersW: 2000, missing: ['Buitenstekker'] });
  });

  it('a silent plug in front holds nothing: its last power and the one behind it', () => {
    const [, r] = replay([
      at(0, 100, { garden: 2060, shed: 2000 }),
      at(1, 2451, { garden: null, shed: 1500 }),
    ]);
    expect(r!.reading.othersW).toBe(1500);
    // As 0.4.27: what the 2 060 W was may go on beside the 1 500 W.
    expect(r!.action).toEqual({ kind: 'cap', w: 0 });
    expect(r!.overload!.devices).toBe('Schuur 1.500 W');
    expect(r!.message).toContain(
      'vooral door de accu en Schuur. Van Buitenstekker is er nu geen meting (laatst 2.060 W). De'
    );
  });

  it('a heater in the garden socket itself is not forgotten when that falls silent', () => {
    // Found by the review's simulation: 1 500 W in the socket itself, then
    // silent, then 2 000 W in the shed: 5 037 W, unseen for hours.
    const r = replay([
      at(0, 1537, { garden: 1500, shed: 0 }),
      at(1, 1537, { garden: null, shed: 0 }),
      at(2, 1537, { garden: null, shed: 2000 }),
    ]);
    expect(r.map(x => x.action)).toEqual([null, null, { kind: 'cap', w: 0 }]);
    const was = replay([
      at(0, 1537, { garden: 1500, shed: 0 }, { parents: undefined }),
      at(1, 1537, { garden: null, shed: 0 }, { parents: undefined }),
      at(2, 1537, { garden: null, shed: 2000 }, { parents: undefined }),
    ]);
    expect(r.map(x => x.action)).toEqual(was.map(x => x.action));
  });

  it('a plug in front that shows less for 5 minutes cannot hold the others', () => {
    // Two loads beside each other, set behind each other by mistake.
    const w = { garden: 1500, shed: 2000 };
    const r = replay([0, 1, 2, 3, 4, 5, 6].map(m => at(m, 1537, w)));
    expect(r.map(x => x.reading.othersW)).toEqual([
      2000, 2000, 2000, 2000, 2000, 3500, 3500,
    ]);
    expect(r[4]!.action).toBeNull();
    expect(r[5]!.action).toEqual({ kind: 'cap', w: 0 });
    expect(r[5]!.overload!.devices).toBe(
      'Schuur 2.000 W, Buitenstekker 1.500 W'
    );
    const { state } = r[6]!;
    expect([...doubted(state.doubt, T(6))]).toEqual(['garden']);
    const shed = (doubt?: ReadonlySet<string>) =>
      groupPlugViews(at(6, 0, w).plugs, PARENTS, doubt).find(
        p => p.id === 'shed'
      );
    expect(shed(doubted(state.doubt, T(6)))).toMatchObject({
      behind: null,
      counts: true,
      odd: { id: 'garden', name: 'Buitenstekker' },
    });
    // Not believed for a day, also while it looks right for a moment.
    const fine = { garden: 2060, shed: 2000 };
    const later = (min: number) => groupStep(at(min, 0, fine), state);
    expect(later(7).reading.othersW).toBe(4060);
    expect(later(6 + 23 * 60).reading.othersW).toBe(4060);
    expect(later(6 + 25 * 60).reading.othersW).toBe(2060);
    expect(later(6 + 25 * 60).state.doubt).toEqual({});
  });

  it('a load that switches on and off gives itself away too', () => {
    // Found by the second simulation: 4 of every 5 minutes, unseen for hours.
    for (const [on, off] of [
      [4, 1],
      [1, 1],
      [5, 5],
    ] as const) {
      const r = replay(
        Array.from({ length: 40 }, (_, m) =>
          at(m, 1500, { garden: 1500, shed: m % (on + off) < on ? 2000 : 0 })
        )
      );
      const first = r.findIndex(x => x.action !== null);
      // The sixth minute with 2 000 W behind a plug that shows 1 500 W.
      expect(first).toBe(5 + Math.floor(5 / on) * off);
      expect(r[first]!.action).toEqual({ kind: 'cap', w: 0 });
    }
  });

  it('what is behind a plug in doubt does not hang on the next one up', () => {
    // 2 000 W on its own, set behind the desk (1 000 W), which really is
    // behind the garden socket (2 500 W).
    const parents = new Map([
      ['shed', 'desk'],
      ['desk', 'garden'],
    ]);
    const w = { garden: 2500, desk: 1000, shed: 2000 };
    const r = replay([0, 1, 2, 3, 4, 5].map(m => at(m, 600, w, { parents })));
    expect(r[4]!.reading.othersW).toBe(2500);
    expect(r[5]!.reading.othersW).toBe(4500);
    expect(r[5]!.action).toEqual({ kind: 'cap', w: 0 });
  });

  it('a corrected setting starts afresh', () => {
    const w = { garden: 1000, shed: 2000, desk: 900 };
    const wrong = new Map([
      ['shed', 'garden'],
      ['desk', 'garden'],
    ]);
    const { state } = replay(
      [0, 1, 2, 3, 4, 5].map(m => at(m, 0, w, { parents: wrong }))
    )[5]!;
    const still = groupStep(at(6, 0, w, { parents: wrong }), state);
    expect(still.reading.othersW).toBe(3900);
    const right = new Map([['desk', 'garden']]);
    const r = groupStep(at(6, 0, w, { parents: right }), state);
    expect(r.reading.othersW).toBe(3000);
    expect(r.state.doubt).toEqual({});
    // Also when the wrong one was further down the line.
    const w3 = { garden: 2500, desk: 1000, shed: 3000 };
    const deep = new Map([
      ['shed', 'desk'],
      ['desk', 'garden'],
    ]);
    const was = replay(
      [0, 1, 2, 3, 4, 5].map(m => at(m, 0, w3, { parents: deep }))
    )[5]!;
    expect(was.reading.othersW).toBe(6500);
    const now = groupStep(at(6, 0, w3, { parents: right }), was.state);
    expect(now.reading.othersW).toBe(5500);
    expect(now.state.doubt).toEqual({});
  });

  it('lagging a few minutes, a small difference or silence is no doubt', () => {
    const lag = (m: number): Watts =>
      m % 5 === 4 ? { garden: 2060, shed: 2000 } : { garden: 60, shed: 2000 };
    const minutes = Array.from({ length: 30 }, (_, m) => m);
    for (const w of [
      lag,
      (): Watts => ({ garden: 1950, shed: 2000 }), // two meters, 2,5 % apart
      (): Watts => ({ garden: 10, shed: 55 }),
      (): Watts => ({ garden: null, shed: 2000 }),
    ]) {
      const r = replay(minutes.map(m => at(m, 0, w(m))));
      expect([...doubted(r[29]!.state.doubt, T(29))]).toEqual([]);
    }
  });

  it('a silent plug behind a measured one adds nothing', () => {
    const [, r] = replay([
      at(0, 100, { garden: 2060, shed: 2000 }),
      at(1, 2451, { garden: 2060, shed: null }),
    ]);
    expect(r!.reading.missing).toEqual(['Schuur']);
    expect(r!.action).toEqual({ kind: 'cap', w: 1400 });
    expect(r!.message).toContain('de accu en Buitenstekker. De');
    expect(r!.message).not.toContain('geen meting');
  });

  it('but its last power stays when the plug in front shows less', () => {
    const [, r] = replay([
      at(0, 100, { garden: 2060, shed: 2000 }),
      at(1, 2451, { garden: 60, shed: null }),
    ]);
    // 3 680 − 2 000 − 200 = 1 480 → 1 450 W.
    expect(r!.action).toEqual({ kind: 'cap', w: 1450 });
    // 2 511 W is what is measured (10,9 A): the battery and these 60 W. With
    // the 2 000 W of the silent plug it is over the limit.
    expect(r!.overload!.amps).toBe(10.9);
    expect(r!.message).toContain(
      'trekt ± 19,4 A (grens 16 A). Dat komt vooral door de accu. Van Schuur is er nu geen meting (laatst 2.000 W).'
    );
  });

  it('the group out is still seen by all plugs, also those behind others', () => {
    const r = replay([
      at(0, 0, EVENING),
      at(1, 0, {
        cook: null,
        garden: null,
        shed: null,
        desk: null,
        clock: null,
        dining: null,
        wash: null,
      }),
    ]);
    expect(r[1]!.state.out?.names).toHaveLength(7);
  });

  it('for the page: where it counts already, and what makes up the sum', () => {
    const rows = (w: Watts) =>
      groupPlugViews(at(0, 0, w).plugs, PARENTS)
        .filter(p => p.id === 'garden' || p.id === 'shed')
        .map(p => [p.id, p.behind?.name ?? null, p.counts]);
    expect(rows({ garden: 2060, shed: 2000 })).toEqual([
      ['garden', null, true],
      ['shed', 'Buitenstekker', false],
    ]);
    // Lagging behind: the same place, but now the shed makes up the sum.
    expect(rows({ garden: 60, shed: 2000 })).toEqual([
      ['garden', null, false],
      ['shed', 'Buitenstekker', true],
    ]);
    // Without a reading there is nothing it is counted in.
    expect(rows({ garden: null, shed: 2000 })).toEqual([
      ['garden', null, false],
      ['shed', null, true],
    ]);
  });
});
