import { readFileSync } from "node:fs";
import { expect, test } from "vitest";
import { checkDrive, type Engine, parseTrace } from "../src/drive.ts";
import { isTrusted, parseStretch, parseTime } from "../src/ndw.ts";

const fixture = (name: string, end: string) =>
  readFileSync(new URL(`fixtures/${name}.xml`, import.meta.url), "utf8")
    .split(end)
    .slice(0, -1);
const stretches = fixture("ndw-stretches", "</roa:measurementSite>").map(parseStretch);
const times = fixture("ndw-times", "</roa:siteMeasurements>").map(parseTime);
const [camera, , loop, cars] = stretches;

test("NDW's stretches: how they are measured, their line and length", () => {
  expect(stretches.map((s) => s?.by)).toEqual(["camera", "camera", "loop", "car-data"]);
  expect(camera?.lengthM).toBe(897);
  expect(camera?.line[0]).toEqual([4.564168, 51.951011]);
  expect(camera?.name).toContain("Prins Alexanderlaan");
});

test("NDW's times: cameras that saw nobody have none", () => {
  expect(times[1]).toBeUndefined();
  expect(times[3]).toMatchObject({ id: "PLB01_N280_13b" });
  expect(times[3]?.seconds).toBeGreaterThan(0);
  expect(times[3]?.normalS).toBeGreaterThan(0);
  expect(times[2]?.normalS).toBeUndefined();
});

test("two cars in front of cameras are no truth, three are", () => {
  if (!camera) throw new Error("no fixture");
  const t = { id: camera.id, at: "2026-12-24T09:19:00Z", seconds: 100 };
  expect(isTrusted(camera, { ...t, inputs: 2 })).toBe(false);
  expect(isTrusted(camera, { ...t, inputs: 3 })).toBe(true);
  // three cars that differ by a quarter: their mean says too little
  expect(isTrusted(camera, { ...t, inputs: 3, spreadS: 25 })).toBe(false);
  // seven cars, one of them parked on the way: 144 s, give or take 262
  expect(times[0]).toMatchObject({ inputs: 7, spreadS: 354.15 });
  expect(isTrusted(camera, times[0] as NonNullable<(typeof times)[0]>)).toBe(false);
});

const router = (kph: number, stretch = 1, live = false): Engine => ({
  live,
  ask: async () =>
    parseTrace({
      edges: [
        {
          length: ((cars?.lengthM ?? 0) / 1000) * stretch,
          speed: kph,
          speed_limit: 80,
          road_class: "primary",
          use: "road",
          end_node: { elapsed_time: ((cars?.lengthM ?? 0) * stretch * 3.6) / kph },
        },
      ],
    }),
});

test("a time for another road is not judged", async () => {
  if (!cars) throw new Error("no fixture");
  const t = {
    id: cars.id,
    at: "2026-12-24T09:19:00Z",
    seconds: (cars.lengthM * 3.6) / 70,
    quality: 90,
  };
  expect(await checkDrive(cars, t, { today: router(70, 1.2) })).toBe("another road");
  const check = await checkDrive(cars, t, { today: router(40), new: router(68) });
  if (typeof check === "string") throw new Error(check);
  expect(check.verdict).toEqual({ today: "off", new: "ok" });
  expect(check.features).toMatchObject({ road: "primary", limit: 80, lights: "none" });
});

test("an engine that has no answer where the other one has loses, a busy machine doesn't", async () => {
  if (!cars) throw new Error("no fixture");
  const t = {
    id: cars.id,
    at: "2026-12-24T09:19:00Z",
    seconds: (cars.lengthM * 3.6) / 70,
    quality: 90,
  };
  const check = await checkDrive(cars, t, { today: router(68), new: router(68, 1.2) });
  if (typeof check === "string") throw new Error(check);
  expect(check.answers.new).toBeNull();
  expect(check.verdict).toEqual({ today: "ok", new: "off" });
  expect(check.error).not.toHaveProperty("new");
});

