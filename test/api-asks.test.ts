import { afterEach, describe, expect, it, vi } from 'vitest';
import type { OpenAsk } from '../lib/view/open-asks';

/**
 * 0.7.2: GET /ems/shadow tells tab Vandaag which questions wait on another
 * sheet (`asks`, lib/view/open-asks.ts). Fresh with every look, so an answer
 * or "Later" counts at once; and never in the way of the rest of the answer.
 */

type Handler = (args: { homey: unknown }) => Promise<Record<string, unknown>>;
async function look(homey: unknown): Promise<Record<string, unknown>> {
  const file = 'api';
  const mod = (await import(`../${file}.ts`)) as unknown as {
    default?: Record<string, Handler>;
  } & Record<string, Handler>;
  return (mod.default ?? mod).getEmsShadow!({ homey });
}

const KETTLE = { name: 'Kettle', plug: 'plug-1', plugName: 'Kitchen' };
function home(more: Record<string, unknown> = {}) {
  const settings: Record<string, unknown> = {
    emsMode: 'shadow',
    emsNoOther: true,
    emsGroup: { shared: true, amps: 16, plugs: ['a', 'b'] },
    appliances: { devices: { a: { role: 'fixed', parent: 'b' } } },
  };
  const errors: unknown[][] = [];
  const shadowService: Record<string, unknown> = {
    status: () => ({ lastRunAt: 1, prices: null }),
    unknownPeaks: () => ({ days: 26, ask: KETTLE }),
    awayStatus: () => ({
      ready: true,
      hints: [{ date: '2026-12-20', dayText: 'zo 20-12', meanW: 90 }],
    }),
    groupStatus: () => ({
      plugs: [
        { id: 'a', name: 'Washer', odd: { id: 'b', name: 'Strip' } },
        { id: 'b', name: 'Strip', odd: null },
      ],
      cap: null,
      out: null,
    }),
    ...more,
  };
  const homey = {
    settings: { get: (k: string) => settings[k] ?? null },
    app: { shadowService, error: (...a: unknown[]) => void errors.push(a) },
    i18n: { getLanguage: () => 'nl' },
    clock: { getTimezone: () => 'Europe/Amsterdam' },
    drivers: { getDriver: () => ({ getDevices: () => [] }) },
  };
  return { homey, settings, errors };
}
const kinds = (r: Record<string, unknown>): string[] =>
  (r.asks as OpenAsk[]).map(a => a.kind);

afterEach(() => void vi.useRealTimers());

describe('GET /ems/shadow: the questions that wait on a sheet', () => {
  it('from what the app knows of the peaks, the empty days and the group', async () => {
    const { homey } = home();
    const r = await look(homey);
    expect(r.asks).toEqual([
      {
        id: 'behind:b',
        kind: 'behind',
        plugs: ['Washer'],
        front: 'Strip',
        device: 'a',
      },
      { id: 'away:2026-12-20', kind: 'away', days: ['zo 20-12'] },
      { id: 'peak:plug-1', kind: 'peak', peak: 'Kettle', plug: 'Kitchen' },
    ]);
  });

  it('an answer counts with the next look, not with the next plan', async () => {
    let ask: object | undefined = KETTLE;
    const { homey, settings } = home({ unknownPeaks: () => ({ ask }) });
    expect(kinds(await look(homey))).toContain('peak');
    ask = undefined;
    expect(kinds(await look(homey))).toEqual(['behind', 'away']);
    // "Later" on tab Vandaag.
    settings.pageLater = ['away:2026-12-20'];
    expect(kinds(await look(homey))).toEqual(['behind']);
  });

  it('a plug behind another: also before the guard has looked again', async () => {
    // The guard looks once a minute and still says `odd` here: the question
    // that was just answered came back on Vandaag for that minute.
    const { homey, settings } = home({
      unknownPeaks: () => null,
      awayStatus: () => ({ hints: [] }),
    });
    expect(kinds(await look(homey))).toEqual(['behind']);
    settings.appliances = { devices: { a: { role: 'fixed', parent: null } } };
    expect(kinds(await look(homey))).toEqual([]);
    settings.appliances = { devices: { a: { role: 'fixed', parent: 'b' } } };
    settings.emsGroup = { shared: true, amps: 16, plugs: ['a'] };
    expect(kinds(await look(homey))).toEqual([]);
    settings.emsGroup = { shared: false, amps: 16, plugs: ['a', 'b'] };
    expect(kinds(await look(homey))).toEqual([]);
  });

  it('the supplier, by the day of the Homey and what the last run read', async () => {
    const run = (exportRule: object) => ({
      unknownPeaks: () => null,
      awayStatus: () => ({ hints: [] }),
      groupStatus: () => null,
      status: () => ({ lastRunAt: 1, prices: null, exportRule }),
    });
    const old = { text: '{{ [[importPrice]] }}', usable: false, note: null };
    const { homey, settings } = home(run(old));
    vi.useFakeTimers({ toFake: ['Date'] });
    // The last hour of net metering: still 2026 in Amsterdam, and then not.
    vi.setSystemTime(new Date('2026-12-31T22:30:00Z'));
    expect(kinds(await look(homey))).toEqual([]);
    vi.setSystemTime(new Date('2026-12-31T23:30:00Z'));
    expect(kinds(await look(homey))).toEqual(['supplier']);
    settings.feedIn = { supplier: 'zonneplan', overrides: {} };
    expect(kinds(await look(homey))).toEqual([]);
  });

  it('a fault in it leaves the rest of the answer as it is', async () => {
    const whole = await look(home().homey);
    const { homey, errors } = home({
      unknownPeaks: () => {
        throw new Error('no peaks');
      },
    });
    const r = await look(homey);
    expect(r).toEqual({ ...whole, asks: [] });
    expect(errors).toEqual([['Open questions failed:', 'no peaks']]);
  });

  it('nothing to ask while the app starts', async () => {
    const { homey } = home();
    (homey.app as { shadowService: unknown }).shadowService = null;
    expect((await look(homey)).asks).toEqual([]);
  });
});
