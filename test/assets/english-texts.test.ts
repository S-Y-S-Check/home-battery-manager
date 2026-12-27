import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { adviceText, type ApplianceView } from '../../lib/ems/appliances';
import { liveBlockText } from '../../lib/ems/battery-set-read';
import { EXEC_CONFIG } from '../../lib/ems/exec';
import {
  groupStep,
  outageText,
  type GroupInput,
  type GroupState,
} from '../../lib/ems/group-guard';
import { giveBackText, modeName } from '../../lib/ems/group-restore';
import { groupStartText, type GroupStart } from '../../lib/ems/group-start';
import { liveStoppedText } from '../../lib/ems/live-say';
import {
  LiveSteer,
  type LiveBattery,
  type LiveRunInput,
} from '../../lib/ems/live';
import {
  LIVE_WHY,
  LIVE_WHY_EN,
  liveWhy,
  plainGuard,
  plainGuardIn,
} from '../../lib/ems/live-text';
import {
  localTime,
  PLAN_B_CONFIG,
  type PlanAction,
  type PlanBlock,
  type PlanResult,
  type PlanRow,
} from '../../lib/ems/planner';
import { blockReasons, spanText } from '../../lib/ems/reasons';
import type { BlockAction } from '../../lib/ems/schedule';
import {
  interlock,
  standText,
  type InterlockInput,
  type LiveCommand,
} from '../../lib/ems/steer';
import type { TextLang } from '../../lib/ems/text-lang';
import { world as setWorld } from '../set-world';
import { openSettings, type FakeEl } from '../settings/page-runner';

/**
 * 0.6.0: the texts that were still Dutch on an English Homey: the start
 * advice and the group tip (tab Devices), the why of a plan block, the
 * reasons of the safety lock and what Live, the guard and the group guard
 * say. Here every new English sentence, that the Dutch one is what it was
 * (the default), and that nothing compares these words any more: the lock
 * by its code, "Live refused" by a flag, the page by the codes.
 *
 * Amounts: with a point in what is page only (the advice, the tip, the
 * reasons on tab Plan), with a comma in what is or goes into a message.
 */

const AMS = 'Europe/Amsterdam';

/** Dutch words that must not be left in an English sentence. */
const DUTCH =
  /\b(de|het|een|niet|accu|laden|laadt|ontladen|bewaren|stroom|zon|huis|uit|voor|naar|lukte|groep|grens|apparaat|apparaten|beurt|goedkoper|duurder|vannacht|morgen|zelfconsumptie|schakelaar|sturing|bij|maar|ook|kijk|sinds|oud|gestopt|terugval|wacht|geweigerd|hooguit|weer|zonder|met)\b/i;
const noDutch = (text: string): void => {
  expect(text, text).not.toMatch(DUTCH);
};
/** Every number of a sentence, with a point: the same in both languages. */
const numbers = (text: string): string[] =>
  (text.match(/\d+(?:[.,]\d+)?/g) ?? []).map(x => x.replace(',', '.'));

describe('Insight, Devices: the start advice in English', () => {
  const t0 = Date.parse('2026-12-06T12:15:00Z'); // 13:15 local
  const later = {
    id: 'dw',
    name: 'Dishwasher',
    role: 'shift',
    parent: null,
    className: 'dishwasher',
    learn: null,
    advice: {
      startQ: 8,
      cost: 0.39,
      nowCost: 0.78,
      saving: 0.39,
      worstCost: 0.82,
      goodNow: false,
      startMs: t0 + 8 * 900_000,
      endMs: t0 + 14 * 900_000,
    },
    hours: null,
  } as unknown as ApplianceView;
  const now = {
    ...later,
    advice: {
      ...later.advice!,
      startQ: 0,
      cost: 0.78,
      saving: 0,
      goodNow: true,
      startMs: t0,
      endMs: t0 + 6 * 900_000,
    },
  } as ApplianceView;

  it('the best start, with the delay for the device itself', () => {
    expect(adviceText(later, AMS, t0, 'en')).toBe(
      'Dishwasher: best start this afternoon 15:15 (done ± 16:45), € 0.39 per run against € 0.78 if you start now: € 0.39 cheaper. Delayed start on the device: start in 2 h (or ready in 3 h 30 min).'
    );
    expect(adviceText(later, AMS, undefined, 'en')).toBe(
      'Dishwasher: best start 15:15 (done ± 16:45), € 0.39 per run against € 0.78 if you start now: € 0.39 cheaper.'
    );
  });

  it('now is a good moment, and starting now is fine', () => {
    expect(adviceText(now, AMS, undefined, 'en')).toBe(
      'Dishwasher: now is a good moment (€ 0.78 per run; at the cheapest moment of the coming hours € 0.78 per run).'
    );
    const fine = {
      ...now,
      advice: { ...now.advice!, cost: 0.74 },
    } as ApplianceView;
    expect(adviceText(fine, AMS, undefined, 'en')).toBe(
      'Dishwasher: starting now is fine (€ 0.78 per run; at the cheapest moment of the coming hours € 0.74 per run).'
    );
  });

  it('Dutch is what it was, and is the default', () => {
    for (const v of [later, now]) {
      for (const at of [undefined, t0]) {
        const nl = adviceText(v, AMS, at)!;
        expect(adviceText(v, AMS, at, 'nl')).toBe(nl);
        const en = adviceText(v, AMS, at, 'en')!;
        noDutch(en);
        expect(nl).toMatch(/Dishwasher: (beste start|nu )/);
      }
    }
    expect(adviceText(later, AMS, t0)).toBe(
      'Dishwasher: beste start vanmiddag 15:15 (klaar ± 16:45), € 0,39 per beurt tegen € 0,78 als je nu start: € 0,39 goedkoper. Uitgestelde start op het apparaat: start over 2 u (of klaar over 3 u 30 min).'
    );
    expect(adviceText({ ...later, advice: null }, AMS, t0, 'en')).toBeNull();
  });
});

