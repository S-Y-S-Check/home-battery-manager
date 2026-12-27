import { describe, expect, it } from 'vitest';
import { batteryNameWithoutId } from './device-name';

describe('batteryNameWithoutId', () => {
  it('removes the id wherever it stands, in any case', () => {
    expect(batteryNameWithoutId('Accu ABC123XYZ zolder', 'ABC123XYZ')).toBe(
      'Accu zolder'
    );
    expect(batteryNameWithoutId('abc123xyz', ' ABC123XYZ ')).toBe('');
    expect(batteryNameWithoutId('A ABC123XYZ B ABC123XYZ', 'ABC123XYZ')).toBe(
      'A B'
    );
  });

  it('removes the id from the default name of an older battery', () => {
    expect(batteryNameWithoutId('Thuisaccu SN0042TEST', 'SN0042TEST')).toBe(
      'Thuisaccu'
    );
    expect(batteryNameWithoutId('Home battery SN0042TEST', 'SN0042TEST')).toBe(
      'Home battery'
    );
  });

  it('leaves a name without the id alone', () => {
    expect(batteryNameWithoutId('Thuisaccu', 'ABC123XYZ')).toBe('Thuisaccu');
  });

  it('reads the id as text, not as a pattern', () => {
    expect(batteryNameWithoutId('Accu 10.0.0.5:8080', '10.0.0.5:8080')).toBe(
      'Accu'
    );
    expect(batteryNameWithoutId('Accu 10x0x0x5:8080', '10.0.0.5:8080')).toBe(
      'Accu 10x0x0x5:8080'
    );
  });

  it('does not strip a very short id, which could be any word', () => {
    expect(batteryNameWithoutId('Accu 1', '1')).toBe('Accu 1');
  });
});
