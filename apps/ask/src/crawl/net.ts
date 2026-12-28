import { lookup } from "node:dns/promises";
import { request as httpRequest, type IncomingMessage } from "node:http";
import { request as httpsRequest } from "node:https";
import { BlockList, isIP } from "node:net";
import { pipeline } from "node:stream";
import { createBrotliDecompress, createGunzip } from "node:zlib";

/**
 * Fetching addresses that strangers wrote (a website tag in OpenStreetMap): only the public web,
 * only a page's worth of bytes, and every redirect checked again. The request goes to the very
 * address that was checked: a name that answers differently the second time gets nothing.
 */

const blocked = new BlockList();
for (const [net, bits] of [
  ["0.0.0.0", 8],
  ["10.0.0.0", 8],
  ["100.64.0.0", 10],
  ["127.0.0.0", 8],
  ["169.254.0.0", 16],
  ["172.16.0.0", 12],
  ["192.0.0.0", 24],
  ["192.168.0.0", 16],
  ["198.18.0.0", 15],
  ["224.0.0.0", 3],
] as Array<[string, number]>)
  blocked.addSubnet(net, bits, "ipv4");

/** IPv6: only global unicast (2000::/3), without the ranges that carry an IPv4 address. */
export function isPublicAddress(address: string): boolean {
  const kind = isIP(address);
  if (kind === 4) return !blocked.check(address, "ipv4");
  if (kind !== 6) return false;
  const a = address.toLowerCase();
  return /^[23][0-9a-f]{3}:/.test(a) && !a.startsWith("2002:") && !/^2001:0{0,4}:/.test(a);
}

export class Refused extends Error {}

/** The address to connect to, once the URL and everything its name resolves to is public. */
export async function checkUrl(url: URL, resolve = lookupAll): Promise<string> {
  if (url.protocol !== "https:" && url.protocol !== "http:") throw new Refused("protocol");
  if (url.port || url.username || url.password) throw new Refused("port or login");
  const host = url.hostname.replace(/^\[|\]$/g, "");
  if (!isIP(host) && !host.includes(".")) throw new Refused("host");
  const addresses = isIP(host) ? [host] : await resolve(host);
  // (IPv4 first: not every machine has a way out over IPv6)
  const address = addresses.find((a) => isIP(a) === 4) ?? addresses[0];
  if (!address || !addresses.every(isPublicAddress)) throw new Refused("address");
  return address;
}

async function lookupAll(host: string): Promise<string[]> {
  return (await lookup(host, { all: true })).map((a) => a.address);
}

export interface Fetched {
  url: URL;
  status: number;
  headers: Headers;
  body: Uint8Array;
}

/** One request without redirects, to `address` whatever the name says by now. */
export type Send = (
  url: URL,
  address: string,
  headers: Record<string, string>,
  timeoutMs: number,
) => Promise<{ status: number; headers: Headers; body: AsyncIterable<Uint8Array>; stop(): void }>;

export interface FetchOptions {
  userAgent: string;
  accept: string;
  maxBytes: number;
  timeoutMs?: number;
  /** Asked before every request, redirects too (robots.txt of the new address). */
  allow?: (url: URL) => Promise<boolean>;
  /** Waits until this host and this server may be asked again; the result ends the turn. */
  turn?: (url: URL, address: string) => Promise<() => void>;
  resolve?: (host: string) => Promise<string[]>;
  send?: Send;
}

export async function fetchPublic(start: URL, o: FetchOptions): Promise<Fetched> {
  let url = start;
  for (let hop = 0; hop < 6; hop++) {
    const address = await checkUrl(url, o.resolve);
    if (o.allow && !(await o.allow(url))) throw new Refused("robots.txt");
    const done = await o.turn?.(url, address);
    try {
      const res = await (o.send ?? send)(
        url,
        address,
        { "user-agent": o.userAgent, accept: o.accept, "accept-language": "*" },
        o.timeoutMs ?? 15_000,
      );
      const location = res.headers.get("location");
      if (res.status >= 300 && res.status < 400 && location) {
        res.stop();
        url = new URL(location, url);
        continue;
      }
      const body = await read(res, o.maxBytes);
      return { url, status: res.status, headers: res.headers, body };
    } finally {
      done?.();
    }
  }
  throw new Refused("too many redirects");
}

const send: Send = (url, address, headers, timeoutMs) =>
  new Promise((resolve, reject) => {
    const req = (url.protocol === "https:" ? httpsRequest : httpRequest)(
      url,
      {
        agent: false,
        headers: { ...headers, "accept-encoding": "gzip, br" },
        signal: AbortSignal.timeout(timeoutMs),
        // (`all`: Node asks for a list since it tries several addresses)
        lookup: (_host, options, done) =>
          options.all
            ? done(null, [{ address, family: isIP(address) }])
            : done(null, address, isIP(address)),
      },
      (res: IncomingMessage) => {
        const all = new Headers();
        for (const [name, values] of Object.entries(res.headersDistinct))
          for (const v of values ?? []) {
            try {
              all.append(name, v);
            } catch {
              // a header that isn't one tells us nothing
            }
          }
        const coding = all.get("content-encoding")?.trim().toLowerCase();
        const unpack =
          coding === "gzip" || coding === "x-gzip"
            ? createGunzip()
            : coding === "br"
              ? createBrotliDecompress()
              : undefined;
        resolve({
          status: res.statusCode ?? 0,
          headers: all,
          // (an error on either side reaches the reader through the stream's end)
          body: unpack ? pipeline(res, unpack, () => {}) : res,
          stop: () => res.destroy(),
        });
      },
    );
    req.on("error", reject);
    req.end();
  });

/** The body up to `max` bytes; a longer one is refused, not cut: half a menu misleads. */
async function read(
  res: { body: AsyncIterable<Uint8Array>; stop(): void },
  max: number,
): Promise<Uint8Array> {
  const chunks: Uint8Array[] = [];
  let size = 0;
  for await (const chunk of res.body) {
    size += chunk.byteLength;
    if (size > max) {
      res.stop();
      throw new Refused("too large");
    }
    chunks.push(chunk);
  }
  return Buffer.concat(chunks);
}
