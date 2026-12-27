import { describe, expect, it } from 'vitest';
import { nl, openSettings } from './page-runner';
import type { DeviceDiag } from '../../lib/diag/diag-store';

/**
 * 0.6.7: tab Systeem, card Accu's: the firmware of the battery and since
 * when, and how often the battery itself called its answer stale.
 */

const AT = '2026-12-23T04:31:00.000Z';
const t = (key: string): string => nl(`settings.owndata.${key}`);
const read = (text: string): string => text.replace(/\s+/g, ' ').trim();

function render(more: Partial<DeviceDiag>): string {
  const s = openSettings();
  s.page.renderDevices(
    s.homey,
    {
      'bat-1': {
        name: 'S2400',
        updatedAt: AT,
        inventory: null,
        registerWatch: null,
        ...more,
      },
    },
    {}
  );
  return read(s.byId('devices').textContent);
}

const fresh: NonNullable<DeviceDiag['ownStale']> = {
  reported: true,
  now: false,
  total: 0,
  lastAt: null,
  lastReason: null,
  maxAgeMs: 0,
  since: AT,
};

describe('Accu’s: firmware and fresh data', () => {
  it('shows nothing on an entry stored before 0.6.7', () => {
    expect(render({})).not.toContain(t('title'));
    expect(
      render({
        firmware: null,
        ownStale: 'x' as unknown as DeviceDiag['ownStale'],
      })
    ).not.toContain(t('title'));
  });

  it('the firmware, first seen or new', () => {
    const first = render({
      firmware: {
        version: '1.4.9.9.9.3.8',
        since: AT,
        before: null,
        source: 'identity',
      },
    });
    expect(first).toContain(t('firmware') + '1.4.9.9.9.3.8');
    expect(first).toContain('door de app gezien sinds');
    // No count yet: then no explanation of it either.
    expect(first).not.toContain(t('stale'));
    const next = render({
      firmware: {
        version: '1.4.9.10.1',
        since: AT,
        before: '1.4.9.9.9.3.8',
        source: 'identity',
      },
    });
    expect(next).toContain('daarvoor 1.4.9.9.9.3.8');
    expect(next).toContain('nieuw sinds');
  });

  it('no stale answer so far, or a battery that does not say', () => {
    const good = render({ ownStale: fresh });
    expect(good).toContain(t('stale') + '0 · ' + t('ok'));
    expect(good).not.toContain(t('stale_last'));
    expect(good).not.toContain(t('max_age'));
    expect(good).toContain(read(t('about')));
    const silent = render({ ownStale: { ...fresh, reported: false } });
    expect(silent).toContain(t('stale') + t('not_reported'));
  });

  it('how often, when last, why, and whether it still is', () => {
    const text = render({
      ownStale: {
        ...fresh,
        now: true,
        total: 4,
        lastAt: AT,
        lastReason: 'stale',
        maxAgeMs: 45_300,
      },
    });
    expect(text).toContain(t('stale') + '4');
    expect(text).toContain(t('was_old'));
    expect(text).toContain(t('stale_now') + t('now_old'));
    expect(text).toContain(t('max_age') + '45 s');
    const over = render({
      ownStale: {
        ...fresh,
        total: 1,
        lastAt: AT,
        lastReason: 'unavailable',
      },
    });
    expect(over).toContain(t('was_missing'));
    expect(over).toContain(t('stale_now') + t('ok'));
  });

  it('the main meter of the battery, as the manufacturer says to check it', () => {
    const inventory = (meters: unknown[]): Partial<DeviceDiag> => ({
      inventory: {
        summaryKeys: [],
        unitKeys: [],
        unitCount: 1,
        watched: {},
        others: { meterList: { count: meters.length, keys: [] } },
        listValues: { meterList: meters },
        changedAt: AT,
        valuesAt: AT,
      } as unknown as DeviceDiag['inventory'],
    });
    const other = { defaultMeter: 0, status: 0, DataStale: true };
    const main = { defaultMeter: 1, status: 2, DataStale: false };
    const label = t('meter');
    expect(render(inventory([other, main]))).toContain(label + 'in orde');
    // 0 and 1 as well as false and true.
    expect(
      render(inventory([{ ...main, defaultMeter: '1', DataStale: 0 }]))
    ).toContain(label + 'in orde');
    expect(render(inventory([{ ...main, DataStale: true }]))).toContain(
      label + 'geeft oude gegevens'
    );
    expect(render(inventory([{ ...main, status: 1 }]))).toContain(
      label + 'status 1'
    );
    // No meter list (a built-in clamp), or no single main meter: no row.
    for (const meters of [[], [other], [main, main], [null]]) {
      expect(render(inventory(meters))).not.toContain(label);
    }
  });
});