describe('Insight, Devices: the group tip in English', () => {
  const T0 = Date.parse('2026-12-13T01:00:00Z'); // 02:00 local
  const alt = { startMs: T0 + 14 * 900_000, endMs: T0 + 20 * 900_000 };
  const g: GroupStart = {
    chargeW: 2400,
    capW: 1100,
    seen: false,
    mayAct: true,
    withName: 'Dishwasher',
    sumW: 4764,
    alt: { ...alt, extraEur: 0.01 },
  };
  const en = (x: GroupStart | null): string | null =>
    groupStartText(x, 16, T0, AMS, 'en');

  it('the battery charges too, the other device, and the other start', () => {
    expect(en(g)).toBe(
      'The battery will be charging then too, on the same circuit; during the run the app lets it charge at 1,100 W at most. If Dishwasher runs then too, the two devices together draw ± 4.8 kW, more than the 16 A circuit can supply (3.7 kW); the battery waits meanwhile. Prefer not to run them together? Then start tonight 05:30 (€ 0.01 more expensive).'
    );
  });

  it('every other form of it', () => {
    expect(en({ ...g, capW: 0, withName: null, alt: null })).toBe(
      'The battery will be charging then too, on the same circuit; while the device draws a lot of power the app lets it wait.'
    );
    // 0.6.0: under 1000 W there is no thousands space; the space before the
    // unit stays a space ("800 W", not "800,W").
    expect(en({ ...g, capW: 800, withName: null, alt: null })).toBe(
      'The battery will be charging then too, on the same circuit; during the run the app lets it charge at 800 W at most.'
    );
    expect(
      en({ ...g, seen: true, mayAct: false, withName: null, alt: null })
    ).toBe(
      'The battery has also been charging around that time lately, on the same circuit.'
    );
    expect(
      en({
        ...g,
        chargeW: 0,
        sumW: 3700,
        alt: { ...alt, extraEur: 0 },
      })
    ).toBe(
      'If Dishwasher runs then too, the two devices together draw ± 3.7 kW, slightly more than the 16 A circuit can supply (3.7 kW). Prefer not to run them together? Then start tonight 05:30 (costs the same).'
    );
    expect(en(null)).toBeNull();
    expect(en({ ...g, chargeW: 0, alt: null })).toBeNull();
  });

  it('Dutch is what it was, and is the default', () => {
    const nl = groupStartText(g, 16, T0, AMS);
    expect(nl).toBe(
      'De accu laadt dan ook, op dezelfde groep; tijdens de beurt laat de app hem met hooguit 1.100 W laden. Draait Dishwasher dan ook, dan vragen de twee apparaten samen ± 4,8 kW, meer dan de groep van 16 A kan geven (3,7 kW); zolang wacht de accu. Liever niet tegelijk? Start dan vannacht 05:30 (€ 0,01 duurder).'
    );
    expect(groupStartText(g, 16, T0, AMS, 'nl')).toBe(nl);
    noDutch(en(g)!);
  });
});

// --- the why of a plan block ---------------------------------------------

type Cell = [PlanAction, number, number, number?, number?];
function planOf(
  list: readonly Cell[],
  from = '2026-12-12T23:00:00Z' // 00:00 local on 13-12
): { rows: PlanRow[]; blocks: PlanBlock[] } {
  const t0 = Date.parse(from);
  const rows: PlanRow[] = list.map(([a, p, soc, rw = 0, dw = 0], i) => ({
    t: t0 + i * 900_000,
    a,
    x: 0,
    soc,
    p,
    rw,
    dw,
  }));
  const blocks: PlanBlock[] = [];
  const hm = (i: number): string => localTime(t0 + i * 900_000, AMS).hm;
  rows.forEach((r, i) => {
    const last = blocks[blocks.length - 1];
    const { date } = localTime(r.t, AMS);
    if (last && last.a === r.a && last.date === date) {
      last.avgPrice = (last.avgPrice * last.n + r.p) / (last.n + 1);
      last.n += 1;
      last.endHm = hm(i + 1);
      last.socEnd = r.soc;
    } else {
      blocks.push({
        a: r.a,
        date,
        startHm: hm(i),
        endHm: hm(i + 1),
        n: 1,
        avgPrice: r.p,
        socEnd: r.soc,
      });
    }
  });
  return { rows, blocks };
}
type In = Parameters<typeof blockReasons>[0];
const bat = {
  zone: AMS,
  soc0: 50,
  floorPct: 10,
  battery: PLAN_B_CONFIG.battery,
};
const reasonIn = (
  list: readonly Cell[],
  houseW: number | number[],
  over: Partial<In> = {},
  from?: string
): In => {
  const p = planOf(list, from);
  return {
    ...p,
    ...bat,
    houseW: Array.isArray(houseW) ? houseW : p.rows.map(() => houseW),
    res: null,
    rte: 0.83,
    ...over,
  };
};
const hold = (n: number, p: number, soc: number): Cell[] =>
  Array.from({ length: n }, () => ['HOLD', p, soc] as Cell);
const keep: BlockAction = { kind: 'strategy', strategy: 'hold' };

/** Plans that reach every sentence of blockReasons. */
const PLANS: Array<[string, In]> = [
  [
    'charge cheap, hold for the peak',
    reasonIn(
      [
        ['G1800', 0.2, 40],
        ['G1800', 0.22, 55],
        ['HOLD', 0.3, 55],
        ['SELF', 0.42, 45],
        ['SELF', 0.4, 35],
      ],
      [400, 400, 400, 800, 800],
      { res: 30, soc0: 25 }
    ),
  ],
  [
    'charge that is not cheap',
    reasonIn(
      [
        ['G1200', 0.4, 50],
        ['SELF', 0.3, 45],
      ],
      [500, 800],
      { soc0: 45 }
    ),
  ],
  [
    'reserve, sun on the battery, charge for later',
    reasonIn(
      [
        ['HOLD', 0.3, 30],
        ['HOLD', 0.3, 30],
        ['SELF', 0.35, 29],
        ['HOLD', 0.31, 50],
        ['HOLD', 0.31, 52, 0, 400],
        ['G600', 0.2, 60, 0, 400],
      ],
      300,
      { res: 30 }
    ),
  ],
  [
    'self-consumption with sun and plugs, a fixed discharge',
    reasonIn(
      [
        ['SELF', 0.4, 50, 400],
        ['SELF', 0.4, 48, 400],
        ['D800', 0.45, 40],
      ],
      600,
      {
        devices: [
          [{ name: 'Servers', kwh: 0.05 }],
          [{ name: 'Servers', kwh: 0.05 }],
          [],
        ],
      }
    ),
  ],
  ['too little use to name', reasonIn([['SELF', 0.4, 50]], 100)],
  [
    'a part from the battery, then empty',
    reasonIn(
      [
        ['SELF', 0.4, 12],
        ['SELF', 0.4, 10],
        ['SELF', 0.4, 10],
        ['SELF', 0.4, 10],
      ],
      2000,
      { soc0: 14 }
    ),
  ],
  [
    'empty from the start',
    reasonIn(
      [
        ['SELF', 0.4, 10],
        ['SELF', 0.4, 10],
      ],
      1500,
      { soc0: 10 }
    ),
  ],
  [
    'an empty battery has nothing to keep',
    reasonIn([...hold(4, 0.3, 10), ['SELF', 0.35, 10]], 300, { soc0: 10 }),
  ],
  [
    'held by the weekly schedule',
    reasonIn([...hold(4, 0.55, 60), ['SELF', 0.49, 58]], 300, {
      soc0: 60,
      res: 30,
      constraints: [keep, keep, keep, keep, null],
    }),
  ],
  [
    'held partly by the weekly schedule',
    reasonIn([...hold(4, 0.55, 60), ['SELF', 0.49, 58]], 300, {
      soc0: 60,
      res: 30,
      constraints: [null, null, keep, keep, null],
    }),
  ],
  [
    'kept for later, nothing dearer after it',
    reasonIn([...hold(4, 0.55, 60), ['SELF', 0.49, 58]], 300, {
      soc0: 60,
      res: 30,
    }),
  ],
  [
    'kept for tomorrow',
    reasonIn(
      [...hold(2, 0.3, 60), ['SELF', 0.5, 55], ['SELF', 0.5, 50]],
      800,
      { soc0: 60 },
      '2026-12-13T22:30:00Z' // 23:30 local: the use is after midnight
    ),
  ],
  [
    'a sale to the grid',
    {
      ...reasonIn(
        [
          ['D800', 0.6, 50],
          ['D800', 0.62, 45],
        ],
        300
      ),
      rows: planOf([
        ['D800', 0.6, 50],
        ['D800', 0.62, 45],
      ]).rows.map(r => ({ ...r, tr: 1 as const })),
    },
  ],
];

