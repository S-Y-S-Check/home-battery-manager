import { describe, expect, it } from 'vitest';
import { start } from './backup/app-world';

/**
 * 0.7.2: app.ts itself around the change to a back-up (`lib/backup`): the
 * change comes before everything else, and without one the app starts as it
 * always did; the side and the service get what they need of the app.
 */

describe('the change comes first', () => {
  it('and everything else of the app waits for it', async () => {
    const x = start({ plain: false, did: 'changed' });
    expect(x.line).toEqual(['change']);
    expect(x.changeDeps()).toMatchObject({
      dir: '/userdata',
      core: { KEEP: ['a'] },
      settings: x.homey.settings,
    });
    const { now, log, error } = x.changeDeps() as Record<string, () => number>;
    expect(Math.abs(now!() - Date.now())).toBeLessThan(5000);
    log!();
    error!();
    await x.letGo();
    expect(x.line).toEqual([
      'change',
      'side',
      'version',
      'begin run',
      'database',
      'plan',
      'back-up',
    ]);
    expect(x.sideDeps().did).toBe('changed');
  });

  it('nothing waits: the app starts in the same tick, as it always did', () => {
    const x = start();
    expect(x.line).toEqual(['side', 'version', 'begin run']);
    expect(x.sideDeps().did).toBe('nothing');
  });
});

describe('the side of the running app', () => {
  it('begins once the database is open and the plan runs, and looks every minute', async () => {
    const x = start();
    expect(x.side.begin).not.toHaveBeenCalled();
    await new Promise(resolve => setImmediate(resolve));
    expect(x.line.slice(-3)).toEqual(['database', 'plan', 'back-up']);
    expect(x.side.begin).toHaveBeenCalledTimes(1);
    expect(x.every.map(([, ms]) => ms)).toEqual([60_000]);
    x.every[0]![0]();
    expect(x.side.minute).toHaveBeenCalledTimes(1);
  });

  it('gets the settings, the clock and the core', () => {
    const { settings, now, core, log, error } = start().sideDeps();
    expect(settings.get('emsMode')).toBe('shadow');
    expect(Math.abs(now() - Date.now())).toBeLessThan(5000);
    expect(core).toEqual({ KEEP: ['a'] });
    log('x');
    error('x');
  });

  it('[S] and which battery the plan is for', () => {
    const x = start();
    const own = x.sideDeps().own as unknown as {
      made: { inUse: () => string | null };
    };
    const { inUse } = own.made;
    expect(inUse()).toBeNull();
    const plan = x.app as unknown as {
      shadowService: { batteryInUse: () => { id: string } } | null;
    };
    plan.shadowService!.batteryInUse = () => ({ id: 'SN2' });
    expect(inUse()).toBe('SN2');
    plan.shadowService = null;
    expect(inUse()).toBeNull();
  });

  it('[S] and whether another steering has the battery', () => {
    const x = start();
    const { other } = x.sideDeps();
    const app = x.app as unknown as {
      shadowService: { otherSteers: () => boolean } | null;
    };
    app.shadowService!.otherSteers = () => false;
    expect(other()).toBe(false);
    x.saved.emsNoOther = true;
    expect(other()).toBe(false);
    // "Ja, iets anders stuurt", or its switch is on.
    x.saved.emsNoOther = false;
    expect(other()).toBe(true);
    delete x.saved.emsNoOther;
    app.shadowService!.otherSteers = () => true;
    expect(other()).toBe(true);
    app.shadowService = null;
    expect(other()).toBe(false);
  });

  it('knows how the app runs', () => {
    const x = start();
    const { runs, holds, gone, storage, zone, lang, disk } = x.sideDeps();
    expect(runs()).toEqual({
      minuteMs: null,
      recording: true,
      ranMs: null,
      plan: false,
      code: null,
      off: false,
    });
    Object.assign(x.brief, { lastGoodTs: 120, enabled: false });
    Object.assign(x.status, {
      lastRunAt: 9,
      lastError: null,
      errorCode: null,
      plan: { rows: [1] },
    });
    x.saved.emsMode = 'off';
    expect(runs()).toEqual({
      minuteMs: 120_000,
      recording: false,
      ranMs: 9,
      plan: true,
      code: null,
      off: true,
    });
    // A plan of before a run that failed is no plan.
    Object.assign(x.status, { lastError: 'x', errorCode: 'no_grid' });
    expect(runs()).toMatchObject({ plan: false, code: 'no_grid' });
    Object.assign(x.status, { lastError: null, plan: { rows: [] } });
    expect(runs().plan).toBe(false);

    expect(holds()).toBe(false);
    const shadow = (
      x.app as unknown as { shadowService: { liveHolds: () => boolean } }
    ).shadowService;
    shadow.liveHolds = () => true;
    expect(holds()).toBe(true);

    expect(gone()).toEqual([]);
    x.status.staleDevices = [
      { name: 'Quiet', why: 'quiet' },
      { name: 'Meter', why: 'gone' },
      { name: 'Lamp', why: 'gone', hidden: true },
    ];
    expect(gone().map(d => d.name)).toEqual(['Meter', 'Lamp']);
    expect(storage()).toBe('the database');
    expect(zone()).toBe('Europe/Amsterdam');
    expect(lang()).toBe('nl');
    expect(disk).toEqual({ dir: '/userdata' });
    // Without them: nothing is known, and nothing goes wrong.
    Object.assign(x.app, { shadowService: null, recorderService: null });
    expect(runs()).toMatchObject({ minuteMs: null, ranMs: null, plan: false });
    expect(holds()).toBe(false);
    expect(gone()).toEqual([]);
    expect(storage()).toBeNull();
  });

  it('asks Homey for the own devices, and gives its messages along', async () => {
    const x = start();
    const { own, message } = x.sideDeps();
    const {
      devices: of,
      listed,
      now,
      error,
    } = (
      own as unknown as {
        made: {
          devices: (kind: string) => unknown[];
          listed: () => Promise<unknown>;
          now: () => number;
          error: (text: string) => void;
        };
      }
    ).made;
    expect(Math.abs(now() - Date.now())).toBeLessThan(5000);
    error('x');
    expect(x.app.error).toHaveBeenCalledWith('[backup]', 'x');
    expect(of('plug')).toEqual(['p']);
    expect(await listed()).toEqual({ a: { id: 'a' }, b: { id: 'b' } });
    await message('start', 'a text');
    expect(x.message).toHaveBeenCalledWith('start', 'a text');
  });
});

