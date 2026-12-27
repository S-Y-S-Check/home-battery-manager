import { readFileSync } from 'node:fs';
import path from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import type { CheckDiffers } from '../../lib/diag/command-check';
import { liveBlockText } from '../../lib/ems/battery-set-read';
import {
  liveAskText,
  liveStartingText,
  type Support,
} from '../../lib/ems/battery-support';
import {
  emptyText,
  lowText,
  type BatteryWatch,
} from '../../lib/ems/battery-watch';
import {
  capFailedText,
  capHomeyText,
  capOkText,
  withNote,
} from '../../lib/ems/cap-text';
import { commandDiffersText } from '../../lib/ems/command-text';
import {
  emptyChargeText,
  emptyNothingText,
  emptyWaitText,
  type EmptyChoice,
} from '../../lib/ems/empty-charge';
import type { ExecWhy } from '../../lib/ems/exec';
import { awayText, backText } from '../../lib/ems/live-away';
import {
  chargePowerText,
  fallbackText,
  guardWarningText,
  handBackText,
  liveStoppedText,
  overloadText,
  removedText,
  switchedText,
  switchFailedText,
  type EndText,
  type Stand,
} from '../../lib/ems/live-say';
import {
  liveWhy,
  plainGuardIn,
  planReason,
  planReasonEn,
} from '../../lib/ems/live-text';
import { orderAgainText } from '../../lib/ems/order-again';
import { interlock, type InterlockInput } from '../../lib/ems/steer';
import {
  sunFailText,
  sunOkText,
  sunPlugText,
} from '../../lib/ems/sun-hold-text';
import { setTone, type TextLang } from '../../lib/ems/text-lang';
import { longWhen } from '../../lib/ems/words';
import { tonightLateText, type Tonight } from '../../lib/ems/tonight';
import { messageHead } from '../../lib/app-name';

// 0.6.10: the texts of the steering and of faults, as they were decided
// (24-12-2026), word for word: plain and playful, Dutch and English. The
// fixture is a copy of that list with its own examples.
interface Texts {
  id: string;
  texts: Array<{
    case?: string;
    nl: string;
    nlFun: string;
    en: string;
    enFun: string;
  }>;
}
const LIST = JSON.parse(
  readFileSync(path.join(__dirname, '../fixtures/texts-steer.json'), 'utf8')
) as Texts[];

type Say = (lang: TextLang) => string;
const ZONE = 'Europe/Amsterdam';
const at = (s: string): number => Date.parse(`${s}+01:00`);

const L = (w: number): Stand => ({ mode: 'homey', sp: w });
const N = (w: number): Stand => ({ mode: 'homey', sp: -w });
const D: Stand = { mode: 'device', sp: 0 };
const H: Stand = { mode: 'homey', sp: 0 };
const U: Stand = { mode: 'self', sp: 0 };
const to =
  (hm: string, now: Stand, was: Stand, why: ExecWhy = 'Q'): Say =>
  l =>
    switchedText(hm, now, was, why, l);
const power =
  (w: number, was: number, why: ExecWhy = 'U'): Say =>
  l =>
    chargePowerText('02:15', w, was, why, l);

const open: InterlockInput = {
  otherSwitch: false,
  noOtherEms: true,
  batteryReady: true,
};
const lock =
  (over: Partial<InterlockInput>): Say =>
  l =>
    interlock({ ...open, ...over }, l).reasons.join('; ');
const other = lock({ otherSwitch: true });
const unread = lock({ otherSwitch: undefined });
const gone = lock({ batteryReady: false });
const ended =
  (
    make: (l: TextLang) => EndText,
    back: Parameters<EndText>[0] = 'ok',
    was = true
  ): Say =>
  l =>
    make(l)(back, was);
const stopped = (why: Say, ...rest: [Parameters<EndText>[0]?, boolean?]): Say =>
  ended(l => liveStoppedText(why(l), l), ...rest);

// What guard.ts says, in the words of the script.
const OLD = (n: number): string => `het plan (B) is ${n} min oud`;
const SAFE = (r: string): string =>
  `het plan (B) staat in de veilige stand (${r})`;
const DATA = 'de accu-gegevens zijn 360 s oud';
const IDLE = (n: number): string =>
  `Flow 3 (ems-exec) heeft ${n} min niet gedraaid`;
const SELF =
  'de accu staat op device terwijl Flow 3 Homey control wil (sinds 14:05)';
