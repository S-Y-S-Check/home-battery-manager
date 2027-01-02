import { describe, expect, it } from 'vitest';
import { nl, openSettings, type FakeEl } from './page-runner';

/**
 * 0.6.1: tab Systeem, Database: the memory in plain words (now and the
 * peak apart, no "(v8)" or "(memoryUsage)"), a line of the last 48 hours,
 * and how the history from Insights is fetched.
 */

const NOW_S = Date.parse('2026-12-21T19:15:00Z') / 1000;

function status(extra: Record<string, unknown> = {}) {
  return {
    storage: { layer: 1, attempts: [] },
    recorder: { errors: [] },
    growth: {},
    webApi: {},
    summary: {},
    lastValues: [],
    events: [],
    memory: {
      heapUsedMb: 26,
      heapTotalMb: 31,
      maxRssMb: 136.3,
      source: 'v8',
    },
    ...extra,
  };
}

function render(s: Record<string, unknown>): FakeEl {
  const page = openSettings();
  page.page.renderDatabase(page.homey, s);
  return page.byId('database');
}

const plain = (s: string): string => s.replace(/\u00a0/g, ' ');
const rows = (box: FakeEl): string[][] =>
  box
    .querySelectorAll('tr')
    .map(tr =>
      tr.childNodes.map(c => plain(typeof c === 'string' ? c : c.textContent))
    );

describe('Hulp, Systeem: the memory now and its peak', () => {
  it('two rows in plain words, the hint under the peak', () => {
    const box = render(status());
    const all = rows(box);
    expect(all).toContainEqual([nl('settings.db.memory'), 'heap 26 / 31 MB']);
    expect(all).toContainEqual([nl('settings.db.memory_peak'), '136,3 MB']);
    expect(nl('settings.db.memory')).toBe('JavaScript-geheugen nu');
    expect(nl('settings.db.memory_peak')).toBe('Hoogste piek sinds de start');
    const text = plain(box.textContent);
    expect(text).not.toMatch(/\(v8\)|\(memoryUsage\)|max RSS/);
    expect(text).toContain(plain(nl('settings.db.mem_max_hint')));
  });

  it('without a peak: one row, no hint', () => {
    const box = render(
      status({
        memory: {
          heapUsedMb: 20,
          heapTotalMb: 25,
          maxRssMb: null,
          source: 'v8',
        },
      })
    );
    const labels = rows(box).map(r => r[0]);
    expect(labels).toContain(nl('settings.db.memory'));
    expect(labels).not.toContain(nl('settings.db.memory_peak'));
    expect(box.textContent).not.toContain(nl('settings.db.mem_max_hint'));
  });

  it('the limit is told as what it is: observed, not published', () => {
    expect(nl('settings.db.mem_steps_hint')).not.toContain('150–165');
    expect(plain(nl('settings.db.mem_steps_hint'))).toMatch(
      /^Homey waarschuwt als een app boven ongeveer 150 MB komt .*Athom heeft deze grens niet gepubliceerd/
    );
  });
});

describe('Hulp, Systeem: the memory line of 48 hours', () => {
  const q = (i: number): number => NOW_S - 48 * 3600 + i * 900;
  const line = {
    fromS: NOW_S - 48 * 3600,
    toS: NOW_S,
    heap: [
      [q(0), 24.3],
      [q(1), 26.1],
      [q(2), 25],
      // a restart: a gap of more than half an hour
      [q(10), 22],
    ],
    peak: [
      [q(0), 134.3],
      [q(1), 136.3],
      [q(2), 136.3],
      [q(10), 110.2],
    ],
  };

  it('heap solid, peak as a dashed step line, broken at a gap', () => {
    const box = render(status({ memLine: line }));
    const svg = box.querySelectorAll('svg');
    expect(svg).toHaveLength(1);
    const paths = svg[0]!.querySelectorAll('path');
    expect(paths).toHaveLength(2);
    const [peak, heap] = paths;
    expect(peak!.getAttribute('stroke-dasharray')).toBe('4,2');
    expect(heap!.getAttribute('stroke-dasharray')).toBeNull();
    // Step line: across, then up or down.
    expect(peak!.getAttribute('d')).toMatch(/^M[\d.]+ [\d.]+H[\d.]+V[\d.]+/);
    // Two pieces each: the gap breaks the line.
    expect(heap!.getAttribute('d')!.split('M')).toHaveLength(3);
    expect(peak!.getAttribute('d')!.split('M')).toHaveLength(3);
    const text = plain(box.textContent);
    expect(text).toContain(nl('settings.db.mem_line_title'));
    expect(text).toContain(nl('settings.db.mem_line_hint'));
    expect(text).toContain('110,2 MB');
    expect(text).toContain('22,0 MB');
  });

  it('nothing to draw: no line and no sentence', () => {
    for (const m of [
      undefined,
      null,
      'garbage',
      { fromS: 1, toS: 0, heap: [], peak: [] },
      { ...line, heap: [], peak: [[q(0), 'x']] },
    ]) {
      const box = render(status({ memLine: m }));
      expect(box.querySelectorAll('svg')).toHaveLength(0);
      expect(box.textContent).not.toContain(nl('settings.db.mem_line_hint'));
    }
  });
});

