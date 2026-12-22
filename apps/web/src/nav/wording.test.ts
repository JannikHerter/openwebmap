import { featureFilter, latest, validateStyleMin } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it, vi } from "vitest";
import {
  LANDMARK_FILTER,
  oneLanguage,
  spokenInstruction,
  withLandmark,
  withOneLanguage,
} from "./wording.ts";

describe("oneLanguage", () => {
  it("keeps the part of a Brussels street name in the UI language", () => {
    expect(oneLanguage("Rue de la Loi - Wetstraat", "nl")).toBe("Wetstraat");
    expect(oneLanguage("Rue de la Loi - Wetstraat", "fr")).toBe("Rue de la Loi");
    expect(oneLanguage("Boulevard Anspach - Anspachlaan", "en")).toBe("Boulevard Anspach");
    expect(oneLanguage("Nieuwstraat - Rue Neuve", "nl")).toBe("Nieuwstraat");
  });
  it("leaves other names with a dash alone", () => {
    expect(oneLanguage("Konrad-Adenauer-Ufer", "de")).toBe("Konrad-Adenauer-Ufer");
    expect(oneLanguage("A3 - Köln", "de")).toBe("A3 - Köln");
  });
  it("rewrites instructions", () => {
    expect(
      withOneLanguage(
        "Sla rechtsaf naar Rue de la Loi - Wetstraat.",
        ["Rue de la Loi - Wetstraat"],
        "nl",
      ),
    ).toBe("Sla rechtsaf naar Wetstraat.");
  });
});

describe("withDistance", () => {
  it("puts the rounded distance in front of the instruction", async () => {
    const { withDistance } = await import("./wording.ts");
    expect(withDistance("Turn right onto Heumarkt.", 412)).toBe(
      "In 400 metres, turn right onto Heumarkt.",
    );
    expect(withDistance("Turn left.", 238)).toBe("In 250 metres, turn left.");
    expect(withDistance("Turn left.", 245, "miles")).toBe("In 800 feet, turn left.");
    expect(withDistance("Turn left.", 805, "miles")).toBe("In 0.5 miles, turn left.");
  });
  it("also converts distances between two spoken turns", () => {
    const text = "Turn right. Then, in less than 10 meters, turn left.";
    expect(spokenInstruction(text, "kilometres")).toBe(text);
    expect(spokenInstruction(text, "miles")).toBe(
      "Turn right. Then, in less than 30 feet, turn left.",
    );
  });
});

it("handles the Turkish router's short-distance wording between turns", async () => {
  vi.resetModules();
  vi.stubGlobal("navigator", { languages: ["tr"] });
  try {
    const { spokenInstruction } = await import("./wording.ts");
    await (await import("../lib/i18n.ts")).languageReady;
    expect(spokenInstruction("Sonra, 30 metre sonunda,", "miles")).toBe("Sonra, 100 fit sonunda,");
    expect(spokenInstruction("Sonra, 10 kilometreden az sonunda,", "miles")).toBe(
      "Sonra, 30 fitten az sonunda,",
    );
  } finally {
    vi.unstubAllGlobals();
    vi.resetModules();
  }
});

describe("withLandmark", () => {
  it("uses a valid tile filter for landmarks", () => {
    expect(
      validateStyleMin.filter({
        key: "querySourceFeatures.filter",
        value: LANDMARK_FILTER,
        style: { version: 8, sources: {}, layers: [] },
        styleSpec: latest,
      }),
    ).toEqual([]);
  });

  it("takes the map's pharmacies as landmarks, but not a place from Overture Maps", () => {
    const filter = featureFilter(LANDMARK_FILTER, "querySourceFeatures.filter");
    const pharmacy = (properties: Record<string, string>) =>
      filter.filter({ zoom: 15 }, { type: 1, properties, geometry: [] } as never);
    expect(pharmacy({ kind: "pharmacy", name: "Dom-Apotheke" })).toBe(true);
    expect(pharmacy({ kind: "pharmacy", name: "Neue Apotheke", overture: "Foursquare" })).toBe(
      false,
    );
    expect(pharmacy({ kind: "dentist", name: "Praxis" })).toBe(false);
  });

  it("puts the landmark after the turn it belongs to", () => {
    expect(withLandmark("Bear right. Then Turn right.", "Istanbul", "en")).toBe(
      "Bear right. Near Istanbul. Then turn right.",
    );
    expect(withLandmark("Turn left onto Heumarkt.", "Aral", "en")).toBe(
      "Turn left onto Heumarkt. Near Aral.",
    );
    expect(withLandmark("Bear right. Then Turn right.", undefined, "en")).toBe(
      "Bear right. Then turn right.",
    );
  });
});
