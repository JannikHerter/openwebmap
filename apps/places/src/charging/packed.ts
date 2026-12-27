import type { ChargeLocation } from "@openwebmap/shared";
import type { FeedLocation } from "./parse.ts";

/**
 * Charging locations outside the JS heap: each as its JSON text in shared buffers, and what the
 * searches filter by (position, power) in typed arrays. An object per location took ~900 bytes
 * of heap, this ~200 bytes outside it, and an answer is put together from the texts without
 * parsing them.
 */

type Numbers = Float64Array | Uint32Array | Uint16Array | Uint8Array;

/** A typed array that grows as numbers are added. */
export class Column<T extends Numbers> {
  length = 0;
  /** Valid up to `length`; replaced when it grows. */
  array: T;

  constructor(empty: T) {
    this.array = empty;
  }

  push(value: number): void {
    if (this.length === this.array.length) this.resize(Math.ceil(this.length * 1.5) + 64);
    this.array[this.length++] = value;
  }

  /** Gives the spare room back. */
  trim(): void {
    if (this.array.length > this.length) this.resize(this.length);
  }

  private resize(size: number): void {
    const bigger = new (this.array.constructor as new (size: number) => T)(size);
    bigger.set(this.array.subarray(0, this.length));
    this.array = bigger;
  }
}

const CHUNK_BITS = 20;
const CHUNK = 1 << CHUNK_BITS;

/** A list of strings as UTF-8 in pieces of 1 MB: it grows without copying what is there. */
export class Texts {
  private readonly chunks: Buffer[] = [];
  private readonly ends = new Column(new Uint32Array(0));
  /** Bytes used, over all pieces. */
  private used = 0;

  push(text: string): void {
    const at = this.used % CHUNK;
    const last = this.chunks[Math.floor(this.used / CHUNK)];
    // UTF-8 takes at most three bytes per UTF-16 unit
    if (last && at + text.length * 3 <= CHUNK) this.used += last.write(text, at);
    else this.append(Buffer.from(text));
    if (this.used > 0xffffffff) throw new Error("more than 4 GB of texts");
    this.ends.push(this.used);
  }

  private append(bytes: Buffer): void {
    for (let done = 0; done < bytes.length; ) {
      const piece = Math.floor(this.used / CHUNK);
      if (piece === this.chunks.length) this.chunks.push(Buffer.allocUnsafeSlow(CHUNK));
      const n = bytes.copy(this.chunks[piece] as Buffer, this.used % CHUNK, done);
      done += n;
      this.used += n;
    }
  }

  get(i: number): string {
    const from = i ? (this.ends.array[i - 1] as number) : 0;
    const to = this.ends.array[i] as number;
    if (from === to) return "";
    const first = from >>> CHUNK_BITS;
    const last = (to - 1) >>> CHUNK_BITS;
    const start = from % CHUNK;
    if (first === last)
      return (this.chunks[first] as Buffer).toString("utf8", start, start + to - from);
    const parts = this.chunks.slice(first, last + 1);
    return Buffer.concat(parts).toString("utf8", start, start + to - from);
  }

  /** Gives the spare room back; nothing can be added afterwards. */
  trim(): void {
    this.ends.trim();
    const last = this.chunks.at(-1);
    const size = this.used - (this.chunks.length - 1) * CHUNK;
    if (last && size < last.length) {
      const exact = Buffer.allocUnsafeSlow(size);
      last.copy(exact, 0, 0, size);
      this.chunks[this.chunks.length - 1] = exact;
    }
  }
}

/** String → number of an entry, as a hash table over strings that are kept elsewhere (`keyOf`). */
export class KeyIndex {
  size = 0;
  /** The entry's number + 1 (0: free), and a byte of its key's hash to compare first. */
  private readonly slots: Uint32Array;
  private readonly tags: Uint8Array;
  private readonly keyOf: (entry: number) => string;

  constructor(entries: number, keyOf: (entry: number) => string) {
    let size = 64;
    while (size * 0.7 < entries) size *= 2;
    this.slots = new Uint32Array(size);
    this.tags = new Uint8Array(size);
    this.keyOf = keyOf;
  }

