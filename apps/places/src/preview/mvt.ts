/**
 * Just enough Mapbox Vector Tile (spec 2.1) to draw a link preview's map from our basemap
 * (Protomaps tiles): layers, features with their type, string/number properties and their
 * geometry as rings or lines in tile coordinates (0 … extent). Not ids, not every value type.
 */

export type Props = Record<string, string | number | boolean>;

export interface Feature {
  /** 1 point, 2 line, 3 polygon. */
  type: number;
  props: Props;
  /** Lines, or a polygon's rings (outer and holes, each closed by its winding). */
  geometry: Array<Array<[number, number]>>;
}

export interface Layer {
  name: string;
  extent: number;
  features: Feature[];
}

export class MvtError extends Error {}

class Reader {
  pos = 0;
  readonly buf: Uint8Array;
  readonly end: number;
  constructor(buf: Uint8Array, end = buf.length) {
    this.buf = buf;
    this.end = end;
  }

  varint(): number {
    let value = 0;
    for (let shift = 1; ; shift *= 128) {
      if (this.pos >= this.end) throw new MvtError("truncated tile");
      const b = this.buf[this.pos++] as number;
      value += (b & 0x7f) * shift;
      if (b < 0x80) return value;
    }
  }

  /** A length-delimited field's bytes. */
  bytes(): Reader {
    const len = this.varint();
    const start = this.pos;
    this.pos += len;
    if (this.pos > this.end) throw new MvtError("truncated tile");
    const r = new Reader(this.buf, this.pos);
    r.pos = start;
    return r;
  }

  string(): string {
    const r = this.bytes();
    return new TextDecoder().decode(this.buf.subarray(r.pos, r.end));
  }

  skip(wire: number): void {
    if (wire === 0) this.varint();
    else if (wire === 1) this.pos += 8;
    else if (wire === 2) this.pos = this.bytes().end;
    else if (wire === 5) this.pos += 4;
    else throw new MvtError(`wire type ${wire}`);
  }

  packed(): number[] {
    const r = this.bytes();
    const out: number[] = [];
    while (r.pos < r.end) out.push(r.varint());
    return out;
  }
}

const zigzag = (n: number) => (n % 2 === 1 ? -(n + 1) / 2 : n / 2);

function readValue(r: Reader): string | number | boolean | undefined {
  let v: string | number | boolean | undefined;
  while (r.pos < r.end) {
    const key = r.varint();
    const field = Math.floor(key / 8);
    const wire = key & 7;
    if (field === 1 && wire === 2) v = r.string();
    else if (field === 2 && wire === 5) {
      v = new DataView(r.buf.buffer, r.buf.byteOffset + r.pos, 4).getFloat32(0, true);
      r.pos += 4;
    } else if (field === 3 && wire === 1) {
      v = new DataView(r.buf.buffer, r.buf.byteOffset + r.pos, 8).getFloat64(0, true);
      r.pos += 8;
    } else if ((field === 4 || field === 5) && wire === 0) v = r.varint();
    else if (field === 6 && wire === 0) v = zigzag(r.varint());
    else if (field === 7 && wire === 0) v = r.varint() !== 0;
    else r.skip(wire);
  }
  return v;
}

/** Commands → lines or rings (MoveTo 1, LineTo 2, ClosePath 7). */
function decodeGeometry(cmds: number[]): Array<Array<[number, number]>> {
  const out: Array<Array<[number, number]>> = [];
  let line: Array<[number, number]> | undefined;
  let x = 0;
  let y = 0;
  for (let i = 0; i < cmds.length; ) {
    const c = cmds[i++] as number;
    const id = c & 7;
    const count = c >> 3;
    if (id === 7) {
      if (line?.[0]) line.push([line[0][0], line[0][1]]);
      continue;
    }
    for (let k = 0; k < count; k++) {
      x += zigzag(cmds[i++] ?? 0);
      y += zigzag(cmds[i++] ?? 0);
      if (id === 1) {
        line = [];
        out.push(line);
      }
      line?.push([x, y]);
    }
  }
  return out;
}

/** The tile's layers; only those named in `want` when given (the others are skipped unread). */
export function decodeTile(buf: Uint8Array, want?: ReadonlySet<string>): Layer[] {
  const r = new Reader(buf);
  const layers: Layer[] = [];
  while (r.pos < r.end) {
    const key = r.varint();
    if (key >> 3 === 3 && (key & 7) === 2) {
      const layer = decodeLayer(r.bytes(), want);
      if (layer) layers.push(layer);
    } else r.skip(key & 7);
  }
  return layers;
}

function decodeLayer(r: Reader, want?: ReadonlySet<string>): Layer | undefined {
  let name = "";
  let extent = 4096;
  const keys: string[] = [];
  const values: Array<string | number | boolean | undefined> = [];
  const raw: Array<{ tags: number[]; type: number; geometry: number[] }> = [];
  while (r.pos < r.end) {
    const key = r.varint();
    const field = key >> 3;
    const wire = key & 7;
    if (field === 1 && wire === 2) {
      name = r.string();
      // the name comes first (spec: "MUST"); a layer we don't draw isn't decoded
      if (want && !want.has(name)) return undefined;
    } else if (field === 2 && wire === 2) {
      const f = r.bytes();
      const feature = { tags: [] as number[], type: 0, geometry: [] as number[] };
      while (f.pos < f.end) {
        const k = f.varint();
        const fw = k & 7;
        if (k >> 3 === 2 && fw === 2) feature.tags = f.packed();
        else if (k >> 3 === 3 && fw === 0) feature.type = f.varint();
        else if (k >> 3 === 4 && fw === 2) feature.geometry = f.packed();
        else f.skip(fw);
      }
      raw.push(feature);
    } else if (field === 3 && wire === 2) keys.push(r.string());
    else if (field === 4 && wire === 2) values.push(readValue(r.bytes()));
    else if (field === 5 && wire === 0) extent = r.varint();
    else r.skip(wire);
  }
  const features = raw.map(({ tags, type, geometry }) => {
    const props: Props = {};
    for (let i = 0; i + 1 < tags.length; i += 2) {
      const k = keys[tags[i] as number];
      const v = values[tags[i + 1] as number];
      if (k !== undefined && v !== undefined) props[k] = v;
    }
    return { type, props, geometry: decodeGeometry(geometry) };
  });
  return { name, extent, features };
}
