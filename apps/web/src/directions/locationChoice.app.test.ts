// @vitest-environment page
import { expect, test } from "vitest";
import {
  type AppOptions,
  act,
  box,
  button,
  click,
  fill,
  fix,
  focused,
  goBack,
  openApp,
  option,
  press,
  screen,
  tick,
  waitFor,
} from "../test/app.tsx";
import { straightRoutes } from "../test/router.ts";

/** Hold the browser's GPS replies until after the next user action. */
function holdLocation() {
  const replies: ((allowed: boolean) => void)[] = [];
  navigator.geolocation.getCurrentPosition = (success, error) => {
    replies.push((allowed) => {
      if (allowed) success(fix([13.405, 52.52]));
      else error?.({ code: 1, PERMISSION_DENIED: 1 } as GeolocationPositionError);
    });
  };
  navigator.geolocation.watchPosition = (success, error) => {
    navigator.geolocation.getCurrentPosition(success, error);
    return replies.length;
  };
  return (result: "allow" | "deny") =>
    act(async () => {
      const reply = replies.shift();
      if (!reply) throw new Error("No pending location request");
      reply(result === "allow");
    });
}

async function chooseStart(path = "/?view=directions", options: AppOptions = {}) {
  const app = await openApp(path, options);
  const reply = holdLocation();
  await click(box("Start"));
  await click(await option("Your location"));
  return { ...app, reply };
}

/** With a clock: past the delayed focus on the next empty stop. */
const NOW = { now: "2026-03-10T12:00:00Z" };
const focusSettled = () => tick(250);

const TO_BERLIN = "/?dir=;13.405,52.52&names=|Berlin";

const shortcuts = {
  saved: [{ id: "office", name: "Office", lngLat: [13.39, 52.51], label: "work" }],
  recent: [{ id: "museum", name: "Museum", lngLat: [13.4, 52.52] }],
};

test("a late fix for Work cannot plan a different trip after Back", async () => {
  const { asked, $ } = await openApp("/", { stored: shortcuts });
  const reply = holdLocation();
  await click($(".shortcuts .list-item"));
  expect(box("Destination").value).toBe("Office");
  await click(button("Back"));
  await click(button("Directions"));
  await click(box("Destination"));
  await click(await option("Museum"));
  await reply("allow");
  expect(box("Start").value).toBe("");
  expect(asked("/api/route/route")).toHaveLength(0);
});

test("reopening Work after browser Back waits for its own position", async () => {
  const { $ } = await openApp("/", { stored: shortcuts });
  const reply = holdLocation();
  await click($(".shortcuts .list-item"));
  await goBack();
  await click($(".shortcuts .list-item"));
  await reply("allow");
  expect(box("Start").value).toBe("");
  await reply("allow");
  expect(box("Start").value).toBe("Your location");
});

test.each(["before", "after"])(
  "Work keeps a fix that arrives %s Back closes a place card",
  async (when) => {
    const { $, map } = await openApp("/", { mobile: true, stored: shortcuts });
    const reply = holdLocation();
    await click($(".shortcuts .list-item"));
    await act(async () => map.pointer("contextmenu", [13.381, 52.518]));
    await click(button("What's here?"));
    if (when === "before") await reply("allow");
    await goBack();
    if (when === "after") await reply("allow");
    expect(box("Start").value).toBe("Your location");
    expect(box("Destination").value).toBe("Office");
  },
);

test("a pinned route's fix leaves a station being typed into Start alone", async () => {
  await openApp("/", {
    stored: { "pinned-routes": ["dir=;13.413,52.521&names=|Alexanderplatz&mode=bicycle"] },
  });
  const reply = holdLocation();
  await click(button("Alexanderplatz Bike · Your location"));
  await fill(box("Start"), "Berlin Haupt");
  await reply("allow");
  expect(box("Start").value).toBe("Berlin Haupt");
});

test("Walk back still fills Start after adding a stop on the way to the car", async () => {
  await openApp("/?parked=1", {
    stored: { ...shortcuts, parking: { lngLat: [13.39, 52.51], at: "2026-03-10T11:30:00Z" } },
  });
  const reply = holdLocation();
  await click(button("Walk back"));
  await click(button("Add stop"));
  await click(box("Stop"));
  await click(await option("Museum"));
  await reply("allow");
  expect(box("Start").value).toBe("Your location");
  expect(box("Stop").value).toBe("Museum");
});

test("a late fix cannot reopen Directions after Back", async () => {
  const { reply, $ } = await chooseStart();
  await click(button("Back"));
  expect($(".home-panel")).not.toBeNull();
  await reply("allow");
  expect($(".home-panel")).not.toBeNull();
});

test("a late denial cannot take focus back from the next stop", async () => {
  const { reply, $ } = await chooseStart("/?view=directions", {
    stored: { recent: [{ id: "berlin", name: "Berlin", lngLat: [13.405, 52.52] }] },
  });
  await click(box("Start"));
  await click(await option("Berlin"));
  await focused(() => box("Destination"));
  await reply("deny");
  await focused(() => box("Destination"));
  expect($(".place-input-error")).toBeNull();
});

test("a late fix cannot replace a waypoint moved into the field", async () => {
  const { reply } = await chooseStart(TO_BERLIN);
  await click(button("Swap start and destination"));
  expect(box("Start").value).toBe("Berlin");
  await reply("allow");
  expect(box("Start").value).toBe("Berlin");
});

