import type { PlaceContact } from "@openwebmap/shared";
import { describe, expect, it } from "vitest";
import { type Place, placeFromPhoton } from "../search/photon.ts";
import { cardAddress, cardPhones, pronunciation, telUrl } from "./address.ts";

// the geocoder's answers (Photon API) for two places, trimmed
const rijksmuseum = placeFromPhoton({
  geometry: { coordinates: [4.8850395, 52.3598431] },
  properties: {
    osm_type: "W",
    osm_id: 29989787,
    osm_key: "tourism",
    osm_value: "museum",
    type: "house",
    name: "Rijksmuseum",
    street: "Paulus Potterstraat",
    postcode: "1071 CZ",
    city: "Amsterdam",
    countrycode: "NL",
    extra: { wikidata: "Q190804" },
  },
});
const curry36 = placeFromPhoton({
  geometry: { coordinates: [13.3878, 52.4934] },
  properties: {
    osm_type: "N",
    osm_id: 1,
    osm_key: "amenity",
    osm_value: "fast_food",
    type: "house",
    name: "Curry 36",
    street: "Mehringdamm",
    housenumber: "36",
    postcode: "10961",
    city: "Berlin",
    countrycode: "DE",
    extra: { phone: "+49 30 2580088336" },
  },
});
const contact = (c: Partial<PlaceContact>): PlaceContact => ({
  source: "Wikidata",
  url: "https://www.wikidata.org/wiki/Q1",
  ...c,
});

describe("the geocoder's address", () => {
  it("says 'near' the street when the place has no house number: the street is a guess", () => {
    expect(rijksmuseum.address).toBe("near Paulus Potterstraat, 1071 CZ Amsterdam, Netherlands");
    expect(curry36.address).toBe("Mehringdamm 36, 10961 Berlin, Germany");
    expect(rijksmuseum.addr).toEqual({
      street: "Paulus Potterstraat",
      postcode: "1071 CZ",
      city: "Amsterdam",
    });
  });

  it("leaves streets and addresses as they are", () => {
    const street = placeFromPhoton({
      geometry: { coordinates: [4.88, 52.36] },
      properties: { type: "street", name: "Museumstraat", city: "Amsterdam", countrycode: "NL" },
    });
    expect(street.address).toBe("Amsterdam, Netherlands");
  });
});

describe("pronunciation", () => {
  it("uses the local name and street address without translated context or guesses", () => {
    expect(pronunciation(rijksmuseum)?.address).toBeUndefined();
    expect(pronunciation(rijksmuseum, contact({ address: "Museumstraat 1" }))).toEqual({
      locale: "nl-NL",
      name: "Rijksmuseum",
      address: "Museumstraat 1",
    });
    const translated = { ...curry36, name: "Translated title", localName: "Curry 36" };
    expect(pronunciation(translated, contact({ address: "Mehringdamm 37" }))).toEqual({
      locale: "de-DE",
      name: "Curry 36",
      address: "Mehringdamm 36",
    });
  });

  it("skips pins and countries without a clear supported language", () => {
    expect(pronunciation({ ...rijksmuseum, isPin: true })).toBeUndefined();
    for (const country of ["be", "ch", "lu", "xx"]) {
      expect(pronunciation({ ...rijksmuseum, country })).toBeUndefined();
    }
  });
});

