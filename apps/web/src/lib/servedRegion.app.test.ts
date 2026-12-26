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
  ) as { countries: string[]; bounds: [number, number, number, number]; roadLimitM: number };
const REGIONS = join(import.meta.dirname, "../../../../scripts/data/regions.sh");

const OURS = regionOf("");
const GERMANY = regionOf("de");
const THREE_MORE = regionOf("de nl be lu at ch li fr es pt");
const EUROPE = regionOf("all");

/** The corners of the area the world's overview tiles leave to the detailed map. */
function detailed({ map }: App) {
  const found = JSON.stringify(map.getStyle().layers).match(
    /\["within",\{"type":"Polygon","coordinates":\[(\[.*?\]\])/,
  );
  const ring = JSON.parse(found?.[1] ?? "[]") as [number, number][];
  return [...(ring[0] ?? []), ...(ring[2] ?? [])];
}
const camera = ({ map }: App) => map.maxBounds?.toArray().flat();
const margin = ([w, s, e, n]: number[]) => [w, s, e, n].map((v, i) => (v ?? 0) + (i < 2 ? -1 : 1));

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
  await waitFor(() => expect(camera(app)).toEqual(margin(region.bounds)));
  await waitFor(() => expect(detailed(app)).toEqual(region.bounds));
  expect(app.asked("/tiles/region.json")).toHaveLength(1);

  // the next start has them from its first style on, also without a network
  const down = { "/tiles/region.json": new Response("", { status: 503 }) };
  const again = await openApp("/", { keepStorage: true, routes: down });
  expect(detailed(again)).toEqual(region.bounds);
  expect(camera(again)).toEqual(margin(region.bounds));
});

test("another region than the build's leaves the view and the chosen layers as they are", async () => {
  const app = await openApp("/#map=12/52.52/13.405", {
    stored: { "map-layers": { base: "satellite", terrain: true } },
    routes: served(EUROPE),
  });
  await waitFor(() => expect(detailed(app)).toEqual(EUROPE.bounds));
  const { layers, sources } = app.map.getStyle();
  expect(layers.map((l: { id: string }) => l.id)).toEqual(
    expect.arrayContaining(["owm-imagery", "owm-hillshade"]),
  );
  expect(sources["owm-imagery"]).toMatchObject({ bounds: margin(EUROPE.bounds) });
  expect(app.map.getZoom()).toBe(12);
  expect(app.map.getCenter().lng).toBeCloseTo(13.405);
});

test("the first map doesn't wait for the server's region, and a failure changes nothing", async () => {
  let answer = (_: Response) => {};
  const app = await openApp("/", {
    routes: { "/tiles/region.json": () => new Promise<Response>((done) => (answer = done)) },
  });
  await waitFor(() => expect(app.asked("/tiles/region.json")).toHaveLength(1));
  expect(detailed(app)).toEqual(OURS.bounds);
  expect(camera(app)).toEqual(margin(OURS.bounds));
  answer(new Response("<html>", { status: 502 }));
  await expect.poll(() => localStorage.getItem("owm:region")).toBeNull();
  expect(detailed(app)).toEqual(OURS.bounds);
});

test("a server without the file has the region the app was built with", async () => {
  const stored = { region: EUROPE };
  const app = await openApp("/", { stored, routes: served(undefined) });
  await waitFor(() => expect(camera(app)).toEqual(margin(OURS.bounds)));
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
