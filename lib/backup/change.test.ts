import { describe, expect, it } from 'vitest';
import {
  A,
  BACK,
  HOUR,
  MIN,
  MINE,
  NOW,
  OLDER,
  ready,
  ROWS,
  StartWorld,
  WORK,
  type Lost,
} from '../../test/backup/change-world';
import {
  fileOf,
  noteOf,
  READY_MS,
  trialStep,
  withSaid,
  type Note,
} from './change';
import type { Kept, Ready, TrialSeen } from './inside';

/**
 * 0.7.2 [S]: the change at the start of the app. After whatever happened there
 * are two outcomes: everything as it was, or everything new, with every minute
 * of both. Never half, never Live, never a start that does not end.
 */

/** In words: what is there now, and is it whole? */
function judge(w: StartWorld): string {
  const name = w.name();
  if (!w.files().includes(fileOf(name))) return 'NO DATABASE';
  const wrong: string[] = [];
  if (w.get('emsMode') === 'live') wrong.push('LIVE');
  if (w.files().includes(WORK)) wrong.push('A FILE LEFT');
  for (const k of ['liveDue', 'groupRestore']) {
    if ((w.meta(name, k) ?? '') !== '') wrong.push(`OWES ${k}`);
  }
  const set = w.mine();
  const is = (want: Kept): boolean =>
    Object.keys({ ...set, ...want }).every(
      k => JSON.stringify(set[k]) === JSON.stringify(want[k])
    );
  const rows = w.db().minutes.size;
  const old = name === A;
  if (rows !== (old ? ROWS.now : ROWS.now + ROWS.old)) {
    wrong.push(`${rows} MINUTES`);
  }
  if (!old && w.get('liveByPage') !== true) wrong.push('A FLOW MAY');
  const whole = is(old ? MINE : BACK);
  return [whole ? (old ? 'old' : 'new') : 'OTHER SETTINGS', ...wrong].join(' ');
}

/** Changed over, and the ten minutes went well (as `side.ts` writes it). */
async function done(w: StartWorld): Promise<string> {
  expect(await w.start()).toBe('changed');
  const b = w.name();
  const n = w.note(b);
  w.write(b, { ...n, use: { ...n.use!, step: 'done', settled: true } });
  w.write(A, { ...w.note(A), wait: null, prev: null });
  return b;
}
const ask = (w: StartWorld): void =>
  w.write(w.name(), {
    ...w.note(),
    wait: { k: 'undo', step: 'ready', untilMs: w.now + READY_MS },
  });
const OLDER_KEPT = {
  prev: { name: OLDER, kind: 'before', atMs: 1, span: null },
} as const;

