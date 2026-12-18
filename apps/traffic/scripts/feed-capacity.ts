/**
 * Replay three synthetic NDW travel-time polls through the real parser, match cache,
 * snapshot and map responses. --writer also updates a private traffic archive.
 * No network, live match database or live traffic archive.
 * Run from the repository root with Node 24. Pass --expose-gc to measure retained
 * memory after forced collection. Omit it to test normal garbage collection. See
 * docs/research/2026-12-feed-capacity.md for a comparison against another revision.
 */
import { strict as assert } from "node:assert";
import { createHash } from "node:crypto";
import { createWriteStream, mkdirSync, mkdtempSync, readFileSync, rmSync } from "node:fs";
import { join } from "node:path";
import { DatabaseSync } from "node:sqlite";
import { Readable } from "node:stream";
import { pipeline } from "node:stream/promises";
import { createGzip } from "node:zlib";
import type { BBox, Position } from "@openwebmap/shared";
import { Matcher } from "../src/matcher.ts";
import { createNdwTravelTimeSource } from "../src/sources/ndw.ts";
import { TrafficState } from "../src/state.ts";
import { type MatchResult, ValhallaClient } from "../src/valhalla.ts";
import { edgeAt, edgesPerTile, writerFixture } from "./writer-capacity.ts";

const sites = Number(process.argv[2] ?? 60_000);
assert(Number.isSafeInteger(sites) && sites > 0, "pass a positive site count");
if (!global.gc) console.error("Automatic GC. Heap and buffer samples include uncollected objects.");
const flags = process.argv.slice(3);
for (const flag of flags) assert(["--mixed-speeds", "--writer"].includes(flag), flag);
const mixed = flags.includes("--mixed-speeds");
const write = flags.includes("--writer");
const now = Date.parse("2026-12-10T09:32:00Z");
const id = (k: number) => `PNB05_BRE_Kruisweg_N${k + 1}`;
const client = new ValhallaClient("");

// 2–5 full-precision input points. Each stretch is about 280 m.
function geometry(k: number): Position[] {
  const x = 4.2 + (k % 500) * 0.004;
  const y = 51.1 + Math.floor(k / 500) * 0.005 + 1.5e-7;
  const hops = 1 + (k % 4);
  return Array.from({ length: 1 + hops }, (_, j) => [
    x + (j * 0.004) / hops,
    y + (j * 0.0002) / hops,
  ]);
}

function site(k: number): string {
  const points = geometry(k);
  const point = (i: number) => {
    const [lon, lat] = points[i] as Position;
    return `<pointCoordinates><latitude>${lat}</latitude><longitude>${lon}</longitude></pointCoordinates>`;
  };
  const legs = points.slice(1).map(
    (_, i) => `
    <locationContainedInItinerary><location>
      <linearExtension><linearByCoordinatesExtension>
        <linearCoordinatesStartPoint>${point(i)}</linearCoordinatesStartPoint>
        <linearCoordinatesEndPoint>${point(i + 1)}</linearCoordinatesEndPoint>
      </linearByCoordinatesExtension></linearExtension>
      <supplementaryPositionalDescription><affectedCarriagewayAndLanes>
        <lengthAffected>${280 / (points.length - 1)}</lengthAffected>
      </affectedCarriagewayAndLanes></supplementaryPositionalDescription>
    </location></locationContainedInItinerary>`,
  );
  return `<measurementSiteRecord id="${id(k)}">
    <measurementSiteName><values><value>Line ${k} near Kruisweg</value></values></measurementSiteName>
    <measurementSiteLocation type="ItineraryByIndexedLocations">${legs.join("")}</measurementSiteLocation>
  </measurementSiteRecord>`;
}

function travelTime(k: number, poll: number): string {
  const at = new Date(now - ((k % 6) + poll) * 60_000).toISOString();
  return `<siteMeasurements>
    <measurementSiteReference id="${id(k)}"/><measurementTimeDefault>${at}</measurementTimeDefault>
    <measuredValue><measuredValue>
      <basicData><travelTime supplierCalculatedDataQuality="90">
        <duration>${16 + 3 * ((k + poll) % 4)}</duration>
      </travelTime></basicData>
      <measuredValueExtension><measuredValueExtended><basicDataReferenceValue>
        <travelTimeData><travelTime><duration>18</duration></travelTime></travelTimeData>
      </basicDataReferenceValue></measuredValueExtended></measuredValueExtension>
    </measuredValue></measuredValue>
  </siteMeasurements>`;
}

// The mixed profile changes the default speed every second edge in four of five sites.
function edgeSpeed(site: number, edge: number) {
  if (!mixed) return 50 + (site % 4) * 10;
  return site % 5 === 0 ? 50 : 50 + ((site + Math.floor(edge / 2)) % 4) * 10;
}

// A synthetic match with 3–6 directed edges and 13–25 polyline6 points.
function match(k: number): MatchResult {
  const [x, y] = geometry(k)[0] as Position;
  const hops = 12 + (k % 13);
  const shape = Array.from(
    { length: 1 + hops },
    (_, j): Position => [
      Math.round((x + (j * 0.004) / hops) * 1e6) / 1e6,
      Math.round((y + (j * 0.0002) / hops) * 1e6) / 1e6,
    ],
  );
  const count = 3 + (k % 4);
  const edges = Array.from({ length: count }, (_, j) => ({
    // Reserve six distinct slots per site, even when it uses only three.
    id: write ? edgeAt(k * 6 + j) : 21501814268896 + k * 8 + j,
    wayId: 1000 + k * 8 + j,
    lengthM: 280 / count,
    speedKph: edgeSpeed(k, j),
    speedLimitKph: 80,
    roadClass: ["motorway", "primary", "tertiary", "residential"][k % 4],
    use: "road",
    beginShapeIndex: Math.floor((j * hops) / count),
    endShapeIndex: Math.floor(((j + 1) * hops) / count),
  }));
  return { shape, edges, lengthM: 280 };
}

