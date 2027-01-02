// @vitest-environment page
import { expect, test, vi } from "vitest";
import { act, box, button, click, fill, openApp, option, screen, waitFor } from "../test/app.tsx";

type At = [number, number];
const device = vi.hoisted(() => ({
  manifests: [] as string[],
  /** How many places each question had. */
  asked: [] as number[],
  /** Answers every question, also one asked again because more places came. */
  drive: undefined as ((to: At, from: At) => number | null) | undefined,
  waiting: [] as (() => void)[],
}));
vi.mock("../engine/driving.ts", () => ({
  DeviceDriving: class {
    constructor(manifest: string) {
      device.manifests.push(manifest);
    }
    times(from: At, to: At[]) {
      device.asked.push(to.length);
      return new Promise((resolve) => {
        const answer = () => resolve(to.map((at) => device.drive?.(at, from) ?? null));
        if (device.drive) answer();
        else device.waiting.push(answer);
      });
    }
  },
}));
/** Seconds to the first, second and third place around the middle of the list. */
const seconds =
  (...times: (number | null)[]) =>
  ([lon]: At, [middle]: At) =>
    times[Math.round((lon - middle) / 0.001) - 1] ?? null;

const stores = [
  ["Ulm", 10.0249, 48.3903],
  ["Sindelfingen", 9.0036, 48.6935],
].map(([city, lon, lat], i) => ({
  geometry: { type: "Point", coordinates: [lon, lat] },
  properties: {
    osm_type: "N",
    osm_id: 10 + i,
    osm_key: "shop",
    osm_value: "furniture",
    type: "house",
    name: "IKEA",
    city,
    countrycode: "DE",
    extra: { brand: "IKEA" },
  },
}));

/** Three places wherever the list looks, each a little farther away than the one before. */
async function supermarkets(stored: Record<string, unknown>) {
  const places = (tag: string, [lon, lat]: [number, number]) =>
    [1, 2, 3].map((i) => ({
      geometry: { type: "Point", coordinates: [lon + i * 0.001, lat] },
      properties: {
        osm_type: "N",
        // (another place in another town: the list moves to the user's)
        osm_id: Math.round(lon * 1000) + i,
        osm_key: tag.split(":")[0],
        osm_value: tag.split(":")[1],
        name: `Place ${i}`,
        countrycode: "DE",
      },
    }));
  const app = await openApp("/#map=15/50.941/6.958", {
    now: "2026-12-21T11:50:00Z",
    stored,
    routes: {
      "/api/search/reverse": (_, { searchParams: q }) => {
        const tag = q.get("osm_tag");
        return { features: tag ? places(tag, [Number(q.get("lon")), Number(q.get("lat"))]) : [] };
      },
      "/api/search/brand": (_, { searchParams: q }) => ({
        features: q.get("q")?.toLowerCase() === "ikea" ? stores : [],
      }),
    },
  });
  await click(button("Supermarkets"));
  const texts = (selector: string) =>
    app.$$(`.category ${selector}`).map((el) => el.textContent.trim());
  await waitFor(() => expect(texts(".result-name")).toHaveLength(3));
  return { names: () => texts(".result-name"), lines: () => texts(".result-address") };
}

test("a list says how long the drive is, and can have the shortest one first", async () => {
  const { names, lines } = await supermarkets({ routeFiles: "/tiles/manifest.json" });
  await waitFor(() => expect(device.waiting).not.toHaveLength(0));
  expect(device.manifests).toEqual(["/tiles/manifest.json"]);
  expect(device.asked[0]).toBe(3);
  expect(lines()[0]).not.toContain("drive");
  // the first one is over the river, to the third no road leads
  device.drive = seconds(400, 95, null);
  await act(async () => {
    for (const answer of device.waiting) answer();
  });
  await waitFor(() => expect(lines()[0]).toContain("drive 7 min"));
  expect(lines()[1]).toContain("drive 2 min");
  expect(lines()[2]).not.toContain("drive");
  expect(names()).toEqual(["Place 1", "Place 2", "Place 3"]);

  const asked = device.asked.length;
  await click(button("Shortest drive first"));
  expect(names()).toEqual(["Place 2", "Place 1", "Place 3"]);
  await click(button("Shortest drive first"));
  expect(names()).toEqual(["Place 1", "Place 2", "Place 3"]);
  expect(device.asked).toHaveLength(asked);
});

test("a new list in the same panel has its own order", async () => {
  device.drive = seconds(400, 0, 95);
  const { names, lines } = await supermarkets({ routeFiles: "/tiles/manifest.json" });
  const pressed = (name: string) => button(name).getAttribute("aria-pressed");
  const search = (text: string) => fill(box("Search places and addresses"), text);
  // (0 s: the same spot on the road)
  await waitFor(() => expect(lines()[1]).toContain("drive 1 min"));
  await click(button("Shortest drive first"));
  expect(names()).toEqual(["Place 2", "Place 3", "Place 1"]);

  // a chain's list says its order in words too
  device.drive = ([lon]) => (lon > 9.5 ? 400 : 95);
  await search("ikea");
  await click(await option(/^IKEA.*All locations/));
  await waitFor(() => expect(lines()[1]).toContain("drive 2 min"));
  expect(pressed("Shortest drive first")).toBe("false");
  expect(screen.getByText("Nearest first")).toBeTruthy();
  const nearest = lines();
  await click(button("Shortest drive first"));
  expect(lines()).toEqual(nearest.toReversed());
  expect(screen.queryByText("Nearest first")).toBeNull();

  device.drive = seconds(400, 0, 95);
  await search("nearest restaurants");
  await click(await option(/^Restaurants/));
  await waitFor(() => expect(lines()[1]).toMatch(/^Restaurant.*drive 1 min/));
  expect([pressed("Nearest first"), pressed("Shortest drive first")]).toEqual(["true", "false"]);
  expect(names()).toEqual(["Place 1", "Place 2", "Place 3"]);
});

test("it is off unless this browser has the files' address", async () => {
  device.asked.length = 0;
  const { lines } = await supermarkets({});
  expect(lines()).toHaveLength(3);
  expect(device.asked).toHaveLength(0);
});
