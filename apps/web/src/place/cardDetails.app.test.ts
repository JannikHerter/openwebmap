// @vitest-environment happy-dom
import { expect, test } from "vitest";
import { box, click, fill, openApp, screen, tick, waitFor, within } from "../test/app.tsx";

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
