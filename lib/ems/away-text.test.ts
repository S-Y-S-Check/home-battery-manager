import { messageHead } from '../app-name';
import { describe, expect, it } from 'vitest';
import {
  awayDay,
  awayEndedText,
  awayLang,
  awayStartedText,
  awayStatusText,
  awayWhen,
  backHomeText,
  deadMeterText,
  emptyHintText,
} from './away-text';
import {
  DEFAULT_NOTIFY,
  MESSAGE_KINDS,
  readNotify,
  readSent,
} from './messages';

const AMS = 'Europe/Amsterdam';
/** Sunday 27-12-2026 20:00 local. */
const SUN = Date.parse('2026-12-27T19:00:00Z');

describe('the sentences of Not at home', () => {
  it('a moment and a day, in Dutch and English, in the time zone of the Homey', () => {
    expect(awayWhen(SUN, AMS, 'nl')).toBe('zo 27-12 20:00');
    expect(awayWhen(SUN, AMS, 'en')).toBe('Sun 27-12 20:00');
    expect(awayWhen(SUN, 'America/New_York', 'en')).toBe('Sun 27-12 14:00');
    expect(awayDay('2026-12-19', 'nl')).toBe('za 19-12');
    expect(awayDay('2026-12-19', 'en')).toBe('Sat 19-12');
    expect(awayDay('x', 'nl')).toBe('x');
    expect([
      awayLang('nl'),
      awayLang('en'),
      awayLang('de'),
      awayLang(null),
    ]).toEqual(['nl', 'en', 'en', 'en']);
  });

  it('the line on the page', () => {
    const on = { on: true, fromText: 'vr 18:00', untilText: 'zo 27-12 20:00' };
    expect(awayStatusText(on, 'nl')).toBe('Niet thuis tot zo 27-12 20:00');
    expect(awayStatusText({ ...on, untilText: null }, 'nl')).toBe(
      'Niet thuis (tot je het uitzet)'
    );
    expect(awayStatusText({ ...on, on: false }, 'nl')).toBe(
      'Niet thuis van vr 18:00 tot zo 27-12 20:00'
    );
    expect(awayStatusText({ ...on, untilText: 'Sun 27-12 20:00' }, 'en')).toBe(
      'Not at home until Sun 27-12 20:00'
    );
    expect(awayStatusText({ ...on, untilText: null }, 'en')).toBe(
      'Not at home (until you switch it off)'
    );
    expect(
      awayStatusText(
        { on: false, fromText: 'Fri 18:00', untilText: null },
        'en'
      )
    ).toBe('Not at home from Fri 18:00');
  });

  it('the messages, as the design has them', () => {
    expect(awayStartedText({ untilText: 'zo 27-12 20:00', w: 190 }, 'nl')).toBe(
      messageHead() +
        'Niet thuis staat aan tot zondag 27-12 om 20:00. De app rekent zolang met een verbruik van 190 W.'
    );
    expect(awayStartedText({ untilText: null, w: null }, 'nl')).toBe(
      messageHead() + 'Niet thuis staat aan tot je het uitzet.'
    );
    expect(awayStartedText({ untilText: null, w: 190.4 }, 'en')).toBe(
      messageHead() +
        'Not at home is on until you switch it off. Until then the app assumes the house uses 190 W.'
    );
    expect(awayEndedText({}, 'nl')).toBe(
      messageHead() +
        'Niet thuis staat uit. De app rekent weer met je gewone verbruik.'
    );
    expect(awayEndedText({}, 'en')).toContain('Not at home is off');
    expect(
      emptyHintText({ date: '2026-12-19', meanW: 180, yesterday: true }, 'nl')
    ).toBe(
      messageHead() +
        'Gisteren (zaterdag 19-12) leek er niemand thuis: het huis bleef de hele dag rond 180 W. ' +
        'Was je weg? Geef het aan op tab Sturing, dan leert de app niet van die dag.'
    );
    expect(
      emptyHintText({ date: '2026-12-19', meanW: 180, yesterday: false }, 'en')
    ).toContain('On Saturday 19-12 nobody seemed to be home');
    // 0.7.2: no house uses nothing: then it is the meter.
    expect(
      deadMeterText({ date: '2026-12-15', meanW: 0, yesterday: true }, 'nl')
    ).toBe(
      messageHead() +
        'Volgens je meters gebruikte het huis gisteren (dinsdag 15-12) niets: de hele dag rond 0 W. ' +
        'Waarschijnlijk meet je netmeter niets, en dan klopt het plan niet. ' +
        'Kies bij Instellen, Meters en zon een meter die het hele huis meet, zoals een P1-meter.'
    );
    expect(
      deadMeterText({ date: '2026-12-15', meanW: 0, yesterday: false }, 'en')
    ).toContain('the house used nothing on Tuesday 15-12: around 0 W all day');
    expect(
      backHomeText({ houseW: 900, untilText: 'zo 27-12 20:00' }, 'nl')
    ).toBe(
      messageHead() +
        'Ben je weer thuis? Het huis gebruikt al een uur ± 900 W, ' +
        'maar Niet thuis staat aan tot zondag 27-12 om 20:00. Ben je terug, zet het dan uit op tab Sturing.'
    );
    expect(backHomeText({ houseW: 900, untilText: null }, 'en')).toContain(
      'but Not at home is still on. If you are back, switch it off'
    );
  });

  it('no message names a person', () => {
    // The texts are made of times, watts and fixed words only.
    for (const lang of ['nl', 'en'] as const) {
      const all = [
        awayStartedText({ untilText: 'x', w: 1 }, lang),
        awayEndedText({}, lang),
        emptyHintText({ date: '2026-12-19', meanW: 1, yesterday: true }, lang),
        backHomeText({ houseW: 1, untilText: null }, lang),
      ].join(' ');
      // 0.6.0: the owner's first name left this check with the clean-up of
      // names in the repository; the texts hold fixed words only.
      expect(all).not.toMatch(/user|gebruiker/i);
    }
  });
});

