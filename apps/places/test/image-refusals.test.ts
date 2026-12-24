import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { ImageCache, sign, UpstreamBusy } from "../src/proxy.ts";
import { createApp } from "../src/server.ts";

const HOST = "https://panoramax.openstreetmap.fr";

/** Panoramax refusing requests (429), on a clock of the test's own. */
describe("an image server that refuses us", () => {
  let dir: string;
  let cache: ImageCache;
  /** When which image was asked for (ms since the start). */
  let asked: Array<[name: string, at: number]>;
  /** The next answers; a photo once they are used up. */
  let refusals: Array<Record<string, string>>;

  beforeEach(() => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout", "Date"] });
    vi.spyOn(console, "warn").mockImplementation(() => {});
    dir = mkdtempSync(join(tmpdir(), "owm-refused-"));
    cache = new ImageCache(dir, 1e9, "test");
    asked = [];
    refusals = [];
    const start = Date.now();
    vi.stubGlobal("fetch", async (url: string) => {
      asked.push([url.slice(HOST.length + 1), Date.now() - start]);
      const headers = refusals.shift();
      return headers
        ? new Response("429 Too Many Requests", { status: 429, headers })
        : new Response(new Uint8Array(10), { headers: { "content-type": "image/jpeg" } });
    });
  });
  afterEach(() => {
    vi.unstubAllGlobals();
    vi.restoreAllMocks();
    vi.useRealTimers();
    rmSync(dir, { recursive: true, force: true });
  });

  /** Lets time pass only while something waits for it: the disk is as slow as it is. */
  async function settled<T>(promises: Array<Promise<T>>): Promise<PromiseSettledResult<T>[]> {
    let results: PromiseSettledResult<T>[] | undefined;
    void Promise.allSettled(promises).then((r) => {
      results = r;
    });
    while (!results) {
      if (vi.getTimerCount()) await vi.advanceTimersToNextTimerAsync();
      await new Promise((r) => setImmediate(r));
    }
    return results;
  }
  const tile = (n: number, signal?: AbortSignal) => cache.get(`${HOST}/${n}`, signal, "tile");

  it("is left alone as long as it says, then asked once more", async () => {
    refusals = [{ "retry-after": "3" }];
    const [first] = await settled([cache.get(`${HOST}/a`)]);
    expect(first).toMatchObject({ status: "fulfilled", value: { contentType: "image/jpeg" } });
    expect(asked.map(([name]) => name)).toEqual(["a", "a"]);
    expect(asked[1]?.[1]).toBeGreaterThanOrEqual(3000);
  });

  it("gets the tiles one by one afterwards, without those nobody waits for any more", async () => {
    refusals = [{}, {}];
    const gone = new AbortController();
    await settled([tile(1), tile(2)]);
    const before = asked.length;
    const left = tile(3, gone.signal);
    const others = [tile(4), tile(5), tile(6)];
    gone.abort();
    const results = await settled([left, ...others]);
    expect(results.map((r) => r.status)).toEqual([
      "rejected",
      "fulfilled",
      "fulfilled",
      "fulfilled",
    ]);
    expect(
      asked
        .slice(before)
        .map(([name]) => name)
        .sort(),
    ).toEqual(["4", "5", "6"]);
    const times = asked.slice(2).map(([, at]) => at);
    for (const [i, at] of times.entries())
      if (i) expect(at - (times[i - 1] as number)).toBeGreaterThanOrEqual(1000);
  });

  it("isn't asked for a tile whose client left during the disk read, even if it's free", async () => {
    refusals = [{}];
    await settled([tile(1)]);
    const before = asked.length;
    await vi.advanceTimersByTimeAsync(1000);
    const gone = new AbortController();
    const left = tile(2, gone.signal);
    gone.abort();
    const [result] = await settled([left]);
    expect(result).toMatchObject({ status: "rejected", reason: gone.signal.reason });
    expect(asked.length).toBe(before);
  });

  it("isn't asked for files fetched ahead for a while, nor again for one it refused", async () => {
    const ahead = (name: string) => settled([cache.get(`${HOST}/${name}`, undefined, "ahead")]);
    await ahead("a");
    refusals = [{}];
    const [refused] = await ahead("b");
    const [next] = await ahead("c");
    for (const r of [refused, next])
      expect(r).toMatchObject({ status: "rejected", reason: expect.any(UpstreamBusy) });
    expect(asked.map(([name]) => name)).toEqual(["a", "b"]);
    // one that is here already costs it nothing, and the step itself gets its file
    const [here] = await ahead("a");
    const [step] = await settled([cache.get(`${HOST}/c`)]);
    expect([here?.status, step?.status]).toEqual(["fulfilled", "fulfilled"]);
    await vi.advanceTimersByTimeAsync(70_000);
    const [later] = await ahead("d");
    expect(later?.status).toBe("fulfilled");
  });

  it("isn't asked a third time, nor while it wants longer than anyone waits", async () => {
    refusals = [{}, { "retry-after": "60" }];
    const [first] = await settled([cache.get(`${HOST}/a`)]);
    expect(first).toMatchObject({ status: "rejected", reason: { retryAfterS: 60 } });
    const [second] = await settled([cache.get(`${HOST}/b`)]);
    expect((second as PromiseRejectedResult).reason).toBeInstanceOf(UpstreamBusy);
    expect(asked.map(([name]) => name)).toEqual(["a", "a"]);
    // the refusal isn't kept
    await vi.advanceTimersByTimeAsync(60_000);
    const [later] = await settled([cache.get(`${HOST}/a`)]);
    expect(later?.status).toBe("fulfilled");
  });
});

it("a refused image is a 503 to come back to, not a missing one", async () => {
  const src = `${HOST}/a.jpg`;
  const app = createApp({
    userAgent: "test",
    secret: "s",
    publicPrefix: "/api/places",
    images: {
      get: async () => {
        throw new UpstreamBusy(12_000);
      },
    } as unknown as ImageCache,
  });
  const res = await app.request(`/v1/image/${sign("s", src)}?src=${encodeURIComponent(src)}`);
  expect(res.status).toBe(503);
  expect(res.headers.get("retry-after")).toBe("12");
  expect(res.headers.get("cache-control")).toBe("no-store");
});
