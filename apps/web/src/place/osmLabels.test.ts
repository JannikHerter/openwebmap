import { describe, expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { menuUrl, placeAttributes, reservationUrl, servesFood, webUrl } from "./attributes.ts";

const keys = (tags: Record<string, string>) => placeAttributes(tags).map((a) => a.key);

describe("placeAttributes", () => {
  it("tells recommended reservations from possible and required ones", () => {
    expect(keys({ reservation: "recommended" })).toEqual(["reservationRecommended"]);
    expect(keys({ reservation: "yes" })).toEqual(["reservation"]);
    expect(keys({ reservation: "required" })).toEqual(["reservationRequired"]);
    expect(keys({ reservation: "no" })).toEqual(["noReservation"]);
    expect(keys({ reservation: "members_only" })).toEqual([]);
  });

  it("shows delivery for yes, only and delivery hours", () => {
    expect(keys({ delivery: "yes" })).toEqual(["delivery"]);
    expect(keys({ delivery: "Mo-Su 17:00-22:00" })).toEqual(["delivery"]);
    expect(keys({ delivery: "only" })).toEqual(["deliveryOnly"]);
    expect(keys({ delivery: "no" })).toEqual([]);
  });

  it("shows takeaway only apart from takeaway", () => {
    expect(keys({ takeaway: "yes" })).toEqual(["takeaway"]);
    expect(keys({ takeaway: "only" })).toEqual(["takeawayOnly"]);
  });

  it("counts every kind of outdoor seating", () => {
    for (const where of ["yes", "sidewalk", "terrace", "garden", "pedestrian_zone"])
      expect(keys({ outdoor_seating: where })).toEqual(["outdoor"]);
    expect(keys({ outdoor_seating: "no" })).toEqual([]);
  });

  it("tells where dogs may go, and only a changing table that is there", () => {
    expect(keys({ dog: "yes" })).toEqual(["dogs"]);
    expect(keys({ dog: "unleashed" })).toEqual(["dogs"]);
    expect(keys({ dog: "leashed" })).toEqual(["dogsLeashed"]);
    expect(keys({ dog: "outside" })).toEqual(["dogsOutside"]);
    expect(keys({ dog: "no", changing_table: "no" })).toEqual(["noDogs"]);
    expect(keys({ dog: "on_request", changing_table: "yes" })).toEqual(["changingTable"]);
  });
});

describe("reservationUrl", () => {
  const restaurant: Place = {
    id: "N1",
    name: "Testlokal",
    lngLat: [13.4, 52.5],
    osm: { type: "node", id: 1 },
    category: "amenity=restaurant",
    tags: { website: "https://testlokal.example.org" },
  };

  it("takes any of the three mapped links and keeps the reservation policy", () => {
    const url = "https://tables.example.org/book?id=123#restaurant";
    for (const key of ["reservation:website", "website:reservation", "website:booking"]) {
      const tags = { [key]: url, reservation: "required" };
      expect(reservationUrl({ ...restaurant, tags })?.href).toBe(url);
      expect(placeAttributes(tags, true).map((a) => a.key)).toEqual(["reservationRequired"]);
    }
    expect(placeAttributes({}, true).map((a) => a.key)).toEqual(["reservation"]);
  });

  it("never treats a homepage, a restricted booking or a hotel as a table reservation", () => {
    const cafe = { ...restaurant, category: "amenity=cafe" };
    const tags = { "website:booking": "https://cafe.example.org/book" };
    expect(reservationUrl(cafe)).toBeUndefined();
    expect(
      reservationUrl({ ...cafe, tags: { ...tags, reservation: "members_only" } }),
    ).toBeUndefined();
    expect(
      reservationUrl({ ...cafe, tags: { "website:booking": "javascript:alert(1)" } }),
    ).toBeUndefined();
    expect(reservationUrl({ ...cafe, tags: { ...tags, reservation: "no" } })).toBeUndefined();
    expect(reservationUrl({ ...cafe, category: "tourism=hotel", tags })).toBeUndefined();
  });
});

describe("menuUrl", () => {
  it("takes website:menu", () => {
    expect(menuUrl({ "website:menu": "https://a.de/karte" })).toBe("https://a.de/karte");
    expect(menuUrl({ "website:menu": "c.nl/menukaart.pdf" })).toBe("https://c.nl/menukaart.pdf");
    expect(menuUrl({ website: "https://a.de" })).toBeUndefined();
  });

  it("only links to web pages", () => {
    expect(webUrl("javascript:alert(1)")).toBeUndefined();
    expect(webUrl("ask at the bar")).toBeUndefined();
    expect(menuUrl({ "website:menu": "javascript:alert(1)" })).toBeUndefined();
    // the first of several
    expect(webUrl("https://a.de/de; https://a.de/en")).toBe("https://a.de/de");
  });
});

describe("servesFood", () => {
  it("knows restaurants, cafés and bars", () => {
    expect(servesFood("amenity=restaurant")).toBe(true);
    expect(servesFood("amenity=fast_food")).toBe(true);
    expect(servesFood("amenity=pharmacy")).toBe(false);
    expect(servesFood(undefined)).toBe(false);
  });
});
