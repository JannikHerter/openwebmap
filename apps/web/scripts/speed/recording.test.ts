import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import type { Http2ServerRequest } from "node:http2";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Recording, StaleRecording } from "./recording.ts";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-recording-"));
});
afterEach(() => {
  rmSync(root, { recursive: true });
  vi.unstubAllGlobals();
  vi.useRealTimers();
});

const request = (url: string, method = "GET") =>
  Object.assign(Readable.from([]), { method, url, headers: {} }) as unknown as Http2ServerRequest;
/** An upstream that counts, so that no two of its answers are the same. */
function upstream(options: { status?: number; etag?: () => string } = {}) {
  let asked = 0;
  vi.stubGlobal("fetch", async () => {
    asked++;
    return new Response(`answer ${asked}`, {
      status: options.status ?? 200,
      headers: options.etag ? { etag: options.etag() } : {},
    });
  });
  return () => asked;
}
const open = (renew = false) => Recording.open(root, "http://upstream", renew);

describe("Recording", () => {
  it("asks once, and answers a later run the same", async () => {
    const asked = upstream();
    const first = await open().answer(request("/api/a"));
    const again = await open().answer(request("/api/a"));
    expect(again.body.toString()).toBe(first.body.toString());
    expect(asked()).toBe(1);
  });

  it("begins again after a day, and says that kept results no longer hold", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    upstream();
    const old = open();
    await old.answer(request("/api/a"));
    expect(open().holds(old.used)).toBe(true);
    vi.advanceTimersByTime(25 * 3600_000);
    const next = open();
    expect(next.id).not.toBe(old.id);
    expect(next.holds(old.used)).toBe(false);
  });

  it("keeps no failure", async () => {
    upstream({ status: 503 });
    const recording = open();
    await expect(recording.answer(request("/api/a"))).rejects.toThrow("503");
    upstream();
    expect((await recording.answer(request("/api/a"))).status).toBe(200);
  });

  it("notices when the map data changes under it", async () => {
    let version = 1;
    upstream({ etag: () => `v${version}` });
    const recording = open();
    await recording.answer(request("/tiles/basemap.pmtiles?r=0-9"));
    recording.check();
    version = 2;
    await recording.answer(request("/tiles/basemap.pmtiles?r=10-19"));
    expect(() => recording.check()).toThrow(StaleRecording);
  });

  it("never passes a review or a map note on", async () => {
    const asked = upstream();
    const answer = await open().answer(request("/api/places/v1/reviews", "POST"));
    expect(answer.status).toBe(404);
    expect(asked()).toBe(0);
  });

  it("leaves no half-written files", async () => {
    upstream();
    await open().answer(request("/api/a"));
    const files = readdirSync(root, { recursive: true }) as string[];
    expect(files.filter((f) => f.endsWith(`.${process.pid}`))).toEqual([]);
  });
});