describe('the service of the page', () => {
  it('gets what it needs of the app', async () => {
    const x = start();
    x.app.startBackup();
    const app = x.app as unknown as { backup: unknown };
    expect(app.backup).toBe(x.service);
    const d = x.serviceDeps() as Record<string, (...a: unknown[]) => unknown>;
    expect(d).toMatchObject({
      dir: '/userdata',
      settings: x.homey.settings,
      side: x.side,
    });
    expect(d.storage!()).toBe('the database');
    x.recorder.storage = null; // not open (yet)
    expect(d.storage!()).toBeUndefined();
    expect(d.zone!()).toBe('Europe/Amsterdam');
    expect(d.version!()).toBe('0.7.2');
    expect(await d.homeyId!()).toBe('the-homey');
    expect(await d.deviceIds!()).toEqual(new Set(['a', 'b']));
    d.noteEvent!('made', { s: 1 });
    expect(x.recorder.noteEvent).toHaveBeenCalledWith('backup', 'made', {
      s: 1,
    });
    expect(Math.abs((d.now!() as number) - Date.now())).toBeLessThan(5000);
    d.log!('a');
    d.error!('b');
    expect(x.app.log).toHaveBeenCalledWith('[backup]', 'a');
    expect(x.app.error).toHaveBeenCalledWith('[backup]', 'b');
    Object.assign(x.app, { appVersion: () => null });
    expect(d.version!()).toBe('');
    const fn = (): void => undefined;
    d.later!(fn, 500);
    expect(x.later.at(-1)).toEqual([fn, 500]);
  });

  it('a Homey without SQLite has no back-up', () => {
    const x = start({ sqlite: false });
    x.app.startBackup();
    const d = x.serviceDeps() as { storage: () => unknown };
    expect(d.storage()).toBeNull();
  });

  it('it does not start: the app goes on', () => {
    const x = start();
    x.side.begin.mockImplementation(() => {
      throw new Error('no');
    });
    x.app.startBackup();
    expect((x.app as unknown as { backup: unknown }).backup).toBeNull();
    expect(x.app.error).toHaveBeenCalledWith(
      'The back-up did not start:',
      expect.anything()
    );
  });

  it('hears it when Homey warns the app', () => {
    const x = start();
    const warn = (
      x.app as unknown as {
        homeyWarned: (w: object, last: boolean) => void;
      }
    ).homeyWarned.bind(x.app);
    warn({ kind: 'cpu', count: 1, limit: 5, atMs: 0 }, false); // not there yet
    x.app.startBackup();
    warn({ kind: 'memory', count: null, limit: 5, atMs: 0 }, false);
    expect(x.service.warned.mock.calls).toEqual([['memory', null]]);
  });
});
