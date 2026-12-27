import { readFileSync } from 'node:fs';
import path from 'node:path';
import { messageHead } from '../app-name';
import { describe, expect, it } from 'vitest';
import type { ApplianceView } from './appliances';
import { awayDo, EMPTY_AWAY, type AwaySettings } from './away';
import {
  AWAY_STATE_META,
  AwayFlowLimit,
  AwayRun,
  FLOW_CHANGES_MAX,
  FLOW_CHANGES_MS,
  flowLimitText,
  normalKwhDay,
  type AwayChange,
} from './away-run';
import type { DayLoad } from './learner';

/**
 * 0.5.6: Not at home from run to run: the flow triggers and their
 * message, the planner input and `status.away`, the two hints, and the
 * answer for the page.
 */

const AMS = 'Europe/Amsterdam';
const Q = 900_000;
const H = 3_600_000;
const DAY = 86_400_000;
/** Friday 18-12-2026 18:07 local. */
const NOW = Date.parse('2026-12-18T17:07:00Z');
const T0 = NOW - (NOW % Q);

const profile = {
  werkdag: Array<number>(96).fill(400),
  weekend: Array<number>(96).fill(600),
};
const day = (date: string, load: (slot: number) => number | null): DayLoad => ({
  date,
  wd: 'Mon',
  load: Array.from({ length: 96 }, (_, s) => load(s)),
  fallbackQuarters: 0,
  badQuarters: 0,
  source: 'quarters',
});
const plug = (
  id: string,
  name: string,
  over: Partial<ApplianceView> = {}
): ApplianceView => ({
  id,
  name,
  role: 'fixed',
  parent: null,
  className: null,
  learn: null,
  advice: null,
  hours: {
    werkdag: Array.from({ length: 24 }, (_, h) => (h < 12 ? 0.02 : 0.26)),
    weekend: Array.from({ length: 24 }, (_, h) => (h < 12 ? 0.02 : 0.26)),
  },
  ...over,
});

function world() {
  const meta = new Map<string, string>();
  const store = {
    getMeta: (k: string) => meta.get(k) ?? null,
    setMeta: (k: string, v: string) => void meta.set(k, v),
  };
  const changes: AwayChange[] = [];
  const texts: string[] = [];
  const errors: string[] = [];
  const make = () => new AwayRun(what => errors.push(what));
  let run = make();
  let raw: unknown;
  const begin = (nowMs: number, lang: 'nl' | 'en' = 'nl') =>
    run.begin({
      raw,
      nowMs,
      zone: AMS,
      lang,
      store,
      changed: c => changes.push(c),
      message: t => texts.push(t),
    });
  const plan = (
    nowMs: number,
    over: Partial<Parameters<AwayRun['plan']>[0]> = {}
  ) =>
    run.plan({
      nowMs,
      startMs: nowMs - (nowMs % Q),
      n: 96,
      zone: AMS,
      lang: 'nl',
      days: [],
      profile,
      baseW: 177,
      views: [],
      houseMaxW: 9000,
      ...over,
    });
  return {
    meta,
    store,
    changes,
    texts,
    errors,
    begin,
    plan,
    get run() {
      return run;
    },
    restart: () => {
      run = make();
    },
    set: (v: unknown) => {
      raw = v;
    },
    change: (body: unknown, nowMs: number, by: 'page' | 'flow') => {
      const s = awayDo(
        (raw as AwaySettings | undefined) ?? EMPTY_AWAY,
        body,
        nowMs,
        AMS,
        by
      );
      expect(s.error).toBeNull();
      run.noteBy(by, nowMs);
      raw = s.settings;
    },
  };
}

describe('without the setting nothing happens', () => {
  it('no away quarters, no trigger, nothing kept, no planner input, no view', () => {
    const w = world();
    for (const raw of [undefined, null, {}, { periods: [] }]) {
      w.set(raw);
      expect(w.begin(NOW)).toEqual({ isAway: undefined, relearn: false });
      expect(w.plan(NOW)).toBeUndefined();
      expect(w.run.view).toBeNull();
    }
    expect(w.meta.size).toBe(0);
    expect([w.changes, w.texts, w.errors]).toEqual([[], [], []]);
  });

  it('options alone (what stays on) do not touch the plan either', () => {
    const w = world();
    w.set({ keepOn: ['a'], manualW: 250 });
    expect(w.begin(NOW)).toEqual({ isAway: undefined, relearn: false });
    expect(w.plan(NOW)).toBeUndefined();
    expect(w.run.view).toBeNull();
    expect(w.meta.size).toBe(0);
  });
});

