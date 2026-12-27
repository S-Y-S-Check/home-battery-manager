import { describe, expect, it } from 'vitest';
import { blockAt, readSchedule, DAYS, type Day } from '../../lib/ems/schedule';
import {
  nl,
  openSettings,
  type FakeEl,
  type SettingsPage,
} from './page-runner';

/**
 * P20 (F5): tab Sturing en schema shows the week schedule at a glance above
 * the blocks: seven rows (ma–zo) of 24 hours, read only. Each block in the
 * colour of its action, empty = the strategy above. A block past midnight
 * goes on into the next morning, as lib/ems/schedule.ts counts it; a block
 * on one date shows only in its own week, outlined. A tap names the block.
 */

const read = (s: string): string =>
  s
    .replace(/\u00a0/g, ' ')
    .replace(/\u2060/g, '')
    .replace(/\u2011/g, '-');

// Wednesday 23 December 2026, 12:00 (local): the week of Monday the 21st.
const NOW = new Date(2026, 11, 23, 12, 0, 0).getTime();
const MONDAY = new Date(2026, 11, 21);
const BLOCKS = [
  // Monday 22:00 – Tuesday 02:00.
  {
    days: ['ma'],
    from: '22:00',
    to: '02:00',
    action: { kind: 'charge', w: 2000 },
  },
  // Sunday 23:00 – Monday 01:00: wraps to the Monday at the top.
  {
    days: ['zo'],
    from: '23:00',
    to: '01:00',
    action: { kind: 'strategy', strategy: 'hold' },
  },
  // Only on Wednesday the 23rd, 10:00–11:00.
  {
    days: [],
    date: '2026-12-23',
    from: '10:00',
    to: '11:00',
    action: { kind: 'discharge', w: 800 },
  },
  // Only on a date in another week: not in this grid.
  {
    days: [],
    date: '2027-01-06',
    from: '10:00',
    to: '12:00',
    action: { kind: 'discharge', w: 800 },
  },
  // Overlaps the first on Monday 23:00–24:00: the first wins.
  {
    days: ['ma'],
    from: '23:00',
    to: '24:00',
    action: { kind: 'strategy', strategy: 'self_charge' },
  },
];

function cells(s: SettingsPage, blocks: unknown[]): number[][] {
  return s.page.schWeekCells(blocks, new s.page.Date(MONDAY.getTime()));
}
const q = (hm: string): number =>
  Number(hm.slice(0, 2)) * 4 + Number(hm.slice(3, 5)) / 15;

describe('the week grid: which block holds', () => {
  it('a block past midnight goes on into the next morning', () => {
    const s = openSettings({ nowMs: NOW });
    const g = cells(s, BLOCKS);
    // Monday from 22:00 to the end of the day: block 1.
    expect(g[0]![q('21:45')]).toBe(-1);
    expect(g[0]!.slice(q('22:00'))).toEqual(Array(8).fill(0));
    // Tuesday from 00:00 to 02:00, then empty.
    expect(g[1]!.slice(0, 8)).toEqual(Array(8).fill(0));
    expect(g[1]![q('02:00')]).toBe(-1);
    // Sunday 23:00 → Monday 01:00 (the top row: the week goes round).
    expect(g[6]!.slice(q('23:00'))).toEqual([1, 1, 1, 1]);
    expect(g[0]!.slice(0, 4)).toEqual([1, 1, 1, 1]);
    expect(g[0]![q('01:00')]).toBe(-1);
    // The other days are empty at night.
    expect(g[2]![0]).toBe(-1);
  });

  it('a block on one date only in its own week', () => {
    const s = openSettings({ nowMs: NOW });
    const g = cells(s, BLOCKS);
    expect(g[2]!.slice(q('10:00'), q('11:00'))).toEqual([2, 2, 2, 2]);
    expect(g[2]![q('11:00')]).toBe(-1);
    expect(g.flat()).not.toContain(3);
  });

  it('counts as lib/ems/schedule.ts does (blockAt), quarter by quarter', () => {
    const s = openSettings({ nowMs: NOW });
    const g = cells(s, BLOCKS);
    const { schedule } = readSchedule({ base: 'ems', blocks: BLOCKS });
    const iso = (k: number): string => {
      const d = new Date(MONDAY.getTime());
      d.setDate(d.getDate() + k);
      const p = (n: number) => (n < 10 ? '0' : '') + n;
      return `${d.getFullYear()}-${p(d.getMonth() + 1)}-${p(d.getDate())}`;
    };
    for (let r = 0; r < 7; r++) {
      for (let k = 0; k < 96; k++) {
        const b = blockAt(schedule, DAYS[r] as Day, k * 15, iso(r), iso(r - 1));
        expect(g[r]![k], `${DAYS[r]} ${k}`).toBe(
          b ? schedule.blocks.indexOf(b) : -1
        );
      }
    }
  });
});

