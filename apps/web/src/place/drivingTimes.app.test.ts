// @vitest-environment page
import { expect, test, vi } from "vitest";
import { act, box, button, click, fill, openApp, option, waitFor } from "../test/app.tsx";

const device = vi.hoisted(() => ({
  manifests: [] as string[],
  asked: [] as { to: number; answer: (times: (number | null)[]) => void }[],
}));
vi.mock("../engine/driving.ts", () => ({
  DeviceDriving: class {
    constructor(manifest: string) {
      device.manifests.push(manifest);
    }
    times(_from: unknown, to: unknown[]) {
      return new Promise((answer) => device.asked.push({ to: to.length, answer }));
    }
  },
}));

/** Three places wherever the list looks, each a little farther away than the one before. */
async function supermarkets(stored: Record<string, unknown>) {
  const places = (tag: string, [lon, lat]: [number, number]) =>
    [1, 2, 3].map((i) => ({
      geometry: { type: "Point", coordinates: [lon + i * 0.001, lat] },
      properties: {
        osm_type: "N",
        osm_id: i,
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
  await waitFor(() => expect(device.asked).toHaveLength(1));
  expect(device.manifests).toEqual(["/tiles/manifest.json"]);
  expect(device.asked[0]?.to).toBe(3);
  expect(lines()[0]).not.toContain("drive");
  // the first one is over the river, to the third no road leads
  await act(async () => device.asked[0]?.answer([400, 95, null]));
  await waitFor(() => expect(lines()[0]).toContain("drive 7 min"));
  expect(lines()[1]).toContain("drive 2 min");
  expect(lines()[2]).not.toContain("drive");
  expect(names()).toEqual(["Place 1", "Place 2", "Place 3"]);

  await click(button("Shortest drive first"));
  expect(names()).toEqual(["Place 2", "Place 1", "Place 3"]);
  await click(button("Shortest drive first"));
  expect(names()).toEqual(["Place 1", "Place 2", "Place 3"]);
  expect(device.asked).toHaveLength(1);

  // a new search in the same panel has its own order
  await click(button("Shortest drive first"));
  await fill(box("Search places and addresses"), "nearest restaurants");
  await click(await option(/^Restaurants/));
  await waitFor(() => expect(device.asked).toHaveLength(2));
  await act(async () => device.asked[1]?.answer([400, 0, 95]));
  await waitFor(() => expect(lines()[1]).toContain("drive 1 min"));
  const pressed = (name: string) => button(name).getAttribute("aria-pressed");
  expect([pressed("Nearest first"), pressed("Shortest drive first")]).toEqual(["true", "false"]);
  expect(names()).toEqual(["Place 1", "Place 2", "Place 3"]);
});

test("it is off unless this browser has the files' address", async () => {
  device.asked.length = 0;
  const { lines } = await supermarkets({});
  expect(lines()).toHaveLength(3);
  expect(device.asked).toHaveLength(0);
});
