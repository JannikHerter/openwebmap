// @vitest-environment page
import type { ImagerySourcesResponse } from "@openwebmap/shared";
import { expect, test, vi } from "vitest";
import {
  type App,
  type AppOptions,
  act,
  button,
  change,
  click,
  openApp,
  press,
  type Routes,
  screen,
  tick,
  waitFor,
} from "../test/app.tsx";
import { FakeMap } from "../test/fakeMap.ts";

/** The layer picker: which sources and layers each choice puts on the map. */

const NOW = "2026-11-24T15:00:00Z";
const SOURCES = "/api/places/v1/imagery/sources";
const AMSTERDAM = "/#map=15/52.373/4.893";
const GARMISCH = "/#map=12/47.47/11.06";

const published = (attribution: string): ImagerySourcesResponse => ({
  minZoom: 11,
  maxZoom: 19,
  sources: [
    { id: "nl", name: "PDOK", attribution, license: "CC BY 4.0", url: "https://www.pdok.nl/" },
  ],
});
const routes: Routes = { [SOURCES]: published("PDOK (CC BY 4.0)") };
const open = (url: string, options: AppOptions = {}) => openApp(url, { routes, ...options });

const openPicker = () => click(button("Map layers"));
const toggle = (name: string) => click(button(name));
const pressed = (name: string) => button(name).getAttribute("aria-pressed");
const tiles = ({ map }: App, source: string) => map.getSource(source)?.tiles;
const drawn = ({ map }: App, ...layers: string[]) => layers.filter((id) => map.getLayer(id));
const appears = (app: App, ...layers: string[]) =>
  waitFor(() => expect(drawn(app, ...layers)).toEqual(layers));
const credit = ({ $ }: App) => $(".imagery-credit");

test("the tilted map credits the photos only when using their colours", async () => {
  const views: URL[] = [];
  const app = await open("/#map=16/52.373/4.893/0/60", {
    now: NOW,
    routes: {
      [SOURCES]: (_, url) => {
        views.push(url);
        return published("PDOK (CC BY 4.0)");
      },
    },
  });
  await appears(app, "owm-ground");
  await tick(500);
  expect(views).toHaveLength(0);
  await act(async () => void app.map.jumpTo({ zoom: 18 }));
  await tick(500);
  expect(credit(app)?.textContent).toContain("PDOK");
  expect(credit(app)?.querySelector("a")?.textContent).toBe("CC BY 4.0");
  expect(views[0]?.searchParams.get("zoom")).toBe("14");
  expect(views[0]?.searchParams.get("bbox")).toBe("4.89,52.37,4.90,52.38");
  expect(views[0]?.searchParams.get("ground")).toBe("1");
  expect(views[0]?.searchParams.has("tilted")).toBe(false);
  await click(button("3D view"));
  await waitFor(() => expect(credit(app)).toBeNull());
  expect(tiles(app, "owm-imagery")).toBeUndefined();
});

test("satellite: photos through our service, the publishers in view with their licence", async () => {
  const app = await open(AMSTERDAM, {
    routes: {
      [SOURCES]: (_, url) =>
        published(
          url.searchParams.get("bbox")?.startsWith("4.")
            ? "PDOK (CC BY 4.0)"
            : "Land NRW (dl-de/zero-2-0)",
        ),
    },
  });
  await openPicker();
  await toggle("Satellite");
  await appears(app, "owm-imagery");
  expect(pressed("Satellite")).toBe("true");
  expect(pressed("Map")).toBe("false");
  expect(tiles(app, "owm-imagery")).toEqual([
    expect.stringMatching(
      /^http:\/\/localhost:5173\/api\/places\/v1\/imagery\/\{z\}\/\{x\}\/\{y\}/,
    ),
  ]);
  await waitFor(() => expect(credit(app)?.textContent).toContain("PDOK"));
  // CC BY and Datenlizenz Deutschland ask for a link to the licence the credit names
  const licence = () => credit(app)?.querySelector("a");
  expect(licence()?.textContent).toBe("CC BY 4.0");
  expect(licence()?.href).toBe("https://creativecommons.org/licenses/by/4.0/");
  await act(async () => void app.map.jumpTo({ center: [6.9583, 50.9413], zoom: 16 }));
  await waitFor(() => expect(credit(app)?.textContent).toContain("Land NRW"));
  expect(licence()?.href).toBe("https://www.govdata.de/dl-de/zero-2-0");

  // an earlier year (Netherlands): the archive's photos in the same place
  await change(screen.getByLabelText("Year (Netherlands)"), "2018");
  await waitFor(() =>
    expect(tiles(app, "owm-imagery")?.[0]).toContain(
      "/api/places/v1/imagery/history/2018/{z}/{x}/{y}",
    ),
  );
});