const DEV = (sock: number, sp: number): string =>
  `de socket (${sock} W) wijkt meer dan 150 W af van setpoint ${sp} W + eigen verbruik (sinds 14:05)`;
const HOUR = (sp: number): string =>
  `de accu laadt al langer dan 60 min bijna niet: 60 W in plaats van het setpoint ${sp} W + eigen verbruik (sinds 13:00)`;
const SLOW = (hm: string): string =>
  `de accu laadt 1650 W in plaats van het setpoint 2400 W + eigen verbruik (sinds ${hm}); waarschijnlijk de laadgrens van de accu bij kou. Geen terugval: de sturing laadt gewoon door`;
const LOW_OUT = (hm: string): string =>
  `de accu levert 600 W in plaats van het setpoint 800 W (sinds ${hm}); waarschijnlijk staat het uitgangsvermogen van de accu zelf lager. Geen terugval: de sturing ontlaadt gewoon door`;
const NOM = (takes: boolean, pct: number, did: string, end: string): string =>
  `nul op de meter werkt niet. Het huis ${takes ? 'haalt 450 W uit het net' : 'levert 450 W terug'}, terwijl de accu (${pct} %) ${takes ? 'had kunnen bijspringen' : 'dat had kunnen opvangen'}; de accu ${did} (sinds 14:05). Homey stuurde op dat moment niet (de accu stond op zelfconsumptie)${end}`;
const OUTSIDE =
  ', dus de oorzaak ligt buiten de EMS: een eigen laad- of ontlaadactie van de accu, de Sunpura-app of de Sunpura-cloud?';
const LOST =
  ': de accu volgt de meter niet. Controleer de P1-koppeling van de accu en de Sunpura-app.';
const OFF = ': de eigen regeling van de accu staat uit.';
const guard =
  (text: string): Say =>
  l =>
    plainGuardIn(text, l);
const plan =
  (reason: string): Say =>
  l =>
    (l === 'en' ? planReasonEn : planReason)(reason);
const warn =
  (hm: string, ...seen: string[]): Say =>
  l =>
    guardWarningText(hm, seen, l);
const fell =
  (back: Parameters<EndText>[0], ...seen: string[]): Say =>
  l =>
    fallbackText(
      '21:15',
      seen.map(s => plainGuardIn(s, l)),
      l
    )(back, true);

const deviations = (sp: number): string[] => [
  DEV(300, -800),
  DEV(10, -800),
  DEV(10, sp),
];
const lostNom = (pct: number): Say[] =>
  [
    NOM(true, pct, 'deed niets', LOST),
    NOM(true, 60, 'leverde 300 W', LOST),
    NOM(false, 60, 'deed niets', LOST),
    NOM(false, 60, 'laadde 200 W', LOST),
    NOM(true, 60, 'deed niets', OFF),
  ].map(guard);
const ownNom = (pct: number): Say[] =>
  [
    NOM(true, pct, 'laadde zelf 300 W', OUTSIDE),
    NOM(false, 60, 'leverde zelf 300 W', OUTSIDE),
  ].map(guard);

const switched = (hm: string, w: number, old: Stand[]): Say[] =>
  old.map(s => to(hm, L(w), s));

const failed =
  (s: Stand, error?: Record<TextLang, string>): Say =>
  l =>
    switchFailedText('01:00', s, error?.[l] ?? null, l);
const away =
  (s: Stand | null): Say =>
  l =>
    awayText(l, '03:30', s);
const again =
  (cmd: Parameters<typeof orderAgainText>[0]): Say =>
  l =>
    orderAgainText(cmd, '17:12', l);

const differs =
  (...d: Array<Pick<CheckDiffers, 'what' | 'asked' | 'found'>>): Say =>
  l =>
    commandDiffersText('21:18', '21:17', d as CheckDiffers[], l);

const empty =
  (planned: boolean, helps: boolean): Say =>
  l =>
    emptyText(
      {
        sinceMs: at('2026-12-21T19:00:00'),
        floorPct: 10,
        untilMs: at('2026-12-23T23:00:00'),
        planned,
      },
      at('2026-12-22T19:01:00'),
      ZONE,
      l,
      helps
    );
