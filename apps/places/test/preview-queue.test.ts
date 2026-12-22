import { EventEmitter } from "node:events";
import { afterEach, expect, it, vi } from "vitest";
import { LinkPreviews, PreviewBusy } from "../src/preview/service.ts";
import type { Draw, Result } from "../src/preview/worker.ts";

// Hold every drawing until the test replies. No assumption about how quickly
// a machine can open a file, start a worker or render a PNG.
const workers: Renderer[] = [];
class Renderer extends EventEmitter {
  draws: Draw[] = [];
  terminate = vi.fn();
  ref = vi.fn();
  unref = vi.fn();
  constructor() {
    super();
    workers.push(this);
  }
  postMessage(draw: Draw) {
    this.draws.push(draw);
  }
  answer(index: number) {
    const draw = this.draws[index] as Draw;
    this.emit("message", { key: draw.key, png: Uint8Array.of(draw.view.lon) } satisfies Result);
  }
}
vi.mock("node:worker_threads", () => ({
  get Worker() {
    return Renderer;
  },
}));
let inode = 1;
vi.mock("node:fs/promises", () => ({ stat: async () => ({ ino: inode, size: 2, mtimeMs: 3 }) }));

const service = () => new LinkPreviews({ basemap: "map", fontDir: "font", geocoderUrl: "" });
afterEach(() => {
  workers.length = 0;
  vi.restoreAllMocks();
  vi.useRealTimers();
});

it("shares work even when full, drops only abandoned waiting jobs and matches out-of-order replies", async () => {
  const previews = service();
  const clients = Array.from({ length: 18 }, () => new AbortController());
  const requests = clients.map((c, i) => previews.image(i, 0, 16, undefined, c.signal));
  const all = Promise.allSettled(requests);
  const duplicate = previews.image(3, 0, 16, undefined);
  await expect(previews.image(18, 0, 16, undefined)).rejects.toBeInstanceOf(PreviewBusy);
  expect(workers).toHaveLength(1);
  const worker = workers[0] as Renderer;
  expect(worker.draws.map((d) => d.view.lon)).toEqual([0, 1]);
  clients[2]?.abort();
  clients[3]?.abort();
  await expect(requests[2]).rejects.toMatchObject({ name: "AbortError" });
  const replacement = previews.image(18, 0, 16, undefined);
  await expect(previews.image(19, 0, 16, undefined)).rejects.toBeInstanceOf(PreviewBusy);
  worker.answer(1);
  expect(await requests[1]).toEqual(Buffer.of(1));
  expect(worker.draws[2]?.view.lon).toBe(3);
  worker.answer(2);
  expect(await duplicate).toEqual(Buffer.of(3));
  expect(await previews.image(3, 0, 16, undefined)).toBe(await duplicate);
  worker.answer(0);
  for (let i = 3; i < 18; i++) worker.answer(i);
  expect(await replacement).toEqual(Buffer.of(18));
  expect((await all).filter((r) => r.status === "rejected")).toHaveLength(2);
  expect(worker.draws).toHaveLength(18);
  previews.close();
});

it("keeps a late answer from the old basemap out of the new map's cache", async () => {
  vi.useFakeTimers();
  const previews = service();
  const draw = () => previews.image(1, 0, 16, undefined);
  const old = draw();
  await vi.advanceTimersByTimeAsync(0);
  inode++;
  const current = draw();
  await vi.advanceTimersByTimeAsync(0);
  const worker = workers[0] as Renderer;
  worker.answer(1);
  worker.answer(0);
  expect(await current).not.toBe(await old);
  expect(await draw()).toBe(await current);
  previews.close();
});

it("settles the queue on failure and ignores the old worker's exit after a retry", async () => {
  vi.useFakeTimers();
  vi.spyOn(console, "warn").mockImplementation(() => {});
  const previews = service();
  const draw = (lon: number) => previews.image(lon, 0, 16, "X");
  const results = Promise.allSettled([draw(0), draw(1), draw(2), draw(2)]);
  await vi.advanceTimersByTimeAsync(0);
  const first = workers[0] as Renderer;
  first.emit("error", new Error("could not load worker"));
  for (const result of await results)
    expect(result).toMatchObject({ status: "rejected", reason: expect.any(PreviewBusy) });
  expect(workers).toHaveLength(1);
  const retry = draw(2);
  await vi.advanceTimersByTimeAsync(0);
  first.emit("exit", 1);
  const second = workers[1] as Renderer;
  second.answer(0);
  expect(await retry).toEqual(Buffer.of(2));
  await vi.advanceTimersByTimeAsync(60_000);
  expect(second.terminate).toHaveBeenCalledOnce();
  expect(await draw(2)).toBe(await retry);
  expect(workers).toHaveLength(2);
});
