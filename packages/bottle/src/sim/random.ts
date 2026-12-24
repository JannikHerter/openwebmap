/**
 * Seeded randomness. Every consumer has a stream of its own, named: a new consumer (or one that
 * draws once more) doesn't move what all the others get, so a day stays recognisable while the
 * code changes, and a shrunk day keeps what was not cut out.
 */
export class Random {
  private s: Uint32Array;
  private readonly name: string;

  constructor(seed: number | string, name = "") {
    this.name = `${seed}/${name}`;
    // xmur3 over the name fills the state of sfc32
    let h = 1779033703 ^ this.name.length;
    for (let i = 0; i < this.name.length; i++) {
      h = Math.imul(h ^ this.name.charCodeAt(i), 3432918353);
      h = (h << 13) | (h >>> 19);
    }
    const next = () => {
      h = Math.imul(h ^ (h >>> 16), 2246822507);
      h = Math.imul(h ^ (h >>> 13), 3266489909);
      h ^= h >>> 16;
      return h >>> 0;
    };
    this.s = new Uint32Array([next(), next(), next(), 1]);
    for (let i = 0; i < 12; i++) this.uint32();
  }

  /** A stream of its own, the same whatever was drawn from this one before. */
  fork(name: string | number): Random {
    return new Random(this.name, String(name));
  }

  uint32(): number {
    const s = this.s;
    const a = s[0] as number;
    const b = s[1] as number;
    const c = s[2] as number;
    const d = s[3] as number;
    const t = (((a + b) | 0) + d) | 0;
    s[3] = (d + 1) | 0;
    s[0] = b ^ (b >>> 9);
    s[1] = (c + (c << 3)) | 0;
    s[2] = (((c << 21) | (c >>> 11)) + t) | 0;
    return t >>> 0;
  }

  /** 0 ≤ x < 1, with 53 random bits as `Math.random` has. */
  next(): number {
    return ((this.uint32() >>> 5) * 2 ** 26 + (this.uint32() >>> 6)) / 2 ** 53;
  }

  between(min: number, max: number): number {
    return min + this.next() * (max - min);
  }

  /** A whole number, both ends included. */
  int(min: number, max: number): number {
    return min + Math.floor(this.next() * (max - min + 1));
  }

  chance(p: number): boolean {
    return this.next() < p;
  }

  pick<T>(items: readonly T[]): T {
    if (!items.length) throw new Error("nothing to pick from");
    return items[this.int(0, items.length - 1)] as T;
  }

  /** Mostly near `median`, now and then many times as long: how networks and disks behave. */
  latency(median: number, spread = 0.5): number {
    const u = Math.max(1e-12, this.next());
    const normal = Math.sqrt(-2 * Math.log(u)) * Math.cos(2 * Math.PI * this.next());
    return median * Math.exp(normal * spread);
  }

  bytes(n: number): Uint8Array {
    const out = new Uint8Array(n);
    for (let i = 0; i < n; i++) out[i] = this.uint32() & 0xff;
    return out;
  }

  uuid(): string {
    const b = this.bytes(16);
    b[6] = ((b[6] as number) & 0x0f) | 0x40;
    b[8] = ((b[8] as number) & 0x3f) | 0x80;
    const hex = Buffer.from(b).toString("hex");
    return [
      hex.slice(0, 8),
      hex.slice(8, 12),
      hex.slice(12, 16),
      hex.slice(16, 20),
      hex.slice(20),
    ].join("-");
  }
}