const small =
  (
    prices: EmptyChoice['prices'],
    over: Partial<EmptyChoice> = {},
    watch: BatteryWatch = {},
    short = false,
    planDoes: 'none' | 'gone' | 'late' = 'none'
  ): Say =>
  l =>
    emptyChargeText(
      '07:01',
      {
        startMs: at('2026-12-22T13:15:00'),
        endMs: at('2026-12-22T13:45:00'),
        kwh: 0.5,
        prices,
        ...over,
      } as EmptyChoice,
      {
        drained: at('2026-12-21T19:00:00'),
        empty: at('2026-12-21T19:00:00'),
        ...watch,
      },
      at('2026-12-22T19:00:00'),
      ZONE,
      l,
      short,
      planDoes
    );
const waits =
  (setMs?: number): Say =>
  l =>
    emptyWaitText(
      '07:01',
      at('2026-12-22T12:15:00'),
      {
        drained: at('2026-12-21T19:00:00'),
        empty: at('2026-12-21T19:00:00'),
      },
      ZONE,
      l,
      setMs
    );
const tonight =
  (begun: boolean, noPrices: boolean, charges: boolean): Say =>
  l =>
    tonightLateText(
      messageHead('02:31', l),
      { ...(begun ? { begun: 1 } : {}) } as Tonight,
      noPrices,
      charges,
      l
    );

const S4800 = {
  status: 'untested',
  reason: 'model',
  brand: 'sunpura',
  model: 'S4800',
} as Support;
const ask =
  (over: Partial<Support>): Say =>
  l =>
    liveAskText({ ...S4800, ...over }, l);

const why = (w: ExecWhy): Say[] => [l => liveWhy(w, l)];

