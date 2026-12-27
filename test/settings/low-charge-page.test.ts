import { readFileSync } from 'node:fs';
import { describe, expect, it } from 'vitest';
import { SAVE_WORDS } from '../../lib/view/save-effect';
import { nl, openSettings } from './page-runner';

/**
 * "Lege accu binnen een dag een beetje bijladen" on tab Sturing (0.6.9: after
 * two days; 0.7.1: within one).
 */
const plain = (s: string): string =>
  s.replace(/\u00a0/g, ' ').replace(/[\u2060]/g, '');

describe('the choice on tab Sturing', () => {
  it('says within a day, and why; nothing speaks of two days any more', () => {
    const files = ['README.nl.md', 'README.md'].map(f =>
      readFileSync(f, 'utf8').replace(/\s+/g, ' ')
    );
    for (const [k, lang] of (['nl', 'en'] as const).entries()) {
      const { settings } = JSON.parse(
        readFileSync(`locales/${lang}.json`, 'utf8')
      ) as { settings: Record<string, Record<string, string>> };
      const { label, about, why } = settings.lowcharge!;
      expect(label).toMatch(/binnen een dag|within a day/);
      expect(about).toMatch(/12 (uur|hours).*24 (uur|hours).*0[,.]5 kWh/);
      // 0.7.2: and that it waits for a charge of the plan soon after it.
      expect(about).toMatch(/6 (uur|hours).*30 (uur|hours)/);
      expect(files[k]).toMatch(/6 (uur|hours).{0,160}30 (uur|hours)/);
      expect(why).toMatch(/verbruikt zelf|uses some power itself/);
      const { low } = settings.because!;
      expect(low).toMatch(/12 (uur|hours)/);
      const all = [label, about, why, low].join(' ');
      expect(all).not.toMatch(/2 dagen|twee dagen|48|2 days|two days/);
      expect(files[k]).toContain(`**${label}**`);
      expect(files[k]).not.toMatch(/(Na 2 dagen|After 2 days) /);
    }
  });

  it('stands on the page with its reason', () => {
    const all = readFileSync('settings/index.html', 'utf8');
    const at = (k: string) =>
      all.indexOf(`data-i18n="settings.lowcharge.${k}"`);
    expect(at('label')).toBeGreaterThan(0);
    expect(at('about')).toBeGreaterThan(at('label'));
    expect(at('why')).toBeGreaterThan(at('about'));
  });

  it('is on unless it was switched off, and saves a tick at once', () => {
    const s = openSettings();
    const box = s.byId('emsEmptyCharge');
    s.page.loadSunHold(s.homey);
    expect(box.checked).toBe(true);
    s.page.wireSteer(s.homey);
    box.checked = false;
    box.dispatchEvent({ type: 'change' });
    expect(s.settings.emsEmptyCharge).toBe(false);
    s.page.loadSunHold(s.homey);
    expect(box.checked).toBe(false);
  });

  it('in Shadow: it counts once Live is on, not in the plan of now', () => {
    expect(SAVE_WORDS.emsEmptyCharge).toBe('self');
    for (const k of ['shadow_self', 'off_self']) {
      expect(nl(`settings.saved.${k}`)).toContain('zodra je Live aanzet');
    }
  });

  it('says when it is set, only then', () => {
    const s = openSettings();
    const line = s.byId('emptyChargeSet');
    const at = new Date();
    at.setHours(23, 0, 0, 0);
    const steer = (emptyCharge?: object, emptyWait?: number): string => {
      s.page.renderSteer(s.homey, {
        lastRunAt: Date.now(),
        last: { a0: 'SELF', soc: 10, soc0: 10, res: 0, min: 10 },
        steer: {
          mode: 'live',
          selfMode: 'self',
          live: { active: true, interlock: { ok: true, reasons: [] } },
          ...(emptyCharge ? { emptyCharge } : {}),
          ...(emptyWait ? { emptyWait } : {}),
        },
      });
      return line.hidden ? '' : plain(line.textContent);
    };
    expect(steer()).toBe('');
    const fromMs = at.getTime();
    expect(steer({ fromMs, toMs: fromMs + 1_800_000 })).toBe(
      'Klaargezet: 23:00 tot 23:30.'
    );
    expect(steer({ fromMs: fromMs + 86_400_000, toMs: fromMs })).toContain(
      'morgen 23:00'
    );
    // 0.7.2: it waits for the plan, and says from when on that charges.
    expect(steer(undefined, fromMs)).toBe(
      'De accu is leeg en wacht op het plan: dat laadt hem vanaf 23:00 uit het net.'
    );
    expect(steer(undefined, fromMs + 86_400_000)).toContain('morgen 23:00');
    expect(steer()).toBe('');
  });
});
