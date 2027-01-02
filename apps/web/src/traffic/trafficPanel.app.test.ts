// @vitest-environment page
import type { SourceStatus, SourcesResponse, TrafficSummaryResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import { button, click, openApp, screen, waitFor } from "../test/app.tsx";

test("traffic sources panel lists the feeds, how fresh they are and their licence", async () => {
  const feed: Omit<SourceStatus, "id" | "name"> = {
    country: "DE",
    publisher: "Publisher",
    license: "CC BY 4.0",
    attribution: "Publisher",
    homepage: "https://publisher.example",
    provides: ["events"],
    pollIntervalS: 60,
    itemCount: 1_234,
    matchedCount: 56,
  };
  const { $, $$ } = await openApp("/", {
    now: "2026-03-10T12:00:00Z",
    routes: {
      "/api/traffic/v1/sources": {
        sources: [
          { ...feed, id: "hamburg", name: "Feed A", lastSuccessAt: "2026-03-10T11:58:00Z" },
          {
            ...feed,
            id: "miv",
            name: "Feed B",
            lastSuccessAt: "2026-03-10T11:57:00Z",
            lastError: "HTTP 500",
          },
        ],
        liveTraffic: { enabled: true, edgesWithTraffic: 4_321, closedEdges: 99 },
      } satisfies SourcesResponse,
    },
  });
  await click(button("Traffic"));
  expect(screen.getByText("Traffic data sources")).toBeTruthy();
  await waitFor(() => expect($$(".sources li")).toHaveLength(2));
  const [fresh, failing] = $$(".sources li").map((li) => li.textContent);
  expect(fresh).toMatch(/Feed A.*DE.*2 min.*1,234.*56.*Publisher.*CC BY 4\.0/);
  expect(fresh).not.toContain("Latest update failed");
  expect(failing).toMatch(/Feed B.*3 min.*1,234.*Latest update failed.*Publisher.*CC BY 4\.0/);
  const details = $<HTMLDetailsElement>(".sources details");
  expect(details?.open).toBe(false);
  await click(screen.getByText("Latest update failed"));
  expect(details?.open).toBe(true);
  expect(details?.textContent).toContain("HTTP 500");
  expect(screen.getByText(/4,321/).textContent).toContain("99");
});

test("the traffic list distinguishes repeated jams and nearby closures before a tap", async () => {
  const jam = {
    source: "verkeerscentrum",
    kind: "jam",
    title: "File",
    blocking: false,
  } as const;
  const closure = { ...jam, kind: "closure" as const, title: "Wegafsluiting", description: [] };
  const app = await openApp("/#map=11/51.219/4.42", {
    routes: {
      "/api/traffic/v1/summary": {
        flow: { segments: 0, moderate: 0, slow: 0, jam: 0, closed: 0 },
        flowAtCenter: {},
        jams: 2,
        accidents: 0,
        closures: 2,
        roadworks: 0,
        top: [
          { ...jam, id: "n", description: ["Lengte: 2.5 km"], point: [4.42854, 51.25764] },
          { ...jam, id: "s", description: ["Lengte: 2.5 km"], point: [4.42888, 51.14092] },
          { ...closure, id: "a", point: [4.45, 51.219] },
          { ...closure, id: "b", point: [4.45002, 51.219] },
        ],
      } satisfies TrafficSummaryResponse,
    },
  });
  await click(button("Traffic"));
  await waitFor(() => expect(app.$$(".area-reports button")).toHaveLength(4));
  expect(button(/File.*Lengte: 2\.5 km.*4\.3 km north/)).toBeTruthy();
  expect(button(/Wegafsluiting.*4\.45000/)).toBeTruthy();
  expect(button(/Wegafsluiting.*4\.45002/)).toBeTruthy();
  await click(button(/File.*Lengte: 2\.5 km.*8\.7 km south/));
  expect(app.map.moves.at(-1)?.options.center).toEqual([4.42888, 51.14092]);
});