describe('on and off: the flow triggers and the message', () => {
  it('a flow card switches on: trigger and message; the page: trigger only', () => {
    const w = world();
    w.begin(NOW - 5 * 60_000);
    w.plan(NOW - 5 * 60_000);
    w.change(
      { do: 'on', untilMs: Date.parse('2026-12-20T19:00:00Z') },
      NOW,
      'flow'
    );
    w.begin(NOW + 1000);
    expect(w.changes).toEqual([
      {
        on: true,
        until: 'zo 20-12 20:00',
        hours: 0,
        text:
          messageHead() +
          'Niet thuis staat aan tot zondag 20-12 om 20:00. De app rekent zolang met een verbruik van 177 W.',
      },
    ]);
    expect(w.texts).toEqual([w.changes[0]!.text]);
    // The next runs: no change, nothing more.
    w.begin(NOW + 5 * 60_000);
    w.begin(NOW + 10 * 60_000);
    expect(w.changes).toHaveLength(1);
    // The page switches off: the trigger with the hours, no message.
    w.change({ do: 'off' }, NOW + 3 * H, 'page');
    w.begin(NOW + 3 * H + 1000);
    expect(w.changes[1]).toMatchObject({ on: false, hours: 3, until: '' });
    expect(w.texts).toHaveLength(1);
    // The page switches on without an end: trigger only, an empty tag.
    w.change({ do: 'on' }, NOW + 4 * H, 'page');
    w.begin(NOW + 4 * H + 1000);
    expect(w.changes[2]).toMatchObject({ on: true, until: '' });
    expect(w.changes[2]!.text).toContain('tot je het uitzet');
    expect(w.texts).toHaveLength(1);
    // A flow switches off: trigger and message.
    w.change({ do: 'off' }, NOW + 6 * H, 'flow');
    w.begin(NOW + 6 * H + 1000);
    expect(w.changes[3]).toMatchObject({ on: false, hours: 2 });
    expect(w.texts[1]).toBe(
      messageHead() +
        'Niet thuis staat uit. De app rekent weer met je gewone verbruik.'
    );
  });

  it('a planned period begins and ends on the clock: trigger and message both times', () => {
    const w = world();
    w.change(
      {
        do: 'period',
        from: { date: '2026-12-19', time: '08:00' },
        until: { date: '2026-12-19', time: '20:00' },
      },
      NOW,
      'page'
    );
    w.begin(NOW + 1000);
    expect(w.changes).toEqual([]);
    const from = Date.parse('2026-12-19T07:00:00Z');
    w.begin(from - 60_000);
    expect(w.changes).toEqual([]);
    w.begin(from + 90_000, 'en');
    expect(w.changes[0]).toMatchObject({ on: true, until: 'Sat 19-12 20:00' });
    expect(w.texts[0]).toContain(
      'Not at home is on until Saturday 19-12 at 20:00'
    );
    w.begin(from + 12 * H + 90_000);
    expect(w.changes[1]).toMatchObject({ on: false, hours: 12 });
    expect(w.texts).toHaveLength(2);
  });

  it('after a restart no trigger for a state that did not change', () => {
    const w = world();
    w.change({ do: 'on' }, NOW, 'flow');
    w.begin(NOW + 1000);
    expect(w.changes).toHaveLength(1);
    expect(JSON.parse(w.meta.get(AWAY_STATE_META)!)).toEqual({
      on: true,
      fromMs: T0,
    });
    w.restart();
    w.begin(NOW + 2 * H);
    w.restart();
    w.begin(NOW + 26 * H);
    expect(w.changes).toHaveLength(1);
    expect(w.texts).toHaveLength(1);
    // Switched off while the app was down: the trigger at the first run.
    w.change({ do: 'off' }, NOW + 30 * H, 'page');
    w.restart();
    w.begin(NOW + 31 * H);
    expect(w.changes[1]).toMatchObject({ on: false, hours: 30 });
    w.restart();
    w.begin(NOW + 32 * H);
    expect(w.changes).toHaveLength(2);
  });

  it('without a database no trigger, and a broken value does not stop the run', () => {
    const run = new AwayRun(() => undefined);
    const on = awayDo(EMPTY_AWAY, { do: 'on' }, NOW, AMS).settings;
    const changes: AwayChange[] = [];
    const r = run.begin({
      raw: on,
      nowMs: NOW + 1000,
      zone: AMS,
      lang: 'nl',
      store: null,
      changed: c => changes.push(c),
    });
    expect(changes).toEqual([]);
    expect(r.relearn).toBe(false);
    const w = world();
    w.meta.set(AWAY_STATE_META, '{broken');
    w.set(on);
    w.begin(NOW + 1000);
    expect(w.changes).toHaveLength(1);
    expect(w.errors).toEqual([]);
  });
});

