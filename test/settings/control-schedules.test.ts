import { describe, expect, it } from 'vitest';
import { nl, openSettings, type FakeEl } from './page-runner';
import {
  afterRowStored,
  applyControlRead,
  emptyControlWatch,
  type ControlWatchRecord,
} from '../../lib/diag/control-history';
import { controlSettingsFrom } from '../../lib/diag/control-settings';
import { isOwnCommand } from '../../lib/diag/control-periods';
import { readCadence } from '../../lib/diag/control-watch';
import type { DeviceDiag } from '../../lib/diag/diag-store';

/**
 * 0.5.2: tab Systeem, card Accu's, under the control settings: "Schema's
 * van de accu", the schedules the app read by itself, one entry per change.
 * The data is made by the app's own code, as it stores it.
 */

const AT = '2026-12-18T09:40:00.000Z';
const T = Date.parse(AT);
const HOUR = 3_600_000;

const device: DeviceDiag = {
  name: 'Thuisaccu',
  updatedAt: AT,
  inventory: null,
  registerWatch: null,
};

function fields(day: number, power = '4000'): Record<string, string> {
  const out: Record<string, string> = {
    EnergyManagement: '1',
    PeriodValidTimestamp: `2026-12-${String(day).padStart(2, '0')} 00:00:00`,
    MeterSN: 'SECRET-SN',
  };
  for (let i = 1; i <= 16; i++) {
    out[`PowerControlPeriod${i}`] =
      i <= 2
        ? `1,${i}:0,${i}:59,0,${power},1,100,10`
        : '0,0:0,0:0,1000,500,0,100,10';
  }
  return out;
}

function read(
  record: ControlWatchRecord,
  f: Record<string, string> | null,
  at: number,
  ms = 412
): ControlWatchRecord {
  const r =
    f === null
      ? controlSettingsFrom(null, new Date(at).toISOString())
      : controlSettingsFrom(
          {
            response: 'EnergycontrolparametersList',
            fields: f,
            responseKeys: [],
          },
          new Date(at).toISOString()
        );
  const a = applyControlRead(record, r, 'bat-1', { startMs: at, waitMs: ms });
  return a.sig === null ? a.record : afterRowStored(a.record, a.sig, 1);
}

function render(watches?: unknown): FakeEl {
  const s = openSettings();
  s.page.renderDevices(s.homey, { 'bat-1': device }, watches);
  return s.byId('devices');
}

const plain = (s: string): string => s.replace(/\u00a0/g, ' ');
// One entry per change: a fold with one line on top.
const entries = (box: FakeEl): FakeEl[] =>
  box.querySelectorAll('details').filter(d => d.className === 'sched');
const lines = (box: FakeEl): string[] =>
  box
    .querySelectorAll('div')
    .filter(d => d.className === 'per')
    .map(d => plain(d.textContent));