describe('the change', () => {
  it('everything new, the old set kept, and on trial', async () => {
    const w = new StartWorld().stand();
    expect(await w.start()).toBe('changed');
    expect(judge(w)).toBe('new');
    const n = w.note();
    expect(n.wait).toBeNull();
    expect(n.said).toBeNull();
    expect(n.prev).toEqual({ name: A, kind: 'before', atMs: NOW, span: null });
    expect(n.use).toMatchObject({
      step: 'trial',
      from: A,
      choice: 'backup',
      live: true,
      intervene: false,
      starts: 0,
      startedMs: NOW,
      sinceMs: NOW,
      settled: false,
      drop: null,
      facts: { span: ready().span, sum: ready().sum, file: null, hole: null },
      ends: { runs: { wash: NOW + 6 * HOUR } },
    });
    // The settings of now are kept with their own database.
    expect(w.note(A).was).toEqual(MINE);
    // The label of the file is no part of a database that is in use.
    expect(w.meta(w.name(), 'backup')).toBe('');
    expect(w.name()).toMatch(/^ems-[0-9a-f]{32}$/);
    expect(w.files()).toEqual([fileOf(A), fileOf(w.name())].sort());
    expect(w.db(A).minutes.size).toBe(ROWS.now);
  });

  it('noted, merged, noted, on the disk, named, the settings, the name last', async () => {
    const w = new StartWorld().stand();
    await w.start();
    expect(w.steps).toEqual([
      'A.restore',
      'merge',
      'work.backup',
      'work.liveDue',
      'work.groupRestore',
      'work.restore',
      'flush',
      'rename',
      'flush names',
      'set emsTone',
      'set weekStart',
      'set roles',
      'set emsMode',
      'set liveByPage',
      'unset emsAway',
      'unset recSelection',
      'unset emsGroup',
      'unset emsNoOther',
      'unset emsTonight',
      'unset emsPlanned',
      'set liveByPage',
      'set dbName',
      'other.restore',
    ]);
  });

  it('the settings of now can stay: then only Live by hand is new', async () => {
    const w = new StartWorld().stand({ choice: 'now' });
    expect(await w.start()).toBe('changed');
    expect(w.mine()).toEqual(MINE);
    expect(w.get('liveByPage')).toBe(true);
    expect(w.db().minutes.size).toBe(ROWS.now + ROWS.old);
  });

  it('the days count otherwise than in the file: that is said', async () => {
    const w = new StartWorld().stand();
    w.sum = { days: 28, kwh: 9.5, eur: 3.21 };
    await w.start();
    expect(w.note().use?.facts).toMatchObject({
      sum: { kwh: 9.5 },
      file: { kwh: 12.5 },
    });
  });

  it('[S] the fuse box is not just as in the back-up: that is noted, to be told', async () => {
    const noted = async (
      back: Kept,
      set: Kept,
      choice: 'backup' | 'now' = 'backup'
    ): Promise<unknown> => {
      const w = new StartWorld().stand({ back, choice });
      const core = w.core();
      w.core = () => ({
        ...core,
        settingsAfter: () => ({
          set,
          unset: [],
          unrecorded: [],
          planned: null,
        }),
      });
      await w.start();
      return w.note().use?.fuse;
    };
    const group = (plugs: string[], intervene: boolean): Kept => ({
      emsGroup: { shared: true, plugs, intervene },
      emsMains: '1x35',
    });
    expect(await noted(group(['a'], true), group(['a'], false))).toBe(false);
    expect(await noted({}, {})).toBe(false);
    expect(await noted(group(['a'], true), group(['a', 'b'], false))).toBe(
      true
    );
    const smaller = { ...group(['a'], false), emsMains: '1x25' };
    expect(await noted(group(['a'], false), smaller)).toBe(true);
    // Those of now stay: nothing of the back-up came in.
    expect(await noted(group(['a'], true), {}, 'now')).toBe(false);
  });

  it('[S] whatever is in the file, never Live', async () => {
    const w = new StartWorld().stand();
    const core = w.core();
    w.core = () => ({
      ...core,
      settingsAfter: i => ({
        set: { ...i.back, emsMode: 'live' },
        unset: [],
        unrecorded: [],
        planned: null,
      }),
    });
    expect(await w.start()).toBe('changed');
    expect(w.get('emsMode')).toBe('shadow');
    expect(w.get('liveByPage')).toBe(true);
  });

  it('a setting is refused: as it was', async () => {
    const w = new StartWorld().stand();
    let no = true;
    w.refuses = key => {
      if (key !== 'weekStart' || !no) return;
      no = false;
      throw new Error('refused');
    };
    expect(await w.start()).toBe('failed');
    expect(judge(w)).toBe('old');
  });

  it('a database that came out of a change itself stays so when it fails', async () => {
    const w = new StartWorld().stand();
    await done(w);
    const b = w.name();
    const n = w.note(b);
    const use = { ...n.use!, step: 'trial' as const, starts: 2 };
    const wait = { ...ready(), k: 'take' as const, step: 'ready' as const };
    w.write(b, { ...n, use, wait: { ...wait, untilMs: NOW + READY_MS } });
    w.now += MIN;
    expect(await w.start()).toBe('failed'); // its file is not there
    expect(w.name()).toBe(b);
    expect(w.note(b).use).toMatchObject({
      step: 'trial',
      from: A,
      starts: 0,
      sinceMs: w.now,
      startedMs: w.now,
    });
    expect(w.note(b).prev?.name).toBe(A);
  });

  it('the quarter of the back-up is not over: as it was', async () => {
    const w = new StartWorld().stand();
    const core = w.core();
    w.core = () => ({
      ...core,
      merge: async () => ({ did: 'wait', tillS: 1 }),
    });
    expect(await w.start()).toBe('failed');
    expect(judge(w)).toBe('old');
  });

  it('what the core gets, word for word', async () => {
    const more: Partial<Ready> = {
      repaired: ['new-p1'],
      rawDays: 120,
      battery: 'n-bat',
      own: [{ id: 'o', kind: 'pv', name: 'Panels', codes: ['x'] }],
      ids: [['o', 'n']],
    };
    const w = new StartWorld().stand(more);
    w.now = NOW + 7 * MIN;
    const core = w.core();
    const asked: unknown[] = [];
    w.core = () => ({
      ...core,
      merge: async (work, now, o) => {
        const { breathe, ...rest } = o;
        // At the start nothing rests: the app waits for it.
        asked.push([work, now, rest, await breathe()]);
        return core.merge(work, now, o);
      },
      settingsAfter: i => {
        asked.push(i);
        return core.settingsAfter(i);
      },
    });
    await w.start();
    const r = ready(more);
    expect(asked).toEqual([
      [
        `/userdata/${WORK}`,
        `/userdata/${fileOf(A)}`,
        {
          zone: 'Europe/Amsterdam',
          nowS: w.now / 1000,
          sinceS: r.sinceS,
          first: r.first,
          repaired: ['new-p1'],
          rawDays: 120,
          battery: 'n-bat',
          settings: 'backup',
          safe: true,
        },
        undefined,
      ],
      {
        choice: 'backup',
        back: BACK,
        now: MINE,
        madeMs: r.madeMs,
        joinMs: r.first.joinS! * 1000,
        nowMs: w.now,
        zone: 'Europe/Amsterdam',
      },
    ]);
    expect(w.note().use).toMatchObject({
      own: more.own,
      ids: more.ids,
      atMs: w.now,
      off: [],
    });
    // Nothing of now came in with the first part: from the last part on.
    const x = new StartWorld().stand({ first: { ...r.first, joinS: null } });
    let joinMs = 0;
    const its = x.core();
    x.core = () => ({
      ...its,
      settingsAfter: i => {
        joinMs = i.joinMs;
        return its.settingsAfter(i);
      },
    });
    await x.start();
    expect(joinMs).toBe(r.sinceS * 1000);
  });

  it('a new installation, and one without a note: nothing at all', async () => {
    const w = new StartWorld();
    expect(await w.start()).toBe('nothing');
    w.live.delete('dbName');
    expect(await w.start()).toBe('nothing');
    w.set('dbName', '../else');
    expect(await w.start()).toBe('nothing');
    expect(w.steps).toEqual([]);
    // Homey lost all settings: a new installation as well, as it always was.
    const x = new StartWorld().older({ was: MINE });
    x.live.clear();
    expect(await x.start()).toBe('nothing');
    expect(x.get('dbName')).toBeNull();
  });

  it('the database of an attempt that failed goes with the next result', () => {
    const none = noteOf(null);
    const said = (failed?: string) => ({
      did: 'failed' as const,
      of: 'take' as const,
      atMs: 1,
      ...(failed === undefined ? {} : { failed }),
    });
    const one = { ...none, said: said('x'), rid: ['y'] };
    expect(withSaid(one, null)).toEqual({ ...none, rid: ['y', 'x'] });
    expect(withSaid({ ...none, said: said('x') }, said('z')).rid).toEqual([
      'x',
    ]);
    // Told again of the same one: it is still to be looked at.
    expect(
      withSaid({ ...none, said: said('x') }, said('x')).rid
    ).toBeUndefined();
    expect(withSaid({ ...none, said: said() }, null).rid).toBeUndefined();
    expect(withSaid({ ...none, said: said() }, said('z')).rid).toBeUndefined();
    expect(withSaid(none, null)).toEqual(none);
  });

  it('a note that is no note is none', () => {
    const none = { wait: null, use: null, prev: null, was: null, said: null };
    for (const raw of [null, '', 'null', '{', '3']) {
      expect(noteOf(raw)).toEqual(none);
    }
    expect(noteOf('{"was":{"a":1}}')).toEqual({ ...none, was: { a: 1 } });
  });
});

