// @vitest-environment page
import { expect, test } from "vitest";
import { box, button, click, fill, openApp, press, screen, tick, waitFor } from "../test/app.tsx";
import recorded from "./fixtures/stoptimes-koeln-hbf.json" with { type: "json" };

const BOARD = "/api/transit/v6/stoptimes";
const NOW = "2026-11-20T17:45:00Z";
const [example] = recorded.stopTimes;

function row(name: string, headsign: string, mode = "REGIONAL_RAIL", minute = 50) {
  const time = `2026-11-20T17:${minute}:00Z`;
  return {
    ...example,
    tripId: headsign,
    mode,
    headsign,
    tripFrom: { name: "Dundalk" },
    place: { ...example?.place, name, arrival: time, departure: time },
  };
}

async function openStation(
  name: string,
  alias: string,
  coordinates: number[],
  answer: (q: URLSearchParams) => object,
) {
  const station = {
    geometry: { coordinates },
    properties: { name, other_names: [alias], osm_key: "railway", osm_value: "station" },
  };
  const app = await openApp("/", {
    now: NOW,
    routes: {
      "/api/search/api": { features: [station] },
      [BOARD]: (_, url) => answer(url.searchParams),
    },
  });
  await fill(box("Search places and addresses"), name);
  await press("Enter");
  await screen.findByRole("article", { name });
  return {
    destinations: () => app.$$(".departure-headsign").map((el) => el.firstChild?.textContent),
    query: () => Object.fromEntries(app.asked(BOARD).at(-1)?.searchParams ?? []),
  };
}

test("the first Dublin Connolly result finds the station's trains in both directions", async () => {
  // The timetable puts Connolly 236 m from the search pin. Nearby buses are closer.
  const { destinations, query } = await openStation(
    "Dublin Connolly",
    "Connolly",
    [-6.2471357, 53.3527247],
    (q) => ({
      stopTimes:
        q.get("radius") === "150"
          ? []
          : [
              row("Connolly", "Bray"),
              row("Dublin Pearse", "Elsewhere"),
              row("Five Lamps", "Town", "BUS"),
            ],
    }),
  );
  await waitFor(() => expect(destinations()).toEqual(["Bray"]));
  await click(button("Arrivals"));
  await waitFor(() => expect(destinations()).toEqual(["from Dundalk"]));
  expect(query()).toMatchObject({
    center: "53.352725,-6.247136",
    radius: "250",
    n: "60",
    arriveBy: "true",
    direction: "LATER",
    mode: expect.stringContaining("REGIONAL_RAIL"),
  });
  expect(query().mode).not.toContain("BUS");
});

test("a train found beyond the local buses stays on the board through a refresh and filters", async () => {
  const suburban = row("Gare Montparnasse", "Rambouillet", "SUBURBAN", 53);
  const train = row("Paris Montparnasse Hall 1 - 2", "Bordeaux", "HIGHSPEED_RAIL");
  const bus = row("Gare Montparnasse", "Opéra", "BUS", 51);
  let local = [bus];
  const { destinations, query } = await openStation(
    "Gare Montparnasse",
    "Paris Montparnasse Hall 1 & 2",
    [2.3191085, 48.8400624],
    (q) => {
      if (q.get("radius") === "250") return { stopTimes: [train, suburban] };
      if (q.get("mode")?.includes("SUBURBAN")) return { stopTimes: [suburban] };
      return { stopTimes: local };
    },
  );
  await waitFor(() => expect(destinations()).toEqual(["Bordeaux", "Opéra", "Rambouillet"]));
  // A later board reaches the suburban train at both radii. Keep one listing and the TGV.
  local = [row("Gare Montparnasse", "Bastille", "BUS", 52), suburban];
  await tick(60_000);
  await waitFor(() => expect(destinations()).toEqual(["Bordeaux", "Bastille", "Rambouillet"]));
  await click(button("Train"));
  expect(query().radius).toBe("250");
  await waitFor(() => expect(destinations()).toEqual(["Bordeaux", "Rambouillet"]));
  await click(button("Bus"));
  await waitFor(() => expect(destinations()).toEqual(["Bastille"]));
  expect(query().radius).toBe("150");
});
