import { describe, expect, it } from "vitest";
import { mergePlaces, parsePlaces, toGeoJSON, toGPX } from "../lib/exchange.ts";
import type { Place } from "../search/photon.ts";
import { groupByList, type SavedPlace, withDetails, withLabel, withSaved } from "./saved.ts";

const dom: Place = { id: "w1", name: "Kölner Dom", lngLat: [6.958, 50.941] };
const office: Place = { id: "n2", name: "Office", lngLat: [6.9, 50.9] };

describe("withLabel", () => {
  it("saves the place, keeps one home and takes the label back on a second tap", () => {
    let saved = withLabel([], dom, "home");
    expect(saved).toEqual([{ ...dom, label: "home" }]);
    saved = withLabel(saved, office, "home");
    expect(saved.find((p) => p.id === "w1")?.label).toBeUndefined();
    expect(saved.find((p) => p.id === "n2")?.label).toBe("home");
    saved = withLabel(saved, office, "home");
    expect(saved.some((p) => p.label)).toBe(false);
    expect(saved).toHaveLength(2);
  });
});

describe("withDetails and groupByList", () => {
  it("stores trimmed notes and lists and groups by list", () => {
    let saved: SavedPlace[] = [dom, office];
    saved = withDetails(saved, "w1", { note: "  Tower closes at 5  ", list: " Trip  2027 " });
    expect(saved[0]).toMatchObject({ note: "Tower closes at 5", list: "Trip 2027" });
    expect(groupByList(saved)).toEqual([
      { places: [office] },
      { list: "Trip 2027", places: [saved[0]] },
    ]);
    saved = withDetails(saved, "w1", { note: "", list: "" });
    expect(saved[0]).toEqual(dom);
  });
});

describe("export and import", () => {
  it("keeps notes, lists and labels, and never a second home", () => {
    const mine: SavedPlace[] = [{ ...dom, note: "Tower", list: "Trip", label: "home" }];
    const back = parsePlaces(toGeoJSON(mine));
    expect(back[0]).toMatchObject({ note: "Tower", list: "Trip", label: "home" });
    expect(parsePlaces(toGPX(mine))[0]?.note).toBe("Tower");
    const merged = mergePlaces([{ ...office, label: "home" }], back);
    expect(merged.filter((p) => p.label === "home")).toHaveLength(1);
    expect(merged[1]?.label).toBeUndefined();
  });
});

describe("withSaved", () => {
  it("drops the oldest place when full, but never home or work", () => {
    const many: SavedPlace[] = Array.from({ length: 100 }, (_, i) => ({
      id: `n${i}`,
      name: `P${i}`,
      lngLat: [6, 50],
      ...(i === 99 ? { label: "work" as const } : {}),
    }));
    const next = withSaved(many, dom);
    expect(next).toHaveLength(100);
    expect(next[0]?.id).toBe("w1");
    expect(next.some((p) => p.label === "work")).toBe(true);
    expect(next.some((p) => p.id === "n98")).toBe(false);
  });
});