describe('stopped at every step; the power gone, and Homey had kept none or half', () => {
  /** Each step of one start: stopped there, and then started as usual. */
  async function each(
    make: () => StartWorld | Promise<StartWorld>,
    want: (w: StartWorld) => string | Promise<string>
  ): Promise<{ n: number; out: Record<string, number> }> {
    const whole = await make();
    await whole.start();
    const n = whole.steps.length;
    const out: Record<string, number> = {};
    for (const lost of ['all', 'none', 'half'] satisfies Lost[]) {
      for (let at = 1; at <= n; at++) {
        const w = await make();
        w.killAt = at;
        expect(await w.start(lost)).toBeNull();
        await w.start();
        const got = await want(w);
        out[got] = (out[got] ?? 0) + 1;
        if (got !== got.toLowerCase()) {
          throw new Error(
            `${got}: ${lost}, step ${at} (${whole.steps[at - 1]})`
          );
        }
      }
    }
    return { n: 3 * n, out };
  }
  const onTrial = async (): Promise<StartWorld> => {
    const w = new StartWorld().stand();
    await w.start();
    return w;
  };

  it('the change itself: everything new, and on trial', async () => {
    const r = await each(
      () => new StartWorld().stand(),
      w => `${judge(w)} ${w.note().use?.step}`
    );
    expect(r.n).toBe(69);
    expect(r.out).toEqual({ 'new trial': r.n });
  });

  it('it cannot work: everything as it was', async () => {
    const r = await each(() => {
      const w = new StartWorld().stand();
      w.merge = () => {
        throw new Error('malformed');
      };
      return w;
    }, judge);
    expect(r.n).toBeGreaterThan(30);
    expect(r.out).toEqual({ old: r.n });
  });

  it('the name of the database is refused: one or the other, whole', async () => {
    const r = await each(
      () => {
        const w = new StartWorld().stand();
        let no = true;
        w.refuses = key => {
          if (key !== 'dbName' || !no) return;
          no = false;
          throw new Error('refused');
        };
        return w;
      },
      w => `${judge(w)}, ${w.files().length} files`
    );
    // Stopped before it was refused, the next start is refused; else it works.
    expect(Object.keys(r.out).sort()).toEqual(['new, 2 files', 'old, 1 files']);
  });

  it('back to the other set after the trial: everything as it was', async () => {
    const r = await each(async () => {
      const w = new StartWorld().stand();
      await done(w);
      ask(w);
      return w;
    }, judge);
    expect(r.out).toEqual({ old: r.n });
  });

  it('back, and then forward again: nothing of either is mixed up', async () => {
    const r = await each(
      async () => {
        const w = await onTrial();
        ask(w);
        return w;
      },
      async w => {
        ask(w);
        await w.start();
        return judge(w);
      }
    );
    expect(r.out).toEqual({ new: r.n });
  });

  it('back to the other set in the trial', async () => {
    const r = await each(async () => {
      const w = await onTrial();
      ask(w);
      return w;
    }, judge);
    expect(r.out).toEqual({ old: r.n });
  });

  it('and forward again: everything new', async () => {
    const r = await each(async () => {
      const w = await onTrial();
      ask(w);
      expect(await w.start()).toBe('undone');
      ask(w);
      return w;
    }, judge);
    expect(r.out).toEqual({ new: r.n });
  });

  it('back by itself, at the fourth start: everything as it was', async () => {
    const r = await each(async () => {
      const w = await onTrial();
      for (let i = 0; i < 3; i++) expect(await w.start()).toBe('trial');
      return w;
    }, judge);
    expect(r.out).toEqual({ old: r.n });
  });

  it('an ordinary start in the trial', async () => {
    const r = await each(onTrial, judge);
    expect(r.out).toEqual({ new: r.n });
  });

  it('the older set is never left for nobody: the app throws it away', async () => {
    const r = await each(
      async () => {
        const w = new StartWorld().older().stand({}, OLDER_KEPT);
        await w.start();
        ask(w);
        return w;
      },
      w => `${judge(w)}, ${w.note().rid?.includes(OLDER) ? 'known' : 'LOST'}`
    );
    expect(r.out).toEqual({ 'old, known': r.n });
  });

  it('stopped twice, at any two steps: still one of the two, whole', async () => {
    const out: Record<string, number> = {};
    for (let i = 1; i <= 23; i++) {
      for (let k = 1; k <= 23; k++) {
        const w = new StartWorld().stand();
        w.killAt = i;
        await w.start('none');
        w.killAt = k;
        await w.start('half');
        for (let more = 0; more < 2; more++) await w.start();
        const got = judge(w);
        out[got] = (out[got] ?? 0) + 1;
        if (got !== got.toLowerCase()) throw new Error(`${got}: ${i}, ${k}`);
      }
    }
    expect(Object.keys(out).sort()).toEqual(['new', 'old']);
  });
});

describe('it always ends', () => {
  it('stopped in the last part again and again: the third start goes back', async () => {
    const w = new StartWorld().stand();
    const line: Array<string | null> = [];
    for (let i = 0; i < 4; i++) {
      if (i < 2) w.killAt = 3; // merged, and not written down yet
      line.push(await w.start());
    }
    expect(line).toEqual([null, null, 'failed', 'nothing']);
    expect(judge(w)).toBe('old');
    expect(w.merges).toBe(2);
    expect(w.note().said).toMatchObject({ did: 'failed', why: 'tries' });
    expect(w.files()).toEqual([fileOf(A)]);
  });

  it('falls over in the trial: the fourth start goes back', async () => {
    const w = new StartWorld().stand();
    const line = [];
    for (let i = 0; i < 6; i++) {
      line.push(await w.start());
      w.now += MIN;
    }
    expect(line).toEqual([
      'changed',
      'trial',
      'trial',
      'trial',
      'failed',
      'nothing',
    ]);
    expect(judge(w)).toBe('old');
    const { said, prev } = w.note();
    expect(said).toMatchObject({ did: 'failed', of: 'take', why: 'starts' });
    // The database that did not do is kept until this was read.
    expect(w.files()).toContain(fileOf(said!.failed!));
    expect(prev).toBeNull();
  });

  it('five starts over two days stay with the back-up', async () => {
    const w = new StartWorld().stand();
    const line = [];
    for (let i = 0; i < 6; i++) {
      line.push(await w.start());
      w.now += 9 * HOUR;
    }
    expect(line).toEqual(['changed', ...Array<string>(5).fill('trial')]);
    expect(judge(w)).toBe('new');
  });

  it('after a day to the minute only the user decides', async () => {
    for (const [ms, did] of [
      [24 * HOUR - 1, 'failed'],
      [24 * HOUR, 'trial'],
    ] as const) {
      const w = new StartWorld().stand();
      await w.start();
      for (let i = 0; i < 3; i++) await w.start();
      w.now = NOW + ms;
      expect(await w.start()).toBe(did);
      if (did === 'trial') {
        expect(w.note().use).toMatchObject({
          starts: 4,
          sinceMs: NOW,
          startedMs: w.now,
        });
      }
    }
  });

  it('nothing to go back to: it stays', async () => {
    const w = new StartWorld().stand();
    await w.start();
    w.names.delete(fileOf(A));
    for (let i = 0; i < 5; i++) expect(await w.start()).toBe('trial');
    expect(judge(w)).toBe('new');
  });
});

