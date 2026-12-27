import { describe, expect, it } from 'vitest';
import type { SunView } from '../../lib/ems/sun-hold-run';
import { nl, openSettings, type SettingsPage } from './page-runner';

/**
 * 0.6.7 (M8): "Zon opslaan tijdens wachten" on the page: the choice on tab
 * Sturing en schema, the card Nu, and the log on tab Systeem.
 */
const plain = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/[\u2060]/g, '');
const T = (k: string): string => nl(`settings.sunhold.${k}`);
const AT = Date.parse('2027-04-10T10:00:00Z');

const VIEW: SunView = {
  on: true,
  blocked: false,
  phase: 'on',
  paper: false,
  sinceMs: AT,
  hour: 1,
  rows: [
    {
      on: AT,
      off: null,
      w: 612,
      soc: 50,
      soc2: 53,
      why: null,
      in: 412,
      out: 0,
      exp: 9,
    },
    {
      on: AT - 7_200_000,
      off: AT - 3_600_000,
      w: 233,
      soc: 48,
      soc2: 50,
      why: 'short',
      in: 230,
      out: 21,
      exp: 12,
      p: 1,
    },
  ],
  days: [{ date: '2027-04-10', exp: 140, in: 642, out: 21, n: 2, held: 330 }],
};
const status = (sun?: Partial<SunView>, mode = 'live'): object => ({
  lastRunAt: AT,
  last: { a0: 'HOLD', soc: 52, soc0: 52, res: 30, min: 10 },
  steer: {
    mode,
    selfMode: 'self',
    live: { active: mode === 'live', interlock: { ok: true, reasons: [] } },
    ...(sun ? { sun: { ...VIEW, ...sun } } : {}),
  },
});

function steer(s: SettingsPage, st: object): string {
  s.page.renderSteer(s.homey, st);
  const line = s.byId('sunHoldNow');
  return line.hidden ? '' : plain(line.textContent);
}

describe('the choice on tab Sturing', () => {
  it('shows what is saved, and saves a tick at once', () => {
    const s = openSettings();
    s.page.loadSunHold(s.homey);
    const box = s.byId('emsSunHold');
    expect(box.checked).toBe(false);
    s.settings.emsSunHold = true;
    s.page.loadSunHold(s.homey);
    expect(box.checked).toBe(true);
    s.page.wireSteer(s.homey);
    box.checked = false;
    box.dispatchEvent({ type: 'change' });
    expect(s.settings.emsSunHold).toBe(false);
  });

  it('says what it does now, only while it does', () => {
    const s = openSettings();
    expect(steer(s, status())).toBe('');
    expect(steer(s, status({ phase: 'idle' }))).toBe('');
    expect(steer(s, status({}))).toMatch(
      /^Nu: de accu wacht, maar slaat zon op \(sinds \d\d:00\)\.$/
    );
    expect(steer(s, status({ paper: true }, 'shadow'))).toMatch(
      /^Op papier \(Schaduw\)/
    );
    expect(steer(s, status({ blocked: true, phase: 'idle' }))).toBe(
      T('blocked')
    );
  });
});

describe('the card Nu', () => {
  const now = (st: object): string => {
    const s = openSettings();
    return plain(s.page.nowCard(s.homey, { status: st }).textContent);
  };
  it('holds, but stores the sun', () => {
    // Once: behind the action, not again behind "De app stuurt:".
    expect(
      now(status({})).split('wacht, maar slaat zon op die over is')
    ).toHaveLength(2);
    expect(now(status({ paper: true }, 'shadow'))).toContain(
      'zou nu zon opslaan'
    );
    expect(now(status())).not.toContain('zon op');
    expect(now(status({ phase: 'back' }))).not.toContain('zon op');
  });

  // 0.7.2: it read "zelfconsumptiewacht, maar slaat zon op".
  it.each(['HOLD', 'SELF'])(
    'a space between the action (%s) and its note',
    a0 => {
      const st = status({}) as { last: object };
      st.last = { ...st.last, a0 };
      expect(now(st)).toMatch(/\S wacht, maar slaat zon op die over is/);
    }
  );
});

describe('the log bij Hulp, Systeem', () => {
  const log = (sun: unknown): { hidden: boolean; text: string; v: string } => {
    const s = openSettings();
    s.page.renderSunLog(s.homey, sun);
    return {
      hidden: s.byId('sysSunSec').hidden,
      text: plain(s.byId('sysSun').textContent),
      v: plain(s.byId('sysSunV').textContent),
    };
  };

  it('is not there while it was never used', () => {
    expect(log(null).hidden).toBe(true);
    expect(log(undefined).hidden).toBe(true);
  });

  it('per time: when, the surplus, the charge, in, out and why it stopped', () => {
    const r = log(VIEW);
    expect(r.hidden).toBe(false);
    expect(r.v).toBe('laatste keer 0,41 kWh opgeslagen (2 keer in de lijst)');
    for (const part of [
      '612 W',
      '50 % → 53 %',
      '0,41 kWh',
      T('busy'),
      '(op papier)',
      '0,02 kWh',
      T('end_short'),
      '5,5 uur',
      '0,14 kWh',
    ]) {
      expect(r.text).toContain(part);
    }
    expect(r.text).not.toMatch(/undefined|NaN|settings\./);
  });

  it('Schaduw stored nothing: the first line says "op papier" too', () => {
    const paper = { ...VIEW.rows[0]!, p: 1 as const };
    expect(log({ ...VIEW, rows: [paper] }).v).toBe(
      'laatste keer 0,41 kWh opgeslagen (1 keer in de lijst) · op papier'
    );
  });

  it('has words for every reason, and says when nothing happened yet', () => {
    const ends =
      'short charge reserve full plan group data meter nothing lost off other live restart';
    for (const why of ends.split(' ')) {
      expect(T(`end_${why}`)).not.toContain('settings.');
      expect(
        log({ ...VIEW, rows: [{ ...VIEW.rows[1]!, why }] }).text
      ).toContain(T(`end_${why}`));
    }
    const empty = log({ ...VIEW, phase: 'idle', rows: [], days: [] });
    expect(empty.v).toBe('nog niet gebeurd');
    expect(empty.text).toBe(T('log_intro'));
    expect(log({ ...VIEW, blocked: true }).text).toContain(T('blocked'));
  });
});