describe('the why of a plan block in English', () => {
  it('the sentences, word for word', () => {
    const [charge, , reserve, self, little] = PLANS.map(([, i]) =>
      blockReasons(i, 'en')
    );
    expect(charge).toEqual([
      'The battery charges cheaply, at € 0.21 per kWh on average. The house uses that power later, when it costs € 0.41 on average: 2.0 times as much. Charging and discharging lose ± 17 %.',
      'The battery holds its charge for 00:45–01:15. Power then costs € 0.41 per kWh on average, against € 0.30 in these hours.',
      'The battery supplies what the house asks for and keeps the meter near zero: ± 0.4 kWh expected, at € 0.41 per kWh on average.',
    ]);
    expect(reserve![0]).toBe(
      'The battery does not discharge any further: the backup reserve of 30 % is kept.'
    );
    expect(reserve![2]).toBe(
      'Discharging pays too little then (€ 0.31 per kWh on average). Meanwhile the sun tops up the battery.'
    );
    expect(reserve![3]).toBe(
      'The battery charges for later use, at € 0.20 per kWh on average. The sun adds ± 0.1 kWh.'
    );
    expect(self).toEqual([
      'The battery supplies what the house asks for and keeps the meter near zero: ± 0.1 kWh expected, at € 0.40 per kWh on average. The sun on the roof gives ± 0.2 kWh. Most of it goes to Servers.',
      'The weekly schedule is set to discharge at a fixed power. Power then costs € 0.45 per kWh on average.',
    ]);
    expect(little).toEqual([
      'The battery supplies what the house asks for and keeps the meter near zero. That is almost nothing.',
    ]);
    const by = (name: string): string[] =>
      blockReasons(PLANS.find(([n]) => n === name)![1], 'en');
    expect(by('charge that is not cheap')[0]).toMatch(
      /^The battery charges at € 0\.40 per kWh on average\. The house uses that power later, when it costs € 0\.30 on average, so when power is cheaper\./
    );
    expect(by('a part from the battery, then empty')[0]).toMatch(
      /^The house asks for ± \d\.\d kWh at € 0\.40 per kWh on average\. The battery supplies ± \d\.\d kWh of that, the rest comes from the grid\.$/
    );
    expect(by('empty from the start')[0]).toBe(
      'The battery is at its minimum, so the house takes ± 0.8 kWh from the grid, at € 0.40 per kWh on average.'
    );
    expect(by('an empty battery has nothing to keep')[0]).toBe(
      'The battery is at its minimum (10 %) and cannot supply anything.'
    );
    expect(by('held by the weekly schedule')[0]).toBe(
      'The weekly schedule is set to hold. Power then costs € 0.55 per kWh on average.'
    );
    expect(by('held partly by the weekly schedule')[0]).toBe(
      'The weekly schedule is set to hold in part of these hours; the plan chose the rest itself. Power then costs € 0.55 per kWh on average.'
    );
    expect(by('kept for later, nothing dearer after it')[0]).toBe(
      'The battery holds its charge for later: discharging in these hours (€ 0.55 per kWh on average) pays no more than it will later on.'
    );
    expect(by('kept for tomorrow')[0]).toBe(
      'The battery holds its charge for tomorrow 00:00–00:30. Power then costs € 0.50 per kWh on average, against € 0.30 in these hours.'
    );
    expect(by('a sale to the grid')[0]).toBe(
      'Selling to the grid pays best in these hours. The power price is then € 0.61 per kWh on average.'
    );
  });

  it.each(PLANS)('%s: the same blocks and numbers as in Dutch', (_name, i) => {
    const nl = blockReasons(i);
    const en = blockReasons(i, 'en');
    expect(blockReasons(i, 'nl')).toEqual(nl);
    expect(en).toHaveLength(nl.length);
    en.forEach((text, k) => {
      noDutch(text);
      expect(numbers(text), text).toEqual(numbers(nl[k]!));
    });
    // 0.6.9: with a point, in the messages too.
    expect(en.join(' ')).not.toMatch(/\d,\d/);
  });

  it('the hours of a block', () => {
    expect(spanText('00:00', '00:00', 'en')).toBe('all day');
    expect(spanText('00:00', '00:00')).toBe('de hele dag');
    expect(spanText('22:00', '00:00', 'en')).toBe('22:00 to midnight');
  });
});

// --- the safety lock ------------------------------------------------------

describe('the reasons of the safety lock (steer.ts)', () => {
  const open: InterlockInput = {
    otherSwitch: false,
    noOtherEms: false,
    batteryReady: true,
  };
  const CASES: Array<[Partial<InterlockInput>, string[], string[], string[]]> =
    [
      [{}, [], [], []],
      [
        { otherSwitch: true },
        ['other_on'],
        [
          'de andere sturing staat aan (Instellen, Meters en zon), en twee sturingen tegelijk kan niet',
        ],
        [
          'the other control system is on (Set up, Meters and sun), and two at the same time is not possible',
        ],
      ],
      [
        { otherSwitch: undefined },
        ['other_unread'],
        [
          'de app kan de schakelaar van de andere sturing niet lezen (Instellen, Meters en zon)',
        ],
        [
          'the app cannot read the switch of the other control system (Set up, Meters and sun)',
        ],
      ],
      [
        { otherSwitch: null },
        ['other_unset'],
        [
          'de app weet niet of er een andere sturing is. Kies bij Instellen, Meters en zon de schakelaar daarvan, of bevestig dat er geen andere sturing is',
        ],
        [
          'the app does not know whether there is another control system. Choose its switch under Set up, Meters and sun, or confirm that there is none',
        ],
      ],
      [{ otherSwitch: null, noOtherEms: true }, [], [], []],
      [
        { batteryReady: false, blocked: 'x' },
        ['no_battery', 'blocked'],
        ['de accu is niet verbonden', 'x'],
        ['the battery is not connected', 'x'],
      ],
    ];

  it.each(CASES)(
    '%j: the same lock in both languages',
    (over, codes, nl, en) => {
      const a = interlock({ ...open, ...over });
      const b = interlock({ ...open, ...over }, 'en');
      expect(a.reasons).toEqual(nl);
      expect(b.reasons).toEqual(en);
      expect(a.codes).toEqual(codes);
      expect(b.codes).toEqual(codes);
      expect(b.ok).toBe(a.ok);
      expect(interlock({ ...open, ...over }, 'nl')).toEqual(a);
      en.filter(x => x !== 'x').forEach(noDutch);
    }
  );

  it('why Live is refused for the batteries', () => {
    expect(liveBlockText('many', 'en')).toBe(
      'more than one battery is in use; the app does show what it would do, but can steer only one battery so far'
    );
    expect(liveBlockText('stack', 'en')).toBe(
      'the battery is set as a Master with Slaves, and the app does not know yet how the Slaves follow a command'
    );
    expect(liveBlockText('match', 'en')).toBe(
      'the app cannot tell the batteries apart. Open the device settings of each battery and save them again'
    );
    expect(liveBlockText('gone', 'en')).toBe(
      'the battery the app was steering is no longer paired in Homey; the app does not take over another battery by itself'
    );
    expect(liveBlockText(null, 'en')).toBeNull();
    for (const b of ['many', 'stack', 'match', 'gone'] as const) {
      expect(liveBlockText(b, 'nl')).toBe(liveBlockText(b));
      expect(liveBlockText(b)).toMatch(/^(er is|de accu|de app)/);
    }
  });
});

