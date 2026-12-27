import { describe, expect, it } from 'vitest';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0, round 2: the battery does something else than planned, while the app
 * steers. "Waarom anders?" said only "kijk op tab Sturing", and there stood
 * nothing about it. Now: since when, why as far as the app knows (its guard,
 * the reason of its last run), or that it does not know, and what it does.
 */

const read = (x: string): string =>
  x
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');
const N = (k: string, map: Record<string, string> = {}): string =>
  Object.entries(map).reduce(
    (x, [n, v]) => x.replaceAll(`{${n}}`, v),
    read(nl(`settings.notice.${k}`))
  );
/** Tuesday 15-12-2026, local. */
const at = (h: number, m = 0): number => new Date(2026, 11, 15, h, m).getTime();
const NOW = at(19, 5);
const Q = 900_000;

interface Live {
  why?: string;
  ok?: 0;
  err?: string;
  w?: string;
  m?: 'D' | 'H';
  problems?: string[];
  warnings?: string[];
}
interface Case {
  live?: Live;
  mode?: string;
  /** The quarters of today that differed from the plan, as [h, m]. */
  other?: Array<[number, number]>;
  /** What the battery did per quarter (W), from 16:00 on. */
  did?: number[];
  status?: object;
  groupCap?: object;
  now?: object;
  ranAt?: number;
}
const CHARGES = {
  at: NOW,
  socPct: 27,
  socketW: 1094,
  batteryW: 1050,
  p1W: 3702,
};
function answer(c: Case) {
  const mode = c.mode ?? 'live';
  const live = c.live ?? {};
  return {
    mode,
    status: {
      lastRunAt: c.ranAt ?? NOW - 4 * 60_000,
      lastOkAt: NOW - 4 * 60_000,
      last: {
        a0: 'SELF',
        soc: 27,
        soc0: 27,
        res: 0,
        min: 10,
        max: 100,
        blocks: '15-12 19:00-24:00 SELF 10%',
      },
      reasons: ['het huis vraagt ± 3,0 kWh'],
      plan: { rows: [] },
      steer: {
        mode,
        selfMode: 'self',
        live: {
          active: mode === 'live',
          interlock: { ok: true, reasons: [] },
          last: {
            q: at(19) / 1000,
            a: 'SELF',
            m: live.m ?? 'D',
            sp: 0,
            why: live.why ?? 'H',
            lv: 1,
            ...(live.w ? { w: live.w } : {}),
            ...(live.ok === 0 ? { ok: 0, err: live.err } : {}),
          },
          guard: {
            problems: live.problems ?? [],
            warnings: live.warnings ?? [],
            trip: false,
          },
        },
      },
      ...c.status,
    },
    groupCap: c.groupCap ?? null,
    report: {
      compare: [
        {
          date: '2026-12-15',
          quarters: 72,
          same: 72 - (c.other ?? []).length,
          differences: (c.other ?? []).map(([h, m]) => ({
            t: at(h, m) / 1000,
            hm: `${h}:${String(m).padStart(2, '0')}`,
            app: 'SELF',
            done: 'laden 1094 W',
            same: false,
          })),
        },
      ],
    },
    today: (c.did ?? []).map((w, i) => ({ t: at(16) + i * Q, soc: 30, w })),
    sun: [],
  };
}
function draw(c: Case): SettingsPage {
  const s = openSettings({ nowMs: NOW, nested: true });
  s.page.activeTab = 'overview';
  const now = c.now ?? CHARGES;
  s.page.ovNow = now;
  s.api['GET /ems/shadow'] = () => answer(c);
  s.api['GET /ems/now'] = () => now;
  s.page.load(s.homey);
  return s;
}
const top = (s: SettingsPage): FakeEl => s.byId('ovNowCard');
/** The lines beside the sign "anders", in sight. */
const lines = (s: SettingsPage): string =>
  read(top(s).querySelector('.nw-lines')!.textContent);
const why = (s: SettingsPage): string =>
  read(
    top(s)
      .querySelectorAll('details')
      .find(d => d.textContent.startsWith(nl('settings.overview.why_title')))!
      .textContent
  );
/** It charged from 18:15 on (the tenth quarter after 16:00). */
const DID = [...Array(9).fill(-400), ...Array(3).fill(1100)] as number[];

