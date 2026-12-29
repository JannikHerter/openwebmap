import { mkdtempSync, readdirSync, rmSync } from "node:fs";
import { createServer, type Server } from "node:http";
import type { Http2ServerRequest } from "node:http2";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { Readable } from "node:stream";
import { gunzipSync, gzipSync } from "node:zlib";
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { Recording, StaleRecording } from "./recording.ts";

let root = "";
beforeEach(() => {
  root = mkdtempSync(join(tmpdir(), "owm-recording-"));
});
afterEach(() => {
  for (const server of servers.splice(0)) server.close();
  rmSync(root, { recursive: true });
  vi.useRealTimers();
});

const request = (url: string, method = "GET", headers = {}) =>
  Object.assign(Readable.from([]), { method, url, headers }) as unknown as Http2ServerRequest;
const servers: Server[] = [];
let address = "";
/** An upstream that counts, so that no two of its answers are the same. */
async function upstream(options: { status?: number; etag?: () => string } = {}) {
  let asked = 0;
  const server = createServer((req, res) => {
    asked++;
    const packed = req.headers["accept-encoding"]?.includes("gzip");
    res.writeHead(options.status ?? 200, {
      ...(options.etag ? { etag: options.etag() } : {}),
      ...(packed ? { "content-encoding": "gzip" } : {}),
    });
    res.end(packed ? gzipSync(`answer ${asked}`) : `answer ${asked}`);
  });
  servers.push(server);
  await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
  address = `http://127.0.0.1:${(server.address() as AddressInfo).port}`;
  return () => asked;
}
const open = (renew = false) => Recording.open(root, address, renew);

describe("Recording", () => {
  it("asks once, and answers a later run the same", async () => {
    const asked = await upstream();
    const first = await open().answer(request("/api/a"));
    const again = await open().answer(request("/api/a"));
    expect(again.body.toString()).toBe(first.body.toString());
    expect(asked()).toBe(1);
  });

  it("keeps an answer as compressed as it came", async () => {
    await upstream();
    const packed = request("/api/a", "GET", { "accept-encoding": "gzip" });
    const answer = await open().answer(packed);
    expect(answer.headers["content-encoding"]).toBe("gzip");
    expect(gunzipSync(answer.body).toString()).toBe("answer 1");
    // a browser that can't unpack it gets another one
    expect((await open().answer(request("/api/a"))).body.toString()).toBe("answer 2");
  });

  it("begins again after a day, and says that kept results no longer hold", async () => {
    vi.useFakeTimers({ toFake: ["Date"] });
    await upstream();
    const old = open();
    await old.answer(request("/api/a"));
    expect(open().holds(old.used)).toBe(true);
    vi.advanceTimersByTime(25 * 3600_000);
    const next = open();
    expect(next.id).not.toBe(old.id);
    expect(next.holds(old.used)).toBe(false);
  });

  it("keeps no failure", async () => {
    const failing = { status: 503 };
    await upstream(failing);
    const recording = open();
    await expect(recording.answer(request("/api/a"))).rejects.toThrow("503");
    failing.status = 200;
    expect((await recording.answer(request("/api/a"))).status).toBe(200);
  });

  it("notices when the map data changes under it", async () => {
    let version = 1;
    await upstream({ etag: () => `v${version}` });
    const recording = open();
    await recording.answer(request("/tiles/basemap.pmtiles?r=0-9"));
    recording.check();
    version = 2;
    await recording.answer(request("/tiles/basemap.pmtiles?r=10-19"));
    expect(() => recording.check()).toThrow(StaleRecording);
  });

  it("never passes a review or a map note on", async () => {
    const asked = await upstream();
    const answer = await open().answer(request("/api/places/v1/reviews", "POST"));
    expect(answer.status).toBe(404);
    expect(asked()).toBe(0);
  });

  it("leaves no half-written files", async () => {
    await upstream();
    await open().answer(request("/api/a"));
    const files = readdirSync(root, { recursive: true }) as string[];
    expect(files.filter((f) => f.endsWith(`.${process.pid}`))).toEqual([]);
  });
});
