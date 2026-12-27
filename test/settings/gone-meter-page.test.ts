import { describe, expect, it } from 'vitest';
import {
  choose,
  nl,
  openSettings,
  said,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.1: the message "The app can no longer find … in Homey" sends the user to
 * Meters and sun. There the list of that meter said "— none —", as if nothing
 * was chosen, with the id of the device beside it; and choosing "none" was no
 * change, so the line on Vandaag could never be answered with "it is gone".
 */
const ref = (deviceId: string) => ({ deviceId, capability: 'measure_power' });
const P1 = ref('p1');
const PLUG = ref('9a7c-plug');
const ROOF = ref('77de-roof');
const METER = 'battery_meter:bat';
const GONE = nl('settings.record.merge_gone');
const NONE = nl('settings.sources.none');
const src = (k: string): string => nl('settings.sources.' + k);

function meters(
  gone: Record<string, string | null> | undefined,
  roles: Record<string, object[]> = { grid: [P1], [METER]: [PLUG] },
  hidden?: string[]
): SettingsPage {
  const s = openSettings();
  s.settings.roles = { current: roles, history: [] };
  const p1 = { ...P1, name: 'P1-meter', value: 480, units: 'W' };
  s.api['GET /roles'] = () => ({
    current: (s.settings.roles as { current: object }).current,
    suggested: { grid: [P1] },
    candidates: { grid: [p1], pv_ac: [p1], [METER]: [p1] },
    meters: {},
    batteries: [{ id: 'bat', name: 'S2400' }],
    ...(gone === undefined ? {} : { gone }),
    ...(hidden === undefined ? {} : { hidden }),
  });
  s.page.showTab(s.homey, 'sources');
  return s;
}
const plain = (x: string): string =>
  x.split(String.fromCharCode(160)).join(' ');
const list = (s: SettingsPage, role: string): FakeEl =>
  s
    .byId('srcRoles')
    .querySelectorAll('select')
    .find(x => x.attrs['data-role'] === role)!;
const options = (l: FakeEl): Array<[string, boolean]> =>
  l
    .querySelectorAll('option')
    .map(o => [plain(o.textContent), o.selected === true]);
const can = (s: SettingsPage): string => plain(s.byId('srcCan').textContent);
const stored = (s: SettingsPage): Record<string, unknown> =>
  (s.settings.roles as { current: Record<string, unknown> }).current;

describe('a meter that is gone from Homey, on Meters and sun', () => {
  it('stands in its list by its name, as the one that is chosen', () => {
    const s = meters({ [PLUG.deviceId]: 'S2400 socket' });
    const shown = options(list(s, METER));
    expect(shown[0]).toEqual([NONE, false]);
    expect(shown.filter(([, on]) => on)).toEqual([
      [`S2400 socket · ${GONE}`, true],
    ]);
    // Nothing on the sheet names a device by its id.
    expect(s.byId('tab-sources').textContent).not.toContain(PLUG.deviceId);
  });

  it('is not one of the filled ones: it does not measure', () => {
    const s = meters({ [PLUG.deviceId]: 'S2400 socket' });
    expect(can(s)).toContain(
      `⚠️ ${src('battery_meter')} · S2400: S2400 socket · ${GONE}`
    );
    expect(can(s)).not.toContain(src('battery_meter_ok'));
    const there = meters({}, { grid: [P1], [METER]: [P1] });
    expect(can(there)).toContain(src('battery_meter_ok'));
    expect(can(there)).not.toContain(GONE);
  });

  it('a second grid meter that is gone: the first one still fills it', () => {
    const s = meters(
      { [PLUG.deviceId]: 'Old P1' },
      { grid: [P1, PLUG], [METER]: [P1] }
    );
    expect(can(s)).toContain(
      `✅ ${src('grid')}: P1-meter, Old P1 (${GONE}) — ${src('grid_ok')}`
    );
  });

  it('"none" takes it away, and "Terug" puts it back', () => {
    const s = meters({ [PLUG.deviceId]: 'S2400 socket' });
    choose(list(s, METER), '');
    expect(stored(s)).toEqual({ grid: [P1] });
    s.byId('ux3BarBack').fire('click');
    expect(stored(s)).toEqual({ grid: [P1], [METER]: [PLUG] });
    expect(plain(said(s))).toContain('S2400 socket');
    expect(options(list(s, METER)).find(([, on]) => on)?.[0]).toBe(
      `S2400 socket · ${GONE}`
    );
  });

  it('one that was never recorded has no name', () => {
    const s = meters({ [ROOF.deviceId]: null }, { grid: [P1], pv_ac: [ROOF] });
    expect(options(list(s, 'pv_ac')).find(([, on]) => on)?.[0]).toBe(GONE);
    expect(s.byId('tab-sources').textContent).not.toContain(ROOF.deviceId);
  });

  // 0.7.2: Homey says which of the two it is.
  it('only not shared with the app: that, and not "no longer in Homey"', () => {
    const NOT = nl('settings.share.not');
    const s = meters(
      { [PLUG.deviceId]: 'S2400 socket', [ROOF.deviceId]: 'Oud dak' },
      { grid: [P1, PLUG], [METER]: [PLUG], pv_ac: [ROOF] },
      [PLUG.deviceId]
    );
    expect(options(list(s, METER)).find(([, on]) => on)?.[0]).toBe(
      `S2400 socket · ${NOT}`
    );
    expect(can(s)).toContain(`S2400: S2400 socket · ${NOT}`);
    expect(can(s)).toContain(`P1-meter, S2400 socket (${NOT})`);
    expect(can(s)).toContain(`Oud dak · ${GONE}`);
  });

  it('nothing is gone, or an app before 0.7.1: the lists as they were', () => {
    for (const gone of [{}, undefined]) {
      const s = meters(gone, { grid: [P1] });
      expect(options(list(s, 'grid'))).toEqual([
        [NONE, false],
        [expect.stringContaining('P1-meter') as unknown as string, true],
      ]);
      expect(s.byId('tab-sources').textContent).not.toContain(GONE);
    }
  });
});
