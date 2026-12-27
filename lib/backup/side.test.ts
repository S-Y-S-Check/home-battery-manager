import { describe, expect, it } from 'vitest';
import {
  A,
  HOUR,
  MIN,
  MINE,
  NOW,
  OLDER,
  ready,
  StartWorld,
} from '../../test/backup/change-world';
import {
  BATTERY,
  changed,
  kinds,
  PLUG,
  powers,
  SideWorld,
} from '../../test/backup/side-world';
import { fileOf, noteOf, READY_MS, type Note } from './change';
import type { Ready } from './inside';
import { linkOwn } from './link';

/**
 * 0.7.2 [S]: the running app beside the change at its start: the trial, what is
 * left to do, the way back, and the two buttons that touch the battery.
 */

describe('the next start may change over', () => {
  it('written down for an hour, and read back by the page', () => {
    const s = new SideWorld(new StartWorld());
    const side = s.up('nothing');
    expect(side.view()).toEqual({
      waiting: null,
      result: null,
      previous: null,
    });
    expect(side.line()).toBeNull();
    expect(side.ready(ready())).toBe(NOW + READY_MS);
    expect(s.w.note().wait).toEqual({
      ...ready(),
      k: 'take',
      step: 'ready',
      untilMs: NOW + READY_MS,
    });
    // On the disk, not only in the memory of Homey.
    expect(s.w.steps).toEqual(['flush']);
    expect(side.view().waiting).toEqual({
      kind: 'take',
      untilMs: NOW + READY_MS,
    });
    expect(side.line()).toEqual({
      k: 'restart',
      of: 'take',
      untilMs: NOW + READY_MS,
    });
  });

  it('it cannot be written: then nothing has changed', () => {
    const s = new SideWorld(new StartWorld());
    const side = s.up('nothing');
    s.fullDb = true;
    expect(() => side.ready(ready())).toThrow('full');
    expect(side.view().waiting).toBeNull();
    s.fullDb = false;
    s.garbled = true;
    expect(() => side.ready(ready())).toThrow('reads back wrong');
    expect(side.view().waiting).toBeNull();
    s.garbled = false;
    s.open = false;
    expect(() => side.ready(ready())).toThrow('not open');
    s.open = true;
    s.layer = 3;
    expect(() => side.ready(ready())).toThrow('not open');
  });

  it('"Toch niet": away with it, and with its file', () => {
    const s = new SideWorld(new StartWorld().stand());
    const side = s.up('nothing');
    side.drop(false);
    expect(s.w.files()).toEqual([fileOf(A)]);
    expect(side.view()).toMatchObject({ waiting: null, result: null });
    expect(s.said).toEqual([]);
    // The app is as it was before: an ordinary start again.
    expect(s.w.meta(A, 'restore')).toBe('');
    side.drop(false);
    expect(side.view().result).toBeNull();
  });

  it('the hour is over: said once, on the page until it is read', async () => {
    const s = new SideWorld(new StartWorld().stand());
    const side = s.up('nothing');
    await s.minutes(60);
    expect(side.view().waiting).not.toBeNull();
    await s.minutes(1);
    expect(side.view()).toMatchObject({
      waiting: null,
      result: { did: 'expired', of: 'take', atMs: s.w.now, todo: [] },
    });
    expect(side.line()).toEqual({ k: 'expired', of: 'take' });
    await s.minutes(5);
    side.drop(true);
    await s.minutes(1);
    expect(s.said).toEqual([
      'start: Je back-up is niet teruggezet: de app is niet op tijd opnieuw gestart.',
    ]);
    side.seen();
    expect(side.view().result).toBeNull();
    expect(s.w.meta(A, 'restore')).toBe('');
  });

  it('it began at a start and could not go on: it waits for the next one', async () => {
    const w = new StartWorld().stand();
    w.killAt = 12;
    await w.start();
    w.db(A).wrong = 5; // held just then
    expect(await w.start()).toBe('later');
    delete w.db(A).wrong;
    const s = new SideWorld(w);
    w.now = NOW + 3 * HOUR;
    const side = s.up('later');
    await s.minutes(2);
    expect(side.view().waiting).toEqual({
      kind: 'take',
      untilMs: NOW + 3 * HOUR + READY_MS,
    });
    // One that waits for its first start has the hour of its own.
    const x = new SideWorld(new StartWorld().stand());
    x.w.db(A).wrong = 5;
    x.w.now = NOW + 20 * MIN;
    expect(await x.w.start()).toBe('later');
    delete x.w.db(A).wrong;
    expect(x.up('later').view().waiting).toEqual({
      kind: 'take',
      untilMs: NOW + READY_MS,
    });
    // Half of the settings are changed: only a start can end it.
    side.drop(false);
    side.drop(true);
    expect(side.view().waiting).not.toBeNull();
    expect(w.files()).toHaveLength(2);
    expect(await s.again()).toBe('changed');
  });
});

