import { afterEach, beforeEach, expect, test, vi } from "vitest";
import { EngineHost } from "./host.ts";
import { openedEngine } from "./open.ts";

const never = new AbortController().signal;
/** answers to `current.json`, one after the other */
let current: ((signal: AbortSignal) => Promise<Response>)[];
const release = async () => Response.json({ format: 1, manifest: "europe/1.json" });

beforeEach(() => {
  current = [];
  vi.stubGlobal("self", {
    name: "/data/current.json",
    location: { href: "https://example.org/a.js" },
  });
  vi.stubGlobal("fetch", async (url: URL, init: RequestInit) => {
    if (url.pathname.endsWith("current.json")) return current.shift()?.(init.signal as AbortSignal);
    if (url.pathname.endsWith(".wasm")) return new Response("module");
    return Response.json({ format: 1, datasets: { search: [{ file: "a", len: 9, root: 1 }] } });
  });
  vi.spyOn(WebAssembly, "compile").mockResolvedValue({} as WebAssembly.Module);
  vi.spyOn(EngineHost, "load").mockImplementation(
    async () => ({ dataset: vi.fn() }) as unknown as EngineHost,
  );
});
afterEach(() => {
  vi.unstubAllGlobals();
  vi.restoreAllMocks();
});

test("a question that is given up doesn't wait for the files, the others get the same engine", async () => {
  let arrive = (_: Response) => {};
  current.push(() => new Promise((resolve) => (arrive = resolve)));
  const withEngine = openedEngine("/search.wasm", ["search"], 1);
  const typed = new AbortController();
  const first = withEngine(typed.signal, async () => "first");
  const second = withEngine(never, async ({ host }) => host);
  typed.abort();
  await expect(first).rejects.toThrow(/abort/i);
  arrive(await release());
  const host = await second;
  expect(await withEngine(never, async ({ host }) => host)).toBe(host);
  expect(EngineHost.load).toHaveBeenCalledTimes(1);
});

test("a download that never ends is given up, and the next question opens the files anew", async () => {
  const limit = new AbortController();
  vi.spyOn(AbortSignal, "timeout").mockReturnValueOnce(limit.signal);
  current.push(
    (signal) =>
      new Promise((_, reject) => signal.addEventListener("abort", () => reject(signal.reason))),
    release,
  );
  const withEngine = openedEngine("/search.wasm", ["search"], 1);
  const stuck = withEngine(never, async () => "stuck");
  limit.abort(new Error("too slow"));
  await expect(stuck).rejects.toThrow("too slow");
  expect(await withEngine(never, async () => "here")).toBe("here");
});

test("after an error the next question gets a new engine, after one that was given up the same", async () => {
  current.push(release, release);
  const withEngine = openedEngine("/search.wasm", ["search"], 1);
  const engine = () => withEngine(never, async ({ host }) => host);
  const first = await engine();
  const typed = new AbortController();
  const given = withEngine(typed.signal, async () => {
    typed.abort();
    throw typed.signal.reason;
  });
  await expect(given).rejects.toThrow(/abort/i);
  expect(await engine()).toBe(first);
  await expect(withEngine(never, () => Promise.reject(new Error("damaged")))).rejects.toThrow();
  expect(await engine()).not.toBe(first);
});
