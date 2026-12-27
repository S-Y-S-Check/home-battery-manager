import { describe, expect, it } from 'vitest';
import {
  CheckRoute,
  NAME_SILENCE,
  NUMBER_AGAIN_MAX_MS,
  NUMBER_AGAIN_MS,
  REGISTER_SILENCE,
} from './check-route';
import { planMinSoc, planWorkMode } from './control';

/** 0.6.7: how a battery is asked what it holds, learned from its answers. */

const COMMAND = planWorkMode('self_consumption_local', 'sunpura');
const ALL = [
  'EnergyManagement',
  'AIEnabled',
  'MeterEnabled',
  'ScheduledModeEnabled',
  'PowerControlPeriod1',
];
// What the schedule watch reads: no AI and no meter.
const WATCH = {
  EnergyManagement: '1',
  ScheduledModeEnabled: '1',
  PowerControlPeriod1: '0,0:0,0:0,0,0,0,100,10',
  MeterSelector: '50',
};

const silent = (route: CheckRoute, n: number): void => {
  for (let i = 0; i < n; i++) route.noteRegisters(false);
};

describe('CheckRoute', () => {
  it('a battery nobody knows, or that answers neither: by number, as before', () => {
    const route = new CheckRoute();
    expect([route.afterWrite, route.drift]).toEqual(['register', 'register']);
    silent(route, 100);
    // An answer by name without any name of a command teaches nothing.
    route.noteNames({ MeterSelector: '50', AIEnabled: '', MeterEnabled: null });
    expect([route.afterWrite, route.drift]).toEqual(['register', 'register']);
  });

  it('answers by name: the check after a write at once, the drift check only when numbers stay silent', () => {
    const route = new CheckRoute();
    silent(route, REGISTER_SILENCE - 1);
    route.noteNames(WATCH);
    expect([route.afterWrite, route.drift]).toEqual(['name', 'register']);
    silent(route, 1);
    expect([route.afterWrite, route.drift]).toEqual(['name', 'name']);
  });

  it('one answer by number, also a late one, and it stays by number', () => {
    const route = new CheckRoute();
    route.noteNames(WATCH);
    silent(route, REGISTER_SILENCE);
    expect(route.drift).toBe('name');
    route.noteRegisters(true);
    silent(route, 100);
    expect([route.afterWrite, route.drift]).toEqual(['register', 'register']);
  });

  it('by name is not final: a question by number now and then, less and less often', () => {
    const route = new CheckRoute();
    route.noteNames(WATCH);
    // Still by number: nothing extra to ask.
    expect(route.numberDue(Infinity)).toBe(false);
    silent(route, REGISTER_SILENCE);
    const waits: number[] = [];
    const due = (): number => {
      let ms = 0;
      while (!route.numberDue(ms)) ms += 60_000;
      return ms;
    };
    for (let i = 0; i < 6; i++) {
      waits.push(due() / 60_000);
      route.noteRegisters(false);
      route.noteNumberSilent();
    }
    expect(waits).toEqual([5, 10, 20, 40, 60, 60]);
    expect(due()).toBe(NUMBER_AGAIN_MAX_MS);
    route.noteReconnect();
    expect(due()).toBe(NUMBER_AGAIN_MS);
    // One answer and the drift check, with its correction, is by number.
    route.noteRegisters(true);
    expect([route.drift, route.numberDue(Infinity)]).toEqual([
      'register',
      false,
    ]);
  });

  it('asks every name, until a question with an unknown name stays silent', () => {
    const route = new CheckRoute();
    route.noteNames(WATCH);
    for (let i = 0; i < NAME_SILENCE; i++) {
      expect(route.names(COMMAND).sort()).toEqual([...ALL].sort());
      route.noteNamesSilent(ALL);
    }
    expect(route.names(COMMAND).sort()).toEqual([
      'EnergyManagement',
      'PowerControlPeriod1',
      'ScheduledModeEnabled',
    ]);
    // Read elsewhere after all (the diagnostics button): asked again.
    route.noteNames({ AIEnabled: 0, MeterEnabled: 1 });
    expect(route.names(COMMAND)).toHaveLength(5);
  });

  it('silence on known names only takes no name away', () => {
    const route = new CheckRoute();
    route.noteNames({ ...WATCH, AIEnabled: '0', MeterEnabled: '1' });
    for (let i = 0; i < 10; i++) route.noteNamesSilent(ALL);
    expect(route.names(COMMAND)).toHaveLength(5);
  });

  it('a charge limit has nothing to ask by name', () => {
    expect(new CheckRoute().names(planMinSoc(10))).toEqual([]);
  });
});
