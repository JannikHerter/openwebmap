// @vitest-environment page
import type { SignCheck, SignChecks, StreetPicture } from "@openwebmap/shared";
import { expect, test } from "vitest";
import {
  type App,
  act,
  button,
  click,
  openApp,
  type Routes,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import { catchDownloads } from "../test/downloads.ts";

const LIST = "/tiles/speed-signs.json";
const PHOTO = {
  collection: "c0000000-0000-4000-8000-000000000000",
  id: "a0000000-0000-4000-8000-000000000001",
};
const picture: StreetPicture = {
  ...PHOTO,
  lngLat: [6.1, 50.7],
  url: "/photo.jpg",
  panorama: false,
  author: "Test Author",
  license: "CC BY-SA 4.0",
  source: "Panoramax",
  sourceUrl: "https://example.org/pic",
};
const near: SignCheck = {
  way: 1,
  name: "Hauptstraße",
  map: 50,
  sign: 30,
  lngLat: [6.1, 50.7],
  heading: 20,
  last: "2026-08-26",
  photos: 12,
  photo: { ...PHOTO, box: [1000, 500, 1040, 540], size: [4000, 3000] },
};
const next: SignCheck = {
  way: 2,
  name: "Kerkstraat",
  map: null,
  sign: 70,
  lngLat: [6.2, 50.7],
  heading: 180,
  last: "2026-03-01",
};
const checked: SignCheck = { ...next, way: 3, name: "Schulweg", confirmed: true };
const routes = (signs = [near, next, checked]): Routes => ({
  [LIST]: { made: "2026-12-24", signs } satisfies SignChecks,
  [`/api/places/v1/street/${PHOTO.collection}/${PHOTO.id}`]: { picture },
});
const HERE = "/#map=14/50.7/6.1";
const open = (signs?: SignCheck[], stored = {}) =>
  openApp(HERE, {
    routes: routes(signs),
    stored: { "map-layers": { speedSigns: true }, ...stored },
  });

const drawn = ({ map }: App) =>
  map
    .data("owm-signs")
    .map(
      (f: { properties: { id: string; right: boolean } }) =>
        `${f.properties.id}${f.properties.right ? " checked" : ""}`,
    );
const answers = () => JSON.parse(localStorage.getItem("owm:sign-answers") ?? "{}");
const card = () => screen.getByRole("region", { name: "Speed limits to check" });

test("the layer is offered only where the server has the list", async () => {
  const without = await openApp(HERE, {
    routes: { [LIST]: () => new Response(null, { status: 204 }) },
  });
  await click(button("Map layers"));
  await waitFor(() => expect(without.asked(LIST)).toHaveLength(1));
  expect(screen.queryByRole("button", { name: "Speed limits to check" })).toBeNull();

  const app = await openApp(HERE, { routes: routes() });
  await click(button("Map layers"));
  await click(await screen.findByRole("button", { name: "Speed limits to check" }));
  await waitFor(() => expect(drawn(app)).toEqual(["1 30", "2 70", "3 70 checked"]));
});

test("one question after the other, from the nearest; the answers stay here", async () => {
  const app = await open();
  await click(await screen.findByRole("button", { name: "Start" }));
  // the sign, the map, and the photo with its credit
  expect(card().textContent).toContain("Hauptstraße");
  expect(card().textContent).toContain("In 12 photos, last on Aug 26, 2026");
  expect(card().textContent).toContain("for traffic heading north");
  await waitFor(() => expect(card().textContent).toContain("© Test Author · CC BY-SA 4.0"));
  expect(screen.getByRole("img", { name: "The sign in the street photo" }).innerHTML).toContain(
    "/photo.jpg",
  );
  const before = app.requests.length;
  await click(button("Yes"));
  expect(answers()).toEqual({ "1 30": "right" });
  await waitFor(() => expect(drawn(app)).toContain("1 30 checked"));
  // a register's sign has no photo of its own
  expect(card().textContent).toContain("Kerkstraat");
  expect(card().textContent).toContain("none entered");
  expect(card().textContent).toContain("official sign register");
  await click(button("No"));
  expect(card().textContent).toContain("No speed limits left to check.");
  expect(drawn(app)).toEqual(["1 30 checked", "3 70 checked"]);
  // nothing was sent anywhere
  expect(app.requests.slice(before).filter((r) => r.method !== "GET")).toEqual([]);

  await click(button("Undo"));
  expect(card().textContent).toContain("Kerkstraat");
  expect(answers()).toEqual({ "1 30": "right" });
});

test("a dot on a measured road opens the sign, not the road's popup", async () => {
  const app = await open();
  await waitFor(() => expect(drawn(app)).toHaveLength(3));
  const [feature] = app.map.data("owm-signs");
  await act(async () => {
    app.map.features = ["owm-flow-line", "owm-signs-hit"].map((id) => ({
      ...feature,
      layer: { id },
    }));
    app.map.pointer("click", near.lngLat);
  });
  expect(card().textContent).toContain("Hauptstraße");
  expect(app.$(".traffic-popup")).toBeNull();
});

test("on a phone a tapped sign puts a place's sheet down, but keeps the cards at home", async () => {
  const collapsed = async (url: string) => {
    const app = await openApp(url, {
      routes: routes(),
      stored: { "map-layers": { speedSigns: true } },
      mobile: true,
    });
    await waitFor(() => expect(drawn(app)).toHaveLength(3));
    const [feature] = app.map.data("owm-signs");
    await act(async () => {
      app.map.features = [{ ...feature, layer: { id: "owm-signs-hit" } }];
      app.map.pointer("click", near.lngLat);
    });
    expect(card().textContent).toContain("Hauptstraße");
    return app.$(".panel.collapsed") !== null;
  };
  expect(await collapsed(HERE)).toBe(false);
  expect(await collapsed("/?place=6.1,50.7&name=Test")).toBe(true);
  // the sign's street photos leave it down too
  await click(within(card()).getByRole("button", { name: "Street photos" }));
  const viewer = await screen.findByRole("dialog", { name: "Street photos" });
  await click(within(viewer).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Street photos" })).toBeNull());
  expect(document.querySelector(".panel.collapsed")).not.toBeNull();
});

test("the start card goes away, the dots stay", async () => {
  const app = await open();
  await screen.findByRole("button", { name: "Start" });
  await click(button("Close"));
  expect(screen.queryByRole("region", { name: "Speed limits to check" })).toBeNull();
  expect(drawn(app)).toHaveLength(3);
});

test("a tap opens a sign; skipping and undoing keep an answer given before", async () => {
  const app = await open(undefined, { "sign-answers": { "1 30": "right" } });
  await waitFor(() => expect(drawn(app)).toContain("1 30 checked"));
  const [feature] = app.map.data("owm-signs");
  await act(async () => {
    app.map.features = [{ ...feature, layer: { id: "owm-signs-hit" } }];
    app.map.pointer("click", near.lngLat);
  });
  await waitFor(() => expect(card().textContent).toContain("Already checked"));
  await click(button("Skip"));
  await click(button("Undo"));
  expect(card().textContent).toContain("Hauptstraße");
  expect(answers()).toEqual({ "1 30": "right" });
});

test("a photo that doesn't load says so, and is asked for again", async () => {
  let up = false;
  await openApp(HERE, {
    routes: {
      ...routes(),
      [`/api/places/v1/street/${PHOTO.collection}/${PHOTO.id}`]: () =>
        up ? { picture } : new Response("", { status: 502 }),
    },
    stored: { "map-layers": { speedSigns: true } },
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  await screen.findByText("The photo can’t be loaded.");
  up = true;
  await click(button("Try again"));
  await screen.findByRole("img", { name: "The sign in the street photo" });
});

test("the answers can be saved as a file", async () => {
  await open(undefined, { "sign-answers": { "1 30": "right" } });
  const files = catchDownloads();
  await click(await screen.findByRole("button", { name: "Save answers (1)" }));
  expect(files.map((f) => f.name)).toEqual(["sign-answers.json"]);
  expect(JSON.parse((await files[0]?.blob.text()) ?? "")).toEqual({ "1 30": "right" });
});

test("a list that can't be loaded says so, and is asked for again", async () => {
  let up = false;
  await openApp(HERE, {
    routes: {
      [LIST]: () =>
        up ? { made: "2026-12-24", signs: [near] } : new Response("", { status: 503 }),
    },
    stored: { "map-layers": { speedSigns: true } },
  });
  await screen.findByText("The list of signs can’t be loaded right now.");
  up = true;
  await click(button("Try again"));
  await screen.findByRole("button", { name: "Start" });
});