/** Per id: the example, and then its cases in the order of the list. */
const SAY: Record<string, Say[]> = {
  'live.stand.charge': [
    ...switched('01:00', 2400, [H, D, N(800), U]),
    to('01:00', L(2400), H, 'V'),
    to('01:00', L(1100), H, 'K'),
  ],
  'live.stand.self': [
    to('06:00', D, L(2400)),
    to('06:00', D, H),
    to('06:00', D, N(800)),
    to('01:07', D, L(2400), 'F'),
  ],
  'live.stand.hold': [
    to('16:45', H, D),
    to('16:45', H, L(2400)),
    to('16:45', H, N(800)),
    to('18:45', H, N(800), 'R'),
  ],
  'live.stand.discharge': [
    to('18:00', N(800), H),
    to('18:00', N(800), D),
    to('18:00', N(800), L(2400)),
  ],
  'live.setpoint': [
    power(1800, 2400),
    power(2400, 1800),
    power(1800, 2400, 'V'),
    power(1800, 2400, 'O'),
  ],
  'live.switch_message': [
    ...switched('14:00', 1200, [D, H, N(800), U]),
    to('14:00', L(1200), H, 'V'),
  ],
  ...Object.fromEntries(
    [...'QVWUPHSDOFXZKRT'].map(w => [`reden.live.${w}`, why(w as ExecWhy)])
  ),
  'steer.handback': [
    l => handBackText('ok', 'self', false, l),
    l => handBackText('ok', 'device', false, l),
  ],
  'steer.handback_noplan': [
    l => handBackText('ok', 'self', true, l),
    l => handBackText('ok', 'device', true, l),
  ],
  'problem.handback_failed': [
    l => handBackText('failed', 'self', false, l),
    l => handBackText('failed', 'self', true, l),
  ],
  'problem.handback_unreachable': [l => handBackText('away', 'self', false, l)],
  'problem.command_differs': [
    differs({ what: 'power', asked: 2000, found: 0 }),
    differs({ what: 'power', asked: 2000, found: -800 }),
    differs(
      { what: 'charge_to', asked: 90, found: 80 },
      { what: 'ai', asked: '0', found: '1' }
    ),
  ],
  'problem.battery_no_protection': [l => lowText('08:46', 3.4, l)],
  'problem.battery_empty_long': [
    empty(true, true),
    empty(true, false),
    empty(false, true),
  ],
  'problem.sun_not_holding': [l => sunFailText(l, '15:12')],
  'problem.sun_holds_again': [l => sunOkText(l, '15:18')],
  'problem.sun_plug_hangs': [l => sunPlugText(l, '14:05', 1536, '13:45')],
  'live.refused': [
    stopped(other),
    stopped(unread),
    stopped(gone),
    stopped(lock({ otherSwitch: undefined, batteryReady: false })),
    stopped(other, 'ok', false),
  ],
  'live.refused_trouble': [
    stopped(other, 'given'),
    stopped(unread, 'failed'),
    stopped(gone, 'away'),
  ],
  'reden.lock.other_unread': [unread],
  'reden.lock.other_unset': [lock({ otherSwitch: null, noOtherEms: false })],
  'reden.block.many': [l => liveBlockText('many', l)!],
  'reden.block.stack': [l => liveBlockText('stack', l)!],
  'reden.block.match': [l => liveBlockText('match', l)!],
  'reden.block.gone': [l => liveBlockText('gone', l)!],
  'live.fallback': [
    fell('ok', OLD(25)),
    fell('ok', OLD(25), DATA),
    fell('failed', OLD(25)),
    fell('away', 'de accu is niet uit te lezen'),
  ],
  'live.warning': [
    warn('07:20', SLOW('07:10')),
    warn('14:15', SELF),
    warn(
      '14:15',
      'er is geen EMS-plan (A)',
      'de accu-gegevens zijn onbekend oud'
    ),
  ],
  'reden.guard.no_plan': [guard('er is geen EMS-plan (A)')],
  'guard.no_plan': [
    warn('14:05', 'er is geen EMS-plan (B)'),
    guard('er is geen EMS-plan (B)'),
  ],
  'reden.guard.plan_old': [guard(OLD(25))],
  'guard.plan_old': [guard(OLD(20))],
  'reden.guard.plan_safe': [
    'horizon 5 < 8',
    'ongeldige prijs',
    'SoC onbekend',
    'SoC 12 min oud',
    'reden onbekend',
  ].map(r => guard(SAFE(r))),
  'plan_reason.few_prices': [plan('horizon 5 < 8')],
  'plan_reason.bad_price': [plan('ongeldige prijs')],
  'plan_reason.soc_unknown': [plan('SoC onbekend')],
  'plan_reason.soc_old': [plan('SoC 25 min oud')],
  'reden.guard.data_age_unknown': [guard('de accu-gegevens zijn onbekend oud')],
  'reden.guard.data_old': [guard(DATA)],
  'reden.guard.exec_idle': [guard(IDLE(12))],
  'guard.exec_idle': [guard(IDLE(20))],
  'reden.guard.exec_unknown': [
    guard('Flow 3 (ems-exec) heeft onbekend lang niet gedraaid'),
  ],
  'reden.guard.fixed_vs_self': [
    guard(
      'de accu staat op Homey control terwijl Flow 3 device wil (sinds 14:05)'
    ),
  ],
  'reden.guard.self_vs_fixed': [guard(SELF)],
  'reden.guard.deviation': [
    DEV(300, 2400),
    DEV(-300, 2400),
    ...deviations(2400),
    DEV(-300, 0),
    HOUR(2400),
  ].map(guard),
  'guard.socket_dev': [
    DEV(-420, 1200),
    DEV(300, -800),
    DEV(-420, 0),
    DEV(60, 1200),
    HOUR(1200),
  ].map(guard),
  'reden.guard.cold': [guard(SLOW('07:10'))],
  'guard.charge_slow_cold': [guard(SLOW('14:05'))],
  'reden.guard.output_low': [guard(LOW_OUT('18:10'))],
  'guard.deliver_low_output': [guard(LOW_OUT('14:05'))],
  'reden.guard.zero_meter_outside': ownNom(60),
  'guard.nom_outside': ownNom(26),
  'reden.guard.zero_meter_notfollow': lostNom(60),
  'guard.nom_not_follow': lostNom(26),
  'reden.guard.unreadable': [guard('de accu is niet uit te lezen')],
  'live.switch_failed': [
    failed(L(2400)),
    failed(D),
    failed(H),
    failed(N(800)),
    failed(L(2400), { nl: '[fout]', en: '[error]' }),
  ],
  'live.away': [away(L(2400)), away(D), away(H), away(N(800)), away(null)],
  'live.back': [l => backText(l, '03:55')],
  'live.order_again': [
    again({ kind: 'self', mode: 'self' }),
    again({ kind: 'power', watts: 0 }),
    again({ kind: 'power', watts: 2400 }),
    again({ kind: 'power', watts: -800 }),
  ],
  'live.battery_removed': [
    l => removedText(false, true, l),
    l => removedText(true, true, l),
    l => removedText(false, false, l),
  ],
  'live.overload': [l => overloadText('01:07', 7600, true, l)],
  'live.overload_failed': [l => overloadText('01:07', 7600, false, l)],
  'group.cap_homey_note': ['self', 'device', null].map(
    m => (l: TextLang) => capHomeyText(m, l)
  ),
  'group.cap_ok_later': [1100, 0].map(
    w => (l: TextLang) => capOkText('18:23', w, l)
  ),
  'group.cap_failed': [true, false].map(
    alone => (l: TextLang) => capFailedText('18:21', alone, l)
  ),
  'live.still_starting': [liveStartingText],
  'problem.tonight_not': [
    tonight(false, true, false),
    tonight(true, true, false),
    tonight(false, false, false),
    tonight(true, false, false),
    tonight(true, true, true),
    tonight(true, false, true),
  ],
  'problem.empty_charge': [
    small('known'),
    small('guessed'),
    small('none'),
    small('known', { late: true }),
    small('known', {}, { empty: at('2026-12-22T05:00:00') }),
    small('known', {}, { topped: at('2026-12-21T19:30:00') }),
    small('known', {}, {}, true),
    small('known', { late: true }, {}, false, 'gone'),
    small('known', { late: true }, {}, true, 'late'),
  ],
  'problem.empty_wait': [waits(), waits(at('2026-12-22T09:15:00'))],
  'problem.empty_charge_nothing': [l => emptyNothingText('03:31', l)],
};

