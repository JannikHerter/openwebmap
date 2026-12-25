// @vitest-environment page
import { expect, test } from "vitest";
import {
  type App,
  box,
  button,
  click,
  fill,
  openApp,
  option,
  type Routes,
  screen,
  waitFor,
  within,
} from "../test/app.tsx";

const NOTES = "/api/places/v1/notes";
const sending: Routes = { [NOTES]: { id: 1, url: "https://www.openstreetmap.org/note/1" } };

/** The notes sent to OpenStreetMap so far. */
const notes = ({ requests }: App) =>
  Promise.all(
    requests
      .filter((r) => new URL(r.url).pathname === NOTES)
      .map((r) => r.clone().json() as Promise<{ lat: number; lon: number; text: string }>),
  );

/** An answer of the search service with one place. */
const found = (coordinates: [number, number], properties: object) => ({
  type: "FeatureCollection",
  features: [{ type: "Feature", geometry: { type: "Point", coordinates }, properties }],
});

/** A restaurant with these OSM tags, as the card's lookup finds it. */
const restaurant = (extra: Record<string, string>): Routes => ({
  ...sending,
  "/api/search/api": found([13.38769, 52.49349], {
    osm_type: "N",
    osm_id: 900001,
    osm_key: "amenity",
    osm_value: "restaurant",
    type: "house",
    name: "Testlokal",
    street: "Mehringdamm",
    housenumber: "36",
    postcode: "10961",
    city: "Berlin",
    countrycode: "DE",
    extra,
  }),
});
const RESTAURANT = "/?place=13.38769,52.49349&name=Testlokal&osm=n900001";

test("a reported problem goes to OpenStreetMap as a note at the place", async () => {
  const app = await openApp("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom", {
    routes: sending,
  });
  await click(button("Report a problem"));
  const dialog = within(screen.getByRole("dialog", { name: "Report a problem" }));
  const send = dialog.getByRole<HTMLButtonElement>("button", { name: "Send to OpenStreetMap" });
  const field = dialog.getByLabelText("What is wrong or missing here?");
  expect(send.disabled).toBe(true);
  await fill(field, "closed");
  expect(send.disabled).toBe(true);
  await fill(field, "The south portal entrance is closed for works.");
  await click(send);
  expect((await dialog.findByRole("status")).textContent).toMatch(/Thank you/);
  expect(dialog.getByRole("link").getAttribute("href")).toBe(
    "https://www.openstreetmap.org/note/1",
  );
  expect(await notes(app)).toEqual([
    {
      lat: 50.9413,
      lon: 6.9583,
      text: "Kölner Dom: The south portal entrance is closed for works.",
    },
  ]);
  await click(dialog.getByRole("button", { name: "Close" }));
  expect(screen.queryByRole("dialog")).toBeNull();
});

test("a place from Overture Maps names its source and licence, and its note says it isn't in OSM", async () => {
  // as the search index has it (scripts/data/build-overture.sh): no OSM id, the source as a tag
  const routes: Routes = {
    ...sending,
    "/api/search/api": found([7.0612, 50.8853], {
      osm_key: "amenity",
      osm_value: "dentist",
      type: "other",
      name: "Zahnarztpraxis Testmann",
      street: "Kaiserstraße 11",
      postcode: "51145",
      city: "Köln",
      countrycode: "DE",
      extra: { "overture:id": "08f1fa0b4a1c2d3e", "overture:source": "Foursquare" },
    }),
  };
  const SOURCE =
    "Not in OpenStreetMap yet. Data: Overture Maps Foundation · Foursquare (Apache-2.0)";
  const { $ } = await openApp("/#map=14/50.8853/7.0612", { routes });
  await fill(box("Search places and addresses"), "Zahnarztpraxis Testmann");
  await click(await option(/Zahnarztpraxis Testmann/));
  await waitFor(() => expect($(".place-source")?.textContent).toBe(SOURCE));
  expect(screen.getByRole("link", { name: "Apache-2.0" }).getAttribute("href")).toBe(
    "https://www.apache.org/licenses/LICENSE-2.0",
  );
  // nothing in OSM to edit
  expect(screen.queryByRole("link", { name: /Improve this place/ })).toBeNull();

  // a reload (or the shared link) still knows where the place comes from
  await waitFor(() =>
    expect(location.search).toMatch(/[?&]ov=Foursquare&ovid=08f1fa0b4a1c2d3e(&|$)/),
  );
  const again = await openApp(location.href, { routes: sending });
  await waitFor(() => expect(again.$(".place-source")?.textContent).toBe(SOURCE));
  await click(button("Report a problem"));
  const dialog = within(screen.getByRole("dialog", { name: "Report a problem" }));
  await fill(
    dialog.getByLabelText("What is wrong or missing here?"),
    "The practice moved away in 2025.",
  );
  await click(dialog.getByRole("button", { name: "Send to OpenStreetMap" }));
  await dialog.findByRole("status");
  expect((await notes(again))[0]?.text).toBe(
    "Zahnarztpraxis Testmann: The practice moved away in 2025.\n(Overture Maps place, not in OSM: 08f1fa0b4a1c2d3e)",
  );
});