describe('learning again', () => {
  it('only when the away quarters of a finished day change', () => {
    const w = world();
    expect(w.begin(NOW).relearn).toBe(false);
    w.change({ do: 'on' }, NOW, 'page');
    const first = w.begin(NOW + 1000);
    // On from today: no finished day changed; nothing to leave out yet.
    expect(first.relearn).toBe(false);
    expect(first.isAway?.('2026-12-18', 72)).toBe(true);
    expect(w.begin(NOW + 5 * 60_000).relearn).toBe(false);
    // The next day: yesterday evening is a finished day now.
    const next = w.begin(NOW + DAY);
    expect(next.relearn).toBe(true);
    expect(next.isAway?.('2026-12-18', 71)).toBe(false);
    expect(next.isAway?.('2026-12-18', 72)).toBe(true);
    expect(w.begin(NOW + DAY + 5 * 60_000).relearn).toBe(false);
    // "Was away" for a past day: at once.
    w.change(
      { do: 'day', date: '2026-12-15', away: true },
      NOW + DAY + H,
      'page'
    );
    const marked = w.begin(NOW + DAY + H + 1000);
    expect(marked.relearn).toBe(true);
    expect(marked.isAway?.('2026-12-15', 40)).toBe(true);
    // What stays on is no reason to learn again.
    w.change({ do: 'options', manualW: 300 }, NOW + DAY + 2 * H, 'page');
    expect(w.begin(NOW + DAY + 2 * H + 1000).relearn).toBe(false);
  });
});

