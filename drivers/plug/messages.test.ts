import { describe, expect, it } from 'vitest';
import type { PlugFailure } from '../../lib/plug-direct/client';
import type { SwitchResult } from '../../lib/plug-direct/switch';
import { plugReading } from '../../test/sim/plug-simulator';
import { failureText, PLUG_TEXT, switchText, type PlugText } from './messages';

const REASONS: (PlugFailure | 'not_seen')[] = [
  'bad_address',
  'refused',
  'no_answer',
  'not_found',
  'http',
  'not_a_plug',
  'other_plug',
  'not_seen',
];

const reading = plugReading();

/** Both languages there, nothing left to fill in, no real address in it. */
function complete(text: PlugText): void {
  for (const lang of [text.en, text.nl]) {
    expect(lang.length).toBeGreaterThan(1);
    expect(lang).not.toMatch(/__\w+__|undefined|\[object/);
    // The brand's name for its app changes (owner, 20-12).
    expect(lang).not.toMatch(/sunpura/i);
    expect(lang.replaceAll('192.168.1.20', '')).not.toMatch(/\d+\.\d+\.\d+/);
  }
  expect(text.en).not.toBe(text.nl);
}

describe('why there is no reading', () => {
  it.each(REASONS)('%s has a sentence of its own', reason => {
    const text = failureText(reason, 503);
    complete(text);
    const others = REASONS.filter(r => r !== reason).map(
      r => failureText(r, 503).nl
    );
    expect(others).not.toContain(text.nl);
  });

  it('says what to do for the plug on tcp and for an old firmware', () => {
    expect(failureText('refused').nl).toContain('op “http”');
    expect(failureText('not_found').nl).toContain('404');
    expect(failureText('not_found').nl).toContain('firmware');
    expect(failureText('http', 431).en).toContain('431');
  });
});

describe('what a person reads after pressing the button', () => {
  const differs = (
    answer: Extract<SwitchResult, { kind: 'differs' }>['answer'],
    on: boolean
  ) => switchText({ kind: 'differs', reading: { ...reading, on }, answer });

  it('nothing when it went as asked', () => {
    expect(switchText({ kind: 'done', reading, sent: true })).toBeNull();
  });

  it('the state that was read, in both languages', () => {
    for (const answer of [
      'succeed',
      'fail',
      'other_number',
      'bad_answer',
      'no_answer',
    ] as const) {
      const on = differs(answer, true)!;
      const off = differs(answer, false)!;
      complete(on);
      complete(off);
      expect(on.nl).toContain('nog aan');
      expect(off.nl).toContain('nog uit');
      expect(on.en).toContain('still on');
      expect(off.en).toContain('still off');
    }
  });

  it('"not sent" always says that nothing was sent, and why', () => {
    for (const reason of [
      ...REASONS.filter((r): r is PlugFailure => r !== 'not_seen'),
      'busy',
      'off',
      'model',
      'state',
    ] as const) {
      const text = switchText({
        kind: 'not_sent',
        reason,
        status: 500,
        reading: null,
      })!;
      complete(text);
      expect(text.nl).toMatch(/^Niet geschakeld: .*gestuurd\. \S/);
      expect(text.en).toMatch(/^Not switched: .*plug\. \S/);
    }
  });

  it('unknown is called unknown', () => {
    const text = switchText({ kind: 'unknown', answer: 'no_answer' })!;
    complete(text);
    expect(text.nl).toContain('weet dus niet');
  });
});

it('says in one line what to do with a plug on http', () => {
  complete(PLUG_TEXT.onHttp);
  expect(PLUG_TEXT.onHttp.nl).toBe(
    'Deze stekker staat op http: kies bij de instellingen van het apparaat Verbinding: rechtstreeks.'
  );
});

it('every other text has both languages', () => {
  for (const [key, text] of Object.entries(PLUG_TEXT)) {
    expect(text.en, key).toBeTruthy();
    expect(text.nl, key).toBeTruthy();
    expect(`${text.en}${text.nl}`, key).not.toMatch(/sunpura/i);
  }
});