describe('Hulp, Systeem: the schedules of the battery', () => {
  it('none read yet: says when it will be (also an install from before 0.5.2)', () => {
    for (const watches of [undefined, null, {}, 'garbage', { 'bat-1': 7 }]) {
      const box = render(watches);
      expect(box.textContent).toContain(nl('settings.schedules.title'));
      expect(box.textContent).toContain(nl('settings.schedules.none'));
      // 0.5.6: the raw fields of the battery have a fold of their own.
      expect(
        box
          .querySelectorAll('details')
          .filter(d => !d.className.includes('ux4-raw'))
      ).toHaveLength(0);
    }
  });

  it('a list: one line per change, newest first; its periods behind a tap', () => {
    let r = read(emptyControlWatch(), fields(19), T);
    r = read(r, fields(20), T + 14 * HOUR, 380);
    r = read(r, fields(20), T + 15 * HOUR, 395);
    const box = render({ 'bat-1': r });
    const text = plain(box.textContent);
    expect(text).toMatch(
      /Laatst gelezen \S+ 19‑12 \d\d:\d\d \(antwoord in 395 ms\)\./
    );
    const heads = entries(box).map(d =>
      plain(d.querySelectorAll('summary')[0]!.textContent)
    );
    expect(heads).toHaveLength(2);
    expect(heads[0]).toMatch(
      /^\S+ 19‑12 \d\d:\d\d · geldig tot zo 20‑12 00:00$/
    );
    expect(heads[1]).toMatch(
      /^\S+ 18‑12 \d\d:\d\d · geldig tot za 19‑12 00:00$/
    );
    // Closed until tapped.
    expect(entries(box).map(d => d.open)).toEqual([false, false]);
    expect(text).toContain('Veranderd: geldig tot');
    expect(text).toContain(nl('settings.schedules.first'));
    // 0.5.8: the card above shows the newest schedule too; here the list.
    const listed = entries(box).flatMap(lines);
    expect(listed).toContain(
      '01:00–01:59 · Dal ◐ · laden tot 100 % · uit het net ≤ 4.000 W 1,1:0,1:59,0,4000,1,100,10'
    );
    // Only the active periods: 3–16 are not listed.
    expect(listed).toHaveLength(4);
    expect(text).not.toContain('0,0:0,0:0');
    expect(text).toContain(nl('settings.schedules.export'));
    // 0.6.3: the card Export stands above it now: no direction in the text.
    expect(nl('settings.schedules.export')).toContain(
      'bij Export op deze pagina'
    );
    expect(text).not.toContain('SECRET');
  });

  it('the newest 14 open, the rest folded', () => {
    let r = emptyControlWatch();
    for (let i = 0; i < 20; i++) {
      r = read(r, fields(19, String(1000 + i)), T + i * HOUR);
    }
    const box = render({ 'bat-1': r });
    const details = box
      .querySelectorAll('details')
      .filter(d => d.className !== 'sched')
      .filter(d => !d.className.includes('ux4-raw'))
      .filter(d => !d.className.includes('ctl-tech'))
      // 0.5.8: the card above folds the periods that are off.
      .filter(d => d.className !== 'per-off');
    expect(details).toHaveLength(1);
    expect(details[0]!.open).toBe(false);
    expect(details[0]!.querySelectorAll('summary')[0]!.textContent).toBe(
      'Eerder (6)'
    );
    expect(entries(box)).toHaveLength(20);
    expect(entries(details[0]!)).toHaveLength(6);
  });

  it('no answer: a line with the time and the last answer', () => {
    let r = read(emptyControlWatch(), fields(19), T);
    r = read(r, null, T + HOUR, 10_004);
    const box = render({ 'bat-1': r });
    const text = plain(box.textContent);
    expect(text).toMatch(
      /Geen antwoord van de accu \(\S+ 18‑12 \d\d:\d\d\)\. Laatste antwoord: \S+ 18‑12 \d\d:\d\d\./
    );
    expect(text).not.toContain('Laatst gelezen');
    // Not yet the pause of six hours (the intro names six hours since 0.6.1).
    expect(text).not.toContain('pas na zes uur opnieuw');
    // The schedule read before stays listed.
    expect(entries(box)).toHaveLength(1);
  });

  // 0.6.3: as readCadence: every hour while Live steers or on Sunpura AI.
  it('the texts say how often it is read', () => {
    expect(readCadence('homey', true).everyMs).toBe(HOUR);
    expect(readCadence('device').everyMs).toBe(HOUR);
    expect(readCadence('homey').everyMs).toBe(6 * HOUR);
    for (const key of ['ctlread.intro', 'schedules.none']) {
      expect(nl(`settings.${key}`)).toMatch(
        /elk uur zolang Live stuurt of de accu op Sunpura AI staat.{0,3}anders elke zes uur/
      );
    }
    expect(nl('settings.schedules.intro')).toContain(
      'Ook terwijl Live stuurt leest de app het elk uur'
    );
  });

  it('twice no answer: when it tries again; never an answer: no list', () => {
    let r = read(emptyControlWatch(), null, T, 10_000);
    r = read(r, null, T + HOUR, 10_000);
    r = { ...r, nextAt: new Date(T + 7 * HOUR).toISOString() };
    const box = render({ 'bat-1': r });
    const text = plain(box.textContent);
    expect(text).toContain('Geen antwoord van de accu');
    expect(text).not.toContain('Laatste antwoord');
    expect(text).toMatch(/pas na zes uur opnieuw \(\S+ 18‑12 \d\d:\d\d\)/);
    expect(entries(box)).toHaveLength(0);
    expect(text).not.toContain(nl('settings.schedules.export'));
  });

  it('an answer without a schedule says so', () => {
    const r = applyControlRead(
      emptyControlWatch(),
      controlSettingsFrom(
        {
          response: 'EnergycontrolparametersList',
          fields: {},
          responseKeys: [],
        },
        AT
      ),
      'bat-1',
      { startMs: T, waitMs: 80 }
    ).record;
    const text = plain(render({ 'bat-1': r }).textContent);
    expect(text).toMatch(
      /De accu antwoordde \(\S+ 18‑12 \d\d:\d\d\), maar zonder schema\./
    );
  });

  it('a change without active periods, and broken entries, do not break the card', () => {
    const r = read(emptyControlWatch(), fields(19), T);
    const broken = {
      ...r,
      changes: [
        { ...r.changes[0], active: 'x', changed: null },
        { at: 'no date' },
        null,
      ],
    };
    const box = render({ 'bat-1': broken });
    expect(box.textContent).toContain(nl('settings.schedules.no_periods'));
    expect(entries(box)).toHaveLength(1);
  });

  it('a second battery without a record says "not read yet" for itself', () => {
    const r = read(emptyControlWatch(), fields(19), T);
    const s = openSettings();
    s.page.renderDevices(
      s.homey,
      { 'bat-1': device, 'bat-2': { ...device, name: 'Accu schuur' } },
      { 'bat-1': r }
    );
    const text = s.byId('devices').textContent;
    expect(text.split(nl('settings.schedules.none'))).toHaveLength(2);
    expect(text).toContain('Laatst gelezen');
  });
});

