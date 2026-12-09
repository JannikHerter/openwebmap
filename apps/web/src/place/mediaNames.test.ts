import { describe, expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { mediaNames } from "./mediaNames.ts";
import { kindLabel } from "./osmLabels.ts";

const at: Place["lngLat"] = [6.95, 50.94];

describe("mediaNames", () => {
  it("names a place by its own name and its local one", () => {
    expect(
      mediaNames({
        id: "osm:W1",
        name: "Cologne Cathedral",
        lngLat: at,
        tags: { name: "Kölner Dom" },
      }),
    ).toBe("Cologne Cathedral / Kölner Dom");
    expect(mediaNames({ id: "osm:N1", name: "Früh", lngLat: at, tags: { name: "Früh" } })).toBe(
      "Früh",
    );
  });

  it("has no name for a dropped pin or a nameless map POI", () => {
    // a pin takes the nearest place's name: that place's photos aren't the pin's
    expect(mediaNames({ id: "pin:1", name: "Hotel Ibis", lngLat: at, isPin: true })).toBe(
      undefined,
    );
    const bench = kindLabel("amenity=bench") ?? "";
    expect(bench).not.toBe("");
    expect(mediaNames({ id: "poi:1", name: bench, lngLat: at, category: "amenity=bench" })).toBe(
      undefined,
    );
  });
});
