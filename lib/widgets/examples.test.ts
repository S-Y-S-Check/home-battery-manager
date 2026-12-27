import { describe, expect, it } from 'vitest';
import { EXAMPLE_AT, widgetExamples } from './examples';
import {
  WIDGET_KINDS,
  type AppliancesWidget,
  type BaseWidget,
  type BatteryWidget,
  type CostWidget,
  type EnergyWidget,
  type PlanWidget,
  type PricesWidget,
  type SunWidget,
} from './view';

describe('widget examples for the help (0.4.22)', () => {
  const all = widgetExamples();
  const of = <T>(kind: string): T => all.find(x => x.kind === kind)!.data as T;

  it('gives all nine widgets once, with their settings', () => {
    expect(all.map(x => x.kind).sort()).toEqual([...WIDGET_KINDS].sort());
    expect(all.find(x => x.kind === 'plan')!.settings).toEqual({
      day: 'next24',
    });
    expect(all.find(x => x.kind === 'flows')!.settings).toEqual({
      plugs: '5',
      period: 'now',
    });
    // Plain data, as the API sends it.
    expect(JSON.parse(JSON.stringify(all))).toEqual(all);
  });

  it('battery now: 45 %, giving 593 W, the evening from the battery', () => {
    const b = of<BatteryWidget>('battery');
    expect(b).toMatchObject({
      ok: true,
      socPct: 45,
      batteryW: -593,
      batteryText: 'levert',
      modeText: 'Schaduw · de app rekent mee, stuurt niet',
    });
    expect(b.action).toMatchObject({ code: 's', until: '19:30' });
    expect(b.next).toMatchObject({ code: 'h', from: '19:30' });
  });

  it('energy now and its flows: the house from the battery, split over plugs', () => {
    const e = of<EnergyWidget>('energy');
    expect(e.flows).toEqual([
      { from: 'battery', to: 'house', w: 593 },
      { from: 'grid', to: 'house', w: 7 },
    ]);
    expect(e.today).toMatchObject({ selfPct: 34, sunUsedPct: 98 });
    const f = of<EnergyWidget>('flows');
    const plugs = f.flows.filter(x => x.to.startsWith('house:'));
    expect(plugs.length).toBeGreaterThanOrEqual(5);
    // Never more than the house uses.
    expect(f.flows.reduce((s, x) => s + x.w, 0)).toBeLessThanOrEqual(601);
    expect(f.todayFlows.some(x => x.to === 'house:Server')).toBe(true);
  });

  it('the plan: two days, charging in the cheap night, the reserve kept', () => {
    const p = of<PlanWidget>('plan');
    expect(p.days.map(d => d.label)).toEqual([
      'vandaag vr 11-12',
      'morgen za 12-12',
    ]);
    expect(p.days.every(d => d.cells.length === 96)).toBe(true);
    const tomorrow = p.days[1]!.cells;
    // 03:00–05:00 charging, then the battery for the morning.
    expect(tomorrow[12]![0]).toBe('c');
    expect(tomorrow[19]![0]).toBe('c');
    expect(tomorrow[29]![0]).toBe('s');
    expect(Math.min(...tomorrow.map(c => c[1] ?? 100))).toBe(30);
    // Before 18:30 today: what the battery did (measured).
    expect(p.days[0]!.cells[10]![4]).toBe(1);
    expect(p.now).toBe(EXAMPLE_AT);
  });

  it('prices: today and tomorrow, the cheapest two hours in the night', () => {
    const p = of<PricesWidget>('prices');
    expect(p.days.map(d => d.label)).toEqual([
      'vandaag vr 11-12',
      'morgen za 12-12',
    ]);
    expect(p.now?.of).toBe(96);
    expect(p.nowWord).toBe('duur');
    expect(p.days[0]!.minAt).toBe('04:00');
    expect(p.days[1]!.best2h).toMatchObject({ from: '03:00', to: '05:00' });
  });

  it('what a kWh cost: four days, the stored power, the week', () => {
    const c = of<CostWidget>('cost');
    expect(c.days.map(d => d.label)).toEqual([
      'ma 07-12',
      'di 08-12',
      'wo 09-12',
      'do 10-12',
    ]);
    expect(c.week).toMatchObject({ n: 4, cheaper: 2, dearer: 2 });
  });

  it('the sun: two planes, the curve of tomorrow', () => {
    const s = of<SunWidget>('sun');
    expect(s).toMatchObject({
      todayKwh: 1.6,
      tomorrowKwh: 1.3,
      measuredKwh: 1.4,
    });
    expect(Math.max(...s.curve!.w)).toBeGreaterThan(250);
    // 0.5.0 (D3b): the help picture shows the steps and the weather.
    expect(s.stepWords).toMatchObject({
      today: 'goed',
      tomorrow: 'matig',
      weatherToday: 'half bewolkt',
      weatherTomorrow: 'regen',
    });
  });

  it('big consumers: the dishwasher tonight, the washing machine after it', () => {
    const a = of<AppliancesWidget>('appliances');
    expect(a.list.map(x => [x.name, x.start])).toEqual([
      ['Vaatwasser', 'vannacht 03:00'],
      ['Wasmachine', 'vannacht 04:30'],
      ['Droger', null],
    ]);
    expect(a.fixed).toBe(2);
  });

  it('stand-by: 150 W, the nights and what is on', () => {
    const b = of<BaseWidget>('base');
    expect(b).toMatchObject({ baseW: 150, baseEurYear: 517 });
    expect(b.nights).toHaveLength(7);
    expect(b.parts.map(x => x.name)).toEqual([
      'Server',
      'Modem',
      'Pc',
      'Tv',
      'de rest',
    ]);
  });
});
