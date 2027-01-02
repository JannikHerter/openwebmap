// @vitest-environment page
import type { TrafficEvent } from "@openwebmap/shared";
import { decodePolyline, encodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { click, openApp, screen, waitFor } from "../test/app.tsx";
import { bodyOf, DRIVE, driveRoutes, recorded } from "../test/drive.ts";
import { closureSpots } from "./valhalla.ts";

const ALONG = "/api/traffic/v1/events/along";

test("a car trip planned ahead uses that time and lists the roadworks scheduled then", async () => {
  const destination = decodePolyline(recorded.trip.legs[0]?.shape ?? "", 6).at(-1);
  const closure: Omit<TrafficEvent, "geometry"> = {
    id: "planned-1",
    source: "autobahn",
    kind: "closure",
    title: "Planned test closure",
    description: [],
    active: false,
    blocking: false,
    startsAt: "2026-12-01T07:30:00.000Z",
    endsAt: "2026-12-01T12:00:00.000Z",
    updatedAt: "2026-11-21T06:00:00.000Z",
  };
  const link = `${DRIVE}&at=2026-12-01T07:00:00.000Z&avoid=planned`;
  const { $, asked, requests } = await openApp(link, {
    now: "2026-11-21T06:00:00Z",
    routes: {
      ...driveRoutes,
      [ALONG]: {
        type: "FeatureCollection",
        // A 40 minute drive. At the destination one site has opened, the other has closed.
        features: [
          closure,
          {
            ...closure,
            id: "earlier",
            title: "Already over",
            startsAt: "2026-12-01T06:00:00Z",
            endsAt: "2026-12-01T07:30:00Z",
          },
        ].map((properties) => ({
          type: "Feature",
          id: properties.id,
          geometry: { type: "Point", coordinates: destination },
          properties,
        })),
      },
    },
  });
  await waitFor(() =>
    expect($(".planned-works summary")?.textContent).toContain("1 roadworks site or closure"),
  );
  expect($(".planned-works li")?.textContent).toContain("Planned test closure");
  // The shared trip already has avoidance on. The only report is for display.
  expect(screen.getByText(/These closure reports are for information only/)).toBeTruthy();
  await click($(".planned-avoid input:checked"));
  await waitFor(() => {
    expect($(".planned-works li")?.textContent).toContain("Planned test closure");
    expect($(".planned-avoid input")).toBeNull();
  });
  expect(
    asked(ALONG).every(
      ({ searchParams }) => !searchParams.has("at") && !searchParams.has("active"),
    ),
  ).toBe(true);

  const bodies = await Promise.all(
    requests.filter((r) => r.url.endsWith("/api/route/route")).map(bodyOf),
  );
  // (the walk and the bike ride, for the times on their tabs, take as long at any time)
  const drives = bodies.filter((body) => body.costing === "auto");
  expect(drives.length).toBeGreaterThan(0);
  for (const body of drives) {
    // leaves then (Valhalla reads it as the local time at the start), without the live traffic of now
    expect(body.date_time).toEqual({ type: 1, value: "2026-12-01T08:00" });
    expect(body.costing_options.auto.speed_types).not.toContain("current");
  }
});

test("a planned trip is led round its closed road, drawn against it, and not one beside it", async () => {
  const driven = decodePolyline(recorded.trip.legs[0]?.shape ?? "", 6).slice(200, 205);
  // 20 m off: another road, as near as a publisher's line may be
  const beside = driven.map(([lon, lat]): [number, number] => [lon + 0.0002, lat + 0.00013]);
  const report = (title: string, road: [number, number][], routable = true) => ({
    type: "Feature",
    geometry: { type: "LineString", coordinates: beside.toReversed() },
    properties: {
      id: title,
      source: "ndw-closures",
      kind: "closure",
      title,
      description: [],
      active: false,
      blocking: false,
      routable,
      closedRoads: [road, road.toReversed()].map((r) => encodePolyline(r, 6)),
      startsAt: "2026-12-01T06:00:00.000Z",
      endsAt: "2026-12-01T12:00:00.000Z",
      updatedAt: "2026-11-21T06:00:00.000Z",
    },
  });
  const { $, $$, requests } = await openApp(`${DRIVE}&at=2026-12-01T07:00:00.000Z`, {
    now: "2026-11-21T06:00:00Z",
    routes: {
      ...driveRoutes,
      [ALONG]: {
        type: "FeatureCollection",
        features: [
          report("Road beside", beside),
          report("Our road", driven),
          report("Notice", driven.slice(1), false),
        ],
      },
    },
  });
  await waitFor(() => expect($$(".planned-works li")).toHaveLength(2));
  expect($(".planned-works li")?.textContent).toContain("Our road");
  expect($$(".planned-works li")[1]?.textContent).toContain("Notice");
  expect(screen.getByText(/Some closure reports are for information only/)).toBeTruthy();

  await click($(".planned-avoid input"));
  await waitFor(() => expect($(".fact.bad")?.textContent).toContain("can't be avoided"));
  const bodies = await Promise.all(
    requests.filter((r) => r.url.endsWith("/api/route/route")).map(bodyOf),
  );
  // the spots are on the closed road, in the direction it is driven
  expect(bodies.map((body) => body.exclude_locations)).toContainEqual(
    closureSpots({
      geometry: { type: "LineString", coordinates: beside },
      closedRoads: [encodePolyline(driven, 6)],
    }),
  );
});
