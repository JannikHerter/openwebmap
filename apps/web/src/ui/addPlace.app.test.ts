// @vitest-environment page
import { expect, test } from "vitest";
import {
  type App,
  act,
  box,
  button,
  change,
  click,
  fill,
  goBack,
  goForward,
  later,
  openApp,
  option,
  press,
  screen,
  waitFor,
} from "../test/app.tsx";
import { DRIVE, driveRoutes, recorded } from "../test/drive.ts";

/**
 * "Add a missing place" (AddPlacePanel.tsx): from a search that doesn't find it and from a
 * spot on the map, a form whose pin the map moves, sent as an OSM note through our places
 * service.
 */
const NOTES = "/api/places/v1/notes";
const NOTE = { id: 7, url: "https://www.openstreetmap.org/note/7" };
const notesOf = ({ requests }: App) =>
  Promise.all(requests.filter((r) => r.url.endsWith(NOTES)).map((r) => r.clone().json()));

const field = (label: string | RegExp) => screen.getByLabelText<HTMLInputElement>(label);
const send = () => screen.getByRole<HTMLButtonElement>("button", { name: "Send to OpenStreetMap" });
/** The coordinates the form shows for its pin (latitude first). */
const pin = ({ $ }: Pick<App, "$">) => $(".add-place-pin bdi")?.textContent;
const tap = ({ map }: App, at: [number, number]) => act(async () => map.pointer("click", at));

test("a place search can't find becomes a note with suggested tags", async () => {
  const app = await openApp("/", { routes: { [NOTES]: NOTE } });
  const { $ } = app;
  const search = box("Search places and addresses");
  await fill(search, "Physio Müller");
  await screen.findByText("No results");
  // the last option of the list, by keyboard too
  await option("Can't find it? Add a missing place");
  await press("ArrowDown");
  await press("Enter");

  await screen.findByRole("heading", { name: "Add a missing place" });
  expect(field("Name").value).toBe("Physio Müller");
  await change(field("Kind of place"), "Physiotherapist");
  await tap(app, [6.9583, 50.9413]);
  expect(send().disabled).toBe(false);
  await fill(field(/Website/), "not a site");
  screen.getByText(/Please check the website/);
  expect(send().disabled).toBe(true);
  await fill(field(/Website/), "physio-mueller.de");
  await fill(field(/Phone/), "0221 123456");
  await fill(field(/Opening hours/), "Mo–Fr 8–18");
  expect(send().disabled).toBe(false);
  // the note is public: Enter in a field doesn't send it, only the button does
  await press("Enter", field(/Phone/));
  expect(await notesOf(app)).toEqual([]);

  await click(send());
  await screen.findByText(/Thank you/);
  expect($(".add-place")?.textContent).toContain("next monthly map update");
  expect(await notesOf(app)).toEqual([
    {
      lat: 50.9413,
      lon: 6.9583,
      text: [
        "Missing place: Physio Müller",
        "Kind of place: Physiotherapist",
        "Opening hours: Mo–Fr 8–18",
        "",
        "Suggested tags:",
        "name=Physio Müller",
        "healthcare=physiotherapist",
        "website=https://physio-mueller.de/",
        "phone=0221 123456",
      ].join("\n"),
    },
  ]);

  // the pin stays where the note is: a tap on the map no longer moves it
  await tap(app, [6.96, 50.95]);
  // kept on this device, with the note's link, where the note is
  await click(button("Save to my places"));
  expect(button("Saved")).toHaveProperty("disabled", true);
  expect(JSON.parse(localStorage.getItem("owm:saved") ?? "[]")).toMatchObject([
    {
      name: "Physio Müller",
      category: "healthcare=physiotherapist",
      note: "Reported to OpenStreetMap: https://www.openstreetmap.org/note/7",
      lngLat: [6.9583, 50.9413],
    },
  ]);
  await click(button("Close"));
  expect($(".add-place")).toBeNull();
});

test("nothing is sent until the user has put the pin on the place", async () => {
  const app = await openApp("/", { routes: { [NOTES]: NOTE } });
  await fill(box("Search places and addresses"), "Physio Müller");
  await click(await option("Can't find it? Add a missing place"));
  await change(field("Kind of place"), "Physiotherapist");
  // complete, but its pin is only where the map looked
  expect(app.$(".add-place-pin")?.textContent).toContain("Where is it?");
  expect(send().disabled).toBe(true);
  await tap(app, [6.9583, 50.9413]);
  expect(pin(app)).toBe("50.94130, 6.95830");
  expect(send().disabled).toBe(false);
});