test("changed opening hours are picked, starting from the ones the map has", async () => {
  const app = await openApp(RESTAURANT, {
    routes: restaurant({ opening_hours: "Mo-Fr 11:00-22:00; Sa 12:00-22:00" }),
  });
  await screen.findAllByText(/Opening hours|Open now|Closed/);
  await click(button("Report a problem"));
  const dialog = within(screen.getByRole("dialog", { name: "Report a problem" }));
  const press = (name: string, block = 0) =>
    click(
      within(
        dialog.getAllByRole("group", { name: /^Opening hours/ })[block] as HTMLElement,
      ).getByRole("button", { name }),
    );
  const send = dialog.getByRole<HTMLButtonElement>("button", { name: "Send to OpenStreetMap" });
  await click(dialog.getByRole("button", { name: "Pick the opening hours" }));
  expect(document.activeElement?.textContent).toBe("Sun");
  const times = () =>
    dialog.getAllByLabelText<HTMLInputElement>(/^(From|Until)$/).map((input) => input.value);
  expect(times()).toEqual(["11:00", "22:00", "12:00", "22:00"]);
  // as the map has it: nothing to report yet
  expect(send.disabled).toBe(true);

  // a break on weekdays, longer on Saturday with the Friday, closed on Sunday
  await press("Add a break");
  expect(times()).toEqual(["11:00", "", "", "22:00", "12:00", "22:00"]);
  const [, breakFrom, breakTo] = dialog.getAllByLabelText(/^(From|Until)$/);
  await fill(breakFrom as Element, "14:00");
  await fill(breakTo as Element, "17:30");
  await press("Friday", 1);
  await fill(dialog.getAllByLabelText("Until")[2] as Element, "01:00");
  dialog.getByText("the next day");
  await click(dialog.getByRole("button", { name: "Other hours on other days" }));
  await press("Closed", 2);
  await press("Sunday", 2);
  await click(send);
  await dialog.findByRole("status");
  expect((await notes(app))[0]?.text).toBe(
    [
      "Testlokal: Opening hours",
      "Opening hours on the map so far: Mo-Fr 11:00-22:00; Sa 12:00-22:00",
      "https://www.openstreetmap.org/node/900001",
      "",
      "Suggested tags:",
      "opening_hours=Su off; Mo-Th 11:00-14:00,17:30-22:00; Fr-Sa 12:00-01:00",
    ].join("\n"),
  );
});

test("hours that are too detailed to pick are described in words", async () => {
  const app = await openApp(RESTAURANT, {
    routes: restaurant({ opening_hours: "Apr-Oct Mo-Su 11:00-22:00" }),
  });
  await screen.findAllByText(/Opening hours|Open now|Closed/);
  await click(button("Report a problem"));
  const dialog = within(screen.getByRole("dialog", { name: "Report a problem" }));
  await click(dialog.getByRole("button", { name: "Pick the opening hours" }));
  dialog.getByText("Apr-Oct Mo-Su 11:00-22:00");
  const send = dialog.getByRole<HTMLButtonElement>("button", { name: "Send to OpenStreetMap" });
  expect(send.disabled).toBe(true);
  await fill(dialog.getByLabelText("What is wrong or missing here?"), "Open in March, too");
  await click(send);
  await dialog.findByRole("status");
  expect((await notes(app))[0]?.text).toBe(
    "Testlokal: Open in March, too\n" +
      "Opening hours on the map so far: Apr-Oct Mo-Su 11:00-22:00\n" +
      "https://www.openstreetmap.org/node/900001",
  );
});

