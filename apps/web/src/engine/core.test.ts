import { afterEach, expect, test, vi } from "vitest";
import { loadCore, loadedCore } from "./core.ts";

afterEach(() => vi.restoreAllMocks());

test("no memory left: an error and a fresh start, and nothing is written", async () => {
  const memory = new WebAssembly.Memory({ initial: 1 });
  const owm_call = vi.fn();
  const instance = { exports: { memory, owm_alloc: () => 0, owm_dealloc: vi.fn(), owm_call } };
  const compiled = vi
    .spyOn(WebAssembly, "instantiate")
    .mockResolvedValue({ instance } as unknown as WebAssembly.Instance);
  const core = await loadCore();
  expect(loadedCore()).toBe(core);
  expect(() => core.call("hours", new Uint8Array([1, 2, 3]))).toThrow("memory");
  expect(owm_call).not.toHaveBeenCalled();
  expect(new Uint8Array(memory.buffer).every((byte) => byte === 0)).toBe(true);
  // the next one asks a new module
  expect(loadedCore()).toBeUndefined();
  await loadCore();
  expect(compiled).toHaveBeenCalledTimes(2);
});

test("a download that never ends is given up, and the next call tries again", async () => {
  vi.resetModules();
  const { loadCore } = await import("./core.ts");
  const limit = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(limit.signal);
  const real = globalThis.fetch;
  const fetched = vi.spyOn(globalThis, "fetch").mockImplementationOnce(
    (_url, init) =>
      new Promise((_, reject) => {
        init?.signal?.addEventListener("abort", () => reject(init.signal?.reason));
      }),
  );
  const waiting = [loadCore(), loadCore()];
  limit.abort(new DOMException("too slow", "TimeoutError"));
  for (const core of waiting) await expect(core).rejects.toThrow("too slow");
  expect(fetched).toHaveBeenCalledTimes(1);
  fetched.mockImplementation(real);
  await expect(loadCore()).resolves.toBeDefined();
});