describe('the planner input and status.away', () => {
  it('on until inside a planned period: one away time for the trigger, the status and the plan; off keeps the planned one', () => {
    const w = world();
    const from = Date.parse('2026-12-19T09:00:00Z');
    const until = Date.parse('2026-12-21T19:00:00Z');
    w.change(
      {
        do: 'period',
        from: { date: '2026-12-19', time: '10:00' },
        until: { date: '2026-12-21', time: '20:00' },
      },
      NOW,
      'page'
    );
    w.change({ do: 'on', untilMs: from + 2 * H }, NOW + 1000, 'flow');
    w.begin(NOW + 2000, 'en');
    expect(w.changes).toHaveLength(1);
    expect(w.changes[0]).toMatchObject({ on: true, until: 'Mon 21-12 20:00' });
    const o = w.plan(NOW + 2000, { n: 480 })!;
    const k = (until - T0) / Q;
    expect(o.slice(0, k)).toEqual(Array(k).fill(177));
    expect(o.slice(k)).toEqual(Array(480 - k).fill(null));
    expect(w.run.view).toMatchObject({
      on: true,
      spans: [
        [T0, from + 2 * H],
        [from, until],
      ],
      text: 'Niet thuis tot ma 21-12 20:00',
    });
    // The first period ends inside the second: still away, no trigger.
    w.begin(from + 2 * H + 60_000);
    expect(w.changes).toHaveLength(1);
    // The period that runs on is on the page, to take away.
    const inside = w.run.details({
      raw: {
        periods: [
          { fromMs: T0, untilMs: null, src: 'page' },
          { fromMs: from, untilMs: until, src: 'page' },
        ],
      },
      nowMs: from + H,
      zone: AMS,
      lang: 'nl',
    });
    expect(inside.period).toMatchObject({ fromMs: T0, untilMs: null });
    expect(inside.planned).toMatchObject([{ fromMs: from, untilMs: until }]);
    // Home again on Saturday morning, before the planned start: it stays.
    const w2 = world();
    w2.change(
      {
        do: 'period',
        from: { date: '2026-12-19', time: '10:00' },
        until: { date: '2026-12-21', time: '20:00' },
      },
      NOW,
      'page'
    );
    w2.change({ do: 'on' }, NOW + 1000, 'flow');
    w2.begin(NOW + 2000);
    w2.change({ do: 'off' }, from - 2 * H, 'flow');
    w2.begin(from - 2 * H + 1000);
    expect(w2.changes.map(c => c.on)).toEqual([true, false]);
    const back = w2.plan(from - 2 * H + 1000, { n: 96 })!;
    expect(back.slice(0, 8)).toEqual(Array(8).fill(null));
    expect(back.slice(8, 16)).toEqual(Array(8).fill(177));
    expect(w2.run.view).toMatchObject({ on: false, spans: [[from, until]] });
  });

  it('on until Sunday 20:00: the away level in those quarters, the profile after', () => {
    const w = world();
    const until = Date.parse('2026-12-20T19:00:00Z');
    w.change({ do: 'on', untilMs: until }, NOW, 'page');
    w.begin(NOW + 1000);
    const o = w.plan(NOW + 1000, { n: 240 })!;
    const k = (until - T0) / Q;
    expect(o.slice(0, k)).toEqual(Array(k).fill(177));
    expect(o.slice(k)).toEqual(Array(240 - k).fill(null));
    expect(w.run.view).toEqual({
      on: true,
      spans: [[T0, until]],
      hourW: Array(24).fill(177),
      meanW: 177,
      kwhDay: 4.25,
      source: 'estimate',
      text: 'Niet thuis tot zo 20-12 20:00',
    });
  });

  it('a period that begins tomorrow 08:00 is in the plan and on the page today', () => {
    const w = world();
    w.change(
      {
        do: 'period',
        from: { date: '2026-12-19', time: '08:00' },
        until: { date: '2026-12-27', time: '20:00' },
      },
      NOW,
      'page'
    );
    w.begin(NOW + 1000);
    const o = w.plan(NOW + 1000, { n: 120 })!;
    expect(o.slice(0, 56)).toEqual(Array(56).fill(null));
    expect(o.slice(56)).toEqual(Array(64).fill(177));
    expect(w.run.view).toMatchObject({
      on: false,
      text: 'Niet thuis van za 19-12 08:00 tot zo 27-12 20:00',
    });
    // Further away than a day: in the view, without the line.
    const far = world();
    far.change(
      {
        do: 'period',
        from: { date: '2026-12-24', time: '08:00' },
        until: { date: '2026-12-27', time: '20:00' },
      },
      NOW,
      'page'
    );
    far.begin(NOW + 1000);
    expect(far.plan(NOW + 1000)).toBeUndefined();
    expect(far.run.view).toMatchObject({ on: false, text: null });
    expect(far.run.view!.spans).toHaveLength(1);
  });

  it('what stays on, the own number, and from day two the measurement', () => {
    const w = world();
    const views = [
      plug('boiler', 'Boiler'),
      plug('tv', 'Televisie'),
      plug('child', 'Achter een andere', { parent: 'boiler' }),
      plug('wash', 'Wasmachine', { role: 'shift' }),
    ];
    w.change({ do: 'on' }, NOW, 'page');
    w.change(
      { do: 'options', keepOn: ['boiler', 'child', 'wash'] },
      NOW,
      'page'
    );
    w.begin(NOW + 1000);
    const first = w.plan(NOW + 1000, { views })!;
    // 18:00: the boiler uses 240 W above its quietest hour.
    expect(first[0]).toBe(177 + 240);
    expect(w.run.view).toMatchObject({ source: 'estimate', meanW: 297 });
    // The second day: yesterday evening was measured at 350 W (6 hours of
    // the day, so the level is still called an estimate); after the first
    // whole day away every hour is measured.
    const d1 = day('2026-12-18', s => (s >= 72 ? 350 : 700));
    const d2 = day('2026-12-19', () => 360);
    w.begin(NOW + DAY);
    const second = w.plan(NOW + DAY, { views, days: [d1] })!;
    expect(w.run.view).toMatchObject({ source: 'estimate' });
    expect(second[0]).toBe(350);
    w.begin(NOW + 2 * DAY);
    const third = w.plan(NOW + 2 * DAY, { views, days: [d1, d2] })!;
    expect(w.run.view).toMatchObject({ source: 'measured' });
    // 18:00 to 24:00 have 8 quarters now (the median of 350 and 360).
    expect(third[0]).toBe(355);
    const d3 = day('2026-12-20', () => 370);
    w.begin(NOW + 3 * DAY);
    const fourth = w.plan(NOW + 3 * DAY, { views, days: [d1, d2, d3] })!;
    expect(w.run.view).toMatchObject({ source: 'measured' });
    expect(fourth[0]).toBe(360);
    // An own number always wins.
    w.change({ do: 'options', manualW: 250 }, NOW + 3 * DAY, 'page');
    w.begin(NOW + 3 * DAY + 1000);
    expect(w.plan(NOW + 3 * DAY + 1000, { views, days: [d1, d2, d3] })).toEqual(
      Array(96).fill(250)
    );
    expect(w.run.view).toMatchObject({ source: 'manual', kwhDay: 6 });
  });
});