describe('how the start went', () => {
  it.each([
    ['expired', 'start', 'de app is niet op tijd opnieuw gestart'],
    ['refused', 'start', 'de app stuurde je accu'],
    ['no_room', 'start', 'de schijf van je Homey is vol'],
  ] as const)(
    '%s: one message, and the same on the page',
    async (did, kind, why) => {
      const w = new StartWorld().stand();
      if (did === 'expired') w.now += READY_MS + 1;
      if (did === 'refused') w.set('emsMode', 'live');
      if (did === 'no_room') w.full = () => true;
      expect(await w.start()).toBe(did);
      w.full = () => false;
      const s = new SideWorld(w);
      const side = s.up(did);
      expect(s.said).toEqual([
        `${kind}: Je back-up is niet teruggezet: ${why}.`,
      ]);
      expect(side.view()).toMatchObject({
        waiting: null,
        result: { did, of: 'take', todo: [] },
      });
      expect(side.line()).toEqual({ k: did, of: 'take' });
      // Not told again, not at the next start either.
      await s.minutes(3);
      await s.again();
      expect(s.said).toHaveLength(1);
      s.side.seen();
      expect(s.side.view().result).toBeNull();
    }
  );

  it('it failed: a problem, and the database that did not do goes with "Goed"', async () => {
    const w = new StartWorld().stand();
    const s = new SideWorld(w);
    for (let i = 0; i < 5; i++) await s.again();
    expect(s.said.filter(x => x.startsWith('problem'))).toEqual([
      'problem: Terugzetten is niet gelukt. Alles staat weer zoals het was, in Schaduw. Je bestand is nog goed: probeer het nog een keer.',
    ]);
    expect(s.side.line()).toEqual({ k: 'failed' });
    // As the start noted it, and that it was told.
    expect(w.note().said).toMatchObject({ why: 'starts', told: true });
    expect(w.files()).toHaveLength(2);
    s.side.seen();
    expect(w.files()).toEqual([fileOf(A)]);
    expect(s.side.line()).toBeNull();
  });

  it('read at once: the first minute still counts', async () => {
    const w = new StartWorld().stand();
    w.names.delete(ready().work);
    expect(await w.start()).toBe('failed');
    const s = new SideWorld(w);
    s.up('failed').seen();
    expect(s.side.view().result).toBeNull();
    // Homey lost a setting that was put back; the next start knows it.
    w.set('emsTone', 'fun');
    await s.again();
    expect(w.get('emsTone')).toBe('plain');
    // After that minute there is nothing left to know.
    await s.minutes(1);
    expect(w.meta(A, 'restore')).toBe('');
  });

  it('… or when a back-up is put back once more', async () => {
    const w = new StartWorld().stand();
    const s = new SideWorld(w);
    for (let i = 0; i < 5; i++) await s.again();
    s.side.ready(ready());
    expect(w.files()).toEqual([fileOf(A)]);
    expect(s.side.view()).toMatchObject({ result: null });
  });

  it('the disk was so full that even that was not noted: this run knows it', async () => {
    const w = new StartWorld().stand();
    w.full = n => n >= 6;
    expect(await w.start()).toBe('failed');
    w.full = () => false;
    expect(w.note().wait).not.toBeNull();
    const s = new SideWorld(w);
    s.fullDb = true;
    const side = s.up('failed');
    expect(side.view()).toMatchObject({
      waiting: null,
      result: { did: 'failed', of: 'take' },
    });
    expect(s.said).toHaveLength(1);
    // Room again: noted, so the next start does not try once more.
    s.fullDb = false;
    await s.minutes(1);
    expect(w.note()).toMatchObject({
      wait: null,
      said: { did: 'failed', of: 'take', atMs: NOW, why: 'not noted' },
    });
    expect(s.said).toHaveLength(1);
    // And then no more.
    const { writes } = s;
    await s.minutes(5);
    expect(s.writes).toBe(writes);
  });

  it('the same on the way to the other set', async () => {
    const s = await changed();
    s.side.undo();
    s.w.full = () => true;
    expect(await s.w.start()).toBe('no_room');
    s.fullDb = true;
    expect(s.up('no_room').line()).toEqual({ k: 'no_room', of: 'undo' });
    // The list of the back-up is not a list for this.
    expect(s.side.view().result?.todo).toEqual([]);
    // Read: then the card of the back-up is there again, still on trial.
    s.side.seen();
    expect(s.side.view().result).toMatchObject({
      did: 'changed',
      trial: { step: 'busy' },
    });
    expect(s.said.at(-1)).toBe(
      'start: De vorige gegevens zijn niet teruggezet: de schijf van je Homey is vol.'
    );
  });

  it('not even the database opens on such a disk: known all the same', async () => {
    const w = new StartWorld().stand();
    w.full = () => true;
    expect(await w.start()).toBe('no_room');
    const s = new SideWorld(w);
    s.layer = 3; // the app runs on plain files
    const side = s.up('no_room');
    expect(side.line()).toEqual({ k: 'no_room', of: 'take' });
    expect(s.said).toHaveLength(1);
    await s.minutes(5);
    // Said in the log once, not every minute.
    expect(w.errors.filter(e => /not kept yet/.test(e))).toHaveLength(1);
    side.seen();
    expect(side.line()).toBeNull();
    // Any other start on plain files: nothing to say.
    expect(s.up('nothing').line()).toBeNull();
    expect(s.up('trial').view().result).toBeNull();
  });

  it('nothing happened: not a word', async () => {
    const s = new SideWorld(new StartWorld());
    const side = s.up('nothing');
    await s.minutes(90);
    side.seen();
    side.forget();
    side.done('live');
    expect(side.undo()).toBeNull();
    expect(s.said).toEqual([]);
    expect(s.w.meta(A, 'restore')).toBeNull();
    expect(s.batteries[0]!.orders).toEqual([]);
  });

  it('and nothing more is asked of Homey than before, until the sheet is open', async () => {
    const s = new SideWorld(new StartWorld());
    const side = s.up('nothing');
    s.reads.length = 0;
    await s.minutes(30);
    side.line();
    expect(s.asked).toBe(0);
    expect(s.reads).toEqual([]);
    side.view();
    expect(s.asked).toBe(1);
  });
});

