import { EventEmitter } from 'node:events';
import {
  existsSync,
  mkdtempSync,
  readFileSync,
  rmSync,
  writeFileSync,
} from 'node:fs';
import { tmpdir } from 'node:os';
import path from 'node:path';
import { afterEach, beforeEach, describe, expect, it, vi } from 'vitest';
import { readKept, RUNS_KEY, type Warning } from '../diag/restarts';
import { NOTE_FILE, RestartWatch, type Proc } from './restart-watch';

/**
 * 0.7.2: one run of the app after the other, on a real folder: what a run
 * leaves behind, and what the next one makes of it.
 */

let dir = '';
beforeEach(() => {
  dir = mkdtempSync(path.join(tmpdir(), 'hbm-stop-'));
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

const T0 = Date.parse('2026-12-28T10:00:00Z');

function homey() {
  const x = { now: T0, pid: 500, settings: {} as Record<string, unknown> };
  const start = (
    version = '0.7.2',
    live = true,
    before: (proc: EventEmitter) => void = () => undefined
  ) => {
    x.now += 60_000;
    x.pid += 40;
    const proc = Object.assign(new EventEmitter(), {
      pid: x.pid,
      ppid: 17,
    }) as unknown as Proc & EventEmitter;
    const timers: Array<() => void> = [];
    const warned: Array<[Warning, boolean]> = [];
    const error = vi.fn();
    const watch = new RestartWatch({
      userdataDir: dir,
      settings: () => ({
        get: k => x.settings[k] ?? null,
        set: (k, v) =>
          void (x.settings[k] = JSON.parse(JSON.stringify(v)) as unknown),
      }),
      now: () => x.now,
      uptimeS: () => (x.now - T0) / 1000 + 86_400,
      proc,
      later: fn => timers.push(fn),
      warned: (w, last) => void warned.push([w, last]),
      error,
    });
    before(proc);
    const begun = watch.begin(version, live);
    watch.listen();
    return { watch, proc, timers, warned, error, begun };
  };
  return { x, start };
}
const note = (): unknown =>
  existsSync(path.join(dir, NOTE_FILE))
    ? JSON.parse(readFileSync(path.join(dir, NOTE_FILE), 'utf8'))
    : null;

describe('the note a run leaves', () => {
  it('asked to stop: by the event, onUninit, or the end of the process', () => {
    const { start } = homey();
    const ways = [
      (a: ReturnType<typeof start>) => a.watch.stopping(),
      (a: ReturnType<typeof start>) => a.watch.end(),
      // As on 31-07-2026 (#451): no event at all, and exit code 1.
      (a: ReturnType<typeof start>) => a.proc.emit('exit', 1),
      (a: ReturnType<typeof start>) => {
        a.watch.stopping();
        a.watch.end();
        a.proc.emit('exit', 0);
      },
    ];
    start();
    for (const way of ways) {
      way(start());
      expect(start().begun!.how).toBe('asked');
    }
    expect(note()).toBeNull(); // read once
  });

  it('an error that ends it, also when Homey is told to stop after it', () => {
    const { start } = homey();
    const a = start();
    a.proc.emit(
      'uncaughtExceptionMonitor',
      new Error('x'),
      'uncaughtException'
    );
    a.watch.stopping();
    a.proc.emit('exit', 1);
    expect(start().begun!.how).toBe('crash');
  });

  // Makers in homey-apps-sdk-issues #259: "crashes most times it gets
  // restarted". Three restarts by the user were three errors, and Live went off.
  it('an error while the app is being stopped is no error of the app', () => {
    const { start } = homey();
    const sdk = (proc: EventEmitter): void =>
      ['SIGTERM', 'unhandledRejection'].forEach(e =>
        proc.on(e, () => undefined)
      );
    const words = [
      (a: ReturnType<typeof start>) => a.watch.stopping(), // `unload`
      (a: ReturnType<typeof start>) => a.proc.emit('SIGTERM'),
      (a: ReturnType<typeof start>) => a.proc.emit('disconnect'),
    ];
    start();
    for (const word of [...words, ...words]) {
      const a = start('0.7.2', true, sdk);
      word(a);
      a.proc.emit('unhandledRejection', new Error('x'));
      a.proc.emit('uncaughtExceptionMonitor', new Error('x'));
      a.proc.emit('exit', 1);
      expect(start().begun).toMatchObject({ how: 'asked', stopLive: false });
    }
  });

  it('a signal nobody listens to still ends the app as it did', () => {
    const { start } = homey();
    const a = start();
    expect(a.proc.listenerCount('SIGTERM')).toBe(0);
    const b = start('0.7.2', true, proc => proc.on('SIGTERM', () => undefined));
    expect(b.proc.listenerCount('SIGTERM')).toBe(2);
    b.watch.end();
    expect(b.proc.listenerCount('SIGTERM')).toBe(1);
  });

  it('a promise nobody caught, when Homey ends the app for it itself', () => {
    const { start } = homey();
    const a = start('0.7.2', true, proc => {
      proc.on('unhandledRejection', () => proc.emit('exit', 1));
    });
    a.proc.emit('unhandledRejection', new Error('x'));
    expect(start().begun!.how).toBe('crash');
    // Nobody listens: then this does not either, or Node.js would go on.
    const b = start();
    expect(b.proc.listenerCount('unhandledRejection')).toBe(0);
    a.watch.end();
    expect(a.proc.listenerCount('unhandledRejection')).toBe(1);
  });

  it('one error after the other: written once, as long as they come', () => {
    const { x, start } = homey();
    const a = start();
    const error = () => a.proc.emit('uncaughtExceptionMonitor', new Error('x'));
    error();
    x.now += 6000;
    error();
    expect(a.timers).toHaveLength(1);
    x.now += 4000;
    a.timers.shift()!();
    expect(note()).toMatchObject({ stop: { how: 'crash' } });
    x.now += 10_000;
    a.timers.shift()!();
    expect(note()).toEqual({});
    expect(a.timers).toHaveLength(0);
  });

  it('an error it survived is not the end', () => {
    const { x, start } = homey();
    const a = start();
    a.proc.emit('uncaughtExceptionMonitor', new Error('x'));
    x.now += 10_000;
    a.timers.forEach(f => f());
    expect(note()).toEqual({});
    x.now += 60_000;
    a.proc.emit('exit', 0);
    expect(start().begun!.how).toBe('asked');
  });

  it('nothing of the user is in it: the folder is open on the network', () => {
    const { start } = homey();
    const a = start();
    a.proc.emit(
      'uncaughtExceptionMonitor',
      new Error('connect ECONNREFUSED 192.168.1.20:8080')
    );
    a.watch.warning('memory', [{ count: 1, limit: 5 }]);
    const text = readFileSync(path.join(dir, NOTE_FILE), 'utf8');
    expect(text).toMatch(/^[\w{}[\]":,.]+$/);
    expect(text).not.toContain('192.168');
  });

  it('killed: no word, and that counts once this Homey told before', () => {
    const { x, start } = homey();
    start();
    expect(start().begun!.how).toBe('unknown');
    start().watch.end();
    expect(start().begun!.how).toBe('asked');
    // … of a restart by the user. And of its own? Its numbers begin again.
    const last = start();
    expect(last.begun).toMatchObject({ how: 'unknown', count: 0 });
    last.watch.end();
    x.pid = 200;
    expect(start().begun!.how).toBe('asked');
    expect(start().begun).toMatchObject({ how: 'gone', count: 1 });
    expect(start().begun).toMatchObject({ count: 2, stopLive: false });
    expect(start().begun).toMatchObject({ count: 3, stopLive: true });
  });
});

describe('was the run before in Live', () => {
  it('at its start, and after every change since', () => {
    const { start } = homey();
    const a = start('0.7.2', false);
    expect(a.begun!.last).toBeNull();
    const b = start('0.7.2', false);
    expect(b.begun!.last).toMatchObject({ version: '0.7.2', live: false });
    b.watch.mode(true);
    const c = start();
    expect(c.begun!.last).toMatchObject({ live: true });
    c.watch.mode(true);
    c.watch.tell(); // keeps the rest as it is
    c.watch.mode(false);
    expect(start().begun!.last).toMatchObject({ live: false });
  });

  it('not when it went off at that start for its stops', () => {
    const { start } = homey();
    for (let i = 0; i < 3; i++) {
      start().proc.emit('uncaughtExceptionMonitor', new Error('x'));
    }
    expect(start().begun!.stopLive).toBe(true);
    expect(start('0.7.2', false).begun!.last).toMatchObject({ live: false });
  });
});

describe('the warnings of Homey', () => {
  it('memwarn with count and limit, in both forms the docs know', () => {
    const { start } = homey();
    const a = start();
    a.watch.warning('memory', [{ count: 1, limit: 5 }]);
    a.watch.warning('memory', [4, 5]);
    a.watch.warning('cpu', []);
    expect(
      a.warned.map(([w, last]) => [w.kind, w.count, w.limit, last])
    ).toEqual([
      ['memory', 1, 5, false],
      ['memory', 4, 5, true],
      ['cpu', null, null, false],
    ]);
    expect(a.watch.view().warnings).toMatchObject([
      { kind: 'memory', n: 2, count: 4 },
      { kind: 'cpu', n: 1 },
    ]);
  });

  it('five in a row and then killed: the next run knows why', () => {
    const { start } = homey();
    start();
    const a = start();
    for (let i = 1; i <= 5; i++)
      a.watch.warning('memory', [{ count: i, limit: 5 }]);
    expect(start().begun).toMatchObject({ how: 'memory', count: 1 });
  });

  it('or ended in the ordinary way, right after them', () => {
    const { x, start } = homey();
    start();
    const five = (a: ReturnType<typeof start>) => {
      for (let i = 1; i <= 5; i++) {
        x.now += 10_000;
        a.watch.warning('cpu', [{ count: i, limit: 5 }]);
      }
    };
    const a = start();
    five(a);
    x.now += 10_000;
    a.proc.emit('exit', 1);
    const b = start();
    expect(b.begun).toMatchObject({ how: 'cpu', count: 1 });
    // The user, later on.
    five(b);
    x.now += 120_000;
    b.proc.emit('exit', 1);
    expect(start().begun).toMatchObject({ how: 'asked', count: 1 });
  });

  it('is told once a day, also over the restarts it causes', () => {
    const { x, start } = homey();
    expect(start().watch.tell()).toBe(true);
    expect(start().watch.tell()).toBe(false);
    x.now += 24 * 3_600_000;
    expect(start().watch.tell()).toBe(true);
  });
});

describe('nothing of it can stop the app', () => {
  it('no folder, no uptime, broken settings, a broken note', () => {
    const { x, start } = homey();
    writeFileSync(path.join(dir, NOTE_FILE), '{"stop":');
    expect(start().begun!.how).toBe('first');
    rmSync(dir, { recursive: true, force: true });
    const a = start();
    expect(() => {
      a.watch.stopping();
      a.watch.warning('cpu', [null]);
      a.watch.end();
    }).not.toThrow();
    x.settings[RUNS_KEY] = 'x';
    expect(start().begun!.how).toBe('first');
    const broken = new RestartWatch({
      userdataDir: dir,
      settings: () => {
        throw new Error('no settings');
      },
      now: () => T0,
      uptimeS: () => {
        throw new Error('ENOENT /proc/uptime');
      },
      proc: {
        pid: 1,
        ppid: 0,
        on: () => {
          throw new Error('no');
        },
        prependListener: () => undefined,
        listenerCount: () => {
          throw new Error('no');
        },
        removeListener: () => undefined,
      },
      later: () => undefined,
      error: () => undefined,
    });
    expect(broken.begin('0.7.2', true)).toBeNull();
    expect(() => broken.listen()).not.toThrow();
    expect(broken.tell()).toBe(false);
    expect(broken.view()).toEqual({ ends: [], tells: null, warnings: [] });
  });

  it('a Homey that cannot tell how long it runs', () => {
    const x = homey();
    x.start();
    const kept = readKept(x.x.settings[RUNS_KEY]);
    expect(kept.run).toMatchObject({ pid: 540, bootMs: T0 - 86_400_000 });
  });

  it('listens to nothing any more after onUninit', () => {
    const { start } = homey();
    const a = start();
    expect(a.proc.listenerCount('exit')).toBe(1);
    a.watch.end();
    expect(a.proc.listenerCount('exit')).toBe(0);
    expect(a.proc.listenerCount('uncaughtExceptionMonitor')).toBe(0);
  });
});