describe('the two hints', () => {
  const quiet = day('2026-12-17', () => 190);
  const send = (
    w: ReturnType<typeof world>,
    nowMs: number,
    over: object = {}
  ) =>
    w.run.messages({
      nowMs,
      zone: AMS,
      lang: 'nl',
      houseNowW: 200,
      runBusy: false,
      hintHour: 7,
      getSent: () => w.store.getMeta('notifySent'),
      setSent: v => w.store.setMeta('notifySent', v),
      send: t => void w.texts.push(t),
      ...over,
    });

  it('"yesterday looked empty": from the report hour, once a day, kept over a restart', async () => {
    const w = world();
    w.meta.set('notifySent', '{"day":"2026-12-18"}');
    const early = Date.parse('2026-12-18T05:30:00Z'); // 06:30 local
    w.begin(early);
    w.plan(early, { days: [quiet] });
    await send(w, early);
    expect(w.texts).toEqual([]);
    const morning = early + H;
    w.begin(morning);
    w.plan(morning, { days: [quiet] });
    await send(w, morning);
    expect(w.texts).toEqual([
      messageHead() +
        'Gisteren (donderdag 17-12) leek er niemand thuis: het huis bleef de hele dag rond 190 W. ' +
        'Was je weg? Geef het aan op tab Sturing, dan leert de app niet van die dag.',
    ]);
    expect(JSON.parse(w.meta.get('notifySent')!)).toEqual({
      day: '2026-12-18',
      awayHint: '2026-12-18',
    });
    await send(w, morning + 5 * 60_000);
    w.restart();
    w.begin(morning + H);
    w.plan(morning + H, { days: [quiet] });
    await send(w, morning + H);
    expect(w.texts).toHaveLength(1);
  });

  // 0.7.2: a battery without a meter linked to it says 0 W, all day.
  it('a day at 0 W: the grid meter measures nothing, not "were you away?"', async () => {
    const w = world();
    const morning = Date.parse('2026-12-18T07:00:00Z');
    const kinds: unknown[] = [];
    const dead = { ...quiet, load: quiet.load.map(() => 0) };
    w.begin(morning);
    w.plan(morning, { days: [dead], baseW: 0 });
    await send(w, morning, {
      send: (t: string, kind?: string) => {
        w.texts.push(t);
        kinds.push(kind);
      },
    });
    expect(w.texts).toHaveLength(1);
    expect(w.texts[0]).toContain('Waarschijnlijk meet je netmeter niets');
    expect(w.texts[0]).not.toContain('leek er niemand thuis');
    expect(kinds).toEqual(['problem']);
    // The page does not ask about that day either.
    const asks = (days: DayLoad[], baseW: number): string[] => {
      w.plan(morning, { days, baseW });
      return w.run
        .details({ raw: null, nowMs: morning, zone: AMS, lang: 'nl' })
        .hints.map(h => h.date);
    };
    expect(asks([dead], 0)).toEqual([]);
    expect(w.run.deadYesterday(morning, AMS)).toBe(true);
    expect(w.run.deadYesterday(morning + DAY, AMS)).toBe(false);
    expect(asks([quiet], 177)).toEqual(['2026-12-17']);
    expect(w.run.deadYesterday(morning, AMS)).toBe(false);
  });

  it('no hint for a day that was away, or answered, or while away now', async () => {
    const morning = Date.parse('2026-12-18T08:00:00Z');
    for (const body of [
      { do: 'day', date: '2026-12-17', away: true },
      { do: 'day', date: '2026-12-17', away: false },
      { do: 'on' },
    ]) {
      const w = world();
      w.change(body, morning - 60_000, 'page');
      w.begin(morning);
      w.plan(morning, { days: [quiet] });
      await send(w, morning);
      expect(w.texts).toEqual([]);
    }
  });

  it('"someone seems home": after an hour above the away level, once a day, nothing switched', async () => {
    const w = world();
    const on = awayDo(EMPTY_AWAY, { do: 'on' }, NOW - 3 * H, AMS).settings;
    w.set(on);
    w.begin(NOW - 60_000);
    w.texts.length = 0; // the message that it went on
    for (let m = 0; m <= 60; m += 5) {
      const t = NOW + m * 60_000;
      w.begin(t);
      w.plan(t);
      await send(w, t, { houseNowW: 900 });
      if (m < 60) expect(w.texts).toEqual([]);
    }
    expect(w.texts).toEqual([
      messageHead() +
        'Ben je weer thuis? Het huis gebruikt al een uur ± 900 W, maar Niet thuis staat nog aan. ' +
        'Ben je terug, zet het dan uit op tab Sturing.',
    ]);
    // The setting is untouched: the app switches nothing off.
    expect(
      w.run.details({ raw: on, nowMs: NOW + 2 * H, zone: AMS, lang: 'nl' }).on
    ).toBe(true);
    // Not again today, also after a restart.
    w.restart();
    for (let m = 65; m <= 180; m += 5) {
      const t = NOW + m * 60_000;
      w.begin(t);
      w.plan(t);
      await send(w, t, { houseNowW: 900 });
    }
    expect(w.texts).toHaveLength(1);
    expect(JSON.parse(w.meta.get('notifySent')!).awayBack).toBe('2026-12-18');
  });

  it('a run of a device that can wait is not someone home', async () => {
    const w = world();
    w.set(awayDo(EMPTY_AWAY, { do: 'on' }, NOW - 3 * H, AMS).settings);
    w.begin(NOW - 60_000);
    w.texts.length = 0; // the message that it went on
    for (let m = 0; m <= 90; m += 5) {
      const t = NOW + m * 60_000;
      w.begin(t);
      w.plan(t);
      await send(w, t, { houseNowW: 2200, runBusy: true });
    }
    expect(w.texts).toEqual([]);
    expect(w.meta.has('notifySent')).toBe(false);
  });
});