describe('the trial', () => {
  it('ten minutes on end, and then nothing goes back by itself', async () => {
    const w = new StartWorld().older();
    const s = await changed({}, w, {
      prev: { name: OLDER, kind: 'before', atMs: 1, span: null },
    });
    const { side } = s;
    expect(side.view().result).toMatchObject({
      did: 'changed',
      of: 'take',
      atMs: NOW,
      settings: 'backup',
      trial: { step: 'busy', untilMs: NOW + 10 * MIN },
      facts: { sum: ready().sum },
    });
    await s.minutes(9);
    expect(w.note().use).toMatchObject({ step: 'trial', settled: true });
    expect(w.note(A).wait).not.toBeNull();
    expect(w.files()).toContain(fileOf(OLDER));
    // To the minute, also when the page asks first.
    w.now += MIN;
    expect(side.view().result?.trial).toEqual({
      step: 'done',
      untilMs: NOW + 10 * MIN,
    });
    expect(w.note().use).toMatchObject({ step: 'done', drop: null });
    expect(w.note()).not.toHaveProperty('rid');
    // The set of an earlier time goes now, not before.
    expect(w.files()).not.toContain(fileOf(OLDER));
    expect(w.files()).toHaveLength(2);
    expect(w.note(A)).toMatchObject({ wait: null, prev: null });
    // However often it falls over now: it stays.
    for (let i = 0; i < 6; i++) expect(await s.again()).toBe('nothing');
    expect(w.name()).not.toBe(A);
  });

  it('counts from this start of the app', async () => {
    const s = await changed();
    await s.minutes(8);
    await s.again();
    await s.minutes(8);
    expect(s.side.view().result?.trial).toMatchObject({ step: 'busy' });
    await s.minutes(2);
    expect(s.side.view().result?.trial).toMatchObject({ step: 'done' });
    // There was no older set: nothing to throw away.
    expect(s.w.steps).not.toContain('flush names');
  });

  it('the clock of Homey is set right meanwhile: still ten minutes', async () => {
    const s = await changed();
    await s.minutes(3);
    s.w.now += 7 * 365 * 24 * HOUR; // it stood in the past
    s.runs = { ...s.runs, minuteMs: s.w.now, ranMs: s.w.now, plan: true };
    expect(s.side.view().result?.trial).toMatchObject({ step: 'busy' });
    await s.minutes(6);
    expect(s.side.view().result?.trial).toEqual({
      step: 'busy',
      untilMs: s.w.now + MIN,
    });
    s.w.now -= 9 * HOUR; // and an hour of the wrong day
    expect(s.side.view().result?.trial).toMatchObject({ step: 'busy' });
    await s.minutes(1);
    expect(s.side.view().result?.trial).toMatchObject({ step: 'done' });
  });

  it('no plan: late after half an hour, with one message and the way back', async () => {
    const s = await changed();
    await s.minutes(10, false);
    expect(s.side.view().result?.trial).toEqual({
      step: 'busy',
      untilMs: NOW + 30 * MIN,
    });
    await s.minutes(2, false);
    expect(s.side.view().result?.trial).toEqual({
      step: 'busy',
      untilMs: NOW + 30 * MIN,
    });
    await s.minutes(17, false);
    expect(s.side.line()).toMatchObject({ k: 'todo' });
    await s.minutes(5, false);
    expect(s.side.view().result?.trial).toEqual({
      step: 'late',
      untilMs: NOW + 30 * MIN,
    });
    expect(s.side.line()).toEqual({ k: 'late' });
    expect(s.said.filter(x => x.startsWith('problem'))).toEqual([
      'problem: De app krijgt met je teruggezette back-up geen plan gemaakt. Ga liever terug naar hoe het was: open de app, Instellen, Back-up.',
    ]);
    // "Zet Live aan" is not on the list then.
    expect(kinds(s)).not.toContain('live');
    await s.again();
    await s.minutes(35, false);
    expect(s.said.filter(x => x.startsWith('problem'))).toHaveLength(1);
    // A plan after all: it is well.
    await s.minutes(1);
    expect(s.side.view().result?.trial).toMatchObject({ step: 'done' });
  });

  it('the other database cannot be written: the trial is not over yet', async () => {
    const s = await changed();
    s.w.db(A).wrong = 5;
    await s.minutes(11);
    expect(s.w.note().use?.step).toBe('trial');
    expect(s.w.errors.at(-1)).toBe('The trial is not over yet: SQLite 5');
    delete s.w.db(A).wrong;
    await s.minutes(1);
    expect(s.w.note().use?.step).toBe('done');
    // The other one is gone: then there is nothing to write.
    const x = await changed();
    x.w.names.delete(fileOf(A));
    await x.minutes(10);
    expect(x.w.note().use?.step).toBe('done');
    // Or it is damaged: that one never changes over to this one again, and
    // waiting for it kept Live shut for good.
    const y = await changed();
    y.w.db(A).wrong = 26;
    await y.minutes(11);
    expect(y.w.note().use?.step).toBe('done');
    expect(y.side.needs()).toEqual([]);
    expect(y.w.errors).toContain('The set of before is damaged: SQLite 26');
  });

  it('the settings are the user’s after a minute', async () => {
    const s = await changed();
    s.w.set('emsTone', 'plain');
    s.side.view(); // not yet: Homey may have lost it
    await s.again();
    expect(s.w.get('emsTone')).toBe('fun');
    s.w.set('emsTone', 'plain');
    await s.minutes(1);
    const { writes } = s;
    s.side.view();
    s.side.view();
    expect(s.writes).toBe(writes);
    await s.again();
    expect(s.w.get('emsTone')).toBe('plain');
    // The same after going back.
    s.side.undo();
    await s.again();
    expect(s.w.name()).toBe(A);
    expect(s.w.note()).toHaveProperty('back');
    s.w.set('emsTone', 'fun');
    await s.minutes(1);
    expect(s.w.note()).not.toHaveProperty('back');
    await s.again();
    expect(s.w.get('emsTone')).toBe('fun');
  });
});

