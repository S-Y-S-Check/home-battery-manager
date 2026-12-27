/**
 * A small PNG reader for the tests of the store pictures (0.5.6):
 * size and colour type from the header, and the pixels of an 8-bit picture
 * that is not interlaced. Uses node:zlib only, so the tests need no image
 * library (sharp is not a dependency of the app).
 */
import { inflateSync } from 'node:zlib';

export interface PngInfo {
  width: number;
  height: number;
  /** 0 grey, 2 RGB, 3 palette, 4 grey with alpha, 6 RGB with alpha. */
  colorType: number;
  bitDepth: number;
}

export interface PngPixels {
  width: number;
  height: number;
  /** 3 = RGB, 4 = RGBA; grey pictures are widened to these. */
  channels: 3 | 4;
  data: Uint8Array;
}

const SIGNATURE = Buffer.from([0x89, 0x50, 0x4e, 0x47, 0x0d, 0x0a, 0x1a, 0x0a]);

interface Chunk {
  type: string;
  data: Buffer;
}

function chunks(buf: Buffer): Chunk[] {
  if (buf.length < 8 || !buf.subarray(0, 8).equals(SIGNATURE))
    throw new Error('not a PNG file');
  const out: Chunk[] = [];
  let at = 8;
  while (at + 8 <= buf.length) {
    const length = buf.readUInt32BE(at);
    const type = buf.toString('latin1', at + 4, at + 8);
    out.push({ type, data: buf.subarray(at + 8, at + 8 + length) });
    at += 12 + length;
    if (type === 'IEND') break;
  }
  return out;
}

/** A byte of the picture; outside it (cannot happen after the length checks) 0. */
const at = (bytes: ArrayLike<number>, i: number): number => bytes[i] ?? 0;

function header(list: Chunk[]): PngInfo & { interlace: number } {
  const ihdr = list[0];
  if (!ihdr || ihdr.type !== 'IHDR' || ihdr.data.length < 13)
    throw new Error('PNG without header');
  return {
    width: ihdr.data.readUInt32BE(0),
    height: ihdr.data.readUInt32BE(4),
    bitDepth: at(ihdr.data, 8),
    colorType: at(ihdr.data, 9),
    interlace: at(ihdr.data, 12),
  };
}

/** Size, colour type and bit depth, read from the header only. */
export function pngInfo(buf: Buffer): PngInfo {
  const { width, height, colorType, bitDepth } = header(chunks(buf));
  return { width, height, colorType, bitDepth };
}

const SAMPLES: Record<number, number> = { 0: 1, 2: 3, 4: 2, 6: 4 };

/** All pixels as RGB or RGBA bytes. Only 8-bit, not interlaced, no palette. */
export function pngPixels(buf: Buffer): PngPixels {
  const list = chunks(buf);
  const { width, height, colorType, bitDepth, interlace } = header(list);
  const samples = SAMPLES[colorType];
  if (bitDepth !== 8 || interlace !== 0 || samples === undefined) {
    throw new Error(
      `unsupported PNG (bit depth ${bitDepth}, colour type ${colorType}, interlace ${interlace})`
    );
  }
  const raw = inflateSync(
    Buffer.concat(list.filter(c => c.type === 'IDAT').map(c => c.data))
  );
  const stride = width * samples;
  if (raw.length < (stride + 1) * height) throw new Error('PNG data too short');
  const px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = at(raw, y * (stride + 1));
    const src = y * (stride + 1) + 1;
    const dst = y * stride;
    for (let i = 0; i < stride; i++) {
      const a = i >= samples ? at(px, dst + i - samples) : 0;
      const b = y > 0 ? at(px, dst + i - stride) : 0;
      const c = y > 0 && i >= samples ? at(px, dst + i - stride - samples) : 0;
      let add = 0;
      if (filter === 1) add = a;
      else if (filter === 2) add = b;
      else if (filter === 3) add = (a + b) >> 1;
      else if (filter === 4) {
        const p = a + b - c;
        const pa = Math.abs(p - a);
        const pb = Math.abs(p - b);
        const pc = Math.abs(p - c);
        add = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else if (filter !== 0) throw new Error(`unknown PNG filter ${filter}`);
      px[dst + i] = (at(raw, src + i) + add) & 0xff;
    }
  }
  if (samples >= 3)
    return { width, height, channels: samples as 3 | 4, data: px };
  // grey (with or without alpha) widened to RGB(A)
  const channels = samples === 1 ? 3 : 4;
  const data = new Uint8Array(width * height * channels);
  for (let i = 0; i < width * height; i++) {
    const g = at(px, i * samples);
    data[i * channels] = g;
    data[i * channels + 1] = g;
    data[i * channels + 2] = g;
    if (channels === 4) data[i * channels + 3] = at(px, i * samples + 1);
  }
  return { width, height, channels, data };
}

/** The pixel at (x, y) as [r, g, b, a]; a is 255 for a picture without alpha. */
export function pixelAt(
  p: PngPixels,
  x: number,
  y: number
): [number, number, number, number] {
  const i = (y * p.width + x) * p.channels;
  return [
    at(p.data, i),
    at(p.data, i + 1),
    at(p.data, i + 2),
    p.channels === 4 ? at(p.data, i + 3) : 255,
  ];
}
