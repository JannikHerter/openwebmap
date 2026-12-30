// @vitest-environment page
import { expect, onTestFinished, test, vi } from "vitest";
import {
  type App,
  type AppOptions,
  act,
  box,
  button,
  click,
  openApp,
  option,
  screen,
  waitFor,
} from "../test/app.tsx";
import { bodyOf, DRIVE_FROM_HERE, driveRoutes, recorded, START } from "../test/drive.ts";

const REUTLINGEN = [9.211414, 48.491951];
/** On the recorded route, 25 m before its first turn. */
const BEFORE_TURN: [number, number] = [9.402801, 48.23447];
const HOUR = 3_600_000;

const kept = () => JSON.parse(localStorage.getItem("owm:trip") ?? "null");
const question = () => screen.queryByRole("dialog", { name: "Your trip was interrupted" });
const guided = () => document.querySelector(".nav-main")?.textContent;

/** The browser's locks, for one test: a tab that is gone holds none. */
function locks() {
  let holder: Promise<unknown> | undefined;
  const request = async (_: string, { signal }: LockOptions, run: () => Promise<unknown>) => {
    const free = holder ?? Promise.resolve();
    await Promise.race([
      free,
      new Promise((_, no) => signal?.addEventListener("abort", () => no(new Error("gave up")))),
    ]);
    signal?.throwIfAborted();
    holder = run();
    return holder;
  };
  Object.defineProperty(navigator, "locks", { configurable: true, value: { request } });
  onTestFinished(() => void Reflect.deleteProperty(navigator, "locks"));
}

/** Starts the recorded drive. */
async function drive(options: AppOptions = {}, url = DRIVE_FROM_HERE) {
  const app = await openApp(url, { position: START, routes: driveRoutes, ...options });
  await click(box("Start"));
  await click(await option("Your location"));
  await waitFor(() => expect(app.$(".route-summary")).not.toBeNull());
  await click(button("Start"));
  await waitFor(() => expect(app.$(".navigation")).not.toBeNull());
  return app;
}

/**
 * The tab is gone without a word, and the app opens again: with what was stored, not with what
 * closing the app properly does.
 */
async function reopen(url = "/", options: AppOptions = {}): Promise<App> {
  const stored = Object.fromEntries(
    Object.keys(localStorage)
      .filter((key) => key.startsWith("owm:trip"))
      .map((key) => [key.slice(4), JSON.parse(localStorage.getItem(key) as string)]),
  );
  return openApp(url, { position: BEFORE_TURN, routes: driveRoutes, stored, ...options });
}

/** The same trip with a stop: the router's answer has a leg to it and one from it. */
const [leg] = recorded.trip.legs;
const WITH_STOP = "/?dir=;9.402801,48.23447;9.211414,48.491951&names=|Bakery|Reutlingen&mode=auto";

test("a trip goes on after the tab is gone, with a fresh route from here", async () => {
  await drive();
  await waitFor(() => expect(kept()).not.toBeNull());
  expect(kept()).toMatchObject({ mode: "auto", reached: 0 });

  const app = await reopen();
  expect(app.$(".navigation")).toBeNull();
  await click(await screen.findByRole("button", { name: "Continue to Reutlingen" }));
  await waitFor(() => expect(guided()).toContain("Im Brünnle"));
  expect(question()).toBeNull();
  const main = app.requests.filter((r) => r.url.endsWith("/api/route/route"));
  const { locations } = await bodyOf(main[0] as Request);
  expect(locations.map((l: { lon: number; lat: number }) => [l.lon, l.lat])).toEqual([
    BEFORE_TURN,
    REUTLINGEN,
  ]);
  // the address is what was planned here (nothing), not the trip: it can be shared
  expect(window.location.href + document.title).not.toContain("Reutlingen");
  // it is kept again, from here
  await waitFor(() => expect(kept().waypoints[0].lngLat).toEqual(BEFORE_TURN));

  // the end of the trip, and of what was stored
  await click(button("End"));
  await waitFor(() => expect(app.$(".navigation")).toBeNull());
  expect(Object.keys(localStorage).filter((key) => key.startsWith("owm:trip"))).toEqual([]);
});

test("without a connection it goes on on the stored route", async () => {
  await drive();
  await waitFor(() => expect(kept()).not.toBeNull());
  const app = await reopen("/", { routes: {} });
  await click(await screen.findByRole("button", { name: "Continue to Reutlingen" }));
  await waitFor(() => expect(guided()).toContain("Im Brünnle"));
  await waitFor(() => expect(app.speech.said.join()).toContain("Im Brünnle"));
});

test("a stop that was reached isn't driven to again, nor told again", async () => {
  if (!leg) throw new Error("no leg");
  const twoLegs = {
    ...driveRoutes,
    "/api/route/route": async (request: Request) => {
      const { locations } = await bodyOf(request);
      return { trip: { ...recorded.trip, legs: locations.length > 2 ? [leg, leg] : [leg] } };
    },
  };
  const first = await drive({ routes: twoLegs }, WITH_STOP);
  await waitFor(() => expect(kept()).not.toBeNull());
  await first.device.move(BEFORE_TURN, { accuracy: 3 });
  await waitFor(() => expect(kept().reached).toBe(1));
  await waitFor(() => expect(first.speech.said.join()).toContain("Bakery"));

  // offline, on the route that still leads by it
  const offline = await reopen("/", { routes: {} });
  await click(await screen.findByRole("button", { name: "Continue to Reutlingen" }));
  await waitFor(() => expect(guided()).toContain("Im Brünnle"));
  await waitFor(() => expect(offline.speech.said.join()).toContain("Im Brünnle"));
  expect(offline.speech.said.join()).not.toContain("Bakery");
  expect(kept().reached).toBe(1);

  // with a connection
  const online = await reopen("/", { routes: twoLegs });
  await click(await screen.findByRole("button", { name: "Continue to Reutlingen" }));
  await waitFor(() => expect(guided()).toContain("Im Brünnle"));
  const main = online.requests.filter((r) => r.url.endsWith("/api/route/route"));
  expect((await bodyOf(main[0] as Request)).locations).toHaveLength(2);
});