describe('the message after the first run of the plan', () => {
  it('[S] says it when the fuse box is not just as in the back-up', async () => {
    const w = new StartWorld();
    const core = w.core();
    w.core = () => ({
      ...core,
      settingsAfter: i => {
        const r = core.settingsAfter(i);
        return { ...r, set: { ...r.set, emsMains: '1x25' } };
      },
    });
    const s = await changed({}, w);
    await s.minutes(1);
    expect(s.said).toEqual([
      expect.stringContaining(
        'Bij Instellen, Meterkast staat nu het voorzichtigste van toen en nu: kijk of dat klopt.'
      ),
    ]);
  });

  it('how many things there are to do, once', async () => {
    const s = await changed();
    expect(s.said).toEqual([]);
    await s.minutes(1);
    // The washing machine that stood ready, and Live.
    expect(s.said).toEqual([
      'start: Je back-up staat terug. Nog 2 dingen te doen: open de app, Instellen, Back-up. De app staat in Schaduw en stuurt je accu niet.',
    ]);
    expect(s.side.line()).toEqual({ k: 'todo', n: 2 });
    await s.minutes(20);
    await s.again();
    await s.minutes(5);
    expect(s.said).toHaveLength(1);
  });

  it('not before that run, nor after going to the other set and back', async () => {
    const s = await changed();
    const begun = s.w.now;
    s.w.now += MIN;
    s.runs = { ...s.runs, ranMs: begun }; // that was before this start
    await s.side.minute();
    expect(s.said).toEqual([]);
    for (let i = 0; i < 2; i++) {
      s.side.undo();
      await s.again();
    }
    await s.minutes(2);
    expect(s.said).toEqual([
      expect.stringContaining('De vorige gegevens staan terug'),
      expect.stringContaining('De vorige gegevens staan terug'),
    ]);
  });

  it('nothing to do', async () => {
    const s = await changed(
      { live: false },
      new StartWorld({ emsTone: 'plain' })
    );
    s.lang = 'en';
    await s.minutes(1);
    expect(s.said).toEqual([
      'start: Your backup has been restored. The app is in Shadow and does not steer your battery.',
    ]);
    expect(s.side.line()).toBeNull();
  });
});