describe('when it may not, or need not', () => {
  it('too late: nothing has changed, and the file is gone', async () => {
    const w = new StartWorld().stand();
    w.now = NOW + READY_MS + 1;
    expect(await w.start()).toBe('expired');
    expect(judge(w)).toBe('old');
    expect(w.get('liveByPage')).toBeNull();
    expect(w.note()).toMatchObject({
      wait: null,
      said: { did: 'expired', of: 'take', atMs: w.now },
    });
    const x = new StartWorld().stand();
    x.now = NOW + READY_MS;
    expect(await x.start()).toBe('changed');
    // Once begun it is finished, whatever the clock says.
    const y = new StartWorld().stand();
    y.killAt = 12;
    await y.start();
    y.now = NOW + 9 * HOUR;
    expect(await y.start()).toBe('changed');
    expect(judge(y)).toBe('new');
  });

  it('[S] Live was chosen meanwhile: refused, and Live stays on', async () => {
    const w = new StartWorld().stand();
    w.set('emsMode', 'live');
    expect(await w.start()).toBe('refused');
    expect(w.name()).toBe(A);
    expect(w.get('emsMode')).toBe('live');
    expect(w.mine()).toEqual(MINE);
    expect(w.get('liveByPage')).toBeNull();
    expect(w.note()).toMatchObject({ wait: null, said: { did: 'refused' } });
    expect(w.note()).not.toHaveProperty('rid');
    expect(w.files()).toEqual([fileOf(A)]);
  });

  it.each(['liveDue', 'groupRestore'])(
    '[S] the battery still has to be given back (%s): refused',
    async key => {
      const w = new StartWorld().stand();
      w.db(A).meta.set(key, 'homey/-1500');
      expect(await w.start()).toBe('refused');
      expect(w.name()).toBe(A);
      expect(w.meta(A, key)).toBe('homey/-1500');
    }
  );

  it('[S] asked again at the second try: the app can have run in between', async () => {
    // Before the new database was there, after it, and with half of the
    // settings changed: those come back, and Live stays on.
    for (const killAt of [3, 10, 13, 16, 19]) {
      const w = new StartWorld().older().stand({}, OLDER_KEPT);
      w.killAt = killAt;
      await w.start();
      w.set('emsMode', 'live');
      expect(await w.start()).toBe('refused');
      expect(w.note().prev).toEqual(OLDER_KEPT.prev);
      expect(w.name()).toBe(A);
      expect(w.get('emsMode')).toBe('live');
      expect(w.mine()).toEqual(MINE);
      // The running app throws away what the change had made.
      const { rid } = w.note();
      expect(rid).toHaveLength(1);
      expect([A, OLDER, rid![0]!].map(fileOf)).toEqual(
        expect.arrayContaining(w.files())
      );
    }
  });

  it('… what the user chose in between stays', async () => {
    const w = new StartWorld().stand();
    w.killAt = 13;
    await w.start();
    w.set('emsMode', 'live');
    w.set('weekStart', 'sat');
    expect(await w.start()).toBe('refused');
    expect(w.mine()).toEqual({ ...MINE, weekStart: 'sat' });
  });

  it('the clock of Homey is not right yet: the next start does it', async () => {
    const w = new StartWorld().stand();
    w.now = NOW - 9 * 365 * 24 * HOUR;
    expect(await w.start()).toBe('later');
    expect(w.steps).toEqual([]);
    expect(w.files()).toHaveLength(2);
    w.now = NOW - 5 * MIN - 1;
    expect(await w.start()).toBe('later');
    // A few minutes back is no wrong clock.
    w.now = NOW - 5 * MIN;
    expect(await w.start()).toBe('changed');
  });

  it('the file is gone: as it was, and it says so', async () => {
    const w = new StartWorld().stand();
    w.names.delete(WORK);
    expect(await w.start()).toBe('failed');
    expect(judge(w)).toBe('old');
    expect(w.merges).toBe(0);
  });

  it('a name that is no work file is never opened', async () => {
    const w = new StartWorld().stand({ work: 'stranger.sqlite' });
    w.names.set('stranger.sqlite', w.names.get(WORK)!);
    expect(await w.start()).toBe('failed');
    expect(w.merges).toBe(0);
  });

  it('the new database has not one value in it: as it was', async () => {
    const w = new StartWorld().stand();
    w.merge = work => void (work.signals = 0);
    expect(await w.start()).toBe('failed');
    expect(judge(w)).toBe('old');
    expect(w.files()).toEqual([fileOf(A)]);
  });

  it('a file of somebody else is left alone, ours go', async () => {
    const w = new StartWorld();
    w.names.set(`hbm-${'d'.repeat(32)}.part`, w.db());
    w.names.set('hbm-notes.txt', w.db());
    expect(await w.start()).toBe('nothing');
    expect(w.files()).toEqual([fileOf(A), 'hbm-notes.txt'].sort());
  });
});

it('what goes wrong is in the log, also what need not hold up anything', async () => {
  const w = new StartWorld().stand();
  w.merge = () => {
    throw new Error('malformed');
  };
  const { names } = w;
  const gone = names.delete.bind(names);
  names.delete = () => {
    throw new Error('EBUSY');
  };
  w.full = n => n > 5; // the note at the end
  expect(await w.start()).toBe('failed');
  names.delete = gone;
  expect(w.errors).toEqual([
    'The change did not work: malformed',
    'Temporary files stay: EBUSY',
    'The way back is not noted: SQLite 13',
  ]);
});

