import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import {
  nl,
  openSettings,
  said,
  typeIn,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * 0.7.0 (third round): a number that is typed and refused. "Reserve · 145 %"
 * stood above the field that had just been refused, the reason was only in the
 * line at the bottom, that goes away, and "Nog niet opgeslagen" pushed the page
 * down at the first figure.
 */

const html = readFileSync(
  path.join(__dirname, '../../settings/index.html'),
  'utf8'
);
const plain = (s: string): string => s.replace(/[\u00a0\u2060]/g, ' ');

/** Tab Sturing with a reserve of 30 % as the app has it. */
function open(): SettingsPage {
  const s = openSettings({ nested: true });
  s.settings.planSettings = { reservePct: 30 };
  s.page.qkTake({
    atMs: 1,
    mode: 'shadow',
    ready: true,
    reserve: { pct: 30, capKwh: 7.2, baseDoes: 'keeps', blockDoes: null },
  });
  s.page.showTab(s.homey, 'schedule');
  s.page.qkReserveCard(s.homey);
  s.page.sheetRun();
  return s;
}
const head = (s: SettingsPage): string =>
  plain(
    s.byId('rsvTitle').closest('details')!.querySelector('.sh-sum')!.textContent
  );
const why = (s: SettingsPage, field: FakeEl): FakeEl | null => {
  const id = field.getAttribute('aria-describedby');
  return id === null ? null : (s.page.document.getElementById(id) as FakeEl);
};

describe('a typed number that is refused', () => {
  it('its line says what is stored, not what is typed', () => {
    const s = open();
    expect(head(s)).toBe('30 %');
    const field = s.byId('rsvPct');
    field.value = '145';
    field.fire('input');
    s.page.sheetRun();
    expect(head(s)).toBe('30 %');
    field.fire('change');
    s.page.sheetRun();
    expect(head(s)).toBe('30 %');
    // One that is right: the line follows once it is stored.
    typeIn(field, '45');
    s.page.sheetRun();
    expect(head(s)).toBe('45 %');
  });

  it('why stands at the field, for who hears the page too', () => {
    const s = open();
    const field = s.byId('rsvPct');
    typeIn(field, '145');
    const text = plain(why(s, field)!.textContent);
    expect(text).toContain('0 tot en met 100 %');
    expect(text).toBe(said(s));
    expect(field.getAttribute('aria-invalid')).toBe('true');
    // Typing again: it is about another number by then.
    field.value = '4';
    field.fire('input');
    expect(why(s, field)).toBeNull();
    expect(field.getAttribute('aria-invalid')).toBeNull();
    // Refused twice: one line, not two.
    typeIn(field, '200');
    typeIn(field, '300');
    const lines = s.byId('rsvCard').querySelectorAll('.chg-why');
    expect(lines).toHaveLength(1);
    // Leaving the sheet puts the stored number back, and the line goes.
    s.page.showTab(s.homey, 'overview');
    expect(field.value).toBe('30');
    expect(s.byId('rsvCard').querySelectorAll('.chg-why')).toHaveLength(0);
  });

  it('"Nog niet opgeslagen" takes no room; a field has an edge when one is in it', () => {
    expect(nl('settings.words.not_saved_yet')).toBe('Nog niet opgeslagen');
    expect(html).toMatch(/\.chg-open \{\s*position: absolute;/);
    expect(html).toMatch(
      /section select:focus,\s*section\s*input:not\([^{]*\):focus \{\s*outline: 2px solid var\(--accent\);/
    );
  });

  it('Vandaag/Morgen: the edge of the keyboard shows on the chosen one', () => {
    // Blue on blue until now: the edge lies inside the button.
    expect(html).toMatch(
      /\.td-seg button\.active:focus-visible \{\s*outline-color: #fff;/
    );
  });
});
