// @vitest-environment page
import type {
  SignAnswer,
  SignAnswers,
  SignCheck,
  SignChecks,
  StreetPicture,
} from "@openwebmap/shared";
import { expect, test, vi } from "vitest";
import {
  type App,
  act,
  button,
  click,
  openApp,
  type Routes,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";
import { catchDownloads } from "../test/downloads.ts";
import { straightRoutes } from "../test/router.ts";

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
  id: "30@50.70000,6.10000/20",
  way: 1,
  name: "Hauptstraße",
  map: 50,
  sign: 30,
  lngLat: [6.1, 50.7],
  heading: 20,
  road: "_jmtH_lfd@SS",
  last: "2026-08-26",
  photos: 12,
  photo: { ...PHOTO, box: [1000, 500, 1040, 540], size: [4000, 3000], taken: "2026-07-05" },
};
const next: SignCheck = {
  id: "register-2",
  way: 2,
  name: "Kerkstraat",
  map: null,
  sign: 70,
  lngLat: [6.2, 50.7],
  heading: 180,
  road: "_jmtH_lfd@SS",
  last: "2026-03-01",
  edited: "2026-04-02",
};
const checked: SignCheck = { ...next, id: "register-3", way: 3, name: "Schulweg", confirmed: true };
const list = (signs: SignCheck[]): SignChecks => ({
  made: "2026-12-24",
  license: "ODbL 1.0",
  sources: ["Test source (CC BY 4.0)"],
  photographers: [],
  signs,
});
const routes = (signs = [near, next, checked]): Routes => ({
  [LIST]: list(signs),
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
      (f: { properties: { limit: string; state: string } }) =>
        `${f.properties.limit} ${f.properties.state}`,
    );
/** What a person said before, as the app keeps it. */
const said = ({ id, way, name, sign, lngLat, heading }: SignCheck, answer: SignAnswer) => ({
  person: "me",
  answers: [
    { ...{ id, way, name, sign, lngLat, heading, answer }, by: "photo" as const, on: "2026-12-26" },
  ],
});
const stored = (): SignAnswers | undefined =>
  JSON.parse(localStorage.getItem("owm:sign-opinions") ?? "null") ?? undefined;
const answers = () => stored()?.answers.map((a) => `${a.name}: ${a.answer} (${a.by})`);
/** The photo of the open question arrives. */
const seePhoto = async () => {
  const photo = await screen.findByRole("img", { name: "The sign in the street photo" });
  await act(async () => {
    for (const img of photo.querySelectorAll("img")) img.dispatchEvent(new Event("load"));
  });
  return photo;
};
/** Yes, after a look below the sign. */
const yes = async () => {
  await click(screen.getByRole("radio", { name: "Nothing" }));
  await click(button("Yes"));
};
const disabled = (name: string) => (button(name) as HTMLButtonElement).disabled;
const card = () => screen.getByRole("region", { name: "Speed limits to check" });
/** The card's: the notice about live traffic has such a button too, a moment later. */
const tryAgain = () => click(within(card()).getByRole("button", { name: "Try again" }));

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
  await waitFor(() => expect(drawn(app)).toEqual(["30 open", "70 open", "70 confirmed"]));
});

