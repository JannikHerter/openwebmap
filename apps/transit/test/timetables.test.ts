import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { RateLimiter } from "@openwebmap/shared/limits";
import { afterEach, beforeEach, describe, expect, it } from "vitest";
import { type AppDeps, createApp } from "../src/server.ts";
import { FakeMotis, FakeValhalla } from "./fakes.ts";

const zip = Buffer.from("PK, a timetable");
const DAY = 86_400_000;
let dir: string;

const entry = (id: string, extra = {}) => ({
  id,
  made: "x",
  sha256: `sum-of-${id}`,
  bytes: zip.length,
  publisher: "ZET",
  source: "https://zet.example/latest",
  sourcePage: "https://zet.example/",
  licence: "Otvorena dozvola",
  licenceUrl: "https://data.gov.hr/otvorena-dozvola",
  licenceReadAt: "https://zet.example/",
  changes: "none",
  fileOf: "2026-12-21",
  confirmed: new Date().toISOString(),
  ...extra,
});
const list = (...files: object[]) => writeFileSync(join(dir, "files.json"), JSON.stringify(files));
const app = (burst = 100, served: AppDeps["served"] = { publishers: dir }) =>
  createApp({
    motis: new FakeMotis([], () => ({ direct: [], itineraries: [] })).asMotis(),
    valhalla: new FakeValhalla([]),
    maxPrePostS: 1800,
    maxDirectS: 7200,
    fileLimit: new RateLimiter(burst, 0.0001, true),
    served,
  });
const get = (name: string, init?: RequestInit, a = app()) =>
  a.request(`/api/v1/timetables/${name}`, init);

beforeEach(() => {
  dir = mkdtempSync(join(tmpdir(), "owm-served-"));
  for (const f of ["a.sum-of-a.zip", "unlisted.zip"]) writeFileSync(join(dir, f), zip);
});
afterEach(() => rmSync(dir, { recursive: true, force: true }));

describe("the timetable files our server passes on", () => {
  it("gives a listed file with its source and licence beside it", async () => {
    list(entry("a"));
    const res = await get("a.zip");
    expect(res.status).toBe(200);
    expect(Buffer.from(await res.arrayBuffer())).toEqual(zip);
    expect(res.headers.get("content-type")).toBe("application/zip");
    expect(res.headers.get("last-modified")).toBe("Mon, 21 Dec 2026 00:00:00 GMT");
    expect(res.headers.get("x-confirmed")).toMatch(/^20\d\d-/);
    expect(res.headers.get("x-source")).toMatch(/^https:/);
    expect(res.headers.get("link")).toBe(
      '<https://data.gov.hr/otvorena-dozvola>; rel="license", <a.json>; rel="describedby"',
    );
    const about = await (await get("a.json")).json();
    expect(about).toMatchObject({
      publisher: "ZET",
      source: "https://zet.example/latest",
      licence: "Otvorena dozvola",
      changes: "none",
      fileOf: "2026-12-21",
    });
    const etag = res.headers.get("etag") ?? "";
    expect((await get("a.zip", { headers: { "if-none-match": etag } })).status).toBe(304);
    const head = await get("a.zip", { method: "HEAD" });
    expect([head.status, head.headers.get("content-length")]).toEqual([200, `${zip.length}`]);
  });

  it("says what somebody should look at in a file, in a header of plain letters", async () => {
    list(entry("a", { notes: ["Gară nouă: 5 %"] }));
    const notes = (await get("a.zip")).headers.get("x-notes") ?? "";
    expect(notes).toMatch(/^[!-~]+$/);
    expect(JSON.parse(decodeURIComponent(notes))).toEqual(["Gară nouă: 5 %"]);
    list(entry("a"));
    expect((await get("a.zip")).headers.has("x-notes")).toBe(false);
  });

  it("gives nothing else, and no list of the folder", async () => {
    list(entry("a"));
    for (const name of [
      "",
      "files.json",
      "unlisted.zip",
      "a.sum-of-a.zip",
      "unlisted.json",
      "a",
      "a.zip/",
      "..%2Fa.zip",
      "%2e%2e%2fstate.json",
      "a.zip%00",
    ])
      expect((await get(name)).status, name).toBe(404);
    expect((await get("a.zip", { method: "POST" })).status).toBe(404);
  });

  it("stops giving a file out that its publisher hasn't confirmed for three days", async () => {
    const ago = (days: number) => new Date(Date.now() - days * DAY).toISOString();
    list(entry("a", { confirmed: ago(2.9) }));
    expect((await get("a.zip")).status).toBe(200);
    list(entry("a", { confirmed: ago(3.1) }));
    expect((await get("a.zip")).status).toBe(404);
    expect((await get("a.json")).status).toBe(404);
    list(entry("a", { confirmed: "?" }));
    expect((await get("a.zip")).status).toBe(404);
  });

  it("gives the import's own files as text, however old the timetable in use is", async () => {
    const a = app(100, { transferTimes: dir });
    writeFileSync(join(dir, "fr-x-transfers.sum-of-fr-x-transfers.txt"), "from_stop_id\n");
    list(entry("fr-x-transfers", { bytes: 13, confirmed: "2026-01-01T00:00:00Z" }), entry("a"));
    const res = await get("fr-x-transfers.txt", {}, a);
    expect([res.status, res.headers.get("content-type")]).toEqual([
      200,
      "text/plain; charset=utf-8",
    ]);
    expect(await res.text()).toBe("from_stop_id\n");
    expect((await get("fr-x-transfers.json", {}, a)).status).toBe(200);
    expect((await get("fr-x-transfers.zip", {}, a)).status).toBe(404);
    // the folder can be an upload: nothing in it is a publisher's file, and no path leads out
    for (const name of ["a.zip", "a.json", "a.txt"])
      expect((await get(name, {}, a)).status, name).toBe(404);
    writeFileSync(join(dir, "secret.txt"), "x");
    list(entry("fr-x-transfers", { sha256: "x/../secret" }));
    expect((await get("fr-x-transfers.txt", {}, a)).status).toBe(404);
  });

  it("answers while the files are being replaced, and without any", async () => {
    list(entry("a", { sha256: "new" }));
    expect((await get("a.zip")).status).toBe(503);
    const long = `${JSON.stringify([entry("a")])}${" ".repeat(1_000_000)}`;
    for (const broken of ["[{", "{}", "null", "[null]", long]) {
      writeFileSync(join(dir, "files.json"), broken);
      expect((await get("a.zip")).status, broken.slice(0, 9)).toBe(404);
    }
    expect((await get("a.zip", {}, app(100, { publishers: join(dir, "none") }))).status).toBe(404);
  });

  it("limits the downloads of one client", async () => {
    list(entry("a"));
    const a = app(1);
    const from = (ip: string) => get("a.zip", { headers: { "x-client-ip": ip } }, a);
    expect((await from("1.1.1.1")).status).toBe(200);
    expect((await from("1.1.1.1")).status).toBe(429);
    expect((await from("2.2.2.2")).status).toBe(200);
  });
});
