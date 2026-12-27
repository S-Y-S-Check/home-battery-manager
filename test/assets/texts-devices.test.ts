import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { messageHead } from '../../lib/app-name';
import { goodMomentText, type ApplianceView } from '../../lib/ems/appliances';
import {
  awayEndedText,
  awayStartedText,
  awayWhen,
  backHomeText,
  emptyHintText,
} from '../../lib/ems/away-text';
import { gridEventText, type GridEvent } from '../../lib/ems/grid-failover';
import { giveBackText, type GroupRestore } from '../../lib/ems/group-restore';
import {
  capRefusedText,
  capText,
  groupOnText,
  groupOutText,
  notFollowingText,
  overText,
  type OverFacts,
} from '../../lib/ems/group-text';
import { doneText } from '../../lib/ems/run-watch';
import { socketDiffersText } from '../../lib/ems/socket-check';
import {
  newPlugMessageText,
  staleMessageText,
} from '../../lib/ems/stale-devices';
import { setTone, type TextLang } from '../../lib/ems/text-lang';
import { groupStep, type GroupInput } from '../../lib/ems/group-guard';
import { longDay, spellOut, wattText } from '../../lib/ems/words';

/**
 * 0.6.10: the approved texts of the devices, the group of the battery, the
 * grid meters and "Niet thuis", word for word, in two tones and two languages.
 * The fixture is the list the owner approved, with its example values.
 */
interface Approved {
  case: string;
  nl: string;
  nlFun: string;
  en: string;
  enFun: string;
}
const APPROVED = JSON.parse(
  readFileSync(join(__dirname, '../fixtures/texts-devices.json'), 'utf8')
) as Record<string, Approved[]>;

const AMS = 'Europe/Amsterdam';
const at = (iso: string): number => Date.parse(`${iso}+01:00`);
type Say = (lang: TextLang) => string;

const view = (learned: boolean): ApplianceView =>
  ({
    name: 'Vaatwasser',
    learn: learned ? { kwh: 1.05 } : null,
    advice: learned
      ? { cost: 0.28, worstCost: 0.41, endMs: at('2026-12-20T14:45:00') }
      : null,
  }) as unknown as ApplianceView;
const good =
  (learned: boolean): Say =>
  lang =>
    `${messageHead(null, lang)}${goodMomentText(view(learned), AMS, lang)}`;

const done =
  (minutes: number): Say =>
  lang =>
    doneText(
      'Wasmachine',
      { startMs: 0, endMs: 0, kwh: 1.25, minutes, peakW: 2000 },
      lang
    );

const KETTLE = { name: 'Waterkoker', w: 1200 };
const facts = (over: Partial<OverFacts> = {}): OverFacts => ({
  hm: '18:20',
  amps: 16.4,
  limitA: 16,
  batteryW: 2400,
  devices: [KETTLE],
  silent: [],
  ...over,
});
const TWO = facts({ devices: [KETTLE, { name: 'Oven', w: 900 }] });
const NONE = facts({ devices: [{ name: 'Lamp', w: 60 }] });
const DRYER = facts({ silent: [{ name: 'Wasdroger', w: 2100 }] });
const late = (over: Partial<OverFacts> = {}): OverFacts =>
  facts({ hm: '18:24', amps: 16.6, ...over });
const noAct = (over: Partial<OverFacts> = {}): OverFacts =>
  facts({ hm: '18:22', ...over });

const back =
  (
    hm: string,
    mode: string | null,
    why: 'room' | 'stopped' | 'idle',
    ok = true
  ): Say =>
  lang =>
    giveBackText(hm, { mode } as GroupRestore, why, ok, lang);
const backs = (hm: string, why: 'room' | 'stopped' | 'idle'): Say[] =>
  ['self', 'device', 'homey', null].map(mode => back(hm, mode, why));

const NAMES = ['P1-meter', 'Accu netmeting'];
const meter =
  (
    e: Partial<GridEvent>,
    names: Array<string | null> = NAMES,
    since = '2026-12-21T14:05:00'
  ): Say =>
  lang =>
    gridEventText(
      {
        kind: 'down',
        from: 0,
        to: 1,
        problem: 'unavailable',
        value: null,
        sinceMs: at(since),
        ...e,
      } as GridEvent,
      names,
      AMS,
      at('2026-12-21T15:00:00'),
      lang
    );

const END = at('2026-12-27T20:00:00');
const started =
  (until: number | null, w: number | null): Say =>
  lang =>
    awayStartedText(
      { untilText: until === null ? null : awayWhen(until, AMS, lang), w },
      lang
    );
const home =
  (until: number | null): Say =>
  lang =>
    backHomeText(
      {
        houseW: 650,
        untilText: until === null ? null : awayWhen(until, AMS, lang),
      },
      lang
    );

const plug = (lang: TextLang): string =>
  lang === 'nl' ? 'accu-stekker' : 'battery plug';