test("turning the phone keeps the sign in view over Directions until the map is moved", async () => {
  const { map } = await openApp("/?dir=6.1,50.7;6.4,50.7&names=A|B&mode=auto", {
    routes: { ...straightRoutes(), ...routes([next]) },
    stored: { "map-layers": { speedSigns: true } },
    now: "2026-03-10T12:00:00Z",
  });
  await waitFor(() => expect(map.moves.some((m) => m.kind === "fitBounds")).toBe(true));
  await tick(1000);
  const [feature] = map.data("owm-signs");
  await act(async () => {
    map.features = [{ ...feature, layer: { id: "owm-signs-hit" } }];
    map.pointer("click", next.lngLat);
  });
  const { happyDOM } = window as unknown as { happyDOM: { setViewport(size: object): void } };
  const resize = async (width: number, height: number, cardHeight: number) => {
    await act(async () => happyDOM.setViewport({ width, height }));
    await act(async () => {
      map.resize();
      // The folded sheet's height reaches the card after MapLibre's resize.
      card().getBoundingClientRect = () => new DOMRect(8, 126, width - 16, cardHeight);
    });
    await tick(1000); // let Directions refit the route if it will
    return map.moves.at(-1)?.options;
  };
  const sideways = await resize(844, 390, 180);
  expect(sideways).toMatchObject({ center: next.lngLat, duration: 0 });
  const upright = await resize(390, 844, 526);
  expect(document.querySelector(".directions-panel.collapsed")).not.toBeNull();
  expect(upright).toMatchObject({ center: next.lngLat, duration: 0 });
  const { top, bottom } = map.getPadding();
  const y = (844 + top - bottom) / 2 + upright.offset[1];
  expect(y).toBeGreaterThan(card().getBoundingClientRect().bottom);
  expect(y).toBeLessThan(844);
  await act(async () => {
    map.resize();
    map.easeTo({ center: near.lngLat });
  });
  await resize(844, 390, 180);
  expect(map.getCenter().toArray()).toEqual(near.lngLat);
});

test("one question after the other, from the nearest; the answers stay here", async () => {
  const app = await open();
  await click(await screen.findByRole("button", { name: "Start" }));
  // the sign, the map, and the photo with its credit
  expect(card().textContent).toContain("Hauptstraße");
  expect(card().textContent).toContain("In 12 photos, last on Aug 26, 2026");
  expect(card().textContent).toContain("for traffic heading north");
  // the photo's own date, not that of the newest one
  expect((await seePhoto()).innerHTML).toContain("/photo.jpg");
  expect(card().textContent).toContain("© Test Author · CC BY-SA 4.0");
  expect(card().textContent).toContain("Jul 5, 2026");
  // the road it is about, as an arrow
  expect(app.map.data("owm-sign-road")).toHaveLength(1);
  const before = app.requests.length;
  await yes();
  expect(answers()).toEqual(["Hauptstraße: right (photo)"]);
  // one person's yes: no more a question for them, but not "confirmed"
  await waitFor(() => expect(drawn(app)).toEqual(["30 said", "70 open", "70 confirmed"]));
  // a register's sign has no photo of its own
  expect(card().textContent).toContain("Kerkstraat");
  expect(card().textContent).toContain("none entered");
  expect(card().textContent).toContain("official sign register");
  expect(card().textContent).toContain("Edited in OpenStreetMap on Apr 2, 2026");
  await click(screen.getByRole("checkbox", { name: /I know this place/ }));
  await click(button("No"));
  expect(card().textContent).toContain("No speed limits left to check.");
  expect(drawn(app)).toEqual(["30 said", "70 confirmed"]);
  expect(app.map.data("owm-sign-road")).toEqual([]);
  // nothing was sent anywhere
  expect(app.requests.slice(before).filter((r) => r.method !== "GET")).toEqual([]);

  await click(button("Undo"));
  expect(card().textContent).toContain("Kerkstraat");
  expect(answers()).toEqual(["Hauptstraße: right (photo)"]);
});

test("Yes and No wait for the photo, or for somebody who knows the place", async () => {
  await open([near, next]);
  await click(await screen.findByRole("button", { name: "Start" }));
  await screen.findByRole("img", { name: "The sign in the street photo" });
  expect([disabled("Yes"), disabled("No"), disabled("Can’t tell")]).toEqual([true, true, false]);
  await seePhoto();
  expect([disabled("Yes"), disabled("No")]).toEqual([true, false]);
  expect(screen.queryByRole("checkbox", { name: /I know this place/ })).toBeNull();
  await yes();
  // no photo here: only what the person knows. The next question asks again
  expect(card().textContent).toContain("Kerkstraat");
  expect(disabled("Yes")).toBe(true);
  await click(screen.getByRole("checkbox", { name: /I know this place/ }));
  await yes();
  expect(answers()).toEqual(["Hauptstraße: right (photo)", "Kerkstraat: right (place)"]);
});

