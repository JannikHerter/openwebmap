import { Resolver } from "node:dns/promises";

/**
 * In Compose both routers are on Docker's IPv4 network. Node's usual lookup queues behind
 * the publishers' lookups in libuv: eight slow GTFS-RT lookups can use up a plan's entire
 * timeout before it even asks Docker for MOTIS. resolve4 asks DNS directly instead.
 * Look up the current address each time, as Compose can replace either container.
 */
export async function routerUrl(input: string, signal?: AbortSignal | null): Promise<string> {
  const url = new URL(input);
  if (url.protocol !== "http:" || (url.hostname !== "motis" && url.hostname !== "valhalla"))
    return input;

  signal?.throwIfAborted();
  // A resolver per request so cancelling one search never cancels another's lookup.
  const resolver = new Resolver();
  const cancel = () => resolver.cancel();
  signal?.addEventListener("abort", cancel);
  try {
    const [address] = await resolver.resolve4(url.hostname);
    if (address) url.hostname = address;
    return url.href;
  } catch {
    signal?.throwIfAborted();
    return input; // allow the system resolver too (e.g. /etc/hosts outside Compose)
  } finally {
    signal?.removeEventListener("abort", cancel);
  }
}
