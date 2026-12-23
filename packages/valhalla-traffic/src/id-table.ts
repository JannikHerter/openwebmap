/** A copy with room for at least `n` values, or the array itself if it has that. */
export function grown<T extends Float64Array | Int32Array | Uint32Array | Uint8Array>(
  a: T,
  n: number,
): T {
  if (n <= a.length) return a;
  const b = new (a.constructor as new (length: number) => T)(Math.max(n, a.length * 2));
  b.set(a);
  return b;
}

/**
 * Numbers the ids it is given: 0, 1, 2 … in the order they were added. What belongs to an id
 * is then kept in typed arrays by that number. 16 to 28 bytes per id, against ~50 for a Map
 * entry of two numbers, and it holds more than the 16.7 million entries a Map can.
 */
export class IdTable {
  size = 0;
  private ids = new Float64Array(1024);
  /** Open addressing: an id's number, or -1. Its length is a power of two, at most 2/3 full. */
  private slots = new Int32Array(2048).fill(-1);

  /** The id with this number. */
  at(n: number): number {
    return this.ids[n] as number;
  }

  /** The id's number, or -1. */
  find(id: number): number {
    return this.slots[this.slotOf(id)] as number;
  }

  /** The id's number, added if it is new. */
  add(id: number): number {
    let slot = this.slotOf(id);
    const known = this.slots[slot] as number;
    if (known >= 0) return known;
    if ((this.size + 1) * 1.5 > this.slots.length) {
      this.slots = new Int32Array(this.slots.length * 2).fill(-1);
      for (let n = 0; n < this.size; n++) this.slots[this.slotOf(this.at(n))] = n;
      slot = this.slotOf(id);
    }
    this.ids = grown(this.ids, this.size + 1);
    this.ids[this.size] = id;
    this.slots[slot] = this.size;
    return this.size++;
  }

  get bytes(): number {
    return this.ids.byteLength + this.slots.byteLength;
  }

  /** The slot that holds the id, or the free one where it belongs. */
  private slotOf(id: number): number {
    const mask = this.slots.length - 1;
    // a GraphId: tile and level in the low 25 bits, the edge's index above them
    let h = Math.imul(id % 2 ** 25, 0x9e3779b1) ^ Math.imul(Math.floor(id / 2 ** 25), 0x85ebca6b);
    h ^= h >>> 15;
    for (let slot = h & mask; ; slot = (slot + 1) & mask) {
      const n = this.slots[slot] as number;
      if (n < 0 || this.ids[n] === id) return slot;
    }
  }
}