test("Yes needs a look below the sign, and a panel with hours rules it out", async () => {
  await open([near, { ...near, id: "30@50.70100,6.10000/20", way: 5, lngLat: [6.1, 50.701] }]);
  await click(await screen.findByRole("button", { name: "Start" }));
  const choose = (name: RegExp) => click(screen.getByRole("radio", { name }));
  expect(screen.getByRole("group", { name: "What hangs below the sign?" })).toHaveProperty(
    "disabled",
    true,
  );
  await seePhoto();
  expect(disabled("Yes")).toBe(true);
  await choose(/Hours/);
  expect([disabled("Yes"), disabled("No")]).toEqual([true, false]);
  expect(card().textContent).toContain("the answer is no");
  await choose(/Something else/);
  expect(disabled("Yes")).toBe(false);
  await choose(/Hours/);
  await click(button("No"));
  // the next sign is a question of its own
  await seePhoto();
  expect(disabled("Yes")).toBe(true);
  await choose(/Something else/);
  await click(button("Yes"));
  expect(stored()?.answers.map((a) => [a.answer, a.below])).toEqual([
    ["wrong", "limits"],
    ["right", "other"],
  ]);
});

test("answers stay with their sign when a later list has another one on the road", async () => {
  const across: SignCheck = { ...near, id: "30@50.70000,6.10010/200", heading: 200 };
  const again: SignCheck = { ...near, id: "30@50.70003,6.10000/22", lngLat: [6.1, 50.70003] };
  const app = await open([across, again], { "sign-opinions": said(near, "right") });
  await waitFor(() => expect(drawn(app)).toEqual(["30 open", "30 said"]));
});

test("answers the browser has no room for aren't lost: a warning, and all of them in the file", async () => {
  await open([near, next, { ...next, id: "register-4", way: 4 }], {
    "sign-opinions": said(near, "right"),
  });
  const files = catchDownloads();
  const setItem = localStorage.setItem.bind(localStorage);
  const full = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
    if (key === "owm:sign-opinions") throw new DOMException("full", "QuotaExceededError");
    setItem(key, value);
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  for (const n of [2, 3]) {
    await click(screen.getByRole("checkbox", { name: /I know this place/ }));
    await yes();
    expect(screen.getByRole("alert").textContent).toContain("no room for your answers");
    expect(button(`Save answers (${n})`)).not.toBeNull();
  }
  // putting the layer away and back doesn't lose them either
  await click(button("Map layers"));
  const layer = () =>
    within(screen.getByRole("dialog", { name: "Map layers" })).getByRole("button", {
      name: "Speed limits to check",
    });
  await click(layer());
  await click(layer());
  await click(await screen.findByRole("button", { name: "Save answers (3)" }));
  expect(JSON.parse((await files[0]?.blob.text()) ?? "").answers).toHaveLength(3);
  expect(answers()).toHaveLength(1);
  full.mockRestore();
});

test("the warning about lost answers stays when the last question is answered", async () => {
  const app = await open([near]);
  await click(await screen.findByRole("button", { name: "Close" }));
  const setItem = localStorage.setItem.bind(localStorage);
  const full = vi.spyOn(localStorage, "setItem").mockImplementation((key, value) => {
    if (key === "owm:sign-opinions") throw new DOMException("full", "QuotaExceededError");
    setItem(key, value);
  });
  const [feature] = app.map.data("owm-signs");
  await act(async () => {
    app.map.features = [{ ...feature, layer: { id: "owm-signs-hit" } }];
    app.map.pointer("click", near.lngLat);
  });
  await click(screen.getByRole("checkbox", { name: /I know this place/ }));
  await click(button("No"));
  expect(card().textContent).toContain("no room for your answers");
  expect(button("Save answers (1)")).not.toBeNull();
  full.mockRestore();
});

