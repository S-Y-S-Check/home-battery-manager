import { describe, expect, it } from 'vitest';
import { messageHead } from '../app-name';
import type { DeviceSnapshot } from '../webapi/devices';
import {
  AWAY_HINT_MS,
  awayDevices,
  lastMeasuredMs,
  newestUpdateMs,
  newPlugMessageText,
  QUIET_MS,
  readIds,
  readSeen,
  readTold,
  replaceHints,
  seenStep,
  staleDevices,
  staleEpisodes,
  staleMessageText,
  staleScope,
  swapHints,
  TELL_AGAIN_MS,
  trackUnavailable,
  UNAVAILABLE_MS,
  type StaleDevice,
} from './stale-devices';

const H = 3_600_000;
const NOW = Date.UTC(2026, 11, 21, 12, 0);
const iso = (ms: number): string => new Date(ms).toISOString();

function dev(
  id: string,
  updated: Array<number | null>,
  over: Partial<DeviceSnapshot> = {}
): DeviceSnapshot {
  const caps = ['measure_power', 'meter_power', 'measure_voltage'];
  return {
    id,
    name: `Stekker ${id}`,
    zoneId: null,
    className: 'socket',
    driverId: 'homey:app:com.tuya.zigbee:plug',
    available: true,
    capabilities: Object.fromEntries(
      updated.map((u, i) => [
        caps[i]!,
        {
          id: caps[i]!,
          type: 'number' as const,
          title: caps[i]!,
          units: 'W',
          // A plug that draws something: a quiet 0 W is "off", see restsOff.
          value: 35,
          getable: true,
          lastUpdated: u === null ? null : iso(u),
        },
      ])
    ),
    ...over,
  };
}

const scopeOf = (map: Record<string, boolean>) =>
  new Map<string, boolean>(Object.entries(map));

describe('newestUpdateMs', () => {
  it('takes the newest value over all capabilities; null without one', () => {
    expect(newestUpdateMs(dev('a', [NOW - 5 * H, NOW - H, null]))).toBe(
      NOW - H
    );
    expect(newestUpdateMs(dev('a', [null, null]))).toBeNull();
  });
});

describe('lastMeasuredMs (0.7.8)', () => {
  const cap = (id: string, value: unknown, at: number) => ({
    [id]: {
      id,
      type: 'string' as const,
      title: id,
      units: null,
      value,
      getable: true,
      lastUpdated: iso(at),
    },
  });

  it('the readings, not why the plug cannot be reached', () => {
    const d = dev('a', [NOW - 5 * H, NOW - H]);
    const all = {
      ...d.capabilities,
      ...cap('connection_error', 'TIMEOUT', NOW),
      ...cap('alarm_connectivity', true, NOW),
    };
    expect(lastMeasuredMs({ ...d, capabilities: all })).toBe(NOW - H);
    expect(newestUpdateMs({ ...d, capabilities: all })).toBe(NOW);
  });

  it('an emptied value is no reading; without readings by all it has', () => {
    const empty = {
      ...dev('a', []),
      capabilities: cap('measure_power', null, NOW),
    };
    expect(lastMeasuredMs(empty)).toBe(NOW);
    const both = {
      ...empty,
      capabilities: {
        ...empty.capabilities,
        ...cap('meter_power', 5, NOW - H),
      },
    };
    expect(lastMeasuredMs(both)).toBe(NOW - H);
    const only = { ...dev('a', []), capabilities: cap('onoff', true, NOW - H) };
    expect(lastMeasuredMs(only)).toBe(NOW - H);
  });
});

describe('awayDevices (0.7.8)', () => {
  it('watched and out of reach for ten minutes to an hour', () => {
    const off = (id: string) => dev(id, [NOW - H], { available: false });
    const list = [off('a'), off('b'), off('c'), off('other'), dev('d', [NOW])];
    const scope = scopeOf({ a: true, b: false, c: false, d: false });
    const since = {
      a: NOW - AWAY_HINT_MS,
      b: NOW - AWAY_HINT_MS + 1,
      c: NOW - UNAVAILABLE_MS, // told about by staleDevices
      other: NOW - AWAY_HINT_MS,
      d: NOW - AWAY_HINT_MS,
    };
    const got = awayDevices(list, scope, since, NOW);
    expect(got).toEqual([
      {
        id: 'a',
        name: 'Stekker a',
        since: NOW - AWAY_HINT_MS,
        why: 'unavailable',
        important: true,
      },
    ]);
    expect(replaceHints(['n'], { n: NOW - 2 * H }, got)).toEqual([
      { id: 'n', oldId: 'a', oldName: 'Stekker a' },
    ]);
  });
});

