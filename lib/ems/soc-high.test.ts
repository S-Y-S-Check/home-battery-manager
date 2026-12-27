import { readdirSync, readFileSync } from 'node:fs';
import path from 'node:path';
import { describe, expect, it } from 'vitest';
import { ID, NOW, USE_BOTH, world } from '../../test/set-world';
import {
  HIGH_SAVE_MS,
  HIGH_TRUST_MS,
  nextSocHigh,
  readSocHigh,
  SOC_HIGH_META,
  SocHighMemory,
  type MetaStore,
} from './soc-high';

const MIN = 60_000;
const T0 = Date.parse('2026-12-18T05:00:00Z');

/** A database that outlives the app. */
function disk(): MetaStore & { kv: Map<string, string>; writes: number } {
  const kv = new Map<string, string>();
  return {
    kv,
    writes: 0,
    getMeta: k => kv.get(k) ?? null,
    setMeta(k, v) {
      this.writes += 1;
      kv.set(k, v);
    },
  };
}
const at = (min: number, socPct: number | null, id = 'bat') => ({
  id,
  at: T0 + min * MIN,
  socPct,
  floorPct: 10,
});

describe('above 80 % since the battery was last empty', () => {
  it('true after a high charge, until it is empty; then false until the next', () => {
    const d = disk();
    const m = new SocHighMemory();
    const run = (min: number, soc: number) => m.step(d, at(min, soc));
    expect(run(0, 60)).toBeNull(); // not known yet
    expect(run(5, 80)).toBeNull(); // not above it
    expect(run(10, 81)).toBe(true);
    expect(run(40, 50)).toBe(true);
    expect(run(80, 12)).toBe(true);
    expect(run(100, 11)).toBe(false); // as the label "Leeg" counts
    expect(run(140, 40)).toBe(false);
    expect(run(180, 80)).toBe(false);
    expect(run(200, 92)).toBe(true);
  });

  it('a restart of the app does not lose it', () => {
    const d = disk();
    new SocHighMemory().step(d, at(0, 92));
    expect(new SocHighMemory().step(d, at(30, 45))).toBe(true);
    new SocHighMemory().step(d, at(40, 10));
    expect(new SocHighMemory().step(d, at(50, 45))).toBe(false);
  });

  it('not known after a long time without a reading, or for another battery', () => {
    const d = disk();
    new SocHighMemory().step(d, at(0, 92));
    const late = HIGH_TRUST_MS / MIN + 1;
    expect(new SocHighMemory().step(d, at(late, 45))).toBeNull();
    expect(new SocHighMemory().step(d, at(10, 45, 'other'))).toBeNull();
    // The same while the app runs: the battery did not answer.
    const m = new SocHighMemory();
    expect(m.step(d, at(10, null))).toBe(true);
    expect(m.step(d, at(late, null))).toBeNull();
    // A clock that was set back: not known either.
    expect(new SocHighMemory().step(d, at(-5, 45))).toBeNull();
  });

  it('writes when it changes and once in a while, not every run', () => {
    const d = disk();
    const m = new SocHighMemory();
    const last = 120;
    for (let min = 0; min <= last; min += 1) m.step(d, at(min, 90 - min / 4));
    expect(d.writes).toBe(1 + (last * MIN) / HIGH_SAVE_MS);
    // So a restart right after finds one that is young enough.
    expect(new SocHighMemory().step(d, at(last + 40, 50))).toBe(true);
  });

  it('a database that fails changes nothing for the run', () => {
    const broken: MetaStore = {
      getMeta: () => {
        throw new Error('locked');
      },
      setMeta: () => {
        throw new Error('full');
      },
    };
    const m = new SocHighMemory();
    expect(m.step(broken, at(0, 92))).toBe(true);
    expect(m.step(broken, at(5, 60))).toBe(true);
  });

  it('reads only what it wrote itself', () => {
    for (const raw of [null, '', '{', 'null', '[]', '{"id":"a","high":1}'])
      expect(readSocHigh(raw)).toBeNull();
    const good = { id: 'a', high: true, at: 1 };
    expect(readSocHigh(JSON.stringify(good))).toEqual(good);
    expect(nextSocHigh(null, { ...at(0, 50), floorPct: null })).toBeNull();
    expect(SOC_HIGH_META).toBe('socHigh');
  });
});