test("a tap that moves the parked car opens no sign", async () => {
  const app = await openApp("/?parked=1", {
    routes: routes(),
    stored: {
      "map-layers": { speedSigns: true },
      parking: { lngLat: [6.101, 50.701], at: "2026-12-26T09:00:00Z" },
    },
  });
  await waitFor(() => expect(drawn(app)).toHaveLength(3));
  const parked = await screen.findByRole("article", { name: "Parked car" });
  await click(within(parked).getByRole("button", { name: "Move" }));
  const [feature] = app.map.data("owm-signs");
  const tap = () =>
    act(async () => {
      app.map.features = [{ ...feature, layer: { id: "owm-signs-hit" } }];
      app.map.pointer("click", near.lngLat);
    });
  await tap();
  expect(JSON.parse(localStorage.getItem("owm:parking") ?? "").lngLat).toEqual(near.lngLat);
  expect(app.$(".sign-facts")).toBeNull();
  await click(within(parked).getByRole("button", { name: "Done" }));
  await tap();
  expect(app.$(".sign-facts")).not.toBeNull();
});

test("one answer stays with one of two signs that look alike", async () => {
  const beside: SignCheck = { ...near, id: "register-9", way: 9, lngLat: [6.1, 50.70008] };
  const app = await open([near, beside]);
  await click(await screen.findByRole("button", { name: "Start" }));
  await seePhoto();
  await yes();
  expect(drawn(app)).toEqual(["30 said", "30 open"]);
  await seePhoto();
  await yes();
  expect(answers()).toHaveLength(2);
  expect(drawn(app)).toEqual(["30 said", "30 said"]);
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
  const app = await open(undefined, { "sign-opinions": said(near, "right") });
  await waitFor(() => expect(drawn(app)).toContain("30 said"));
  const [feature] = app.map.data("owm-signs");
  await act(async () => {
    app.map.features = [{ ...feature, layer: { id: "owm-signs-hit" } }];
    app.map.pointer("click", near.lngLat);
  });
  await waitFor(() => expect(card().textContent).toContain("You said yes."));
  await click(button("Skip"));
  await click(button("Undo"));
  expect(card().textContent).toContain("Hauptstraße");
  expect(answers()).toEqual(["Hauptstraße: right (photo)"]);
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
  await tryAgain();
  await screen.findByRole("img", { name: "The sign in the street photo" });
});

test("the answers can be saved as a file", async () => {
  await open(undefined, { "sign-opinions": said(near, "right") });
  const files = catchDownloads();
  await click(await screen.findByRole("button", { name: "Save answers (1)" }));
  expect(files.map((f) => f.name)).toEqual(["sign-answers.json"]);
  const { saved, ...file } = JSON.parse((await files[0]?.blob.text()) ?? "");
  expect(file).toEqual(said(near, "right"));
  // which of a person's files is the newest
  expect(Date.parse(saved)).toBeGreaterThan(0);
});

test("taking back the only answer can be saved too: it replaces an older file", async () => {
  await open([next, checked]);
  const files = catchDownloads();
  await click(await screen.findByRole("button", { name: "Start" }));
  expect(screen.queryByRole("button", { name: /Save answers/ })).toBeNull();
  await click(screen.getByRole("checkbox", { name: /I know this place/ }));
  await yes();
  await click(button("Undo"));
  await click(button("Save answers (0)"));
  const file = JSON.parse((await files[0]?.blob.text()) ?? "");
  expect(file).toMatchObject({ person: stored()?.person, answers: [] });
  expect(file.person).not.toBe("");
});

test("a list that can't be loaded says so, and is asked for again", async () => {
  let up = false;
  await openApp(HERE, {
    routes: {
      [LIST]: () => (up ? list([near]) : new Response("", { status: 503 })),
    },
    stored: { "map-layers": { speedSigns: true } },
  });
  await screen.findByText("The list of signs can’t be loaded right now.");
  up = true;
  await tryAgain();
  await screen.findByRole("button", { name: "Start" });
  // the list's licence, and whom it is from
  expect(card().textContent).toContain("Test source (CC BY 4.0)");
  expect(within(card()).getByRole("link", { name: "The list" }).getAttribute("href")).toBe(LIST);
  expect(within(card()).getByRole("link", { name: /ODbL/ })).not.toBeNull();
});