describe('trackUnavailable', () => {
  it('keeps the first moment, drops devices that are back or gone', () => {
    const off = dev('a', [NOW], { available: false });
    const first = trackUnavailable({}, [off, dev('b', [NOW])], NOW);
    expect(first).toEqual({ a: NOW });
    const later = trackUnavailable(first, [off], NOW + 2 * H);
    expect(later).toEqual({ a: NOW });
    expect(trackUnavailable(later, [dev('a', [NOW])], NOW + 3 * H)).toEqual({});
    expect(trackUnavailable(later, [], NOW + 3 * H)).toEqual({});
  });
});

describe('staleScope', () => {
  it('recorded plugs are not important; roles and group are; hidden and the battery out', () => {
    const scope = staleScope({
      recorded: ['p1', 'p2', 'g1'],
      roles: ['meter'],
      group: ['g1'],
      skip: new Set(['p2']),
      batteryId: 'bat',
    });
    expect([...scope.entries()].sort()).toEqual([
      ['g1', true],
      ['meter', true],
      ['p1', false],
    ]);
    expect(
      staleScope({
        recorded: [],
        roles: ['bat'],
        group: [],
        skip: new Set(),
        batteryId: 'bat',
      }).size
    ).toBe(0);
  });
});

describe('staleDevices (A)', () => {
  const scope = scopeOf({ a: false, b: true, c: false, d: false });

  it('unavailable for an hour or more, or no new value for 48 hours', () => {
    const list = staleDevices(
      [
        dev('a', [NOW - 10 * H], { available: false }),
        dev('b', [NOW - QUIET_MS - 1, NOW - QUIET_MS - H]),
        dev('c', [NOW - QUIET_MS + H]),
        dev('d', [NOW], { available: false }),
        dev('x', [NOW - 100 * H]), // not watched
      ],
      scope,
      { a: NOW - UNAVAILABLE_MS, d: NOW - UNAVAILABLE_MS + 1 },
      NOW
    );
    expect(list).toEqual([
      {
        id: 'a',
        name: 'Stekker a',
        since: NOW - UNAVAILABLE_MS,
        why: 'unavailable',
        important: false,
      },
      {
        id: 'b',
        name: 'Stekker b',
        since: NOW - QUIET_MS - 1,
        why: 'quiet',
        important: true,
      },
    ]);
  });

  it('quiet but switched off or at 0 W: not stopped (only unavailable counts)', () => {
    const quiet = NOW - QUIET_MS - H;
    const at0 = dev('a', [quiet]);
    at0.capabilities.measure_power!.value = 0;
    const off = dev('b', [quiet], {});
    off.capabilities.onoff = {
      ...off.capabilities.measure_power!,
      id: 'onoff',
      type: 'boolean',
      value: false,
    };
    const offGone = dev('c', [quiet], { available: false });
    offGone.capabilities.measure_power!.value = 0;
    expect(
      staleDevices(
        [at0, off, offGone],
        scopeOf({ a: true, b: true, c: true }),
        { c: NOW - UNAVAILABLE_MS },
        NOW
      ).map(d => [d.id, d.why])
    ).toEqual([['c', 'unavailable']]);
  });

  it('a device without any time stamp is not judged; own battery and panels never', () => {
    const own = (id: string, driver: string): DeviceSnapshot =>
      dev(id, [NOW - 100 * H], {
        driverId: `homey:app:nl.syscheck.ems:${driver}`,
      });
    expect(
      staleDevices(
        [
          dev('a', [null]),
          own('b', 'battery'),
          own('c', 'pv'),
          own('d', 'plug'),
        ],
        scopeOf({ a: false, b: true, c: true, d: false }),
        {},
        NOW
      ).map(d => d.id)
    ).toEqual(['d']);
  });
});

