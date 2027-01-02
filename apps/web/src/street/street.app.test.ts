// @vitest-environment page
import type { StreetLink, StreetPicture } from "@openwebmap/shared";
import { expect, test, vi } from "vitest";
import {
  act,
  button,
  change,
  click,
  type FakeFeature,
  later,
  openApp,
  press,
  type Routes,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";

const C = "c0000000-0000-4000-8000-000000000000";
const STREET = "/api/places/v1/street";
const DOM: [number, number] = [6.9583, 50.9413];

/** Picture n, that many metres north and east of the place. */
const link = (n: number, north = 0, east = 0): StreetLink => ({
  collection: C,
  id: `a0000000-0000-4000-8000-00000000000${n}`,
  lngLat: [DOM[0] + east / 70_150, DOM[1] + north / 111_320],
});
const at = ({ collection, id }: Pick<StreetLink, "collection" | "id">) =>
  `${STREET}/${collection}/${id}`;

const flat = (ref: StreetLink, rest: Partial<StreetPicture> = {}): StreetPicture => ({
  ...ref,
  url: `/photo-${ref.id.at(-1)}.jpg`,
  panorama: false,
  takenAt: "2025-06-01T10:00:00Z",
  license: "CC BY-SA 4.0",
  source: "Panoramax",
  sourceUrl: "https://example.org/pic",
  ...rest,
});
const pano = (ref: StreetLink, rest: Partial<StreetPicture> = {}) =>
  flat(ref, { panorama: true, azimuth: 0, ...rest });

/** Opens the place's street photos: these pictures, the first one the nearest. */
async function openViewer(
  pictures: StreetPicture[],
  { routes, webgl = true }: { routes?: Routes; webgl?: boolean } = {},
) {
  const app = await openApp(`/?place=${DOM}&name=K%C3%B6lner%20Dom`, {
    now: "2026-01-01T12:00:00Z",
    routes: {
      ...routes,
      [STREET]: { picture: pictures[0] ?? null },
      ...Object.fromEntries(pictures.map((picture) => [at(picture), { picture }])),
      "/photo-*": new Response("jpg"),
    },
  });
  if (webgl) stubSphere();
  await click(button("Street photos"));
  const dialog = screen.getByRole<HTMLDialogElement>("dialog", { name: "Street photos" });
  return { ...app, dialog, inside: within(dialog) };
}

/** Browsers hide the dialog at once but queue its close event. happy-dom fires it inline. */
function deferClose(dialog: HTMLDialogElement) {
  vi.spyOn(dialog, "close").mockImplementationOnce(() => {
    dialog.open = false;
  });
  return () => act(async () => void dialog.dispatchEvent(new Event("close")));
}

/**
 * What the 360° viewer needs from a browser: a WebGL that takes everything, images that load.
 * What it draws, only a browser shows (e2e/features.e2e.ts).
 */
function stubSphere() {
  const previews: string[] = [];
  const context = new Proxy(
    { getParameter: () => 8192, getShaderParameter: () => true, getProgramParameter: () => true },
    { get: (known: Record<string, unknown>, name: string) => known[name] ?? (() => ({})) },
  );
  const { getContext } = HTMLCanvasElement.prototype;
  vi.spyOn(HTMLCanvasElement.prototype, "getContext").mockImplementation(function (
    this: HTMLCanvasElement,
    kind: string,
  ) {
    return kind === "webgl" ? context : getContext.call(this, kind as "2d");
  } as typeof getContext);
  // the tiles in view depend on its shape
  vi.spyOn(HTMLCanvasElement.prototype, "clientWidth", "get").mockReturnValue(600);
  vi.spyOn(HTMLCanvasElement.prototype, "clientHeight", "get").mockReturnValue(400);
  vi.stubGlobal(
    "Image",
    class {
      naturalWidth = 2048;
      naturalHeight = 1024;
      onload?: () => void;
      set src(url: string) {
        if (url) {
          previews.push(url);
          setTimeout(() => this.onload?.());
        }
      }
    },
  );
  vi.stubGlobal("createImageBitmap", async () => ({ close() {} }));
  return previews;
}

test("the nearest picture opens, and one steps through its sequence", async () => {
  const [first, second] = [link(1), link(2)];
  const pending = later();
  const { dialog, inside, asked } = await openViewer(
    [flat(first, { next: second, author: "Test Author" })],
    { routes: { [at(second)]: () => pending.promise } },
  );
  const photo = await inside.findByRole("img", { name: "Street view: Kölner Dom" });
  expect(photo.getAttribute("src")).toBe("/photo-1.jpg");
  expect(asked(STREET)[0]?.search).toBe("?lat=50.941300&lon=6.958300");
  expect(dialog.textContent).toContain("© Test Author · CC BY-SA 4.0 · Panoramax");
  // the licence links to its text (CC BY-SA asks for it), the rest to the picture's page
  expect(inside.getByRole("link", { name: "CC BY-SA 4.0" }).getAttribute("href")).toBe(
    "https://creativecommons.org/licenses/by-sa/4.0/",
  );
  expect(inside.getByRole("link", { name: /Panoramax$/ }).getAttribute("href")).toBe(
    "https://example.org/pic",
  );
  const step = (name: string) => inside.getByRole<HTMLButtonElement>("button", { name });
  expect(step("Previous photo").getAttribute("aria-disabled")).toBe("true");
  await click(step("Next photo"));
  expect(step("Next photo").getAttribute("aria-disabled")).toBe("true");
  await click(step("Next photo"));
  await press("ArrowRight", step("Next photo"));
  expect(asked(at(second))).toHaveLength(1);
  await pending.resolve({ picture: flat(second, { prev: first, author: "Second Author" }) });
  await waitFor(() => expect(dialog.textContent).toContain("Second Author"));
  expect(step("Next photo").getAttribute("aria-disabled")).toBe("true");
  expect(step("Previous photo").getAttribute("aria-disabled")).toBe("false");
  await click(step("Close"));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("the date picker keeps the arrow keys that step through flat photos", async () => {
  const [prev, here, next] = [link(1, -6), link(2), link(3, 6)];
  const older = flat(link(4), { takenAt: "2023-04-01T10:00:00Z" });
  const { inside, asked } = await openViewer([
    flat(here, { prev, next, related: [older] }),
    flat(prev),
    flat(next),
    older,
  ]);
  const date = await inside.findByRole<HTMLSelectElement>("combobox", {
    name: "Date of the photo",
  });
  await press("ArrowLeft", date);
  await press("ArrowRight", date);
  expect(asked(at(prev))).toHaveLength(0);
  expect(asked(at(next))).toHaveLength(0);
  await change(date, "Apr 2023");
  expect(asked(at(older))).toHaveLength(1);
});

test("on resize the map stays with the photo until the place sheet opens again", async () => {
  const picture = flat(link(1, 60));
  const { map, $ } = await openApp(`/?place=${DOM}&name=Dom`, {
    now: "2026-01-01T12:00:00Z",
    mobile: true,
    routes: { [STREET]: { picture } },
  });
  await click(button("Street photos"));
  await waitFor(() => expect($(".street-marker")).not.toBeNull());
  await act(async () => void map.jumpTo({ center: picture.lngLat, zoom: 20 }));
  const resize = async () => {
    await act(async () => void window.dispatchEvent(new Event("resize")));
    await tick(1000);
  };
  await resize();
  expect(map.getCenter().toArray()).toEqual(picture.lngLat);
  await click(button("Show the panel"));
  await resize();
  expect(map.getCenter().toArray()).toEqual(DOM);
});

test("a place without street photos says so", async () => {
  const { inside } = await openViewer([]);
  await inside.findByText(/No street photos near this place yet\./);
});

test("a place's photos can reopen before the close event from Escape", async () => {
  const { dialog, inside, $ } = await openViewer([flat(link(1))]);
  await inside.findByRole("img");
  const fireClose = deferClose(dialog);
  await press("Escape", dialog);
  expect(dialog.open).toBe(false);
  await click(button("Street photos"));
  await fireClose();
  expect($(".street-dialog[open]")).not.toBeNull();
  await waitFor(() => expect($(".street-dialog img")?.getAttribute("src")).toBe("/photo-1.jpg"));
});

test("one walks through 360° pictures, the next one ready before the tap", async () => {
  const [here, north] = [link(1), link(2, 6)];
  // the same spot on another date
  const older: StreetLink = { ...link(3, 1), takenAt: "2023-04-01T10:00:00Z" };
  const { $, $$, dialog, inside, asked } = await openViewer([
    pano(here, { next: north, related: [older] }),
    pano(north, { prev: here, author: "North" }),
    pano(older, { takenAt: "2023-04-01T10:00:00Z" }),
  ]);
  const sphere = await inside.findByRole("img", { name: "Street view: Kölner Dom" });
  expect(sphere.matches("canvas.street-sphere")).toBe(true);
  expect(dialog.textContent).toContain("arrows on the ground to walk");
  // the map marks where one stands and which way one looks
  expect($$(".street-marker")).toHaveLength(1);
  expect($(".street-marker.no-heading")).toBeNull();
  // one arrow per way: north along the sequence (the older picture is the same spot)
  expect($$(".street-arrow").map((el) => el.getAttribute("aria-label"))).toEqual([
    "Walk north, 6 m",
  ]);

  // looked up and loaded while one still looks at the first
  await tick(400);
  await waitFor(() => expect(asked("/photo-2.jpg")).toHaveLength(1));
  expect(dialog.textContent).not.toContain("© North");
  await click(inside.getByRole("button", { name: "Walk north, 6 m" }));
  await inside.findByRole("button", { name: "Walk south, 6 m" });
  expect(dialog.textContent).toContain("© North · CC BY-SA 4.0");
  expect(asked(at(north))).toHaveLength(1);

  // ↓ walks back, the way one came
  await press("ArrowDown", sphere);
  await inside.findByRole("button", { name: "Walk north, 6 m" });

  const date = inside.getByRole<HTMLSelectElement>("combobox", { name: "Date of the photo" });
  expect([...date.options].map((o) => o.text)).toEqual(["Jun 2025", "Apr 2023"]);
  await change(date, "Apr 2023");
  await waitFor(() => expect(dialog.textContent).toContain("Apr 2023"));
  expect(asked(at(older))).toHaveLength(1);

  await press("Escape", document.body);
  expect(screen.queryByRole("dialog")).toBeNull();
  expect($(".street-marker")).toBeNull();
  expect($(".place-card")).not.toBeNull();
});

test("the date picker stays focusable while the selected photo loads", async () => {
  const recent = flat(link(1));
  const older = flat(link(2), { takenAt: "2023-04-01T10:00:00Z", related: [recent] });
  const pending = later();
  const { inside } = await openViewer([{ ...recent, related: [older] }], {
    routes: { [at(older)]: () => pending.promise },
  });
  const date = await inside.findByRole<HTMLSelectElement>("combobox", {
    name: "Date of the photo",
  });
  date.focus();
  await change(date, "Apr 2023");
  // Browsers drop focus when the select itself is disabled.
  expect(date.disabled).toBe(false);
  expect([...date.options].every((option) => option.disabled)).toBe(true);
  await pending.resolve({ picture: older });
  expect(document.activeElement).toBe(date);
  expect(date.value).toBe(older.id);
  expect([...date.options].some((option) => option.disabled)).toBe(false);
});

test("walking on across the view, the next picture along the street is fetched ahead", async () => {
  // a street eastwards, 10 m south of the place: one looks north, the arrows are at the side
  const refs = [0, 1, 2, 3].map((n) => link(n, -10, n * 6));
  const { inside, asked } = await openViewer(
    refs.slice(0, 3).map((ref, n) => pano(ref, { next: refs[n + 1] as StreetLink })),
  );
  await click(await inside.findByRole("button", { name: "Walk east, 6 m" }));
  await tick(400);
  await waitFor(() => expect(asked("/photo-2.jpg")).toHaveLength(1));
});

test("a Commons 360° picture is credited, and has no heading", async () => {
  const { azimuth: _, ...picture } = pano({
    collection: "commons",
    id: "203922931",
    lngLat: DOM,
  });
  const { $, $$, dialog, inside } = await openViewer([
    { ...picture, author: "eserte", source: "Wikimedia Commons" },
  ]);
  await inside.findByRole("img", { name: "Street view: Kölner Dom" });
  expect(dialog.textContent).toContain("© eserte · CC BY-SA 4.0 · Wikimedia Commons");
  expect(dialog.textContent).toContain("360° photo, drag to look around");
  expect($$(".street-arrow")).toEqual([]);
  // Commons knows no camera heading: a dot on the map, no view cone
  expect($(".street-marker.no-heading")).not.toBeNull();
});

test("without WebGL a 360° picture is shown flat, with buttons to its neighbours", async () => {
  const { $, inside } = await openViewer([pano(link(1), { next: link(2, 6) })], { webgl: false });
  await waitFor(() => expect($(".street-pano img")?.getAttribute("src")).toBe("/photo-1.jpg"));
  expect($(".street-sphere, .street-arrow")).toBeNull();
  const next = inside.getByRole("button", { name: "Next photo" });
  expect(next.getAttribute("aria-disabled")).toBe("false");
});

test("a sharp tile the server is too busy for is asked for once more, and nothing is fetched ahead", async () => {
  const [here, next] = [link(1), link(2, 6)];
  const tiles = `${at(here)}/tiles/*`;
  const times = new Map<string, number>();
  const { asked } = await openViewer(
    [pano(here, { tiles: { cols: 8, rows: 4 }, next }), pano(next, { prev: here })],
    {
      routes: {
        // the first tile asked for is always refused, the second one doesn't exist
        [tiles]: (_, { pathname }) => {
          times.set(pathname, (times.get(pathname) ?? 0) + 1);
          const [busy, missing] = [...times.keys()];
          if (pathname === busy)
            return new Response("", { status: 503, headers: { "retry-after": "1" } });
          return new Response("png", { status: pathname === missing ? 404 : 200 });
        },
      },
    },
  );
  await tick(400);
  await waitFor(() => expect(times.size).toBeGreaterThan(2));
  await waitFor(() => expect(asked(at(next))).toHaveLength(1));
  expect(Math.max(...times.values())).toBe(1);
  await tick(1100);
  await waitFor(() => expect([...times.values()][0]).toBe(2));
  await tick(10_000);
  // only that one, and not over and over
  expect([...times.values()]).toEqual([2, ...Array(times.size - 1).fill(1)]);
  expect(asked("/photo-2.jpg")).toEqual([]);
});

test("a panorama dot opens before its side streets and dates, without losing a turn", async () => {
  const here = pano(link(1), { author: "At the corner", next: link(2, 6) });
  const details = later();
  const { map, asked } = await openApp(`/#map=16/${DOM[1]}/${DOM[0]}`, {
    now: "2026-01-01T12:00:00Z",
    stored: { "map-layers": { streetPhotos: true } },
    routes: {
      [`${STREET}/viewpoints`]: { pictures: [here] },
      [at(here)]: () => details.promise,
      [`${at(here)}/tiles/*`]: new Response("png"),
    },
  });
  const previews = stubSphere();
  await waitFor(() => expect(map.data("owm-street-viewpoints")).toHaveLength(1));
  map.features = [
    { ...map.data("owm-street-viewpoints")[0], layer: { id: "owm-street-picture-hit" } },
  ];
  await act(async () => map.pointer("click", DOM));
  const dialog = screen.getByRole("dialog", { name: "Street photos" });
  const inside = within(dialog);
  expect(previews).toContain(here.url);
  expect(dialog.textContent).toContain("© At the corner · CC BY-SA 4.0 · Panoramax");
  await press("ArrowRight", inside.getByRole("img"));
  const north = () => inside.getByRole("button", { name: "Walk north, 6 m" }).style.transform;
  expect(north()).toContain("rotate(-15deg)");
  await tick(400);
  expect(asked(at(link(2)))).toEqual([]);
  const started = previews.length;
  const older = { ...link(3, 1), takenAt: "2023-04-01T10:00:00Z" };
  await details.resolve({
    picture: { ...here, related: [older, link(4, 0, 6)], tiles: { cols: 8, rows: 4 } },
  });
  expect(inside.getByRole("combobox").textContent).toContain("Apr 2023");
  expect(inside.getByRole("button", { name: "Walk east, 6 m" })).toBeDefined();
  expect(north()).toContain("rotate(-15deg)");
  await tick(400);
  expect(asked(`${at(here)}/tiles/*`)).not.toHaveLength(0);
  expect(previews).toHaveLength(started);
});

test("each dot on the map opens its own photo, a line the nearest one", async () => {
  const SEARCH = `${STREET}/viewpoints`;
  const found = [
    pano({ collection: "commons", id: "7", lngLat: DOM }, { source: "Wikimedia Commons" }),
    flat({ collection: "sequence", id: "8", lngLat: [DOM[0] + 0.0001, DOM[1]] }),
  ];
  // only in the coverage tile, which knows no more than its ids
  const far = flat(link(3, 60), { author: "From the tile" });
  const tile = later();
  const nearest = flat(link(4), { author: "Nearest" });
  let answer = later();
  const app = await openApp(`/#map=15/${DOM[1]}/${DOM[0]}`, {
    stored: { "map-layers": { streetPhotos: true } },
    routes: {
      [SEARCH]: () => answer.promise,
      [STREET]: { picture: nearest },
      [at(far)]: () => tile.promise,
      "/photo-*": new Response("jpg"),
    },
  });
  const { map, asked, $ } = app;
  await waitFor(() => expect(map.getLayer("owm-street-pictures")).toBeDefined());
  const dots = () => map.data("owm-street-viewpoints").map((f) => f.properties.id);
  const zoom = (to: number) => act(async () => void map.jumpTo({ zoom: to }));

  // from zoom 16, once per area, with a rounded place; no photo is loaded for a dot
  expect(asked(SEARCH)).toEqual([]);
  await zoom(16.5);
  await zoom(17);
  expect(asked(SEARCH).map((url) => url.search)).toEqual(["?lat=50.941&lon=6.958&close=0"]);
  await answer.resolve({ pictures: found });
  await waitFor(() => expect(dots()).toEqual(["7", "8"]));
  expect(asked("/photo-*")).toEqual([]);

  // a search that fails says nothing about the photos there: the dots stay
  answer = later();
  await zoom(18);
  await answer.resolve(new Response("", { status: 502 }));
  expect(asked(SEARCH)).toHaveLength(2);
  expect(dots()).toEqual(["7", "8"]);

  const dot = (layer: string, lngLat: [number, number], properties: object): FakeFeature => ({
    layer: { id: layer },
    geometry: { type: "Point", coordinates: lngLat },
    properties: { ...properties },
  });
  const tap = async (lngLat: [number, number], ...drawn: FakeFeature[]) => {
    await act(async () => {
      map.features = drawn;
      map.pointer("click", lngLat);
    });
    return screen.findByRole<HTMLDialogElement>("dialog", { name: "Street photos" });
  };
  const checkAndClose = async (dialog: HTMLDialogElement, credit: string) => {
    await waitFor(() => expect(dialog.textContent).toContain("CC BY-SA 4.0"));
    expect(dialog.textContent).toContain(credit);
    await click(within(dialog).getByRole("button", { name: "Close" }));
  };
  const both = found.map((p) => dot("owm-street-picture-hit", p.lngLat, { id: p.id }));
  await checkAndClose(await tap(DOM, ...both), "Wikimedia Commons");
  const searched = await tap(found[1]?.lngLat as [number, number], ...both);
  const fireClose = deferClose(searched);
  await checkAndClose(searched, "Panoramax");
  expect(searched.open).toBe(false);

  // The next dot has already requested its picture when the first dialog's close arrives.
  const ids = { id: far.id, first_sequence: far.collection, type: "flat" };
  const next = await tap(far.lngLat, dot("owm-street-tile-picture-hit", far.lngLat, ids));
  expect(next.open).toBe(true);
  expect(asked(at(far))).not.toHaveLength(0);
  await fireClose();
  await tile.resolve({ picture: far });
  expect($(".street-dialog[open]")).toBe(next);
  await checkAndClose(next, "© From the tile");
  expect(asked(STREET)).toEqual([]);
  const line = { type: "LineString", coordinates: [DOM, far.lngLat] };
  await checkAndClose(
    await tap(DOM, { layer: { id: "owm-street-hit" }, geometry: line, properties: {} }),
    "© Nearest",
  );
  expect(asked(STREET)[0]?.search).toBe("?lat=50.941300&lon=6.958300");
  expect($(".place-card")).toBeNull();
});
