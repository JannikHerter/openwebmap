import { mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IMAGERY_SOURCES, type ImagerySource, tileBbox3857 } from "../src/imagery.ts";
import { TileCache } from "../src/imagery-cache.ts";
import { PublisherQueue, SharedWork } from "../src/imagery-queue.ts";
import { cutJpeg } from "../src/jpeg-crop.ts";
import { encodePng, isPng } from "../src/png.ts";

describe("publisher queue", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A queue whose turns are noted by name once they are answered: "a", or "-a" for a refusal. */
  function queue(options: Partial<ConstructorParameters<typeof PublisherQueue>[0]> = {}) {
    const q = new PublisherQueue<string>({
      concurrency: 2,
      ratePerSecond: 10,
      burst: 40,
      maxQueue: 200,
      maxWaitMs: 10_000,
      now: () => Date.now(),
      ...options,
    });
    const answers: string[] = [];
    const wait = (name: string) => {
      const turn = q.wait(name);
      void turn.granted.then((ok) => answers.push(ok ? name : `-${name}`));
      return turn;
    };
    const answered = async () => {
      await vi.advanceTimersByTimeAsync(0);
      return answers.splice(0).join(" ");
    };
    return { q, wait, answered };
  }

  it("gives turns in the order they were asked for, as slots get free", async () => {
    const { q, wait, answered } = queue();
    for (const name of ["a", "b", "c", "d"]) wait(name);
    expect(await answered()).toBe("a b");
    q.done(true);
    wait("e"); // doesn't get ahead of d
    expect(await answered()).toBe("c");
    q.done(true);
    q.done(true);
    expect(await answered()).toBe("d e");
  });

  it("who leaves uses no slot and no token, and isn't a failure", async () => {
    const { q, wait, answered } = queue({ concurrency: 1, burst: 2 });
    const first = wait("a");
    const left = Array.from({ length: 20 }, () => wait("gone"));
    wait("b");
    wait("c");
    expect(left.every((turn) => turn.leave())).toBe(true);
    expect(await answered()).toBe(`a${" -gone".repeat(20)}`);
    expect(first.leave()).toBe(false); // granted: it goes through
    expect(left[0]?.leave()).toBe(false);
    q.done(true);
    expect(await answered()).toBe("b"); // the second token
    expect(q.paused()).toBe(false);
    q.done(true);
    expect(await answered()).toBe("");
    await vi.advanceTimersByTimeAsync(99);
    expect(await answered()).toBe("");
    await vi.advanceTimersByTimeAsync(1); // 10 a second
    expect(await answered()).toBe("c");
  });

  it("refuses beyond its size and after the longest wait", async () => {
    const { wait, answered } = queue({ concurrency: 1, maxQueue: 2 });
    for (const name of ["a", "b", "c", "d"]) wait(name);
    expect(await answered()).toBe("a -d");
    await vi.advanceTimersByTimeAsync(9_999);
    expect(await answered()).toBe("");
    await vi.advanceTimersByTimeAsync(1);
    expect(await answered()).toBe("-b -c");
  });

  it("5 failures in a row refuse everyone for a minute", async () => {
    const { q, wait, answered } = queue({ concurrency: 1 });
    for (const name of ["1", "2", "3", "4", "5", "6", "7"]) wait(name);
    for (let i = 0; i < 5; i++) q.done(false);
    expect(await answered()).toBe("1 2 3 4 5 -6 -7");
    expect(q.paused()).toBe(true);
    wait("8");
    await vi.advanceTimersByTimeAsync(60_000);
    wait("9");
    expect(await answered()).toBe("-8 9");
  });

  it("pauses only the service that fails; the others keep their turns", async () => {
    const { q, answered } = queue({ concurrency: 1 });
    const order: string[] = [];
    const wait = (name: string, service: string) =>
      void q.wait(name, service).granted.then((ok) => order.push(ok ? name : `-${name}`));
    for (let i = 0; i < 5; i++) wait(`bad${i}`, "bad");
    wait("good1", "good");
    wait("bad5", "bad");
    wait("good2", "good");
    for (let i = 0; i < 5; i++) q.done(false, "bad");
    await answered();
    expect(order.splice(0).sort()).toEqual([
      "-bad5",
      "bad0",
      "bad1",
      "bad2",
      "bad3",
      "bad4",
      "good1",
    ]);
    expect([q.paused("bad"), q.paused("good")]).toEqual([true, false]);
    wait("bad6", "bad");
    q.done(true, "good");
    await answered();
    expect(order.splice(0).sort()).toEqual(["-bad6", "good2"]);
    // the good ones' answers in between don't end the pause, only the minute does
    await vi.advanceTimersByTimeAsync(60_000);
    q.done(true, "good");
    wait("bad7", "bad");
    await answered();
    expect(order).toEqual(["bad7"]);
  });

  it("a service that hangs leaves slots to the others", async () => {
    const { q, answered } = queue({ concurrency: 6, perService: 4 });
    const order: string[] = [];
    const wait = (name: string, service: string) =>
      void q.wait(name, service).granted.then((ok) => order.push(ok ? name : `-${name}`));
    const now = async () => {
      await answered();
      return order.splice(0).join(" ");
    };
    for (let i = 0; i < 30; i++) wait(`hangs${i}`, "hangs");
    expect(await now()).toBe("hangs0 hangs1 hangs2 hangs3");
    for (const name of ["a", "b", "c"]) wait(name, "fine");
    expect(await now()).toBe("a b"); // past the 26 that wait
    q.done(true, "fine");
    expect(await now()).toBe("c");
    q.done(true, "fine");
    q.done(true, "fine");
    // the others' slots stay theirs, and the 26 give up in time
    await vi.advanceTimersByTimeAsync(9_999);
    expect(await now()).toBe("");
    await vi.advanceTimersByTimeAsync(1);
    expect((await now()).split(" ")).toHaveLength(26);
    wait("d", "fine");
    expect(await now()).toBe("d");
    // an answer at last: a slot for the next one
    wait("hangs30", "hangs");
    expect(await now()).toBe("");
    q.done(true, "hangs");
    expect(await now()).toBe("hangs30");
  });

  it("who has a turn takes along others that wait, when there are more than requests", async () => {
    const { q, wait, answered } = queue();
    const turns = ["a", "b", "c", "d", "e", "f"].map(wait);
    expect(await answered()).toBe("a b");
    q.take((waiting, most) => {
      expect([waiting.join(" "), most]).toEqual(["c d e f", 5]);
      return ["d", "f"];
    });
    expect(turns[3]?.leave()).toBe(false); // on its way
    q.done(true);
    q.done(true);
    expect(await answered()).toBe("c e"); // d and f get no turn of their own
    wait("g");
    q.take((waiting, most) => {
      expect([waiting.join(" "), most]).toEqual(["g", 1]);
      return [];
    });
  });
});

