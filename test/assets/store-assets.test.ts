/**
 * The pictures of the App Store and the widget picker (0.5.6).
 *
 * `homey app validate --level publish` checks only the small and large app and
 * driver images (homey-lib, _validateImages); the xlarge sizes, the widget
 * previews and the content of the icons are checked by nothing. These tests
 * hold what Athom's guidelines ask (1.4 to 1.6 and 1.10) as far as a file can
 * show it: sizes, a filled app image, white driver images, transparent
 * previews, flat black icons, and that no file is still the one of the app
 * this one was derived from.
 *
 * The pictures are drawn outside this repository; after a visible change in
 * a widget its preview drawing is adjusted there.
 */
import { describe, it, expect } from 'vitest';
import { createHash } from 'node:crypto';
import { existsSync, readdirSync, readFileSync, statSync } from 'node:fs';
import path from 'node:path';
import { deflateSync } from 'node:zlib';
import { pixelAt, pngInfo, pngPixels, type PngPixels } from './png';

const ROOT = process.cwd();
const file = (...parts: string[]): string => path.join(ROOT, ...parts);
const dirs = (name: string): string[] =>
  readdirSync(file(name))
    .filter(d => statSync(file(name, d)).isDirectory())
    .sort();

const DRIVERS = dirs('drivers');
const WIDGETS = dirs('widgets');
const MODES = ['light', 'dark'] as const;

/** Sizes of homey-lib (lib/App/index.js, IMAGE_SIZES). */
const APP_SIZES = {
  small: [250, 175],
  large: [500, 350],
  xlarge: [1000, 700],
} as const;
const DRIVER_SIZES = {
  small: [75, 75],
  large: [500, 500],
  xlarge: [1000, 1000],
} as const;
const SIZE_NAMES = ['small', 'large', 'xlarge'] as const;

/** Corners and the middle of each edge. */
function borderPoints(p: PngPixels): Array<[number, number]> {
  const r = p.width - 1;
  const b = p.height - 1;
  const mx = Math.floor(p.width / 2);
  const my = Math.floor(p.height / 2);
  return [
    [0, 0],
    [r, 0],
    [0, b],
    [r, b],
    [mx, 0],
    [mx, b],
    [0, my],
    [r, my],
  ];
}

describe('png reader of the tests', () => {
  it('reads size, colour type and pixels of a hand-made picture', () => {
    const chunk = (type: string, data: Buffer): Buffer => {
      const head = Buffer.alloc(8);
      head.writeUInt32BE(data.length, 0);
      head.write(type, 4, 'latin1');
      return Buffer.concat([head, data, Buffer.alloc(4)]);
    };
    const ihdr = Buffer.alloc(13);
    ihdr.writeUInt32BE(2, 0);
    ihdr.writeUInt32BE(2, 4);
    ihdr[8] = 8;
    ihdr[9] = 6;
    // row 1 unfiltered, row 2 with the "up" filter: the same pixels again
    const rows = Buffer.from([
      0, 255, 0, 0, 255, 0, 0, 255, 0, 2, 0, 0, 0, 0, 0, 0, 0, 0,
    ]);
    const png = Buffer.concat([
      Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]),
      chunk('IHDR', ihdr),
      chunk('IDAT', deflateSync(rows)),
      chunk('IEND', Buffer.alloc(0)),
    ]);
    expect(pngInfo(png)).toEqual({
      width: 2,
      height: 2,
      colorType: 6,
      bitDepth: 8,
    });
    const p = pngPixels(png);
    expect(p.channels).toBe(4);
    expect(pixelAt(p, 0, 0)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(p, 1, 0)).toEqual([0, 0, 255, 0]);
    expect(pixelAt(p, 0, 1)).toEqual([255, 0, 0, 255]);
    expect(pixelAt(p, 1, 1)).toEqual([0, 0, 255, 0]);
    expect(() => pngInfo(Buffer.from('not a picture'))).toThrow();
  });
});