describe('"Doe dit nog"', () => {
  const ids: Ready['ids'] = [['o-bat', 'n-bat']];

  it('[S] the battery: on a fixed order, not known yet, or on its own', async () => {
    const s = await changed({ live: false }, new StartWorld({ emsTone: 'x' }));
    const [b] = s.batteries;
    const line = (): unknown => s.side.view().result!.todo[0] ?? null;
    expect(line()).toBeNull();
    b!.tile = 'homey';
    b!.watts = -800;
    expect(line()).toEqual({ k: 'battery', mode: 'fixed', watts: -800 });
    b!.added(NOW - HOUR);
    expect(line()).toEqual({ k: 'battery', mode: 'unknown' });
    b!.period = '1,0:0,23:59,-1500,0,6,100,10';
    expect(line()).toEqual({ k: 'battery', mode: 'fixed', watts: 1500 });
    // The app steers it, or gives it back: that is not nobody.
    s.w.set('emsMode', 'live');
    expect(line()).toBeNull();
    s.w.set('emsMode', 'shadow');
    s.holds = true;
    expect(line()).toBeNull();
  });

  it('[S] the powers of the battery, by its number of then', async () => {
    const s = await changed({ own: [BATTERY, PLUG], ids, live: false });
    expect(s.side.view().result!.todo).toContainEqual({
      k: 'limits',
      name: 'Battery',
      was: powers(2400, 1100),
      is: powers(2400, 800),
    });
    s.batteries[0]!.settings.max_discharge_power = 1100;
    expect(kinds(s)).not.toContain('limits');
    // Powers that were not in the back-up are nothing to compare with.
    const { powers: _none, ...bare } = BATTERY;
    expect(kinds(await changed({ own: [bare], ids }))).not.toContain('limits');
  });

  it('[S] what else he had set at a device in Homey, until it is so again', async () => {
    const sets = {
      order_base: '6',
      poll_interval: '20',
      order_again: 'false',
      verify_interval: '60',
    };
    const own = [{ ...BATTERY, sets }, PLUG];
    const s = await changed({ own, ids, live: false });
    const { settings } = s.batteries[0]!;
    // It is off here as well: nothing to do.
    settings.order_again = false;
    expect(s.side.view().result!.todo).toContainEqual({
      k: 'sets',
      name: 'Battery',
      was: [
        ['order_base', '6'],
        ['poll_interval', '20'],
      ],
    });
    // The app itself changes nothing of it, with the other button neither.
    await s.side.limits();
    expect(settings).not.toHaveProperty('order_base');
    Object.assign(settings, { order_base: '6', poll_interval: 20 });
    expect(kinds(s)).not.toContain('sets');
    // Not of a device that is not there: that is a line of its own.
    Object.assign(settings, { order_base: '3' });
    expect(kinds(s)).toContain('sets');
    s.batteries = [];
    expect(kinds(s)).not.toContain('sets');
  });

  it('nor what nobody had chosen then: it is as new', async () => {
    const plain = { order_base: '3', order_again: 'true' };
    for (const poll_interval of ['5', '10']) {
      const own = [{ ...BATTERY, sets: { ...plain, poll_interval } }];
      const s = await changed({ own, ids, live: false });
      Object.assign(s.batteries[0]!.settings, {
        order_base: '6',
        order_again: false,
        poll_interval: 7,
      });
      expect(kinds(s)).not.toContain('sets');
    }
  });

  it('own devices that are not there, until they are back or replaced', async () => {
    const s = await changed({ own: [BATTERY, PLUG], ids });
    expect(s.side.view().result!.todo).toContainEqual({
      k: 'missing',
      names: ['Kettle'],
    });
    s.w.db().meta.set('deviceAliases', '{"o-plug":"n-plug"}');
    expect(kinds(s)).not.toContain('missing');
    // The battery it was put back on is replaced as well, some time later.
    const { batteries } = s;
    s.batteries = [];
    expect(kinds(s)).toContain('missing');
    s.w.db().meta.set('deviceAliases', '{"o-plug":"n-plug","n-bat":"n2-bat"}');
    expect(kinds(s)).not.toContain('missing');
    s.batteries = batteries;
    s.w.db().meta.set('deviceAliases', '{}');
    s.others.push({ kind: 'plug', id: 'o-plug', name: 'Kettle' });
    s.w.now += 4000;
    s.side.view();
    await Promise.resolve();
    expect(kinds(s)).not.toContain('missing');
  });

  it('Homey has not said yet which devices there are: no false alarm', async () => {
    const w = new StartWorld().stand({ own: [BATTERY, PLUG], ids });
    await w.start();
    const s = new SideWorld(w);
    s.up('changed');
    expect(kinds(s)).not.toContain('missing');
    expect(kinds(s)).not.toContain('limits');
  });

  it('devices that Homey does not show, or that are gone', async () => {
    const s = await changed();
    s.gone = [{ name: 'Lamp', hidden: true }, { name: 'Meter' }];
    expect(s.side.view().result!.todo).toEqual(
      expect.arrayContaining([
        { k: 'hidden', names: ['Lamp'] },
        { k: 'gone', names: ['Meter'] },
      ])
    );
  });

  it('what is recorded no longer, by the name it has', async () => {
    const w = new StartWorld().stand();
    const core = w.core();
    w.core = () => ({
      ...core,
      settingsAfter: i => ({
        ...core.settingsAfter(i),
        unrecorded: ['wash', 'gone-1', 'tv'],
      }),
    });
    await w.start();
    const s = new SideWorld(w);
    s.up('changed');
    w.set('recSelection', {
      devices: { other: { name: 'Other', caps: ['a'] } },
    });
    expect(s.side.view().result!.todo).toContainEqual({
      k: 'unrecorded',
      names: ['Washer', 'gone-1', 'tv'],
      more: 0,
    });
    // The app is stopping, its database is closed: the numbers, no error.
    s.days = 3;
    s.open = false;
    expect(s.side.view().result!.todo).toContainEqual({
      k: 'unrecorded',
      names: ['wash', 'gone-1', 'tv'],
      more: 0,
    });
    expect(kinds(s)).not.toContain('counting');
    s.open = true;
    s.days = 0;
    w.set('recSelection', {
      devices: {
        wash: { name: 'Washer', caps: ['a'] },
        tv: { name: 'TV', caps: ['a'] },
        'gone-1': { name: 'x', caps: ['a'] },
      },
    });
    expect(kinds(s)).not.toContain('unrecorded');
  });

  it('[S] “ook ingrijpen” was on, and is not', async () => {
    const s = await changed({ intervene: true });
    expect(kinds(s)).toContain('intervene');
    s.w.set('emsGroup', { shared: true, plugs: ['a'], intervene: true });
    expect(kinds(s)).not.toContain('intervene');
    const no = await changed();
    expect(kinds(no)).not.toContain('intervene');
  });

  it('what was set ready, until its time is over', async () => {
    const s = await changed();
    expect(s.side.view().result!.todo).toContainEqual({
      k: 'planned',
      names: ['Washer'],
      night: false,
      away: false,
    });
    s.w.now = NOW + 6 * HOUR;
    expect(kinds(s)).not.toContain('planned');
  });

  it('days that are worked out again: no thing to do', async () => {
    const s = await changed({ live: false }, new StartWorld({ emsTone: 'x' }));
    s.days = 3;
    expect(s.side.view().result!.todo).toEqual([{ k: 'counting', days: 3 }]);
    expect(s.side.line()).toBeNull();
  });

  it('Live: from the end of the trial, until it is on', async () => {
    const s = await changed();
    const live = (): unknown =>
      s.side.view().result!.todo.find(x => x.k === 'live') ?? null;
    expect(live()).toEqual({ k: 'live', fromMs: NOW + 10 * MIN });
    await s.minutes(10);
    expect(live()).toEqual({ k: 'live', fromMs: null });
    s.w.set('emsMode', 'live');
    expect(live()).toBeNull();
    const no = await changed({ live: false });
    expect(kinds(no)).not.toContain('live');
  });

  it('"Hoeft niet", also after a new start; not for what the app sees', async () => {
    const s = await changed({ intervene: true });
    s.batteries[0]!.tile = 'homey';
    s.days = 2;
    s.side.done('intervene');
    s.side.done('intervene');
    s.side.done('battery');
    s.side.done('counting');
    expect(kinds(s)).toEqual(['battery', 'planned', 'counting', 'live']);
    expect(s.w.note().use?.off).toEqual(['intervene']);
    await s.again();
    expect(kinds(s)).not.toContain('intervene');
  });

  it('"Goed" only with an empty list, and after the trial', async () => {
    const s = await changed({ live: false }, new StartWorld({ emsTone: 'x' }));
    s.days = 2;
    s.side.seen();
    expect(s.side.view().result).not.toBeNull(); // still on trial
    await s.minutes(10);
    s.batteries[0]!.tile = 'homey';
    s.side.seen();
    expect(s.side.view().result).not.toBeNull(); // something to do
    s.batteries[0]!.tile = 'self';
    s.side.seen();
    expect(s.side.view().result).toBeNull();
    // The way back stays, also after a new start.
    await s.again();
    expect(s.side.view()).toMatchObject({
      result: null,
      previous: { kind: 'before', at: '2027-03-15 14:02', size: 6_000_000 },
    });
  });
});

