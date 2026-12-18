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

it("generates served GTFS stops, compares concurrent answers and catches a PONG fallback", async () => {
  const dir = mkdtempSync(resolve(tmpdir(), "owm-motis-"));
  const feed = resolve(dir, "pad");
  let serial = 0;
  let fallback = false;
  let disconnected = false;
  let changed = false;
  const server = createServer((request, response) => {
    if (disconnected) {
      request.socket.destroy();
      return;
    }
    const url = new URL(request.url ?? "", "http://localhost");
    const pong = url.searchParams.get("algorithm") === "PONG";
    response.end(
      JSON.stringify({
        debugOutput: { algorithm: pong && !fallback ? 1 : 0, time: serial++ },
        itineraries: [{ duration: changed ? 12 : 11, query: url.search }],
      }),
    );
  });
  try {
    await expect(run("pad", feed, "--stops", "99")).rejects.toThrow("multiple of 100");
    await run("pad", feed, "--stops", "200");
    const rows = (name: string) => readFileSync(resolve(feed, name), "utf8").trim().split("\n");
    const stops = rows("stops.txt")
      .slice(1)
      .map((s) => s.split(",")[0]);
    expect(stops).toHaveLength(200);
    expect(
      rows("stop_times.txt")
        .slice(1)
        .map((s) => s.split(",")[3]),
    ).toEqual(stops);
    await expect(run("pad", feed, "--stops", "100")).rejects.toThrow("already exists");
    writeFileSync(
      resolve(dir, "timetable_metrics.json"),
      JSON.stringify([{ firstDay: "2026-12-16", lastDay: "2027-02-13" }]),
    );
    await new Promise<void>((ready) => server.listen(0, "127.0.0.1", ready));
    const api = `http://127.0.0.1:${(server.address() as AddressInfo).port}/api`;
    const load = async (profile: string, name: string, ...args: string[]) => {
      const file = resolve(dir, name);
      await run("load", "--profile", profile, ...args, api, file, dir, `lu=${feed}`);
      return JSON.parse(readFileSync(file, "utf8")) as [string, string][];
    };
    const mixed = await load("mixed", "base");
    expect(mixed).toHaveLength(56);
    const trace = resolve(dir, "details.json");
    expect(await load("mixed", "repeat", "--details", trace)).toEqual(mixed);
    const details = JSON.parse(readFileSync(trace, "utf8"));
    expect(details).toHaveLength(56);
    expect(details[1]).toMatchObject({
      key: mixed[1]?.[0],
      request: expect.stringMatching(/^\/api\/v6\/plan\?/),
      ms: expect.any(Number),
      itineraries: [expect.stringMatching(/^[0-9a-f]{64}$/)],
      debugOutput: { algorithm: 0, time: expect.any(Number) },
    });
    await expect(load("mixed", "overlap", "--details", resolve(dir, "overlap"))).rejects.toThrow(
      "separate --details file",
    );
    await expect(load("mixed", "exists", "--details", trace)).rejects.toThrow(
      "separate --details file",
    );
    expect(await load("direct", "direct")).toEqual(
      mixed.filter(([key]) => key.startsWith("all-") || key.endsWith("-0")),
    );
    const pong = await load("pong", "pong");
    expect(pong).toHaveLength(32);
    expect(pong.slice(0, 8)).toEqual(
      mixed.filter(([key]) => key.startsWith("plan-PONG-") && key.endsWith("-0")),
    );
    changed = true;
    expect(await load("pong", "changed")).not.toEqual(pong);
    fallback = true;
    await expect(load("pong", "fallback")).rejects.toThrow("expected PONG");
    disconnected = true;
    await expect(load("direct", "dropped")).rejects.toMatchObject({
      stderr: expect.stringContaining("no response from MOTIS"),
    });
  } finally {
    server.close();
    rmSync(dir, { recursive: true, force: true });
  }
});
