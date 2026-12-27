import { readFileSync } from 'node:fs';
import path from 'node:path';
import { APP_NAME } from '../app-name';
import { describe, expect, it } from 'vitest';
import type { StartReport } from '../recorder/service';
import type { SelfTestResult } from './self-test';
import {
  databaseProblems,
  parseAppStart,
  selfTestPassed,
  selfTestProblems,
  startNoticeReason,
  startNoticeText,
} from './start-notice';

const begin = (lang: string): string =>
  (
    JSON.parse(
      readFileSync(path.join(__dirname, `../../locales/${lang}.json`), 'utf8')
    ) as { settings: { firststeps: { title_begin: string } } }
  ).settings.firststeps.title_begin;

const goodDb: StartReport = {
  layer: 1,
  location: '/userdata/x',
  attempts: [],
  journalMode: 'wal',
  error: null,
  webApi: {
    ok: true,
    devices: 95,
    error: null,
    localUrl: 'http://127.0.0.1:4859',
    checkedAt: 0,
  },
};

const base = {
  previous: { at: '2026-12-04T10:01:19Z', appVersion: '0.2.8' },
  appVersion: '0.2.8',
  selfTestOk: true,
  database: goodDb,
  databaseFailure: null,
};

describe('startNoticeReason', () => {
  // Every Friday and Saturday 11:01 (NUC backup restarts Homey): silent.
  it('stays off the timeline for a plain restart of the same version', () => {
    expect(startNoticeReason(base)).toBeNull();
  });

  it('reports an update', () => {
    expect(
      startNoticeReason({
        ...base,
        previous: { at: 'x', appVersion: '0.2.7' },
      })
    ).toBe('new_version');
  });

  it('reports the first start', () => {
    expect(startNoticeReason({ ...base, previous: null })).toBe('first_start');
  });

  it('reports a start with a problem, even on the same version', () => {
    expect(startNoticeReason({ ...base, selfTestOk: false })).toBe('problem');
    expect(startNoticeReason({ ...base, database: null })).toBe('problem');
    expect(startNoticeReason({ ...base, databaseFailure: 'open: x' })).toBe(
      'problem'
    );
    expect(
      startNoticeReason({
        ...base,
        database: {
          ...goodDb,
          webApi: { ...goodDb.webApi, ok: false },
        },
      })
    ).toBe('problem');
    expect(
      startNoticeReason({ ...base, database: { ...goodDb, layer: null } })
    ).toBe('problem');
  });
});

const selfTest = (over: Partial<SelfTestResult> = {}): SelfTestResult => ({
  at: 'x',
  appVersion: '0.3.7',
  homey: { version: '13.5.4', platform: 'local', platformVersion: 2 },
  node: { version: 'v22.23.5', major: 22 },
  memory: {
    source: 'v8',
    rssMb: null,
    heapUsedMb: 8,
    heapTotalMb: 12,
    externalMb: null,
    maxRssMb: 150,
  },
  userdata: {
    ok: true,
    ms: 2,
    markerSince: 'x',
    markerIsNew: false,
    error: null,
  },
  sqlite: {
    available: true,
    ok: true,
    version: '3.54.1',
    loader: 'x',
    error: null,
  },
  webAssembly: true,
  errors: [],
  ...over,
});

describe('self test on the timeline (0.3.7)', () => {
  // Homey Self-hosted Server: memoryUsage() always fails, V8 stands in.
  it('does not count the known memoryUsage failure as a problem', () => {
    const r = selfTest({ errors: ['memoryUsage: ENOENT'] });
    expect(selfTestPassed(r)).toBe(true);
    expect(selfTestProblems(r, 'nl')).toEqual([]);
  });

  it('does count it when there is no memory reading at all', () => {
    const r = selfTest({ memory: null, errors: ['memoryUsage: ENOENT'] });
    expect(selfTestPassed(r)).toBe(false);
    expect(selfTestProblems(r, 'nl')).toEqual(['de zelftest']);
  });

  it('names failing storage and SQLite in plain words', () => {
    const r = selfTest({
      userdata: { ...selfTest().userdata, ok: false },
      sqlite: { ...selfTest().sqlite, ok: false },
    });
    expect(selfTestProblems(r, 'nl')).toEqual([
      'de opslag van de app (/userdata)',
      'de database (SQLite)',
    ]);
  });

  it('names a failing database or Web API', () => {
    expect(databaseProblems(goodDb, null, 'nl')).toEqual([]);
    expect(databaseProblems(null, 'open: x', 'nl')).toEqual(['de database']);
    expect(
      databaseProblems(
        { ...goodDb, webApi: { ...goodDb.webApi, ok: false } },
        null,
        'en'
      )
    ).toEqual(['the link with Homey (Web API)']);
  });
});

