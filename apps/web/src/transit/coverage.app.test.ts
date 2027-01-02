// @vitest-environment page
import { expect, test } from "vitest";
import { box, button, click, openApp, option, screen, waitFor } from "../test/app.tsx";
import { driveRoutes } from "../test/drive.ts";
import connections from "./fixtures/plan-koeln-duesseldorf.json" with { type: "json" };

const PLAN = "/api/transit/v6/plan";

test("a country without timetables says why there is no connection, or not all of them", async () => {
  const ANKARA_ISTANBUL =
    "/?dir=32.8597,39.9334;28.9784,41.0082&names=Ankara|Istanbul&mode=transit";
  await openApp(ANKARA_ISTANBUL, { routes: driveRoutes });
  expect(await screen.findByText(/Türkiye: public transport is not available yet/)).toBeTruthy();
  // only cross-border lines from the neighbours' timetables
  const { $ } = await openApp(ANKARA_ISTANBUL, {
    routes: { ...driveRoutes, [PLAN]: connections },
  });
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
  expect(
    await screen.findByText(/Türkiye: local buses, trams and trains aren't included yet/),
  ).toBeTruthy();
});

test("a trip in Italy says that a train may exist though none is shown", async () => {
  const MILAN_ROME = "/?dir=9.19,45.4642;12.4964,41.9028&names=Milano|Roma&mode=transit";
  const { $ } = await openApp(MILAN_ROME, { routes: { ...driveRoutes, [PLAN]: connections } });
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
  expect(
    await screen.findByText(/Italy: most trains and some cities' metros are missing here/),
  ).toBeTruthy();
});

test("a trip in Warsaw says that the metro is missing", async () => {
  const WARSAW = "/?dir=21.0653,52.1318;21.0106,52.2305&names=Kabaty|Centrum&mode=transit";
  const { $ } = await openApp(WARSAW, { routes: { ...driveRoutes, [PLAN]: connections } });
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
  expect(
    await screen.findByText(/Poland: Many trains and Warsaw's metro are missing here/),
  ).toBeTruthy();
});

test("public transport in Czechia says that many timetables are missing", async () => {
  const PRAGUE_BRNO = "/?dir=14.4353,50.083;16.6128,49.1908&names=Praha|Brno&mode=transit";
  const note = /Czechia: only some timetables are included so far/;
  await openApp(PRAGUE_BRNO, { routes: driveRoutes });
  expect(await screen.findByText("No route found.")).toBeTruthy();
  expect(await screen.findByText(note)).toBeTruthy();
  const { $ } = await openApp(PRAGUE_BRNO, { routes: { ...driveRoutes, [PLAN]: connections } });
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
  expect(await screen.findByText(note)).toBeTruthy();
});

test("to be there by a time that no trip can make any more says so", async () => {
  const at = (min: number) => encodeURIComponent(new Date(Date.now() + min * 60_000).toISOString());
  const trip = "/?dir=6.9583,50.9413;6.7735,51.2277&names=K%C3%B6ln|D%C3%BCsseldorf&mode=transit";
  const tooLate = "No connection that you can still catch arrives by then.";
  await openApp(`${trip}&at=${at(10)}&arrive=1`, { routes: driveRoutes });
  expect(await screen.findByText(tooLate)).toBeTruthy();
  // (the service couldn't plan it at all)
  await openApp(`${trip}&at=${at(10)}&arrive=1`, {
    routes: { ...driveRoutes, [PLAN]: () => new Response("", { status: 400 }) },
  });
  expect(await screen.findByText("No route found.")).toBeTruthy();
  // (a time that is over, or one to leave at: there is none at all)
  for (const other of [`${at(-60)}&arrive=1`, at(10)]) {
    await openApp(`${trip}&at=${other}`, { routes: driveRoutes });
    expect(await screen.findByText("No route found.")).toBeTruthy();
  }
});

test("the server names the timetables' publishers, also ones the app wasn't built with", async () => {
  const credits = {
    timetables: [
      { name: "SNCF", licence: "CC BY 4.0", url: "https://sncf.example/" },
      { name: "No address", licence: "CC0", url: "javascript:alert(1)" },
    ],
    realtime: [{ name: "DELFI e.V.", licence: "CC BY-SA 4.0", url: "https://delfi.example/" }],
    sharing: [],
    page: "/api/transit/v1/credits",
  };
  await openApp("/?dir=6.9583,50.9413;6.7942,51.2199&names=A|B&mode=transit", {
    routes: { ...driveRoutes, [PLAN]: { ...connections, credits } },
  });
  const line = (await screen.findByRole("link", { name: "SNCF" })).closest("p");
  expect(line?.textContent).toBe(
    "Timetables: SNCF (CC BY 4.0) · No address (CC0) · all publishers and licences · MOTIS (MIT)" +
      "Delays and alerts: DELFI e.V. (CC BY-SA 4.0)",
  );
  // the alerts' licence isn't the timetable's
  expect(screen.getByRole<HTMLAnchorElement>("link", { name: "CC BY-SA 4.0" }).href).toBe(
    "https://creativecommons.org/licenses/by-sa/4.0/",
  );
  expect(
    screen.getByRole<HTMLAnchorElement>("link", { name: "all publishers and licences" }).href,
  ).toBe("http://localhost:5173/api/transit/v1/credits?lang=en");
});

test("step-free walks are asked for, kept in the link and explained", async () => {
  const { $, asked } = await openApp(
    "/?dir=6.9583,50.9413;6.7942,51.2199&names=Kölner Dom|Düsseldorf Hbf&mode=transit",
    { routes: { ...driveRoutes, [PLAN]: connections } },
  );
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
  const profiles = () => asked(PLAN).map((url) => url.searchParams.get("pedestrianProfile"));
  expect(profiles()).not.toContain("WHEELCHAIR");
  await click($(".options-toggle"));
  await click(screen.getByLabelText("Wheelchair – prefer step-free walks"));
  expect(screen.getByText(/We still show trips with steps or unchecked walks/)).toBeTruthy();
  await waitFor(() => expect(profiles().at(-1)).toBe("WHEELCHAIR"));
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
  expect(new URLSearchParams(location.search).get("wc")).toBe("1");
});

test("the warning about a country follows a refreshed start and ignores a skipped stop", async () => {
  let plan: Response | object = connections;
  const { $, asked, device } = await openApp(
    "/?dir=;19.2582,42.4455;9.524,47.1395&names=|Millennium Bridge|Vaduz&mode=transit",
    { position: [19.2636, 42.4411], routes: { ...driveRoutes, [PLAN]: () => plan } },
  );
  await click(box("Start"));
  await click(await option("Your location"));
  const warning = () =>
    screen.queryByText(/Montenegro: local buses, trams and trains aren't included yet/);
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
  await waitFor(() => expect(warning()).not.toBeNull());

  // from Schaan to Vaduz: the bridge, which Transit skips, is the only point in Montenegro left
  await device.move([9.5091, 47.1666]);
  await click(button("Refresh route"));
  await waitFor(() =>
    expect(asked(PLAN).at(-1)?.searchParams.get("fromPlace")).toBe("47.166600,9.509100"),
  );
  await waitFor(() => expect(button("Refresh route").getAttribute("aria-busy")).toBe("false"));
  expect($(".itinerary-option")).not.toBeNull();
  expect(warning()).toBeNull();

  plan = new Response("", { status: 404 });
  await click(button("Refresh route"));
  expect(await screen.findByText("No route found.")).toBeTruthy();
});

test("a server with too many plans to make says so", async () => {
  let plan: Response | object = new Response("", { status: 503 });
  const { $ } = await openApp("/?dir=6.9583,50.9413;6.7942,51.2199&names=A|B&mode=transit", {
    routes: { ...driveRoutes, [PLAN]: () => plan },
  });
  expect(await screen.findByText(/Many trips are being planned right now/)).toBeTruthy();
  plan = connections;
  await click(button("Try again"));
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
});

test("a trip among stops whose timetable has ended says so, with connections and without", async () => {
  const MILAN = "/?dir=9.19,45.4642;9.2042,45.4841&names=Duomo|Centrale&mode=transit";
  const note =
    /Near your start or destination, we don't have all timetables from Friday, January 1 yet/;
  const noTimetable = { from: "2027-01-01" };
  let plan: object = { itineraries: [], direct: [], noTimetable };
  const { $ } = await openApp(MILAN, { routes: { ...driveRoutes, [PLAN]: () => plan } });
  expect(await screen.findByText(note)).toBeTruthy();
  expect(screen.getByText("No route found.")).toBeTruthy();
  plan = { ...connections, noTimetable };
  await click(button("Refresh route"));
  await waitFor(() => expect($(".itinerary-option")).not.toBeNull());
  expect(screen.getByText(note)).toBeTruthy();
  // (the new file is there)
  plan = connections;
  await click(button("Refresh route"));
  await waitFor(() => expect(screen.queryByText(note)).toBeNull());
  expect($(".itinerary-option")).not.toBeNull();
});