describe('the disk is full', () => {
  it('at the first note: nothing has changed, and its place is given back', async () => {
    const w = new StartWorld().stand();
    w.full = () => true;
    expect(await w.start()).toBe('no_room');
    expect(judge(w)).toBe('old');
    expect(w.get('liveByPage')).toBeNull();
    expect(w.errors[0]).toContain('not begun (full)');
    // With the file away there is room for the outcome.
    const x = new StartWorld().stand();
    x.full = n => n === 1;
    expect(await x.start()).toBe('no_room');
    expect(x.note()).toMatchObject({
      wait: null,
      said: { did: 'no_room', of: 'take' },
    });
  });

  it('from any step on, and it stays full: the app runs on its own data', async () => {
    const whole = new StartWorld().stand();
    await whole.start();
    const said: Record<string, number> = {};
    for (let at = 1; at <= whole.steps.length; at++) {
      const w = new StartWorld().stand();
      w.full = n => n >= at;
      const did = String(await w.start());
      said[did] = (said[did] ?? 0) + 1;
      // What it runs on meanwhile is there, and it is whole.
      expect(judge(w)).toBe('old');
      // Room again: the next start ends it.
      w.full = () => false;
      await w.start();
      expect(judge(w)).toBe('old');
      expect(w.note().wait).toBeNull();
    }
    expect(said).toEqual({ no_room: 1, failed: 22 });
  });

  it('when it had begun already: the next start goes on with it', async () => {
    const w = new StartWorld().stand();
    w.killAt = 12; // half of the settings are in
    await w.start();
    w.full = () => true;
    expect(await w.start()).toBe('later');
    expect(w.files()).toHaveLength(2);
    w.full = () => false;
    expect(await w.start()).toBe('changed');
    expect(judge(w)).toBe('new');
  });

  it('on the way to the other set: nothing has changed', async () => {
    const whole = new StartWorld().stand();
    await done(whole);
    ask(whole);
    await whole.start();
    for (let at = 1; at <= whole.steps.length; at++) {
      const w = new StartWorld().stand();
      const b = await done(w);
      ask(w);
      w.full = n => n === at;
      const did = await w.start();
      expect(judge(w)).toBe(did === 'undone' ? 'old' : 'new');
      if (did === 'undone') continue;
      expect(did).toBe('no_room');
      expect(w.note(b)).toMatchObject({
        wait: null,
        said: { did: 'no_room', of: 'undo' },
      });
    }
  });

  it('SQLite cannot even make its own files: that is a full disk too', async () => {
    const w = new StartWorld().stand();
    const wrong = (): never => {
      throw Object.assign(new Error('x'), { errcode: 14 });
    };
    w.freeBytes = 1000;
    w.full = wrong;
    expect(await w.start()).toBe('no_room');
    // With room enough it is something else: the next start looks again, and
    // the file stays.
    const x = new StartWorld().stand();
    x.freeBytes = 1e9;
    x.full = wrong;
    expect(await x.start()).toBe('later');
    expect(x.files()).toHaveLength(2);
    x.full = () => false;
    expect(await x.start()).toBe('changed');
  });
});

describe('a name or a database that is lost', () => {
  it('its name was not on the disk yet: once more from the other one', async () => {
    const w = new StartWorld().stand();
    await w.start();
    const b = fileOf(w.name());
    w.names.set(WORK, w.names.get(b)!);
    w.names.delete(b);
    expect(await w.start()).toBe('changed');
    expect(judge(w)).toBe('new');
    expect(w.merges).toBe(2);
  });

  it('the new database is damaged: back to how it was, and it is kept', async () => {
    const w = new StartWorld().stand();
    await w.start();
    const b = w.name();
    w.db().wrong = 26;
    expect(await w.start()).toBe('failed');
    expect(judge(w)).toBe('old');
    expect(w.note().said).toMatchObject({ why: 'broken', failed: b });
    expect(w.files()).toContain(fileOf(b));
    // Kept until the user read of it: it is not on the list to throw away.
    expect(w.note()).not.toHaveProperty('rid');
    // And the settings still say the damaged one: straight to the right one.
    w.set('dbName', b);
    w.set('emsTone', 'fun');
    expect(await w.start()).toBe('nothing');
    expect(judge(w)).toBe('old');
    // Also when that was read and thrown away.
    w.write(A, { ...w.note(A), said: null });
    w.names.delete(fileOf(b));
    w.set('dbName', b);
    expect(await w.start()).toBe('nothing');
    expect(judge(w)).toBe('old');
  });

  it('the settings say a database that was thrown away: to the right one', async () => {
    const w = new StartWorld().stand();
    let no = true;
    w.refuses = key => {
      if (key !== 'dbName' || !no) return;
      no = false;
      throw new Error('refused');
    };
    expect(await w.start()).toBe('failed');
    // The power goes: Homey kept what it was told just before.
    const { from } = w.note(A).back!;
    expect(w.files()).toEqual([fileOf(A)]);
    w.set('dbName', from);
    w.set('emsTone', 'fun');
    expect(await w.start()).toBe('nothing');
    expect(judge(w)).toBe('old');
  });

  it('it was thrown away, and comes back with the power: it is known', async () => {
    const w = new StartWorld().older().stand();
    const said = { did: 'failed', of: 'take', atMs: 1 } as const;
    w.write(A, { ...w.note(A), said: { ...said, failed: OLDER } });
    let no = true;
    w.refuses = key => {
      if (key !== 'dbName' || !no) return;
      no = false;
      throw new Error('refused');
    };
    expect(await w.start()).toBe('failed');
    expect(w.files()).toHaveLength(2);
    w.powerGone();
    expect(w.files()).toHaveLength(3);
    expect(await w.start()).toBe('nothing');
    const { rid } = w.note();
    expect([A, ...rid!].map(fileOf).sort()).toEqual(w.files());
  });

  it('of nobody: as it always was, the app sees to it', async () => {
    const w = new StartWorld().older();
    const other = `ems-${'9'.repeat(32)}`;
    w.set('dbName', other);
    expect(await w.start()).toBe('nothing');
    // Of our own only: a file of somebody else is not even looked at.
    w.names.set('somebody.sqlite', { ...w.db(A), wrong: 26 });
    expect(await w.start()).toBe('nothing');
    expect(w.errors).toEqual([]);
    w.names.delete('somebody.sqlite');
    // One that was changing over to another name has nothing to do with it.
    const to = `ems-${'8'.repeat(32)}`;
    const wait = { ...ready(), k: 'take' as const, untilMs: NOW, tries: 1 };
    w.write(OLDER, {
      ...noteOf(null),
      was: MINE,
      wait: { ...wait, step: 'changing', to },
    });
    expect(await w.start()).toBe('nothing');
    w.names.set(fileOf(other), { ...w.db(A), wrong: 11 });
    expect(await w.start()).toBe('nothing');
    expect(w.name()).toBe(other);
    expect(w.steps).toEqual([]);
  });

  it('held by another process for a moment: nothing changes', async () => {
    const w = new StartWorld().stand();
    await w.start();
    const b = w.name();
    w.db().wrong = 5;
    expect(await w.start()).toBe('later');
    expect(w.errors.at(-1)).toContain('Database held: SQLite 5');
    delete w.db().wrong;
    expect(w.name()).toBe(b);
    expect(judge(w)).toBe('new');
    expect(w.note().use?.starts).toBe(0);
    // The other one held, while that has to be read: later as well.
    w.names.delete(fileOf(b));
    w.db(A).wrong = 6;
    w.set('dbName', b);
    expect(await w.start()).toBe('nothing');
  });
});

