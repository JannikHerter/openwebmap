// @vitest-environment page
import { execFileSync } from "node:child_process";
import { join } from "node:path";
import { expect, test } from "vitest";
import { type App, openApp, type Routes, screen, waitFor } from "../test/app.tsx";
import { noPath, straightRoutes, straightTrip } from "../test/router.ts";

/** region.json as the data scripts write it for these countries (scripts/data/regions.sh). */
const regionOf = (countries: string) =>
  JSON.parse(
    execFileSync("bash", ["-euc", 'source "$1"; region_json 20270101', "bash", REGIONS], {
      encoding: "utf8",
      env: { ...process.env, OWM_COUNTRIES: countries },
    }),
  ) as { countries: string[]; bounds: Box; islands: Box[]; roadLimitM: number };
type Box = [west: number, south: number, east: number, north: number];
const REGIONS = join(import.meta.dirname, "../../../../scripts/data/regions.sh");

const OURS = regionOf("");
const GERMANY = regionOf("de");
const THREE_MORE = regionOf("de nl be lu at ch li fr es pt");
const EUROPE = regionOf("all");

/** The corners of the areas the world's overview tiles leave to the detailed map. */
function detailed({ map }: App) {
  const found = JSON.stringify(map.getStyle().layers).match(
    /\["within",\{"type":"MultiPolygon","coordinates":(\[.*?\]\]\]\])/,
  );
  const polygons = JSON.parse(found?.[1] ?? "[]") as [number, number][][][];
  return polygons.map(([ring]) => [...(ring?.[0] ?? []), ...(ring?.[2] ?? [])]);
}
const boxes = ({ bounds, islands }: { bounds: Box; islands: Box[] }) => [bounds, ...islands];
const camera = ({ map }: App) => map.maxBounds?.toArray().flat();
/** The camera goes a degree beyond everything there is, the islands too. */
const around = (region: { bounds: Box; islands: Box[] }) =>
  [0, 1, 2, 3].map((i) => {
    const side = boxes(region).map((box) => box[i] ?? 0);
    return i < 2 ? Math.min(...side) - 1 : Math.max(...side) + 1;
  });

const served = (region: object | undefined): Routes => ({
  "/tiles/region.json": region ?? new Response(null, { status: 204 }),
});
const trip = (from: [number, number], to: [number, number]) =>
  `/?dir=${from};${to}&names=Start|End&mode=auto`;
const BERLIN: [number, number] = [13.405, 52.52];
const LISBON: [number, number] = [-9.139, 38.722];
const WARSAW: [number, number] = [21.012, 52.23];

test.each([
  ["three more countries", THREE_MORE],
  ["all of Europe", EUROPE],
])("%s: the open map and the next start take them from the server", async (_, region) => {
  const app = await openApp("/", { routes: served(region) });
  await waitFor(() => expect(camera(app)).toEqual(around(region)));
  await waitFor(() => expect(detailed(app)).toEqual(boxes(region)));
  expect(app.asked("/tiles/region.json")).toHaveLength(1);

  // the next start has them from its first style on, also without a network
  const down = { "/tiles/region.json": new Response("", { status: 503 }) };
  const again = await openApp("/", { keepStorage: true, routes: down });
  expect(detailed(again)).toEqual(boxes(region));
  expect(camera(again)).toEqual(around(region));
});

test("another region than the build's leaves the view and the chosen layers as they are", async () => {
  const app = await openApp("/#map=12/52.52/13.405", {
    stored: { "map-layers": { base: "satellite", terrain: true } },
    routes: served(EUROPE),
  });
  await waitFor(() => expect(detailed(app)).toEqual(boxes(EUROPE)));
  const { layers, sources } = app.map.getStyle();
  expect(layers.map((l: { id: string }) => l.id)).toEqual(
    expect.arrayContaining(["owm-imagery", "owm-hillshade"]),
  );
  expect(sources["owm-imagery"]).toMatchObject({ bounds: around(EUROPE) });
  expect(app.map.getZoom()).toBe(12);
  expect(app.map.getCenter().lng).toBeCloseTo(13.405);
});

test("the first map doesn't wait for the server's region, and a failure changes nothing", async () => {
  let answer = (_: Response) => {};
  const app = await openApp("/", {
    routes: { "/tiles/region.json": () => new Promise<Response>((done) => (answer = done)) },
  });
  await waitFor(() => expect(app.asked("/tiles/region.json")).toHaveLength(1));
  expect(detailed(app)).toEqual(boxes(OURS));
  expect(camera(app)).toEqual(around(OURS));
  answer(new Response("<html>", { status: 502 }));
  await expect.poll(() => localStorage.getItem("owm:region")).toBeNull();
  expect(detailed(app)).toEqual(boxes(OURS));
});

test("an offer of tiles by address counts right away, and from the next start's first tile on", async () => {
  const tiles = { basemap: { path: "/tiles/basemap/1a2b", minzoom: 0, maxzoom: 15 } };
  const offered = async () => (await import("./servedRegion.ts")).servedTiles();
  await openApp("/", { routes: served({ ...OURS, tiles }) });
  await expect.poll(offered).toEqual(tiles);

  const silent = { "/tiles/region.json": () => new Promise<Response>(() => {}) };
  await openApp("/", { keepStorage: true, routes: silent });
  expect(await offered()).toEqual(tiles);
});

