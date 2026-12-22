// @vitest-environment happy-dom
import type { SourceStatus, SourcesResponse } from "@openwebmap/shared";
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
  const { $$ } = await openApp("/", {
    now: "2026-03-10T12:00:00Z",
    routes: {
      "/api/traffic/v1/sources": {
        sources: [
          { ...feed, id: "hamburg", name: "Feed A", lastSuccessAt: "2026-03-10T11:58:00Z" },
          { ...feed, id: "miv", name: "Feed B", lastError: "HTTP 500" },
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
  expect(failing).toContain("HTTP 500");
  expect(screen.getByText(/4,321/).textContent).toContain("99");
});
