import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ExecState } from './exec';
import { guardCheck, type GuardState } from './guard';
import { LIVE_WHY, plainGuard, plainGuardIn } from './live-text';

// Every text the guard can give, out of the equality fixture of the script.
const fixture = JSON.parse(
  readFileSync(join(__dirname, '../../test/fixtures/ems-guard.json'), 'utf8')
) as {
  cases: Array<{
    out: { state: { problems: string[]; warnings: string[] } };
  }>;
};
const JARGON =
  /EMS|ems-|Flow 3|setpoint|socket|\bdevice\b|control|veilige stand|\([AB]\)|\d+ s oud/;

describe('the guard in plain words (0.4.27)', () => {
  it('names nothing internal in any text of the fixture', () => {
    const all = new Set<string>();
    for (const c of fixture.cases) {
      for (const x of c.out.state.problems) all.add(x);
      for (const x of c.out.state.warnings) all.add(x);
    }
    expect(all.size).toBeGreaterThan(10);
    expect([...all].map(plainGuard).filter(x => JARGON.test(x))).toEqual([]);
  });

  it('keeps the numbers and the time', () => {
    expect(
      plainGuard(
        'de socket (2400 W) wijkt meer dan 150 W af van setpoint 1200 W + eigen verbruik (sinds 14:02)'
      )
    ).toBe(
      'sinds 14:02 doet de accu iets anders dan gevraagd: hij laadt met 2.400 W, terwijl de app vroeg om te laden met 1.200 W'
    );
    expect(
      plainGuard(
        'de socket (37 W) wijkt meer dan 150 W af van setpoint -800 W + eigen verbruik (sinds 14:02)'
      )
    ).toMatch(/hij staat stil, terwijl de app vroeg om 800 W te leveren/);
    expect(
      plainGuard(
        'de accu levert 480 W in plaats van het setpoint 800 W (sinds 14:02); waarschijnlijk staat het uitgangsvermogen van de accu zelf lager. Geen terugval: de sturing ontlaadt gewoon door'
      )
    ).toMatch(/^sinds 14:02 levert de accu 480 W in plaats van 800 W\. /);
    expect(
      plainGuard(
        'het plan (B) staat in de veilige stand (horizon 5 < 8; SoC 12 min oud)'
      )
    ).toBe(
      'de app kan nu geen plan maken, want er zijn nog te weinig stroomprijzen bekend; de laadstand van de accu is al 12 minuten niet bijgewerkt'
    );
    expect(plainGuard('iets nieuws')).toBe('iets nieuws');
  });

  it('gives a reason in plain words for every switch', () => {
    expect(Object.values(LIVE_WHY).filter(x => /vangnet|run/.test(x))).toEqual(
      []
    );
  });
});

describe('0.6.9: zero on the meter fails because the control of the battery is off', () => {
  const at = Date.parse('2026-12-23T17:00:00Z');
  const seen = (controlOff: boolean): string => {
    const look = (nowMs: number, prev: GuardState | null) =>
      guardCheck(
        {
          nowMs,
          exec: {
            live: true,
            mode: 'device',
            sp: 0,
            t: new Date(nowMs).toISOString(),
          } as ExecState,
          plan: { createdMs: nowMs, safe: false, reason: null },
          battery: { mode: 'device', soc: 50, dataAgeS: 5 },
          emsOn: true,
          p1W: 552,
          socketW: 4,
          controlOff,
        },
        prev
      );
    return look(at + 11 * 60_000, look(at, null).state).warnings.join();
  };

  it('names that, and not the link with the P1 meter', () => {
    const nl = plainGuardIn(seen(true), 'nl');
    expect(nl).toMatch(/de eigen regeling van de accu staat uit/);
    expect(nl).not.toMatch(/P1|EMS|Homey stuurde/);
    const en = plainGuardIn(seen(true), 'en');
    expect(en).toMatch(/own control is off/);
    expect(en).not.toMatch(/P1|accu/);
    expect(plainGuardIn(seen(false), 'nl')).toMatch(/P1-meter/);
  });
});
