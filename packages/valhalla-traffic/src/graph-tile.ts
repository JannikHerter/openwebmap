/**
 * Minimal reader for Valhalla routing tiles (`.gph`): the header counts, the nodes' edge
 * ranges, and the directed-edge fields that shortcut recovery needs. Fields are read on
 * access, from a Buffer or straight from the tile extract (`PagedFile`).
 *
 * Layouts from Valhalla 3.9.3 (valhalla/baldr/graphtileheader.h, nodeinfo.h, directededge.h).
 * Valhalla treats the tile format as frozen (the last version bump was years ago), so these
 * offsets are stable. Bitfields are little endian, the first field in the lowest bits.
 *
 *   GraphTileHeader  272 bytes
 *   NodeInfo         32 bytes × nodecount
 *   NodeTransition   8 bytes × transitioncount
 *   DirectedEdge     48 bytes × directededgecount
 */

import { readSync } from "node:fs";

export const TILE_HEADER_BYTES = 272;
const NODE_BYTES = 32;
const TRANSITION_BYTES = 8;
const EDGE_BYTES = 48;
const HIGH = 2 ** 32;

/** `Use::kConstruction` (valhalla/baldr/graphconstants.h). */
export const USE_CONSTRUCTION = 43;
/** `Use::kEgressConnection`, `kPlatformConnection`, `kTransitConnection`. */
const USE_TRANSIT_CONNECTIONS = new Set([52, 53, 54]);

/** Random access to little-endian words: a Buffer, or a file read through pages (`PagedFile`). */
export interface Bytes {
  u32(pos: number): number;
  u8(pos: number): number;
}

/** `Bytes` over a Buffer. */
export function bufferBytes(data: Buffer): Bytes {
  return { u32: (pos) => data.readUInt32LE(pos), u8: (pos) => data[pos] ?? 0 };
}

export class GraphTile {
  private readonly bytes: Bytes;
  /** GraphId of the tile (level + tile id, id 0). */
  readonly tileKey: number;
  readonly nodeCount: number;
  readonly edgeCount: number;
  private readonly nodesAt: number;
  private readonly edgesAt: number;

  /**
   * @param bytes  where the tile is
   * @param at     the tile's first byte in `bytes`
   * @param size   the size of the tile, checked against its header
   */
  constructor(bytes: Bytes, at: number, size: number) {
    if (size < TILE_HEADER_BYTES) throw new Error("tile too short for its header");
    this.bytes = bytes;
    this.tileKey = bytes.u32(at) + (bytes.u32(at + 4) & 0x3fff) * HIGH;
    const counts = bytes.u32(at + 40);
    this.nodeCount = counts & 0x1fffff;
    this.edgeCount = ((counts >>> 21) | (bytes.u32(at + 44) << 11)) & 0x1fffff;
    const transitionCount = bytes.u32(at + 48) & 0x3fffff;
    this.nodesAt = at + TILE_HEADER_BYTES;
    this.edgesAt = this.nodesAt + this.nodeCount * NODE_BYTES + transitionCount * TRANSITION_BYTES;
    if (this.edgesAt + this.edgeCount * EDGE_BYTES > at + size)
      throw new Error("tile shorter than its node and edge counts");
    // tile_size_: a check that this really is a tile of this layout
    const tileSize = bytes.u32(at + 224);
    if (tileSize !== size)
      throw new Error(`tile size ${size} does not match its header (${tileSize})`);
  }

  /** A tile held in a Buffer of its own. */
  static fromBuffer(data: Buffer): GraphTile {
    return new GraphTile(bufferBytes(data), 0, data.length);
  }

  /** Index of a node's first outbound edge and the number of its edges. */
  nodeEdges(node: number): { first: number; count: number } {
    const word = this.bytes.u32(this.nodesAt + node * NODE_BYTES + 8);
    return { first: word & 0x1fffff, count: (word >>> 21) & 0x7f };
  }

  edge(index: number): DirectedEdge {
    return new DirectedEdge(this.bytes, this.edgesAt + index * EDGE_BYTES);
  }
}

/** One directed edge, decoded lazily from the tile's bytes. */
export class DirectedEdge {
  private readonly d: Bytes;
  private readonly at: number;

  constructor(bytes: Bytes, at: number) {
    this.d = bytes;
    this.at = at;
  }

  private u32(offset: number): number {
    return this.d.u32(this.at + offset);
  }

