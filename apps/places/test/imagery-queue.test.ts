import { mkdtempSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { afterAll, afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { IMAGERY_SOURCES, type ImagerySource } from "../src/imagery.ts";
import { TileCache } from "../src/imagery-cache.ts";
import { PublisherQueue, SharedWork } from "../src/imagery-queue.ts";
import { encodePng } from "../src/png.ts";

describe("publisher queue", () => {
  beforeEach(() => void vi.useFakeTimers());
  afterEach(() => void vi.useRealTimers());

  /** A queue whose turns are noted by name once they are answered: "a", or "-a" for a refusal. */
  function queue(options: Partial<ConstructorParameters<typeof PublisherQueue>[0]> = {}) {
    const q = new PublisherQueue({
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
      const turn = q.wait();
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
    expect(q.paused).toBe(false);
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
    expect(q.paused).toBe(true);
    wait("8");
    await vi.advanceTimersByTimeAsync(60_000);
    wait("9");
    expect(await answered()).toBe("-8 9");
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
  const [by, bw] = [source("de-by"), source("de-bw")];
  const png = encodePng({ width: 256, height: 256, data: new Uint8Array(256 * 256 * 4) });

  /** A cache with one slot per publisher; the publishers hold their answers until `open`. */
  function setup(now = () => Date.now()) {
    const asked: string[] = [];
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
        asked.push(new URL(url).host);
        if (holding) await new Promise<void>((resolve) => held.push(resolve));
        return new Response(png, { status, headers: { "content-type": "image/png" } });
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
});
