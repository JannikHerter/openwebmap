/**
 * Isolate the CPU cost of map queries as geographically separate feeds join.
 * No network, disk or HTTP cache. Run with Node 24 and --expose-gc.
 */
import { createHash } from "node:crypto";
import type { BBox, Position, SourceId } from "@openwebmap/shared";
import { LineIndex } from "../src/along.ts";
import { emptySnapshot, type SourceSnapshot } from "../src/sources/types.ts";
import { TrafficState } from "../src/state.ts";

const state = new TrafficState();
const hash = createHash("sha256");
const now = Date.parse("2026-12-11T12:00Z");
const time = new Date(now).toISOString();
const origin = (k: number): Position => [5 + 4 * (k % 5), 43 + 3 * Math.floor(k / 5)];
const feeds: Array<[SourceId, SourceSnapshot]> = [];

function cpuMs(start: NodeJS.CpuUsage) {
  const { user, system } = process.cpuUsage(start);
  return Math.round((user + system) / 1000);
}

// Twenty feeds laid out in a grid, producing measurements like those in NDW.
for (let k = 0; k < 20; k++) {
  const [lon, lat] = origin(k);
  const id = `source-${k}` as SourceId;
  const snapshot = emptySnapshot();
  const lines = new Float64Array(4 * 6000);
  for (let i = 0; i < 6000; i++) {
    const x = lon + (i % 100) * 0.018;
    const y = lat + Math.floor(i / 100) * 0.03;
    lines.set([x, y, x + 0.011, y + 0.025], 4 * i);
    snapshot.flow.push({
      id: `${id}-${i}`,
      source: "ndw-speed",
      level: "slow",
      roadClass: "motorway",
      speedKph: 50,
      freeFlowKph: 100,
      measuredAt: time,
      coords: lines.subarray(4 * i, 4 * (i + 1)),
    });
    if (i % 10 === 0)
      snapshot.events.push({
        id: `${id}-event-${i}`,
        source: "ndw-closures",
        kind: i % 30 ? "jam" : "accident",
        title: "t",
        description: ["d"],
        active: true,
        blocking: false,
        updatedAt: time,
        geometry: { type: "Point", coordinates: [x, y] },
      });
  }
  state.register({
    info: {
      id,
      name: id,
      country: `C${k}`,
      pollIntervalS: 120,
      provides: ["events", "flow"],
      publisher: "test",
      license: "",
      attribution: "",
      homepage: "",
    },
    poll: async () => snapshot,
  });
  state.update(id, snapshot, now);
  feeds.push([id, snapshot]);
}
global.gc?.();
const start = process.cpuUsage();
for (let i = 0; i < 4; i++) for (const [id, snapshot] of feeds) state.update(id, snapshot, now);
console.log("Refresh CPU ms", cpuMs(start));

function measure(kind: "warm" | "local" | "empty" | "wide", n: number) {
  const start = process.cpuUsage();
  let flow = 0,
    events = 0,
    along = 0;
  for (let i = 0; i < n; i++) {
    const [lon, lat] = origin(i % 20);
    const x = lon + ((i * 59) % 197) * 0.01;
    const y = lat + ((i * 67) % 181) * 0.01;
    const box: BBox =
      kind === "empty"
        ? [1, 1, 1.3, 1.3]
        : kind === "wide"
          ? [lon - 3.1, lat - 0.5, lon + 1.6, lat + 1.4]
          : [x, y, x + 0.1, y + 0.1];
    const index = new LineIndex(
      [
        [box[0], box[1]],
        [box[2], box[3]],
      ],
      55,
    );
    const shapes = state.flowShapes(box);
    const speeds = state.flowSpeeds(box);
    const reports = state.events(box);
    const near = state.eventsAlong(index);
    const summary = state.summary(box);
    flow += speeds.speeds.length;
    events += reports.features.length;
    along += near.features.length;
    shapes.epoch = speeds.epoch = "_";
    if (kind !== "warm") hash.update(JSON.stringify([shapes, speeds, reports, near, summary]));
  }
  console.log({ kind, n, flow, events, along, cpuMs: cpuMs(start) });
}
measure("warm", 45);
measure("local", 400);
measure("empty", 100);
measure("wide", 5);
console.log(hash.digest("hex"));
