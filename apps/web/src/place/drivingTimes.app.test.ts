// @vitest-environment page
import { expect, test, vi } from "vitest";
import { act, button, click, openApp, waitFor } from "../test/app.tsx";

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

/** Three supermarkets, each a little farther away than the one before. */
async function supermarkets(stored: Record<string, unknown>) {
  const features = [1, 2, 3].map((i) => ({
    geometry: { type: "Point", coordinates: [6.958 + i * 0.001, 50.941] },
    properties: {
      osm_type: "N",
      osm_id: i,
      osm_key: "shop",
      osm_value: "supermarket",
      name: `Market ${i}`,
      countrycode: "DE",
    },
  }));
  const app = await openApp("/#map=15/50.941/6.958", {
    now: "2026-12-21T11:50:00Z",
    stored,
    routes: {
      "/api/search/reverse": (_, url) => ({
        features: url.searchParams.has("osm_tag") ? features : [],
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
  await waitFor(() => expect(device.asked).toHaveLength(1));
  expect(device.manifests).toEqual(["/tiles/manifest.json"]);
  expect(device.asked[0]?.to).toBe(3);
  expect(lines()[0]).not.toContain("drive");
  // the first one is over the river, to the third no road leads
  await act(async () => device.asked[0]?.answer([400, 95, null]));
  await waitFor(() => expect(lines()[0]).toContain("drive 7 min"));
  expect(lines()[1]).toContain("drive 2 min");
  expect(lines()[2]).not.toContain("drive");
  expect(names()).toEqual(["Market 1", "Market 2", "Market 3"]);

  await click(button("Shortest drive first"));
  expect(names()).toEqual(["Market 2", "Market 1", "Market 3"]);
  await click(button("Shortest drive first"));
  expect(names()).toEqual(["Market 1", "Market 2", "Market 3"]);
  expect(device.asked).toHaveLength(1);
});

test("it is off unless this browser has the files' address", async () => {
  device.asked.length = 0;
  const { lines } = await supermarkets({});
  expect(lines()).toHaveLength(3);
  expect(device.asked).toHaveLength(0);
});
