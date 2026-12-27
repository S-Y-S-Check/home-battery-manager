import { describe, expect, it } from 'vitest';
import { findHostPortCollision, type PairedDeviceLike } from './driver-pairing';

/**
 * 0.5.1: the battery driver's "host and port already in use"
 * message names the paired device. A battery added from discovery before
 * 0.5.0 is named "Thuisaccu <serial>" by default, its data id being that
 * serial: the message must not show it.
 */
describe('findHostPortCollision: no serial in the name', () => {
  function device(
    name: string,
    id: string | null,
    storedSerial: string | null = null
  ): PairedDeviceLike {
    return {
      getName: () => name,
      getSettings: () => ({ host: '192.168.1.50', port: 8080 }),
      getData: () => (id === null ? {} : { id }),
      getStoreValue: (key: string) => (key === 'serial' ? storedSerial : null),
    };
  }

  it('leaves the serial out of an old default name', () => {
    expect(
      findHostPortCollision(
        [device('Thuisaccu SN0042TEST', 'SN0042TEST')],
        '192.168.1.50',
        8080
      )
    ).toBe('Thuisaccu');
    expect(
      findHostPortCollision(
        [device('Home battery SN0042TEST', 'SN0042TEST')],
        '192.168.1.50',
        8080
      )
    ).toBe('Home battery');
  });

  it('also leaves out the stored serial when the data id is another number', () => {
    expect(
      findHostPortCollision(
        [device('Thuisaccu ABCD1234XYZ', 'P1-LIKE-ID', 'ABCD1234XYZ')],
        '192.168.1.50',
        8080
      )
    ).toBe('Thuisaccu');
  });

  it('says "…" when the name was nothing but the serial', () => {
    expect(
      findHostPortCollision(
        [device('SN0042TEST', 'SN0042TEST')],
        '192.168.1.50',
        8080
      )
    ).toBe('…');
  });

  it('keeps a name the user gave, and a device without data as before', () => {
    expect(
      findHostPortCollision(
        [device('Accu garage', 'SN0042TEST')],
        '192.168.1.50',
        8080
      )
    ).toBe('Accu garage');
    expect(
      findHostPortCollision(
        [
          {
            getName: () => 'Kitchen battery',
            getSettings: () => ({ host: '192.168.1.50', port: 8080 }),
          },
        ],
        '192.168.1.50',
        8080
      )
    ).toBe('Kitchen battery');
  });
});
