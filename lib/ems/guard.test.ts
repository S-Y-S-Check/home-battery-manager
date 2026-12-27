import { readFileSync } from 'node:fs';
import { join } from 'node:path';
import { describe, expect, it } from 'vitest';
import type { ExecState } from './exec';
import {
  guardCheck,
  GUARD_SCRIPT_VERSION,
  type GuardInput,
  type GuardState,
} from './guard';

// Equality test (phase C): the earlier Homey script ems-guard ran on these
// inputs (synthetic: steering live or not, modes, sockets, meters, stale
// plans and data, faults that last); its answer, what it kept and its
// timeline text are stored with them. See the fixture's header for the
// script version and its sha256.
interface Fixture {
  version: string;
  sha256: string;
  cases: Array<{
    label: string;
    in: Omit<GuardInput, 'exec'> & {
      exec: ExecState | null;
      prev: GuardState | null;
    };
    out: {
      trip: boolean;
      text: string | null;
      state: GuardState & {
        problems: string[];
        warnings: string[];
        trip: boolean;
        live: boolean;
        src: string;
      };
    };
  }>;
}

const fixture = JSON.parse(
  readFileSync(join(__dirname, '../../test/fixtures/ems-guard.json'), 'utf8')
) as Fixture;

describe('ems-guard equality (fixture)', () => {
  it('is generated from the version this port follows', () => {
    expect(fixture.version).toBe(`v${GUARD_SCRIPT_VERSION}`);
    expect(fixture.cases.length).toBeGreaterThan(1000);
    const seen = fixture.cases.flatMap(c => [
      ...c.out.state.problems,
      ...c.out.state.warnings,
    ]);
    for (const re of [
      /^de accu staat op Homey control terwijl/,
      /^de socket \(/,
      /^de accu laadt \d+ W in plaats van/,
      /^de accu staat op device terwijl/,
      /^nul op de meter werkt niet/,
      /^Flow 3 \(ems-exec\) heeft/,
      /^het plan \(B\) is \d+ min oud/,
      /veilige stand/,
      /^de accu-gegevens zijn/,
      /^de accu is niet uit te lezen/,
      /^er is geen EMS-plan/,
    ]) {
      expect(seen.some(s => re.test(s))).toBe(true);
    }
  });

  it('answers, keeps and says what the script does at every check', () => {
    const failures: string[] = [];
    for (const [k, c] of fixture.cases.entries()) {
      const r = guardCheck(c.in, c.in.prev);
      const o = c.out;
      const same =
        r.trip === o.trip &&
        r.trip === o.state.trip &&
        r.live === o.state.live &&
        r.src === o.state.src &&
        r.text === o.text &&
        JSON.stringify(r.problems) === JSON.stringify(o.state.problems) &&
        JSON.stringify(r.warnings) === JSON.stringify(o.state.warnings) &&
        JSON.stringify(sorted(r.state.since)) ===
          JSON.stringify(sorted(o.state.since)) &&
        r.state.lastWarn === o.state.lastWarn &&
        r.state.capDay === o.state.capDay;
      if (!same && failures.length < 5) {
        failures.push(
          `#${k}: ${JSON.stringify({ trip: r.trip, text: r.text, p: r.problems, w: r.warnings, since: r.state.since, lw: r.state.lastWarn, cd: r.state.capDay })} ≠ ${JSON.stringify(o)}`
        );
      }
    }
    expect(failures).toEqual([]);
  });
});

function sorted(o: Record<string, number> | undefined) {
  return Object.fromEntries(
    Object.entries(o ?? {}).sort(([a], [b]) => (a < b ? -1 : 1))
  );
}

describe('guardCheck by hand', () => {
  const now = Date.parse('2026-12-09T14:02:00Z');
  const exec: ExecState = {
    src: 'B',
    t: new Date(now - 60_000).toISOString(),
    q: now - (now % 900_000),
    mode: 'homey',
    sp: 1200,
    a: 'G1200',
    live: true,
  };
  const base = (over: Partial<GuardInput> = {}): GuardInput => ({
    nowMs: now,
    exec,
    plan: { createdMs: now - 60_000, safe: false, reason: null },
    battery: { mode: 'homey', soc: 50, dataAgeS: 5 },
    emsOn: true,
    p1W: 100,
    socketW: 1238,
    ...over,
  });

  it('is quiet when all is well', () => {
    const r = guardCheck(base(), null);
    expect(r).toMatchObject({ trip: false, problems: [], warnings: [] });
    expect(r.text).toBeNull();
  });

  it('falls back at once on an old plan while steering', () => {
    const r = guardCheck(
      base({
        plan: { createdMs: now - 20 * 60_000, safe: false, reason: null },
      }),
      null
    );
    expect(r.trip).toBe(true);
    expect(r.text).toBe(
      'EMS-terugval naar device (de accu regelt zelf): het plan (B) is 20 min oud.'
    );
  });

  it('needs 8 minutes before a socket deviation trips', () => {
    const first = guardCheck(base({ socketW: 2400 }), null);
    expect(first.trip).toBe(false);
    const later = guardCheck(
      base({ nowMs: now + 8 * 60_000, socketW: 2400 }),
      first.state
    );
    expect(later.trip).toBe(true);
    expect(later.problems[0]).toMatch(/^de socket \(2400 W\) wijkt meer dan/);
  });

  // 0.4.27: the script never discharges at a power, the weekly schedule does.
  it('warns once a day when the battery gives less than asked', () => {
    const dis = { ...exec, sp: -800, a: 'D800' };
    const first = guardCheck(base({ exec: dis, socketW: -500 }), null);
    expect(first).toMatchObject({ trip: false, warnings: [] });
    const at = (min: number, prev: GuardState) =>
      guardCheck(
        base({
          nowMs: now + min * 60_000,
          exec: { ...dis, t: new Date(now + min * 60_000).toISOString() },
          plan: { createdMs: now + min * 60_000, safe: false, reason: null },
          socketW: -500,
        }),
        prev
      );
    const later = at(10, first.state);
    expect(later.trip).toBe(false);
    expect(later.text).toMatch(/de accu levert 500 W in plaats van/);
    expect(at(80, later.state)).toMatchObject({ trip: false, warnings: [] });
    // Not following at all, or giving more, still falls back.
    for (const socketW of [37, -1100]) {
      const a = guardCheck(base({ exec: dis, socketW }), null);
      const b = guardCheck(
        base({ exec: dis, socketW, nowMs: now + 8 * 60_000 }),
        a.state
      );
      expect(b.trip).toBe(true);
    }
  });

  it('knows what the battery can give at most (disMaxW)', () => {
    const self = { ...exec, mode: 'device', sp: 0, a: 'SELF' };
    const run = (disMaxW?: number) => {
      const q = (min: number) =>
        base({
          nowMs: now + min * 60_000,
          exec: { ...self, t: new Date(now + min * 60_000).toISOString() },
          battery: { mode: 'device', soc: 50, dataAgeS: 5 },
          p1W: 900,
          socketW: -790,
          ...(disMaxW === undefined ? {} : { disMaxW }),
        });
      return guardCheck(q(10), guardCheck(q(0), null).state).warnings;
    };
    expect(run()).toHaveLength(1); // the script: 1 100 W, so it could give more
    expect(run(800)).toEqual([]);
  });

  it('on paper skips how the battery follows', () => {
    const first = guardCheck(
      base({ socketW: 2400, checkBattery: false }),
      null
    );
    const later = guardCheck(
      base({ nowMs: now + 8 * 60_000, socketW: 2400, checkBattery: false }),
      first.state
    );
    expect(later.trip).toBe(false);
    expect(later.state.since).toEqual({});
  });
});

describe('0.6.9, beside the script', () => {
  const T = Date.parse('2027-06-01T21:50:00Z');
  /** Self-consumption, looked at every 5 minutes for a quarter. */
  const nom = (over: Partial<GuardInput>): string[] => {
    let state: GuardState | null = null;
    const said: string[] = [];
    for (let i = 0; i < 4; i++) {
      const nowMs = T + i * 300_000;
      const r = guardCheck(
        {
          nowMs,
          exec: {
            t: new Date(nowMs - 60_000).toISOString(),
            q: nowMs - (nowMs % 900_000),
            mode: 'device',
            sp: 0,
            a: 'SELF',
            live: true,
          } as ExecState,
          plan: { createdMs: nowMs, safe: false, reason: null },
          battery: { mode: 'device', soc: 60, dataAgeS: 5 },
          emsOn: true,
          p1W: -1500,
          socketW: 593,
          protect: true,
          ...over,
        },
        state
      );
      state = r.state;
      if (r.text) said.push(r.text);
      expect(r.trip).toBe(false);
    }
    return said;
  };
  const at = (soc: number) => ({
    battery: { mode: 'device', soc, dataAgeS: 5 },
  });

  it('a battery that fills up in the sun is no fault from 96 % on', () => {
    for (const soc of [96, 97, 98]) {
      expect(nom({ ...at(soc), chgMaxW: 2400 }), `${soc} %`).toEqual([]);
      // Without it: the script, which did warn.
      expect(nom(at(soc)), `${soc} %`).toHaveLength(1);
    }
    expect(nom({ ...at(95), chgMaxW: 2400 })).toHaveLength(1);
  });

  it('expects no more than the battery can take in', () => {
    const w = { socketW: 1190, p1W: -1200 };
    expect(nom({ ...w, chgMaxW: 1200 })).toEqual([]);
    expect(nom({ ...w, chgMaxW: 2400 })).toHaveLength(1);
    expect(nom({ socketW: 0, p1W: -1200, chgMaxW: 1200 })).toHaveLength(1);
  });

  it('a full battery that does not help the house is still said', () => {
    expect(
      nom({ ...at(97), chgMaxW: 2400, p1W: 900, socketW: 0 })
    ).toHaveLength(1);
  });

  it("gives times in Homey's zone", () => {
    const since = (timeZone?: string): string =>
      /sinds (\d\d:\d\d)/.exec(
        nom({ chgMaxW: 2400, ...(timeZone ? { timeZone } : {}) })[0]!
      )![1]!;
    expect(since()).toBe('23:50');
    expect(since('Europe/London')).toBe('22:50');
    expect(since('Europe/Helsinki')).toBe('00:50');
  });
});
