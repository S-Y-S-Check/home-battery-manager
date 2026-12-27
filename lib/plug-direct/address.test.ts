import { describe, expect, it } from 'vitest';
import {
  nextPlace,
  parseStoredAddress,
  plugAddress,
  privateIpv4,
} from './address';

describe('privateIpv4: only the home network', () => {
  it.each([
    ['192.168.1.20', '192.168.1.20'],
    [' 10.0.0.7 ', '10.0.0.7'],
    ['172.16.0.1', '172.16.0.1'],
    ['172.31.255.254', '172.31.255.254'],
    ['http://192.168.1.20/', '192.168.1.20'],
  ])('accepts %s', (typed, host) => {
    expect(privateIpv4(typed)).toBe(host);
  });

  it.each([
    '8.8.8.8',
    '172.15.0.1',
    '172.32.0.1',
    '192.169.1.1',
    '127.0.0.1',
    '0.0.0.0',
    '169.254.1.1',
    '100.64.0.1',
    '192.168.1',
    '192.168.1.256',
    '192.168.001.020',
    '192.168.1.20:81',
    '192.168.1.20/other',
    '192.168.1.20@example.com',
    'plug.local',
    'example.com',
    'fe80::1',
    '3232235796',
    '',
    null,
    42,
  ])('refuses %s', typed => {
    expect(privateIpv4(typed)).toBeNull();
  });
});

describe('plugAddress', () => {
  it('takes port 80 when none is given', () => {
    for (const port of [undefined, null, '', ' ']) {
      expect(plugAddress('192.168.1.20', port)).toEqual({
        host: '192.168.1.20',
        port: 80,
      });
    }
  });

  it('takes the typed port, and refuses one that is none', () => {
    expect(plugAddress('192.168.1.20', '8080')?.port).toBe(8080);
    for (const port of [0, 65536, 1.5, 'x', -1]) {
      expect(plugAddress('192.168.1.20', port)).toBeNull();
    }
  });
});

it('a stored address is checked again', () => {
  expect(parseStoredAddress({ host: '192.168.1.20', port: 80 })).toEqual({
    host: '192.168.1.20',
    port: 80,
  });
  for (const stored of [null, 'x', {}, { host: '8.8.8.8', port: 80 }]) {
    expect(parseStoredAddress(stored)).toBeNull();
  }
});

it('nextPlace: every other place in turn, null when there is none', () => {
  const [a, b, c] = [1, 2, 3].map(n => ({ host: `10.0.0.${n}`, port: 80 }));
  const places = [a!, b!, c!];
  expect(nextPlace(places, a!)).toEqual(b);
  expect(nextPlace(places, b!)).toEqual(c);
  expect(nextPlace(places, c!)).toEqual(a);
  expect(nextPlace([a!, b!], c!)).toEqual(a);
  expect(nextPlace([a!, a!, c!], a!)).toEqual(c);
  expect(nextPlace([a!, a!], a!)).toBeNull();
  expect(nextPlace([], a!)).toBeNull();
});