describe('"anders": since when', () => {
  it('by the quarters the app compared, in sight', () => {
    const s = draw({
      other: [
        [18, 15],
        [18, 30],
        [18, 45],
      ],
      did: DID,
    });
    expect(lines(s)).toContain(N('diff_since', { hm: '18:15' }));
    expect(why(s)).not.toContain(N('diff_since_none'));
  });

  it('an earlier difference that was over does not count', () => {
    const s = draw({
      other: [
        [16, 30],
        [16, 45],
        [18, 30],
        [18, 45],
      ],
      did: [-400, -400, 1100, 1100, ...DID.slice(4)],
    });
    expect(lines(s)).toContain(N('diff_since', { hm: '18:30' }));
  });

  it('the battery did another thing in between: not since then', () => {
    // Different at 18:15 (charging), but it stood still at 18:30 and 18:45.
    const s = draw({ other: [[18, 15]], did: [...DID.slice(0, 10), 0, 0] });
    expect(lines(s)).not.toMatch(/sinds/);
    expect(why(s)).toContain(N('diff_since_none'));
  });

  it('too long ago, of yesterday, or nothing compared: it does not know', () => {
    for (const other of [[[17, 0]], []] as Array<Array<[number, number]>>) {
      const s = draw({ other, did: DID });
      expect(lines(s)).not.toMatch(/sinds/);
      expect(why(s)).toContain(N('diff_since_none'));
    }
  });

  it('seen here for a while: at least since then', () => {
    const s = draw({});
    expect(lines(s)).not.toMatch(/sinds/);
    s.page.nowDiffSeen.at -= 7 * 60_000;
    s.page.refreshNow(s.homey);
    expect(lines(s)).toContain(N('diff_seen', { hm: '18:58' }));
    // The same as planned for one reading: it begins anew.
    s.api['GET /ems/now'] = () => ({
      ...CHARGES,
      socketW: -400,
      batteryW: -420,
      p1W: 10,
    });
    s.page.refreshNow(s.homey);
    expect(s.page.nowDiffSeen).toBeNull();
  });

  it('in Schaduw too, in the fold: there it is no fault', () => {
    const s = draw({
      mode: 'shadow',
      other: [
        [18, 30],
        [18, 45],
      ],
      did: DID,
    });
    expect(why(s)).toContain(N('diff_since', { hm: '18:30' }));
    expect(why(s)).toContain(read(nl('settings.overview.why_shadow')));
    expect(why(s)).not.toContain(N('why_unknown'));
  });
});

describe('"anders": why, as far as the app knows', () => {
  const GUARD =
    'sinds 18:50 haalt het huis 3.702 W uit het net, terwijl de accu (27 %) uit zichzelf met 1.094 W laadt';

  it('what its guard sees: in its own words, with its own since', () => {
    const s = draw({ live: { warnings: [GUARD] } });
    const text = why(s);
    expect(text).toContain(read(`S${GUARD.slice(1)}.`));
    expect(text).not.toContain(N('why_unknown'));
    expect(text).not.toContain(N('diff_since_none'));
  });

  it.each(['X', 'Z', 'F', 'O', 'K', 'P', 'W', 'D'])(
    'the reason %s of its last run',
    code => {
      const text = why(draw({ live: { why: code } }));
      const words = read(nl(`settings.paper.why_${code}`));
      expect(text).toContain(words.slice(1) + '.');
      expect(text).not.toContain(N('why_unknown'));
    }
  );

  it.each(['Q', 'V', 'U', 'H'])(
    'the reason %s is none: honest that it does not know',
    code => {
      const text = why(draw({ live: { why: code } }));
      expect(text).toContain(N('why_unknown'));
      expect(text).not.toContain(read(nl(`settings.paper.why_${code}`)));
    }
  );

  it('its order did not arrive, or was only just given', () => {
    const failed = why(draw({ live: { ok: 0, err: 'no answer', w: 'x' } }));
    expect(failed).toContain(N('why_failed', { err: 'no answer' }));
    const fresh = why(
      draw({ live: { why: 'Q', w: 'modus device' }, ranAt: NOW - 90_000 })
    );
    expect(fresh).toContain(N('why_fresh'));
    // Four minutes later that is no reason any more.
    const later = why(draw({ live: { why: 'Q', w: 'modus device' } }));
    expect(later).toContain(N('why_unknown'));
  });

  it('another app sends the battery a plan', () => {
    const s = draw({
      status: {
        steer: {
          ...answer({}).status.steer,
          schedule: { foreign: { at: '2026-12-15T17:00:00Z', until: null } },
        },
      },
    });
    expect(why(s)).toContain('ook de app van de fabrikant stuurt een plan');
    expect(why(s)).not.toContain(N('why_unknown'));
  });

  it('the circuit in the fuse box holds the charging: said in sight already', () => {
    const last = {
      ...answer({}).status.last,
      a0: 'G2400',
      blocks: '15-12 19:00-22:00 G2400 90%',
    };
    const s = draw({
      status: { last },
      groupCap: { w: 0, sinceMs: at(18, 50) },
      now: { ...CHARGES, socketW: 20, batteryW: 0, p1W: 600 },
    });
    expect(read(top(s).textContent)).toContain('houdt het laden nu tegen');
    expect(why(s)).not.toContain(N('why_unknown'));
  });

  it('and what the app does about it', () => {
    expect(why(draw({ live: { m: 'D' } }))).toContain(N('then_self'));
    expect(why(draw({ live: { m: 'H' } }))).toContain(N('then_told'));
    // Not to a tab where there is nothing about it.
    expect(why(draw({}))).not.toContain('tab Sturing');
  });

  it('as planned: nothing of this', () => {
    const s = draw({
      other: [[18, 45]],
      now: { ...CHARGES, socketW: -400, batteryW: -420, p1W: 10 },
    });
    expect(read(top(s).textContent)).not.toMatch(/[Aa]nders/);
  });
});