test("zoomed out past the imagery, the credit doesn't ask about the area", async () => {
  // on the globe: the only way out that far
  const app = await open("/#map=4/51/10", {
    stored: { "map-layers": { base: "satellite", globe: true } },
  });
  await waitFor(() => expect(credit(app)?.textContent).toBe("Zoom in to see satellite images"));
  expect(app.asked(SOURCES)).toEqual([]);
});

test("a general line stands in for the imagery credit until a request works", async () => {
  let requests = 0;
  let answer = (): object => published("PDOK (CC BY 4.0)");
  const app = await open(AMSTERDAM, {
    now: NOW,
    stored: { "map-layers": { base: "satellite" } },
    routes: {
      [SOURCES]: () => (requests++ ? answer() : Promise.reject(new TypeError("aborted"))),
    },
  });
  await tick(400);
  await waitFor(() => expect(requests).toBe(1));
  // meanwhile a general line, with a link to the page that names all of them
  await waitFor(() =>
    expect(credit(app)?.textContent).toBe("Aerial and satellite images: see credits"),
  );
  expect(credit(app)?.querySelector("a")?.href).toBe(
    "https://github.com/JannikHerter/openwebmap/blob/main/docs/data-sources/imagery.md",
  );
  // (a screen reader doesn't read it out each time the connection drops)
  expect(credit(app)?.closest("[aria-live], [role=status], [role=alert]")).toBeNull();
  // without a move of the map
  await tick(2_000);
  await waitFor(() => expect(credit(app)?.textContent).toBe("Imagery: PDOK (CC BY 4.0)"));

  // the map without photos has nobody to name, whatever the service answers
  answer = () => new Response(null, { status: 502 });
  await act(async () => void app.map.jumpTo({ center: [6.9583, 50.9413], zoom: 16 }));
  await tick(400);
  await waitFor(() => expect(credit(app)?.textContent).toContain("see credits"));
  await openPicker();
  await toggle("Map");
  expect(credit(app)).toBeNull();
});

test("an aerial tile the publisher was too busy for is loaded again", async () => {
  const app = await open(AMSTERDAM, {
    now: NOW,
    stored: { "map-layers": { base: "satellite" } },
  });
  const tile = (x: number, state: string) => ({
    state,
    tileID: { canonical: { x, y: 21530, z: 16 } },
  });
  const inView = [tile(33650, "errored"), tile(33651, "loaded"), tile(33652, "errored")];
  const reloaded: unknown[] = [];
  app.map.style.tileManagers = {
    "owm-imagery": {
      getIds: () => inView.map((_, i) => i),
      getTileByID: (i: number) => inView[i],
      _reloadTile: (i: number, state: string) => reloaded.push([inView[i], state]),
    },
  };
  const fails = (of: object | undefined, status: number, sourceId = "owm-imagery") =>
    act(async () => void app.map.fire("error", { sourceId, error: { status }, tile: of }));
  await fails(inView[0], 503);
  await fails(inView[1], 503); // came in meanwhile, the map moved
  await fails(inView[2], 404); // there is no photo
  await tick(4_000);
  expect(reloaded).toEqual([]);
  // as "loading": a failed tile "expired" counts as drawable and broke every frame until the
  // answer came (MapLibre #8612)
  await tick(1_500);
  expect(reloaded).toEqual([[inView[0], "loading"]]);
  // busy still: again, after a longer wait
  await fails(inView[0], 503);
  await tick(14_000);
  expect(reloaded).toHaveLength(1);
  await tick(1_500);
  expect(reloaded).toHaveLength(2);
});

test("the map stays usable while aerial tiles are still loading", async () => {
  // a publisher that doesn't answer: the map never gets idle
  vi.spyOn(FakeMap.prototype, "settle").mockImplementation(() => {});
  const app = await open(AMSTERDAM, { stored: { "map-layers": { base: "satellite" } } });
  await waitFor(() => expect(credit(app)?.textContent).toContain("PDOK"));
  await openPicker();
  await toggle("Map");
  await waitFor(() => expect(drawn(app, "owm-imagery")).toEqual([]));
});