describe('Hulp, Systeem: the memory according to Homey (0.6.3)', () => {
  const h = (i: number): number => NOW_S - 7 * 86400 + i * 3600;
  const mem = {
    nowMb: 124.3,
    nowAtS: NOW_S - 120,
    nowMin: 5,
    fromS: NOW_S - 7 * 86400,
    toS: NOW_S,
    stepS: 3600,
    points: [
      [h(0), 93.5],
      [h(1), 102],
      // two hours missing: still one line
      [h(3), 104],
      // a night off
      [h(12), 95],
      [h(13), 106.4],
    ],
  };
  const texts = ['mem_homey_line', 'mem_homey_ago', 'mem_homey_hint'].map(k =>
    nl(`settings.db.${k}`)
  );

  it('the first memory row, in plain words', () => {
    const all = rows(render(status({ memHomey: mem })));
    const at = all.findIndex(r => r[0] === nl('settings.db.memory'));
    expect(all[at - 1]).toEqual([
      'Geheugen volgens Homey',
      '124 MB (gemiddelde van de laatste 5 minuten)',
    ]);
  });

  it('a line of 7 days, broken only at a real gap', () => {
    const box = render(status({ memHomey: mem }));
    const svg = box.querySelectorAll('svg');
    expect(svg).toHaveLength(1);
    const paths = svg[0]!.querySelectorAll('path');
    expect(paths).toHaveLength(1);
    expect(paths[0]!.getAttribute('d')!.split('M')).toHaveLength(3);
    expect(svg[0]!.getAttribute('aria-label')).toBe(texts[0]);
    const text = plain(box.textContent);
    for (const t of texts) expect(text).toContain(t);
    expect(text).toContain('106 MB');
    expect(text).not.toContain(nl('settings.db.mem_line_ago'));
  });

  it('only now, or only the line: what there is, with the sentence', () => {
    const now = render(status({ memHomey: { ...mem, points: [] } }));
    expect(now.querySelectorAll('svg')).toHaveLength(0);
    expect(now.textContent).toContain(texts[2]);
    const line = render(status({ memHomey: { ...mem, nowMb: null } }));
    expect(line.querySelectorAll('svg')).toHaveLength(1);
    expect(line.textContent).toContain(texts[2]);
    expect(rows(line).map(r => r[0])).not.toContain('Geheugen volgens Homey');
  });

  it('no answer: the tab as it was', () => {
    const before = render(status()).textContent;
    for (const m of [undefined, null, 'x', {}, { nowMb: null, points: 'x' }]) {
      expect(render(status({ memHomey: m })).textContent).toBe(before);
    }
  });
});

describe('Hulp, Systeem: requests that took the backup route', () => {
  const http = {
    fallbacks: 3,
    solved: 2,
    lastAt: NOW_S * 1000,
    lastReason: 'HPE_INVALID_CONSTANT',
  };

  it('a row with how often, and what it means', () => {
    const box = render(status({ http }));
    const row = rows(box).find(r => r[0] === 'Opgehaald via omweg');
    // 0.7.7: in the language of the page, whatever this computer writes.
    const when = new Date(NOW_S * 1000).toLocaleString('nl-NL');
    expect(when).not.toMatch(/[AP]M/);
    expect(row?.[1]).toBe(
      `3 keer sinds de start, 2 keer gelukt · laatste: ${when} (HPE_INVALID_CONSTANT)`
    );
    expect(box.textContent).toContain(nl('settings.db.http_fall_hint'));
  });

  it('never needed, or an older answer: the tab as it was', () => {
    const before = render(status()).textContent;
    const none = { fallbacks: 0, solved: 0, lastAt: null, lastReason: null };
    expect(render(status({ http: none })).textContent).toBe(before);
    expect(before).not.toContain('omweg');
  });
});

describe('Hulp, Systeem: the history from Insights', () => {
  it('a muted line under its row says when and how calmly', () => {
    const box = render(status({ backfill: null }));
    expect(box.textContent).toContain(nl('settings.db.insights_note'));
    expect(nl('settings.db.insights_note')).toMatch(
      /^Begint 3 minuten na het starten van de app; vóór elke vraag aan Homey 2 seconden pauze/
    );
  });

  it('Instellen, Opnemen says it is fetched in blocks, one value at a time', () => {
    const intro = plain(nl('settings.record.intro'));
    expect(intro).toContain(
      'in blokken van een uur (laatste 14 dagen) of van 6 uur'
    );
    expect(intro).toContain('één waarde tegelijk');
  });
});