describe('startNoticeText (0.3.7)', () => {
  const common = {
    previous: { at: 'x', appVersion: '0.3.6' },
    appVersion: '0.3.7',
    devices: 95,
    problems: [],
    language: 'nl',
  };

  it('says in one short line that it was updated (0.4.21), and on a first start that all works', () => {
    expect(startNoticeText({ ...common, reason: 'new_version' })).toBe(
      `${APP_NAME.nl} is bijgewerkt naar versie 0.3.7 en draait weer.`
    );
    expect(
      startNoticeText({
        ...common,
        reason: 'first_start',
        devices: null,
        language: 'en',
      })
    ).toBe(
      `${APP_NAME.en} 0.3.7 has started and everything works: storage, database and the link with Homey.`
    );
  });

  // 0.7.2: nothing led a new user to the page of the app.
  it('just installed, no battery yet: what to do now, and where', () => {
    const text = (language: string, devices: number | null = 12): string =>
      startNoticeText({
        ...common,
        reason: 'first_start',
        previous: null,
        batteries: 0,
        devices,
        language,
      });
    expect(text('nl')).toBe(
      `${APP_NAME.nl} 0.3.7 is gestart en alles werkt. Voeg nu je accu toe in Homey: Apparaten, +, ${APP_NAME.nl}. Open daarna de instellingen van de app: Meer, Apps, ${APP_NAME.nl}. Daar wijst “Begin hier” de weg.`
    );
    expect(text('en')).toBe(
      `${APP_NAME.en} 0.3.7 has started and everything works. Now add your battery in Homey: Devices, +, ${APP_NAME.en}. Then open the settings of the app: More, Apps, ${APP_NAME.en}. There “Start here” shows the way.`
    );
    // The name of the card, as it stands on the page.
    expect(text('nl')).toContain(`“${begin('nl')}”`);
    expect(text('en')).toContain(`“${begin('en')}”`);
    // Homey 13.7.1: the user shared nothing with the app.
    expect(text('nl', 0)).toMatch(
      / De app mag nog geen apparaten zien: kies ze in Homey, .*onder Apprechten\.$/
    );
    // A battery is there: the app lost its memory of the last start.
    expect(
      startNoticeText({ ...common, reason: 'first_start', batteries: 1 })
    ).toMatch(/alles werkt: opslag, database en de koppeling met Homey/);
  });

  it('names what does not work', () => {
    expect(
      startNoticeText({
        ...common,
        reason: 'problem',
        problems: ['de database'],
      })
    ).toBe(
      `${APP_NAME.nl} 0.3.7 is gestart, maar de database werkt niet. Kijk bij Hulp, Systeem in de instellingen van de app.`
    );
    expect(
      startNoticeText({ ...common, reason: 'problem', language: 'en' })
    ).toContain('something does not work; what exactly is not known.');
  });
});

describe('parseAppStart', () => {
  it('reads what setAppStart stored', () => {
    expect(parseAppStart({ at: 't', appVersion: '0.2.7' })).toEqual({
      at: 't',
      appVersion: '0.2.7',
    });
    expect(parseAppStart({ at: 't', appVersion: null })).toEqual({
      at: 't',
      appVersion: null,
    });
  });

  it('gives null for nothing or rubbish', () => {
    expect(parseAppStart(undefined)).toBeNull();
    expect(parseAppStart(null)).toBeNull();
    expect(parseAppStart('x')).toBeNull();
    expect(parseAppStart([])).toBeNull();
    expect(parseAppStart({ appVersion: '0.2.7' })).toBeNull();
  });
});
