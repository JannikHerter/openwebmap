/**
 * Minimal reader for Valhalla routing tiles (`.gph`): the header counts, the nodes' edge
 * ranges, and the directed-edge fields that shortcut recovery needs.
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

export const TILE_HEADER_BYTES = 272;
const NODE_BYTES = 32;
const TRANSITION_BYTES = 8;
const EDGE_BYTES = 48;
const HIGH = 2 ** 32;

/** `Use::kConstruction` (valhalla/baldr/graphconstants.h). */
export const USE_CONSTRUCTION = 43;

export class GraphTile {
  readonly data: Buffer;
  /** GraphId of the tile (level + tile id, id 0). */
  readonly tileKey: number;
  readonly nodeCount: number;
  readonly edgeCount: number;
  private readonly nodesAt: number;
  private readonly edgesAt: number;

  /**
   * @param data  the tile from its start; only its first `GraphTile.prefixBytes(header)` bytes
   *              are needed (header, nodes, transitions and edges, without shapes and names)
   * @param size  the size of the whole tile, checked against the header
   */
  constructor(data: Buffer, size: number) {
    if (data.length < TILE_HEADER_BYTES) throw new Error("tile too short for its header");
    this.data = data;
    this.tileKey = data.readUInt32LE(0) + (data.readUInt32LE(4) & 0x3fff) * HIGH;
    const counts = data.readUInt32LE(40);
    this.nodeCount = counts & 0x1fffff;
    this.edgeCount = ((counts >>> 21) | (data.readUInt32LE(44) << 11)) & 0x1fffff;
    const transitionCount = data.readUInt32LE(48) & 0x3fffff;
    this.nodesAt = TILE_HEADER_BYTES;
    this.edgesAt = this.nodesAt + this.nodeCount * NODE_BYTES + transitionCount * TRANSITION_BYTES;
    if (this.edgesAt + this.edgeCount * EDGE_BYTES > data.length)
      throw new Error("tile data shorter than its node and edge counts");
    // tile_size_: a check that this really is a tile of this layout
    const tileSize = data.readUInt32LE(224);
    if (tileSize !== size)
      throw new Error(`tile size ${size} does not match its header (${tileSize})`);
  }

  /** Bytes from the start of a tile up to the end of its directed edges, from its header. */
  static prefixBytes(header: Buffer): number {
    const counts = header.readUInt32LE(40);
    const nodeCount = counts & 0x1fffff;
    const edgeCount = ((counts >>> 21) | (header.readUInt32LE(44) << 11)) & 0x1fffff;
    const transitionCount = header.readUInt32LE(48) & 0x3fffff;
    return (
      TILE_HEADER_BYTES +
      nodeCount * NODE_BYTES +
      transitionCount * TRANSITION_BYTES +
      edgeCount * EDGE_BYTES
    );
  }

  /** Index of a node's first outbound edge and the number of its edges. */
  nodeEdges(node: number): { first: number; count: number } {
    const word = this.data.readUInt32LE(this.nodesAt + node * NODE_BYTES + 8);
    return { first: word & 0x1fffff, count: (word >>> 21) & 0x7f };
  }

  edge(index: number): DirectedEdge {
    return new DirectedEdge(this.data, this.edgesAt + index * EDGE_BYTES);
  }
}

/** One directed edge, decoded lazily from the tile's bytes. */
export class DirectedEdge {
  private readonly d: Buffer;
  private readonly at: number;

  constructor(data: Buffer, at: number) {
    this.d = data;
    this.at = at;
  }

  private u32(offset: number): number {
    return this.d.readUInt32LE(this.at + offset);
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
    return this.d[this.at + 16] ?? 0;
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
}
