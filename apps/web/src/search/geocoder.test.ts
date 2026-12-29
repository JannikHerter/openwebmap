// @vitest-environment page
import { afterEach, beforeEach, expect, test, vi } from "vitest";

const device = vi.hoisted(() => ({
  asked: [] as string[],
  answer: async (_signal: AbortSignal) => new Response(""),
}));
vi.mock("../engine/deviceSearch.ts", () => ({
  DeviceSearch: class {
    constructor(manifest: string) {
      device.asked.push(manifest);
    }
    ask(request: string, signal: AbortSignal) {
      device.asked.push(request);
      return device.answer(signal);
    }
  },
}));

const server = vi.fn(async (_url: string) => new Response("server"));
const never = new AbortController().signal;
let geocode: typeof import("./geocoder.ts").geocode;
let prepareSearch: typeof import("./geocoder.ts").prepareSearch;
const text = async (request: string, signal = never) =>
  (await geocode(`/api/search${request}`, signal)).text();

beforeEach(async () => {
  vi.resetModules(); // (it remembers a failure)
  ({ geocode, prepareSearch } = await import("./geocoder.ts"));
  vi.stubGlobal("fetch", server);
  server.mockClear();
  device.asked.length = 0;
  device.answer = async () => new Response("device");
  localStorage.clear();
});
afterEach(() => {
  vi.useRealTimers();
  vi.restoreAllMocks();
});

test("the server searches unless this browser has the files", async () => {
  await prepareSearch();
  expect(await text("/api?q=bonn")).toBe("server");
  expect(server.mock.calls[0]?.[0]).toBe("/api/search/api?q=bonn");
  expect(device.asked).toEqual([]);
});

test("with the files the device searches, and the server what they can't answer", async () => {
  localStorage.setItem("owm:searchFiles", '"/data/current.json"');
  expect(await text("/api?q=bonn")).toBe("device");
  expect(await text("/reverse?lon=7&lat=50")).toBe("device");
  expect(server).not.toHaveBeenCalled();
  expect(await text("/brand?q=ikea")).toBe("server");
  expect(device.asked).toEqual(["/data/current.json", "/api?q=bonn", "/reverse?lon=7&lat=50"]);

  // a tag the files have no list of
  device.answer = async () => new Response("", { status: 400 });
  expect(await text("/reverse?lon=7&lat=50&osm_tag=rare")).toBe("server");
  // nobody waits for this one any more: no request to the server either
  server.mockClear();
  const typed = new AbortController();
  device.answer = async () => {
    typed.abort();
    throw typed.signal.reason;
  };
  await expect(geocode("/api/search/api?q=bon", typed.signal)).rejects.toThrow(/abort/i);
  expect(server).not.toHaveBeenCalled();
});

test("after a failure the server answers, for a minute without asking the device first", async () => {
  vi.useFakeTimers({ toFake: ["Date"] });
  localStorage.setItem("owm:searchFiles", '"/data/current.json"');
  device.answer = () => Promise.reject(new Error("HTTP 404"));
  expect(await text("/api?q=bonn")).toBe("server");
  device.asked.length = 0;
  device.answer = async () => new Response("device");
  expect(await text("/api?q=bonn")).toBe("server");
  expect(device.asked).toEqual([]);
  vi.advanceTimersByTime(60_000);
  expect(await text("/api?q=bonn")).toBe("device");
});

test("a device that doesn't answer leaves the server its time", async () => {
  localStorage.setItem("owm:searchFiles", '"/data/current.json"');
  const limit = new AbortController();
  const timeout = vi.spyOn(AbortSignal, "timeout").mockReturnValue(limit.signal);
  device.answer = (signal) =>
    new Promise((_, reject) => {
      signal.addEventListener("abort", () => reject(signal.reason));
      limit.abort(new DOMException("", "TimeoutError"));
    });
  expect(await text("/api?q=bonn")).toBe("server");
  expect(timeout.mock.calls).toEqual([[8_000]]);
});
