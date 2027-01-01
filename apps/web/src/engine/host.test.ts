import { afterEach, expect, test, vi } from "vitest";
import { EngineHost } from "./host.ts";

afterEach(() => vi.restoreAllMocks());

/**
 * An engine whose question is a list of blocks of ten bytes ("3 4"). It wants those that aren't there,
 * and answers with all of their bytes.
 */
function fakeEngine() {
  const memory = new WebAssembly.Memory({ initial: 1 });
  let top = 8;
  const bytes = (at: number, length: number) => new Uint8Array(memory.buffer, at, length);
  const alloc = (length: number) => {
    const at = top;
    top += length + 8 - (length % 8);
    return at;
  };
  const put = (data: Uint8Array, out: number) => {
    const at = alloc(data.length);
    bytes(at, data.length).set(data);
    new Uint32Array(memory.buffer, out, 2).set([at, data.length]);
  };
  const blocks = new Map<number, Uint8Array>();
  const jobs = new Map<number, number[]>();
  const steps: number[] = [];
  let last = 0;
  let missing: number[] = [];
  const exports = {
    memory,
    owm_alloc: alloc,
    owm_dealloc: () => {},
    owm_engine: () => 1,
    owm_open: () => 0,
    owm_dataset: () => {},
    owm_start: (_e: number, _k: number, _l: number, at: number, length: number) => {
      const text = new TextDecoder().decode(bytes(at, length));
      jobs.set(++last, text.split(" ").map(Number));
      return last;
    },
    owm_step: (_e: number, job: number) => {
      steps.push(job);
      missing = (jobs.get(job) ?? []).filter((block) => !blocks.has(block));
      return missing.length ? 0 : 1;
    },
    owm_wants: (_e: number, out: number) => {
      const ranges = new DataView(new ArrayBuffer(16 * missing.length));
      missing.forEach((block, i) => {
        ranges.setUint32(i * 16 + 4, 10, true);
        ranges.setBigUint64(i * 16 + 8, BigInt(block * 10), true);
      });
      put(new Uint8Array(ranges.buffer), out);
    },
    owm_provide: (_e: number, _p: number, offset: bigint, at: number, length: number) => {
      for (let i = 0; i < length; i += 10)
        blocks.set((Number(offset) + i) / 10, bytes(at + i, 10).slice());
    },
    owm_output: (_e: number, job: number, out: number) =>
      put(Uint8Array.from((jobs.get(job) ?? []).map((block) => blocks.get(block)?.[0] ?? 0)), out),
    owm_close: (_e: number, job: number) => jobs.delete(job),
  };
  return { exports, jobs, steps };
}

/** A host with the file "f", and what it asks the network for. */
async function open() {
  const engine = fakeEngine();
  vi.spyOn(WebAssembly, "instantiate").mockResolvedValue({
    exports: engine.exports,
  } as unknown as Awaited<ReturnType<typeof WebAssembly.instantiate>> & WebAssembly.Instance);
  const loads = new Map<number, { arrive: (length?: number) => void; fail: () => void }>();
  const asked: number[] = [];
  const host = await EngineHost.load({} as WebAssembly.Module, (_url, offset, length) => {
    const block = offset / 10;
    asked.push(block);
    return new Promise((resolve, reject) =>
      loads.set(block, {
        arrive: (got = length) => resolve(new Uint8Array(got).fill(block)),
        fail: () => reject(new Error("no connection")),
      }),
    );
  });
  host.dataset("search", [{ url: "f", len: 1000, root: 900 }]);
  const ask = async (blocks: string, signal?: AbortSignal) => {
    const { answer, cost } = await host.ask("search", new TextEncoder().encode(blocks), signal);
    return { answer: [...answer], requests: cost.requests };
  };
  const wanted = (...blocks: number[]) => vi.waitFor(() => expect(asked).toEqual(blocks));
  return { ...engine, loads, ask, wanted };
}

test("a block that two questions want is loaded once, also when the first one is given up", async () => {
  const { ask, loads, wanted, jobs } = await open();
  const typed = new AbortController();
  const first = ask("1 2", typed.signal);
  await wanted(1, 2);
  const second = ask("2 3");
  await wanted(1, 2, 3);
  typed.abort();
  await expect(first).rejects.toThrow(/abort/i);
  for (const block of [3, 2]) loads.get(block)?.arrive();
  expect(await second).toEqual({ answer: [2, 3], requests: 1 });
  // what the first one was loading is there for the next
  loads.get(1)?.arrive();
  expect(await ask("1")).toEqual({ answer: [1], requests: 0 });
  expect(jobs.size).toBe(0);
});

test("a block that doesn't come fails who waits for it, and is asked for again", async () => {
  const { ask, loads, wanted, jobs } = await open();
  const waits = [ask("1"), ask("1 2"), ask("3")];
  const ends = Promise.allSettled(waits);
  await wanted(1, 2, 3);
  loads.get(1)?.fail();
  loads.get(2)?.arrive();
  loads.get(3)?.arrive();
  expect((await ends).map((end) => end.status)).toEqual(["rejected", "rejected", "fulfilled"]);
  const again = ask("1 2");
  await wanted(1, 2, 3, 1);
  loads.get(1)?.arrive(7); // cut off
  await expect(again).rejects.toThrow("7 instead of 10 bytes");
  expect(jobs.size).toBe(0);
});

test("a question that is given up before its turn doesn't compute", async () => {
  const { ask, steps, jobs } = await open();
  const typed = new AbortController();
  const answer = ask("1", typed.signal);
  typed.abort();
  await expect(answer).rejects.toThrow(/abort/i);
  expect(steps).toEqual([]);
  expect(jobs.size).toBe(0);
});