describe('staleEpisodes (A): one message per device per episode', () => {
  const stale = (id: string, important: boolean): StaleDevice => ({
    id,
    name: id,
    since: NOW - 2 * H,
    why: 'unavailable',
    important,
  });

  it('tells once, keeps it while stopped, again after a fresh value', () => {
    const devices = [dev('a', [NOW], { available: false })];
    const one = staleEpisodes({}, [stale('a', true)], devices, false, NOW);
    expect(one.send.map(d => d.id)).toEqual(['a']);
    expect(one.notified).toEqual({ a: NOW });
    const T = NOW + 2 * TELL_AGAIN_MS;
    const two = staleEpisodes(
      one.notified,
      [stale('a', true)],
      devices,
      false,
      T
    );
    expect(two.send).toEqual([]);
    // After a restart the hour starts again: still unavailable, kept.
    const restart = staleEpisodes(two.notified, [], devices, false, T);
    expect(restart.notified).toEqual({ a: NOW });
    // Back with fresh values a day after the message: the episode ends.
    const back = staleEpisodes(restart.notified, [], [dev('a', [T])], false, T);
    expect(back.notified).toEqual({});
    expect(
      staleEpisodes(back.notified, [stale('a', true)], devices, false, T).send
    ).toHaveLength(1);
  });

  it('a device that drops out again and again: at most one message a day', () => {
    const devices = [dev('a', [NOW], { available: false })];
    let told = staleEpisodes({}, [stale('a', true)], devices, false, NOW);
    let sent = told.send.length;
    // Each 75 minutes: back for one run, then an hour away again.
    for (let k = 1; k <= 19; k++) {
      const t = NOW + k * 75 * 60_000;
      const back = staleEpisodes(told.notified, [], [dev('a', [t])], false, t);
      told = staleEpisodes(
        back.notified,
        [stale('a', true)],
        devices,
        false,
        t + 70 * 60_000
      );
      sent += told.send.length;
    }
    expect(sent).toBe(1);
    // A day after the message it is told again.
    const t = NOW + TELL_AGAIN_MS + H;
    const back = staleEpisodes(told.notified, [], [dev('a', [t])], false, t);
    expect(
      staleEpisodes(back.notified, [stale('a', true)], devices, false, t).send
    ).toHaveLength(1);
  });

  it('plugs without a role or group only with "staleAll", and then still once', () => {
    const r = staleEpisodes({}, [stale('p', false)], [], false, NOW);
    expect(r).toEqual({ send: [], notified: {} });
    const all = staleEpisodes(r.notified, [stale('p', false)], [], true, NOW);
    expect(all.send.map(d => d.id)).toEqual(['p']);
    expect(
      staleEpisodes(all.notified, [stale('p', false)], [], true, NOW).send
    ).toEqual([]);
  });
});

describe('messages, in Dutch and English', () => {
  const d: StaleDevice = {
    id: 'a',
    name: 'Wasmachine',
    since: Date.UTC(2026, 11, 21, 7, 2),
    why: 'quiet',
    important: true,
  };

  it('says the device and since when, in the time of Homey', () => {
    expect(staleMessageText(d, 'Europe/Amsterdam')).toBe(
      `${messageHead()}Wasmachine meet sinds maandag 21-12 om 08:02 niets meer. Staat de stekker uit of is hij buiten bereik?`
    );
    expect(staleMessageText(d, 'Europe/Amsterdam', 'en')).toBe(
      `${messageHead(null, 'en')}There has been no reading from Wasmachine since Monday 21-12 at 08:02. Is the plug switched off or out of range?`
    );
  });

  it('a new plug, one or more', () => {
    expect(newPlugMessageText(['Droger'])).toContain(
      'Nieuwe stekker in Homey: Droger. Kies bij Inzicht, Apparaten voor Opnemen'
    );
    expect(newPlugMessageText(['Droger', 'Boiler'], 'en')).toContain(
      'New plugs in Homey: Droger and Boiler. Choose Record under Insight, Devices'
    );
  });
});