describe('app image (guideline 1.4)', () => {
  for (const size of SIZE_NAMES) {
    it(`${size} has the exact size, no transparency and no white edge`, () => {
      const buf = readFileSync(file('assets', 'images', `${size}.png`));
      const [w, h] = APP_SIZES[size];
      expect(pngInfo(buf)).toMatchObject({ width: w, height: h, bitDepth: 8 });
      const p = pngPixels(buf);
      if (p.channels === 4) {
        let seeThrough = 0;
        for (let i = 3; i < p.data.length; i += 4)
          if (p.data[i] !== 255) seeThrough++;
        expect(seeThrough).toBe(0);
      }
      // the background must reach every edge: no white (or nearly white) there
      for (const [x, y] of borderPoints(p)) {
        const [r, g, b] = pixelAt(p, x, y);
        expect(Math.min(r, g, b), `(${x}, ${y})`).toBeLessThan(200);
      }
    });
  }
});

describe('driver images (guideline 1.4.3)', () => {
  it('there are drivers to check', () => {
    expect(DRIVERS.length).toBeGreaterThanOrEqual(4);
  });
  for (const driver of DRIVERS) {
    for (const size of SIZE_NAMES) {
      it(`${driver} ${size} has the exact size and a white background`, () => {
        const buf = readFileSync(
          file('drivers', driver, 'assets', 'images', `${size}.png`)
        );
        const [w, h] = DRIVER_SIZES[size];
        expect(pngInfo(buf)).toMatchObject({
          width: w,
          height: h,
          bitDepth: 8,
        });
        const p = pngPixels(buf);
        for (const [x, y] of borderPoints(p).slice(0, 4)) {
          const [r, g, b, a] = pixelAt(p, x, y);
          expect(Math.min(r, g, b, a), `(${x}, ${y})`).toBeGreaterThanOrEqual(
            250
          );
        }
      });
    }
  }
  it('every driver has its own picture', () => {
    const hashes = DRIVERS.map(d =>
      createHash('sha1')
        .update(
          readFileSync(file('drivers', d, 'assets', 'images', 'large.png'))
        )
        .digest('hex')
    );
    expect(new Set(hashes).size).toBe(DRIVERS.length);
  });
});

/**
 * The store wants the device itself, not a drawing of it (guidelines of Athom,
 * 01-01-2027). Up to 0.7.7 these were drawings. What a photo has and the
 * drawings had not: hundreds of colours.
 */
describe('the pictures are photos', () => {
  const colours = (...rel: string[]): number => {
    const p = pngPixels(readFileSync(file(...rel)));
    const seen = new Set<string>();
    for (let y = 0; y < p.height; y += 5)
      for (let x = 0; x < p.width; x += 5)
        seen.add(pixelAt(p, x, y).slice(0, 3).join());
    return seen.size;
  };
  it.each(DRIVERS)('%s', driver => {
    // The P1 meter is white on white: few colours, and still a picture of it.
    expect(
      colours('drivers', driver, 'assets', 'images', 'xlarge.png')
    ).toBeGreaterThan(driver === 'p1meter' ? 60 : 300);
  });
  it('the app', () => {
    expect(colours('assets', 'images', 'xlarge.png')).toBeGreaterThan(1000);
  });
});

describe('widget previews (guideline 1.10)', () => {
  it('there are nine widgets', () => {
    expect(WIDGETS).toEqual([
      'appliances',
      'base',
      'battery',
      'cost',
      'energy',
      'flows',
      'plan',
      'prices',
      'sun',
    ]);
  });
  const hashes = new Map<string, string>();
  for (const widget of WIDGETS) {
    for (const mode of MODES) {
      it(`${widget} ${mode} is 1024 x 1024 with a transparent background`, () => {
        const name = file('widgets', widget, `preview-${mode}.png`);
        expect(existsSync(name), name).toBe(true);
        const buf = readFileSync(name);
        hashes.set(
          `${widget}/${mode}`,
          createHash('sha1').update(buf).digest('hex')
        );
        // Athom's template is 1024 x 1024; the build scales it to squares of
        // 128 to 512 px, so another shape would be cropped
        expect(pngInfo(buf)).toEqual({
          width: 1024,
          height: 1024,
          colorType: 6,
          bitDepth: 8,
        });
        const p = pngPixels(buf);
        for (const [x, y] of borderPoints(p)) {
          expect(pixelAt(p, x, y)[3], `alpha at (${x}, ${y})`).toBe(0);
        }
        let clear = 0;
        for (let i = 3; i < p.data.length; i += 4) if (p.data[i] === 0) clear++;
        // no painted backdrop: the CLI template has 39 % clear pixels
        expect(clear / (p.width * p.height)).toBeGreaterThanOrEqual(0.3);
        // the card of the template (896 x 500 at 64, 262) is there and solid
        const inCard: Array<[number, number]> = [
          [100, 512],
          [924, 512],
          [512, 285],
          [512, 740],
        ];
        for (const [x, y] of inCard) {
          expect(pixelAt(p, x, y)[3], `card at (${x}, ${y})`).toBe(255);
        }
        // and nothing is drawn above or below it
        expect(pixelAt(p, 512, 200)[3]).toBe(0);
        expect(pixelAt(p, 512, 900)[3]).toBe(0);
      });
    }
  }
  it('light differs from dark and every widget has its own drawing', () => {
    expect(hashes.size).toBe(WIDGETS.length * 2);
    expect(new Set(hashes.values()).size).toBe(WIDGETS.length * 2);
  });
});