test("a restaurant's card links its menu and says how to reserve", async () => {
  await openApp(RESTAURANT, {
    routes: restaurant({
      "website:menu": "https://testlokal.example/speisekarte.pdf",
      "reservation:website": "https://testlokal.example/reserve",
      reservation: "recommended",
      delivery: "Mo-Su 17:00-22:00",
      outdoor_seating: "sidewalk",
    }),
  });
  expect((await screen.findByRole("link", { name: "Menu" })).getAttribute("href")).toBe(
    "https://testlokal.example/speisekarte.pdf",
  );
  const reserve = screen.getByRole("link", { name: "Reserve a table · testlokal.example" });
  expect(reserve.getAttribute("href")).toBe("https://testlokal.example/reserve");
  expect(reserve.getAttribute("target")).toBe("_blank");
  expect(reserve.getAttribute("rel")).toContain("noreferrer");
  const features = within(screen.getByRole("list", { name: "Features" }))
    .getAllByRole("listitem")
    .map((item) => item.textContent?.trim());
  for (const feature of ["Reservation recommended", "Delivery", "Outdoor seating"])
    expect(features).toContainEqual(expect.stringContaining(feature));
  expect(screen.queryByRole("button", { name: "Add the menu" })).toBeNull();
});

test("a missing menu link goes to OpenStreetMap as a note", async () => {
  const app = await openApp(RESTAURANT, {
    routes: restaurant({ website: "https://testlokal.example" }),
  });
  await click(await screen.findByRole("button", { name: "Add the menu" }));
  const dialog = within(screen.getByRole("dialog", { name: "Add a link to the menu" }));
  const send = dialog.getByRole<HTMLButtonElement>("button", { name: "Send to OpenStreetMap" });
  const field = dialog.getByLabelText(/^Link to the menu/);
  await fill(field, "speisekarte");
  expect(send.disabled).toBe(true);
  expect(dialog.getByText(/Please enter a web address/)).toBeTruthy();
  await fill(field, "testlokal.example/karte");
  await click(send);
  expect((await dialog.findByRole("status")).textContent).toMatch(/Thank you/);
  expect(await notes(app)).toEqual([
    {
      lat: 52.49349,
      lon: 13.38769,
      text:
        "Testlokal: link to the menu: https://testlokal.example/karte\n" +
        "(website:menu=* https://www.openstreetmap.org/node/900001)",
    },
  ]);
});

test("the menu note is written in the user's language", async () => {
  const app = await openApp(RESTAURANT, { stored: { language: "de" }, routes: restaurant({}) });
  await click(await screen.findByRole("button", { name: "Speisekarte ergänzen" }));
  const dialog = within(screen.getByRole("dialog", { name: "Link zur Speisekarte ergänzen" }));
  await fill(dialog.getByLabelText(/^Link zur Speisekarte/), "https://testlokal.example/karte");
  await click(dialog.getByRole("button", { name: "An OpenStreetMap senden" }));
  await dialog.findByRole("status");
  expect((await notes(app))[0]?.text).toBe(
    "Testlokal: Link zur Speisekarte: https://testlokal.example/karte\n" +
      "(website:menu=* https://www.openstreetmap.org/node/900001)",
  );
});

test("a note the service turns down can be sent again", async () => {
  let answer: Response | object = new Response("{}", { status: 429 });
  await openApp("/?place=6.958300,50.941300&name=K%C3%B6lner%20Dom", {
    routes: { [NOTES]: () => answer },
  });
  await click(button("Report a problem"));
  const dialog = within(screen.getByRole("dialog", { name: "Report a problem" }));
  const field = dialog.getByLabelText<HTMLTextAreaElement>("What is wrong or missing here?");
  await fill(field, "The south portal entrance is closed.");
  await click(dialog.getByRole("button", { name: "Send to OpenStreetMap" }));
  await dialog.findByText(/Too many notes/);
  expect(field.value).toBe("The south portal entrance is closed.");
  answer = { id: 1, url: "https://www.openstreetmap.org/note/1" };
  await click(dialog.getByRole("button", { name: "Send to OpenStreetMap" }));
  await dialog.findByRole("status");
});