// --- Live -----------------------------------------------------------------

const Q = 900_000;
const q0 = Date.parse('2026-12-12T14:00:00Z'); // Sat 15:00 local
const CONFIG = { ...EXEC_CONFIG, liveNotBefore: 0 };

class SimBattery implements LiveBattery {
  id = 'sim';
  m = 'homey';
  tp = 0;
  ok = true;
  writes: LiveCommand[] = [];
  mode(): string | null {
    return this.m;
  }
  targetPower(): number | null {
    return this.tp;
  }
  async apply(cmd: LiveCommand) {
    this.writes.push(cmd);
    if (!this.ok) return { ok: false, ms: 10_000 };
    if (cmd.kind === 'power') {
      this.m = 'homey';
      this.tp = cmd.watts;
    } else {
      this.m = cmd.mode;
      this.tp = 0;
    }
    return { ok: true, ms: 1200 };
  }
}

function planFor(from: number, acts: string[]): PlanResult {
  return {
    safe: false,
    reason: null,
    start: from,
    n: acts.length,
    rows: acts.map((a, i) => ({
      t: from + i * Q,
      a: a as never,
      x: /^G/.test(a) ? Number(a.slice(1)) : 0,
      soc: 40,
      p: 0.3,
      rw: 0,
      dw: 0,
    })),
    blocks: [],
    plan: null,
    ref: null,
    inp: { soc: 40, socAgeS: 5, houseNow: 400 },
  };
}

function world(lang: TextLang, otherSwitch: boolean | null = false) {
  const bat = new SimBattery();
  const said: string[] = [];
  const fell: string[] = [];
  const kept = { due: '', away: false, shadow: 0 };
  const live = new LiveSteer({
    due: { read: () => kept.due, write: tile => void (kept.due = tile) },
    fellBack: r => void fell.push(r),
    battery: () => (kept.away ? null : bat),
    notify: async t => {
      said.push(t);
    },
    toShadow: () => {
      kept.shadow++;
    },
    language: () => lang,
    log: () => undefined,
    error: () => undefined,
  });
  const input = (
    nowMs: number,
    p: PlanResult,
    over: Partial<LiveRunInput> = {}
  ): LiveRunInput => {
    const sock = bat.m === 'homey' ? bat.tp + 38 : -400;
    return {
      nowMs,
      plan: p,
      config: CONFIG,
      selfMode: 'self',
      soc: 40,
      dataAgeS: 5,
      p1W: 400 + sock,
      socketW: sock,
      pvW: 0,
      otherSwitch,
      noOtherEms: false,
      ...over,
    };
  };
  return { bat, said, fell, live, input, kept };
}
const LANGS: TextLang[] = ['nl', 'en'];
/** What a run did, apart from its words. */
const trace = (w: ReturnType<typeof world>) => ({
  writes: w.bat.writes,
  shadow: w.kept.shadow,
  active: w.live.isActive(),
  due: w.kept.due,
  said: w.said.length,
  fell: w.fell.length,
  codes: w.live.view().interlock.codes,
  ok: w.live.view().interlock.ok,
});