test("the open map moves on to a new build of tiles by address, and only then", async () => {
  const offer = (build: string) => ({
    ...OURS,
    tiles: {
      basemap: { path: `/tiles/basemap/${build}`, minzoom: 0, maxzoom: 15 },
      terrain: { path: "/tiles/terrain/same", minzoom: 0, maxzoom: 12 },
    },
  });
  const url = (app: App, source: string) => app.map.getSource(source)?.url;
  const offered = async () => (await import("./servedRegion.ts")).servedTiles().basemap?.path;
  // the first visit read the archive, which has the same tiles
  const first = await openApp("/", { routes: served(offer("old")) });
  await expect.poll(offered).toBe("/tiles/basemap/old");
  await new Promise((done) => setTimeout(done)); // what follows the answer
  first.map.fire("idle");
  expect(url(first, "protomaps")).toMatch(/\/tiles\/basemap\.pmtiles$/);

  const shaded = { "map-layers": { base: "map", terrain: true } };
  const next = await openApp("/", {
    keepStorage: true,
    stored: shaded,
    routes: served(offer("new")),
  });
  await waitFor(() => {
    next.map.fire("idle");
    expect(url(next, "protomaps")).toContain("/tiles/basemap.pmtiles?v=");
  });
  expect(url(next, "owm-dem")).toMatch(/\/tiles\/terrain\.pmtiles$/);
});

test("a server from before the islands has the box it names, and nothing else", async () => {
  const { islands: _, ...before } = OURS;
  const app = await openApp("/", { routes: served(before) });
  await waitFor(() => expect(detailed(app)).toEqual([OURS.bounds]));
  expect(camera(app)).toEqual(around({ ...OURS, islands: [] }));
});

test("a server without the file has the region the app was built with", async () => {
  const stored = { region: EUROPE };
  const app = await openApp("/", { stored, routes: served(undefined) });
  await waitFor(() => expect(camera(app)).toEqual(around(OURS)));
  expect(localStorage.getItem("owm:region")).toBeNull();
});

test("too far is what the server's limit says, not the app's", async () => {
  // the router's own words, from a graph without lower bounds
  const error =
    "Path distance exceeds the max distance limit: 1500000 meters without lower bounds for these options";
  for (const [region, answer, message] of [
    // Portugal isn't there: that is the reason, whatever the distance
    [GERMANY, {}, "No route: OpenWebMap doesn't cover this country yet (Portugal)."],
    [EUROPE, {}, /^Too far for this way of travelling \(at most 5000 km/],
    [EUROPE, { error }, /^Too far for this way of travelling \(at most 1500 km/],
  ] as const) {
    const tooFar = () => Response.json({ error_code: 154, ...answer }, { status: 400 });
    await openApp(trip(BERLIN, LISBON), {
      stored: { region },
      routes: { ...straightRoutes(tooFar), ...served(region) },
    });
    await screen.findByText(message);
  }
});

test("a stop in a closed area gets a sentence, without asking the router", async () => {
  const SUKHUMI: [number, number] = [41.023, 43.001];
  const TBILISI: [number, number] = [44.793, 41.715];
  const BATUMI: [number, number] = [41.636, 41.646];
  const routes = { ...straightRoutes(), ...served(EUROPE) };
  const there = { stored: { region: EUROPE }, routes };
  for (const url of [
    trip(TBILISI, SUKHUMI),
    trip(SUKHUMI, TBILISI),
    `/?dir=${TBILISI};${SUKHUMI};${BATUMI}&names=Start|Via|End&mode=auto`,
  ]) {
    const app = await openApp(url, there);
    await screen.findByText("A stop is outside the area where OpenWebMap can plan routes.");
    expect(app.asked("/api/route/route")).toHaveLength(0);
  }
  const app = await openApp(trip(BATUMI, TBILISI), there);
  await waitFor(() => expect(app.asked("/api/route/route")).not.toHaveLength(0));
  expect(screen.queryByText(/outside the area/)).toBeNull();

  // (an answer without a promise: nothing was loaded for it)
  const { inClosedArea } = await import("./region.ts");
  expect(inClosedArea([BATUMI, BERLIN])).toBe(false);
  expect(inClosedArea([BATUMI, SUKHUMI])).toBeInstanceOf(Promise);
});

test("without a route, only a country the server doesn't have is the reason", async () => {
  const routes = straightRoutes((body) =>
    body.locations[1].lon > 20 ? noPath() : { trip: straightTrip([BERLIN, BERLIN]) },
  );
  const having = (region: object) => ({
    stored: { region },
    routes: { ...routes, ...served(region) },
  });
  await openApp(trip(BERLIN, WARSAW), having(THREE_MORE));
  await screen.findByText("No route: OpenWebMap doesn't cover this country yet (Poland).");
  await openApp(trip(BERLIN, WARSAW), having(EUROPE));
  await screen.findByText("No route found.");
});
