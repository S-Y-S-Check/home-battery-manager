import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import {
  HANG_MS,
  MIN_DWELL_MS,
  NO_VALUE_CONFIRM_MS,
  RECOVER_MS,
  STALE_MS,
  START_GRACE_MS,
} from '../../lib/ems/grid-failover';

/**
 * Review (page): texts that said too little or something no longer
 * true, in Dutch and English.
 */

type Texts = { settings: Record<string, Record<string, string>> };
const texts = (lang: 'nl' | 'en'): Texts =>
  JSON.parse(readFileSync(`locales/${lang}.json`, 'utf8')) as Texts;
const NL = texts('nl').settings;
const EN = texts('en').settings;
const NBSP = String.fromCharCode(160);

describe('Instellen, Meters en zon: how long a switch of the grid meter takes', () => {
  // The failover is checked at each plan run, every 5 minutes.
  const RUN_MS = 5 * 60_000;
  const min = (ms: number): number => ms / 60_000;
  // A problem starts somewhere between two runs.
  const range = (ms: number): [number, number] => {
    const lo = Math.ceil(ms / RUN_MS) * RUN_MS;
    return [min(lo), min(lo + RUN_MS)];
  };
  const words: Record<number, { nl: string; en: string }> = {
    15: { nl: 'een kwartier', en: 'a quarter of an hour' },
    30: { nl: 'een half uur', en: 'half an hour' },
  };
  const hint = { nl: NL.sources!.grid_hint!, en: EN.sources!.grid_hint! };

  it('names the times of the module (unreachable or no value, stale)', () => {
    const [a, b] = range(NO_VALUE_CONFIRM_MS);
    const [c, d] = range(STALE_MS);
    expect(hint.nl).toContain(`${a} tot ${b}${NBSP}minuten als de meter`);
    expect(hint.en).toContain(`${a} to ${b}${NBSP}minutes if the meter`);
    expect(hint.nl).toContain(
      `geen nieuwe waarde meer, dan ${c} tot ${d}${NBSP}minuten`
    );
    expect(hint.en).toContain(
      `no new values come in, it takes ${c} to ${d}${NBSP}minutes`
    );
  });

  it('names the time of a hanging value and of the start', () => {
    const [e, f] = range(HANG_MS);
    expect(hint.nl).toContain(
      `Blijft hij hangen, dan ${e} tot ${f}${NBSP}minuten`
    );
    expect(hint.en).toContain(`stuck, it takes ${e} to ${f}${NBSP}minutes`);
    const grace = min(START_GRACE_MS);
    expect(hint.nl).toContain(
      `In de eerste ${grace}${NBSP}minuten na het starten wisselt de app nooit`
    );
    expect(hint.en).toContain(
      `never switches in the first ${grace}${NBSP}minutes`
    );
  });

  it('names when the app goes back', () => {
    expect(hint.nl).toContain(`${words[min(RECOVER_MS)]!.nl} goed`);
    expect(hint.en).toContain(`for ${words[min(RECOVER_MS)]!.en}`);
    expect(hint.nl).toContain(`minstens ${words[min(MIN_DWELL_MS)]!.nl}`);
    expect(hint.en).toContain(`at least ${words[min(MIN_DWELL_MS)]!.en}`);
  });
});

describe('Instellen, Meters en zon: the mean difference has no sign', () => {
  it('says so in words, in both languages', () => {
    const c = {
      nl: NL.grid_failover!.compare!,
      en: EN.grid_failover!.compare!,
    };
    expect(c.nl).toContain('{avg}: hoger of lager telt allebei mee');
    expect(c.en).toContain('{avg}: higher or lower both count');
    // "per kwartier" no longer reads as the unit of the number.
    expect(c.nl).not.toMatch(/\{avg\} per kwartier/);
    expect(c.en).not.toMatch(/\{avg\} per 15 min/);
  });
});

describe('tab Hulp: the colours', () => {
  it('purple is also a sale to the grid (Handelen met het net)', () => {
    const name = { nl: NL.schedule!.st_trade!, en: EN.schedule!.st_trade! };
    expect(name.nl).toBe('Handelen met het net');
    expect(NL.help!.colors_1).toContain(
      `paars = ontladen met een vast vermogen (weekschema, of verkopen aan het net bij de strategie “${name.nl}”)`
    );
    expect(EN.help!.colors_1).toContain(
      `purple = discharge at a set power (weekly schedule, or selling to the grid with the strategy “${name.en}”)`
    );
  });
});

describe('Hulp, Systeem: where the diagnostics button is', () => {
  // A maintenance action is not on the device's own screen, only in its
  // settings (driver.compose.json: maintenanceAction).
  const compose = JSON.parse(
    readFileSync('drivers/battery/driver.compose.json', 'utf8')
  ) as {
    capabilitiesOptions: Record<
      string,
      { maintenanceAction?: boolean; title: Record<string, string> }
    >;
  };
  const button = compose.capabilitiesOptions['button.diagnostics']!;

  it('is a maintenance action', () => {
    expect(button.maintenanceAction).toBe(true);
  });

  it('the texts say: the settings of the battery, the gear, maintenance', () => {
    for (const [lang, set, words] of [
      ['nl', NL, ['instellingen', 'tandwiel', 'onderhoud']],
      ['en', EN, ['settings', 'gear', 'maintenance']],
    ] as const) {
      const intro = set.ctlread!.intro!;
      for (const w of words) expect(intro, `${lang} ${w}`).toContain(w);
      const notRead = set.ctlread!.not_read!;
      for (const w of words.slice(1)) {
        expect(notRead, `${lang} ${w}`).toContain(w);
      }
      expect(notRead).toContain(`“${button.title[lang]}”`);
    }
  });
});
