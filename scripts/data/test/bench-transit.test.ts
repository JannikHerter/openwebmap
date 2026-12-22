import { execFile } from "node:child_process";
import { mkdtempSync, readFileSync, rmSync, writeFileSync } from "node:fs";
import { createServer } from "node:http";
import type { AddressInfo } from "node:net";
import { tmpdir } from "node:os";
import { resolve } from "node:path";
import { promisify } from "node:util";
import { expect, it } from "vitest";

const script = resolve(import.meta.dirname, "../bench-transit.py");
const run = (...args: string[]) => promisify(execFile)("python3", ["-I", script, ...args]);

it("compares the same serial and concurrent transit requests and catches PONG fallback", async () => {
  const dir = mkdtempSync(resolve(tmpdir(), "owm-motis-"));
  const feed = `lu=${dir}`;
  let serial = 0;
  let fallback = false;
  const server = createServer((request, response) => {
    const url = new URL(request.url ?? "", "http://localhost");
    if (url.pathname === "/api/v1/one-to-all") {
      response.end(
        JSON.stringify([{ duration: 10, place: { stopId: url.searchParams.get("one") } }]),
      );
      return;
    }
    const pong = url.searchParams.get("algorithm") === "PONG";
    response.end(
      JSON.stringify({
        debugOutput: { algorithm: pong && !fallback ? 1 : 0, time: serial++ },
        itineraries: [{ query: url.search, legs: [] }],
      }),
    );
  });
  try {
    const stops = Array.from({ length: 16 }, (_, i) => `S${i}`);
    writeFileSync(resolve(dir, "stops.txt"), ["stop_id", ...stops].join("\n"));
    writeFileSync(
      resolve(dir, "timetable_metrics.json"),
      JSON.stringify([{ firstDay: "2026-12-16", lastDay: "2027-02-13" }]),
    );
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const load = async (profile: string, name: string, ...args: string[]) => {
      const file = resolve(dir, name);
      await run("load", "--profile", profile, ...args, api, file, dir, feed);
      return JSON.parse(readFileSync(file, "utf8")) as [string, string][];
    };
    const mixed = await load("mixed", "base", "--clients", "1");
    const trace = resolve(dir, "details.json");
    expect(await load("mixed", "repeat", "--details", trace)).toEqual(mixed);
    const details = JSON.parse(readFileSync(trace, "utf8"));
    const corpus = resolve(dir, "serial");
    await run("direct", "--per-feed", "8", "--raptor", api, corpus, dir, feed);
    for (const { key, request } of details) {
      const saved = JSON.parse(readFileSync(resolve(corpus, `${key}.json`), "utf8"));
      const url = new URL(request, api);
      if (key.startsWith("all-")) expect(saved[0].place.stopId).toBe(url.searchParams.get("one"));
      else expect(saved.itineraries[0].query).toBe(url.search);
    }
    expect(details[3].request).toContain("via=");
    expect(details[3].debugOutput.algorithm).toBe(0);
    fallback = true;
    await expect(load("pong", "fallback")).rejects.toThrow("expected PONG");
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
