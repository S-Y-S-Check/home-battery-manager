import { describe, expect, it, vi } from 'vitest';
import type { ReportTokens } from '../lib/report/text';
import { appClass } from './app-class';

/**
 * 0.6.2: what app.ts does when a report is ready: the flow card with its
 * tags, the timeline when chosen, and never an error to the plan run.
 */

interface AppParts {
  fireReportReady(kind: string, tokens: ReportTokens, timeline: boolean): void;
}

const TOKENS: ReportTokens = {
  text: 'Week 50 van 2026: huis 28 kWh.',
  period: 'week 50 van 2026',
  kind: 'week',
  house_kwh: 28.3,
  sun_kwh: 11,
  grid_in_kwh: 25.3,
  grid_out_kwh: 4.1,
  costs: '€ 5,99',
  battery: 'onbekend',
};

function app(trigger: () => Promise<unknown>, noCard = false) {
  const { prototype } = appClass<AppParts>();
  const createNotification = vi.fn(async () => undefined);
  const card = { trigger: vi.fn(trigger) };
  const getTriggerCard = vi.fn(() => {
    if (noCard) throw new Error('Invalid Flow Card ID');
    return card;
  });
  const self = Object.assign(Object.create(prototype) as AppParts, {
    log: vi.fn(),
    error: vi.fn(),
    homey: {
      flow: { getTriggerCard },
      notifications: { createNotification },
    },
  });
  return { self, card, getTriggerCard, createNotification };
}
const settle = () => new Promise(resolve => setImmediate(resolve));

describe('the app when a report is ready', () => {
  it('fires the card with the tags and the kind', async () => {
    const x = app(async () => undefined);
    x.self.fireReportReady('week', TOKENS, false);
    expect(x.getTriggerCard).toHaveBeenCalledWith('report_ready');
    expect(x.card.trigger).toHaveBeenCalledWith(TOKENS, { kind: 'week' });
    expect(x.createNotification).not.toHaveBeenCalled();
  });

  it('the same text on the timeline when chosen', async () => {
    const x = app(async () => undefined);
    x.self.fireReportReady('week', TOKENS, true);
    await settle();
    expect(x.createNotification).toHaveBeenCalledWith({ excerpt: TOKENS.text });
  });

  it('never throws: no card, a refused trigger, no timeline', async () => {
    const none = app(async () => undefined, true);
    expect(() =>
      none.self.fireReportReady('week', TOKENS, false)
    ).not.toThrow();
    expect(none.self).toHaveProperty('error.mock.calls.length', 1);

    const bad = app(async () => Promise.reject(new Error('no')));
    bad.createNotification.mockRejectedValue(new Error('no'));
    expect(() => bad.self.fireReportReady('week', TOKENS, true)).not.toThrow();
    await settle();
    expect(bad.self).toHaveProperty('error.mock.calls.length', 2);
  });
});
