import { describe, expect, it } from 'vitest';
import { nl, openSettings, type FakeEl } from './page-runner';
import type { DeviceDiag } from '../../lib/diag/diag-store';

/**
 * 0.5.6: tab Systeem, card Accu's: what the battery answered to the
 * app's numbered requests, so the trial before Live can be read on the page
 * (an installed app has no log to read).
 */

const AT = '2026-12-19T08:55:26.000Z';

function device(serialEcho?: DeviceDiag['serialEcho']): DeviceDiag {
  return {
    name: 'S2400',
    updatedAt: AT,
    inventory: null,
    registerWatch: null,
    ...(serialEcho === undefined ? {} : { serialEcho }),
  };
}

function render(d: DeviceDiag): FakeEl {
  const s = openSettings();
  s.page.renderDevices(s.homey, { 'bat-1': d }, {});
  return s.byId('devices');
}

const read = (text: string): string => text.replace(/\s+/g, ' ').trim();

describe('Accu’s: the answers of the battery to requests', () => {
  it('an entry stored before 0.5.6 shows nothing new', () => {
    const box = render(device());
    expect(read(box.textContent)).not.toContain(nl('settings.echo.title'));
  });

  it('nothing seen yet: says so, with zero strays marked good', () => {
    const box = render(
      device({
        seen: [],
        strays: 0,
        lapses: 0,
        echoing: true,
        since: AT,
        at: AT,
      })
    );
    const text = read(box.textContent);
    expect(text).toContain(nl('settings.echo.title'));
    expect(text).toContain(
      nl('settings.echo.seen') + nl('settings.echo.seen_no')
    );
    expect(text).toContain(
      nl('settings.echo.strays') + '0 · ' + nl('settings.echo.ok')
    );
    expect(text).toContain(nl('settings.echo.lapses') + '0');
  });

  it('the request kinds that echoed and the counts as stored', () => {
    const box = render(
      device({
        seen: ['GET EnergyParameter', 'SET Energycontrolparameters'],
        strays: 2,
        lapses: 3,
        echoing: false,
        since: AT,
        at: AT,
      })
    );
    const text = read(box.textContent);
    expect(text).toContain(
      nl('settings.echo.seen') +
        nl('settings.echo.seen_yes').replace(
          '{kinds}',
          'GET EnergyParameter, SET Energycontrolparameters'
        )
    );
    // Strays above zero: the number alone, not "good".
    expect(text).toContain(nl('settings.echo.strays') + '2');
    expect(text).not.toContain('2 · ' + nl('settings.echo.ok'));
    expect(text).toContain(nl('settings.echo.lapses') + '3');
    // The one value that tells a real echo from a chance match.
    expect(text).toContain(
      nl('settings.echo.last') + nl('settings.echo.last_no')
    );
  });

  it('a damaged entry does not break the card', () => {
    const box = render(
      device({ seen: 'x', strays: 0, lapses: 0 } as unknown as NonNullable<
        DeviceDiag['serialEcho']
      >)
    );
    expect(read(box.textContent)).toContain(nl('settings.echo.seen_no'));
  });
});
