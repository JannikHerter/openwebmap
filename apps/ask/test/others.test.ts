import { describe, expect, it } from "vitest";
import { extractTraits } from "../src/extract/traits.ts";

const traits = (text: string) =>
  extractTraits({
    url: "https://hotel.example/",
    kind: "html",
    fetchedAt: "2026-12-24T09:00:00Z",
    sha256: "",
    title: "Hotel",
    jsonLd: [],
    text,
  }).flatMap((f) => (f.type === "trait" ? [f.trait] : []));

describe("whose offer it is", () => {
  it("proves nothing with what other places have", () => {
    for (const said of [
      // the firm's branches
      "Einige unserer Filialen, z. B. in Ulm, bieten kostenloses WLAN",
      "Most ibis hotels offer free wifi",
      "In den meisten Motel One Hotels sind Hunde willkommen",
      "Viele Restaurants haben Terrassen und bieten kostenloses WLAN",
      // the sister house
      "In unseren Schwesterrestaurants sind Hunde willkommen.",
      "Unser Schwesterhotel, das Hotel Post, bietet kostenloses WLAN.",
      "Our new sister restaurant offers vegan dishes.",
      // next door
      "Das Restaurant nebenan serviert vegane Gerichte.",
      "Hunde sind in der Pizzeria gegenüber willkommen.",
      "Ontbijt in het café hiernaast",
      // nearby
      "Viele Cafés in der Nähe bieten Frühstück an.",
      "In der Nähe gibt es viele Restaurants mit veganen Gerichten.",
      "Breakfast is available at a cafe nearby.",
      "There is a cafe nearby where dogs are welcome",
      "Hotel in der Nähe von Cafés mit kostenlosem WLAN",
      "Hotel near bars and restaurants with vegan dishes",
      "Hotel nahe Restaurants, die vegane Gerichte servieren",
      "Close to vegan restaurants and cafés",
      // beside us
      "Neben uns ist ein Café, das Frühstück anbietet",
      "Opposite us, a cafe serves breakfast",
      "Im benachbarten Restaurant gibt es veganes Essen",
      "Direkt nebenan befindet sich ein Café, das Frühstück anbietet",
      "Het ontbijt is bij de bakker om de hoek",
      "Le petit déjeuner est servi au restaurant partenaire",
    ])
      expect(traits(said), said).toEqual([]);
  });

  it("keeps this place's own beside them", () => {
    for (const [said, own] of [
      ["Our hotel is close to many restaurants and offers free wifi.", "wifi"],
      ["Ruhige Lage mit vielen Restaurants in der Nähe", "quiet"],
      ["Zentrale Lage mit vielen Restaurants, kostenlose Parkplätze am Haus.", "parking"],
      ["Wie in vielen Restaurants gibt es auch bei uns kostenloses WLAN.", "wifi"],
      ["Unser Restaurant in der Nähe des Bahnhofs bietet vegane Gerichte", "vegan"],
      ["Das Hotel liegt gegenüber der Kirche und bietet kostenloses WLAN", "wifi"],
      ["Viele Gäste unseres Restaurants lieben die vegane Küche", "vegan"],
      ["Partnerhotel des ADFC: Hunde willkommen", "dogs"],
      ["Ruhige Lage in der Nähe von Restaurants und Geschäften", "quiet"],
      ["Free wifi near shops and restaurants", "wifi"],
      ["Hotel nahe Restaurants, die Zimmer haben kostenloses WLAN", "wifi"],
      ["Kostenloses WLAN, das Restaurant ist gegenüber", "wifi"],
      ["Free wifi in the bar and in the adjoining restaurant of our hotel", "wifi"],
      ["Dein Café nebenan – Frühstück ab 8 Uhr", "breakfast"],
      ["Wir sind die Bar um die Ecke mit kostenlosem WLAN", "wifi"],
      ["Unser angrenzendes Restaurant bietet vegane Gerichte", "vegan"],
    ] as const)
      expect(traits(said), said).toEqual([own]);
  });
});
