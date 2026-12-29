// @vitest-environment page
import { beforeEach, expect, test, vi } from "vitest";
import { act, box, fill, openApp, tick, waitFor } from "../test/app.tsx";

/** The questions around the map (not the variants for far places and names in other languages). */
const device = vi.hoisted(() => ({
  open: new Map<string, () => void>(),
  cancelled: [] as string[],
  /** Side searches wait too, and are here with their language once they are cancelled. */
  slow: false,
  late: [] as string[],
}));
vi.mock("../engine/deviceSearch.ts", () => ({
  DeviceSearch: class {
    ask(request: string, signal?: AbortSignal) {
      const params = new URLSearchParams(request.split("?")[1]);
      const q = params.get("q") ?? "";
      const local = params.has("location_bias_scale") && params.get("lang") === "en";
      if (!local) {
        if (!device.slow) return Promise.resolve(Response.json({ features: [] }));
        return new Promise<Response>((_, reject) => {
          signal?.addEventListener("abort", () => {
            device.late.push(`${q} ${params.get("osm_tag") ?? params.get("lang")}`);
            reject(signal.reason);
          });
        });
      }
      return new Promise<Response>((resolve, reject) => {
        const geometry = { type: "Point", coordinates: [13.3777, 52.5163] };
        const features = [{ geometry, properties: { name: `Marienplatz (${q})` } }];
        device.open.set(q, () => resolve(Response.json({ features })));
        signal?.addEventListener("abort", () => {
          device.cancelled.push(q);
          reject(signal.reason);
        });
      });
    }
  },
}));

beforeEach(() => {
  device.open.clear();
  device.cancelled.length = 0;
  device.late.length = 0;
  device.slow = false;
});

const results = () =>
  [...document.querySelectorAll("[role=listbox] .result-name")].map((el) => el.textContent);

test("typing on: the oldest search goes on, those between are cancelled, a pause shows the last", async () => {
  await openApp("/", {
    now: "2026-03-10T12:00:00Z",
    stored: { searchFiles: "/data/current.json" },
  });
  const field = box("Search places and addresses");
  await act(async () => field.focus());
  for (const text of ["Mar", "Mari", "Marie", "Marien"]) {
    await fill(field, text);
    await waitFor(() => expect(device.open.has(text)).toBe(true));
    await tick(400);
  }
  expect(device.cancelled).toEqual(["Mari", "Marie"]);
  // the first letters' answer, late: something to see while the last one computes
  await act(async () => device.open.get("Mar")?.());
  await waitFor(() => expect(results()).toEqual(["Marienplatz (Mar)"]));
  // no further key: the last answer comes and stays
  await act(async () => device.open.get("Marien")?.());
  await waitFor(() => expect(results()).toEqual(["Marienplatz (Marien)"]));
  expect(device.cancelled).toEqual(["Mari", "Marie"]);
});

test("side searches that are late don't compute on behind the results", async () => {
  device.slow = true;
  await openApp("/", {
    now: "2026-03-10T12:00:00Z",
    stored: { searchFiles: "/data/current.json" },
  });
  const field = box("Search places and addresses");
  await act(async () => field.focus());
  await fill(field, "Marien");
  await waitFor(() => expect(device.open.has("Marien")).toBe(true));
  await act(async () => device.open.get("Marien")?.());
  expect(device.late).toEqual([]);
  await tick(1200);
  await waitFor(() => expect(results()).toEqual(["Marienplatz (Marien)"]));
  expect(device.late.sort()).toEqual(["Marien aeroway:aerodrome", "Marien default", "Marien en"]);
  expect(device.cancelled).toEqual([]);
});