// 0.6.1: the app's own command (P19): period 1 in mode 6, the rest off.
function own(power: string, day = 19): Record<string, string> {
  const out = fields(day);
  for (let i = 1; i <= 16; i++) {
    out[`PowerControlPeriod${i}`] =
      i === 1
        ? `1,0:0,23:59,${power},0,6,100,10`
        : '0,0:0,0:0,1000,500,0,100,10';
  }
  return out;
}

describe('Hulp, Systeem 0.6.1: the last schedule from Sunpura AI', () => {
  it('still on the battery: when seen, until when, how many periods', () => {
    const r = read(emptyControlWatch(), fields(19), T);
    const text = plain(render({ 'bat-1': r }).textContent);
    expect(text).toMatch(
      /Laatste schema van Sunpura AI: gezien \S+ 18‑12 \d\d:\d\d, geldig tot za 19‑12 00:00, 2 periodes\./
    );
    expect(text).not.toContain('Niet meer op de accu');
  });

  it('gone: since the first change after it, also past the list of 60', () => {
    let r = read(emptyControlWatch(), fields(19), T);
    for (let i = 1; i <= 65; i++) {
      r = read(r, own(String(-i)), T + i * HOUR);
    }
    expect(r.changes.some(c => c.at === new Date(T).toISOString())).toBe(false);
    const text = plain(render({ 'bat-1': r }).textContent);
    expect(text).toContain('Laatste schema van Sunpura AI: gezien');
    expect(text).toMatch(
      /Niet meer op de accu \(sinds \S+ \d\d‑12 \d\d:\d\d\); een opdracht van de app/
    );
  });

  it('none seen: says so once a schedule was read; nothing before', () => {
    const r = read(emptyControlWatch(), own('-800'), T);
    expect(plain(render({ 'bat-1': r }).textContent)).toContain(
      nl('settings.schedules.sunpura_never')
    );
    expect(render({ 'bat-1': {} }).textContent).not.toContain(
      nl('settings.schedules.sunpura_never')
    );
  });
});

describe("Hulp, Systeem 0.6.1: the app's own commands", () => {
  it('labelled, and two or more in a row folded into one line', () => {
    let r = read(emptyControlWatch(), fields(19), T);
    r = read(r, own('-1000'), T + HOUR);
    r = read(r, own('-1200'), T + 2 * HOUR);
    r = read(r, own('-900'), T + 3 * HOUR);
    const box = render({ 'bat-1': r });
    const groups = box
      .querySelectorAll('details')
      .filter(d => d.className === 'sched-own');
    expect(groups).toHaveLength(1);
    expect(groups[0]!.open).toBe(false);
    expect(
      plain(groups[0]!.querySelectorAll('summary')[0]!.textContent)
    ).toMatch(
      /^Opdrachten van de app \(3\) · \S+ 18‑12 \d\d:\d\d – \S+ 18‑12 \d\d:\d\d$/
    );
    expect(entries(groups[0]!)).toHaveLength(3);
    for (const e of entries(groups[0]!)) {
      expect(plain(e.querySelectorAll('summary')[0]!.textContent)).toContain(
        ' · opdracht van de app'
      );
    }
    // The Sunpura schedule stays a line of its own, not buried.
    const heads = entries(box).map(d =>
      plain(d.querySelectorAll('summary')[0]!.textContent)
    );
    expect(heads.filter(h => h.includes('opdracht van de app'))).toHaveLength(
      3
    );
    expect(heads[heads.length - 1]).not.toContain('opdracht van de app');
  });

  it('a single command: labelled, not folded', () => {
    let r = read(emptyControlWatch(), fields(19), T);
    r = read(r, own('-1000'), T + HOUR);
    const box = render({ 'bat-1': r });
    expect(
      box.querySelectorAll('details').filter(d => d.className === 'sched-own')
    ).toHaveLength(0);
    expect(plain(box.textContent)).toContain(' · opdracht van de app');
  });

  it('the page and control-periods.ts agree on what a command of the app is', () => {
    const s = openSettings();
    const cases: Array<Array<[string, string]>> = [
      [],
      [['PowerControlPeriod1', '1,0:0,23:59,-1200,0,6,100,10']],
      [['PowerControlPeriod1', '1, 0:0, 23:59, 0, 0, 6, 100, 10']],
      [['PowerControlPeriod1', '0,0:0,23:59,-1200,0,6,100,10']],
      [['PowerControlPeriod1', '1,0:0,6:59,0,4000,1,100,10']],
      [
        ['PowerControlPeriod1', '1,0:0,23:59,-1200,0,6,100,10'],
        ['PowerControlPeriod2', '1,17:0,21:0,0,4000,0,100,10'],
      ],
      [['PowerControlPeriod1', 'garbage']],
    ];
    for (const active of cases) {
      expect(s.page.ownCommandOf(active), JSON.stringify(active)).toBe(
        isOwnCommand(active)
      );
    }
  });
});