describe('to the other set and back', () => {
  it('[S] in Schaduw, Live only by hand, and the set that is left is kept', async () => {
    const w = new StartWorld().stand();
    const b = await done(w);
    w.now += 3 * HOUR;
    ask(w);
    expect(await w.start()).toBe('undone');
    expect(judge(w)).toBe('old');
    expect(w.get('emsMode')).toBe('shadow');
    expect(w.get('liveByPage')).toBe(true);
    const n = w.note();
    expect(n).toMatchObject({
      wait: null,
      use: null,
      said: { did: 'undone', of: 'undo', to: { atMs: NOW, kind: 'before' } },
    });
    expect(n.prev).toEqual({
      name: b,
      kind: 'after',
      atMs: w.now,
      span: null,
    });
    expect(n.said).not.toHaveProperty('away');
    // Its own note says what was asked, and is whole for the way forward.
    expect(w.note(b)).toMatchObject({
      was: BACK,
      wait: { k: 'undo', step: 'leaving', untilMs: w.now + READY_MS },
      use: { step: 'done', from: A },
      prev: { name: A },
    });
    // That one is gone, and the settings still say it: here all the same.
    w.names.delete(fileOf(b));
    w.set('dbName', b);
    expect(await w.start()).toBe('nothing');
    expect(judge(w)).toBe('old');
  });

  it('what the set that is left would still have thrown away goes along', async () => {
    const w = new StartWorld().stand();
    const b = await done(w);
    const [failed, older] = ['2', '3'].map(x => `ems-${x.repeat(32)}`);
    w.write(b, {
      ...w.note(),
      said: { did: 'failed', of: 'take', atMs: 1, failed: failed! },
      rid: [older!],
    });
    ask(w);
    expect(await w.start()).toBe('undone');
    expect(w.note().rid).toEqual([failed, older]);
    // Nothing of that kind: then there is no list either.
    const x = new StartWorld().stand();
    await done(x);
    ask(x);
    expect(await x.start()).toBe('undone');
    expect(x.note()).not.toHaveProperty('rid');
  });

  it.each([
    ['null', null],
    ['nothing', undefined],
  ])(
    'noted, the settings, the name last; a file of a job goes too (%s)',
    async (_, absent) => {
      const w = new StartWorld().stand();
      w.absent = absent;
      await done(w);
      ask(w);
      w.names.set(`hbm-${'d'.repeat(32)}.part`, w.db());
      w.now += READY_MS; // just in time
      expect(await w.start()).toBe('undone');
      expect(w.steps).toEqual([
        'other.restore',
        'A.restore',
        'set emsTone',
        'set roles',
        'set emsGroup',
        'set emsNoOther',
        'set emsPlanned',
        'set emsMode',
        'set liveByPage',
        'unset weekStart',
        'unset emsAway',
        'unset recSelection',
        'unset emsTonight',
        'set dbName',
        'remove work',
      ]);
    }
  );

  it('[S] about the wiring of the house the set that is left knows the latest', async () => {
    const at = (deviceId: string): unknown => ({
      current: {
        'battery_meter:b': [{ deviceId, capability: 'measure_power' }],
      },
    });
    const group = (plugs: string[]): unknown => ({
      shared: true,
      amps: 16,
      plugs,
      intervene: true,
    });
    const left = async (
      now: Kept
    ): Promise<{ w: StartWorld; asked: string[] }> => {
      const w = new StartWorld({
        ...MINE,
        roles: at('plug'),
        emsGroup: group(['wash']),
      }).stand();
      w.db(A).meta.set('socketCheck', '{"old/x":{"battery":"b2"}}');
      await done(w);
      for (const [k, v] of Object.entries(now)) w.set(k, v);
      ask(w);
      expect(await w.start()).toBe('undone');
      return { w, asked: w.steps.filter(x => x.startsWith('A.')) };
    };
    const other = await left({
      roles: at('new plug'),
      emsGroup: group(['dry']),
    });
    expect(other.w.get('emsGroup')).toEqual(group(['wash', 'dry']));
    expect(other.w.get('roles')).toEqual(at('plug'));
    expect(JSON.parse(other.w.meta(A, 'socketCheck')!)).toEqual({
      'old/x': { key: 'old/x', battery: 'b2' },
      'plug/measure_power': { battery: 'b' },
    });
    expect(other.w.note().said?.fuse).toBe(true);
    // The same in both: that set comes back just as it was.
    const same = await left({ roles: at('plug'), emsGroup: group(['wash']) });
    expect(same.w.get('emsGroup')).toEqual(group(['wash']));
    expect(same.asked).toEqual(['A.restore']);
    expect(same.w.note().said).not.toHaveProperty('fuse');
  });

  it('by itself it is within the hour: then all of it is as it was', async () => {
    const own = { shared: false };
    const at = (deviceId: string): unknown => ({
      current: {
        'battery_meter:b': [{ deviceId, capability: 'measure_power' }],
      },
    });
    const w = new StartWorld({
      ...MINE,
      emsGroup: own,
      roles: at('plug'),
    }).stand();
    await w.start();
    // Back and forward again, so what this set was then is known as well.
    w.set('emsGroup', { shared: true, amps: 16, plugs: ['dry'] });
    w.set('roles', at('new plug'));
    ask(w);
    await w.start();
    w.set('emsGroup', own);
    w.db(A).meta.delete('socketCheck');
    ask(w);
    await w.start();
    expect(w.name()).not.toBe(A);
    for (let i = 0; i < 3; i++) await w.start();
    expect(await w.start()).toBe('failed');
    expect(w.name()).toBe(A);
    expect(w.get('emsGroup')).toEqual(own);
    expect(w.meta(A, 'socketCheck')).toBeNull();
  });

  it('forward again in the trial: the ten minutes begin anew', async () => {
    const w = new StartWorld().stand();
    await w.start();
    await w.start();
    ask(w);
    await w.start();
    w.now += 5 * MIN;
    ask(w);
    expect(await w.start()).toBe('undone');
    expect(judge(w)).toBe('new');
    expect(w.note()).toMatchObject({
      prev: { name: A, kind: 'before' },
      use: { step: 'trial', starts: 0, sinceMs: w.now, startedMs: w.now },
      said: { to: { kind: 'after' } },
    });
  });

  it('[S] once begun it is finished, and what the battery has coming goes along', async () => {
    const w = new StartWorld().stand();
    const b = await done(w);
    w.write(b, {
      ...w.note(b),
      was: BACK,
      wait: { k: 'undo', step: 'leaving', untilMs: NOW - 9 * HOUR },
    });
    w.set('emsMode', 'live'); // the app ran in between
    w.set('emsTone', 'plain');
    w.db(A).meta.set('livePin', 'one');
    w.db(b).meta.set('liveDue', '?homey/0');
    w.db(b).meta.set('groupRestore', '{"mode":"homey"}');
    w.db(b).meta.set('livePin', 'two');
    expect(await w.start()).toBe('undone');
    expect(w.name()).toBe(A);
    expect(w.meta(A, 'liveDue')).toBe('?homey/0');
    expect(w.meta(A, 'groupRestore')).toBe('{"mode":"homey"}');
    // With more than one battery: which one that is.
    expect(w.meta(A, 'livePin')).toBe('two');
    expect(w.get('emsMode')).toBe('shadow');
    // What the settings were when it began, not when it was finished.
    expect(w.note(b).was).toEqual(BACK);
  });

  it('[S] also when it goes back by itself', async () => {
    const w = new StartWorld().stand();
    await w.start();
    w.db().meta.set('groupRestore', '{"w":600}');
    w.db().meta.set('livePin', 'two');
    for (let i = 0; i < 3; i++) await w.start();
    expect(await w.start()).toBe('failed');
    expect(w.meta(A, 'groupRestore')).toBe('{"w":600}');
    expect(w.meta(A, 'livePin')).toBe('two');
  });

  it('nothing owed: which battery it was stays with its own database', async () => {
    const w = new StartWorld().stand();
    await done(w);
    w.db().meta.set('livePin', 'two');
    w.db().meta.delete('liveDue');
    w.db().meta.delete('groupRestore');
    ask(w);
    expect(await w.start()).toBe('undone');
    expect(w.meta(A, 'livePin')).toBeNull();
  });

  it.each([
    ['too late', (w: StartWorld) => void (w.now += READY_MS + 1), 'expired'],
    ['[S] Live', (w: StartWorld) => w.set('emsMode', 'live'), 'refused'],
    [
      '[S] the battery still has to be given back',
      (w: StartWorld) => void w.db().meta.set('liveDue', 'homey/0'),
      'refused',
    ],
    [
      'the other set is not there',
      (w: StartWorld) => void w.names.delete(fileOf(A)),
      'failed',
    ],
    [
      'the settings of the other set are not there',
      (w: StartWorld) => w.write(A, noteOf(null)),
      'failed',
    ],
    [
      'there is no other set',
      (w: StartWorld) => w.write(w.name(), { ...w.note(), prev: null }),
      'failed',
    ],
  ])('%s: nothing changes', async (_, how, did) => {
    const w = new StartWorld().stand();
    const b = await done(w);
    ask(w);
    how(w);
    const mode = w.get('emsMode');
    expect(await w.start()).toBe(did);
    expect(w.name()).toBe(b);
    expect(w.mine()).toEqual(BACK);
    expect(w.get('emsMode')).toBe(mode);
    expect(w.note()).toMatchObject({
      wait: null,
      said: { did, of: 'undo' },
      use: { step: 'done', from: A },
    });
    // An offer that cannot be kept is not made again; what is left of that set
    // stays until the user read of it.
    if (did === 'failed') {
      expect(w.note().prev).toBeNull();
      const failed = _ === 'there is no other set' ? undefined : A;
      expect(w.note().said?.failed).toBe(failed);
    }
  });

  it('the other set is held for a moment: at the next start', async () => {
    const w = new StartWorld().stand();
    const b = await done(w);
    ask(w);
    w.db(A).wrong = 5;
    expect(await w.start()).toBe('later');
    expect(w.name()).toBe(b);
    delete w.db(A).wrong;
    expect(await w.start()).toBe('undone');
  });

  it('it is damaged: said, and kept until that was read', async () => {
    const w = new StartWorld().stand();
    await done(w);
    ask(w);
    w.db(A).wrong = 11;
    expect(await w.start()).toBe('failed');
    expect(w.note()).toMatchObject({ prev: null, said: { failed: A } });
    expect(w.files()).toHaveLength(2);
  });

  const away = (periods: unknown[]) => ({
    emsAway: { periods, keepOn: ['a'], manualW: null, home: [] },
  });
  it('[S] Niet thuis was on when that set was left: it ends there, and is told', async () => {
    const mine = {
      ...MINE,
      ...away([
        { fromMs: NOW - 90 * HOUR, untilMs: NOW - 80 * HOUR, src: 'day' },
        { fromMs: NOW - 9 * HOUR, untilMs: null, src: 'page' },
        { fromMs: NOW + 90 * HOUR, untilMs: NOW + 99 * HOUR, src: 'page' },
      ]),
    };
    const w = new StartWorld(mine).stand();
    await done(w);
    w.now += 50 * HOUR;
    ask(w);
    await w.start();
    expect(w.get('emsAway')).toEqual({
      periods: [
        {
          fromMs: expect.any(Number),
          untilMs: NOW - 80 * HOUR,
          src: 'day',
        },
        { fromMs: expect.any(Number), untilMs: NOW, src: 'page' },
      ],
      keepOn: ['a'],
      manualW: null,
      home: [],
    });
    // The other choices are there as well.
    expect(w.get('emsTone')).toBe('plain');
    expect(w.note().said).toMatchObject({ away: true, awayUntilMs: 8.64e15 });
  });

  it('it began just when that set was left, or ends just now: gone, or over', async () => {
    const T = NOW - (NOW % 900_000);
    const mine = {
      ...MINE,
      ...away([{ fromMs: T, untilMs: T + 9 * HOUR, src: 'page' }]),
    };
    for (const [later, periods] of [
      [HOUR, []],
      [9 * HOUR, mine.emsAway.periods],
    ] as const) {
      const w = new StartWorld(mine).stand();
      w.now = T;
      await done(w);
      w.now = T + later;
      ask(w);
      expect(await w.start()).toBe('undone');
      expect(w.get('emsAway')).toMatchObject({ periods });
    }
  });

  it('… it would end tomorrow: the list forgets it then', async () => {
    const until = NOW + 30 * HOUR;
    const mine = {
      ...MINE,
      ...away([{ fromMs: NOW - HOUR, untilMs: until, src: 'page' }]),
    };
    const w = new StartWorld(mine).stand();
    await done(w);
    w.now += 5 * HOUR;
    ask(w);
    await w.start();
    expect(w.note().said).toMatchObject({ away: true, awayUntilMs: until });
  });

  it('it was over already, or it goes back by itself: exactly as it was', async () => {
    const mine = {
      ...MINE,
      ...away([{ fromMs: NOW - 9 * HOUR, untilMs: NOW + HOUR, src: 'page' }]),
    };
    const over = new StartWorld(mine).stand();
    await done(over);
    over.now += 2 * HOUR;
    ask(over);
    await over.start();
    expect(over.get('emsAway')).toEqual(mine.emsAway);
    expect(over.note().said).not.toHaveProperty('away');
    const self = new StartWorld(mine).stand();
    await self.start();
    for (let i = 0; i < 4; i++) await self.start();
    expect(self.name()).toBe(A);
    expect(self.get('emsAway')).toEqual(mine.emsAway);
  });

  it('one other set at most: the older one goes', async () => {
    const w = new StartWorld().older().stand({}, OLDER_KEPT);
    expect(await w.start()).toBe('changed');
    // Not yet: the way back may need it.
    expect(w.files()).toContain(fileOf(OLDER));
    expect(w.note().use?.drop).toBe(OLDER);
    // And one that failed before, of which nobody read it.
    const failed = `ems-${'f'.repeat(32)}`;
    w.names.set(fileOf(failed), w.names.get(fileOf(OLDER))!);
    const said = { did: 'failed', of: 'take', atMs: 1, failed } as const;
    w.write(A, { ...w.note(A), said });
    ask(w);
    await w.start();
    // Thrown away by the running app, never before its first minute.
    expect(w.note().rid).toEqual([failed, OLDER]);
    expect(w.files()).toHaveLength(4);
  });

  it('it goes back by itself: the older one is still the other set', async () => {
    const w = new StartWorld().older().stand({}, OLDER_KEPT);
    for (let i = 0; i < 5; i++) await w.start();
    expect(w.name()).toBe(A);
    expect(w.note().prev).toEqual(OLDER_KEPT.prev);
    expect(w.files()).toContain(fileOf(OLDER));
  });
});