test("no is an answer: the trip is gone", async () => {
  await drive();
  await waitFor(() => expect(kept()).not.toBeNull());
  await reopen();
  await click(await screen.findByRole("button", { name: "End" }));
  await waitFor(() => expect(question()).toBeNull());
  expect(kept()).toBeNull();
  expect(localStorage.getItem("owm:trip-route")).toBeNull();
});

test("arriving forgets the trip", async () => {
  const app = await drive();
  await waitFor(() => expect(kept()).not.toBeNull());
  await app.device.move(BEFORE_TURN, { accuracy: 3 });
  const end = REUTLINGEN as [number, number];
  await app.device.move(end, { accuracy: 3 });
  await waitFor(() => expect(guided()).toContain("arrived"));
  expect(kept()).toBeNull();
});

test("a link shows what it is for, and the trip waits for the next start", async () => {
  await drive();
  await waitFor(() => expect(kept()).not.toBeNull());
  await reopen("/?place=13.4,52.5&name=Somewhere");
  await screen.findByRole("heading", { name: "Somewhere" });
  expect(question()).toBeNull();
  await reopen("/#map=12/52.5/13.4");
  expect(await screen.findByRole("button", { name: "Continue to Reutlingen" })).toBeTruthy();
});

test("a trip of this morning isn't asked about, nor kept", async () => {
  const now = Date.parse("2026-12-29T08:00:00Z");
  await drive({ now });
  await waitFor(() => expect(kept()).not.toBeNull());
  await reopen("/", { now: now + 5 * HOUR });
  expect(question()).toBeNull();
  expect(kept()).toBeNull();
});

test("a simulated drive is no trip", async () => {
  await drive({}, `${DRIVE_FROM_HERE}&simulate=1`);
  await waitFor(() => expect(guided()).toBeTruthy());
  expect(kept()).toBeNull();
});

test.each([
  ["another format", { v: 99 }],
  ["broken places", { waypoints: [null, 3] }],
])("a stored trip of %s is forgotten, and the app starts", async (_, broken) => {
  await drive();
  await waitFor(() => expect(kept()).not.toBeNull());
  localStorage.setItem("owm:trip", JSON.stringify({ ...kept(), ...broken }));
  const app = await reopen();
  await waitFor(() => expect(kept()).toBeNull());
  expect(question()).toBeNull();
  expect(app.$(".search-bar")).not.toBeNull();
});

test("a second tab doesn't ask while the first one drives", async () => {
  locks();
  await drive();
  await waitFor(() => expect(kept()).not.toBeNull());
  const { request } = navigator.locks;
  const tries = vi.fn(request);
  Object.assign(navigator.locks, { request: tries });
  // (this closes the first app, which gives its lock back: another tab has it)
  const other = new Promise<void>(() => {});
  void request("owm-trip", {}, () => other);
  await reopen();
  await waitFor(() => expect(tries).toHaveBeenCalled());
  await act(async () => {});
  expect(question()).toBeNull();
  expect(kept()).not.toBeNull();
});

test("answered in another tab, the question goes, also while the new route is on its way", async () => {
  await drive();
  await waitFor(() => expect(kept()).not.toBeNull());
  let answer = () => {};
  const waiting = new Promise<void>((done) => {
    answer = done;
  });
  const app = await reopen("/", {
    routes: {
      ...driveRoutes,
      "/api/route/route": async () => {
        await waiting;
        return recorded;
      },
    },
  });
  await click(await screen.findByRole("button", { name: "Continue to Reutlingen" }));
  await waitFor(() =>
    expect(app.requests.some((r) => r.url.endsWith("/api/route/route"))).toBe(true),
  );
  await act(async () => {
    localStorage.removeItem("owm:trip");
    window.dispatchEvent(new StorageEvent("storage", { key: "owm:trip" }));
  });
  expect(question()).toBeNull();
  await act(async () => answer());
  expect(app.$(".navigation")).toBeNull();
  expect(kept()).toBeNull();
});

test("directions shared from another app come before the question", async () => {
  await drive();
  await waitFor(() => expect(kept()).not.toBeNull());
  const uri = "google.navigation:q=52.5163,13.3777(Brandenburg+Gate)";
  await reopen(`/?share_title=&share_text=${encodeURIComponent(uri)}&share_url=`);
  await waitFor(() => expect(box("Destination").value).toBe("Brandenburg Gate"));
  await act(async () => {});
  expect(question()).toBeNull();
  expect(kept()).not.toBeNull();
});

test("a trip along a track stays one, however often it is interrupted", async () => {
  await drive();
  await waitFor(() => expect(kept()).not.toBeNull());
  localStorage.setItem("owm:trip", JSON.stringify({ ...kept(), track: true }));
  for (let i = 0; i < 2; i++) {
    const app = await reopen();
    await click(await screen.findByRole("button", { name: "Continue to Reutlingen" }));
    await waitFor(() => expect(app.$(".navigation")).not.toBeNull());
    await waitFor(() => expect(kept().track).toBe(true));
  }
});
