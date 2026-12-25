/** A protobuf writer, just enough to build vector tiles and glyph files for the tests. */
export class Pb {
  bytes: number[] = [];
  varint(n: number): this {
    let v = n;
    while (v >= 0x80) {
      this.bytes.push((v % 0x80) | 0x80);
      v = Math.floor(v / 0x80);
    }
    this.bytes.push(v);
    return this;
  }
  key(field: number, wire: number): this {
    return this.varint(field * 8 + wire);
  }
  uint(field: number, n: number): this {
    return this.key(field, 0).varint(n);
  }
  sint(field: number, n: number): this {
    return this.uint(field, n < 0 ? -2 * n - 1 : 2 * n);
  }
  raw(field: number, data: number[] | Uint8Array): this {
    this.key(field, 2).varint(data.length);
    this.bytes.push(...data);
    return this;
  }
  str(field: number, s: string): this {
    return this.raw(field, [...new TextEncoder().encode(s)]);
  }
  msg(field: number, m: Pb): this {
    return this.raw(field, m.bytes);
  }
  packed(field: number, ns: number[]): this {
    const inner = new Pb();
    for (const n of ns) inner.varint(n);
    return this.raw(field, inner.bytes);
  }
}

const zz = (n: number) => (n < 0 ? -2 * n - 1 : 2 * n);

/** MVT geometry commands for lines (or rings, closed with ClosePath). */
function commands(parts: Array<Array<[number, number]>>, close: boolean): number[] {
  const out: number[] = [];
  let x = 0;
  let y = 0;
  for (const part of parts) {
    part.forEach(([px, py], i) => {
      if (i === 0) out.push((1 << 3) | 1);
      if (i === 1) out.push(((part.length - 1) << 3) | 2);
      out.push(zz(px - x), zz(py - y));
      x = px;
      y = py;
    });
    if (close) out.push((1 << 3) | 7);
  }
  return out;
}

export interface TestFeature {
  type: 2 | 3;
  props: Record<string, string | number>;
  parts: Array<Array<[number, number]>>;
}

/** A vector tile of the layers. */
export function tile(layers: Record<string, TestFeature[]>, extent = 4096): Uint8Array {
  const t = new Pb();
  for (const [name, features] of Object.entries(layers)) {
    const keys: string[] = [];
    const values: Array<string | number> = [];
    const l = new Pb().uint(15, 2).str(1, name);
    for (const f of features) {
      const tags: number[] = [];
      for (const [k, v] of Object.entries(f.props)) {
        if (!keys.includes(k)) keys.push(k);
        if (!values.includes(v)) values.push(v);
        tags.push(keys.indexOf(k), values.indexOf(v));
      }
      l.msg(
        2,
        new Pb()
          .packed(2, tags)
          .uint(3, f.type)
          .packed(4, commands(f.parts, f.type === 3)),
      );
    }
    for (const k of keys) l.str(3, k);
    for (const v of values)
      l.msg(4, typeof v === "string" ? new Pb().str(1, v) : new Pb().sint(6, v));
    l.uint(5, extent);
    t.msg(3, l);
  }
  return Uint8Array.from(t.bytes);
}
