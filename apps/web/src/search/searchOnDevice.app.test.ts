// @vitest-environment page
import { beforeEach, expect, test, vi } from "vitest";
import { act, box, fill, openApp, tick, waitFor } from "../test/app.tsx";

/** The questions around the map (not the variants for far places and names in other languages). */
const device = vi.hoisted(() => ({
  open: new Map<string, () => void>(),
  cancelled: [] as string[],
}));
vi.mock("../engine/search.ts", () => ({
  DeviceSearch: class {
    ask(request: string, signal?: AbortSignal) {
      const params = new URLSearchParams(request.split("?")[1]);
      const q = params.get("q") ?? "";
      const local = params.has("location_bias_scale") && params.get("lang") === "en";
      if (!local) return Promise.resolve(Response.json({ features: [] }));
      return new Promise<Response>((resolve, reject) => {
        const geometry = { type: "Point", coordinates: [13.3777, 52.5163] };
        const features = [{ geometry, properties: { name: `${q}platz` } }];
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
});

const results = () =>
  [...document.querySelectorAll("[role=listbox] .result-name")].map((el) => el.textContent);

test("a letter cancels the search before it, a pause shows its answer", async () => {
  await openApp("/", {
    now: "2026-03-10T12:00:00Z",
    stored: { searchFiles: "/tiles/search.json" },
  });
  const field = box("Search places and addresses");
  await act(async () => field.focus());
  await fill(field, "Mar");
  await waitFor(() => expect(device.open.has("Mar")).toBe(true));
  await tick(400);
  await fill(field, "Mari");
  await waitFor(() => expect(device.open.has("Mari")).toBe(true));
  expect(device.cancelled).toEqual(["Mar"]);
  // no further key: the answer comes and stays
  await act(async () => device.open.get("Mari")?.());
  await waitFor(() => expect(results()).toEqual(["Mariplatz"]));
  // typed on: what still fits is shown until the next answer
  await tick(400);
  await fill(field, "Marip");
  await waitFor(() => expect(device.open.has("Marip")).toBe(true));
  expect(results()).toEqual(["Mariplatz"]);
  expect(device.cancelled).toEqual(["Mar"]);
});