/** The cases of this one are only the sentence about the battery. */
const ASKS: Say[] = [
  ask({}),
  ask({ reason: 'unknown', model: null }),
  ask({ reason: 'firmware', model: 'S2400' }),
  ask({ reason: 'parallel' }),
  ask({ reason: 'brand', brand: 'lunergy' }),
];

afterEach(() => {
  setTone('plain');
});

/** The four texts of one renderer, with the same names as in the list. */
function four(say: Say): Omit<Texts['texts'][number], 'case'> {
  setTone('plain');
  const nl = say('nl');
  const en = say('en');
  setTone('fun');
  return { nl, nlFun: say('nl'), en, enFun: say('en') };
}

describe('the texts of the steering and of faults, word for word', () => {
  for (const { id, texts } of LIST) {
    if (id === 'live.asks_risk') continue;
    it(id, () => {
      expect(SAY[id], 'has a renderer').toBeDefined();
      expect(SAY[id]).toHaveLength(texts.length);
      texts.forEach(({ case: name, ...want }, k) => {
        expect(four(SAY[id]![k]!), name).toEqual(want);
      });
    });
  }

  it('live.asks_risk', () => {
    const { texts } = LIST.find(t => t.id === 'live.asks_risk')!;
    const { case: _none, ...whole } = texts[0]!;
    expect(four(ASKS[0]!)).toEqual(whole);
    expect(texts).toHaveLength(ASKS.length);
    for (let k = 1; k < texts.length; k++) {
      const got = four(ASKS[k]!);
      const { case: name, ...want } = texts[k]!;
      for (const t of ['nl', 'nlFun', 'en', 'enFun'] as const) {
        const [begin, end] = t.startsWith('nl')
          ? ['Live staat nog niet aan. ', ' Zet Live één keer aan']
          : ['Live is not on yet. ', ' Switch Live on once'];
        expect(got[t].startsWith(`${begin}${want[t]}${end}`), name).toBe(true);
      }
    }
  });

  it('every renderer belongs to a text of the list', () => {
    const ids = LIST.map(t => t.id);
    expect(Object.keys(SAY).filter(id => !ids.includes(id))).toEqual([]);
  });
});

