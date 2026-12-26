import { pipeline, Readable } from "node:stream";
import { createGunzip } from "node:zlib";
import { SaxesParser } from "saxes";
import { breathe } from "./turns.ts";

/**
 * Minimal streaming XML helper for large DATEX II files.
 *
 * DATEX II publications are often hundreds of MB uncompressed, so we never build a DOM for
 * the whole document. Instead `streamRecords` builds a small tree for each occurrence of a
 * record element (e.g. `measurementSiteRecord`) and hands it to a callback.
 * Namespace prefixes are stripped from element and attribute names.
 */

export interface XmlNode {
  name: string;
  attrs: Record<string, string>;
  children: XmlNode[];
  text: string;
}

/**
 * A copy of `s` that doesn't share memory with the parser's input. V8 keeps a substring of 13
 * or more characters as a view of its parent string, and the parser hands out substrings of
 * the decoded input chunk: one site id kept from a record would keep the whole 16 kB chunk
 * alive (NDW's site table pinned ~350 MB of XML text that way). Use it for every string that
 * outlives the record (`textOf` and attribute values do).
 */
export function copyString(s: string): string {
  // the concatenation is flattened into a new string by slice(); short strings are copies anyway
  return s.length < 13 ? s : ` ${s}`.slice(1);
}

const localName = (name: string): string => {
  const i = name.indexOf(":");
  return i === -1 ? name : name.slice(i + 1);
};

/** How much is parsed before requests may get a turn (a few milliseconds). */
const PIECE_BYTES = 64 * 1024;

export async function streamRecords(
  input: AsyncIterable<Uint8Array | string>,
  recordName: string | readonly string[],
  onRecord: (node: XmlNode) => void,
): Promise<number> {
  const parser = new SaxesParser({ xmlns: false });
  const stack: XmlNode[] = [];
  let depthInRecord = -1;
  let count = 0;
  let error: Error | undefined;

  parser.on("opentag", (tag) => {
    const name = localName(tag.name);
    if (
      depthInRecord === -1 &&
      (typeof recordName === "string" ? name !== recordName : !recordName.includes(name))
    )
      return;
    const attrs: Record<string, string> = {};
    for (const [key, value] of Object.entries(tag.attributes)) {
      attrs[localName(key)] = copyString(String(value));
    }
    const node: XmlNode = { name, attrs, children: [], text: "" };
    stack[stack.length - 1]?.children.push(node);
    stack.push(node);
    depthInRecord++;
  });
  parser.on("text", (text) => {
    const top = stack[stack.length - 1];
    if (top) top.text += text;
  });
  parser.on("closetag", () => {
    if (depthInRecord === -1) return;
    const node = stack.pop();
    depthInRecord--;
    if (depthInRecord === -1 && node) {
      count++;
      onRecord(node);
    }
  });
  parser.on("error", (err) => {
    error = err;
  });

  const decoder = new TextDecoder();
  for await (const chunk of input) {
    if (typeof chunk === "string") parser.write(chunk);
    // a file that isn't gzipped comes in one piece
    else
      for (let at = 0; at < chunk.length && !error; at += PIECE_BYTES) {
        await breathe();
        parser.write(decoder.decode(chunk.subarray(at, at + PIECE_BYTES), { stream: true }));
      }
    if (error) throw error;
  }
  parser.close();
  if (error) throw error;
  return count;
}

/**
 * Fetches a (possibly gzipped) URL and returns its decompressed bytes as a stream.
 *
 * The compressed file is downloaded completely first (NDW files are 1–10 MB gzipped).
 * Streaming straight from the socket into the slow XML parser applies backpressure to the
 * HTTP connection, and some servers then close it mid-transfer.
 */
export async function fetchStream(
  url: string,
  init: { userAgent: string; signal?: AbortSignal },
): Promise<AsyncIterable<Uint8Array>> {
  const res = await fetch(url, {
    headers: { "user-agent": init.userAgent },
    signal: init.signal ?? AbortSignal.timeout(120_000),
  });
  if (!res.ok) throw new Error(`GET ${url} -> HTTP ${res.status}`);
  const body = Buffer.from(await res.arrayBuffer());
  const source = Readable.from([body]);
  if (!url.endsWith(".gz")) return source;
  const gunzip = createGunzip();
  // pipeline forwards errors from both ends to the consumer instead of crashing the process
  pipeline(source, gunzip, () => {});
  return gunzip;
}

// --- tree helpers ---------------------------------------------------------------------

export function child(node: XmlNode | undefined, name: string): XmlNode | undefined {
  return node?.children.find((c) => c.name === name);
}

export function childrenNamed(node: XmlNode | undefined, name: string): XmlNode[] {
  return node ? node.children.filter((c) => c.name === name) : [];
}

/** Follows a path of child names, e.g. path(node, "a", "b", "c"). */
export function path(node: XmlNode | undefined, ...names: string[]): XmlNode | undefined {
  let current = node;
  for (const name of names) current = child(current, name);
  return current;
}

/** Depth-first search for all descendants with the given name. */
export function descendants(
  node: XmlNode | undefined,
  name: string,
  out: XmlNode[] = [],
): XmlNode[] {
  if (!node) return out;
  for (const c of node.children) {
    if (c.name === name) out.push(c);
    descendants(c, name, out);
  }
  return out;
}

/** The trimmed text of a node (a copy, see `copyString`), or undefined when empty. */
export function textOf(node: XmlNode | undefined): string | undefined {
  const t = node?.text.trim();
  return t ? copyString(t) : undefined;
}

export function numberOf(node: XmlNode | undefined): number | undefined {
  // parsed right away: no need for a copy of the text
  const t = node?.text.trim() || undefined;
  if (t === undefined) return undefined;
  const n = Number(t);
  return Number.isFinite(n) ? n : undefined;
}
