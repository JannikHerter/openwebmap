import { describe, expect, it } from "vitest";
import { menuUrl, placeAttributes, servesFood, webUrl } from "./osmLabels.ts";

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
