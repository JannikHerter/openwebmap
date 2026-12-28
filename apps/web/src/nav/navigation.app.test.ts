// @vitest-environment page
import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { cumulative, type LngLat, pointAlong } from "../lib/geo.ts";
import {
  type App,
  act,
  box,
  button,
  change,
  click,
  fill,
  later,
  openApp,
  option,
  screen,
  tick,
  voice,
  waitFor,
} from "../test/app.tsx";
import {
  bodyOf,
  DRIVE,
  DRIVE_FROM_HERE,
  driveRoutes,
  named,
  OTHER_WAY,
  recordDrive,
  recorded,
  START,
} from "../test/drive.ts";

/** Plans the recorded drive from the device's position and starts it before the first turn. */
async function startDriving({ $, device }: App) {
  await click(box("Start"));
  await click(await option("Your location"));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  await device.move([9.402801, 48.23447], { accuracy: 3 });
  await click(button("Start"));
  await waitFor(() => expect($(".nav-main")?.textContent).toContain("Im Brünnle"));
}

/** Reported at the drive's third turn. */
const JAM = {
  type: "FeatureCollection",
  features: [
    {
      type: "Feature",
      geometry: { type: "Point", coordinates: [9.404526, 48.23364] },
      properties: { id: "jam", active: true, kind: "jam", title: "Slow traffic", description: [] },
    },
  ],
};

test("alerts only speaks traffic near a turn and keeps directions on screen", async () => {
  const app = await openApp(DRIVE_FROM_HERE, {
    stored: { voiceMode: "muted" },
    position: START,
    routes: {
      ...driveRoutes,
      "/api/traffic/v1/events/along": JAM,
    },
  });
  const { $, device, speech } = app;
  await startDriving(app);
  await waitFor(() => expect($(".nav-traffic-title")?.textContent).toBe("Slow traffic"));
  const picker = box("Voice guidance");
  expect(speech.said).toEqual([]);

  await change(picker, "Alerts only");
  const report = expect.stringMatching(/^Traffic report ahead .*Slow traffic\.$/);
  await waitFor(() => expect(speech.said).toEqual([report]));
  // Pass the first turn and approach the next. The report isn't repeated.
  await device.move([9.40328, 48.234245], { accuracy: 3 });
  await waitFor(() => expect($(".nav-main")?.textContent).toContain("Maueräcker"));
  await change(picker, "Directions and alerts");
  await device.move([9.404047, 48.234181], { accuracy: 3 });
  await waitFor(() =>
    expect(speech.said).toEqual([report, expect.stringContaining("Kettenacker")]),
  );
  const before = speech.cancelled;
  await change(picker, "Muted");
  expect(speech.cancelled).toBeGreaterThan(before);
});

/** A closure on the drive's road just after its third turn, as the Autobahn feed names it. */
function closure(id: string, more: { reversed?: boolean; [property: string]: unknown } = {}) {
  const { reversed, ...properties } = more;
  const shape = decodePolyline(recorded.trip.legs[0]?.shape ?? "", 6);
  const from = shape.findIndex(([lon]) => lon >= 9.404526);
  const coordinates = shape.slice(from + 1, from + 12);
  const road = reversed ? coordinates.toReversed() : coordinates;
  return {
    type: "Feature",
    geometry: { type: "LineString", coordinates },
    properties: {
      id,
      active: true,
      blocking: true,
      kind: "closure",
      title: "A1 | Groß Süderbüren - Emsaue",
      road: "A1",
      description: [],
      closedRoads: [encodePolyline(road, 6)],
      ...properties,
    },
  };
}

test.each([
  [
    "a closed road with two records is called closed, once",
    // before them in the answer: one that is over, and one of the other carriageway
    [
      closure("over", { road: "A2", endsAt: "2020-01-01T00:00:00Z" }),
      closure("opposite", { road: "A3", reversed: true }),
      closure("first"),
      closure("second"),
    ],
    /^In \d+ meters the road is closed: A1\.$/,
  ],
  [
    "a closed road without a number is called closed",
    [closure("street", { road: undefined })],
    /^In \d+ meters the road is closed\.$/,
  ],
  [
    "a closed slip road is not called a closed road",
    [closure("ramp", { rampOnly: true })],
    /^Traffic report ahead in \d+ meters: A1 \| Groß Süderbüren - Emsaue\.$/,
  ],
])("%s", async (_, features, sentence) => {
  const app = await openApp(DRIVE_FROM_HERE, {
    stored: { voiceMode: "alerts" },
    position: START,
    routes: {
      ...driveRoutes,
      "/api/traffic/v1/events/along": { type: "FeatureCollection", features },
    },
  });
  await startDriving(app);
  const { $, device, speech } = app;
  await waitFor(() => expect(speech.said).toEqual([expect.stringMatching(sentence)]));
  // on towards the closure: nothing more is said of it
  await device.move([9.40328, 48.234245], { accuracy: 3 });
  await waitFor(() => expect($(".nav-main")?.textContent).toContain("Maueräcker"));
  expect(speech.said).toHaveLength(1);
});

