import { describe, expect, it } from 'vitest';
import { MemProbe, memPoint, memStepText, type MemPoint } from './mem-probe';

function fakeReads(peaks: Array<number | null>): () => MemPoint {
  let i = 0;
  return () => ({
    maxRssMb: peaks[Math.min(i++, peaks.length - 1)] ?? null,
    heapUsedMb: 15,
    heapTotalMb: 21.4,
  });
}

describe('mem probe (0.4.11)', () => {
  it('keeps a task that raised the peak, with the rise, heap and time', () => {
    let t = 1000;
    const kept: string[] = [];
    const probe = new MemProbe({
      read: fakeReads([111.3, 132.2]),
      now: () => (t += 420),
    });
    probe.onStep(step => kept.push(memStepText(step)));
    expect(probe.run('pagina: /ems/shadow', () => 7)).toBe(7);
    expect(probe.steps()).toHaveLength(1);
    expect(probe.steps()[0]).toMatchObject({
      task: 'pagina: /ems/shadow',
      fromMb: 111.3,
      toMb: 132.2,
      heapTotalMb: 21.4,
      with: [],
    });
    expect(kept).toEqual([
      'pagina: /ems/shadow: piek 111,3 → 132,2 MB (+20,9) · heap 21,4 MB · 420 ms',
    ]);
  });

  it('skips small rises, unknown peaks and keeps only the last ones', () => {
    const probe = new MemProbe({
      read: fakeReads([
        100,
        100.3,
        100.3,
        null,
        100.3,
        101.3,
        101.3,
        102.3,
        102.3,
        103.3,
      ]),
      keep: 2,
    });
    probe.run('a', () => null);
    probe.run('b', () => null);
    probe.run('c', () => null);
    probe.run('d', () => null);
    probe.run('e', () => null);
    expect(probe.steps().map(s => s.task)).toEqual(['d', 'e']);
  });

  it('names the outer and concurrent tasks, and still returns or throws', async () => {
    const probe = new MemProbe({
      read: fakeReads([100, 100, 104, 106]),
    });
    const out = await probe.runAsync('planrun', async () =>
      probe.run('planrun · profiel', () => 'p')
    );
    expect(out).toBe('p');
    expect(probe.steps().map(s => [s.task, s.with])).toEqual([
      ['planrun · profiel', ['planrun']],
      ['planrun', []],
    ]);
    expect(() =>
      probe.run('fout', () => {
        throw new Error('x');
      })
    ).toThrow('x');
    await expect(
      probe.runAsync('fout', () => Promise.reject(new Error('y')))
    ).rejects.toThrow('y');
  });

  it('a rise between two tasks is kept as "tussen taken", after the last one', () => {
    let t = 0;
    const probe = new MemProbe({
      read: fakeReads([100, 100, 121, 121]),
      now: () => (t += 1000),
    });
    probe.run('pagina · getEmsShadow', () => null);
    probe.run('database · minuut', () => null);
    expect(probe.steps()).toEqual([
      expect.objectContaining({
        task: 'tussen taken',
        fromMb: 100,
        toMb: 121,
        ms: 1000,
        with: ['na pagina · getEmsShadow'],
      }),
    ]);
  });

  it('0.4.12: a rise while a task runs is that task\'s, not "tussen taken"', async () => {
    const probe = new MemProbe({ read: fakeReads([92, 100, 100, 100]) });
    let release: () => void = () => undefined;
    const minute = probe.runAsync(
      'database · minuut',
      () => new Promise<void>(r => (release = r))
    );
    probe.run('nu (pagina, widgets)', () => null);
    release();
    await minute;
    expect(probe.steps().map(s => s.task)).toEqual(['database · minuut']);
  });

  it('never breaks the task when reading or recording fails', () => {
    const probe = new MemProbe({
      read: () => {
        throw new Error('no rusage');
      },
    });
    expect(probe.run('x', () => 1)).toBe(1);
    const p2 = new MemProbe({ read: fakeReads([1, 5]) });
    p2.onStep(() => {
      throw new Error('db closed');
    });
    expect(p2.run('y', () => 2)).toBe(2);
    expect(p2.steps()).toHaveLength(1);
    expect(
      memStepText({ ...p2.steps()[0]!, heapTotalMb: null, with: ['z'] })
    ).toContain('· tegelijk: z');
    // 0.4.29: a step of a plan run is the same rise, not a task beside.
    const step = p2.steps()[0]!;
    const of = (task: string, others: string[]): string =>
      memStepText({ ...step, task, with: others });
    expect(of('planrun · plan', ['planrun'])).toMatch(
      /ms · onderdeel van planrun$/
    );
    expect(of('tussen taken', ['na planrun'])).toMatch(/ms · na planrun$/);
    expect(of('planrun', [])).toMatch(/ ms$/);
  });

  it('tells which task is in progress, by its exact name (0.6.3)', async () => {
    const probe = new MemProbe({ read: () => memPoint() });
    let end = () => {};
    const run = probe.runAsync(
      'planrun',
      () => new Promise<void>(resolve => (end = resolve))
    );
    expect(probe.isRunning('planrun', 'groep bewaken')).toBe(true);
    expect(probe.isRunning('groep bewaken', 'plan')).toBe(false);
    end();
    await run;
    expect(probe.isRunning('planrun', 'groep bewaken')).toBe(false);
  });

  it('reads the real process', () => {
    const p = memPoint();
    expect(typeof p.maxRssMb).toBe('number');
    expect(p.heapTotalMb).toBeGreaterThan(0);
  });
});
