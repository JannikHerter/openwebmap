/** Asks our own services, over the local network (never the publishers). */
export interface Service {
  /** Undefined: nothing new (204), or the source isn't there or has no data now (404, 503). */
  get(path: string): Promise<Response | undefined>;
}

export function service(
  url: string,
  opts: { fetch?: typeof fetch; timeoutMs?: number } = {},
): Service {
  const { fetch: ask = globalThis.fetch, timeoutMs = 60_000 } = opts;
  return {
    async get(path) {
      const res = await ask(`${url}${path}`, {
        // (packing it would only cost the live service time)
        headers: { "accept-encoding": "identity" },
        signal: AbortSignal.timeout(timeoutMs),
      });
      if (res.status === 200) return res;
      await res.body?.cancel();
      if (res.status === 204 || res.status === 404 || res.status === 503) return undefined;
      throw new Error(`${path}: HTTP ${res.status}`);
    },
  };
}

/**
 * An answer of the traffic service's archive endpoints: its time (ms), and its items as they come,
 * up to 1,000 at once. (All of them are up to 10 MB of text.) Throws at the end when the last line,
 * `{"end": true}`, is missing: the rest of the items would look as if they were gone.
 */
export async function readItems<T>(
  res: Response,
): Promise<{ at: number; batches: AsyncGenerator<T[]> }> {
  const lines = linesOf(res);
  async function* batches(): AsyncGenerator<T[]> {
    for await (const line of lines) {
      if (!Array.isArray(line)) return;
      yield line;
    }
    throw new Error("the answer was cut off");
  }
  const first = (await lines.next()).value as { at?: unknown } | undefined;
  if (typeof first?.at !== "number") throw new Error("no time in the answer");
  return { at: first.at, batches: batches() };
}

async function* linesOf(res: Response): AsyncGenerator<unknown> {
  const utf8 = new TextDecoder();
  let rest = "";
  for await (const chunk of res.body ?? []) {
    const lines = (rest + utf8.decode(chunk, { stream: true })).split("\n");
    rest = lines.pop() ?? "";
    for (const line of lines) yield JSON.parse(line);
  }
}
