/** Run through scripts/dev/replay.sh. Only the feed is simulated. */
import assert from "node:assert/strict";
import { execFileSync } from "node:child_process";
import { randomUUID } from "node:crypto";
import { copyFileSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { tmpdir } from "node:os";
import { join, resolve } from "node:path";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { packSpeeds, sortSpeeds } from "../src/edge-speeds.ts";
import { LiveTrafficWriter } from "../src/live-traffic.ts";
import { Matcher } from "../src/matcher.ts";
import { createAutobahnSource } from "../src/sources/autobahn.ts";
import { ValhallaClient } from "../src/valhalla.ts";

const root = resolve(import.meta.dirname, "../../..");
const image = readFileSync(join(root, "infra/valhalla/Dockerfile"), "utf8").match(
  /^ARG BASE=(.+)$/m,
)?.[1];
assert(image);
const engine = process.env.CONTAINER_ENGINE ?? "docker";
const container = (...args: string[]) => execFileSync(engine, args, { encoding: "utf8" }).trim();
const build = `
  mkdir tiles
  valhalla_build_config --mjolnir-tile-dir /graph/tiles --mjolnir-tile-extract /graph/tiles.tar \
    --mjolnir-traffic-extract /graph/traffic.tar --mjolnir-concurrency 1 > config.json
  valhalla_build_tiles -c config.json -j 1 roads.osm.pbf
  valhalla_build_extract -c config.json -t
  exec valhalla_service config.json 1
`;

async function route(base: string, live: boolean, reverse = false) {
  const locations = [
    { lon: 7.012, lat: 50.01 },
    { lon: 7.038, lat: 50.01 },
  ];
  const speed_types = ["freeflow", "constrained"];
  if (live) speed_types.push("current");
  const response = await fetch(`${base}/route`, {
    method: "POST",
    headers: { "content-type": "application/json" },
    body: JSON.stringify({
      locations: reverse ? locations.reverse() : locations,
      date_time: { type: 0 },
      costing: "auto",
      costing_options: { auto: { speed_types } },
    }),
  });
  const result = (await response.json()) as { trip: { legs: [{ shape: string }] } };
  assert(response.ok, JSON.stringify(result));
  return result.trip.legs[0].shape;
}

async function replay(base: string, dir: string) {
  const matcher = new Matcher(new ValhallaClient(base), join(dir, "cache.sqlite"));
  const writer = new LiveTrafficWriter(join(dir, "traffic.tar"));
  const source = createAutobahnSource(false);
  const event = {
    identifier: "bridge",
    display_type: "CLOSURE",
    description: ["24.11.26 von 09:00 bis 10:00 Uhr"],
    geometry: {
      type: "LineString",
      coordinates: [
        [7.0201, 50.01],
        [7.025, 50.01],
        [7.0299, 50.01],
      ],
    },
  };
  const realFetch = globalThis.fetch;
  globalThis.fetch = async (input, init) => {
    const url = new URL(String(input));
    if (url.origin === base) return realFetch(input, init);
    assert.equal(url.host, "verkehr.autobahn.de");
    if (url.pathname.endsWith("/")) return Response.json({ roads: ["A1"] });
    return Response.json({ items: url.pathname.endsWith("/closure") ? [event] : [] });
  };
  try {
    writer.init();
    assert.ifError(writer.status.error);
    const normal = await route(base, false);
    const reverse = await route(base, false, true);
    for (const shape of [normal, reverse]) {
      const road = decodePolyline(shape, 6);
      assert(road.length >= 2 && road.every(([, lat]) => Math.abs(lat - 50.01) < 0.00001));
    }
    for (const [time, closed] of [
      ["07:57", false],
      ["08:00", true],
      ["09:00", false],
    ] as const) {
      const now = () => Date.parse(`2026-11-24T${time}:00Z`);
      const snapshot = await source.poll({ now, matcher, log: console.warn, userAgent: "test" });
      assert.equal(snapshot.events[0]?.blocking, closed);
      assert.equal(snapshot.events[0]?.closedRoads?.length, 1);
      assert.equal(snapshot.edgeSpeeds.size, closed ? 1 : 0);
      writer.apply(sortSpeeds(packSpeeds(snapshot.edgeSpeeds)));
      assert.equal(writer.status.closedEdges, closed ? 1 : 0);
      assert.equal(await route(base, false), normal);
      assert.equal(await route(base, true, true), reverse);
      const east = await route(base, true);
      if (closed)
        assert(decodePolyline(east, 6).some(([, lat]) => Math.abs(lat - 50.015) < 0.00001));
      else assert.equal(east, normal);
      console.log(`${time} UTC  east via ${closed ? "Bypass" : "Bridge"}, west via Bridge`);
    }
  } finally {
    globalThis.fetch = realFetch;
    writer.close();
    matcher.close();
  }
}

// Never take a graph, archive or router URL from the caller.
const dir = mkdtempSync(join(tmpdir(), "owm-closure-"));
// Name it before launch so even an interrupted CLI needn't return the container id.
const name = `owm-closure-${randomUUID()}`;
function cleanup() {
  try {
    container("rm", "-f", ...(engine === "podman" ? ["--ignore", "--time", "0"] : []), name);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
}
// A signal skips finally. Use synchronous cleanup for Ctrl-C and the queue's timeout.
process.once("SIGINT", () => process.exit(130));
process.once("SIGTERM", () => process.exit(143));
process.once("exit", cleanup);
let started = false;
try {
  copyFileSync(
    join(import.meta.dirname, "../test/fixtures/detour.osm.pbf"),
    join(dir, "roads.osm.pbf"),
  );
  container(
    "run",
    "-d",
    "--name",
    name,
    "--pull=never",
    "--user",
    engine === "podman" ? "0:0" : `${process.getuid?.() ?? 0}:${process.getgid?.() ?? 0}`,
    "-p",
    "127.0.0.1::8002",
    "-v",
    `${dir}:/graph:Z`,
    "-w",
    "/graph",
    "--entrypoint",
    "sh",
    image,
    "-ec",
    build,
  );
  started = true;
  const base = `http://${container("port", name, "8002/tcp")}`;
  execFileSync(
    join(root, "scripts/dev/wait-http.sh"),
    [`${base}/status`, "--timeout", "60", "--interval", "1"],
    { stdio: "inherit" },
  );
  await replay(base, dir);
} catch (error) {
  if (started) console.error(container("logs", name));
  throw error;
} finally {
  process.off("exit", cleanup);
  cleanup();
}