describe('Live reads the lock by its code, in every language', () => {
  it('the other switch on: refused, said once, also while not steering yet', async () => {
    const out = await Promise.all(
      LANGS.map(async lang => {
        const w = world(lang, true);
        const r = await w.live.run(
          w.input(q0 + 90_000, planFor(q0, ['G2400']))
        );
        return { w, r };
      })
    );
    const [nl, en] = out as [(typeof out)[0], (typeof out)[0]];
    expect(trace(en.w)).toEqual(trace(nl.w));
    expect(trace(en.w)).toMatchObject({
      writes: [],
      shadow: 1,
      active: false,
      said: 1,
      fell: 1,
      codes: ['other_on'],
    });
    expect(nl.w.said[0]).toBe(
      'Live kan nu niet aan: de andere sturing staat aan (Instellen, Meters en zon), en twee sturingen tegelijk kan niet. De app rekent nu alleen mee (Schaduw).'
    );
    expect(en.w.said[0]).toBe(
      'Live cannot be switched on now: the other control system is on (Set up, Meters and sun), and two at the same time is not possible. The app now only plans (Shadow).'
    );
    expect(nl.r.note).toMatch(/^live geweigerd: de andere sturing/);
    expect(en.r.note).toBe(
      'live refused: the other control system is on (Set up, Meters and sun), and two at the same time is not possible'
    );
    expect(en.w.fell[0]).toMatch(/^the other control system is on/);
  });

  it('a battery that is away is no reason to stop: Live waits', async () => {
    const out = await Promise.all(
      LANGS.map(async lang => {
        const w = world(lang);
        await w.live.run(w.input(q0 + 90_000, planFor(q0, ['G2400'])));
        w.kept.away = true;
        const r = await w.live.run(
          w.input(q0 + 6 * 60_000, planFor(q0, ['G2400']))
        );
        return { w, r };
      })
    );
    const [nl, en] = out as [(typeof out)[0], (typeof out)[0]];
    expect(trace(en.w)).toEqual(trace(nl.w));
    expect(trace(en.w)).toMatchObject({
      shadow: 0,
      active: true,
      fell: 0,
      codes: ['no_battery'],
      ok: false,
    });
    expect(nl.r).toEqual({
      record: null,
      note: 'live wacht: de accu is niet verbonden',
    });
    expect(en.r).toEqual({
      record: null,
      note: 'live waits: the battery is not connected',
    });
    expect(en.w.live.view().interlock.reasons).toEqual([
      'the battery is not connected',
    ]);
  });

  it('away and the other switch on: stops for the switch only', async () => {
    for (const lang of LANGS) {
      const w = world(lang, true);
      w.kept.away = true;
      const r = await w.live.run(w.input(q0 + 90_000, planFor(q0, ['G2400'])));
      expect(w.live.view().interlock.codes).toEqual(['other_on', 'no_battery']);
      expect(w.kept.shadow).toBe(1);
      expect(w.said).toHaveLength(1);
      // The reason that the battery is away is not in the message.
      expect(w.said[0]).not.toMatch(/niet verbonden|not connected/);
      expect(r.note).not.toMatch(/niet verbonden|not connected/);
    }
  });

  it('"Live refused" is a flag of stop(), not the first words of the text', async () => {
    for (const lang of LANGS) {
      const w = world(lang);
      // Not steering: an ordinary stop says nothing, a refusal does.
      await w.live.stop(q0, 'self', liveStoppedText('x', lang));
      expect(w.said).toEqual([]);
      await w.live.stop(q0, 'self', () => 'anything at all', false, true);
      expect(w.said).toEqual(['anything at all']);
      expect(w.kept.shadow).toBe(2);
    }
    expect(liveStoppedText('x')('ok', true)).toBe(
      'Live is gestopt: x. De app rekent nu alleen mee (Schaduw).'
    );
    expect(liveStoppedText('x', 'en')('ok', true)).toBe(
      'Live has stopped: x. The app now only plans (Shadow).'
    );
    const src = readFileSync(
      path.join(__dirname, '../../lib/ems/live.ts'),
      'utf8'
    );
    expect(src).not.toMatch(/\/\^Live gestopt\//);
    expect(src).not.toMatch(/!== 'de accu is niet verbonden'/);
  });
});

describe('what Live says, in English', () => {
  it('a new state on the timeline, and handing the battery back', async () => {
    const out = await Promise.all(
      LANGS.map(async lang => {
        const w = world(lang);
        w.bat.m = 'self';
        await w.live.run(w.input(q0 + 90_000, planFor(q0, ['G2400'])));
        await w.live.handBack(q0 + 5 * 60_000, 'self');
        return w;
      })
    );
    const [nl, en] = out as [(typeof out)[0], (typeof out)[0]];
    expect(en.bat.writes).toEqual(nl.bat.writes);
    expect(nl.said).toEqual([
      // Charging begins at the start of a quarter; until then it holds.
      `15:01 – De accu bewaart nu zijn lading, zoals gepland voor dit kwartier. Het huis neemt zolang stroom uit het net. Daarvoor hielp hij het huis (NOM).`,
      `De app stuurt de accu niet meer. De accu helpt nu zelf het huis (NOM, zonder AI).`,
    ]);
    expect(en.said).toEqual([
      `15:01 – The battery is now holding its charge, as planned for this quarter of an hour. Meanwhile the house takes power from the grid. Before that the battery was keeping the meter near zero.`,
      `The app is no longer steering the battery. The battery now keeps the meter near zero by itself (without AI).`,
    ]);
  });

  it('a switch that fails, and a hand back that fails', async () => {
    const out = await Promise.all(
      LANGS.map(async lang => {
        const w = world(lang);
        w.bat.m = 'self';
        w.bat.ok = false;
        await w.live.run(w.input(q0 + 90_000, planFor(q0, ['G2400'])));
        await w.live.handBack(q0 + 5 * 60_000, 'self');
        return w;
      })
    );
    const [nl, en] = out as [(typeof out)[0], (typeof out)[0]];
    expect(en.bat.writes).toEqual(nl.bat.writes);
    expect(en.kept.due).toBe(nl.kept.due);
    expect(nl.said).toEqual([
      `15:01 – Omschakelen naar bewaren lukte niet: de accu bevestigt het niet. De app probeert het elke 5 minuten opnieuw.`,
      `De accu terugzetten op zelfconsumptie lukte niet, en de app stuurt hem niet meer. De app probeert het elke 5 minuten opnieuw. Kijk ook in de app van de fabrikant.`,
    ]);
    expect(en.said).toEqual([
      `15:01 – Switching to holding the charge failed: the battery does not confirm it. The app tries again every 5 minutes.`,
      `Setting the battery back to self-consumption failed, and the app is no longer steering it. The app tries again every 5 minutes. Also check the manufacturer’s app.`,
    ]);
  });

  it('0.6.7: another steering has the battery and the hand back fails', async () => {
    const out = await Promise.all(
      LANGS.map(async lang => {
        const w = world(lang);
        w.bat.m = 'self';
        await w.live.run(w.input(q0 + 90_000, planFor(q0, ['G2400'])));
        w.bat.ok = false;
        w.said.length = 0;
        await w.live.stop(
          q0 + 2 * 60_000,
          'self',
          liveStoppedText('X', lang),
          true
        );
        return w;
      })
    );
    expect(out.map(w => w.said)).toEqual([
      [
        'Live is gestopt, want de andere sturing staat aan (Instellen, Meters en zon). De accu terugzetten op zelfconsumptie lukte niet; kijk in de app van de fabrikant.',
      ],
      [
        'Live has stopped, because the other control system is on (Set up, Meters and sun). Setting the battery back to self-consumption failed; check the manufacturer’s app.',
      ],
    ]);
  });

  it('the guard falls back: the message, the note and the status', async () => {
    const out = await Promise.all(
      LANGS.map(async lang => {
        const w = world(lang);
        w.bat.m = 'self';
        await w.live.run(w.input(q0 + 90_000, planFor(q0, ['G2400'])));
        // The data of the battery is far too old at the next run.
        const r = await w.live.run(
          w.input(q0 + 6 * 60_000, planFor(q0, ['G2400']), { dataAgeS: 3600 })
        );
        return { w, r };
      })
    );
    const [nl, en] = out as [(typeof out)[0], (typeof out)[0]];
    expect(en.w.bat.writes).toEqual(nl.w.bat.writes);
    expect(en.w.kept.shadow).toBe(nl.w.kept.shadow);
    expect(nl.w.kept.shadow).toBe(1);
    expect(nl.w.said.at(-1)).toBe(
      `15:06 – Live is gestopt: de app kreeg al 60 minuten geen nieuwe gegevens van de accu. De accu helpt nu zelf het huis (NOM) en de app rekent alleen mee (Schaduw). Is het opgelost? Zet Live dan weer aan op tab Sturing.`
    );
    expect(en.w.said.at(-1)).toBe(
      `15:06 – Live has stopped: the app has had no new data from the battery for 60 minutes. The battery now keeps the meter near zero by itself and the app only plans (Shadow). Is it solved? Then switch Live on again on tab Steering.`
    );
    expect(nl.r.note).toBe(
      'terugval: de app kreeg al 60 minuten geen nieuwe gegevens van de accu'
    );
    expect(en.r.note).toBe(
      'fallback: the app has had no new data from the battery for 60 minutes'
    );
    expect(en.w.live.view().guard?.problems).toEqual([
      'the app has had no new data from the battery for 60 minutes',
    ]);
    expect(en.w.fell).toEqual([
      'the app has had no new data from the battery for 60 minutes',
    ]);
  });

  it('the states and the reasons', () => {
    expect(standText('self', 0, 'en')).toBe('unknown state');
    expect(standText('device', 0, 'en')).toBe('self-consumption');
    expect(standText('homey', 0, 'en')).toBe('holding the charge');
    expect(standText('homey', 1200, 'en')).toBe(
      'charging from the grid (1,200 W)'
    );
    expect(standText('homey', -800, 'en')).toBe('supplying (800 W)');
    expect(standText('homey', NaN, 'en')).toBe('unknown state');
    expect(standText('homey', 1200, 'nl')).toBe(standText('homey', 1200));
    expect(Object.keys(LIVE_WHY_EN)).toEqual(Object.keys(LIVE_WHY));
    for (const k of Object.keys(LIVE_WHY) as Array<keyof typeof LIVE_WHY>) {
      expect(liveWhy(k)).toBe(LIVE_WHY[k]);
      expect(liveWhy(k, 'nl')).toBe(LIVE_WHY[k]);
      expect(liveWhy(k, 'en')).toBe(LIVE_WHY_EN[k]);
      noDutch(LIVE_WHY_EN[k]);
    }
    expect(LIVE_WHY_EN.K).toBe(
      'the battery’s circuit in the fuse box is at its limit, so the battery is charging less'
    );
  });
});

describe('the guard in plain English (live-text.ts)', () => {
  const HEAD_IN =
    'nul op de meter werkt niet. Het huis haalt 900 W uit het net, terwijl de accu (55 %) had kunnen bijspringen';
  const HEAD_OUT =
    'nul op de meter werkt niet. Het huis levert 700 W terug, terwijl de accu had kunnen opvangen'.replace(
      'had kunnen',
      'dat had kunnen'
    );
  /** What guard.ts says (the script's words), and the same in English. */
  const SAID: Array<[string, string]> = [
    ['er is geen EMS-plan (B)', 'there is no plan'],
    [
      'het plan (B) is 21 min oud',
      'the plan has not been updated for 21 minutes',
    ],
    [
      'het plan (A) staat in de veilige stand (horizon 3 < 8; ongeldige prijs; SoC onbekend; SoC 1 min oud)',
      'the app cannot make a plan now, because too few power prices are known yet; one of the power prices is not right; it is not known how full the battery is; the battery’s charge level has not been updated for 1 minute',
    ],
    [
      'het plan (B) staat in de veilige stand (reden onbekend)',
      'the app cannot make a plan now; the reason is not known',
    ],
    ['de accu is niet uit te lezen', 'the app cannot read the battery'],
    [
      'de accu-gegevens zijn onbekend oud',
      'the app does not know how recent the battery’s data is',
    ],
    [
      'de accu-gegevens zijn 600 s oud',
      'the app has had no new data from the battery for 10 minutes',
    ],
    [
      'Flow 3 (ems-exec) heeft 12 min niet gedraaid',
      'the app has not steered the battery for 12 minutes',
    ],
    [
      'Flow 3 (ems-exec) heeft onbekend lang niet gedraaid',
      'the app does not know when it last steered the battery',
    ],
    [
      'de accu staat op Homey control terwijl Flow 3 device wil (sinds 14:05)',
      'since 14:05 the battery has still been on a fixed power, while the app asked for self-consumption',
    ],
    [
      'de accu staat op device terwijl Flow 3 Homey control wil (sinds 14:05)',
      'since 14:05 the battery has been on self-consumption, while the app asked it to charge, hold or discharge',
    ],
    [
      'de socket (1300 W) wijkt meer dan 300 W af van setpoint 2400 W + eigen verbruik (sinds 14:05)',
      'since 14:05 the battery has been doing something other than asked: it is charging at 1,300 W, while the app asked it to charge at 2,400 W',
    ],
    [
      'de socket (-900 W) wijkt meer dan 300 W af van setpoint 0 W + eigen verbruik',
      'the battery has been doing something other than asked: it is supplying 900 W, while the app asked it to hold its charge',
    ],
    [
      'de socket (10 W) wijkt meer dan 300 W af van setpoint -800 W + eigen verbruik',
      'the battery has been doing something other than asked: it is doing nothing, while the app asked it to supply 800 W',
    ],
    [
      'de accu laadt 1200 W in plaats van het setpoint 2400 W + eigen verbruik (sinds 03:10); waarschijnlijk de laadgrens van de accu bij kou. Geen terugval: de sturing laadt gewoon door',
      'since 03:10 the battery has been charging at 1,200 W instead of 2,400 W, probably because of the cold or because it is nearly empty. The app simply keeps steering',
    ],
    [
      'de accu levert 500 W in plaats van het setpoint 800 W (sinds 19:10); waarschijnlijk staat het uitgangsvermogen van de accu zelf lager. Geen terugval: de sturing ontlaadt gewoon door',
      'since 19:10 the battery has been supplying 500 W instead of 800 W. The output power is probably set lower in the manufacturer’s app. The app simply keeps steering',
    ],
    [
      `${HEAD_IN}; de accu laadde zelf 400 W (sinds 14:05). Homey stuurde op dat moment niet (de accu stond op zelfconsumptie), dus de oorzaak ligt buiten de EMS: een eigen laad- of ontlaadactie van de accu, de Sunpura-app of de Sunpura-cloud?`,
      'since 14:05 the house has been taking 900 W from the grid, while the battery (55 %) is charging at 400 W by itself. The app was letting it run itself at the time. So the cause is not the plan, but probably the battery or the manufacturer’s app',
    ],
    [
      `${HEAD_OUT}; de accu leverde zelf 300 W. Homey stuurde op dat moment niet (de accu stond op zelfconsumptie), dus de oorzaak ligt buiten de EMS: een eigen laad- of ontlaadactie van de accu, de Sunpura-app of de Sunpura-cloud?`,
      'the house has been feeding 700 W back to the grid, while the battery could have absorbed that and is even supplying 300 W itself. The app was letting it run itself at the time. So the cause is not the plan, but probably the battery or the manufacturer’s app',
    ],
    [
      `${HEAD_IN}; de accu deed niets (sinds 14:05). Homey stuurde op dat moment niet (de accu stond op zelfconsumptie): de accu volgt de meter niet. Controleer de P1-koppeling van de accu en de Sunpura-app.`,
      'the battery is not following the smart meter: since 14:05 the house has been taking 900 W from the grid, while the battery (55 %) does nothing. Check the manufacturer’s app to see whether the battery still sees the P1 meter',
    ],
    [
      `${HEAD_IN}; de accu laadde 200 W. Homey stuurde op dat moment niet (de accu stond op zelfconsumptie): de accu volgt de meter niet. Controleer de P1-koppeling van de accu en de Sunpura-app.`,
      'the battery is not following the smart meter properly: the house has been taking 900 W from the grid, while the battery (55 %) is charging at 200 W. Check the manufacturer’s app to see whether the battery still sees the P1 meter',
    ],
    [
      `${HEAD_OUT}; de accu leverde 200 W. Homey stuurde op dat moment niet (de accu stond op zelfconsumptie): de accu volgt de meter niet. Controleer de P1-koppeling van de accu en de Sunpura-app.`,
      'the battery is not following the smart meter properly: the house has been feeding 700 W back to the grid, while the battery is supplying 200 W. Check the manufacturer’s app to see whether the battery still sees the P1 meter',
    ],
  ];

  it.each(SAID)('%s', (guard, en) => {
    expect(plainGuardIn(guard, 'en')).toBe(en);
    noDutch(en);
    // Dutch: the one-argument function, as it was.
    expect(plainGuardIn(guard, 'nl')).toBe(plainGuard(guard));
  });

  it('words it does not know stay as they are, in both languages', () => {
    expect(plainGuardIn('iets nieuws', 'en')).toBe('iets nieuws');
    expect(plainGuard('iets nieuws')).toBe('iets nieuws');
  });
});

// --- the group guard ------------------------------------------------------

describe('the group guard in English', () => {
  const MIN = 60_000;
  const T0 = Date.parse('2026-12-13T03:30:00+01:00');
  const hmOf = (ms: number): string => {
    const d = new Date(ms + 60 * MIN); // UTC + 1
    return `${String(d.getUTCHours()).padStart(2, '0')}:${String(d.getUTCMinutes()).padStart(2, '0')}`;
  };
  const input = (
    min: number,
    socket: number | null,
    plugs: Array<number | null>,
    extra: Partial<GroupInput> = {}
  ): GroupInput => ({
    nowMs: T0 + min * MIN,
    hmOf,
    settings: { shared: true, amps: 16, plugs: ['w', 'v'], intervene: false },
    batteryW: socket,
    batteryName: 'Battery plug',
    plugs: [
      { id: 'w', name: 'Washer', w: plugs[0] ?? null },
      { id: 'v', name: 'Dishwasher', w: plugs[1] ?? null },
    ],
    p1W: null,
    others: { withValue: 10, total: 10 },
    mayAct: true,
    fullW: 2400,
    ...extra,
  });
  /** The same minutes in both languages: [Dutch, English] per minute. */
  const both = (steps: GroupInput[]) => {
    let a: GroupState | null = null;
    let b: GroupState | null = null;
    return steps.map(i => {
      const nl = groupStep(i, a);
      const en = groupStep({ ...i, lang: 'en' }, b);
      const plain = groupStep({ ...i, lang: 'nl' }, a);
      a = nl.state;
      b = en.state;
      // What it decides is the same; only the words differ.
      expect(en.state).toEqual(nl.state);
      expect(en.action).toEqual(nl.action);
      expect(en.reading).toEqual(nl.reading);
      expect(en.message === null).toBe(nl.message === null);
      expect(en.overload === null).toBe(nl.overload === null);
      expect(plain.message).toBe(nl.message);
      if (en.message !== null) noDutch(en.message);
      return { nl: nl.message, en: en.message, enOver: en.overload };
    });
  };

  it('a ceiling when the app may act', () => {
    const [r] = both([input(0, 2438, [2000, 0])]);
    expect(r!.nl).toBe(
      `03:30 – De accu laadt nu met hooguit 1.450 W, want de groep van de accu in de meterkast trekt 19,3 A (grens 16 A). Dat komt vooral door de accu en Washer. De apparaten gaan gewoon door.`
    );
    expect(r!.en).toBe(
      `03:30 – The battery now charges at no more than 1,450 W, because the battery’s circuit in the fuse box draws 19.3 A (limit 16 A). That is mainly the battery and Washer. The appliances simply carry on.`
    );
    expect(r!.enOver?.text).toBe(r!.en);
    const [stop] = both([input(0, 2438, [2000, 1500])]);
    expect(stop!.en).toMatch(
      / The battery stops charging, .* and Dishwasher\. The appliances simply carry on\.$/
    );
  });

  it('only a message when it may not act, with or without the reason', () => {
    const quiet = { mayAct: false };
    const [, , r] = both([
      input(0, 2438, [2000, 0], quiet),
      input(1, 2438, [2000, 0], quiet),
      input(2, 2438, [2000, 0], quiet),
    ]);
    expect(r!.nl).toMatch(
      / en kan uitvallen als dit lang duurt\. Laad met minder vermogen of wacht even met Washer\.$/
    );
    expect(r!.en).toBe(
      `03:32 – Please note: the battery’s circuit in the fuse box draws 19.3 A (limit 16 A) and can trip if this goes on for long. Charge at a lower power or hold off on using Washer for a while.`
    );
    const why = { mayAct: false, whyNot: 'the battery is not connected' };
    const out = both([
      input(0, 2438, [2000, 0], why),
      input(1, 2438, [2000, 0], why),
      input(2, 2438, [2000, 0], why),
    ]);
    expect(out[2]!.en).toMatch(
      /for a while\. The app does not step in: the battery is not connected\.$/
    );
  });

  it('a battery that does not follow its ceiling, and a silent plug', () => {
    // Said again at most every 30 minutes.
    const out = both([input(0, 2438, [2000, 0]), input(31, 2438, [2000, 0])]);
    expect(out[1]!.en).toMatch(
      /the battery keeps charging, while the app asked it for no more than 1,450 W\. .* The app keeps asking\. Also check the manufacturer’s app\.$/
    );
    expect(out[1]!.nl).toMatch(
      /de accu laadt door, terwijl de app om hooguit 1\.450 W vroeg\. .* De app vraagt het steeds opnieuw\. Kijk ook in de app van de fabrikant\.$/
    );
    const zero = both([
      input(0, 2438, [2000, 1500]),
      input(31, 2438, [null, 1500]),
    ]);
    expect(zero[1]!.en).toMatch(
      /the battery keeps charging, while the app asked it to stop\. .* There is no reading from Washer now \(last 2,000 W\)\. The app keeps asking\./
    );
    expect(zero[1]!.nl).toMatch(
      /Van Washer is er nu geen meting \(laatst 2\.000 W\)\./
    );
  });

  it('the group out, and on again', () => {
    const steps = [
      input(0, 2438, [500, 300], { p1W: 3300 }),
      input(1, null, [null, null], { p1W: 100 }),
      input(2, null, [null, null], { p1W: 100 }),
      input(75, 2400, [500, 300], { p1W: 3300 }),
    ];
    const out = both(steps).filter(x => x.en !== null);
    expect(out).toHaveLength(2);
    expect(out[0]!.en).toMatch(
      new RegExp(
        `^03:3\\d – The battery’s circuit seems to have tripped at 03:31: Battery plug, Washer and Dishwasher no longer measure anything\\. First switch off heavy appliances, then switch the circuit in the fuse box back on\\.$`
      )
    );
    expect(out[1]!.en).toBe(
      `04:45 – The battery’s circuit is on again; it was off for 1 h 14 min.`
    );
    expect(out[1]!.nl).toBe(
      `04:45 – De groep van de accu is weer aan; hij was 1 u 14 min uit.`
    );
  });

  it('the outage with many names, and giving the battery back', () => {
    const names = ['a', 'b', 'c', 'd', 'e', 'f', 'g'];
    const o = { atMs: 0, names, dropW: null };
    expect(outageText('04:35', o, '04:24', 'en')).toBe(
      `04:35 – The battery’s circuit seems to have tripped at 04:24: a, b, c, d, e and 2 more no longer measure anything. First switch off heavy appliances, then switch the circuit in the fuse box back on.`
    );
    expect(outageText('04:35', o, '04:24', 'nl')).toBe(
      outageText('04:35', o, '04:24')
    );
    const back = {
      mode: 'device',
      tp: null,
      wasW: 2400,
      tile: 'homey/1100',
      w: 1100,
      sinceMs: 0,
      changedMs: 0,
    };
    expect(giveBackText('04:10', back, 'room', true, 'en')).toBe(
      `04:10 – The battery’s circuit is well under its limit again. The battery is back on Sunpura AI.`
    );
    expect(
      giveBackText('04:10', { ...back, mode: 'self' }, 'idle', true, 'en')
    ).toBe(
      `04:10 – The battery is no longer charging, so the limit on charging is off. The battery keeps the meter near zero again.`
    );
    expect(
      giveBackText('04:10', { ...back, mode: 'homey' }, 'stopped', false, 'en')
    ).toBe(
      `04:10 – Setting the battery back to Homey control failed. The app tries again; also check the manufacturer’s app.`
    );
    expect(modeName(null, 'en')).toBe('the previous state');
    for (const why of ['room', 'idle', 'stopped'] as const) {
      for (const ok of [true, false]) {
        expect(giveBackText('04:10', back, why, ok, 'nl')).toBe(
          giveBackText('04:10', back, why, ok)
        );
        noDutch(giveBackText('04:10', back, why, ok, 'en'));
      }
    }
    expect(modeName('homey')).toBe('Homey-besturing');
  });
});

// --- the settings page ----------------------------------------------------

describe('the settings page: numbers in its language, the lock by its codes', () => {
  const root = path.join(__dirname, '../..');
  const html = readFileSync(path.join(root, 'settings/index.html'), 'utf8');
  const locale = (lang: string) =>
    JSON.parse(
      readFileSync(path.join(root, `locales/${lang}.json`), 'utf8')
    ) as { settings: Record<string, unknown> };

  it('Dutch as it was: comma, and a point for thousands', () => {
    const s = openSettings();
    expect(s.page.NUM_EN).toBe(false);
    expect(s.page.nlNum(0.392, 3)).toBe('0,392');
    expect(s.page.nlInt(1121)).toBe('1.121');
    expect(s.page.numDec(9.6)).toBe('9,6');
    expect(s.page.eur2(5.4)).toBe('€ 5,40');
    expect(s.page.nlNum(NaN, 2)).toBe('—');
  });

  it('English: point, and a comma for thousands, as the widgets', () => {
    const s = openSettings();
    s.page.NUM_EN = true;
    expect(s.page.nlNum(0.392, 3)).toBe('0.392');
    expect(s.page.nlInt(1121)).toBe('1,121');
    expect(s.page.nlInt(1234567)).toBe('1,234,567');
    expect(s.page.numDec(9.6)).toBe('9.6');
    expect(s.page.eur2(5.4)).toBe('€ 5.40');
    expect(s.page.nlNum(NaN, 2)).toBe('—');
  });

  it('the page takes its number format from the locale', () => {
    expect(locale('nl').settings.number_format).toBe('nl');
    expect(locale('en').settings.number_format).toBe('en');
    expect(html).toContain(
      "NUM_EN = Homey.__('settings.number_format') === 'en';"
    );
  });

  it('0.6.3: no decimal comma in the texts of the English page', () => {
    const comma: string[] = [];
    const walk = (o: Record<string, unknown>, at: string): void => {
      for (const [k, v] of Object.entries(o)) {
        if (typeof v === 'object')
          walk(v as Record<string, unknown>, at + k + '.');
        // "2,215.74" and "9,000 W" are thousands.
        else if (/\b0,\d|(?<![\d,])\d+,\d{1,2}(?!\d)/.test(String(v)))
          comma.push(at + k);
      }
    };
    walk(locale('en'), '');
    // 0.6.10: the message it quotes has a point too, as the messages do.
    expect(comma).toEqual([]);
    // The counters in the example of the round trip, as the sum under them.
    const s = openSettings();
    const rte = (): string =>
      (s.page.HELP_PICTURES.rte(s.homey) as FakeEl)
        .querySelector('table')!
        .textContent.replace(/\u00a0/g, ' ');
    expect(rte()).toContain('1.964,442.209,62');
    s.page.NUM_EN = true;
    expect(rte()).toContain('1,964.442,209.62');
  });

  it('0.6.3: the labels at the right of the energy picture fit in it', () => {
    for (const lang of ['nl', 'en']) {
      const pic = locale(lang).settings.helppic as Record<string, string>;
      // From x = 248 to 340, letters of 9 px: "Battery charging 2,9 kWh" (24)
      // ran out of the picture.
      for (const k of ['today_house', 'today_charge'])
        expect(pic[k]!.length, `${lang} ${k}`).toBeLessThanOrEqual(20);
    }
  });

  it('the reasons of the lock without the one the page says itself: by code', () => {
    const s = openSettings();
    const st = { batteries: { list: [], live: { ok: false, why: 'many' } } };
    const other = (reasons: string[], codes?: string[]): string[] =>
      [...s.page.mbOtherReasons(reasons, st, codes)] as string[];
    for (const lang of LANGS) {
      const lock = interlock(
        {
          otherSwitch: false,
          noOtherEms: false,
          batteryReady: false,
          blocked: liveBlockText('many', lang)!,
        },
        lang
      );
      expect(other(lock.reasons, lock.codes)).toEqual([lock.reasons[0]]);
    }
    // A status of before 0.6.0 has no codes: by the Dutch words, as before.
    expect(
      other(['de accu is niet verbonden', liveBlockText('many')!])
    ).toEqual(['de accu is niet verbonden']);
    // Without a block of the batteries nothing is left out.
    expect([
      ...s.page.mbOtherReasons(['a', 'b'], {}, ['no_battery', 'blocked']),
    ]).toEqual(['a', 'b']);
  });

  it('English says "expensive", not "dear"; the messages note is right', () => {
    const en = readFileSync(path.join(root, 'locales/en.json'), 'utf8');
    const values = en
      .split('\n')
      .map(l => l.slice(l.indexOf('": "') + 3))
      .join('\n');
    expect(values).not.toMatch(/\bdear(er|est)?\b/i);
    expect(values).not.toMatch(/costly/i);
    expect(en).not.toContain('still in Dutch for now');
    // 0.6.0 (review): no longer "All messages are in English": a few
    // technical details (an error text of the battery, say) can be Dutch.
    expect(en).not.toContain('All messages are in English');
    expect(en).toContain(
      'Messages are in English; a few technical details can still be in Dutch.'
    );
  });
});

// --- the whole service (shadow.ts) ----------------------------------------

describe('the plan run in English: the same steps, other words', () => {
  /** Two batteries that cannot be told apart, while Live is chosen. */
  const refused = async (language?: string) => {
    const x = setWorld({
      mode: 'live',
      second: true,
      blind: true,
      ...(language === undefined ? {} : { language }),
    });
    for (let i = 0; i < 3; i++) await x.run();
    const lock = x.service.status().steer?.live.interlock;
    return {
      mode: x.settings.get('emsMode'),
      writes: [x.w.a.writes, x.w.b!.writes],
      live: x.service.status().batteries?.live,
      codes: lock?.codes,
      reasons: lock?.reasons ?? [],
      said: x.said.filter(([kind]) => kind === 'problem').map(([, t]) => t),
      notes: x.service.status().notes ?? [],
    };
  };

  it('Live refused for the batteries: stopped once, by the flag', async () => {
    const nl = await refused();
    const en = await refused('en');
    const other = await refused('de'); // every other language: English
    for (const r of [en, other]) {
      expect(r.mode).toBe(nl.mode);
      expect(r.writes).toEqual(nl.writes);
      expect(r.live).toEqual(nl.live);
      expect(r.codes).toEqual(nl.codes);
      expect(r.said).toHaveLength(nl.said.length);
    }
    expect(nl.mode).toBe('shadow');
    // Blind: the app steers neither, so "not connected" stands there too.
    expect(nl.codes).toEqual(['no_battery', 'blocked']);
    expect(nl.said).toEqual([
      'Live kan nu niet aan: de app kan de accu’s niet uit elkaar houden. Open de apparaatinstellingen van elke accu en sla ze opnieuw op. De app rekent nu alleen mee (Schaduw).',
    ]);
    expect(en.said).toEqual([
      'Live cannot be switched on now: the app cannot tell the batteries apart. Open the device settings of each battery and save them again. The app now only plans (Shadow).',
    ]);
    expect(other.said).toEqual(en.said);
    expect(en.reasons).toEqual([
      'the battery is not connected',
      'the app cannot tell the batteries apart. Open the device settings of each battery and save them again',
    ]);
    expect(await refused('nl')).toEqual(nl);
  });
});
