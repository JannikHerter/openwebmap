// @vitest-environment page
import type {
  EventsResponse,
  FlowShapesResponse,
  FlowSpeedsResponse,
  TrafficEvent,
} from "@openwebmap/shared";
import { encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import {
  type App,
  act,
  button,
  click,
  type FakeFeature,
  later,
  openApp,
  type Routes,
  screen,
  tick,
  waitFor,
} from "../test/app.tsx";

/** The traffic layer: which lines and reports reach the map, when it asks, and the popups. */

const SHAPES = "/api/traffic/v1/flow/shapes";
const SPEEDS = "/api/traffic/v1/flow/speeds";
const EVENTS = "/api/traffic/v1/events";
const START = Date.parse("2026-03-01T10:00:00Z");
const AMSTERDAM = (zoom: number) => `/#map=${zoom}/52.373/4.89`;

/** What the service sends for `format=polyline` (packages/shared/src/polyline.ts unpacks it). */
const shapes = (line: [number, number][], epoch = "e") => ({
  epoch,
  precision: 5,
  sources: ["ndw-speed"] satisfies FlowShapesResponse["features"][number]["properties"]["source"][],
  features: [[1, 0, encodePolyline(line, 5)]],
});
const speeds = (kph: number, level: number, epoch = "e", measuredAt = {}): FlowSpeedsResponse => ({
  epoch,
  speeds: [[1, kph, 50, level]],
  measuredAt,
});
type Brief = Pick<TrafficEvent, "id" | "source" | "kind" | "active" | "blocking">;
const reports = (geometry: TrafficEvent["geometry"], properties: Brief) => ({
  type: "FeatureCollection",
  features: [{ type: "Feature", geometry, properties }],
});
const noReports: EventsResponse = { type: "FeatureCollection", features: [] };
const noFlow: Routes = {
  [SHAPES]: { ...shapes([]), features: [] },
  [SPEEDS]: { ...speeds(0, 0), speeds: [] },
};

const flow = ({ map }: App) => map.data("owm-flow")[0]?.properties;
const icons = ({ map }: App) => map.data("owm-events").filter((f) => f.geometry.type === "Point");
const visibility = ({ map }: App, layer: string) => map.getLayoutProperty(layer, "visibility");
/** A click on something the app gave the map. */
const clickOn = ({ map }: App, layer: string, feature: Omit<FakeFeature, "layer">) =>
  act(async () => {
    map.features = [{ ...feature, layer: { id: layer } }];
    map.pointer("click", [4.89, 52.373]);
  });

test("returning to a traffic grid restores both layers only while every reply is fresh", async () => {
  const requests: number[] = [];
  let changed = false;
  // The first speeds after the change are still the ones for the old ids.
  let staleSpeeds = 1;
  /** An answer the browser may keep for 30 s, from `age` ms ago. */
  const cached = (json: object, age = 0) =>
    Response.json(json, {
      headers: {
        date: new Date(Math.floor(Date.now() / 1000) * 1000 - age).toUTCString(),
        "cache-control": "public, max-age=30",
      },
    });
  const zoomOf = (url: URL) => {
    const zoom = Number(url.searchParams.get("zoom"));
    requests.push(zoom);
    return zoom;
  };
  const app = await openApp(AMSTERDAM(11), {
    now: START,
    routes: {
      [SHAPES]: (_, url) => {
        expect(url.searchParams.get("format")).toBe("polyline");
        zoomOf(url);
        const line: [number, number][] = [
          [4.88, 52.373],
          [4.9, 52.373],
        ];
        return cached(shapes(line, changed ? "new ids" : "e"));
      },
      [SPEEDS]: (_, url) => {
        const zoom = zoomOf(url);
        const epoch = changed && staleSpeeds-- <= 0 ? "new ids" : "e";
        // these have spent 20 of their 30 seconds in the HTTP cache already
        const age = zoom === 11 && !changed ? 20_000 : 0;
        return cached(speeds(changed ? 32 : zoom, 2, epoch), age);
      },
      [EVENTS]: (_, url) => {
        const n = changed ? zoomOf(url) && 32 : zoomOf(url);
        return cached(
          reports(
            { type: "Point", coordinates: [4.89, 52.373] },
            { id: `jam-${n}`, source: "autobahn", kind: "jam", active: true, blocking: false },
          ),
        );
      },
    },
  });
  const zoomTo = (zoom: number) => act(async () => void app.map.jumpTo({ zoom }));
  const drawn = (n: number) =>
    waitFor(() => expect([flow(app)?.speedKph, icons(app)[0]?.id]).toEqual([n, `jam-${n}`]));
  await tick(400);
  await drawn(11);
  await zoomTo(12);
  await tick(400);
  await drawn(12);
  // seen a moment ago: at once, without waiting for the map to settle, and without asking
  await zoomTo(11);
  await drawn(11);
  await tick(400);
  expect(requests).toEqual([11, 11, 11, 12, 12, 12]);

  // the next gesture starts while a hit's delay is still pending: that runs out in the middle
  // of the zoom, at a level that should never be asked for
  await zoomTo(12);
  const { getZoom, isMoving } = app.map;
  Object.assign(app.map, { getZoom: () => 10.5, isMoving: () => true });
  await tick(400);
  Object.assign(app.map, { getZoom, isMoving });
  await zoomTo(9);
  await tick(400);
  await drawn(9);
  expect(requests.slice(6)).toEqual([9, 9, 9]);

  // its speeds are too old now, though its roads and reports aren't: all of it anew
  changed = true;
  await tick(10_000);
  await zoomTo(11);
  await tick(400);
  await drawn(32);
  // both halves of the flow once more, to get matching ids
  expect(requests.filter((zoom) => zoom === 11)).toHaveLength(8);
});

test("zoomed out to a whole country, the measured roads keep their colours", async () => {
  const app = await openApp(AMSTERDAM(5), {
    now: START,
    routes: {
      [SHAPES]: shapes([
        [4.88, 52.373],
        [4.9, 52.373],
      ]),
      [SPEEDS]: speeds(46, 0),
    },
  });
  await tick(400);
  await waitFor(() => expect(flow(app)?.speedKph).toBe(46));
  expect(visibility(app, "owm-flow-line")).toBe("visible");
  // no report icons or lines at this scale, as before
  expect(icons(app)).toEqual([]);
});

test("a flow line follows the next measurement, its popup in the UI's language (Dutch)", async () => {
  // detailed enough that the next speeds update the line in place
  const line = Array.from({ length: 25 }, (_, i): [number, number] => [4.884 + i * 0.0005, 52.373]);
  let answer = speeds(46, 0);
  const app = await openApp(AMSTERDAM(15), {
    now: START,
    stored: { language: "nl" },
    routes: {
      [SHAPES]: shapes(line),
      [SPEEDS]: () => answer,
      [EVENTS]: noReports,
    },
  });
  await tick(400);
  await waitFor(() => expect(flow(app)).toMatchObject({ speedKph: 46, level: "free" }));
  expect(visibility(app, "owm-flow-line")).toBe("visible");
  answer = speeds(32, 2, "e", { "ndw-speed": new Date(START + 60_000).toISOString() });
  await tick(61_000);
  await waitFor(() => expect(flow(app)).toMatchObject({ speedKph: 32, level: "slow" }));
  // the roads are the same: only the speeds were asked for again
  expect(app.asked(SHAPES)).toHaveLength(1);
  expect(app.asked(SPEEDS)).toHaveLength(2);

  await clickOn(app, "owm-flow-line", app.map.data("owm-flow")[0]);
  expect(app.$(".traffic-popup strong")?.textContent).toBe("32 km/u");
  expect(app.$(".traffic-popup .muted")?.textContent).toBe("≈ 50 km/u bij vrije doorstroming");
  expect(app.$(".place-card")).toBeNull();
});

const CLOSURE = {
  type: "LineString" as const,
  coordinates: [
    [4.8895, 52.3765],
    [4.8905, 52.3755],
  ],
};

test("a traffic event's popup loads its details (the map has brief events)", async () => {
  // a closure in central Amsterdam (an NDW one, shortened)
  const id = "ndw-closures:NDW18_9b08e727-6275-41ee-8106-8a23faae3ee6";
  const brief = {
    ...{ id, source: "ndw-closures", kind: "closure", active: true, blocking: false },
    measure: "carriagewayClosures",
  } satisfies Partial<TrafficEvent>;
  const details = later();
  const app = await openApp(AMSTERDAM(13), {
    routes: {
      ...noFlow,
      [EVENTS]: reports(CLOSURE as TrafficEvent["geometry"], brief),
      [`${EVENTS}/*`]: () => details.promise,
    },
  });
  await waitFor(() => expect(icons(app)).toHaveLength(1));
  // no texts on the map: the popup loads the one clicked
  expect(app.asked(EVENTS)[0]?.searchParams.get("brief")).toBe("1");
  await clickOn(app, "owm-events-icon", icons(app)[0]);
  expect(app.$(".traffic-popup")?.textContent).toBe("Loading…");
  await waitFor(() =>
    expect(app.asked(`${EVENTS}/*`).map((url) => url.pathname)).toEqual([
      `${EVENTS}/${encodeURIComponent(id)}`,
    ]),
  );
  await details.resolve({
    type: "Feature",
    id,
    geometry: CLOSURE,
    properties: {
      ...brief,
      title: "Carriageway closed – Gemeente Amsterdam",
      description: ["Gemeente Amsterdam", "<b>gestremd</b>"],
      cause: "roadMaintenance",
      startsAt: "2026-11-13T12:43:16Z",
      endsAt: "2099-12-18T06:00:00Z",
      updatedAt: "2026-11-13T12:43:16Z",
    },
  });
  await waitFor(() =>
    expect(app.$(".traffic-popup strong")?.textContent).toBe(
      "Carriageway closed – Gemeente Amsterdam",
    ),
  );
  expect(app.$(".traffic-popup .source")?.textContent).toContain("NDW");
  // each feed line sits in a <bdi>: in an Arabic popup a German "gültig:" keeps its colon.
  // Its text is never HTML
  expect(app.$$(".traffic-popup .description p > bdi").map((el) => el.textContent)).toEqual([
    "Gemeente Amsterdam",
    "<b>gestremd</b>",
  ]);
});

test("a traffic report shows before flow lines arrive and stays if they fail", async () => {
  // a closure is worth showing on its own: the flow lines failing took it off the map with them
  let closed = true;
  const failing = later();
  const app = await openApp(AMSTERDAM(13), {
    routes: {
      ...noFlow,
      [SPEEDS]: () => failing.promise,
      [EVENTS]: () =>
        closed
          ? reports(CLOSURE as TrafficEvent["geometry"], {
              ...{ id: "autobahn:down", source: "autobahn", kind: "closure" },
              ...{ active: true, blocking: true },
            })
          : noReports,
    },
  });
  const geometries = () => app.map.data("owm-events").map((f) => f.geometry.type);
  const shown = () => [
    visibility(app, "owm-events-icon"),
    visibility(app, "owm-events-line"),
    visibility(app, "owm-flow-line"),
  ];
  await waitFor(() => expect(geometries()).toEqual(["LineString", "Point"]));
  const alert = () => screen.queryByRole("region", { name: "Live traffic" });
  expect(alert()).toBeNull();
  await failing.resolve(new Response("", { status: 503 }));
  await waitFor(() => expect(alert()).not.toBeNull());
  expect(geometries()).toEqual(["LineString", "Point"]);
  expect(shown()).toEqual(["visible", "visible", "none"]);
  // a later empty answer takes both away
  closed = false;
  await click(button("Try again"));
  await waitFor(() => expect(geometries()).toEqual([]));
  expect(shown()).toEqual(["none", "none", "none"]);
});

test("while the service is down a moving map asks less and less often, a new view at once", async () => {
  let service: "up" | "down" | "hangs" = "up";
  const line: [number, number][] = [
    [4.884, 52.373],
    [4.896, 52.373],
  ];
  const answer = (json: object) => {
    if (service === "hangs") return new Promise<Response>(() => {});
    return service === "up" ? json : new Response("", { status: 503 });
  };
  const app = await openApp(AMSTERDAM(17), {
    now: START,
    routes: {
      [SHAPES]: () => answer(shapes(line)),
      [SPEEDS]: () => answer(speeds(46, 0)),
      [EVENTS]: () => answer(noReports),
    },
  });
  const rounds = () => app.asked(EVENTS).length;
  const alert = () => screen.queryByRole("region", { name: "Live traffic" });
  /** The camera follows a car for so long, a move a second, up and down one street. */
  const drive = async (seconds: number) => {
    for (let s = 0; s < seconds; s++) {
      const lng = 4.89 + 0.0001 * (s % 10);
      await act(async () => void app.map.jumpTo({ center: [lng, 52.373] }));
      await tick(1000);
    }
  };
  await tick(400);
  await waitFor(() => expect(flow(app)?.speedKph).toBe(46));
  service = "down";
  await drive(65);
  await waitFor(() => expect(alert()).not.toBeNull());
  // what is known stays on the map
  expect(flow(app)?.speedKph).toBe(46);

  // the pauses grow to about a minute: 8 rounds or so in five minutes, not one with each move
  let before = rounds();
  await drive(300);
  expect(rounds() - before).toBeGreaterThanOrEqual(4);
  expect(rounds() - before).toBeLessThanOrEqual(12);

  // each of these asks at once, whatever the pause
  const asksAtOnce = async (action: () => unknown) => {
    before = rounds();
    await action();
    await tick(400);
    expect(rounds() - before).toBe(1);
  };
  await asksAtOnce(() => click(button("Try again")));
  await asksAtOnce(() => act(async () => void window.dispatchEvent(new Event("online"))));
  await asksAtOnce(() =>
    act(async () => void document.dispatchEvent(new Event("visibilitychange"))),
  );
  const panTo = (center: [number, number]) => act(async () => void app.map.jumpTo({ center }));
  await asksAtOnce(() => panTo([4.47, 51.92]));
  // also back where it failed, while another view's answer is still awaited
  service = "hangs";
  await asksAtOnce(() => panTo([4.89, 52.373]));
  service = "down";
  await asksAtOnce(() => panTo([4.47, 51.92]));

  // back again: noticed without a move or a tap, and then once a minute as usual
  service = "up";
  await tick(80_000);
  await waitFor(() => expect(alert()).toBeNull());
  before = rounds();
  await tick(120_000);
  expect(rounds() - before).toBe(2);
});