describe("shared work", () => {
  it("starts anew for who asks in the moment the last one leaves", async () => {
    const shared = new SharedWork<string>();
    const finish = new Map<string, (result: string) => void>();
    const start = (name: string) => () => ({
      result: new Promise<string>((resolve) => finish.set(name, resolve)),
      leave: () => {
        finish.get(name)?.("ended");
        return true;
      },
    });
    const gone = new AbortController();
    const first = shared.join("tile", gone.signal, start("first"));
    gone.abort();
    const second = shared.join("tile", undefined, start("second"));
    finish.get("second")?.("there");
    expect(await Promise.all([first, second])).toEqual([undefined, "there"]);
  });
});

describe("tiles nobody waits for any more", { timeout: 60_000 }, () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-imagery-queue-"));
  afterAll(() => rmSync(dir, { recursive: true, force: true }));
  afterEach(() => void vi.restoreAllMocks());
  const source = (id: string) => IMAGERY_SOURCES.find((s) => s.id === id) as ImagerySource;
  const [nw, bw] = [source("de-nw"), source("de-bw")];
  /** A publisher that is only asked for single tiles. */
  const by = {
    ...source("de-by"),
    upstream: { ...source("de-by").upstream, blocksFrom: undefined },
  };
  const png = encodePng({ width: 256, height: 256, data: new Uint8Array(256 * 256 * 4) });

  /** A cache with one slot per publisher; the publishers hold their answers until `open`. */
  function setup(now = () => Date.now(), image: (url: URL) => Buffer = () => png) {
    const asked: URL[] = [];
    const held: Array<() => void> = [];
    let holding = true;
    let status = 200;
    const cache = new TileCache({
      dir: mkdtempSync(join(dir, "cache-")),
      maxBytes: 1024 * 1024 * 1024,
      ttlMs: 60_000,
      userAgent: "test",
      concurrency: 1,
      ratePerSecond: 1000,
      now,
      fetch: (async (url: string) => {
        const request = new URL(url);
        asked.push(request);
        if (holding) await new Promise<void>((resolve) => held.push(resolve));
        const body = image(request);
        const type = isPng(body) ? "image/png" : "image/jpeg";
        return new Response(new Uint8Array(body), { status, headers: { "content-type": type } });
      }) as unknown as typeof fetch,
    });
    const joins = vi.spyOn(SharedWork.prototype, "join");
    return {
      cache,
      asked,
      /** Lets the publishers answer, from now on with this status. */
      open: (answer = 200) => {
        holding = false;
        status = answer;
        for (const answerNow of held.splice(0)) answerNow();
      },
      hold: () => {
        holding = true;
      },
      /** Until `n` requests have found no tile on disk and wait for one (a stacked tile: 3). */
      waiting: (n: number) =>
        vi.waitFor(() => expect(joins).toHaveBeenCalledTimes(n), { timeout: 30_000 }),
    };
  }

  it("aren't fetched, unless another client still waits for them", async () => {
    const { cache, asked, open, waiting } = setup();
    const gone = new AbortController();
    const held = cache.get(by, 17, 0, 0);
    await waiting(1);
    const mine = [1, 2, 3].map((x) => cache.get(by, 17, x, 0, false, gone.signal));
    const theirs = cache.get(by, 17, 3, 0, false, new AbortController().signal);
    await waiting(5);
    gone.abort();
    // at once, the publisher still holds its slot
    expect((await Promise.all(mine)).map((r) => r.status)).toEqual(["busy", "busy", "busy"]);
    const again = cache.get(by, 17, 2, 0); // zoomed back
    await waiting(6);
    open();
    const wanted = await Promise.all([held, theirs, again]);
    expect(wanted.map((r) => r.status)).toEqual(["ok", "ok", "ok"]);
    expect((await cache.get(by, 17, 4, 0, false, gone.signal)).status).toBe("busy");
    expect(asked).toHaveLength(3);
  });

  it("are kept when the publisher was asked already", async () => {
    const { cache, asked, open, waiting } = setup();
    const gone = new AbortController();
    const mine = cache.get(by, 17, 0, 0, false, gone.signal);
    await waiting(1);
    gone.abort();
    expect((await mine).status).toBe("busy");
    const next = cache.get(by, 17, 0, 0); // shares the request on its way
    await waiting(2);
    open();
    expect((await next).status).toBe("ok");
    const later = await cache.get(by, 17, 0, 0);
    expect(later.status === "ok" && later.cached).toBe(true);
    expect(asked).toHaveLength(1);
  });

  it("at a border: the parts of a stacked tile leave with its last client", async () => {
    const { cache, asked, open, waiting } = setup();
    const layers = [by, bw].map((s) => ({ source: s, transparent: true }));
    const gone = new AbortController();
    const held = [cache.get(by, 17, 0, 0), cache.get(bw, 17, 0, 0)];
    await waiting(2);
    const mine = [5, 6].map((x) => cache.getStacked(layers, 17, x, 5, gone.signal));
    const theirs = cache.getStacked(layers, 17, 6, 5, new AbortController().signal);
    await waiting(2 + 3 + 3 + 1);
    gone.abort();
    expect((await Promise.all(mine)).map((r) => r.status)).toEqual(["busy", "busy"]);
    open();
    await Promise.all(held);
    const stacked = await theirs;
    expect(stacked.status === "ok" && stacked.complete).toBe(true);
    expect(asked).toHaveLength(4); // each publisher: the held tile and its part of tile 6
  });

  it("with an outdated copy: the publisher isn't asked, who still waits gets the copy", async () => {
    let now = Date.now();
    const { cache, asked, open, hold, waiting } = setup(() => now);
    open();
    await Promise.all([0, 1, 2].map((x) => cache.get(by, 17, x, 0)));
    now += 120_000; // past the TTL
    hold();
    const gone = new AbortController();
    const held = cache.get(by, 17, 0, 0);
    await waiting(4);
    const mine = [1, 2].map((x) => cache.get(by, 17, x, 0, false, gone.signal));
    const theirs = cache.get(by, 17, 2, 0, false, new AbortController().signal);
    await waiting(7);
    gone.abort();
    await Promise.all(mine);
    open(500); // the publisher fails
    await held;
    const result = await theirs;
    expect(result.status === "ok" && result.stale).toBe(true);
    expect(asked).toHaveLength(3 + 2);
  });

  /** Sizes asked for in pixels, in no order: which tile is first in the queue isn't fixed. */
  const sizes = (asked: URL[]) =>
    asked.map(({ searchParams: p }) => `${p.get("WIDTH")}x${p.get("HEIGHT")}`).sort();

  it("next to each other: one request for those still wanted, each gets its part", async () => {
    const flat = (tiles: string) =>
      readFileSync(join(import.meta.dirname, `fixtures/jpeg/flat-${tiles}.jpg`));
    const parts = cutJpeg(flat("2x2"), 2, 2, 256);
    const { cache, asked, open, waiting } = setup(undefined, (url) => {
      const size = sizes([url])[0];
      if (size === "512x512") return flat("2x2");
      if (size === "512x256") return flat("2x1");
      return url.searchParams.get("FORMAT") === "image/png" ? png : (parts[0] as Buffer);
    });
    const held = cache.get(nw, 17, 50, 50);
    await waiting(1);
    const block = [0, 1, 2, 3].map((i) => cache.get(nw, 17, 4 + (i % 2), 7 + (i >> 1)));
    // beside them: tiles nobody wants any more, transparent ones, and others further away
    const gone = new AbortController();
    const left = [7, 8].map((y) => cache.get(nw, 17, 6, y, false, gone.signal));
    const others = [
      ...[7, 8].map((y) => cache.get(nw, 17, 3, y, true)),
      ...[4, 5].map((x) => cache.get(nw, 16, x, 9)),
      cache.get(nw, 17, 5, 10),
    ];
    await waiting(12);
    gone.abort();
    await Promise.all(left);
    open();
    const results = await Promise.all(block);
    expect(results.map((r) => r.status === "ok" && r.tile.body)).toEqual(parts);
    expect((await Promise.all([held, ...others])).every((r) => r.status === "ok")).toBe(true);
    expect(sizes(asked)).toEqual([...Array(4).fill("256x256"), "512x256", "512x512"]);
    const bbox = asked.find((url) => url.searchParams.get("HEIGHT") === "512")?.searchParams;
    expect(bbox?.get("BBOX")?.split(",").map(Number)).toEqual(
      tileBbox3857(17, 4, 7, 2, 2).map((v) => Number(v.toFixed(2))),
    );
    const later = await cache.get(nw, 17, 5, 8);
    expect(later.status === "ok" && later.cached && later.tile.body).toEqual(parts[3]);
  });

  it("next to each other, but the publisher's answer can't be cut: single tiles", async () => {
    vi.spyOn(console, "warn").mockImplementation(() => {});
    const { cache, asked, open, hold, waiting } = setup(); // answers with a PNG
    const load = async (y: number) => {
      hold();
      const before = asked.length;
      const held = cache.get(nw, 17, 50, y);
      await vi.waitFor(() => expect(asked).toHaveLength(before + 1), { timeout: 30_000 });
      const pair = [4, 5].map((x) => cache.get(nw, 17, x, y));
      await waiting(asked.length + 2);
      open();
      const results = await Promise.all([held, ...pair]);
      expect(results.map((r) => r.status)).toEqual(["ok", "ok", "ok"]);
      return sizes(asked.slice(before));
    };
    expect(await load(1)).toEqual(["256x256", "256x256", "256x256", "512x256"]);
    vi.mocked(SharedWork.prototype.join).mockClear();
    asked.length = 0;
    expect(await load(2)).toEqual(["256x256", "256x256", "256x256"]); // for a while
  });
});