describe('“Zet die terug” and "Gooi weg"', () => {
  it('[S] the more careful answer about the fuse box went along: that is said', async () => {
    const s = await changed();
    await s.minutes(12);
    s.w.set('emsGroup', { shared: true, amps: 16, plugs: ['dry'] });
    s.side.undo();
    expect(await s.again()).toBe('undone');
    expect(s.said.at(-1)).toContain(
      'Bij Instellen, Meterkast staat nu het voorzichtigste van toen en nu: kijk of dat klopt.'
    );
  });

  it('to the other set at the next start: said, with the day it was left', async () => {
    const s = await changed();
    await s.minutes(12);
    s.w.now += 24 * HOUR; // the day after
    const b = s.w.name();
    const untilMs = s.w.now + READY_MS;
    expect(s.side.undo()).toBe(untilMs);
    expect(s.w.note().wait).toEqual({ k: 'undo', step: 'ready', untilMs });
    // "Toch niet", and then all the same.
    s.side.drop(false);
    expect(s.w.note().wait).toBeNull();
    expect(s.w.removed).toEqual([]);
    s.side.undo();
    expect(s.side.line()).toEqual({ k: 'restart', of: 'undo', untilMs });
    expect(await s.again()).toBe('undone');
    expect(s.said.at(-1)).toBe(
      'start: De vorige gegevens staan terug, zoals op maandag 15-03. De app staat in Schaduw en stuurt je accu niet.'
    );
    expect(s.side.view()).toMatchObject({
      waiting: null,
      result: {
        did: 'undone',
        of: 'undo',
        to: { at: '2027-03-15 14:02', kind: 'before' },
        // Live was on in the back-up: that stands with the set that was left.
        todo: [{ k: 'live', fromMs: null }],
      },
    });
    expect(s.side.view().previous).toEqual({
      kind: 'after',
      at: '2027-03-16 14:14',
      span: null,
      size: 6_000_000,
    });
    // "Je back-up staat terug" would not be true now.
    expect(s.side.line()).toBeNull();
    s.side.seen();
    expect(s.side.view().result).not.toBeNull();
    s.side.done('live');
    expect(s.w.note().off).toEqual(['live']);
    s.side.seen();
    expect(s.side.view().result).toBeNull();
    expect(s.w.files()).toContain(fileOf(b));
    // The other set cannot be read: then nothing is said of it.
    const x = await changed();
    await x.minutes(12);
    x.side.undo();
    await x.w.start();
    x.w.db(x.w.note().prev!.name).wrong = 11;
    expect(x.up('undone').view().result!.todo).toEqual([]);
    x.side.view();
    expect(x.w.errors.filter(e => /set is not read/.test(e))).toHaveLength(1);
    // Forward and back once more: that answer was of the last time.
    s.side.undo();
    await s.again();
    s.side.undo();
    await s.again();
    expect(kinds(s)).toEqual(['live']);
  });

  it('and forward again: the list of the back-up, once read', async () => {
    const s = await changed();
    await s.minutes(12);
    s.side.done('planned');
    s.side.undo();
    await s.again();
    s.side.undo();
    await s.again();
    expect(s.side.view().result).toMatchObject({
      did: 'undone',
      to: { kind: 'after' },
      todo: [{ k: 'live', fromMs: null }],
    });
    expect(s.side.line()).toEqual({ k: 'todo', n: 1, live: null });
    s.w.set('emsMode', 'live');
    s.side.seen();
    expect(s.side.view().result).toBeNull();
  });

  it('Niet thuis that ended there is on the list, until it would have ended', async () => {
    const until = NOW + 20 * HOUR;
    const back = async (untilMs: number | null): Promise<SideWorld> => {
      const emsAway = {
        periods: [{ fromMs: NOW - HOUR, untilMs, src: 'page' }],
        keepOn: [],
        manualW: null,
        home: [],
      };
      const w = new StartWorld({ ...MINE, emsAway });
      const s = await changed({ live: false }, w);
      await s.minutes(12);
      s.side.undo();
      await s.again();
      return s;
    };
    const s = await back(until);
    const away = { k: 'planned', names: [], night: false, away: true };
    expect(s.side.view().result!.todo).toEqual([away]);
    s.w.now = until;
    expect(s.side.view().result!.todo).toEqual([]);
    // Without an end: until "Hoeft niet".
    const x = await back(null);
    x.w.now += 100 * 24 * HOUR;
    expect(x.side.view().result!.todo).toEqual([away]);
    x.side.done('planned');
    expect(x.side.view().result!.todo).toEqual([]);
  });

  it('[S] not while the app steers, nor when there is none', async () => {
    const s = await changed();
    s.w.set('emsMode', 'live');
    expect(s.side.undo()).toBeNull();
    s.w.set('emsMode', 'shadow');
    s.holds = true;
    expect(s.side.undo()).toBeNull();
    s.holds = false;
    s.w.names.delete(fileOf(A));
    expect(s.side.view().previous).toBeNull();
    expect(s.side.undo()).toBeNull();
    expect(s.w.note().wait).toBeNull();
  });

  it('"Gooi weg": not on trial, never the one in use', async () => {
    const s = await changed();
    s.side.forget();
    expect(s.w.files()).toHaveLength(2);
    await s.minutes(10);
    const b = s.w.name();
    // The next start goes there: first "Toch niet".
    s.side.undo();
    s.side.forget();
    expect(s.w.files()).toHaveLength(2);
    s.side.drop(false);
    s.side.forget();
    s.w.powerGone(); // it is gone for sure
    expect(s.w.files()).toEqual([fileOf(b)]);
    expect(s.side.view().previous).toBeNull();
    // What is left of the list stays; its settings are of no use any more.
    expect(kinds(s)).toEqual(['planned', 'live']);
    expect(s.w.note().use?.after).toEqual({
      set: {},
      unset: [],
      unrecorded: [],
      planned: { ids: ['wash'], night: false, away: false },
    });
    s.side.done('planned');
    s.side.done('live');
    s.side.seen();
    // Everything is over: the next start is an ordinary one again.
    expect(s.w.meta(b, 'restore')).toBe('');
    // A note that says so is not believed.
    s.w.write(b, {
      ...noteOf(null),
      prev: { name: b, kind: 'after', atMs: 1, span: null },
    });
    s.up('nothing').forget();
    expect(s.w.files()).toEqual([fileOf(b)]);
  });

  it('the set with the back-up, after going back', async () => {
    const s = await changed();
    s.side.undo();
    await s.again();
    s.side.forget();
    expect(s.w.files()).toEqual([fileOf(A)]);
    expect(s.side.view().previous).toBeNull();
    expect(s.w.errors).toEqual([]);
  });

  it('it cannot be thrown away now: later, and nobody hears an error', async () => {
    const s = await changed({ live: false }, new StartWorld({ emsTone: 'x' }));
    await s.minutes(10);
    s.side.seen(); // nothing left to do or to read
    const { names } = s.w;
    const gone = names.delete.bind(names);
    names.delete = () => {
      throw new Error('EBUSY');
    };
    s.side.forget();
    expect(s.side.view()).toMatchObject({ previous: null, result: null });
    expect(s.w.note().rid).toEqual([A]);
    expect(s.w.errors.at(-1)).toBe('An older set stays for now: EBUSY');
    // One more that waits for it: both.
    s.w.older();
    s.w.write(s.w.name(), {
      ...s.w.note(),
      prev: { name: OLDER, kind: 'before', atMs: 1, span: null },
    });
    s.up('nothing').forget();
    expect(s.w.note().rid).toEqual([A, OLDER]);
    names.delete = gone;
    await s.again();
    await s.minutes(1);
    expect(s.w.files()).toHaveLength(1);
    // And with that it is an ordinary app again.
    expect(s.w.meta(s.w.name(), 'restore')).toBe('');
  });

  /** Three times put back within ten minutes: OLDER <- A <- b; before OLDER
   * came the first of all, and one that did not do. */
  async function chain(note: Partial<Note> = {}) {
    const first = `ems-${'1'.repeat(32)}`;
    const failed = `ems-${'2'.repeat(32)}`;
    const prev = (name: string): Note['prev'] => ({
      name,
      kind: 'before',
      atMs: 1,
      span: null,
    });
    const w = new StartWorld().older({
      prev: prev(first),
      said: { did: 'failed', of: 'take', atMs: 1, failed },
      ...note,
    });
    for (const x of [first, failed]) {
      w.names.set(fileOf(x), { ...w.db(OLDER), meta: new Map() });
    }
    const s = await changed({}, w, { prev: prev(OLDER) });
    expect(w.files()).toHaveLength(5);
    return { w, s, first, failed };
  }

  it('with a set go those that only that one still knew of', async () => {
    const { w, s } = await chain();
    await s.minutes(10);
    expect(s.side.view().result?.trial).toMatchObject({ step: 'done' });
    expect(w.files()).toEqual([fileOf(A), fileOf(w.name())].sort());
    expect(w.note()).not.toHaveProperty('rid');
    expect(w.errors).toEqual([]);
  });

  it('but never one that is in use, or beside it, or waits to be read', async () => {
    const { w, s, first, failed } = await chain();
    const n = w.note(OLDER);
    const b = w.name();
    // Whatever that note says, and in a circle.
    w.write(OLDER, { ...n, rid: [b, A, OLDER, first, '../else'] });
    w.write(b, {
      ...w.note(),
      said: { did: 'expired', of: 'take', atMs: 1, failed },
    });
    s.up('trial');
    await s.minutes(10);
    expect(w.files()).toEqual([fileOf(A), fileOf(b), fileOf(failed)].sort());
    expect(w.errors).toEqual([]);
    s.side.seen();
    expect(w.files()).toEqual([fileOf(A), fileOf(b)].sort());
  });

  it('all of them are noted before the first one goes', async () => {
    const { w, s, first, failed } = await chain();
    const { names } = w;
    const gone = names.delete.bind(names);
    names.delete = x => {
      if (x === fileOf(first)) throw new Error('EBUSY');
      return gone(x);
    };
    await s.minutes(10);
    expect(w.files()).not.toContain(fileOf(OLDER));
    expect(w.note().rid).toEqual([OLDER, first, failed]);
    names.delete = gone;
    await s.minutes(1);
    expect(w.files()).toHaveLength(2);
    expect(w.note()).not.toHaveProperty('rid');
  });

  it('a disk that is full gets its room, also when that can not be noted', async () => {
    const { w, s } = await chain();
    await s.minutes(9);
    const n = w.note();
    // It stood noted already, with a name that is none.
    w.write(w.name(), {
      ...n,
      use: { ...n.use!, step: 'done', drop: null },
      rid: ['../else', OLDER],
    });
    s.up('trial');
    s.side.view();
    s.fullDb = true;
    await s.minutes(1);
    expect(w.files()).toEqual([fileOf(A), fileOf(w.name())].sort());
    s.fullDb = false;
    await s.minutes(1);
    expect(w.note()).not.toHaveProperty('rid');
  });

  it('one that can not be read goes by itself', async () => {
    const { w, s } = await chain();
    w.db(OLDER).wrong = 11;
    await s.minutes(10);
    expect(w.files()).not.toContain(fileOf(OLDER));
    expect(w.errors).toEqual(['An older set is not read: SQLite 11']);
  });

  it('one that went away already is no news', async () => {
    const { w, s, first } = await chain();
    w.names.delete(fileOf(first));
    await s.minutes(10);
    expect(w.files()).toHaveLength(2);
    expect(w.errors).toEqual([]);
  });

  it('nothing is thrown away before that is noted', async () => {
    const s = await changed();
    await s.minutes(10);
    s.fullDb = true;
    s.side.forget();
    expect(s.w.files()).toHaveLength(2);
    s.fullDb = false;
    await s.minutes(1);
    expect(s.w.files()).toHaveLength(1);
  });

  it('whatever the note says: never the one in use, nor the one beside it', async () => {
    const s = await changed();
    s.w.older();
    const n = s.w.note();
    s.w.write(s.w.name(), { ...n, rid: [s.w.name(), A, OLDER, '../else'] });
    s.up('trial');
    await s.minutes(1);
    expect(s.w.files()).toEqual([fileOf(A), fileOf(s.w.name())].sort());
    expect(s.w.removed).not.toContain('../else.sqlite');
    expect(s.w.note()).not.toHaveProperty('rid');
  });

  it('a stop between writing it down and throwing it away: it goes later', async () => {
    const s = await changed();
    await s.minutes(10);
    const n = s.w.note();
    s.w.write(s.w.name(), { ...n, prev: null, rid: [A] });
    await s.again();
    await s.minutes(1);
    expect(s.w.files()).toHaveLength(1);
  });
});