test("a dropped pin's card adds a place there; back returns to the card", async () => {
  const answer = later();
  const app = await openApp("/?place=6.958300,50.941300", {
    routes: { [NOTES]: () => answer.promise },
  });
  const { $ } = app;
  await click(button("Add a place here"));
  expect(pin(app)).toBe("50.94130, 6.95830");
  await fill(field("Name"), "Repair-Café Dom");
  // "something else" needs a word on what it is
  await change(field("Kind of place"), "Something else");
  expect(send().disabled).toBe(true);
  await fill(field("What is it?"), "A repair café, every 1st Saturday");
  await click(send());
  await goBack();
  expect($(".place-card h2")?.textContent).toBe("Dropped pin");
  await goForward();
  // on its way: the pin stays, the form can't be cancelled (the note would go out unseen)
  expect(button("Sending…")).toHaveProperty("disabled", true);
  expect(button("Cancel")).toHaveProperty("disabled", true);
  expect(field("What is it?").value).toBe("A repair café, every 1st Saturday");
  await tap(app, [6.97, 50.95]);
  expect(pin(app)).toBe("50.94130, 6.95830");
  await answer.resolve(NOTE);
  await screen.findByText(/Thank you/);
  expect(await notesOf(app)).toEqual([
    {
      lat: 50.9413,
      lon: 6.9583,
      text: "Missing place: Repair-Café Dom\nA repair café, every 1st Saturday\n\nSuggested tags:\nname=Repair-Café Dom",
    },
  ]);

  // closed or cancelled: the pin's card again
  await click(button("Close"));
  expect($(".place-card h2")?.textContent).toBe("Dropped pin");
  await click(button("Add a place here"));
  await click(button("Cancel"));
  expect($(".place-card h2")?.textContent).toBe("Dropped pin");
});

test("a note answered while away restores its draft on failure and its receipt on success", async () => {
  const first = later();
  const retry = later();
  let attempts = 0;
  const app = await openApp("/?place=6.958300,50.941300", {
    routes: { [NOTES]: () => (++attempts === 1 ? first : retry).promise },
  });
  await click(button("Add a place here"));
  await fill(field("Name"), "Morning Bakery");
  await change(field("Kind of place"), "Bakery");
  await fill(field(/Opening hours/), "Mo-Fr 8-18");
  await fill(field(/Website/), "bakery.example");
  await fill(field(/Phone/), "0221 123456");
  await goBack();
  await goForward();
  expect(send().disabled).toBe(false);
  await click(send());
  expect(JSON.stringify(history.state)).not.toContain("0221 123456");
  await goBack();
  await first.resolve(new Response(null, { status: 429 }));
  await goForward();
  screen.getByText(/Too many notes/);
  expect(field("Name").value).toBe("Morning Bakery");
  expect(field("Kind of place").value).toBe("bakery");
  expect(field(/Opening hours/).value).toBe("Mo-Fr 8-18");
  expect(field(/Website/).value).toBe("bakery.example");
  expect(field(/Phone/).value).toBe("0221 123456");
  await click(send());
  await goBack();
  await retry.resolve(NOTE);
  expect(app.$(".add-place")).toBeNull();
  await goForward();
  expect(screen.getByRole("link", { name: "View the note" })).toHaveProperty("href", NOTE.url);
  expect(app.$(".add-place form")).toBeNull();
  expect(await notesOf(app)).toHaveLength(2);
});

test("a house's card offers to add a place too: shops are in houses", async () => {
  await openApp("/?place=6.958300,50.941300&name=Domkloster%204&cat=place=house");
  await screen.findByRole("article", { name: "Domkloster 4" });
  button("Add a place here");
});

test("the map's menu opens the form there; cancel returns to the directions", async () => {
  const app = await openApp(DRIVE, {
    routes: {
      ...driveRoutes,
      "/api/route/route": { trip: recorded.trip, alternates: [recorded.trochtelfingen] },
    },
  });
  const { map, $, $$ } = app;
  await waitFor(() => expect($$(".route-option")).toHaveLength(2));
  const chosen = () => $$(".route-option").map((el) => el.classList.contains("selected"));
  await click($$(".route-option")[1]);
  expect(chosen()).toEqual([false, true]);
  const addHere = async (at: [number, number]) => {
    await act(async () => map.pointer("contextmenu", at));
    await click(button("Add a missing place here"));
  };
  await addHere([9.3, 48.3]);
  // the spot of the menu is where the user meant: the pin is placed already
  expect(pin(app)).toBe("48.30000, 9.30000");
  expect(field("Name").value).toBe("");
  await fill(field("Name"), "Bäckerei");
  // the menu again: a new, empty form
  await addHere([9.31, 48.31]);
  expect(pin(app)).toBe("48.31000, 9.31000");
  expect(field("Name").value).toBe("");
  // the trip is still there
  await click(button("Cancel"));
  expect($(".add-place")).toBeNull();
  expect($(".route-summary")).not.toBeNull();
  expect(chosen()).toEqual([false, true]);
});
