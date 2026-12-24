// @vitest-environment page
import type { TrafficEvent } from "@openwebmap/shared";
import { decodePolyline } from "@openwebmap/shared/polyline";
import { expect, test } from "vitest";
import { click, openApp, waitFor } from "../test/app.tsx";
import { bodyOf, DRIVE, driveRoutes, recorded, START } from "../test/drive.ts";
import { closureSpots } from "./valhalla.ts";

const ALONG = "/api/traffic/v1/events/along";

test("a car trip planned ahead uses that time and lists the roadworks scheduled then", async () => {
  const closure: Omit<TrafficEvent, "geometry"> = {
    id: "planned-1",
    source: "autobahn",
    kind: "closure",
    title: "Planned test closure",
    description: [],
    active: false,
    blocking: false,
    routable: true,
    startsAt: "2026-12-01T06:00:00.000Z",
    endsAt: "2026-12-01T12:00:00.000Z",
    updatedAt: "2026-11-21T06:00:00.000Z",
  };
  const { $, asked, requests } = await openApp(`${DRIVE}&at=2026-12-01T07:00:00.000Z`, {
    now: "2026-11-21T06:00:00Z",
    routes: {
      ...driveRoutes,
      [ALONG]: (_, { searchParams }) => ({
        type: "FeatureCollection",
        // the schedule, not the live reports
        features: searchParams.has("at")
          ? [
              {
                type: "Feature",
                id: closure.id,
                geometry: { type: "Point", coordinates: START },
                properties: closure,
              },
            ]
          : [],
      }),
    },
  });
  await waitFor(() =>
    expect($(".planned-works summary")?.textContent).toContain("1 roadworks site or closure"),
  );
  expect($(".planned-works li")?.textContent).toContain("Planned test closure");
  expect(asked(ALONG).every((at) => at.searchParams.has("at"))).toBe(true);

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

test("a planned closure of both directions counts although its line is drawn against the drive", async () => {
  const driven = decodePolyline(recorded.trip.legs[0]?.shape ?? "", 6).slice(200, 205);
  const report = (title: string, bothDirections: boolean) => ({
    type: "Feature",
    geometry: { type: "LineString", coordinates: driven.toReversed() },
    properties: {
      id: title,
      source: "bw-roadworks",
      kind: "closure",
      title,
      description: [],
      active: false,
      blocking: false,
      routable: true,
      ...(bothDirections ? { bothDirections } : {}),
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
        features: [report("Two-way road", true), report("Other carriageway", false)],
      },
    },
  });
  await waitFor(() => expect($$(".planned-works li")).toHaveLength(1));
  expect($(".planned-works li")?.textContent).toContain("Two-way road");

  // and the way round it leaves out the road in the direction it is driven
  await click($(".planned-avoid input"));
  await waitFor(() => expect($(".fact.bad")?.textContent).toContain("can't be avoided"));
  const bodies = await Promise.all(
    requests.filter((r) => r.url.endsWith("/api/route/route")).map(bodyOf),
  );
  // (the search for alternatives leaves out spots of its own)
  expect(bodies.map((body) => body.exclude_locations)).toContainEqual(
    closureSpots({ geometry: { type: "LineString", coordinates: driven } }),
  );
});