  /** The slot of `key`: its entry's, or the free one where it would go. */
  private find(key: string): { slot: number; tag: number } {
    let hash = 0x811c9dc5;
    for (let i = 0; i < key.length; i++) hash = Math.imul(hash ^ key.charCodeAt(i), 0x01000193);
    hash ^= hash >>> 15;
    const tag = hash >>> 24;
    const mask = this.slots.length - 1;
    let slot = hash & mask;
    for (; this.slots[slot]; slot = (slot + 1) & mask)
      if (this.tags[slot] === tag && this.keyOf((this.slots[slot] as number) - 1) === key) break;
    return { slot, tag };
  }

  get(key: string): number | undefined {
    const entry = this.slots[this.find(key).slot];
    return entry ? entry - 1 : undefined;
  }

  /** Adds a key, or gives one that is there another entry. */
  set(key: string, entry: number): void {
    const { slot, tag } = this.find(key);
    if (!this.slots[slot]) this.size++;
    this.slots[slot] = entry + 1;
    this.tags[slot] = tag;
  }
}

/**
 * What the locations' texts have in common, each kept as one control character from U+0002 on
 * (JSON has none unescaped; U+0001 is `OcpdbSites`'): the texts take 45 % less. Any list is
 * right, a phrase missing here only stays as it is.
 */
const PHRASES = [
  '{"id":"',
  '","lngLat":[',
  '],"connectors":[{"plug":"type2","powerKw":',
  '],"connectors":[{"plug":"type2","dc":false,"powerKw":',
  '],"connectors":[{"plug":"',
  '},{"plug":"',
  'type2","powerKw":',
  'ccs","powerKw":',
  'ccs","dc":true,"powerKw":',
  ',"dc":false,"total":',
  ',"dc":true,"total":',
  ',"total":',
  ',"available":',
  ',"price":{"currency":"EUR","kWh":',
  ',"price":{"currency":"',
  '}],"source":"ndw","operator":"',
  '}],"source":"bnetza","operator":"',
  '}],"source":"ocpdb","publisher":"',
  '}],"source":"',
  '","operator":"',
  '","name":"',
  '","address":"',
  '","updated":"',
  ',"card":"reader"',
  ',"card":"yes"',
  ',"customers":true',
  ',"hours":"',
];
const codeOf = new Map(PHRASES.map((phrase, i) => [phrase, String.fromCharCode(i + 2)]));
// the longest first: an alternation takes the first that fits
const ANY_PHRASE = new RegExp(
  [...PHRASES]
    .sort((a, b) => b.length - a.length)
    .map((phrase) => phrase.replace(/[{}[\]]/g, "\\$&"))
    .join("|"),
  "g",
);
const shorten = (json: string) =>
  json.replace(ANY_PHRASE, (phrase) => codeOf.get(phrase) as string);
const restore = (text: string) =>
  // biome-ignore lint/suspicious/noControlCharactersInRegex: the codes of the phrases
  text.replace(/[\u0002-\u001f]/g, (code) => PHRASES[code.charCodeAt(0) - 2] as string);

/** The map cells the searches go through, in degrees. */
const CELL = 0.05;
const MAX_X = 180 / CELL;
const MAX_Y = 90 / CELL;
const clamp = (v: number, max: number) => Math.max(-max, Math.min(max, v));
/** Positions off the map count to its edge (they are compared exactly afterwards). */
export const cellX = (lon: number) => clamp(Math.floor(lon / CELL), MAX_X);
export const cellY = (lat: number) => clamp(Math.floor(lat / CELL), MAX_Y);
/** Cells in order of x, then y; below 2^25. */
export const cellId = (x: number, y: number) => (x + MAX_X) * (2 * MAX_Y + 1) + y + MAX_Y;

/** Room for the position in the list next to a cell in one float: 2^25 × 2^27 < 2^53. */
const POSITIONS = 2 ** 27;

/** One source's locations. Added one by one, searchable after `seal`. */
export class PackedLocations {
  private readonly texts = new Texts();
  /** The register's charge point ids, internal ("" or missing: none). */
  private evseIds: Texts | undefined;
  private readonly lons = new Column(new Float64Array(0));
  private readonly lats = new Column(new Float64Array(0));
  private readonly kws = new Column(new Float64Array(0));
  private readonly dcs = new Column(new Uint8Array(0));
  /** The locations in the feed's order (`seal`). */
  order: Uint32Array = new Uint32Array(0);
  /** The occupied cells in ascending order, where each one's rows start, and the rows. */
  private cells: Uint32Array = new Uint32Array(0);
  private starts: Uint32Array = new Uint32Array(0);
  private rows: Uint32Array = new Uint32Array(0);

