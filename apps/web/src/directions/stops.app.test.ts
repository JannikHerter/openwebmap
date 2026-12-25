// @vitest-environment page
import { expect, test } from "vitest";
import { act, box, button, click, fill, later, openApp, screen, waitFor } from "../test/app.tsx";
import { bodyOf } from "../test/drive.ts";
import { straightRoutes } from "../test/router.ts";

test("each stop and arrival shows the time from the previous place", async () => {
  const { $$ } = await openApp(
    "/?dir=13.4136358,52.5219814;13.3777034,52.5162699;13.3392306,52.5084494&names=Alexanderplatz|Brandenburg+Gate|Berlin+Zoo&mode=pedestrian",
    { routes: straightRoutes({ speed: 5 }) },
  );
  const texts = (selector: string) => $$(selector).map((el) => el.textContent);
  const times = ["30 min from Alexanderplatz", "33 min from Brandenburg Gate"] as const;
  await waitFor(() => expect(texts(".waypoint .leg-duration")).toEqual(times));
  expect(texts(".maneuvers .arrival")).toEqual([
    `Brandenburg Gate${times[0]}`,
    `Berlin Zoo${times[1]}`,
  ]);
  // a screen reader hears each time with its own field
  screen.getByRole("combobox", { name: "Start", description: "" });
  screen.getByRole("combobox", { name: "Stop", description: times[0] });
  screen.getByRole("combobox", { name: "Destination", description: times[1] });
  // typing another place doesn't keep the old one's time
  await fill(box("Stop"), "Reichstag");
  expect(texts(".waypoint .leg-duration")).toEqual([times[1]]);
});

test("a town start stays in town when the last walking stop is removed", async () => {
  // The geocoder puts the municipal boundary first and calls the town a district.
  const town = { lon: 10.2774409, lat: 47.4104347 };
  const area = { lon: 10.311929, lat: 47.370854 };
  const inn = { lon: 10.305223, lat: 47.347422 };
  const valley = { lon: 10.297769, lat: 47.378268 };
  const common = { name: "Oberstdorf", countrycode: "DE" };
  const boundary = { osm_key: "boundary", osm_value: "administrative" };
  const features = [
    {
      geometry: { coordinates: [area.lon, area.lat] },
      properties: {
        ...{ ...common, ...boundary, osm_type: "R", osm_id: 958128, type: "city" },
        extent: [10.0829025, 47.4715831, 10.3892998, 47.2701114],
      },
    },
    {
      geometry: { coordinates: [town.lon, town.lat] },
      properties: {
        ...{ ...common, osm_type: "N", osm_id: 1580312096, osm_key: "place", osm_value: "town" },
        ...{ type: "district", city: "Oberstdorf" },
      },
    },
  ];
  const walks: unknown[] = [];
  await openApp(
    "/?dir=10.311929,47.370854;10.305223,47.347422;10.297769,47.378268&names=Oberstdorf|Berggasthof+Spielmannsau|Trettachtal&mode=pedestrian#map=12/47.38/10.3",
    {
      stored: {
        recent: [
          // an old search result has the same id but still points to the boundary's centre
          {
            ...{ id: "R958128", name: common.name, kind: "city" },
            ...{ category: "boundary=administrative", lngLat: [area.lon, area.lat] },
          },
          { id: "N2878674660", name: "Oberstdorf Bahnhof", lngLat: [10.27825, 47.4112728] },
        ],
      },
      routes: {
        "/api/search/api": (_, url) => ({
          features: url.searchParams.has("osm_tag") ? [] : features,
        }),
        "/api/route/route": async (request) => {
          const body = await bodyOf(request);
          if (body.costing === "pedestrian") walks.push(body.locations);
          return new Response("", { status: 503 });
        },
      },
    },
  );
  // A named pin in a link stays where it was put until the user picks a search result.
  await waitFor(() => expect(walks.at(-1)).toMatchObject([area, inn, valley]));
  await fill(box("Start"), "oberstdorf");
  await click((await screen.findAllByRole("option", { name: /Oberstdorf/ }))[0]);
  await waitFor(() => expect(walks.at(-1)).toMatchObject([town, inn, valley]));
  await click(screen.getAllByRole("button", { name: "Remove stop" }).at(-1));
  await waitFor(() => expect(walks.at(-1)).toMatchObject([town, inn]));
  expect(box("Destination").value).toBe("Berggasthof Spielmannsau");
});

test("removing an empty stop cancels the map click meant for it", async () => {
  const addresses: ReturnType<typeof later<Response | object>>[] = [];
  const { map } = await openApp(
    "/?dir=13.38,52.51;;13.41,52.54&names=Origin||Destination#map=16/52.4395/13.6460",
    {
      routes: {
        "/api/search/reverse": () => {
          const address = later();
          addresses.push(address);
          return address.promise;
        },
      },
    },
  );
  const tapMap = () => act(async () => map.pointer("click", [13.646, 52.4395]));
  const lake = {
    features: [
      {
        geometry: { coordinates: [13.646, 52.4395] },
        properties: { osm_type: "W", osm_id: 1, name: "Müggelsee", type: "locality" },
      },
    ],
  };
  const stop = () => screen.queryByRole<HTMLInputElement>("combobox", { name: "Stop" });
  expect(stop()?.value).toBe("");
  // the click fills the empty stop at once; its address is still on its way
  await tapMap();
  expect(stop()?.value).toBe("52.43950, 13.64600");
  await click(screen.getAllByRole("button", { name: "Remove stop" })[1]);
  expect(stop()).toBeNull();
  await addresses[0]?.resolve(lake);
  expect(box("Start").value).toBe("Origin");
  expect(box("Destination").value).toBe("Destination");

  await click(button("Add stop"));
  expect(stop()?.value).toBe("");
  await tapMap();
  await addresses[1]?.resolve(lake);
  await waitFor(() => expect(stop()?.value).toBe("Müggelsee"));
  expect(box("Destination").value).toBe("Destination");
});

test("a trip takes ten points, as the router does, and then says why there are no more", async () => {
  const at = Array.from({ length: 9 }, (_, i) => `13.${30 + i},52.5`);
  const { asked, requests } = await openApp(`/?dir=${at.join(";")}&mode=auto`, {
    routes: straightRoutes({ speed: 10 }),
  });
  const add = () => screen.getByRole<HTMLButtonElement>("button", { name: "Add stop" });
  await waitFor(() => expect(asked("/api/route/route").length).toBeGreaterThan(0));
  const [first] = requests.filter((r) => r.url.endsWith("/api/route/route"));
  expect((await bodyOf(first as Request)).locations).toHaveLength(9);
  await click(add());
  expect(screen.getAllByRole("combobox", { name: "Stop" })).toHaveLength(8);
  expect(add().disabled).toBe(true);
  expect(add().title).toBe("At most 8 stops between start and destination");
});