describe("cardAddress", () => {
  it("prefers the place's own address (with a house number) to Wikidata's", () => {
    expect(cardAddress(curry36, contact({ address: "Mehringdamm 37" }))).toEqual({
      text: "Mehringdamm 36, 10961 Berlin, Germany",
    });
  });

  it("takes Wikidata's address over the nearest street, with its postcode, not the street's", () => {
    expect(
      cardAddress(
        rijksmuseum,
        contact({ address: "Museumstraat 1", postcode: "1071XX", phone: "+31-20-674-7352" }),
      ),
    ).toEqual({
      text: "Museumstraat 1, 1071XX Amsterdam, Netherlands",
      source: { name: "Wikidata", url: "https://www.wikidata.org/wiki/Q1" },
    });
    // without a postcode in Wikidata: the city only
    expect(cardAddress(rijksmuseum, contact({ address: "Museumstraat 1" }))?.text).toBe(
      "Museumstraat 1, Amsterdam, Netherlands",
    );
  });

  it("keeps a full Wikidata address as it is", () => {
    expect(
      cardAddress(rijksmuseum, contact({ address: "Hachmannplatz 16, 20099 Hamburg" }))?.text,
    ).toBe("Hachmannplatz 16, 20099 Hamburg, Netherlands");
    expect(
      cardAddress(rijksmuseum, contact({ address: "Jaarbeursplein, Centrum, Amsterdam" }))?.text,
    ).toBe("Jaarbeursplein, Centrum, Amsterdam, Netherlands");
  });

  it("finds the city after the street, not in it", () => {
    const hof = { ...rijksmuseum, addr: { city: "Hof" }, country: "de" };
    expect(cardAddress(hof, contact({ address: "Bahnhofstraße 1", postcode: "95028" }))?.text).toBe(
      "Bahnhofstraße 1, 95028 Hof, Germany",
    );
  });

  it("writes the town and postcode in the country's order", () => {
    const museum = { ...rijksmuseum, addr: { city: "London" }, country: "gb" };
    const text = (address: string) =>
      cardAddress(museum, contact({ address, postcode: "WC1B 3DG" }))?.text;
    expect(text("Great Russell Street")).toBe(
      "Great Russell Street, London WC1B 3DG, United Kingdom",
    );
    expect(text("Great Russell Street, WC1B 3DG")).toBe(
      "Great Russell Street, WC1B 3DG, United Kingdom",
    );
  });

  it("doesn't mistake a house number for a postcode", () => {
    expect(
      cardAddress(rijksmuseum, contact({ address: "Chaussée de Waterloo 1151", postcode: "1180" }))
        ?.text,
    ).toBe("Chaussée de Waterloo 1151, 1180 Amsterdam, Netherlands");
  });

  it("keeps Wikidata away from towns, pins and places saved without the address's parts", () => {
    const wd = contact({ address: "Marktplatz 1", phone: "+49 1" });
    const town = placeFromPhoton({
      geometry: { coordinates: [8.4, 49.0] },
      properties: { type: "city", name: "Karlsruhe", state: "BW", countrycode: "DE" },
    });
    expect(cardAddress(town, wd)?.text).toBe(town.address);
    expect(cardPhones(town, wd)).toEqual({ numbers: [] });
    const pin: Place = { id: "p", name: "p", lngLat: [0, 0], isPin: true, address: "Hof 2" };
    expect(cardAddress(pin, wd)?.text).toBe("Hof 2");
    const { addr: _, ...saved } = curry36;
    expect(cardAddress(saved, wd)?.text).toBe(curry36.address);
  });

  it("falls back to the geocoder's 'near' address, or nothing", () => {
    expect(cardAddress(rijksmuseum, contact({ phone: "+31 20 1" }))?.text).toBe(
      rijksmuseum.address,
    );
    expect(cardAddress({ id: "x", name: "x", lngLat: [0, 0] })).toBeUndefined();
  });
});

describe("cardPhones", () => {
  const withTags = (tags: Record<string, string>) => ({ ...rijksmuseum, tags });

  it("splits OSM's lists and drops repeats", () => {
    expect(
      cardPhones(withTags({ phone: "+49 30 1234; +49 30 5678", "contact:phone": "+49 30 1234" })),
    ).toEqual({ numbers: ["+49 30 1234", "+49 30 5678"] });
  });

  it("uses Wikidata's number only when OSM has none", () => {
    const wd = contact({ phone: "+31-20-674-7352" });
    expect(cardPhones(withTags({ phone: "+31 20 674 7000" }), wd).numbers).toEqual([
      "+31 20 674 7000",
    ]);
    expect(cardPhones(withTags({}), wd)).toEqual({
      numbers: ["+31-20-674-7352"],
      source: { name: "Wikidata", url: "https://www.wikidata.org/wiki/Q1" },
    });
    expect(cardPhones(withTags({}))).toEqual({ numbers: [] });
    // not for a place with an address of its own (its wikidata tag may name the brand)
    expect(cardPhones({ ...curry36, tags: {} }, wd)).toEqual({ numbers: [] });
  });

  it("dials the digits", () => {
    expect(telUrl("+31-20-674 7352")).toBe("tel:+31206747352");
    expect(telUrl("+49 (0)30 2580088336")).toBe("tel:+49302580088336");
  });
});
