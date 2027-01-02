// @vitest-environment page
import { expect, test } from "vitest";
import {
  box,
  click,
  fill,
  later,
  openApp,
  option,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";
import { askedRouter, stopsOf, straightRoutes } from "../test/router.ts";

type Found = { at: [number, number]; properties: object };
/** An answer of the search service. */
const found = (...places: Found[]) => ({
  type: "FeatureCollection",
  features: places.map(({ at, properties }) => ({
    type: "Feature",
    geometry: { type: "Point", coordinates: at },
    properties,
  })),
});

test("a translated card shows the local name below the heading, also from a link in another language", async () => {
  const zoo = { osm_type: "W", osm_id: 9393789, osm_key: "tourism", osm_value: "zoo" };
  const link = "/?place=13.3392306,52.5084494&name=Berlin+Zoo&osm=w9393789";
  const routes = {
    "/api/search/api": (_: Request, { searchParams }: URL) =>
      found({
        at: [13.3392306, 52.5084494],
        properties:
          searchParams.get("lang") === "en"
            ? { ...zoo, name: "Berlin Zoo", local_name: "Zoo Berlin" }
            : { ...zoo, name: "Zoo Berlin" },
      }),
  };
  // The link keeps its title when the recipient's search already answers in German.
  for (const language of ["en", "de"]) {
    const { $, asked } = await openApp(link, { stored: { language }, routes });
    expect(asked("/api/search/api")[0]?.searchParams.get("lang")).toBe(language);
    const header = within($(".place-header") as HTMLElement);
    expect(await header.findByText("Zoo Berlin")).toBeTruthy();
    expect(header.getByRole("heading").textContent).toBe("Berlin Zoo");
  }
});

test("a museum's card shows its mapped price and links the venue's website for the current ones", async () => {
  const { $ } = await openApp(
    "/?place=6.366284,49.470858&name=European+Museum+Schengen&osm=n869314749",
    {
      routes: {
        "/api/search/api": found({
          at: [6.3662837, 49.4708581],
          properties: {
            osm_type: "N",
            osm_id: 869314749,
            osm_key: "tourism",
            osm_value: "museum",
            name: "European Museum Schengen",
            extra: {
              fee: "yes",
              charge: "5 EUR",
              website: "https://www.visitschengen.lu/the-museum/",
            },
          },
        }),
      },
    },
  );
  const details = within($(".place-card") as HTMLElement);
  const prices = await details.findByRole("link", { name: "Check prices at visitschengen.lu" });
  expect(prices.getAttribute("href")).toBe("https://www.visitschengen.lu/the-museum/");
  const row = prices.closest("li");
  expect(row?.textContent).toContain("Paid admission · 5 EUR · OpenStreetMap");
  expect(row?.textContent).toContain("Prices and discounts may vary.");
});

test("a card asks for the pictures of all of an object's panoramax keys", async () => {
  // Lintbos (Belgium): MapComplete put its pictures under panoramax:0 … only
  const { asked } = await openApp("/?place=4.384989,50.947976&name=Lintbos&osm=w5", {
    routes: {
      "/api/search/api": found({
        at: [4.3849886, 50.9479759],
        properties: {
          osm_type: "W",
          osm_id: 5,
          osm_key: "leisure",
          osm_value: "nature_reserve",
          name: "Lintbos",
          extra: {
            "panoramax:0": "265f061a-4907-4be8-acd9-2a1ff5889869",
            "panoramax:1": "ca2da654-93cb-4a46-8649-7ef757c4656c",
          },
        },
      }),
      "/api/places/v1/media": { photos: [] },
    },
  });
  await waitFor(() =>
    expect(asked("/api/places/v1/media").at(-1)?.searchParams.get("panoramax")).toBe(
      "265f061a-4907-4be8-acd9-2a1ff5889869;ca2da654-93cb-4a46-8649-7ef757c4656c",
    ),
  );
});

test("an airport is found by its code and lists its terminals", async () => {
  const place = (id: number, name: string, value: string, at: [number, number], rest = {}) => ({
    at,
    properties: {
      osm_type: "W",
      osm_id: id,
      osm_key: value === "city" ? "place" : "aeroway",
      osm_value: value,
      type: value === "city" ? "city" : "house",
      name,
      city: "Frankfurt am Main",
      countrycode: "DE",
      ...rest,
    },
  });
  const airport = place(910001, "Frankfurt Airport", "aerodrome", [8.5552, 50.0244], {
    extent: [8.4878, 50.0531, 8.6018, 49.9957],
    extra: { iata: "FRA", icao: "EDDF" },
  });
  const city = place(910002, "Frankfurt am Main", "city", [8.68, 50.11]);
  const { $ } = await openApp("/", {
    now: "2026-03-10T12:00:00Z",
    routes: {
      "/api/search/api": (_, { searchParams }) =>
        found(searchParams.get("osm_tag") ? airport : city),
      "/api/search/reverse": (_, { searchParams }) =>
        searchParams.get("osm_tag") !== "aeroway:terminal"
          ? found()
          : found(
              place(910011, "AIRail Terminal", "terminal", [8.5677, 50.0471]),
              // airside: no button
              place(910015, "Flugsteig A", "terminal", [8.5677, 50.0471]),
              place(910012, "Terminal 2", "terminal", [8.5865, 50.0517]),
              place(910013, "Terminal 1", "terminal", [8.5733, 50.0506]),
              // another airfield's, outside the airport
              place(910014, "Terminal Egelsbach", "terminal", [8.64, 49.96]),
            ),
    },
  });
  await fill(box("Search places and addresses"), "FRA");
  await tick(500);
  await waitFor(() =>
    expect(screen.getAllByRole("option").map((o) => o.textContent)).toEqual([
      expect.stringContaining("Frankfurt Airport"),
      expect.stringMatching(/^Frankfurt am Main/),
      expect.stringContaining("Add a missing place"),
    ]),
  );
  await click(screen.getAllByRole("option")[0]);
  const heading = () => $(".place-card h2")?.textContent;
  await waitFor(() => expect(heading()).toBe("Frankfurt Airport"));
  expect($(".place-card")?.textContent).toContain("Airport · FRA");
  const terminals = within(await screen.findByRole("region", { name: "Terminals" }));
  expect(terminals.getAllByRole("button").map((b) => b.textContent)).toEqual([
    "Terminal 1",
    "Terminal 2",
    "AIRail Terminal",
  ]);
  await click(terminals.getAllByRole("button")[0]);
  await waitFor(() => expect(heading()).toBe("Terminal 1"));
});

test("Directions at Frankfurt Airport lets me choose a terminal even while the list loads", async () => {
  const pending = later<void>();
  const terminal = (id: number, name: string, at: [number, number]) => ({
    at,
    properties: { osm_type: "W", osm_id: id, osm_key: "aeroway", osm_value: "terminal", name },
  });
  const app = await openApp(
    "/?place=8.5552003,50.0244126&name=Frankfurt+Airport&cat=aeroway%3Daerodrome",
    {
      position: [8.663, 50.107],
      routes: {
        ...straightRoutes(),
        "/api/search/reverse": async (_, { searchParams }) => {
          if (searchParams.get("osm_tag") !== "aeroway:terminal") return found();
          await pending.promise;
          return found(
            terminal(1, "Terminal 1", [8.5733387, 50.0506146]),
            terminal(2, "Terminal 2", [8.5857784, 50.0518729]),
            terminal(3, "Pier J", [8.5739211, 50.0311572]),
          );
        },
      },
    },
  );
  await click(within(screen.getByRole("article")).getByRole("button", { name: "Directions" }));
  const dialog = within(screen.getByRole("dialog", { name: "Choose a terminal" }));
  expect(dialog.getByRole("status").textContent).toBe("Loading…");
  await pending.resolve();
  expect(dialog.queryByRole("button", { name: "Pier J" })).toBeNull();
  await click(await dialog.findByRole("button", { name: "Terminal 2" }));
  await waitFor(() => expect(box("Destination").value).toBe("Terminal 2"));
  await click(box("Start"));
  await click(await option("Your location"));
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  expect(stopsOf((await askedRouter(app))[0])).toEqual([
    [8.663, 50.107],
    [8.5857784, 50.0518729],
  ]);
});

test("when the terminal lookup fails the airport point is still an explicit choice", async () => {
  const { $ } = await openApp(
    "/?place=8.5552,50.0244&name=Frankfurt+Airport&cat=aeroway%3Daerodrome",
    {
      mobile: true,
      routes: { "/api/search/reverse": new Response("", { status: 503 }) },
    },
  );
  // The search bar stays visible when the sheet hides the card and everything in it.
  await click(screen.getByRole("button", { name: "Show more map" }));
  await click(within($(".search-bar") as HTMLElement).getByRole("button", { name: "Directions" }));
  const picker = screen.getByRole("dialog", { name: "Choose a terminal" });
  expect(picker.closest(".panel-body")).toBeNull();
  const dialog = within(picker);
  await dialog.findByText("Can't be loaded right now.");
  await click(dialog.getByRole("button", { name: "Use airport map point" }));
  await waitFor(() => expect(box("Destination").value).toBe("Frankfurt Airport"));
});

test("Directions keeps a dropped pin at the airport's exact point", async () => {
  const app = await openApp("/?place=8.5552,50.0244&cat=aeroway%3Daerodrome", {
    routes: { "/api/search/reverse": found() },
  });
  await click(within(screen.getByRole("article")).getByRole("button", { name: "Directions" }));
  await waitFor(() => expect(box("Destination")).toBeTruthy());
  expect(new URLSearchParams(location.search).get("dir")).toBe(";8.555200,50.024400");
  expect(
    app
      .asked("/api/search/reverse")
      .some((u) => u.searchParams.get("osm_tag") === "aeroway:terminal"),
  ).toBe(false);
});
