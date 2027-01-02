// @vitest-environment page
import { expect, test } from "vitest";
import type { LngLat } from "../lib/geo.ts";
import {
  type App,
  act,
  box,
  button,
  change,
  click,
  later,
  openApp,
  option,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";
import { catchDownloads } from "../test/downloads.ts";
import { bodyOf } from "../test/drive.ts";
import { askedRouter, type Straight, straightRoutes, straightTrip } from "../test/router.ts";

const CAR = "/?dir=6.9603,50.9375;6.7735,51.2277&names=Cologne|Düsseldorf&mode=auto";
const BIKE = "/?dir=6.0839,50.7753;6.2417,50.5556&names=Aachen|Monschau&mode=bicycle";

const breakdown = ({ $$ }: App, title: string) =>
  $$("figure.breakdown").find((f) => f.querySelector("figcaption")?.textContent === title);
const parts = (figure?: HTMLElement) =>
  [...(figure?.querySelectorAll("li") ?? [])].map((li) => li.textContent);

test("route details show exit numbers, and toll and ferry badges", async () => {
  const exit = {
    ...{ type: 20, instruction: "Take exit 25.", length: 1, time: 60 },
    ...{ begin_shape_index: 1, end_shape_index: 1 },
    sign: {
      exit_number_elements: [{ text: "25" }],
      exit_branch_elements: [{ text: "A 46" }, { text: "A 46" }],
    },
  };
  const app = await openApp(CAR, {
    routes: straightRoutes({ turns: [exit], summary: { has_toll: true, has_ferry: true } }),
  });
  await waitFor(() => expect(app.$(".maneuvers .exit-number")?.textContent).toBe("Exit 25"));
  expect(app.$$(".maneuvers .road-shield").map((s) => s.textContent)).toEqual(["A 46"]);
  expect(app.$(".route-summary .route-badges")?.textContent).toBe("TollFerry");
});

test("bike routes show their climb, and the height and place under the pointer", async () => {
  // up 60 m to a plateau halfway, down again
  const heights = (i: number) => 150 + Math.max(0, Math.min(60, 80 - Math.abs(i - 450)));
  const app = await openApp(BIKE, { routes: straightRoutes({ heights }) });
  const chart = await screen.findByRole("img", { name: /Elevation: 60 m up · 60 m down/ });
  expect(app.$(".elevation-y")?.textContent).toBe("210 m150 m");
  const pointer = (type: string, clientX: number) =>
    act(async () => void chart.dispatchEvent(new PointerEvent(type, { clientX, bubbles: true })));
  // the chart is 300 px wide here
  await pointer("pointermove", 150);
  expect(app.$(".elevation-tooltip")?.textContent).toMatch(/^1\d km · 210 m$/);
  expect(app.$(".elevation-marker")).not.toBeNull();
  await pointer("pointerout", 150);
  expect(app.$(".elevation-tooltip")).toBeNull();
  expect(app.$(".elevation-marker")).toBeNull();
});

test("bike routes show way types and surface with shares", async () => {
  const app = await openApp(BIKE, {
    routes: {
      ...straightRoutes(),
      "/api/route/trace_attributes": {
        edges: [
          { length: 15, use: "cycleway", surface: "paved_smooth" },
          { length: 5, road_class: "primary", surface: "gravel" },
        ],
      },
    },
  });
  await waitFor(() =>
    expect(parts(breakdown(app, "Way types"))).toEqual([
      "Cycleways & paths 75 % · 15 km",
      "Main roads 25 % · 5 km",
    ]),
  );
  expect(parts(breakdown(app, "Surface"))).toEqual([
    "Paved 75 % · 15 km",
    "Gravel / compacted 25 % · 5 km",
  ]);
});

const VALLEY: LngLat = [11.0447, 47.4577];
const SUMMIT: LngLat = [10.9853, 47.4211];
/** Where the paths of the lowest grade end. */
const TURN: LngLat = [11, 47.43];
const HIKE = `/?dir=${VALLEY};${SUMMIT}&mode=pedestrian&walk=hike`;

test("a bike route warns beside Start even about a short mountain path, only on the ride that takes it", async () => {
  const hut: LngLat = [11.036, 47.454];
  const trip = straightTrip([VALLEY, hut]);
  const other = straightTrip([VALLEY, hut], { lines: [[VALLEY, [11.036, 47.458], hut]] });
  const easy = later();
  let checks = 0;
  const app = await openApp(`/?dir=${VALLEY};${hut}&mode=bicycle`, {
    routes: {
      ...straightRoutes(() => ({ trip, alternates: [{ trip: other }] })),
      "/api/route/trace_attributes": async (request) => {
        const { filters, encoded_polyline } = await bodyOf(request);
        if (!filters.attributes.includes("edge.sac_scale")) return { edges: [] };
        checks++;
        if (encoded_polyline !== trip.legs[0]?.shape) return easy.promise;
        return {
          edges: [
            { length: trip.summary.length - 0.01, use: "cycleway", sac_scale: 1 },
            { length: 0.01, use: "path", sac_scale: 5 },
          ],
        };
      },
    },
  });
  const summary = () => app.$(".route-summary")?.textContent;
  await waitFor(() => expect(summary()).toContain("T5 · Demanding alpine hiking"));
  expect(summary()).toContain("may be impassable by bike");
  expect(parts(breakdown(app, "Difficulty (SAC scale)")).join()).toContain(
    "T3 or harder 1 % · 10 m",
  );
  expect(app.$$(".route-option")).toHaveLength(2);
  const initialChecks = checks; // React's StrictMode can start the first trace twice.
  await click(app.$$(".route-option")[1]);
  expect(summary()).not.toContain("T5");
  await easy.resolve({ edges: [{ length: other.summary.length, use: "path", sac_scale: 1 }] });
  await waitFor(() => expect(breakdown(app, "Way types")).toBeDefined());
  expect(summary()).not.toContain("impassable");
  expect(breakdown(app, "Difficulty (SAC scale)")).toBeUndefined();
  await click(app.$$(".route-option")[0]);
  await waitFor(() => expect(summary()).toContain("T5"));
  expect(checks - initialChecks).toBe(1); // the other ride once, the first one from the cache
});

test("a hike takes mountain paths up to its SAC limit and shows its hardest path", async () => {
  const app = await openApp(`${HIKE}&sac=4`, {
    routes: {
      ...straightRoutes(),
      "/api/route/trace_attributes": {
        edges: [
          { length: 6, use: "footway" },
          { length: 2.96, use: "path", sac_scale: 2 },
          // however short
          { length: 0.04, use: "path", sac_scale: 3 },
        ],
      },
    },
  });
  await waitFor(() =>
    expect(app.$(".route-difficulty")?.textContent).toBe(
      "Hardest path: T3 · Demanding mountain hiking",
    ),
  );
  expect(app.$(".route-summary")?.textContent).not.toContain("impassable");
  expect(parts(breakdown(app, "Difficulty (SAC scale)")).join()).toMatch(
    /T2 mountain hiking 33 %.*T3 or harder 0 % · 40 m/,
  );
  // it gets there
  expect(app.$(".route-ends-short")).toBeNull();
  const limits = async () =>
    (await askedRouter(app)).flatMap((b) =>
      b.costing === "pedestrian" ? [b.costing_options.pedestrian.max_hiking_difficulty] : [],
    );
  expect(new Set(await limits())).toEqual(new Set([4]));
  await click(app.$(".options-toggle"));
  await change(screen.getByLabelText("Hardest paths"), "T1 · Hiking");
  await waitFor(async () => expect(await limits()).toContain(1));
});

test.each<[string, string, Straight["lines"], RegExp, string]>([
  [
    "stops short of the destination",
    HIKE,
    [[VALLEY, TURN]],
    /^The route ends 1\.5 km from the destination\. .*harder than your hiking limit allows/,
    "The route ends 1.5 km from the destination.",
  ],
  [
    "has a larger gap at the start",
    HIKE,
    [[[11.02, 47.44], TURN]],
    /^The route starts .* from your start\./,
    "The route ends 1.5 km from the destination.",
  ],
  [
    // there and back: the destination is reached, but not the summit
    "turns round below its summit stop",
    `/?dir=${VALLEY};${SUMMIT};${VALLEY}&mode=pedestrian&walk=hike`,
    [
      [VALLEY, TURN],
      [TURN, VALLEY],
    ],
    /^The route passes 1\.5 km from stop 1\. .*harder than your hiking limit allows/,
    "You have arrived.",
  ],
])("a hike that %s says so", async (_, url, lines, text, end) => {
  const app = await openApp(`${url}&sac=1`, { routes: straightRoutes({ lines }) });
  await waitFor(() => expect(app.$(".route-ends-short")?.textContent).toMatch(text));
  const last = app.$(".maneuvers li:last-child button");
  expect(last?.querySelector("bdi")?.textContent).toBe(end);
  await click(last);
  expect(app.$(".turn-details bdi")?.textContent).toBe(end);
});

test("guidance ends below the summit without announcing a visit or asking for a rating", async () => {
  const left = {
    type: 15,
    instruction: "Turn left onto Ερμού.",
    street_names: ["Ερμού"],
    verbal_transition_alert_instruction: "Turn left onto Ερμού.",
    length: 0.08,
    time: 10,
    begin_shape_index: 1,
    end_shape_index: 2,
    verbal_pre_transition_instruction:
      "Turn left onto Ερμού. Then your destination will be on the left.",
  };
  const { $, device, speech } = await openApp(
    `/?place=${SUMMIT}&name=Summit+hut&osm=n123&cat=amenity=cafe`,
    {
      position: VALLEY,
      routes: straightRoutes({ lines: [[VALLEY, [11.0008, 47.4305], TURN]], turns: [left] }),
    },
  );
  await click(screen.getAllByRole("button", { name: "Directions" })[0]);
  await click(await screen.findByText("Your location"));
  await click(await screen.findByRole("button", { name: "Start" }));
  await device.move([11.0012, 47.43075]);
  expect(speech.said.at(-1)).toBe("Turn left onto Ermou.");
  await device.move([11.0004, 47.43025]);
  const approach = $(".nav-main")?.textContent;
  await device.move(TURN);
  expect($(".nav-main")?.textContent).toBe("The route ends 1.5 km from the destination.");
  expect(approach).toBe("End of route");
  expect(speech.said.at(-1)).toBe("The route ends 1.5 kilometers from the destination.");
  expect(speech.said.join(" ")).not.toMatch(/arriv|on the left/i);
  expect($(".nav-eta")).toBeNull();
  expect($(".arrival-rating")).toBeNull();
});

test("a drive that ends away from the place dots the rest and says the time is without it", async () => {
  const START: LngLat = [6.96, 50.94];
  const STOP: LngLat = [6.99, 50.94];
  const HUT: LngLat = [7.05, 50.94];
  // the road ends 1.4 km before the hut, and passes the stop 100 m away: near enough
  const ROAD_END: LngLat = [7.03, 50.94];
  const NEAR_STOP: LngLat = [6.99, 50.9409];
  const lines = [
    [START, NEAR_STOP],
    [NEAR_STOP, ROAD_END],
  ];
  const app = await openApp(`/?dir=${START};${STOP};${HUT}&mode=auto`, {
    routes: straightRoutes({ lines }),
  });
  const said = () => app.$(".route-ends-short")?.textContent;
  await waitFor(() =>
    expect(said()).toBe(
      "The route ends 1.4 km from the destination. That part isn’t included in the time.",
    ),
  );
  const dotted = () => app.map.data("owm-route-gap").map((f) => f.geometry.coordinates);
  expect(dotted()).toEqual([[ROAD_END, HUT]]);
  // on the way too, and gone with the route
  await click(await screen.findByRole("button", { name: "Start" }));
  expect(app.$(".navigation")).not.toBeNull();
  expect(dotted()).toEqual([[ROAD_END, HUT]]);
});

test("a trip that starts away from the road dots that only while planning", async () => {
  const START: LngLat = [6.96, 50.94];
  const ROAD: LngLat = [6.97, 50.94];
  const END: LngLat = [7.05, 50.94];
  const app = await openApp(`/?dir=${START};${END}&mode=auto`, {
    routes: straightRoutes({ lines: [[ROAD, END]] }),
  });
  const dotted = () => app.map.data("owm-route-gap").map((f) => f.geometry.coordinates);
  await waitFor(() => expect(dotted()).toEqual([[START, ROAD].reverse()]));
  await click(await screen.findByRole("button", { name: "Start" }));
  expect(app.$(".navigation")).not.toBeNull();
  expect(dotted()).toEqual([]);
});

test("a refreshed walk checks the new GPS fix only against the new route", async () => {
  const moved: LngLat = [VALLEY[0] + 0.01, VALLEY[1]];
  const refreshed = later<void>();
  const app = await openApp(`/?dir=;${SUMMIT}&mode=pedestrian`, {
    position: VALLEY,
    // the router starts at the same spot, wherever the device is
    routes: straightRoutes(async (body) => {
      if (body.locations[0].lon === moved[0]) await refreshed.promise;
      return { trip: straightTrip([VALLEY, SUMMIT]) };
    }),
  });
  await click(box("Start"));
  await click(await option("Your location"));
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  expect(app.$(".route-ends-short")).toBeNull();

  await app.device.move(moved);
  await click(app.$(".refresh-route"));
  await waitFor(async () =>
    expect((await askedRouter(app)).some((b) => b.locations[0].lon === moved[0])).toBe(true),
  );
  // the old route is still shown, the new position is already known
  expect(app.$(".route-summary")).not.toBeNull();
  expect(app.$(".route-ends-short")).toBeNull();

  await refreshed.resolve();
  await waitFor(() =>
    expect(app.$(".route-ends-short")?.textContent).toMatch(
      /^The route starts 750 m from your start/,
    ),
  );
});

test("a route can be sent to a phone as a QR code and saved as a GPX file", async () => {
  await openApp(CAR, { routes: straightRoutes(), now: "2026-05-04T12:00:00Z" });
  const files = catchDownloads();
  await click(await screen.findByRole("button", { name: "Send to phone" }));
  const dialog = screen.getByRole("dialog", { name: "Send to phone" });
  const code = await within(dialog).findByRole("img", { name: "QR code with the link" });
  expect(code.querySelector("path")).not.toBeNull();
  expect(new URL(dialog.dataset.url ?? "").searchParams.get("names")).toBe("Cologne|Düsseldorf");
  await click(within(dialog).getByRole("button", { name: "Close" }));
  await waitFor(() => expect(screen.queryByRole("dialog", { name: "Send to phone" })).toBeNull());

  await click(button("GPX file"));
  expect(files.map((f) => f.name)).toEqual(["openwebmap-route-2026-05-04.gpx"]);
  const gpx = await files[0]?.blob.text();
  expect(gpx).toContain("<name>Cologne → Düsseldorf</name>");
  expect(gpx).toContain('<trkpt lat="51.227700" lon="6.773500"/>');
});
