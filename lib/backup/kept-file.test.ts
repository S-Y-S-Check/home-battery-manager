import { readFileSync } from 'node:fs';
import { afterAll, expect, it } from 'vitest';
import {
  CLEAN,
  house,
  live,
  NEW_BATTERY,
  OLD_BATTERY,
  Shelf,
  ZONE,
} from '../../test/backup/house';
import { SQLITE_SCHEMA_VERSION } from '../db/sqlite-storage';
import { checkFile, checkHere, Intake, prepare, readHead } from './file';
import { merge } from './merge';

/**
 * A back-up as version 0.7.2 made it, the first one that could: what people
 * have on a stick at home. This file is never made again. When this test fails,
 * a change of the database or of the check would refuse every back-up of then:
 * see to it that those are still taken (a table or an index that is not there
 * yet: made, not missed), and add a file of the new version beside this one.
 */
const FILE = readFileSync('test/fixtures/backup/made-by-0.7.2.hbm');
/** The moment it was made: 5-12-2026, 01:02:10. */
const MADE_S = 1_796_428_930;
const HOUR = 3600;
const breathe = async (): Promise<void> => {};

const shelf = new Shelf();
afterAll(() => shelf.clear());

it('a back-up of 0.7.2 can be put back, whatever version it is now', async () => {
  const head = readHead(FILE.subarray(0, 8192), FILE.length, '99.0.0');
  expect(head.later).toBe(false);
  expect(head.label.schema).toBeLessThanOrEqual(SQLITE_SCHEMA_VERSION);
  const nowMs = (MADE_S + 40 * 86_400) * 1000;
  checkHere(head.label, { homey: head.label.homey, zone: ZONE, nowMs });

  const intake = await Intake.open(shelf.dir, head);
  await intake.put(head.start, FILE.subarray(head.start));
  const { work, inside, devices } = await checkFile(intake, {
    breathe,
    step: () => {},
  });
  expect([...devices].sort()).toEqual([OLD_BATTERY, 'p1', 'plug']);
  expect(inside.own.map(o => [o.kind, o.powers, o.sets?.order_base])).toEqual([
    ['battery', { chargeW: 2400, dischargeW: 800 }, '6'],
    ['plug', undefined, undefined],
  ]);
  expect(inside.settings).toMatchObject({
    planSettings: { batteryKwh: 7.2, reserveSocPct: 30 },
    emsBatteries: { order: [OLD_BATTERY] },
    emsMains: '1x35',
    recRawRetentionDays: 90,
    weekStart: 'sun',
  });

  // A clean installation of some hours, with the battery paired again.
  const back = MADE_S + 2 * HOUR;
  const nowS = back + 3 * HOUR;
  const now = shelf.db('now');
  await live(now, house('kept file'), CLEAN, back, nowS, { pairedAt: back });
  const ids = new Map([[OLD_BATTERY, NEW_BATTERY]]);
  await prepare(work, { ids, checks: {}, breathe });
  const m = await merge(work, shelf.at('now'), {
    zone: ZONE,
    nowS,
    sinceS: 0,
    repaired: [NEW_BATTERY],
    rawDays: 90,
    battery: NEW_BATTERY,
    settings: 'backup',
    safe: false,
    breathe,
  });
  expect(m).toMatchObject({ did: 'merged', firstDay: '2026-12-05' });

  const db = new (process.getBuiltinModule('node:sqlite').DatabaseSync)(work);
  const count = (table: string, where: string): unknown =>
    db.prepare(`SELECT count(*) AS n FROM ${table} WHERE ${where}`).get()!.n;
  const { rows } = head.label;
  expect(count('minute', `ts < ${MADE_S}`)).toBe(rows.minute);
  expect(count('raw', `ts < ${MADE_S}`)).toBe(rows.raw);
  expect(count('minute', `ts >= ${back}`)).toBe(180);
  expect(count('insights', '1')).toBe(rows.insights);
  expect(count('event', '1')).toBe(rows.event);
  expect(count('context', "source = 'energy:day'")).toBe(1);
  db.close();
});
