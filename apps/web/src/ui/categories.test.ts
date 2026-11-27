import { describe, expect, it } from "vitest";
import { matchCategory } from "./categories.ts";

describe("matchCategory", () => {
  it("understands category words in English, German and Dutch", () => {
    expect(matchCategory("Apotheke")).toBe("pharmacy");
    expect(matchCategory("laadpaal")).toBe("charging");
    expect(matchCategory("Ladesäule")).toBe("charging");
    expect(matchCategory("gas station")).toBe("fuel");
    expect(matchCategory("Cafés in der Nähe")).toBe("cafe");
    expect(matchCategory("parkeergarage")).toBe("parking");
    expect(matchCategory("pinautomaat")).toBe("atm");
    expect(matchCategory("Geldautomat")).toBe("atm");
    expect(matchCategory("toiletten")).toBe("toilets");
    expect(matchCategory("postkantoor")).toBe("post");
  });

  it("understands French category words", () => {
    expect(matchCategory("pharmacie")).toBe("pharmacy");
    expect(matchCategory("Borne de recharge")).toBe("charging");
    expect(matchCategory("station-service")).toBe("fuel");
    expect(matchCategory("distributeur à proximité")).toBe("atm");
    expect(matchCategory("chambre d'hôte")).toBe("hotel");
    expect(matchCategory("bureau de poste")).toBe("post");
  });

  it("matches while typing, but not names or short input", () => {
    expect(matchCategory("tanks")).toBe("fuel");
    expect(matchCategory("Hotel Adlon")).toBeUndefined();
    expect(matchCategory("Köln")).toBeUndefined();
    expect(matchCategory("ca")).toBeUndefined();
  });
});