  /** The newest time a location has (ms), 0: none has one. */
  newest = 0;

  static of(locations: Iterable<FeedLocation>): PackedLocations {
    const packed = new PackedLocations();
    for (const loc of locations) packed.add(loc);
    packed.seal();
    return packed;
  }

  /** Locations added (their numbers go from 0 to here). */
  get added(): number {
    return this.lons.length;
  }

  add(loc: FeedLocation): void {
    if (loc.updated) this.newest = Math.max(this.newest, Date.parse(loc.updated) || 0);
    if (loc.evseIds === undefined) {
      this.evseIds?.push("");
      this.addText(loc, JSON.stringify(loc));
      return;
    }
    const { evseIds, ...shown } = loc;
    if (!this.evseIds) {
      this.evseIds = new Texts();
      for (let i = 0; i < this.added; i++) this.evseIds.push("");
    }
    this.evseIds.push(evseIds);
    this.addText(shown, JSON.stringify(shown));
  }

  protected addText(loc: ChargeLocation, text: string): void {
    this.texts.push(shorten(text));
    this.lons.push(loc.lngLat[0]);
    this.lats.push(loc.lngLat[1]);
    let kw = 0;
    let dc = false;
    for (const c of loc.connectors) {
      if (c.powerKw > kw) kw = c.powerKw;
      dc ||= c.dc;
    }
    this.kws.push(kw);
    this.dcs.push(dc ? 1 : 0);
  }

  /** Ends the adding. `order`: the locations to show, in this order (all as added without). */
  seal(order?: Uint32Array): void {
    for (const c of [this.texts, this.evseIds, this.lons, this.lats, this.kws, this.dcs]) c?.trim();
    this.order = order ?? Uint32Array.from({ length: this.added }, (_, i) => i);
    const sorted = Float64Array.from(
      this.order,
      (row, i) => cellId(cellX(this.lon(row)), cellY(this.lat(row))) * POSITIONS + i,
    ).sort();
    this.rows = Uint32Array.from(sorted, (v) => this.order[v % POSITIONS] as number);
    const cells = new Column(new Uint32Array(0));
    const starts = new Column(new Uint32Array(0));
    sorted.forEach((v, i) => {
      const cell = Math.floor(v / POSITIONS);
      if (cells.length && cells.array[cells.length - 1] === cell) return;
      cells.push(cell);
      starts.push(i);
    });
    starts.push(sorted.length);
    cells.trim();
    starts.trim();
    this.cells = cells.array;
    this.starts = starts.array;
  }

  lon(row: number): number {
    return this.lons.array[row] as number;
  }

  lat(row: number): number {
    return this.lats.array[row] as number;
  }

  /** The fastest connector's power. */
  kw(row: number): number {
    return this.kws.array[row] as number;
  }

  dc(row: number): boolean {
    return this.dcs.array[row] === 1;
  }

  /** The location as clients get it. */
  json(row: number): string {
    return restore(this.texts.get(row));
  }

  operator(row: number): string | undefined {
    return (JSON.parse(this.json(row)) as ChargeLocation).operator;
  }

  /** The register's charge point ids of a location, where it has them all. */
  evseIdsOf(row: number): string[] | undefined {
    const ids = this.evseIds?.get(row);
    return ids ? ids.split(",") : undefined;
  }

  /** The location that has a charge point (`evseKey`), for a feed that knows them. */
  rowOfEvse(_id: string): number | undefined {
    return undefined;
  }

  /** The locations in a cell, in the feed's order. */
  inCell(cell: number): Uint32Array {
    let a = 0;
    let b = this.cells.length;
    while (a < b) {
      const mid = (a + b) >>> 1;
      if ((this.cells[mid] as number) < cell) a = mid + 1;
      else b = mid;
    }
    return this.cells[a] === cell ? this.rows.subarray(this.starts[a], this.starts[a + 1]) : NONE;
  }
}

const NONE = new Uint32Array(0);
