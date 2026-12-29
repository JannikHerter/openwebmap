// @vitest-environment page
import { beforeEach, expect, test, vi } from "vitest";
import { geocode, prepareSearch } from "./geocoder.ts";

const device = vi.hoisted(() => ({ asked: [] as string[], answer: async () => new Response("") }));
vi.mock("../engine/deviceSearch.ts", () => ({
  DeviceSearch: class {
    constructor(manifest: string) {
      device.asked.push(manifest);
    }
    ask(request: string) {
      device.asked.push(request);
      return device.answer();
    }
  },
}));

const server = vi.fn(async (_url: string) => new Response("server"));
const never = new AbortController().signal;
const text = async (request: string, signal = never) =>
  (await geocode(`/api/search${request}`, signal)).text();

beforeEach(() => {
  vi.stubGlobal("fetch", server);
  server.mockClear();
  device.asked.length = 0;
  device.answer = async () => new Response("device");
  localStorage.clear();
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

  device.answer = () => Promise.reject(new Error("HTTP 404"));
  expect(await text("/api?q=bonn")).toBe("server");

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