describe('the settings after a start', () => {
  it('a choice of the user in the trial stays, also one of before', async () => {
    const w = new StartWorld().stand();
    await w.start();
    w.set('emsTone', 'plain'); // as it was in the days of now
    const n = w.note();
    w.write(w.name(), { ...n, use: { ...n.use!, settled: true } });
    await w.start();
    expect(w.get('emsTone')).toBe('plain');
  });

  it('in the first minute only what Homey lost is put again', async () => {
    const w = new StartWorld().stand();
    await w.start();
    await w.start();
    // Nothing is lost: nothing is written.
    expect(w.steps).toEqual(['set liveByPage', 'other.restore']);
    w.set('emsTone', 'plain'); // lost: as before
    w.set('weekStart', 'sat'); // chosen since
    w.set('emsNoOther', true); // lost
    w.live.delete('liveByPage');
    await w.start();
    expect(w.mine()).toEqual({ ...BACK, weekStart: 'sat' });
    expect(w.get('liveByPage')).toBe(true);
  });

  it('after going back: the same, for one minute', async () => {
    const w = new StartWorld().stand();
    await done(w);
    ask(w);
    await w.start();
    w.set('emsTone', 'fun'); // lost: as in the set that was left
    w.set('weekStart', 'sat'); // chosen since
    w.live.delete('liveByPage');
    await w.start();
    expect(w.mine()).toEqual({ ...MINE, weekStart: 'sat' });
    expect(w.get('liveByPage')).toBe(true);
    const { back: _back, ...rest } = w.note();
    w.write(A, rest as Note);
    w.set('emsTone', 'fun');
    await w.start();
    expect(w.get('emsTone')).toBe('fun');
  });

  it('a setting that cannot be put back holds up none of the others', async () => {
    const w = new StartWorld().stand();
    await done(w);
    ask(w);
    w.refuses = key => {
      if (key === 'emsTone') throw new Error('refused');
    };
    expect(await w.start()).toBe('undone');
    expect(w.name()).toBe(A);
    expect(w.mine()).toEqual({ ...MINE, emsTone: 'fun' });
    expect(w.errors).toContain('A setting did not come back: refused');
  });
});

