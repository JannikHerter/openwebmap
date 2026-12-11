import { crc32, deflateSync, inflateSync } from "node:zlib";

/** An image as 8-bit RGBA, row by row from the top. */
export interface Rgba {
  width: number;
  height: number;
  data: Uint8Array;
}

const SIGNATURE = Uint8Array.from([137, 80, 78, 71, 13, 10, 26, 10]);

/**
 * Decodes a PNG of 8 bits per sample, not interlaced: what DWD's map server sends (RGBA,
 * colour type 6), plus RGB, grey and palette images, so another server setting doesn't break
 * the radar. Anything else throws.
 */
export function decodePng(png: Uint8Array): Rgba {
  if (png.length < 8 || SIGNATURE.some((b, i) => png[i] !== b)) throw new Error("not a PNG");
  const view = new DataView(png.buffer, png.byteOffset, png.byteLength);
  let width = 0;
  let height = 0;
  let type = -1;
  let palette: Uint8Array | undefined;
  let alpha: Uint8Array | undefined;
  const idat: Uint8Array[] = [];
  for (let at = 8; at + 8 <= png.length; ) {
    const len = view.getUint32(at);
    const kind = String.fromCharCode(...png.subarray(at + 4, at + 8));
    const body = png.subarray(at + 8, at + 8 + len);
    if (kind === "IHDR") {
      width = view.getUint32(at + 8);
      height = view.getUint32(at + 12);
      const depth = body[8];
      type = body[9] ?? -1;
      if (depth !== 8 || body[12] !== 0) throw new Error("PNG: only 8 bits, not interlaced");
    } else if (kind === "PLTE") palette = body;
    else if (kind === "tRNS") alpha = body;
    else if (kind === "IDAT") idat.push(body);
    else if (kind === "IEND") break;
    at += 12 + len;
  }
  const channels = { 0: 1, 2: 3, 3: 1, 4: 2, 6: 4 }[type];
  if (!channels || !width || !height) throw new Error(`PNG: colour type ${type} not supported`);
  const raw = inflateSync(Buffer.concat(idat));
  const stride = width * channels;
  if (raw.length < (stride + 1) * height) throw new Error("PNG: truncated");
  const px = new Uint8Array(stride * height);
  for (let y = 0; y < height; y++) {
    const filter = raw[y * (stride + 1)];
    const src = y * (stride + 1) + 1;
    const out = y * stride;
    for (let x = 0; x < stride; x++) {
      const v = raw[src + x] ?? 0;
      const a = x >= channels ? (px[out + x - channels] ?? 0) : 0;
      const b = y > 0 ? (px[out - stride + x] ?? 0) : 0;
      const c = x >= channels && y > 0 ? (px[out - stride + x - channels] ?? 0) : 0;
      let p: number;
      if (filter === 0) p = 0;
      else if (filter === 1) p = a;
      else if (filter === 2) p = b;
      else if (filter === 3) p = (a + b) >> 1;
      else if (filter === 4) {
        const q = a + b - c;
        const pa = Math.abs(q - a);
        const pb = Math.abs(q - b);
        const pc = Math.abs(q - c);
        p = pa <= pb && pa <= pc ? a : pb <= pc ? b : c;
      } else throw new Error(`PNG: filter ${filter}`);
      px[out + x] = (v + p) & 255;
    }
  }
  if (type === 6) return { width, height, data: px };
  const data = new Uint8Array(width * height * 4);
  for (let i = 0; i < width * height; i++) {
    const o = i * 4;
    if (type === 2) {
      data.set(px.subarray(i * 3, i * 3 + 3), o);
      data[o + 3] = 255;
    } else if (type === 3) {
      const k = px[i] ?? 0;
      data.set(palette?.subarray(k * 3, k * 3 + 3) ?? [0, 0, 0], o);
      data[o + 3] = alpha?.[k] ?? 255;
    } else {
      const g = px[i * channels] ?? 0;
      data[o] = g;
      data[o + 1] = g;
      data[o + 2] = g;
      data[o + 3] = type === 4 ? (px[i * 2 + 1] ?? 255) : 255;
    }
  }
  return { width, height, data };
}

function chunk(kind: string, body: Uint8Array): Buffer {
  const out = Buffer.alloc(12 + body.length);
  out.writeUInt32BE(body.length, 0);
  out.write(kind, 4, "ascii");
  out.set(body, 8);
  out.writeUInt32BE(crc32(out.subarray(4, 8 + body.length)), 8 + body.length);
  return out;
}

/** An RGBA PNG (rows unfiltered: the radar's large empty areas compress well as they are). */
export function encodePng(img: Rgba): Buffer {
  const header = Buffer.alloc(13);
  header.writeUInt32BE(img.width, 0);
  header.writeUInt32BE(img.height, 4);
  header.set([8, 6, 0, 0, 0], 8);
  const stride = img.width * 4;
  const raw = Buffer.alloc((stride + 1) * img.height);
  for (let y = 0; y < img.height; y++)
    raw.set(img.data.subarray(y * stride, (y + 1) * stride), y * (stride + 1) + 1);
  return Buffer.concat([
    SIGNATURE,
    chunk("IHDR", header),
    chunk("IDAT", deflateSync(raw, { level: 6 })),
    chunk("IEND", new Uint8Array()),
  ]);
}