const out =
  (...more: string[]): Say =>
  lang =>
    groupOutText(
      '18:30',
      [plug(lang), 'Waterkoker', 'Koelkast', ...more],
      '18:26',
      lang
    );
const socket =
  (plugW: number | null): Say =>
  lang =>
    socketDiffersText(
      null as unknown as string,
      { name: 'Accustekker', plugW, ownW: 780 },
      lang
    );

/** Per id: the example itself, then its cases, in the order of the list. */
const SAY: Record<string, Say[]> = {
  'advice.good_moment': [good(true)],
  'advice.good_moment_short': [good(false)],
  'done.run': [done(92), done(48)],
  'group.cap': [
    lang => capText(facts(), 1100, lang),
    lang => capText(facts(), 0, lang),
    lang => capText(TWO, 1100, lang),
    lang => capText(NONE, 1100, lang),
    lang => capText(DRYER, 1100, lang),
    lang => capRefusedText(facts(), 1100, lang),
  ],
  'group.not_following': [
    lang => notFollowingText(late(), 1100, lang),
    lang => notFollowingText(late(), 0, lang),
    lang => notFollowingText(late({ devices: [] }), 1100, lang),
  ],
  'group.warn_noact': [
    lang => overText(noAct(), null, lang),
    lang => overText(noAct(), { self: true }, lang),
    lang => overText(noAct(), lang === 'nl' ? '[reden]' : '[reason]', lang),
    lang => overText(noAct({ devices: [] }), null, lang),
  ],
  'group.out': [out(), out('Oven', 'Vaatwasser', 'A', 'B', 'C')],
  'group.on_again': [
    lang => groupOnText('18:42', 12 * 60_000, lang),
    lang => groupOnText('18:42', 72 * 60_000, lang),
  ],
  'group.release_room': backs('18:50', 'room'),
  'group.release_idle': backs('19:10', 'idle'),
  'group.release_stopped': backs('19:10', 'stopped'),
  'group.release_failed': [
    back('18:50', 'self', 'room', false),
    back('18:50', 'self', 'idle', false),
  ],
  'meter.down': [
    meter({}),
    meter({ problem: 'stale' }),
    meter({ problem: 'no_value' }),
    meter({}, NAMES, '2026-12-20T22:00:00'),
    meter({}, [null, null]),
  ],
  'meter.hanging': [
    meter({ problem: 'hanging', value: 312 }),
    meter({ problem: 'hanging' }),
  ],
  'meter.back': [
    meter({ kind: 'back', from: 1, to: 0 }, NAMES, '2026-12-21T14:40:00'),
  ],
  'away.started': [
    started(END, 180),
    started(null, 180),
    started(END, null),
    started(null, null),
  ],
  'away.ended': [lang => awayEndedText({}, lang)],
  'away.empty_hint': [
    lang =>
      emptyHintText({ date: '2026-12-20', meanW: 180, yesterday: true }, lang),
    lang =>
      emptyHintText({ date: '2026-12-19', meanW: 180, yesterday: false }, lang),
  ],
  'away.back_home': [home(END), home(null)],
  'stale.device': [
    lang =>
      staleMessageText(
        {
          id: 'x',
          name: 'Wasdroger',
          since: at('2026-12-21T08:02:00'),
          important: true,
        } as Parameters<typeof staleMessageText>[0],
        AMS,
        lang
      ),
  ],
  'newplug.one': [lang => newPlugMessageText(['Airco'], lang)],
  'newplug.many': [
    lang => newPlugMessageText(['Airco', 'Boiler'], lang),
    lang => newPlugMessageText(['Airco', 'Boiler', 'Oven'], lang),
  ],
  'socket.differs': [socket(12), socket(null)],
};

afterEach(() => setTone('plain'));

describe('the approved texts, word for word', () => {
  it('has every id and every case', () => {
    expect(Object.keys(SAY).sort()).toEqual(Object.keys(APPROVED).sort());
    for (const [id, list] of Object.entries(APPROVED)) {
      expect(SAY[id], id).toHaveLength(list.length);
    }
  });

  const rows = Object.entries(APPROVED).flatMap(([id, list]) =>
    list.map((want, i) => ({ id, i, name: want.case || 'example', want }))
  );
  it.each(rows)('$id: $name', ({ id, i, want }) => {
    const say = SAY[id]![i]!;
    setTone('plain');
    expect(say('nl')).toBe(want.nl);
    expect(say('en')).toBe(want.en);
    setTone('fun');
    expect(say('nl')).toBe(want.nlFun);
    expect(say('en')).toBe(want.enFun);
  });
});