async function prepare(dir: string, cache: string) {
  new Matcher(client, cache).close(); // create the schema
  const db = new DatabaseSync(cache);
  db.exec("BEGIN");
  const insert = db.prepare("INSERT INTO matches (key, result, created_at) VALUES (?, ?, ?)");
  const options = { searchRadiusM: 30, breakageDistanceM: 8000 };
  for (let k = 0; k < sites; k++)
    insert.run(Matcher.keyFor({ coords: geometry(k), options }), JSON.stringify(match(k)), now);
  db.exec("COMMIT");
  db.close();
  function* records(poll: number) {
    yield "<root>";
    for (let k = 0; k < sites; k++) yield poll < 0 ? site(k) : travelTime(k, poll);
    yield "</root>";
  }
  for (const poll of [-1, 0, 1])
    await pipeline(
      Readable.from(records(poll)),
      createGzip({ level: 1 }),
      createWriteStream(join(dir, `${poll}.gz`)),
    );
}

const hash = createHash("sha256");
function check(state: TrafficState, fixture?: ReturnType<typeof writerFixture>) {
  const merged = state.edgeSpeeds();
  if (fixture) {
    const changed = fixture.writer.apply(merged);
    const stats = fixture.record(changed, hash);
    assert.equal(stats.edgesWithTraffic, merged.size);
    console.log(JSON.stringify(stats));
  }
  for (const entry of merged) hash.update(JSON.stringify(entry));
  hash.update(JSON.stringify(state.statuses()));
  // Narrow views keep verification memory bounded. Normalize just the
  // random per-process epoch. Compare coordinates, numeric IDs, speed and time as sent.
  for (let k = 0; k < 25; k++) {
    const box: BBox = [4 + k * 0.1, 50, 4 + (k + 1) * 0.1, 56];
    for (const [maxRoadClassRank, simplifyM] of [
      [99, 0],
      [4, 40],
      [1, 150],
    ]) {
      const opts = { maxRoadClassRank, simplifyM };
      hash.update(JSON.stringify({ ...state.flowSpeeds(box, opts), epoch: "test" }));
      hash.update(JSON.stringify({ ...state.flowShapes(box, opts), epoch: "test" }));
    }
    hash.update(JSON.stringify(state.summary(box)));
  }
  hash.update(JSON.stringify([state.flowVersion, state.shapesVersion]));
  return merged.size;
}

function measure(phase: string, edges = 0, pollCpuMs = 0, checkCpuMs = 0) {
  global.gc?.();
  global.gc?.();
  const { heapUsed, arrayBuffers, rss } = process.memoryUsage();
  // On Linux maxRSS can include a command the shell ran before exec'ing node.
  const peakKiB =
    process.platform === "linux"
      ? Number(readFileSync("/proc/self/status", "utf8").match(/VmHWM:\s+(\d+)/)?.[1])
      : process.resourceUsage().maxRSS;
  console.log(
    JSON.stringify({
      phase,
      sites,
      edges,
      heapUsed,
      arrayBuffers,
      rss,
      peakKiB,
      pollCpuMs,
      checkCpuMs,
    }),
  );
}

function elapsedCpu(start: NodeJS.CpuUsage) {
  const { user, system } = process.cpuUsage(start);
  return Math.round((user + system) / 1000);
}

const root = "data/research";
mkdirSync(root, { recursive: true });
const dir = mkdtempSync(join(root, "feed-replay-"));
const cache = join(dir, "cache.sqlite");
let fixture: ReturnType<typeof writerFixture> | undefined;
try {
  if (write) fixture = writerFixture(dir, Math.ceil((sites * 6) / edgesPerTile));
  await prepare(dir, cache);
  const source = createNdwTravelTimeSource();
  const matcher = new Matcher(client, cache);
  const ctx = { matcher, log: console.log, now: () => now, userAgent: "test" };
  const state = new TrafficState();
  state.register(source);
  measure("empty");
  for (const poll of [0, 1, 0]) {
    globalThis.fetch = async (url) => {
      const file = String(url).endsWith("/measurement_current.xml.gz") ? -1 : poll;
      assert.match(String(url), /\/(measurement_current|traveltime)\.xml\.gz$/);
      return new Response(readFileSync(join(dir, `${file}.gz`)));
    };
    const update = async () => {
      const snapshot = await source.poll(ctx);
      assert.equal(snapshot.itemCount, sites);
      assert.equal(snapshot.matchedCount, sites);
      state.update(source.info.id, snapshot, now);
    };
    const beforePoll = process.cpuUsage();
    await update();
    const pollCpuMs = elapsedCpu(beforePoll);
    await new Promise((resolve) => setImmediate(resolve));
    const beforeCheck = process.cpuUsage();
    const edges = check(state, fixture);
    measure(`poll ${poll}`, edges, pollCpuMs, elapsedCpu(beforeCheck));
  }
  matcher.close();
  console.log(hash.digest("hex"));
} finally {
  fixture?.writer.close();
  rmSync(dir, { recursive: true, force: true });
}
