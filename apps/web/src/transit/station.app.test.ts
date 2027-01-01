// @vitest-environment page
import { expect, test } from "vitest";
import { box, button, click, fill, later, openApp, screen, tick, waitFor } from "../test/app.tsx";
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
  await click((await screen.findAllByRole("option"))[0]);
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
  let down = false;
  const { destinations, query } = await openStation(
    "Gare Montparnasse",
    "Paris Montparnasse Hall 1 & 2",
    [2.3191085, 48.8400624],
    (q) => {
      if (q.get("radius") === "250")
        return down ? new Response("", { status: 503 }) : { stopTimes: [train, suburban] };
      if (q.get("mode")?.includes("SUBURBAN")) return { stopTimes: [suburban] };
      return { stopTimes: local };
    },
  );
  await waitFor(() => expect(destinations()).toEqual(["Bordeaux", "Opéra", "Rambouillet"]));
  // A later board reaches the suburban train at both radii. Keep one listing and the TGV.
  local = [row("Gare Montparnasse", "Bastille", "BUS", 52), suburban];
  await tick(60_000);
  await waitFor(() => expect(destinations()).toEqual(["Bordeaux", "Bastille", "Rambouillet"]));
  // Once matched, the trains are part of the board that a failed refresh must keep.
  down = true;
  await tick(60_000);
  await screen.findByText(/Couldn’t be updated/);
  expect(destinations()).toEqual(["Bordeaux", "Bastille", "Rambouillet"]);
  down = false;
  await click(button("Train"));
  expect(query().radius).toBe("250");
  await waitFor(() => expect(destinations()).toEqual(["Bordeaux", "Rambouillet"]));
  await click(button("Bus"));
  await waitFor(() => expect(destinations()).toEqual(["Bastille"]));
  expect(query().radius).toBe("150");
});

test.each([150, 250])(
  "a shared board uses late aliases without reloading (%i m)",
  async (radius) => {
    const info = later();
    const link = `/?place=6.9,50.9&name=Cologne+Central&cat=railway=station&osm=n${radius}`;
    const train = row("Köln Hbf", "Berlin");
    const { asked } = await openApp(link, {
      now: NOW,
      routes: {
        "/api/search/api": () => info.promise,
        [BOARD]: (_, url) => ({
          stopTimes: Number(url.searchParams.get("radius")) === radius ? [train] : [],
        }),
      },
    });
    if (radius === 150) await screen.findByText("Berlin");
    else await waitFor(() => expect(asked(BOARD).at(-1)?.searchParams.get("radius")).toBe("250"));
    const before = asked(BOARD).length;
    const name = "Köln Hauptbahnhof";
    const properties = { osm_type: "N", osm_id: radius, name, other_names: ["Köln Hbf"] };
    await info.resolve({ features: [{ geometry: { coordinates: [6.9, 50.9] }, properties }] });
    await screen.findByText(name);
    await screen.findByText("Berlin");
    expect(asked(BOARD)).toHaveLength(before);
    expect(
      asked("/api/search/api").filter((u) => u.searchParams.get("lang") === "en"),
    ).toHaveLength(1);
  },
);

test("trains further out don't hide that the timetable of the station's own stops has ended", async () => {
  const ended = { from: "2026-11-15" };
  let trains = [row("Milano Centrale", "Torino")];
  let down = true;
  const { destinations } = await openStation(
    "Milano Centrale",
    "Centrale",
    [9.2042, 45.4841],
    (q) => {
      if (q.get("radius") === "150") return { stopTimes: [], noTimetable: ended };
      return down ? new Response("", { status: 503 }) : { stopTimes: trains };
    },
  );
  // Not even a failed search for them does.
  await screen.findByText(/^We have no timetable for this stop/);
  down = false;
  await tick(60_000);
  await waitFor(() => expect(destinations()).toEqual(["Torino"]));
  await screen.findByText(/^Some departures may be missing here/);
  trains = [];
  await click(button("Arrivals"));
  await screen.findByText(/^We have no timetable for this stop/);
});
