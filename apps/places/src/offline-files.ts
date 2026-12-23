/**
 * The Android app's offline region files, assembled on request from their recipes (ADR 0018):
 * `<id>.<build>.pmtiles`, `.pois.pmtiles`, `.routing.tar` and `.routing.tar.gz` are byte
 * ranges of the main archives (the basemap, our extra POIs, Valhalla's tiles, the packed tiles)
 * and a few bytes of their own,
 * written by scripts/data/offline-virtual.py beside the other files as `<file>.virtual`.
 *
 * The gateway sends a request here when there is no such file but its recipe
 * (infra/caddy/Caddyfile). Served like Caddy serves a file: Range (one range; several: the
 * whole file), If-Range, ETag and Last-Modified (of the recipe: a build's recipe never changes),
 * HEAD. A recipe whose sources are no longer the files it was written for (another size or
 * time) is not served: other bytes under a build's name would be joined to what a phone has.
 *
 * The `.routing.tar` (only apps up to 0.3 ask for it) is read from the packed tiles too, and
 * unpacked while it is sent: so the routing graph itself needn't stay on the disk for it.
 */
import { type FileHandle, open, readFile, stat } from "node:fs/promises";
import type { IncomingMessage, ServerResponse } from "node:http";
import { resolve, sep } from "node:path";
import { Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { type RegionLayout, regionLayout } from "./offline-layout.ts";

export interface RecipeSource {
  /** Relative to the recipe's folder. */
  path: string;
  size: number;
  mtimeMs: number;
  /** Gzip members: a part is the first `length` bytes that those from `offset` on unpack to. */
  gzip?: boolean;
}

export interface Recipe {
  size: number;
  sources: RecipeSource[];
  /** Triples: source (-1 the recipe's own bytes, -2 zeros), offset, length. */
  parts: number[];
  /** Where each part ends in the file (for finding the part of an offset). */
  ends: number[];
  own: Buffer;
}

const OWN = -1;
const ZEROS = -2;
// per read: a running download holds about this much (and what the socket buffers)
const CHUNK = 256 << 10;
const zeros = Buffer.alloc(CHUNK);

/** The recipe in a `.virtual` file: its JSON line, then its own bytes. Throws for anything else. */
export function parseRecipe(data: Buffer): Recipe {
  const nl = data.indexOf(10);
  if (nl < 0) throw new Error("no recipe");
  const head = JSON.parse(data.subarray(0, nl).toString("utf8")) as {
    format?: number;
    size?: number;
    sources?: RecipeSource[];
    parts?: number[];
  };
  // (format 2: a source can be packed)
  if (head.format !== 1 && head.format !== 2)
    throw new Error(`recipe format ${head.format} unknown`);
  const { size, sources, parts } = head;
  if (
    !Number.isSafeInteger(size) ||
    !Array.isArray(sources) ||
    !Array.isArray(parts) ||
    parts.length % 3
  )
    throw new Error("recipe incomplete");
  if (head.format === 1 && sources.some((s) => s.gzip)) throw new Error("recipe format wrong");
  const own = data.subarray(nl + 1);
  const ends: number[] = [];
  let at = 0;
  for (let i = 0; i < parts.length; i += 3) {
    const [s, off, n] = [parts[i], parts[i + 1], parts[i + 2]] as [number, number, number];
    const ok =
      Number.isSafeInteger(off) &&
      Number.isSafeInteger(n) &&
      off >= 0 &&
      n > 0 &&
      (s === ZEROS ||
        (s === OWN && off + n <= own.length) ||
        (Number.isInteger(s) &&
          s >= 0 &&
          s < sources.length &&
          (sources[s]?.gzip ? off : off + n) <= (sources[s]?.size ?? 0)));
    if (!ok) throw new Error(`recipe part ${i / 3} out of bounds`);
    at += n;
    ends.push(at);
  }
  if (at !== size) throw new Error(`recipe parts make ${at} bytes, not ${size}`);
  return { size: size as number, sources, parts, ends, own };
}

/**
 * The range a `Range` header asks for: [start, end] (inclusive), "unsatisfiable" (416), or null
 * for the whole file (no header, or one this server doesn't serve as asked: several ranges, other
 * units, nonsense; RFC 9110 lets a server ignore those).
 */
export function parseRange(
  header: string | undefined,
  size: number,
): [number, number] | "unsatisfiable" | null {
  if (!header) return null;
  const m = /^bytes=(\d*)-(\d*)$/.exec(header.trim());
  if (!m) return null;
  const [, a, b] = m as unknown as [string, string, string];
  if (a === "" && b === "") return null;
  if (a === "") {
    // the last b bytes
    const n = Number(b);
    if (n === 0) return "unsatisfiable";
    return [Math.max(0, size - n), size - 1];
  }
  const start = Number(a);
  const end = b === "" ? size - 1 : Math.min(Number(b), size - 1);
  if (b !== "" && Number(b) < start) return null;
  if (start >= size) return "unsatisfiable";
  return [start, end];
}

/** `length` bytes of what the gzip members from `offset` on in `file` unpack to, after `skip`. */
async function* unpacked(file: FileHandle, offset: number, skip: number, length: number) {
  async function* packed() {
    for (let at = offset; ; ) {
      const buf = Buffer.allocUnsafe(CHUNK);
      const { bytesRead } = await file.read(buf, 0, CHUNK, at);
      if (bytesRead === 0) return;
      yield buf.subarray(0, bytesRead);
      at += bytesRead;
    }
  }
  const input = Readable.from(packed(), { objectMode: false });
  const gunzip = createGunzip({ chunkSize: CHUNK });
  input.on("error", (e) => gunzip.destroy(e));
  input.pipe(gunzip);
  let left = length;
  try {
    for await (const chunk of gunzip as AsyncIterable<Buffer>) {
      const buf = chunk.subarray(skip, skip + left);
      skip = Math.max(0, skip - chunk.length);
      left -= buf.length;
      if (buf.length) yield buf;
      if (left === 0) return;
    }
    throw new Error("a packed source ends early");
  } finally {
    // (a read may still be running: the caller closes the file, which waits for it)
    input.destroy();
    gunzip.destroy();
  }
}

/** The index of the part that holds byte `offset`. */
function partAt(ends: number[], offset: number): number {
  let lo = 0;
  let hi = ends.length - 1;
  while (lo < hi) {
    const mid = (lo + hi) >> 1;
    if ((ends[mid] as number) > offset) hi = mid;
    else lo = mid + 1;
  }
  return lo;
}

const FILE =
  /^[a-z0-9][a-z0-9-]{0,63}\.[0-9A-Za-z]+\.(pmtiles|pois\.pmtiles|routing\.tar|routing\.tar\.gz)$/;
const TYPES: Record<string, string> = {
  pmtiles: "application/octet-stream",
  "pois.pmtiles": "application/octet-stream",
  "routing.tar": "application/x-tar",
  "routing.tar.gz": "application/gzip",
};

interface Loaded {
  recipe: Recipe;
  /** Calculated once per cached recipe, only for clients asking to reuse ranges. */
  layout?: ReturnType<typeof regionLayout>;
  /** The recipe file's time and size, for ETag and Last-Modified, and to see a new one. */
  mtimeMs: number;
  fileSize: number;
}

// Whole milliseconds, as in the recipe. A double mtimeMs can round up.
function matches(source: RecipeSource, st: { size: bigint; mtimeNs: bigint }) {
  return Number(st.size) === source.size && Number(st.mtimeNs / 1_000_000n) === source.mtimeMs;
}

export class OfflineFiles {
  private cache = new Map<string, Loaded>();
  /** The folder of the region files and their recipes (data/tiles/offline). */
  readonly dir: string;
  private readonly log: (msg: string) => void;
  private readonly maxCached: number;

  constructor(
    dir: string,
    log: (msg: string) => void = (msg) => console.log(`${new Date().toISOString()} ${msg}`),
    // (an entry keeps its whole recipe file, up to ~300 kB: 64 are ~20 MB at most, and a
    // miss costs one read of that file)
    maxCached = 64,
  ) {
    this.dir = dir;
    this.log = log;
    this.maxCached = maxCached;
  }

  /** The recipe of a region file, or null if it has none or a broken one. */
  async load(name: string): Promise<Loaded | null> {
    if (!FILE.test(name)) return null;
    const path = resolve(this.dir, `${name}.virtual`);
    let st: Awaited<ReturnType<typeof stat>>;
    try {
      st = await stat(path);
    } catch {
      this.cache.delete(name);
      return null;
    }
    let loaded = this.cache.get(name);
    if (!loaded || loaded.mtimeMs !== st.mtimeMs || loaded.fileSize !== st.size) {
      try {
        loaded = {
          recipe: parseRecipe(await readFile(path)),
          mtimeMs: st.mtimeMs,
          fileSize: st.size,
        };
      } catch (e) {
        this.log(`offline: ${name}: ${(e as Error).message}`);
        return null;
      }
      if (this.cache.size >= this.maxCached)
        this.cache.delete(this.cache.keys().next().value as string);
      this.cache.set(name, loaded);
    }
    return loaded;
  }

  private layoutOf(name: string, loaded: Loaded) {
    loaded.layout ??= regionLayout(this.dir, name, loaded.recipe).catch((e) => {
      // (asked again next time: the index may be readable then)
      loaded.layout = undefined;
      this.log(`offline: ${name}: no layout (${e instanceof Error ? e.message : e})`);
      return null;
    });
    return loaded.layout;
  }

  /** The normal list refresh on Download, with just this region's optional layouts.
   * Never look up a build the list doesn't offer. Static files win at the gateway. */
  async regions(id: string) {
    const list = JSON.parse(await readFile(resolve(this.dir, "regions.json"), "utf8")) as {
      regions: {
        id: string;
        built: string;
        mapBytes: number;
        routingBytes: number;
        routingGzBytes?: number;
      }[];
    };
    const region = list.regions.find((r) => r.id === id);
    if (
      !region ||
      !/^[a-z0-9][a-z0-9-]{0,63}$/.test(id) ||
      !/^[0-9A-Za-z]{1,32}$/.test(region.built)
    )
      return list;
    const layouts: RegionLayout[] = [];
    for (const kind of region.routingGzBytes ? ["pmtiles", "routing.tar.gz"] : ["pmtiles"]) {
      const name = `${id}.${region.built}.${kind}`;
      const loaded = await this.load(name);
      if (!loaded || (await stat(resolve(this.dir, name)).catch(() => null))) continue;
      const packed = kind === "routing.tar.gz";
      if (loaded.recipe.size !== (packed ? region.routingGzBytes : region.mapBytes)) continue;
      const result = await this.layoutOf(name, loaded);
      if (!result || result.bytes !== (packed ? region.routingBytes : region.mapBytes)) continue;
      // Check even cached layouts. The file request will check again on its open handle.
      const st = await stat(resolve(this.dir, result.archive.path), { bigint: true }).catch(
        () => null,
      );
      if (st && matches(result.archive, st)) layouts.push(result.layout);
    }
    return { ...list, layouts };
  }

  /**
   * What a HEAD of the region file `name` is answered with (the status and headers `serve`
   * would write), without writing anything: for a caller that sends the answer itself.
   */
  async head(
    name: string,
    req: Pick<IncomingMessage, "headers">,
    /** A recipe made on request (a route's corridor, offline-corridor.ts) instead of a file's. */
    recipe?: Recipe,
  ): Promise<{ status: number; headers: Record<string, string> }> {
    let status = 200;
    const headers: Record<string, string> = {};
    const res = {
      writeHead(code: number, given?: Record<string, string | number>) {
        status = code;
        for (const [k, v] of Object.entries(given ?? {})) headers[k] = String(v);
        return res;
      },
      end() {},
    };
    const asked = { method: "HEAD", headers: req.headers };
    if (recipe) await this.serveRecipe(name, recipe, asked, res as unknown as ServerResponse);
    else await this.serve(name, asked, res as unknown as ServerResponse);
    return { status, headers };
  }

  /** Answers a GET or HEAD of the region file `name`. */
  async serve(
    name: string,
    req: Pick<IncomingMessage, "method" | "headers">,
    res: ServerResponse,
    withLayout = false,
  ): Promise<void> {
    const loaded = await this.load(name);
    if (!loaded) {
      res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
      return;
    }
    await this.serveLoaded(name, loaded, req, res, withLayout);
  }

  /**
   * Answers a GET or HEAD of a file made from `recipe` (sources in this folder), called `name`
   * (its kind: what follows its second dot). ETag and Last-Modified are of its newest source.
   */
  async serveRecipe(
    name: string,
    recipe: Recipe,
    req: Pick<IncomingMessage, "method" | "headers">,
    res: ServerResponse,
  ): Promise<void> {
    const mtimeMs = Math.max(0, ...recipe.sources.map((s) => s.mtimeMs));
    await this.serveLoaded(name, { recipe, mtimeMs, fileSize: recipe.size }, req, res);
  }

  private async serveLoaded(
    name: string,
    loaded: Loaded,
    req: Pick<IncomingMessage, "method" | "headers">,
    res: ServerResponse,
    withLayout = false,
  ): Promise<void> {
    const { recipe } = loaded;
    // the sources, opened now: what a running download reads stays the file it started with
    const handles: FileHandle[] = [];
    try {
      for (const s of recipe.sources) {
        // (only files of this folder: .sources/ has the links to the main archives)
        const path = resolve(this.dir, s.path);
        if (!path.startsWith(`${resolve(this.dir)}${sep}`))
          throw new Error(`${s.path} is outside ${this.dir}`);
        const h = await open(path, "r");
        handles.push(h);
        const st = await h.stat({ bigint: true });
        if (!matches(s, st)) {
          this.log(`offline: ${name}: ${s.path} is another file than its recipe was written for`);
          await Promise.all(handles.map((h) => h.close().catch(() => {})));
          res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
          return;
        }
      }
    } catch (e) {
      await Promise.all(handles.map((h) => h.close()));
      this.log(`offline: ${name}: ${(e as Error).message}`);
      res.writeHead(404, { "Content-Type": "text/plain" }).end("Not found");
      return;
    }
    try {
      const tag = withLayout ? (await this.layoutOf(name, loaded))?.tag : undefined;
      await this.send(name, loaded, handles, req, res, tag);
    } finally {
      await Promise.all(handles.map((h) => h.close().catch(() => {})));
    }
  }

  private async send(
    name: string,
    loaded: Loaded,
    handles: FileHandle[],
    req: Pick<IncomingMessage, "method" | "headers">,
    res: ServerResponse,
    tag?: string,
  ) {
    const { recipe } = loaded;
    const size = recipe.size;
    const etag = `"v${Math.floor(loaded.mtimeMs).toString(36)}-${size.toString(36)}"`;
    const lastModified = new Date(Math.floor(loaded.mtimeMs / 1000) * 1000).toUTCString();
    const kind = name.replace(/^[^.]+\.[^.]+\./, "");
    const headers: Record<string, string | number> = {
      "Content-Type": TYPES[kind] ?? "application/octet-stream",
      "Accept-Ranges": "bytes",
      ETag: etag,
      "Last-Modified": lastModified,
      // (Cache-Control: the gateway's, as for the files beside them)
    };
    // (the same header as for a route's area: server.ts)
    if (tag) headers["X-Corridor-Layout"] = tag;
    const inm = req.headers["if-none-match"];
    if (inm?.split(",").some((t) => t.trim() === etag || t.trim() === "*")) {
      res.writeHead(304, headers).end();
      return;
    }
    let range = parseRange(req.headers.range, size);
    // If-Range: the range only of this very file, else the whole of it
    const ifRange = req.headers["if-range"];
    if (range && ifRange && ifRange !== etag && ifRange !== lastModified) range = null;
    if (range === "unsatisfiable") {
      res.writeHead(416, { ...headers, "Content-Range": `bytes */${size}` }).end();
      return;
    }
    const [start, end] = range ?? [0, size - 1];
    if (range) headers["Content-Range"] = `bytes ${start}-${end}/${size}`;
    headers["Content-Length"] = end - start + 1;
    res.writeHead(range ? 206 : 200, headers);
    if (req.method === "HEAD" || size === 0) {
      res.end();
      return;
    }
    let closed = res.destroyed;
    res.once("close", () => {
      closed = true;
    });
    const write = (buf: Buffer) =>
      new Promise<void>((done, fail) => {
        // gone while a chunk was read: a closed response gives no "drain" and no second
        // "close" to wait for
        if (closed) fail(new Error("closed"));
        else if (res.write(buf)) done();
        else {
          const onDrain = () => {
            res.off("close", onClose);
            done();
          };
          const onClose = () => {
            res.off("drain", onDrain);
            fail(new Error("closed"));
          };
          res.once("drain", onDrain);
          res.once("close", onClose);
        }
      });
    try {
      let at = start;
      for (let i = partAt(recipe.ends, start); at <= end && !closed; i++) {
        const [s, off, n] = recipe.parts.slice(i * 3, i * 3 + 3) as [number, number, number];
        const partStart = (recipe.ends[i] as number) - n;
        // this part's bytes from `at` to the range's end
        let from = off + (at - partStart);
        let left = Math.min(n - (at - partStart), end - at + 1);
        at += left;
        if (s >= 0 && recipe.sources[s]?.gzip) {
          for await (const buf of unpacked(handles[s] as FileHandle, off, from - off, left)) {
            await write(buf);
          }
          continue;
        }
        while (left > 0 && !closed) {
          const len = Math.min(left, CHUNK);
          let buf: Buffer;
          if (s === OWN) buf = recipe.own.subarray(from, from + len);
          else if (s === ZEROS) buf = zeros.subarray(0, len);
          else {
            buf = Buffer.allocUnsafe(len);
            let got = 0;
            while (got < len) {
              const { bytesRead } = await (handles[s] as FileHandle).read(
                buf,
                got,
                len - got,
                from + got,
              );
              if (bytesRead === 0) throw new Error(`${recipe.sources[s]?.path} ends early`);
              got += bytesRead;
            }
          }
          await write(buf);
          from += len;
          left -= len;
        }
      }
      if (!closed) res.end();
    } catch (e) {
      if (!closed) {
        this.log(`offline: ${name}: ${(e as Error).message}`);
        res.destroy();
      }
    }
  }
}