describe('the message kind "away"', () => {
  it('is a kind, on the timeline by default and not on the flow card', () => {
    expect(MESSAGE_KINDS).toContain('away');
    expect(DEFAULT_NOTIFY.kinds.away).toEqual({ timeline: true, flow: false });
    expect(readNotify(undefined).kinds.away).toEqual({
      timeline: true,
      flow: false,
    });
  });

  it('an old stored setting without the kind works, and keeps its own choices', () => {
    // As stored by 0.5.5: every kind but 'away'.
    const old = readNotify({
      kinds: {
        plan: { timeline: true, flow: true },
        day: { timeline: false, flow: false },
        week: { timeline: true, flow: false },
        steer: { timeline: true, flow: false },
        problem: { timeline: true, flow: true },
        start: { timeline: false, flow: false },
        advice: { timeline: false, flow: false },
        done: { timeline: true, flow: false },
        group: { timeline: false, flow: false },
        meter: { timeline: true, flow: true },
      },
      planHours: [7],
      reportHour: 9,
    });
    expect(old.kinds.away).toEqual({ timeline: true, flow: false });
    expect(old.kinds.plan).toEqual({ timeline: true, flow: true });
    expect(old.kinds.group).toEqual({ timeline: false, flow: false });
    expect(old.reportHour).toBe(9);
    // And the user's own choice for it is kept.
    expect(
      readNotify({ kinds: { away: { timeline: false, flow: true } } }).kinds
        .away
    ).toEqual({ timeline: false, flow: true });
  });

  it('what was sent when: an old value without the new dates', () => {
    expect(readSent('{"day":"2026-12-18"}').awayHint).toBeUndefined();
    expect(
      readSent('{"awayHint":"2026-12-18","awayBack":"2026-12-17"}')
    ).toEqual({ awayHint: '2026-12-18', awayBack: '2026-12-17' });
  });
});
