import { readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { USE_A, world } from '../../test/set-world';
import { messageHead } from '../app-name';

/**
 * 0.5.6, criterion 2: with one separate battery the plan run does
 * what 0.5.5 did. `battery-set-shadow.test.ts` compares this code with
 * itself (with and without the new setting); this test compares it with
 * what the code of 0.5.5 gave for the same world, so that a change in the
 * plan run that hits both sides alike is seen too.
 *
 * test/fixtures/one-battery-055.json was written once from the `lib`
 * folder of 0.5.5 (commit a7ad0a0) with this world (test/set-world.ts,
 * `world({ mode, list: false })`, four runs): status, stored `run` and
 * `exec` records, the writes to the battery, the messages and "Nu". It is
 * not made again from newer code: a difference here is a change for the
 * people who have one battery, and has to be meant.
 *
 * The status may gain fields in a later version; what 0.5.5 had in it must
 * be the same. The stored records, the writes and the messages are equal
 * to the letter.
 *
 * 0.5.7: the app got another name (owner, 19-12-2026). The fixture keeps the
 * messages of 0.5.5; only the start of a message is read as that of
 * today (0.7.0: "15:01 – "), the rest of every message stays equal to the letter.
 *
 * 0.6.9: the status shows a charge with a full battery as "Vol"
 * (`plan-show.ts`), counts the charge of the reserve in its net, and its why
 * weighs the prices. Those are left out or folded back here (`asPlanned`);
 * the stored records stay equal to the letter, and what the plan does too.
 */

const json = (x: unknown): unknown => JSON.parse(JSON.stringify(x));

/** What the message of the fixture says now. */
const SWITCH_055 =
  'laden uit het net 1800 W · was: zelfconsumptie · volgens het plan voor dit kwartier';
const SWITCH_NOW =
  'De accu laadt nu met 1.800 W uit het net. Daarvoor hielp hij het huis (NOM).';
/** The start of a message in 0.5.5, as the fixture has it. */
const HEAD_055 = /Thuisaccu Manager(?: (\d\d:\d\d))? · /g;
const renamed = (x: unknown): unknown =>
  JSON.parse(
    JSON.stringify(x)
      .replace(HEAD_055, (_, hm?: string) => messageHead(hm))
      .replaceAll(SWITCH_055, SWITCH_NOW)
  );

/** The status without what 0.6.9 only shows in another way. */
function asPlanned(status: unknown): Record<string, unknown> {
  const s = json(status) as Record<string, unknown> & {
    last: Record<string, unknown> & { blocks: string };
    plan: { rows: Array<{ f?: 1 }>; blocks: Array<Record<string, unknown>> };
  };
  for (const r of s.plan.rows) delete r.f;
  s.plan.blocks.forEach((b, k, all) => {
    const was = all[k - 1];
    if (b.full !== true || !was || was.date !== b.date || was.a !== b.a) return;
    b.avgPrice =
      ((was.avgPrice as number) * (was.n as number) +
        (b.avgPrice as number) * (b.n as number)) /
      ((was.n as number) + (b.n as number));
    b.n = (was.n as number) + (b.n as number);
    b.startHm = was.startHm;
    delete b.full;
    delete all[k - 1];
  });
  s.plan.blocks = s.plan.blocks
    .filter(Boolean)
    .map(b => ({ ...b, avgPrice: (b.avgPrice as number).toFixed(6) }));
  s.last.blocks = s.last.blocks.replace(
    /(\d\d-\d\d \d\d:\d\d)-(\d\d:\d\d) (G\d+) \d+% · \S+ \2-(\S+) \3 (\d+%) f/g,
    '$1-$4 $3 $5'
  );
  for (const k of ['net', 'refNet']) delete s.last[k];
  // The card "Einde saldering" is gone, with what it was worked out from.
  for (const k of ['reasons', 'planNotes', 'saldering']) delete s[k];
  if (s.today) delete (s.today as Record<string, unknown>).salderingEur;
  return s;
}

interface Was {
  status: Record<string, unknown>;
  records: unknown[];
  writes: unknown[];
  said: unknown[];
  now: Record<string, unknown> | null;
}
const fixture = JSON.parse(
  readFileSync(
    path.resolve(process.cwd(), 'test/fixtures/one-battery-055.json'),
    'utf8'
  )
) as Record<'shadow' | 'live', Was>;

describe('one separate battery: equal to 0.5.5', () => {
  it('the fixture is a real run: a plan, four records of each kind, writes in Live', () => {
    for (const mode of ['shadow', 'live'] as const) {
      const was = fixture[mode];
      expect(was.records).toHaveLength(8);
      expect(was.status).not.toHaveProperty('batteries');
      expect(was.status.lastError).toBeNull();
    }
    expect(fixture.shadow.writes).toEqual([]);
    expect(fixture.live.writes.length).toBeGreaterThan(0);
  });

  it.each([
    ['shadow', 'as the app calls it', {}],
    ['shadow', 'the setting saved', { saved: USE_A }],
    ['shadow', 'without the list of devices', { list: false }],
    ['live', 'as the app calls it', {}],
    ['live', 'the setting saved', { saved: USE_A }],
    ['live', 'without the list of devices', { list: false }],
  ] as const)('%s, %s', async (mode, _label, options) => {
    const was = fixture[mode];
    const x = world({ mode, ...options });
    for (let i = 0; i < 4; i++) await x.run();
    expect(json(x.stored())).toEqual(was.records);
    expect(json(x.w.a.writes)).toEqual(was.writes);
    expect(json(x.said)).toEqual(renamed(was.said));
    const st = x.service.status();
    expect(st.plan!.blocks[1]).toMatchObject({ a: 'G1800', full: true });
    expect(asPlanned(st)).toMatchObject(asPlanned(was.status));
    expect(json(await x.service.nowReading())).toMatchObject(was.now ?? {});
    expect(x.service.status()).not.toHaveProperty('batteries');
  });
});