describe('in the plan run', () => {
  const high = (x: ReturnType<typeof world>) =>
    x.service.status().highSinceEmpty;

  it('the status keeps it over a restart of the app', async () => {
    const x = world();
    await x.run();
    expect(high(x)).toBeNull();
    x.w.a.soc = 92;
    await x.run();
    x.w.a.soc = 30;
    await x.run();
    expect(high(x)).toBe(true);
    x.restart();
    await x.run();
    expect(high(x)).toBe(true);
    x.w.a.soc = 10;
    await x.run();
    x.w.a.soc = 30;
    x.restart();
    await x.run();
    expect(high(x)).toBe(false);
  });

  it('with more than one battery: not known', async () => {
    const x = world({ second: true, saved: USE_BOTH });
    x.w.a.soc = x.w.b!.soc = 92;
    await x.run();
    expect(high(x)).toBeNull();
  });

  it('Live decides, writes and stores the same with it on, off or not known', async () => {
    const worlds = [true, false, null].map(was => {
      const x = world({ mode: 'live' });
      if (was !== null)
        x.s.setMeta(
          SOC_HIGH_META,
          JSON.stringify({ id: ID.bat, high: was, at: NOW })
        );
      return x;
    });
    for (const x of worlds) for (let i = 0; i < 4; i++) await x.run();
    expect(worlds.map(high)).toEqual([true, false, null]);
    const seen = worlds.map(x => ({
      status: { ...x.service.status(), highSinceEmpty: null },
      stored: x.stored(),
      writes: x.w.a.writes,
      said: x.said,
    }));
    expect(seen[0]!.writes.length).toBeGreaterThan(0);
    expect(seen[1]).toEqual(seen[0]);
    expect(seen[2]).toEqual(seen[0]);
  });
});

describe('display only: the plan and the steering never read it', () => {
  const root = path.join(__dirname, '../..');
  const files = (dir: string): string[] =>
    readdirSync(path.join(root, dir), { withFileTypes: true }).flatMap(e =>
      e.isDirectory()
        ? files(`${dir}/${e.name}`)
        : /(?<!\.test)\.ts$/.test(e.name)
          ? [`${dir}/${e.name}`]
          : []
    );
  const all = [...files('lib'), ...files('drivers'), 'app.ts', 'api.ts'];
  const naming = (word: RegExp): string[] =>
    all.filter(f => word.test(readFileSync(path.join(root, f), 'utf8'))).sort();

  it('only the words of "leeg om" name the flag of the status', () => {
    expect(naming(/highSinceEmpty/)).toEqual([
      'lib/ems/shadow.ts', // puts it in the status
      'lib/view/now-match.ts', // the rule of the words
      'lib/widgets/view.ts', // the widget
    ]);
    // In the plan run: its type, and the one place that fills it, after the
    // plan and the steering of that run.
    const run = readFileSync(path.join(root, 'lib/ems/shadow.ts'), 'utf8');
    expect(run.match(/highSinceEmpty/g)).toHaveLength(2);
    expect(run.match(/this\.socHigh\b/g)).toHaveLength(1);
    expect(run).toMatch(/highSinceEmpty: set\s*\?\s*null\s*: this\.socHigh/);
  });

  it('and nothing else uses the module or its place in the database', () => {
    expect(naming(/soc-high'|SocHighMemory|SOC_HIGH_META/)).toEqual([
      'lib/ems/shadow.ts',
      'lib/ems/soc-high.ts',
    ]);
  });
});
