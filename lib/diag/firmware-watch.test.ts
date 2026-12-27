import { describe, expect, it } from 'vitest';
import { messageHost } from '../homey/message-host';
import {
  firmwareStep,
  firmwareText,
  readFirmware,
  type FirmwareRecord,
} from './firmware-watch';

const NOW = '2026-12-23T04:31:00.000Z';
const stored: FirmwareRecord = {
  version: '1.4.9.9.9.3.8',
  since: '2026-12-22T21:00:00.000Z',
  before: null,
  source: 'identity',
};

describe('firmwareStep', () => {
  it('keeps the first version it sees without a word', () => {
    expect(firmwareStep(null, ' 1.4.9.9.9.3.8 ', 'identity', NOW)).toEqual({
      record: {
        version: '1.4.9.9.9.3.8',
        since: NOW,
        before: null,
        source: 'identity',
      },
      change: null,
    });
  });

  it('tells a change once, and keeps what it was', () => {
    const first = firmwareStep(stored, '1.4.9.10.1', 'identity', NOW);
    expect(first).toEqual({
      record: {
        version: '1.4.9.10.1',
        since: NOW,
        before: '1.4.9.9.9.3.8',
        source: 'identity',
      },
      change: { from: '1.4.9.9.9.3.8', to: '1.4.9.10.1' },
    });
    expect(firmwareStep(first.record, '1.4.9.10.1', 'identity', NOW)).toEqual({
      record: null,
      change: null,
    });
  });

  it.each([undefined, null, '', '  ', 'unknown', 14, 'x1'.repeat(30)])(
    'a reading of %j says nothing',
    reading => {
      expect(firmwareStep(stored, reading, 'identity', NOW)).toEqual({
        record: null,
        change: null,
      });
      expect(firmwareStep(null, reading, 'identity', NOW).record).toBeNull();
    }
  );

  it('two texts by turns, each minute: one message, not one a minute', () => {
    let record: FirmwareRecord | null = stored;
    const told: string[] = [];
    for (let i = 0; i < 300; i++) {
      const step = firmwareStep(
        record,
        i % 2 === 0 ? '1.5.0' : stored.version,
        'identity',
        new Date(Date.parse(NOW) + i * 60_000).toISOString()
      );
      record = step.record ?? record;
      if (step.change) told.push(`${step.change.from} ${step.change.to}`);
    }
    expect(told).toEqual([`${stored.version} 1.5.0`]);
    // What it says now is still known.
    expect(record).toMatchObject({ version: stored.version, before: '1.5.0' });
  });

  it('back to the old version after a day is told, and so is a third one', () => {
    const now = firmwareStep(stored, '1.5.0', 'identity', NOW).record!;
    const later = (hours: number): string =>
      new Date(Date.parse(NOW) + hours * 3_600_000).toISOString();
    const back = (hours: number) =>
      firmwareStep(now, stored.version, 'identity', later(hours));
    expect(back(23).change).toBeNull();
    expect(back(23).record?.version).toBe(stored.version);
    expect(back(24).change).toEqual({ from: '1.5.0', to: stored.version });
    expect(firmwareStep(now, '1.6.0', 'identity', later(1)).change).toEqual({
      from: '1.5.0',
      to: '1.6.0',
    });
  });

  it('never compares the two places a version comes from', () => {
    // The named field after the identity: left out, whatever it says.
    expect(firmwareStep(stored, 'V2.0', 'field', NOW)).toEqual({
      record: null,
      change: null,
    });
    // The identity after the field: takes over in silence.
    const field: FirmwareRecord = { ...stored, source: 'field' };
    expect(firmwareStep(field, 'V2.0', 'identity', NOW)).toEqual({
      record: { version: 'V2.0', since: NOW, before: null, source: 'identity' },
      change: null,
    });
    expect(firmwareStep(field, field.version, 'identity', NOW)).toEqual({
      record: stored,
      change: null,
    });
    // Only the field: a change of it counts.
    expect(firmwareStep(field, '1.5', 'field', NOW).change).toEqual({
      from: '1.4.9.9.9.3.8',
      to: '1.5',
    });
  });
});

describe('readFirmware', () => {
  it('reads what was stored and refuses anything else', () => {
    expect(readFirmware(stored)).toEqual(stored);
    for (const raw of [undefined, null, 'x', {}, { version: '1.0' }]) {
      expect(readFirmware(raw)).toBeNull();
    }
  });
});

describe('firmwareText', () => {
  it('names both versions, and what to do, in both languages', () => {
    const change = { from: '1.4.9', to: '1.5.0' };
    expect(firmwareText(change, 'nl')).toBe(
      'Je accu heeft nieuwe software (firmware) gekregen: 1.4.9 werd 1.5.0. Dat deed deze app niet. Let een dag op of de accu het plan nog volgt. Doet hij dat niet, zet de app dan op Schaduw (tab Sturing).'
    );
    expect(firmwareText(change, 'en')).toBe(
      'Your battery has new software (firmware): 1.4.9 became 1.5.0. This app did not do that. Keep an eye out for a day to see whether the battery still follows the plan. If it does not, set the app to Shadow (Steering tab).'
    );
  });
});

it('with more than one battery the message says which', () => {
  const change = { from: '1.4.9', to: '1.5.0' };
  expect(firmwareText(change, 'nl', 'Accu zolder')).toContain(
    'Je accu “Accu zolder” heeft nieuwe software (firmware)'
  );
  expect(firmwareText(change, 'en', 'Attic')).toContain(
    'Your battery “Attic” has new software (firmware)'
  );
});

describe('messageHost', () => {
  it('is the app when it can send messages, else null', () => {
    const app = { deviceMessage: async () => undefined };
    expect(messageHost(app)).toBe(app);
    for (const other of [null, undefined, 'app', {}, { deviceMessage: 1 }]) {
      expect(messageHost(other)).toBeNull();
    }
  });
});