test("after swapping stops a late denial cannot end the new refresh or show a warning", async () => {
  const { reply, $ } = await chooseStart("/?dir=;13.37,52.525&names=|Berlin Hbf", {
    routes: straightRoutes(),
  });
  const refresh = () => button("Refresh route");
  const busy = () => refresh().getAttribute("aria-busy");
  await reply("allow");
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  await click(refresh());
  await click(button("Swap start and destination"));
  await waitFor(() => expect($(".route-summary")).not.toBeNull());
  expect(busy()).toBe("false");

  await click(refresh());
  await reply("deny");
  expect(busy()).toBe("true");
  expect($(".location-fallback")).toBeNull();
  await reply("allow");
  await waitFor(() => expect(busy()).toBe("false"));
});

test("removing Start invalidates its fix even when the new Start is empty too", async () => {
  const { reply } = await chooseStart("/?dir=;;");
  await click(screen.getAllByRole("button", { name: "Remove stop" })[0]);
  await reply("allow");
  expect(box("Start").value).toBe("");
});

test("a Start fix skips a filled Destination after the empty stop is removed", async () => {
  const { reply } = await chooseStart("/?dir=;;13.405,52.52&names=||Berlin", NOW);
  await click(screen.getAllByRole("button", { name: "Remove stop" })[1]);
  await reply("allow");
  expect(box("Start").value).toBe("Your location");
  await focusSettled();
  expect(document.activeElement).not.toBe(box("Destination"));
});

test("adding a stop and switching map pickers leave a Start fix valid", async () => {
  await openApp(TO_BERLIN);
  const reply = holdLocation();
  const pins = () => screen.getAllByRole("button", { name: "Click on the map to choose" });
  await click(pins()[0]);
  await click(box("Start"));
  await click(await option("Your location"));
  await click(button("Add stop"));
  await click(pins().at(-1));
  await reply("allow");
  expect(box("Start").value).toBe("Your location");
  expect(pins().at(-1)?.getAttribute("aria-pressed")).toBe("true");
});

test("only the latest location choice can fill the field or show an error", async () => {
  const { reply, $ } = await chooseStart(TO_BERLIN);
  await click(box("Start"));
  await click(await option("Your location"));
  await reply("allow");
  expect(box("Start").value).toBe("");
  await reply("deny");
  expect($(".place-input-error")).not.toBeNull();
  await focused(() => box("Start"));
  await click(button("Swap start and destination"));
  expect(box("Start").value).toBe("Berlin");
  expect($(".place-input-error")).toBeNull();
});

test.each(["allow", "deny"] as const)(
  "GPS for Start leaves typing in Destination alone (%s)",
  async (result) => {
    // With an empty stop in between, a fix would normally move focus there.
    const { reply, $ } = await chooseStart("/?dir=;;", NOW);
    await fill(box("Destination"), "Ber");
    await reply(result);
    if (result === "allow") expect(box("Start").value).toBe("Your location");
    else expect($(".place-input-error")).not.toBeNull();
    await focusSettled();
    expect(document.activeElement).toBe(box("Destination"));
    expect(box("Destination").value).toBe("Ber");
  },
);

const searchBox = () => box("Search places and addresses");
const waiting = () => screen.queryByText("Waiting for your location…");

async function pizzaNearMe() {
  const reply = holdLocation();
  await fill(searchBox(), "pizza near me");
  await click(await option(/Pizza.*Nearby/));
  return reply;
}

test.each(["Cancel", "Escape"])("%s stops a visible near me search", async (action) => {
  const { $ } = await openApp("/", NOW);
  const reply = await pizzaNearMe();
  await tick(250); // past the search box's delayed blur
  expect(searchBox().value).toBe("pizza near me");
  expect(waiting()?.getAttribute("role")).toBe("status");
  if (action === "Cancel") await click(button("Cancel"));
  else await press("Escape");
  expect(waiting()).toBeNull();
  await reply("allow");
  expect($(".home-panel")).not.toBeNull();
});

test("returning to the query cancels the wait and a late fix leaves a retry alone", async () => {
  const { $, asked } = await openApp("/#map=14/50.9413/6.9583");
  const first = await pizzaNearMe();
  await click(searchBox());
  expect(waiting()).toBeNull();
  expect(searchBox().value).toBe("pizza near me");
  const retry = holdLocation();
  // A browser would send the same Enter to the newly focused Cancel button.
  const enter = new KeyboardEvent("keydown", { key: "Enter", bubbles: true, cancelable: true });
  await act(async () => void searchBox().dispatchEvent(enter));
  expect(enter.defaultPrevented).toBe(true);
  await first("allow");
  expect($(".home-panel")).not.toBeNull();
  expect(waiting()).not.toBeNull();
  await retry("deny");
  expect(waiting()).toBeNull();
  // With no location the list still opens, around the map in Cologne.
  await waitFor(() => {
    const area = asked("/api/search/reverse").find((u) => u.searchParams.has("osm_tag"));
    expect(area?.searchParams.get("lon")).toBe("6.958300");
    expect(area?.searchParams.get("lat")).toBe("50.941300");
  });
});

test("a new search supersedes a pending near me search while typing", async () => {
  const { $ } = await openApp("/");
  const reply = await pizzaNearMe();
  await fill(searchBox(), "Ber");
  expect(waiting()).toBeNull();
  await reply("allow");
  expect($(".home-panel")).not.toBeNull();
  expect(searchBox().value).toBe("Ber");
});

test("a denied near me search cannot replace Settings", async () => {
  await openApp("/");
  const reply = await pizzaNearMe();
  await click(button("Settings"));
  await reply("deny");
  expect(screen.queryByRole("heading", { name: "Settings" })).not.toBeNull();
});

test("a new category selection supersedes near me on the same page", async () => {
  await openApp("/#map=14/52.517/13.39");
  await click(button("Cafés"));
  const reply = await pizzaNearMe();
  await click(button("Things to do"));
  await reply("allow");
  await waitFor(() => expect(button("Things to do").getAttribute("aria-pressed")).toBe("true"));
});
