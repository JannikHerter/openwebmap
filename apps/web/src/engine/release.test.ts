import { afterEach, expect, test, vi } from "vitest";
import { readRelease } from "./release.ts";

afterEach(() => vi.unstubAllGlobals());

const current = new URL("https://example.org/data/current.json");
const pack = (file: string) => ({ file: `packs/${file}.pack`, id: file, len: 100, root: 60 });

/** A server with these files below /data/. */
const serve = (files: Record<string, unknown>) =>
  vi.stubGlobal("fetch", async (url: URL) => {
    const file = files[url.pathname.replace("/data/", "")];
    return file ? Response.json(file) : new Response("", { status: 404 });
  });

test("the release in service names the files, the newest of a stack first", async () => {
  const datasets = { graph: [pack("graph-2"), pack("graph-1")], transit: [pack("transit-1")] };
  serve({
    "current.json": { format: 1, manifest: "europe/20261228-120000.json" },
    "europe/20261228-120000.json": { format: 1, datasets },
  });
  const url = (file: string) => `https://example.org/data/packs/${file}.pack`;
  expect(await readRelease(current, ["graph"])).toEqual({
    datasets: [
      [
        "graph",
        [
          { url: url("graph-2"), len: 100, root: 60 },
          { url: url("graph-1"), len: 100, root: 60 },
        ],
      ],
    ],
  });
  await expect(readRelease(current, ["graph", "hierarchy.car"])).rejects.toThrow("hierarchy.car");
});

test("files of a format this app doesn't know aren't read", async () => {
  serve({ "current.json": { format: 2, manifest: "europe/20261228-120000.json" } });
  await expect(readRelease(current, ["graph"])).rejects.toThrow("format 2");
});