test("navigation takes over the route's lookups and doesn't repeat a turn when the comparison arrives", async () => {
  const drive = recordDrive({ baseline: OTHER_WAY });
  const app = await openApp(DRIVE_FROM_HERE, { position: START, routes: drive.routes });
  const { $, $$, device, speech } = app;
  // One GPS fix, 25 m before the first turn.
  await startDriving(app);
  await waitFor(() => expect($(".speed-sign")?.textContent).toBe("75"));
  // The sign is already there with one fix, even while the lane lookup is pending.
  expect($(".nav-lanes")).toBeNull();
  await waitFor(() => expect(speech.said).toEqual([expect.stringContaining("Im Brünnle")]));
  const calls = () => ["limits", "lanes", "reports"].map(drive.count);
  const [limits = 0, lanes = 0, reports = 0] = calls();
  expect(limits).toBeGreaterThan(0);
  expect(lanes).toBeGreaterThan(0);
  await drive.extras.resolve();
  // One extra query checks the comparison line. The selected route is still current.
  await waitFor(() => expect(calls()).toEqual([limits, lanes, reports + 1]));
  // The sign at the junction shows the lanes too.
  await waitFor(() => expect($$(".nav-banner .lane")).toHaveLength(2));
  expect($$(".nav-banner .lane").map((lane) => lane.classList.contains("valid"))).toEqual([
    false,
    true,
  ]);
  expect(calls()).toEqual([limits, lanes, reports + 1]);
  expect($(".speed-sign")?.textContent).toBe("75");
  expect(speech.said).toHaveLength(1);

  await device.move([9.402801, 48.23447], { accuracy: 3_000 });
  await waitFor(() => expect($(".nav-gps")).not.toBeNull());
  expect($(".speed-sign")).toBeNull();
});

test("the first turn waits for an offline voice and is said once, in the chosen one", async () => {
  const app = await openApp(DRIVE_FROM_HERE, {
    stored: { "guidanceVoice:en": JSON.stringify(["Lou", "en-GB", "Lou"]) },
    position: START,
    routes: driveRoutes,
  });
  const { speech } = app;
  await speech.load([voice("Online", "en-US", false)]);
  await startDriving(app);
  expect(screen.getByText("No offline voice for spoken directions.")).not.toBeNull();
  expect(speech.said).toEqual([]);
  await speech.load([voice("Chris", "en-US"), voice("Lou", "en-GB")]);
  await waitFor(() => expect(speech.said).toEqual([expect.stringContaining("Im Brünnle")]));
  expect(speech.voices).toEqual(["Lou"]);
  expect(screen.queryByText("No offline voice for spoken directions.")).toBeNull();
  await speech.load([voice("Chris", "en-US")]);
  expect(speech.said).toHaveLength(1);
});

test("a late pin name does not count as another GPS fix toward a reroute", async () => {
  const drive = recordDrive();
  const address = later<void>();
  const reroute = later<void>();
  drive.router.reroute = reroute.promise;
  const { $, map, device } = await openApp("/?dir=9.402225,48.234986;&names=Geisingen|&mode=auto", {
    position: null,
    routes: {
      ...drive.routes,
      "/api/search/reverse": async (_, at) => {
        await address.promise;
        return named("Named stop", at);
      },
    },
  });
  await click(screen.getAllByRole("button", { name: "Click on the map to choose" }).at(-1));
  await act(async () => map.pointer("click", [9.21, 48.49]));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  await click(button("Start"));
  await waitFor(() => expect(device.watching()).toBeGreaterThan(0));
  // Off the planned route. A different speed lets us see each position arrive.
  const drift = async (speed: number) => {
    await device.move([9.33 + speed / 100_000, 48.2], { speed, accuracy: 2 });
    await waitFor(() => expect($(".speedometer")?.textContent).toContain(String(speed * 3.6)));
  };
  await drift(10);
  expect($(".speed-sign")).toBeNull();
  await address.resolve();
  await waitFor(() => expect(location.search).toMatch(/Named(?:\+|%20)stop/));
  await drift(20);
  await drift(30);
  // The new route starts from the third fix, never the second one.
  await waitFor(() => expect(drive.starts).toHaveLength(2));
  expect(drive.starts[1]).toBeCloseTo(9.3303, 5);
  // Back on the original road while the reroute is pending, its limit applies again.
  await device.move([9.402801, 48.23447], { speed: 5, accuracy: 2 });
  await waitFor(() => expect($(".speed-sign")?.textContent).toBe("75"));
  expect($(".nav-status")).not.toBeNull();
  await reroute.resolve();
  await waitFor(() => expect($(".speed-sign")?.textContent).toBe("30"));
  // The old route's lanes finally arrive, completing its details (75 km/h).
  await drive.extras.resolve();
  await device.move([9.402801, 48.23447], { speed: 10, accuracy: 2 });
  await waitFor(() => expect($(".speedometer")?.textContent).toContain("36"));
  expect($(".speed-sign")?.textContent).toBe("30");
  expect($(".nav-lanes")).toBeNull();
});

