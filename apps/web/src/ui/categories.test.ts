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

  it("understands the names of trades (without chips of their own)", () => {
    expect(matchCategory("Metzger")).toBe("butcher");
    expect(matchCategory("Fleischerei")).toBe("butcher");
    expect(matchCategory("slagerij")).toBe("butcher");
    expect(matchCategory("Bäckerei")).toBe("bakery");
    expect(matchCategory("boulangerie")).toBe("bakery");
    expect(matchCategory("Friseur in der Nähe")).toBe("hairdresser");
    expect(matchCategory("Arzt")).toBe("doctors");
    expect(matchCategory("huisarts")).toBe("doctors");
    expect(matchCategory("Bank")).toBe("bank");
  });

  it("understands things to do and museums", () => {
    expect(matchCategory("Sehenswürdigkeiten")).toBe("sights");
    expect(matchCategory("things to do")).toBe("sights");
    expect(matchCategory("bezienswaardigheden")).toBe("sights");
    expect(matchCategory("que faire")).toBe("sights");
    expect(matchCategory("Museum")).toBe("museum");
    expect(matchCategory("musées")).toBe("museum");
    // a museum's name is a name
    expect(matchCategory("Museum Ludwig")).toBeUndefined();
  });

  it("matches while typing, but not names or short input", () => {
    expect(matchCategory("tanks")).toBe("fuel");
    expect(matchCategory("Hotel Adlon")).toBeUndefined();
    expect(matchCategory("Köln")).toBeUndefined();
    // a town, though "metzger" begins with it
    expect(matchCategory("Metz")).toBeUndefined();
    expect(matchCategory("Sparkasse")).toBeUndefined();
    expect(matchCategory("ca")).toBeUndefined();
  });
});