  /** GraphId of the node the edge ends at. */
  get endNode(): number {
    return this.u32(0) + (this.u32(4) & 0x3fff) * HIGH;
  }
  get oppIndex(): number {
    return (this.u32(4) >>> 22) & 0x7f;
  }
  get destOnly(): number {
    return (this.u32(12) >>> 30) & 1;
  }
  /** Default speed in km/h. */
  get speed(): number {
    return this.d.u8(this.at + 16);
  }
  get use(): number {
    return (this.u32(20) >>> 8) & 0x3f;
  }
  get classification(): number {
    return (this.u32(20) >>> 22) & 0x7;
  }
  get surface(): number {
    return (this.u32(20) >>> 25) & 0x7;
  }
  get toll(): number {
    return (this.u32(20) >>> 28) & 1;
  }
  get roundabout(): number {
    return (this.u32(20) >>> 29) & 1;
  }
  get forwardAccess(): number {
    return this.u32(24) & 0xfff;
  }
  get reverseAccess(): number {
    return (this.u32(24) >>> 12) & 0xfff;
  }
  get sign(): number {
    return (this.u32(28) >>> 15) & 1;
  }
  /** Leads to or from a bike share station. */
  get bssConnection(): number {
    return (this.u32(28) >>> 22) & 1;
  }
  get destOnlyHgv(): number {
    return (this.u32(28) >>> 28) & 1;
  }
  /** Length in meters. */
  get length(): number {
    return this.u32(36) & 0xffffff;
  }
  /** Shortcut mask: non-zero if this edge is a shortcut. */
  get shortcut(): number {
    return (this.u32(44) >>> 14) & 0x7f;
  }
  /** Mask of the shortcuts that supersede this edge (set on a shortcut's first edge). */
  get superseded(): number {
    return (this.u32(44) >>> 21) & 0x7f;
  }
  get isShortcut(): boolean {
    return ((this.u32(44) >>> 28) & 1) === 1;
  }
  get link(): number {
    return (this.u32(44) >>> 31) & 1;
  }
  /** Can lie under a shortcut (`DirectedEdge::can_form_shortcut`). */
  get canFormShortcut(): boolean {
    const use = this.use;
    return (
      !this.isShortcut &&
      this.bssConnection === 0 &&
      use !== USE_CONSTRUCTION &&
      !USE_TRANSIT_CONNECTIONS.has(use)
    );
  }
}

/**
 * A large file (Valhalla's tile extract, 7 GB) read through a fixed number of pages that
 * are reused, least recently used first: memory stays at `pages × pageBytes` however many
 * tiles are read. (Allocating a buffer per tile lets freed ones pile up until a later GC,
 * several hundred MB for the shortcut index.) `release` gives the pages back until the next read.
 */
export class PagedFile implements Bytes {
  private readonly fd: number;
  private readonly pageBytes: number;
  /** Each slot's buffer, cut to what the file had there (the last page is shorter). */
  private readonly slots: Buffer[] = [];
  private readonly full: (Buffer | undefined)[] = [];
  private readonly slotPage: number[] = [];
  private readonly slotUsed: number[] = [];
  private readonly slotOf = new Map<number, number>();
  private clock = 0;
  private current: Buffer = Buffer.alloc(0);
  private currentStart = 0;
  /** Pages read from the file. */
  reads = 0;

  /** `pageBytes` must be a multiple of 4 (words never cross a page: tiles are 4-byte aligned). */
  constructor(fd: number, pageBytes = 256 * 1024, pages = 32) {
    if (pageBytes % 4 !== 0) throw new Error("page size must be a multiple of 4");
    this.fd = fd;
    this.pageBytes = pageBytes;
    this.slots.length = pages;
    this.release();
  }

  /** Forgets every page and gives its memory back. */
  release(): void {
    const none = Buffer.alloc(0);
    for (let i = 0; i < this.slots.length; i++) {
      this.full[i] = undefined;
      this.slots[i] = none;
      this.slotPage[i] = -1;
      this.slotUsed[i] = 0;
    }
    this.slotOf.clear();
    this.current = none;
    this.currentStart = 0;
  }

  u32(pos: number): number {
    if (pos % 4 !== 0) throw new Error(`unaligned word at ${pos}`);
    const offset = pos - this.currentStart;
    if (offset >= 0 && offset <= this.current.length - 4) return this.current.readUInt32LE(offset);
    this.load(pos);
    return this.current.readUInt32LE(pos - this.currentStart);
  }

  u8(pos: number): number {
    const offset = pos - this.currentStart;
    if (offset < 0 || offset >= this.current.length) this.load(pos);
    return this.current[pos - this.currentStart] ?? 0;
  }

  private load(pos: number): void {
    const page = Math.floor(pos / this.pageBytes);
    let slot = this.slotOf.get(page);
    if (slot === undefined) {
      slot = 0;
      for (let i = 1; i < this.slots.length; i++)
        if ((this.slotUsed[i] as number) < (this.slotUsed[slot] as number)) slot = i;
      this.slotOf.delete(this.slotPage[slot] as number);
      const buffer = this.full[slot] ?? Buffer.alloc(this.pageBytes);
      this.full[slot] = buffer;
      const read = readSync(this.fd, buffer, 0, this.pageBytes, page * this.pageBytes);
      this.reads++;
      this.slotPage[slot] = page;
      this.slotOf.set(page, slot);
      this.slots[slot] = buffer.subarray(0, read);
    }
    this.current = this.slots[slot] as Buffer;
    this.slotUsed[slot] = ++this.clock;
    this.currentStart = page * this.pageBytes;
    if (pos - this.currentStart >= this.current.length)
      throw new Error(`read past the end at ${pos}`);
  }
}
