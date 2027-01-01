// @vitest-environment page
import { expect, test, vi } from "vitest";
import {
  type AppOptions,
  button,
  click,
  goBack,
  later,
  openApp,
  screen,
  tick,
  waitFor,
  within,
} from "../test/app.tsx";
import type { SavedPlace } from "./saved.ts";

/**
 * A list "Köln" of two places with a note, and home (also in that list: never shared). Ids as
 * the app gives them: from a link ("w…") and from search ("N…").
 */
const SAVED: SavedPlace[] = [
  {
    id: "w4532022",
    name: "Kölner Dom",
    lngLat: [6.95812, 50.94128],
    osm: { type: "way", id: 4532022 },
    category: "amenity=place_of_worship",
    list: "Köln",
    note: "Climb the tower",
  },
  {
    id: "N252716455",
    name: "Früh am Dom",
    lngLat: [6.95707, 50.93969],
    osm: { type: "node", id: 252716455 },
    category: "amenity=restaurant",
    list: "Köln",
  },
  { id: "n1", name: "My flat", lngLat: [6.93, 50.92], list: "Köln", label: "home" },
];

async function shareDialog() {
  const el = await screen.findByRole("dialog", { name: "Share “Köln”" });
  // the dialog has no link while it compresses the list
  const link = async (other?: string) => {
    await waitFor(() => expect(el.dataset.url ?? other).not.toBe(other));
    return el.dataset.url as string;
  };
  return { el, link, ...within(el) };
}

const openLink = async (link: string, options: AppOptions = {}) => {
  const app = await openApp(new URL(link).href.replace(location.origin, ""), options);
  const list = () => screen.queryByRole("region", { name: "Shared list" });
  await waitFor(() => expect(list()).not.toBeNull());
  return { ...app, list, dots: () => app.$$(".marker.shared-place") };
};

test("a list is shared by link, shown on the map and saved as a copy", async () => {
  await openApp("/", { stored: { saved: SAVED } });
  await click(button("Share “Köln”"));
  const dialog = await shareDialog();
  expect(dialog.el.textContent).toContain("Home and work are left out.");
  // short: a QR code; notes only when asked
  const withoutNotes = await dialog.link();
  await dialog.findByRole("img", { name: /^QR code/ });
  await click(dialog.getByRole("checkbox", { name: "Include my notes" }));
  const link = await dialog.link(withoutNotes);
  expect(link).toMatch(/#list=.+/);

  // someone else opens it
  const opened = await openLink(link);
  const { list, dots, map } = opened;
  expect(list()?.textContent).toContain("Köln");
  expect(list()?.textContent).toContain("2 places");
  expect(list()?.textContent).toContain("Climb the tower");
  expect(list()?.textContent).not.toContain("My flat");
  // the value leaves the address bar at once
  expect(location.href).not.toContain("list=");
  // the places as dots on the map, all in view; a tap opens the place
  expect(dots()).toHaveLength(2);
  for (const { lngLat } of SAVED.slice(0, 2)) expect(map.getBounds().contains(lngLat)).toBe(true);
  await click(dots()[1]);
  await screen.findByRole("article", { name: "Früh am Dom" });
  await goBack();

  // still there after a reload of the tab
  const reloaded = await openLink(location.href, { keepStorage: true });
  expect(reloaded.list()?.textContent).toContain("Köln");
  await click(button("Save a copy"));
  await screen.findByText("Saved to your list “Köln” (2 new).");
  expect(button("Save a copy")).toHaveProperty("disabled", true);
  const copy: SavedPlace[] = JSON.parse(localStorage.getItem("owm:saved") ?? "[]");
  expect(copy.map((p) => [p.id, p.list, p.note])).toEqual([
    ["W4532022", "Köln", "Climb the tower"],
    ["N252716455", "Köln", undefined],
  ]);

  await click(button("Close shared list"));
  expect(reloaded.list()).toBeNull();
  expect(reloaded.dots()).toEqual([]);
  await openApp(location.href, { keepStorage: true });
  await screen.findByText("Früh am Dom"); // in the saved places
  expect(reloaded.list()).toBeNull();
});

test.each(["before", "after"])(
  "only the copied link is confirmed when the write finishes %s removing notes",
  async (when) => {
    await openApp("/", { stored: { saved: SAVED } });
    const write = later<void>();
    const writeText = vi.fn(() => write.promise);
    vi.stubGlobal("navigator", Object.create(navigator, { clipboard: { value: { writeText } } }));
    await click(button("Share “Köln”"));
    const dialog = await shareDialog();
    const notes = dialog.getByRole("checkbox", { name: "Include my notes" });
    const withoutNotes = await dialog.link();
    await click(notes);
    const withNotes = await dialog.link(withoutNotes);
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    await click(button("Copy link"));
    if (when === "before") {
      await write.resolve();
      button("Link copied");
      await tick(1000);
    }

    await click(notes);
    await vi.waitFor(() => expect(dialog.el.dataset.url).toBe(withoutNotes), { timeout: 15_000 });
    if (when === "after") await write.resolve();
    expect(writeText).toHaveBeenCalledExactlyOnceWith(withNotes);
    await click(button("Copy link"));
    expect(writeText).toHaveBeenNthCalledWith(2, withoutNotes);
    await tick(1000);
    button("Link copied");
    await tick(1000);
    button("Copy link");
  },
);

test("the sharer's own link: all of it saved already, whatever form the ids have", async () => {
  await openApp("/", { stored: { saved: SAVED } });
  await click(button("Share “Köln”"));
  const { list } = await openLink(await (await shareDialog()).link(), { keepStorage: true });
  expect(list()?.textContent).toContain("2 places");
  expect(button("Save a copy")).toHaveProperty("disabled", true);
  // (saved from a link: "w…", in the list "W…") its card says so too
  await click(within(list() as HTMLElement).getByRole("button", { name: /Kölner Dom/ }));
  const card = within(await screen.findByRole("article", { name: "Kölner Dom" }));
  expect(card.getByRole("button", { name: "Saved" }).getAttribute("aria-pressed")).toBe("true");
});

test("a shared list cut short by a messenger says so", async () => {
  // shared from the lists' own view: a phone's home screen doesn't show them
  await openApp("/", { stored: { saved: SAVED }, mobile: true });
  await click(button("Saved places"));
  await click(await screen.findByRole("button", { name: /^Köln/ }));
  await click(button("Share list"));
  const link = await (await shareDialog()).link();
  const { list, dots } = await openLink(link.slice(0, -10));
  expect(list()?.textContent).toContain("the link is incomplete or damaged");
  expect(dots()).toEqual([]);
});
