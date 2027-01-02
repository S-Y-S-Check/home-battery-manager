import { readdirSync, readFileSync } from 'node:fs';
import { join } from 'node:path';
import { afterEach, describe, expect, it } from 'vitest';
import { APP_NAME } from '../../lib/app-name';
import { goodMomentText, type ApplianceView } from '../../lib/ems/appliances';
import { doneText } from '../../lib/ems/run-watch';
import { staleMessageText } from '../../lib/ems/stale-devices';
import { setTone } from '../../lib/ems/text-lang';
import { Wordings } from '../../lib/ems/wording';
import { MESSAGE_START } from '../message-start';

/**
 * 0.7.0 (owner, 25-12-2026): messages no longer begin with the short name of
 * the app. The lists hold every decided text; the tests next to this one prove
 * that the app says them word for word.
 */
const LISTS = join(__dirname, '../fixtures');
const LANGS = ['nl', 'nlFun', 'en', 'enFun'] as const;
type Row = string[] | Record<(typeof LANGS)[number], string>;

/** Every text of a list with its id; the lists come in two shapes. */
function textsOf(file: string): Array<[string, string]> {
  const list = JSON.parse(readFileSync(join(LISTS, file), 'utf8')) as
    Record<string, Row[]> | Array<{ id: string; texts: Row[] }>;
  const rows: Array<[string, Row[]]> = Array.isArray(list)
    ? list.map(e => [e.id, e.texts])
    : Object.entries(list);
  return rows.flatMap(([id, all]) =>
    all.flatMap(r =>
      (Array.isArray(r) ? r : LANGS.map(l => r[l])).map(
        (t): [string, string] => [id, t]
      )
    )
  );
}

/** Only a part of a message: a block of the plan, a reason, a few words. */
const PART =
  /^(block|frag|guard|plan_reason|reason|reden)\.|^(msg\.head|plan\.previous_when)$/;
const FEW_WORDS =
  /^(met de regels van je leverancier|using your supplier’s rules)$/;

afterEach(() => setTone('plain'));

describe('how a message begins', () => {
  it('every decided text: with its time or its sentence, never with HBM', () => {
    const files = readdirSync(LISTS).filter(f => /^texts-.*\.json$/.test(f));
    expect(files.length).toBeGreaterThanOrEqual(4);
    const count = { timed: 0, untimed: 0 };
    for (const [id, text] of files.flatMap(textsOf)) {
      const at = `${id}: ${text}`;
      expect(text, at).toMatch(/^\S/);
      // 0.7.8: only in the name of the app, where a sentence is about the app.
      expect(text.split(APP_NAME.en).join(''), at).not.toContain('HBM');
      if (PART.test(id) || FEW_WORDS.test(text)) continue;
      expect(text, at).toMatch(MESSAGE_START);
      count[/^\d\d:\d\d – /.test(text) ? 'timed' : 'untimed']++;
    }
    // Both kinds are really looked at.
    expect(count.timed).toBeGreaterThan(400);
    expect(count.untimed).toBeGreaterThan(600);
  });

  it('a device without a capital in its name gets one there', () => {
    const w = new Wordings(() => null);
    const zone = 'Europe/Amsterdam';
    const run = { startMs: 0, endMs: 0, kwh: 1, minutes: 60, peakW: 2000 };
    const stale = {
      id: 'a',
      name: 'droger',
      since: Date.UTC(2026, 11, 21, 7, 2),
      why: 'quiet',
      important: true,
    } as const;
    const good = (cost: number | null): ApplianceView =>
      ({
        name: 'droger',
        learn: cost === null ? null : { kwh: 1 },
        advice: cost === null ? null : { cost, worstCost: 0.4, endMs: 0 },
      }) as unknown as ApplianceView;
    const seen = new Set<string>();
    for (const tone of ['plain', 'fun']) {
      setTone(tone);
      for (const lang of ['nl', 'en'] as const) {
        // As often as there are wordings, so each of them comes by.
        for (let i = 0; i < 6; i++) {
          for (const t of [
            w.message(tell => doneText('droger', run, lang, tell)),
            ...[0.2, -0.2, null].map(cost =>
              w.message(tell => goodMomentText(good(cost), zone, lang, tell))
            ),
            staleMessageText(stale, zone, lang),
          ]) {
            expect(t).toMatch(MESSAGE_START);
            if (t.startsWith('Droger')) seen.add(t);
          }
        }
      }
    }
    expect(seen.size).toBeGreaterThan(20);
  });
});
