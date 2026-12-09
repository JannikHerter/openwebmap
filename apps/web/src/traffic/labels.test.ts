import { describe, expect, it } from "vitest";
import { eventTitle } from "./labels.ts";

describe("eventTitle", () => {
  it("builds titles of code-only feeds in the UI language", () => {
    expect(
      eventTitle({
        title: "Road closed – Gemeente Utrecht",
        source: "ndw-closures",
        measure: "roadClosed",
        description: ["Gemeente Utrecht"],
      }),
    ).toBe("Road closed – Gemeente Utrecht");
    // CITA: the road first, then the measure (the feed's own title is French)
    expect(
      eventTitle({
        title: "A6 – Travaux d'entretien",
        source: "cita",
        road: "A6",
        measure: "MaintenanceWorks",
        description: JSON.stringify(["Voie de droite fermée"]),
      }),
    ).toBe("A6 – Maintenance works");
  });
  it("words the measure with the translator it gets (tSpeech for the voice)", () => {
    const tr = (key: string) => `<${key}>`;
    expect(
      eventTitle({ title: "x", measure: "roadClosed", rampOnly: true, description: [] }, tr),
    ).toBe("<measureRoad> (<measureRamp>)");
  });
  it("keeps the feed's title when there is no code", () => {
    expect(eventTitle({ title: "A1 | Köln-Nord - Leverkusen", description: [] })).toBe(
      "A1 | Köln-Nord - Leverkusen",
    );
  });
});