describe('what the list does not name', () => {
  const WHYS = [...'QVWUPHSDOFXZKRT'] as ExecWhy[];
  const STANDS = [D, H, L(2400), N(800), U];
  const EMOJI = /\p{Extended_Pictographic}/gu;

  it('every change of stand with every reason is whole sentences', () => {
    for (const now of STANDS) {
      for (const was of STANDS) {
        if (now === was) continue;
        for (const w of WHYS) {
          const t = four(to('01:00', now, was, w));
          for (const [k, s] of Object.entries(t)) {
            const name = `${k} ${now.sp}/${was.sp} ${w}: ${s}`;
            expect(s, name).toMatch(/^01:00 – [A-Z].*[.]( 🔋)?$/u);
            expect(s, name).not.toMatch(/undefined|NaN|null| {2}|\.\.|,\.|–\d/);
            expect(s.match(EMOJI)?.length ?? 0, name).toBe(
              k.endsWith('Fun') ? 1 : 0
            );
            // The power it had stays in it, and so does the one it gets.
            for (const p of [now, was]) {
              if (Math.abs(p.sp) >= 10) {
                expect(s, name).toContain(
                  p.sp < 0
                    ? '800 W'
                    : k.startsWith('en')
                      ? '2,400 W'
                      : '2.400 W'
                );
              }
            }
          }
          expect(t.nl).not.toBe(t.nlFun);
          expect(t.en).not.toBe(t.enFun);
        }
      }
    }
  });

  it('every message of its own has one emoji in the playful tone, none in the plain one', () => {
    for (const id of Object.keys(SAY).filter(k =>
      /^(live\.|problem\.|steer\.)/.test(k)
    )) {
      for (const say of SAY[id]!) {
        const t = four(say);
        expect((t.nl + t.en).match(EMOJI), id).toBeNull();
        expect(t.nlFun.match(EMOJI), id).toHaveLength(1);
        expect(t.enFun.match(EMOJI), id).toHaveLength(1);
      }
    }
  });

  it('a power that was not asked, and a mix of settings', () => {
    const t = four(
      differs(
        { what: 'slot', asked: '1', found: '0' },
        { what: 'power', asked: 0, found: 500 }
      )
    );
    expect(t.nl).toContain(
      'accu. Bij “periode 1” vroeg de app aan, maar in de accu staat uit; de app vroeg om geen vermogen, maar in de accu staat laden met 500 W. De app'
    );
    expect(t.enFun).toContain(
      'did not stick. For “period 1” the app asked for “on”, but the battery shows “off”; the app asked for no power, but the battery shows charging at 500 W. The app'
    );
  });

  it('the battery removed while Live was off, and not given back', () => {
    const t = four(l => removedText(true, false, l));
    expect(t.nl).toBe(
      'De accu is uit Homey gehaald, maar terugzetten op zelfconsumptie lukte niet: kijk in de app van de fabrikant.'
    );
    expect(Object.values(t).join()).not.toMatch(/Schaduw|Shadow/);
  });

  it('Laad vannacht that did not begin, and a stop that is not confirmed', () => {
    const t = four(tonight(false, true, true));
    expect(t.nl).toBe(
      '02:31 – Laad vannacht begint nog niet: er zijn nu geen stroomprijzen, en zonder prijzen maakt de app geen plan. De accu heeft nog niet bevestigd dat hij stopt met laden. Lukt het weer vóór 07:00, dan begint het laden alsnog.'
    );
    expect(t.enFun).toContain('is keeping us waiting');
  });

  it('another brand without a name, and one with a vowel', () => {
    const none = four(ask({ reason: 'brand', brand: 'other' }));
    expect(none.nl).toContain('Een accu van een ander merk wordt niet');
    expect(none.enFun).toContain('a battery of another brand is not supported');
    expect(four(ask({ reason: 'brand', brand: 'aeg' })).en).toContain(
      'An AEG battery is not supported.'
    );
  });

  it('every day of the week, in the time zone of Homey', () => {
    const days = (l: TextLang): string[] =>
      Array.from({ length: 7 }, (_x, k) =>
        longWhen(at('2026-12-21T00:15:00') + k * 86_400_000, ZONE, l)
      );
    expect(days('nl')).toEqual([
      'maandag 21-12 om 00:15',
      'dinsdag 22-12 om 00:15',
      'woensdag 23-12 om 00:15',
      'donderdag 24-12 om 00:15',
      'vrijdag 25-12 om 00:15',
      'zaterdag 26-12 om 00:15',
      'zondag 27-12 om 00:15',
    ]);
    expect(days('en')[0]).toBe('Monday 21-12 at 00:15');
    expect(days('en')[6]).toBe('Sunday 27-12 at 00:15');
  });

  it('a sentence behind a message: the emoji goes to the end', () => {
    expect(withNote('Vol. ⚠️', 'Daarna weer niet.')).toBe(
      'Vol. Daarna weer niet. ⚠️'
    );
    expect(withNote('Vol. ⚠️', 'Gelukt. ✅')).toBe('Vol. ⚠️ Gelukt. ✅');
    expect(withNote('Vol.', 'Daarna.')).toBe('Vol. Daarna.');
    expect(withNote('Vol. ⚠️', null)).toBe('Vol. ⚠️');
  });
});