describe('what the list does not show', () => {
  const EMOJI = /\p{Extended_Pictographic}/gu;

  it('a playful message has one emoji, a plain one none', () => {
    for (const [id, list] of Object.entries(SAY)) {
      list.forEach((say, i) => {
        for (const lang of ['nl', 'en'] as const) {
          setTone('plain');
          expect(say(lang).match(EMOJI), `${id} ${i}`).toBeNull();
          setTone('fun');
          expect(say(lang).match(EMOJI) ?? [], `${id} ${i}`).toHaveLength(1);
        }
      });
    }
  });

  it('only what really draws power is named as the cause', () => {
    const lamp = { name: 'Lamp', w: 60 };
    expect(capText(facts({ devices: [KETTLE, lamp] }), 1100, 'nl')).toContain(
      'vooral door de accu en Waterkoker. De'
    );
    expect(
      capText(facts({ batteryW: 200, devices: [KETTLE] }), 0, 'nl')
    ).toContain('vooral door Waterkoker. De');
    expect(overText(noAct({ devices: [lamp] }), null, 'nl')).toContain(
      'wacht even met een zwaar apparaat.'
    );
  });

  it('a silent plug: measured under the limit, over it with what it drew', () => {
    const f = facts({
      amps: 10.9,
      withSilentA: 19.6,
      silent: [
        { name: 'Wasdroger', w: 2100 },
        { name: 'Oven', w: 900 },
      ],
    });
    expect(capText(f, 0, 'nl')).toContain('trekt ± 19,6 A (grens 16 A).');
    expect(capText(f, 0, 'nl')).toContain(
      ' Van Wasdroger (laatst 2.100 W) en Oven (laatst 900 W) is er nu geen meting. '
    );
    expect(capText(f, 0, 'en')).toContain(
      ' There is no reading from Wasdroger (last 2,100 W) and Oven (last 900 W) now. '
    );
    expect(capText({ ...f, amps: 16.4 }, 0, 'nl')).toContain('trekt 16,4 A');
  });

  it('a ceiling that has to stop the battery and does not get through', () => {
    expect(capRefusedText(facts(), 0, 'nl')).toContain(
      'De app vroeg de accu om te stoppen met laden, maar dat lukte niet.'
    );
    expect(capRefusedText(facts(), 0, 'en')).toContain(
      'The app asked the battery to stop charging, but that failed.'
    );
    setTone('fun');
    expect(capRefusedText(facts(), 0, 'nl')).toContain(
      'De accu moet stoppen met laden, maar laat zich nog niet afremmen.'
    );
    expect(capRefusedText(facts(), 0, 'en')).toContain(
      'The battery should stop charging, but will not hit the brakes yet.'
    );
  });

  it('the guard hands over the text for a ceiling that fails, and says "self"', () => {
    const input = (over: Partial<GroupInput>): GroupInput => ({
      nowMs: 10 * 60_000,
      hmOf: () => '18:20',
      settings: { shared: true, amps: 16, plugs: ['k'], intervene: true },
      batteryW: 2400,
      batteryName: 'accu-stekker',
      plugs: [{ id: 'k', name: 'Waterkoker', w: 1372 }],
      p1W: null,
      others: { withValue: 1, total: 1 },
      mayAct: true,
      fullW: 2400,
      ...over,
    });
    const r = groupStep(input({}), null);
    expect(r.message).toMatch(/^18:20 – De accu laadt nu met hooguit 2\.100 W/);
    expect(r.refused).toMatch(/met hooguit 2\.100 W te laden, maar dat lukte/);
    const self = { mayAct: false, selfNow: true, whyNot: 'iets anders' };
    const first = groupStep(input(self), null);
    const said = groupStep(input({ ...self, nowMs: 12 * 60_000 }), first.state);
    expect(said.message).toMatch(/want de accu staat op zelfconsumptie\.$/);
    expect(said.refused).toBeUndefined();
  });

  it('names of meters: "De" only where it reads well', () => {
    const say = (name: string): string => meter({}, [name, null])('nl');
    expect(say('Slimme meter')).toMatch(/^De Slimme meter \(meter 1\) is /);
    for (const n of ['Meter p1', 'HomeWizard P1', 'De meter', 'Oma’s meter']) {
      expect(say(n).startsWith(`Meter 1 (${n}) is `), say(n)).toBe(true);
    }
  });

  it('small words', () => {
    expect(groupOnText('18:42', 60_000, 'nl')).toMatch(
      /hij was 1 minuut uit\.$/
    );
    expect(wattText(-780.4, 'nl')).toBe('−780 W');
    expect(wattText(-0.3, 'nl')).toBe('0 W');
    expect(spellOut('Sun 27-12 20:00', 'en')).toBe('Sunday 27-12 at 20:00');
    expect(spellOut('x', 'nl')).toBe('x');
    const week = [13, 14, 15, 16, 17, 18, 19].map(d => `2026-12-${d}`);
    expect(week.map(d => longDay(d, 'nl').split(' ')[0])).toEqual([
      'zondag',
      'maandag',
      'dinsdag',
      'woensdag',
      'donderdag',
      'vrijdag',
      'zaterdag',
    ]);
    expect(longDay('2026-02-05', 'en')).toBe('Thursday 05-02');
    expect(longDay('x', 'en')).toBe('x');
  });
});