describe('seenStep (C): which plugs are new', () => {
  const plugs = [dev('a', [NOW]), dev('b', [NOW])];

  it('the first time all plugs of now are known: nothing is new', () => {
    expect(seenStep(null, plugs, NOW)).toEqual({
      seen: { a: 0, b: 0 },
      added: [],
    });
  });

  it('a plug that appears later is new once, with the moment', () => {
    const r = seenStep({ a: 0 }, plugs, NOW);
    expect(r).toEqual({ seen: { a: 0, b: NOW }, added: ['b'] });
    expect(seenStep(r.seen, plugs, NOW + H).added).toEqual([]);
  });

  it('no plugs (meters, copies, sources) and an empty answer change nothing', () => {
    const meter = dev('m', [NOW], { className: 'sensor' });
    delete (meter.capabilities as Record<string, unknown>).measure_power;
    const sun = dev('s', [NOW], { className: 'solarpanel' });
    expect(seenStep({}, [meter, sun], NOW).added).toEqual([]);
    expect(seenStep({ a: 5 }, [], NOW)).toEqual({ seen: { a: 5 }, added: [] });
  });

  it('0.7.1: a plug that leaves Homey and comes back is not a new one', () => {
    // Out of the list the app gets (the user hid it, or its app was gone), and
    // back: the message said that it was gone, so no "new plug" after it.
    const away = seenStep({ a: 0, b: 5 }, [plugs[0]!], NOW);
    expect(away).toEqual({ seen: { a: 0, b: 5 }, added: [] });
    expect(seenStep(away.seen, plugs, NOW + 30 * 24 * H)).toEqual({
      seen: { a: 0, b: 5 },
      added: [],
    });
  });

  it('reads only well-formed stored lists', () => {
    expect(readSeen(null)).toBeNull();
    expect(readSeen('nonsense')).toBeNull();
    expect(readSeen('[1]')).toBeNull();
    expect(readSeen('{"a":1,"b":"x"}')).toEqual({ a: 1 });
    expect(readIds(null)).toEqual([]);
    expect(readIds('{"a":1}')).toEqual([]);
    expect(readIds('["a",3]')).toEqual(['a']);
    // The told list: the old list of ids counts as told now.
    expect(readTold('["a",3]', NOW)).toEqual({ a: NOW });
    expect(readTold('{"a":5,"b":"x"}', NOW)).toEqual({ a: 5 });
    expect(readTold(null, NOW)).toEqual({});
    expect(readTold('nonsense', NOW)).toEqual({});
  });
});

describe('replaceHints (C): "Vervangt dit …?"', () => {
  const old = (id: string, since: number): StaleDevice => ({
    id,
    name: id,
    since,
    why: 'unavailable',
    important: false,
  });

  it('the closest device that stopped up to 7 days before, or a day after', () => {
    const seen = { n: NOW, m: 0, k: NOW };
    expect(
      replaceHints(['n', 'm'], seen, [
        old('far', NOW - 8 * 24 * H),
        old('week', NOW - 6 * 24 * H),
        old('day', NOW - 24 * H),
      ])
    ).toEqual([{ id: 'n', oldId: 'day', oldName: 'day' }]);
    // A plug that stopped a few hours after the new one appeared.
    expect(replaceHints(['k'], seen, [old('late', NOW + 5 * H)])).toEqual([
      { id: 'k', oldId: 'late', oldName: 'late' },
    ]);
    expect(replaceHints(['k'], seen, [old('later', NOW + 25 * H)])).toEqual([]);
  });

  // Found in the review of 0.7.8: it offered the grid meter for a washer's plug.
  it('0.7.8: a short outage of another one does not take the place', () => {
    const M = 60_000;
    const seen = { n: NOW };
    const names = (stale: StaleDevice[], away: StaleDevice[]) =>
      swapHints(['n'], seen, stale, away).map(h => h.oldId);
    const washer = old('washer', NOW - 3 * H);
    expect(names([washer], [])).toEqual(['washer']);
    expect(names([washer], [old('p1', NOW + 50 * M)])).toEqual(['washer']);
    expect(names([], [old('p1', NOW + 50 * M)])).toEqual([]);
    // The plug that is swapped now, while another one is long gone.
    expect(names([washer], [old('battery', NOW - 6 * M)])).toEqual(['battery']);
    // The new one was added to Homey first.
    expect(names([], [old('battery', NOW + 20 * M)])).toEqual(['battery']);
  });

  // 0.7.2: it is still there; a new plug has nothing to take over from it.
  it('not a device that is only not shared with the app', () => {
    const gone = { ...old('p1', NOW - 24 * H), why: 'gone' as const };
    expect(replaceHints(['n'], { n: NOW }, [gone])).toHaveLength(1);
    expect(
      replaceHints(['n'], { n: NOW }, [{ ...gone, hidden: true }])
    ).toEqual([]);
  });
});