test("the chosen layers are remembered after a reload", async () => {
  let app = await open(GARMISCH);
  await openPicker();
  for (const name of ["Satellite", "Terrain", "Hiking routes", "Cycle routes"]) await toggle(name);
  const overlays = ["owm-hillshade", "owm-routes-hiking", "owm-routes-cycling"];
  await appears(app, "owm-imagery", ...overlays);

  app = await open(GARMISCH, { keepStorage: true });
  await appears(app, "owm-imagery", ...overlays);
  await openPicker();
  for (const name of ["Satellite", "Terrain", "Hiking routes", "Cycle routes"])
    expect(pressed(name), name).toBe("true");
  expect(pressed("Globe")).toBe("false");
  // back to the map: the overlays stay
  await toggle("Map");
  await waitFor(() => expect(drawn(app, "owm-imagery")).toEqual([]));
  await appears(app, ...overlays);
  await toggle("Hiking routes");
  await waitFor(() =>
    expect(drawn(app, ...overlays)).toEqual(["owm-hillshade", "owm-routes-cycling"]),
  );
});

test("contour lines, the globe and street photos come and go with their buttons", async () => {
  const app = await open(GARMISCH);
  const contours = ["owm-contour-lines", "owm-contour-labels"];
  const street = ["owm-street-sequences", "owm-street-pictures"];
  await openPicker();
  await toggle("Contour lines");
  // (their generator loads on demand)
  await appears(app, ...contours);
  await toggle("Street photos");
  await appears(app, ...street);
  // through our service, never from Panoramax itself
  expect(tiles(app, "owm-street-photos")).toEqual([
    "http://localhost:5173/api/places/v1/street/tiles/{z}/{x}/{y}",
  ]);
  expect(app.map.getProjection()).toEqual({ type: "mercator" });
  await toggle("Globe");
  await waitFor(() => expect(app.map.getProjection()).toEqual({ type: "globe" }));

  for (const name of ["Contour lines", "Street photos", "Globe"]) await toggle(name);
  await waitFor(() => expect(drawn(app, ...contours, ...street)).toEqual([]));
  expect(app.map.getProjection()).toEqual({ type: "mercator" });
});

test("3D view with terrain tilts the map onto the relief", async () => {
  const app = await open(GARMISCH);
  await openPicker();
  await toggle("Terrain");
  await appears(app, "owm-hillshade");
  expect(app.map.getStyle().terrain).toBeUndefined();
  await press("Escape");
  await toggle("3D view");
  await waitFor(() => expect(app.map.getStyle().terrain).toMatchObject({ source: "owm-terrain" }));
  expect(app.map.getTerrain()).toEqual(app.map.getStyle().terrain);
  expect(app.map.getPitch()).toBeGreaterThan(60);
  expect(pressed("3D view")).toBe("true");
  // without terrain the 3D button zooms to street level for the buildings; with it, not
  expect(app.map.getZoom()).toBe(12);
  await toggle("3D view");
  await waitFor(() => expect(app.map.getStyle().terrain).toBeUndefined());
  expect(app.map.getTerrain()).toBeNull();
  expect(app.map.getPitch()).toBe(0);
  expect(pressed("3D view")).toBe("false");

  await openPicker();
  await toggle("Terrain");
  await press("Escape");
  await toggle("3D view");
  expect(app.map.getZoom()).toBe(16);
});

test("light/dark switch keeps satellite, terrain and traffic layers", async () => {
  const app = await open("/#map=13/50.9413/6.9583", {
    stored: { "map-layers": { base: "satellite", terrain: true, air: true } },
  });
  const layers = ["owm-imagery", "owm-hillshade", "owm-flow-line", "owm-air-stations"];
  await appears(app, ...layers);
  const light = app.map.getStyle().sprite;
  const { happyDOM } = window as unknown as {
    happyDOM: { settings: { device: { prefersColorScheme: string } } };
  };
  const scheme = async (prefersColorScheme: "light" | "dark") => {
    happyDOM.settings.device.prefersColorScheme = prefersColorScheme;
    await act(async () => void window.dispatchEvent(new Event("resize")));
  };
  try {
    await scheme("dark");
    await waitFor(() => expect(document.documentElement.dataset.theme).toBe("dark"));
    expect(app.map.getStyle().sprite).not.toBe(light);
    await appears(app, ...layers);
  } finally {
    await scheme("light");
  }
});