describe('the answer for the page (GET and POST /away)', () => {
  it('before a plan run: the setting only', () => {
    const run = new AwayRun(() => undefined);
    const d = run.details({
      raw: undefined,
      nowMs: NOW,
      zone: AMS,
      lang: 'nl',
    });
    expect(d).toEqual({
      ready: false,
      on: false,
      period: null,
      planned: [],
      past: [],
      load: null,
      normalKwhDay: null,
      plugs: [],
      manualW: null,
      measured: null,
      hints: [],
      zone: AMS,
      nowLocal: { date: '2026-12-18', time: '18:07' },
    });
  });

  it('on with a period planned, the plugs to tick, and a day that looked empty', () => {
    const w = world();
    const views = [
      plug('boiler', 'Boiler'),
      plug('wash', 'Was', { role: 'shift' }),
    ];
    w.begin(NOW);
    w.plan(NOW, { views, days: [day('2026-12-17', () => 190)] });
    let set = awayDo(
      EMPTY_AWAY,
      { do: 'on', until: { date: '2026-12-20', time: '20:00' } },
      NOW,
      AMS
    ).settings;
    set = awayDo(
      set,
      {
        do: 'period',
        from: { date: '2026-12-24', time: '10:00' },
        until: { date: '2026-12-27', time: '20:00' },
      },
      NOW,
      AMS
    ).settings;
    set = awayDo(
      set,
      { do: 'day', date: '2026-12-10', away: true },
      NOW,
      AMS
    ).settings;
    set = awayDo(set, { do: 'options', keepOn: ['boiler'] }, NOW, AMS).settings;
    // The answer follows the setting at once, before the next plan run.
    const d = w.run.details({
      raw: set,
      nowMs: NOW + 1000,
      zone: AMS,
      lang: 'en',
    });
    expect(d).toMatchObject({
      ready: true,
      on: true,
      period: {
        fromMs: T0,
        untilMs: Date.parse('2026-12-20T19:00:00Z'),
        from: { date: '2026-12-18', time: '18:00' },
        until: { date: '2026-12-20', time: '20:00' },
        fromText: 'Fri 18-12 18:00',
        untilText: 'Sun 20-12 20:00',
        src: 'page',
      },
      planned: [
        {
          fromMs: Date.parse('2026-12-24T09:00:00Z'),
          from: { date: '2026-12-24', time: '10:00' },
          until: { date: '2026-12-27', time: '20:00' },
          fromText: 'Thu 24-12 10:00',
          untilText: 'Sun 27-12 20:00',
        },
      ],
      past: [{ from: { date: '2026-12-10', time: '00:00' }, src: 'day' }],
      normalKwhDay: 11,
      plugs: [{ id: 'boiler', name: 'Boiler', extraW: 120, kept: true }],
      manualW: null,
      measured: null,
      hints: [{ date: '2026-12-17', dayText: 'Thu 17-12', meanW: 190 }],
      zone: AMS,
    });
    expect(d.load).toMatchObject({
      meanW: 297,
      source: 'estimate',
      baseW: 177,
      parts: [{ id: 'boiler', name: 'Boiler', w: 120 }],
    });
    expect(d.error).toBeUndefined();
  });

  it('what an ordinary day uses', () => {
    expect(normalKwhDay(profile)).toBe(11);
    expect(
      normalKwhDay({
        werkdag: Array(96).fill(null),
        weekend: Array(96).fill(null),
      })
    ).toBeNull();
    expect(
      normalKwhDay({
        werkdag: Array(96).fill(400),
        weekend: Array(96).fill(null),
      })
    ).toBe(9.6);
  });
});