describe('how the trial goes', () => {
  const T = NOW;
  const seen = (more: Partial<TrialSeen>): TrialSeen => ({
    nowMs: T + 10 * MIN,
    minuteMs: T + 9 * MIN,
    recording: true,
    ranMs: T + 6 * MIN,
    plan: true,
    code: null,
    off: false,
    sqlite: true,
    ...more,
  });
  it.each<[string, Partial<TrialSeen>, string]>([
    ['ten minutes, a minute recorded and a plan', {}, 'done'],
    ['not ten minutes yet', { nowMs: T + 10 * MIN - 1 }, 'busy'],
    ['no plan, for a known reason', { plan: false, code: 'no_grid' }, 'done'],
    ['no plan: the app is on Uit', { plan: false, off: true }, 'done'],
    ['every run fails on something else', { plan: false }, 'busy'],
    ['no run since this start', { ranMs: T }, 'busy'],
    ['no run at all', { ranMs: null }, 'busy'],
    ['nothing recorded since this start', { minuteMs: T - MIN }, 'busy'],
    ['recording is off', { minuteMs: null, recording: false }, 'done'],
    ['not on the database', { sqlite: false }, 'busy'],
    [
      'half an hour without a plan',
      { plan: false, nowMs: T + 30 * MIN },
      'late',
    ],
    ['just before that', { plan: false, nowMs: T + 30 * MIN - 1 }, 'busy'],
    ['late, and then a plan after all', { nowMs: T + 45 * MIN }, 'done'],
    ['the clock was set back', { nowMs: T - HOUR }, 'busy'],
  ])('%s: %s', (_, more, want) => {
    expect(trialStep(T, seen(more))).toBe(want);
  });
});
