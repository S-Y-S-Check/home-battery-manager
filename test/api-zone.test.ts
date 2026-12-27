import { describe, expect, it } from 'vitest';
import { withZone } from '../lib/view/zone';
import { WIDGET_KINDS } from '../lib/widgets/view';
import { appClass } from './app-class';

/**
 * 0.7.0: the app tells its time zone with every answer to the settings page
 * (api.ts) and to a widget (app.ts), so they can show the clock of the Homey
 * (settings/zone.js).
 */

const NY = 'America/New_York';
type Handler = (args: object) => Promise<unknown>;

async function api(): Promise<Record<string, Handler>> {
  const file = 'api';
  const m = (await import(`../${file}.ts`)) as {
    default?: Record<string, Handler>;
  };
  return m.default ?? (m as unknown as Record<string, Handler>);
}
const homey = (zone: () => string) => ({
  app: { shadowService: null, recorderService: null },
  settings: { get: () => null, set: () => undefined },
  drivers: { getDriver: () => ({ getDevices: () => [] }) },
  clock: { getTimezone: zone },
});

describe('the time zone in the answers of the app', () => {
  it('to the settings page: reading and changing', async () => {
    const h = homey(() => NY);
    const a = await api();
    for (const [name, body] of [
      ['getEmsSteer', null],
      ['getPageSettings', null],
      ['getPlanSettings', null],
      ['getAway', null],
      ['postAway', { do: 'home' }],
      ['postSolarLocation', { text: '' }],
      ['putBatteryLimits', {}],
    ] as const)
      expect(await a[name]!({ homey: h, body }), name).toMatchObject({
        timeZone: NY,
      });
    expect(await a.getEmsNow!({ homey: h })).toBeNull();
  });

  it('a Homey that does not tell it: the answer without it', async () => {
    const h = homey(() => {
      throw new Error('no clock');
    });
    const r = await (await api()).getEmsSteer!({ homey: h });
    expect(r).toMatchObject({ mode: 'shadow' });
    expect(r).not.toHaveProperty('timeZone');
  });

  it('to every widget, also when its data failed', async () => {
    const App = appClass<{ widgetData(kind: string): Promise<unknown> }>({
      './lib/view/zone': { withZone },
      './lib/widgets/view': {
        WIDGET_KINDS,
        widgetLang: () => 'nl',
        planWidget: () => ({ days: [] }),
        costWidget: () => {
          throw new Error('broken');
        },
      },
      './lib/diag/mem-probe': {
        memProbe: { runAsync: (_: string, f: () => unknown) => f() },
      },
    });
    const app = Object.assign(new App(), {
      homey: homey(() => NY),
      error: () => undefined,
    });
    expect(await app.widgetData('plan')).toEqual({ days: [], timeZone: NY });
    expect(await app.widgetData('cost')).toEqual({
      error: 'broken',
      timeZone: NY,
    });
    for (const kind of WIDGET_KINDS)
      expect(await app.widgetData(kind), kind).toMatchObject({ timeZone: NY });
  });
});