test("an engine too slow for a road is asked again, then the road counts against it", async () => {
  if (!cars) throw new Error("no fixture");
  const t = {
    id: cars.id,
    at: "2026-12-24T09:19:00Z",
    seconds: (cars.lengthM * 3.6) / 70,
    quality: 90,
  };
  const slow = (times: number): Engine => ({
    live: false,
    ask: async (line) => {
      if (times-- > 0) throw new DOMException("", "TimeoutError");
      return router(68).ask(line);
    },
  });
  const check = await checkDrive(cars, t, { today: router(68), new: slow(2) });
  if (typeof check === "string") throw new Error(check);
  expect(check.answers).toMatchObject({ today: expect.any(Number), new: null });
  expect(check.verdict).toEqual({ today: "ok", new: "off" });
  expect(check.timedOut).toEqual(["new"]);
  const busyOnce = await checkDrive(cars, t, { today: router(68), new: slow(1) });
  expect(busyOnce).toMatchObject({ verdict: { today: "ok", new: "ok" } });
  expect(busyOnce).not.toHaveProperty("timedOut");
  expect(await checkDrive(cars, t, { today: slow(2), new: slow(2) })).toBe("timed out");
});

test("live answers are never graded with the feeds they are made from", async () => {
  if (!cars || !loop) throw new Error("no fixture");
  const t = { at: "2026-12-24T09:19:00Z", seconds: 60, quality: 90 };
  const live = { live: router(40, 1, true) };
  expect(await checkDrive(cars, { ...t, id: cars.id }, live)).toMatch(/knows/);
  expect(await checkDrive(loop, { ...t, id: loop.id }, live)).toMatch(/knows/);
});

test("learned speeds are graded only by stretches wholly in the area they were kept from", async () => {
  if (!cars) throw new Error("no fixture");
  const t = {
    id: cars.id,
    at: "2026-12-24T09:19:00Z",
    seconds: (cars.lengthM * 3.6) / 70,
    quality: 90,
  };
  const lons = cars.line.map((p) => p[0]);
  const box = (west: number, east: number): Engine => ({
    ...router(68),
    learnedOutside: {
      type: "MultiPolygon",
      coordinates: [
        [
          [
            [west, 50],
            [east, 50],
            [east, 54],
            [west, 54],
            [west, 50],
          ],
        ],
      ],
    },
  });
  const [west, east] = [Math.min(...lons), Math.max(...lons)];
  const ask = (e: Engine) => checkDrive(cars, t, { today: router(40), new: e });
  expect(await ask(box(west - 1, east + 1))).toMatchObject({ verdict: { new: "ok" } });
  // it leaves the area on the way, whichever end is inside
  expect(await ask(box(west - 1, (west + east) / 2))).toMatch(/knows/);
  expect(await ask(box((west + east) / 2, east + 1))).toMatch(/knows/);
  expect(await ask(box(east + 1, east + 2))).toMatch(/knows/);
  // the area is around it, but not here: a hole
  const hole = box(west - 1, east + 1);
  hole.learnedOutside?.coordinates[0]?.push([
    [west - 0.1, 51],
    [east + 0.1, 51],
    [east + 0.1, 53],
    [west - 0.1, 53],
    [west - 0.1, 51],
  ]);
  expect(await ask(hole)).toMatch(/knows/);
});

test("a line matched in two pieces has no time", () => {
  const edge = (elapsed_time: number) => ({
    length: 1,
    speed: 50,
    road_class: "primary",
    use: "road",
    end_node: { elapsed_time },
  });
  expect(parseTrace({ edges: [edge(72), edge(144)] })?.seconds).toBe(144);
  expect(parseTrace({ edges: [edge(72), edge(40)] })).toBeUndefined();
  // the second piece may take longer than the first one did
  expect(parseTrace({ edges: [edge(18), edge(72)] })).toBeUndefined();
});