describe('review (safety-3): flows that switch Not at home on and off in a loop', () => {
  /**
   * The app as `app.ts` wires it: a flow card changes the setting through
   * `awayDo` unless the limit refuses; the change starts a plan run, whose
   * begin fires the trigger; the user's two flows answer each trigger with
   * the opposite card.
   */
  function house(limit: AwayFlowLimit | null) {
    let settings: AwaySettings = EMPTY_AWAY;
    const meta = new Map<string, string>();
    const store = {
      getMeta: (k: string) => meta.get(k) ?? null,
      setMeta: (k: string, v: string) => void meta.set(k, v),
    };
    const run = new AwayRun(() => undefined);
    const fired: boolean[] = [];
    const texts: string[] = [];
    const refused: string[] = [];
    let now = NOW;
    const card = (on: boolean, by: 'page' | 'flow'): void => {
      const r = awayDo(settings, { do: on ? 'on' : 'off' }, now, AMS, by);
      if (r.error !== null || r.settings === settings) return;
      if (
        by === 'flow' &&
        limit !== null &&
        !limit.allows(settings, r.settings, now)
      ) {
        refused.push(flowLimitText('nl'));
        return;
      }
      run.noteBy(by, now);
      settings = r.settings;
    };
    /** One plan run, a few seconds later; true when a trigger fired. */
    const planRun = (): boolean => {
      now += 3000;
      const before = fired.length;
      run.begin({
        raw: settings,
        nowMs: now,
        zone: AMS,
        lang: 'nl',
        store,
        changed: c => {
          fired.push(c.on);
          card(!c.on, 'flow'); // the user's flow: the opposite card
        },
        message: t => texts.push(t),
      });
      return fired.length > before;
    };
    return {
      card,
      planRun,
      fired,
      texts,
      refused,
    };
  }

  it('without the limit the two flows never stop (the test bites)', () => {
    const h = house(null);
    h.planRun();
    h.card(true, 'page');
    let runs = 0;
    while (h.planRun() && runs < 200) runs++;
    expect(runs).toBe(200);
  });

  it('with it the loop ends after a few changes, with a clear error on the card', () => {
    const h = house(new AwayFlowLimit());
    h.planRun();
    h.card(true, 'page');
    let runs = 0;
    while (h.planRun() && runs < 200) runs++;
    // The page's own change, then what the flows were allowed.
    expect(h.fired).toHaveLength(1 + FLOW_CHANGES_MAX);
    expect(h.texts).toHaveLength(FLOW_CHANGES_MAX);
    expect(h.refused).toHaveLength(1);
    expect(h.refused[0]).toMatch(/twee flows elkaar aan- en uitzetten/);
    expect(flowLimitText('en')).toMatch(/two flows that switch each other/);
    // Quiet from here: no change, so no trigger and no message.
    for (let i = 0; i < 20; i++) expect(h.planRun()).toBe(false);
    expect(h.fired).toHaveLength(1 + FLOW_CHANGES_MAX);
  });

  it('leaving and coming home a few times is not a loop; after the time it counts anew', () => {
    const limit = new AwayFlowLimit();
    const on: AwaySettings = awayDo(
      EMPTY_AWAY,
      { do: 'on' },
      NOW,
      AMS,
      'flow'
    ).settings;
    for (let i = 0; i < FLOW_CHANGES_MAX; i++) {
      const [a, b] = i % 2 === 0 ? [EMPTY_AWAY, on] : [on, EMPTY_AWAY];
      expect(limit.allows(a, b, NOW + i * 60_000)).toBe(true);
    }
    expect(limit.allows(EMPTY_AWAY, on, NOW + 5 * 60_000)).toBe(false);
    // A refused card is not counted: the oldest change runs out as usual.
    expect(limit.allows(EMPTY_AWAY, on, NOW + FLOW_CHANGES_MS)).toBe(true);
    expect(limit.allows(on, EMPTY_AWAY, NOW + FLOW_CHANGES_MS + 1)).toBe(false);
  });

  it('a later end time (on stays on) is never refused and never counted', () => {
    const limit = new AwayFlowLimit();
    const until = (h: number): AwaySettings =>
      awayDo(EMPTY_AWAY, { do: 'on', untilMs: NOW + h * H }, NOW, AMS, 'flow')
        .settings;
    for (let i = 1; i <= 50; i++) {
      expect(limit.allows(until(i), until(i + 1), NOW + i * 1000)).toBe(true);
    }
    expect(limit.allows(until(1), EMPTY_AWAY, NOW + 60_000)).toBe(true);
  });

  it('the app asks the limit for every change by a flow card, and throws its sentence', () => {
    const app = readFileSync(path.join(__dirname, '../../app.ts'), 'utf8');
    expect(app).toMatch(
      /by === 'flow' && !this\.awayFlows\.allows\(before, r\.settings, now\)\) \{\s+throw new Error\(flowLimitText\(/
    );
    // Before the setting is written and the plan run is asked for.
    expect(app.indexOf('this.awayFlows.allows(')).toBeLessThan(
      app.indexOf('this.homey.settings.set(AWAY_KEY, r.settings)')
    );
  });
});