test("the 3D driving view stays off for the trip once switched off, and the next trip has it again", async () => {
  const app = await openApp(DRIVE_FROM_HERE, { position: START, routes: driveRoutes });
  const { $, map, device } = app;
  const view = () => ({ steep: map.getPitch() > 60, arrow: !!map.getLayer("owm-turn-arrow") });
  const driving = { steep: true, arrow: true };
  const tilt = () => $(".map-button.tilt");
  await startDriving(app);
  await waitFor(() => expect(view()).toEqual(driving));
  await click(tilt());
  await waitFor(() => expect(view()).toEqual({ steep: false, arrow: false }));
  const distance = $(".nav-distance")?.textContent;
  await device.move([9.402225, 48.234986], { accuracy: 3 });
  await waitFor(() => expect($(".nav-distance")?.textContent).not.toBe(distance));
  expect(map.getPitch()).toBe(0);
  expect(tilt()?.getAttribute("aria-pressed")).toBe("false");
  await click(tilt());
  await waitFor(() => expect(view()).toEqual(driving));

  await click(tilt());
  await click(button("End"));
  await waitFor(() => expect($(".nav-banner")).toBeNull());
  await click(await screen.findByRole("button", { name: "Start" }));
  await waitFor(() => expect(view()).toEqual(driving));
});

test("with north at the top 3D only tilts the map", async () => {
  const app = await openApp(DRIVE_FROM_HERE, {
    stored: { "navigation-north-up": true },
    position: START,
    routes: driveRoutes,
  });
  const { $, map } = app;
  const view = () => [map.getPitch(), map.getBearing(), !!map.getLayer("owm-turn-arrow")];
  await startDriving(app);
  await waitFor(() => expect(map.getZoom()).toBe(17));
  expect(view()).toEqual([0, 0, false]);
  await click($(".map-button.tilt"));
  await waitFor(() => expect(view()).toEqual([50, 0, false]));
});

test("miles chosen in Settings are kept for directions, the electric range and guidance", async () => {
  await openApp();
  await click(button("Settings"));
  expect(screen.getByRole<HTMLInputElement>("radio", { name: "Kilometres" }).checked).toBe(true);
  await click(screen.getByRole("radio", { name: "Miles" }));

  const drive = recordDrive();
  const app = await openApp(`${DRIVE_FROM_HERE}&ev=300`, {
    keepStorage: true,
    position: START,
    routes: { ...drive.routes, "/api/traffic/v1/events/along": JAM },
  });
  const { $, speech } = app;
  await click(box("Start"));
  await click(await option("Your location"));
  await waitFor(() => expect($(".route-summary")?.textContent).toContain("24 mi"));
  // 300 km shows as 186 mi, and typing that again doesn't turn it into 299 km
  await click($(".options-toggle"));
  const range = screen.getByLabelText<HTMLInputElement>("Electric car: range (mi)");
  expect(range.value).toBe("186");
  await fill(range, "18");
  await fill(range, "186");
  expect(location.search).toMatch(/[?&]ev=300\b/);
  await fill(range, "200");
  await waitFor(() => expect(location.search).toMatch(/[?&]ev=322\b/));
  await change(screen.getByLabelText("Engine"), "Petrol");

  await app.device.move([9.402801, 48.23447], { accuracy: 3 });
  await click(button("Start"));
  await waitFor(() => expect($(".nav-distance")?.textContent).toMatch(/^\d+ ft$/));
  expect($(".nav-eta")?.textContent).toContain("24 mi");
  await waitFor(() => expect($(".speed-sign")?.textContent).toBe("75"));
  await change(box("Voice guidance"), "Alerts only");
  await waitFor(() =>
    expect(speech.said.at(-1)).toMatch(/^Traffic report ahead in \d+ feet: Slow traffic\.$/),
  );
});