describe('the week grid on the tab', () => {
  function tab(blocks: unknown[]): SettingsPage {
    const s = openSettings({ nowMs: NOW });
    s.settings.emsSchedule = { base: 'ems', blocks };
    s.page.showTab(s.homey, 'schedule');
    return s;
  }
  const runs = (s: SettingsPage): FakeEl[] =>
    s
      .byId('schWeek')
      .all()
      .filter(x => x.getAttribute('class') === 'sch-week-run');

  it('draws each block in the colour of its action, a date outlined', () => {
    const s = tab(BLOCKS);
    const box = s.byId('schWeek');
    expect(read(box.textContent)).toContain(
      read(nl('settings.schedule.week_title'))
    );
    const fills = runs(s).map(r => [
      r.getAttribute('data-block'),
      r.getAttribute('fill'),
      r.getAttribute('stroke'),
    ]);
    expect(fills).toContainEqual(['1', '#2f6fdb', null]);
    expect(fills).toContainEqual(['2', '#8c96a5', null]);
    expect(fills).toContainEqual(['3', '#7b5cc9', 'currentColor']);
    expect(fills.map(f => f[0])).not.toContain('4');
    // Block 5 is hidden behind block 1 (the first wins).
    expect(fills.map(f => f[0])).not.toContain('5');
    // Mon 22–24, Tue 00–02, Sun 23–24, Mon 00–01, Wed 10–11.
    expect(runs(s)).toHaveLength(5);
    const legend = read(box.querySelector('.ov-legend')!.textContent);
    expect(legend).toContain(read(nl('settings.schedule.week_charge')));
    expect(legend).toContain(read(nl('settings.schedule.st_hold')));
    expect(legend).toContain(
      read(nl('settings.schedule.week_empty')).replace(
        '{base}',
        read(nl('settings.schedule.st_ems'))
      )
    );
    expect(legend).toContain(read(nl('settings.schedule.week_date')));
    expect(legend).not.toContain(read(nl('settings.schedule.st_self')));
  });

  it('a tap names the block', () => {
    const s = tab(BLOCKS);
    const run = runs(s).find(r => r.getAttribute('data-block') === '1')!;
    const line = s.byId('schWeek').querySelector('.sch-week-read')!;
    expect(line.hidden).toBe(true);
    run.fire('click');
    expect(line.hidden).toBe(false);
    expect(read(line.textContent)).toBe(
      read(nl('settings.schedule.block')) + ' 1 · 22:00–02:00'
    );
  });

  it('follows a change in the cards, and is gone without blocks', () => {
    const s = tab(BLOCKS.slice(0, 1));
    expect(runs(s)).toHaveLength(2);
    const stored = JSON.stringify(s.settings.emsSchedule);
    const to = s.byId('schBlocks').querySelectorAll('select')[1]!;
    to.value = '24:00';
    to.fire('change');
    expect(runs(s)).toHaveLength(1);
    // 0.7.0: on the screen only, until it is put in the schedule.
    expect(JSON.stringify(s.settings.emsSchedule)).toBe(stored);
    s.byId('schBlocks').press(nl('settings.schedule.remove'));
    expect(s.byId('schWeek').children).toHaveLength(0);
  });
});