describe('the own devices', () => {
  it('for a result Homey is asked for them, until it told them once', async () => {
    const w = new StartWorld().stand();
    w.now += READY_MS + 1;
    expect(await w.start()).toBe('expired');
    const s = new SideWorld(w);
    s.deaf = true;
    s.up('expired');
    const said = (): Promise<void> => new Promise(r => setImmediate(r));
    await said();
    expect(s.asked).toBe(1);
    await s.minutes(1);
    await said();
    expect(s.asked).toBe(2);
    s.deaf = false;
    for (let i = 0; i < 4; i++) {
      await s.minutes(1);
      await said();
    }
    expect(s.asked).toBe(3);
  });

  it('as Homey has them; not before it told them once', async () => {
    const s = new SideWorld(new StartWorld());
    const side = s.up('nothing');
    expect(() => side.own()).toThrow('Homey has not said yet');
    await Promise.resolve();
    await Promise.resolve();
    expect(side.own()).toMatchObject([
      { id: 'n-bat', kind: 'battery', powers: powers(2400, 800) },
    ]);
    expect(side.link).toBe(linkOwn);
    // None at all: there is nothing to wait for.
    const none = new SideWorld(new StartWorld());
    none.batteries = [];
    expect(none.up('nothing').own()).toEqual([]);
  });
});

describe('[S] may the change begin', () => {
  it('live, owed, or free', () => {
    const s = new SideWorld(new StartWorld());
    const side = s.up('nothing');
    expect(side.steers()).toBeNull();
    s.w.set('emsMode', 'live');
    expect(side.steers()).toBe('live');
    s.w.set('emsMode', 'shadow');
    s.holds = true;
    expect(side.steers()).toBe('owed');
    s.holds = false;
    for (const k of ['liveDue', 'groupRestore']) {
      s.w.db().meta.set(k, 'homey/-1500');
      expect(side.steers()).toBe('owed');
      s.w.db().meta.set(k, '');
    }
    expect(side.steers()).toBeNull();
    s.open = false;
    expect(side.steers()).toBeNull();
  });
});

it('whatever goes wrong in a minute, the app goes on', async () => {
  const s = await changed();
  s.w.db().meta.get = () => {
    throw new Error('malformed');
  };
  s.up('nothing');
  expect(s.w.errors).toEqual(['The back-up side: malformed']);
  await s.side.minute();
  expect(s.w.errors).toHaveLength(2);
});