test.each([
  ["kilometres", "60 m", "100 m"],
  ["miles", "200 ft", "300 ft"],
])("Steps reads ahead in %s without leaving guidance", async (distanceUnits, live, next) => {
  const { $, device } = await openApp(DRIVE, {
    position: null,
    routes: driveRoutes,
    stored: { distanceUnits },
  });
  await click(await screen.findByRole("button", { name: "Start" }));
  await device.move(START);
  await click(button("Steps"));
  const list = () => screen.queryByRole("dialog", { name: "Steps" });
  const rows = () => [...(list()?.querySelectorAll("li") ?? [])].map((li) => li.textContent);
  // the distance to the next turn counts down, the others run from one turn to the next
  expect(rows()).toHaveLength(17);
  expect(rows()[0]).toContain(`${live}Bear right onto Im Brünnle`);
  expect(rows()[1]).toContain(`${next}Turn right onto Maueräcker`);
  expect(rows().at(-1)).toContain("destination");
  const eta = () => $(".nav-eta strong")?.textContent;
  expect(eta()).toMatch(/\d/);
  expect(list()?.querySelector("header strong")?.textContent).toBe(eta());

  // a turn passed while reading drops off
  await device.move([9.40328, 48.234245]);
  expect(rows()).toHaveLength(16);
  expect(rows()[0]).toContain("Maueräcker");
  expect(list()?.querySelector("header strong")?.textContent).toBe(eta());
  await click(button("Back"));
  expect(list()).toBeNull();
  expect($(".nav-main")?.textContent).toContain("Maueräcker");

  // no turn to count on without a position: the list goes with it
  await click(button("Steps"));
  expect(list()).not.toBeNull();
  await device.move([9.45, 48.24], { accuracy: 3_000 });
  expect(list()).toBeNull();
  expect(screen.queryByRole("button", { name: "Steps" })).toBeNull();
});

test("a road closing ahead is told and gone round when its line runs against the drive", async () => {
  const shape = decodePolyline(recorded.trip.legs[0]?.shape ?? "", 6) as LngLat[];
  const lengths = cumulative(shape);
  const along = (m: number) => pointAlong(shape, lengths, m).point;
  /** The route between two distances along it. */
  const stretch = (from: number, to: number) => [
    along(from),
    ...shape.filter((_, i) => (lengths[i] ?? 0) > from && (lengths[i] ?? 0) < to),
    along(to),
  ];
  // on a road that is followed for a while: no turn to be told in between
  const long = recorded.trip.legs[0]?.maneuvers.find((m) => m.length > 4);
  const at = (lengths[long?.begin_shape_index ?? 0] ?? 0) + 1_000;
  const round = [...stretch(at, at + 1_000), [9.1, 48.4] as LngLat, shape.at(-1) as LngLat];
  const road = stretch(at + 1_500, at + 1_900);
  let closed = false;
  const app = await openApp(DRIVE_FROM_HERE, {
    now: "2026-06-10T10:00:00Z",
    position: START,
    routes: {
      ...driveRoutes,
      "/api/route/route": async (request) => {
        if ((await bodyOf(request)).exclude_locations)
          return Response.json({ error_code: 442 }, { status: 400 });
        if (!closed) return { trip: recorded.trip };
        const leg = { ...recorded.trip.legs[0], shape: encodePolyline(round, 6) };
        return { trip: { ...recorded.trip, legs: [leg] } };
      },
      "/api/traffic/v1/events/along": () => ({
        type: "FeatureCollection",
        features: closed
          ? [
              {
                type: "Feature",
                geometry: { type: "LineString", coordinates: road.toReversed() },
                properties: {
                  id: "closed",
                  active: true,
                  blocking: true,
                  closedRoads: [road, road.toReversed()].map((r) => encodePolyline(r, 6)),
                  kind: "closure",
                  title: "Closed road",
                  description: [],
                },
              },
            ]
          : [],
      }),
    },
  });
  const { $, device, map, speech } = app;
  await startDriving(app);
  const driveOn = async (seconds: number) => {
    for (let s = 0; s < seconds; s += 10) {
      await device.move(along(at), { accuracy: 3 });
      await tick(10_000);
    }
  };
  await driveOn(60);
  expect($(".nav-traffic-title")).toBeNull();
  closed = true;
  // the reports are looked up every two minutes …
  await driveOn(70);
  await waitFor(() => expect($(".nav-traffic-title")?.textContent).toBe("Closed road"));
  expect(speech.said.at(-1)).toMatch(/^Traffic report ahead in 1\.5 kilomet.*Closed road\.$/);
  // … and another way every three
  await driveOn(60);
  await waitFor(() =>
    expect(speech.said).toContain("The road ahead is closed. Taking another route."),
  );
  expect(map.data("owm-routes").map((f) => f.geometry.coordinates)).toEqual([
    decodePolyline(encodePolyline(round, 6), 6),
  ]);
  expect($(".nav-traffic-title")).toBeNull();
});
