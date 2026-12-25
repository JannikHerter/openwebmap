// @vitest-environment page
import { expect, test, vi } from "vitest";
import { act, button, click, openApp, screen, waitFor } from "../test/app.tsx";

const kept = () => localStorage.getItem("owm:last-view");
/** The tab goes to the background. `pagehide` is what Safari tells when it is closed. */
const leave = (type = "visibilitychange") =>
  act(async () => void (type === "pagehide" ? window : document).dispatchEvent(new Event(type)));
const POTSDAM = { center: [13.06, 52.4] as [number, number], zoom: 13 };
const stored = { "last-view": "13.00/52.40000/13.06000" };

test.each(["visibilitychange", "pagehide"])("opens where the map was left (%s)", async (type) => {
  const { map } = await openApp("/");
  expect(map.getCenter().lng).toBeCloseTo(8.6);
  await act(async () => void map.jumpTo(POTSDAM));
  await leave(type);
  const next = await openApp("/", { keepStorage: true });
  expect(next.map.getCenter().toArray()).toEqual(POTSDAM.center);
  expect(next.map.getZoom()).toBe(13);
  // like after a reload: the address has it, for links and Back
  expect(location.hash).toBe("#map=13/52.4/13.06");
});

test.each([
  ["a view", "/#map=9/48/11", [11, 48]],
  ["a place", "/?place=11,48", [11, 48]],
  ["a shared live location", "/?live=aaaaaaaaaaaaaaaaaaaaaa", [8.6, 51.3]],
])("a link to %s wins", async (_, url, [lng, lat]) => {
  const { map } = await openApp(url, { stored });
  await waitFor(() => expect(map.getCenter().lng).toBeCloseTo(lng as number));
  expect(map.getCenter().lat).toBeCloseTo(lat as number);
  expect(map.moves.map(({ options }) => JSON.stringify(options)).join()).not.toContain("13.06");
});

test("the app's own shortcuts open at the remembered view", async () => {
  const { map } = await openApp("/?view=traffic", { stored });
  expect(map.getCenter().toArray()).toEqual(POTSDAM.center);
});

test("a view outside our map and one of somebody else's location aren't kept", async () => {
  const { map } = await openApp("/", { stored });
  await act(async () => void map.jumpTo({ center: [-74, 40.7], zoom: 9 }));
  await leave();
  expect(kept()).toBe(JSON.stringify(stored["last-view"]));

  const live = await openApp("/?live=aaaaaaaaaaaaaaaaaaaaaa", { stored });
  await act(async () => void live.map.jumpTo({ center: [7, 51], zoom: 15 }));
  await leave();
  expect(kept()).toBe(JSON.stringify(stored["last-view"]));
});

test("switching it off deletes the view, and nothing is kept until it is on again", async () => {
  await openApp("/", { stored });
  await click(button("Settings"));
  const setting = () =>
    screen.getByRole<HTMLInputElement>("checkbox", { name: "Open the map where you left off" });
  expect(setting().checked).toBe(true);
  await click(setting());
  expect(kept()).toBe("false");
  await leave();
  expect(kept()).toBe("false");

  const next = await openApp("/", { keepStorage: true });
  expect(next.map.getCenter().lng).toBeCloseTo(8.6);
  await click(button("Settings"));
  expect(setting().checked).toBe(false);
  await click(setting());
  await act(async () => void next.map.jumpTo(POTSDAM));
  await leave();
  expect(kept()).toBe(JSON.stringify(stored["last-view"]));
});

test("without storage the map opens at the default view, and leaving it is no error", async () => {
  const { map } = await openApp("/", { stored });
  const blocked = () => {
    throw new DOMException("blocked", "SecurityError");
  };
  vi.stubGlobal("localStorage", { getItem: blocked, setItem: blocked });
  await act(async () => void map.jumpTo({ center: [7, 51], zoom: 9 }));
  await leave();
  history.replaceState(null, "", "/");
  const { openLastView } = await import("./openLastView.ts");
  openLastView();
  expect(location.hash).toBe("");
});