describe('icons (guidelines 1.5 and 1.6)', () => {
  const ICONS = [
    'assets/icon.svg',
    ...DRIVERS.map(d => `drivers/${d}/assets/icon.svg`),
  ];
  const read = (rel: string): string =>
    readFileSync(file(...rel.split('/')), 'utf8').replace(/\r\n/g, '\n');
  const drawing = (rel: string): string =>
    read(rel).replace(/<!--[\s\S]*?-->/g, '');

  for (const rel of ICONS) {
    it(`${rel} is a flat black drawing on a 960 canvas`, () => {
      const svg = drawing(rel);
      expect(svg).toContain('viewBox="0 0 960 960"');
      expect(svg).not.toMatch(
        /<image|<linearGradient|<radialGradient|<filter|<pattern|<mask|<text|<style|<use|href=/i
      );
      expect(svg).not.toMatch(/\sstyle=|opacity=/i);
      // Homey shows the icon in one colour: any paint must be black (or none)
      const paints = [...svg.matchAll(/\s(?:fill|stroke)="([^"]*)"/g)].map(m =>
        (m[1] ?? '').toLowerCase()
      );
      for (const paint of paints) {
        expect(['#000', '#000000', 'black', 'none', 'currentcolor']).toContain(
          paint
        );
      }
      // no background: no rectangle over the whole canvas
      expect(svg).not.toMatch(/<rect[^>]*width="960"[^>]*height="960"/);
      expect(svg).toMatch(/<(path|rect|circle)\s/);
    });
  }
  it('the app icon is not a driver icon and the driver icons differ', () => {
    const shapes = ICONS.map(rel => drawing(rel).replace(/\s+/g, ' ').trim());
    expect(new Set(shapes).size).toBe(ICONS.length);
  });
});

describe('no picture of the app this one was derived from', () => {
  // sha1 of the files that were byte-identical to the AECC app up to 0.5.5
  // (SVG hashed with LF line ends, so a checkout with CRLF gives the same)
  const OLD: Array<[string, string]> = [
    ['assets/icon.svg', '9a2728a57c338c02c332a7dcec063653d2020397'],
    ['assets/images/small.png', '2960fdf5fb8a3ce0c07ffc76a525496d9ac308ec'],
    ['assets/images/large.png', '2ff806c95e715c8acf352403f180743c0a21ca1e'],
    ['assets/images/xlarge.png', '83e604cc986d75348b44ed9b9b24d083dbac7a36'],
    [
      'drivers/battery/assets/icon.svg',
      '4281144404681a7b336e93f529af35fe53dd58fd',
    ],
    ['drivers/pv/assets/icon.svg', '9c52eacb74959b711b32253198208630301a5d4f'],
    [
      'drivers/battery/assets/images/large.png',
      'e1203d2eff6e87c4ed164a86075bdb654ed2aa4f',
    ],
    [
      'drivers/pv/assets/images/large.png',
      '500ac320d31299a458ffeb395716c64e5a782769',
    ],
  ];
  const OLD_HASHES = new Set(OLD.map(([, hash]) => hash));
  const sha1 = (rel: string): string => {
    const buf = readFileSync(file(...rel.split('/')));
    const data = rel.endsWith('.svg')
      ? Buffer.from(buf.toString('utf8').replace(/\r\n/g, '\n'), 'utf8')
      : buf;
    return createHash('sha1').update(data).digest('hex');
  };
  for (const [rel] of OLD) {
    it(`${rel} is a new file`, () => {
      expect(OLD_HASHES.has(sha1(rel))).toBe(false);
    });
  }
});
