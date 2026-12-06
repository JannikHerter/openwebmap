import { describe, expect, it } from "vitest";
import { coordinatesInLink, incomingFromSearch, parseGeoUri, parseShared } from "./incoming.ts";

describe("parseGeoUri", () => {
  it("reads coordinates, labels and addresses", () => {
    expect(parseGeoUri("geo:52.3731,4.8926")).toEqual({ lngLat: [4.8926, 52.3731] });
    expect(parseGeoUri("geo:52.3731,4.8926;u=35")).toEqual({ lngLat: [4.8926, 52.3731] });
    expect(parseGeoUri("geo:0,0?q=52.3731,4.8926(Dam)")).toEqual({
      lngLat: [4.8926, 52.3731],
      name: "Dam",
    });
    expect(parseGeoUri("geo:0,0?q=Domkloster%204%2C%20K%C3%B6ln")).toEqual({
      query: "Domkloster 4, Köln",
    });
    expect(parseGeoUri("geo:50.94,6.95?q=K%C3%B6lner%20Dom")).toEqual({
      lngLat: [6.95, 50.94],
      name: "Kölner Dom",
    });
  });

  it("refuses what isn't a place", () => {
    expect(parseGeoUri("geo:0,0")).toBeUndefined();
    expect(parseGeoUri("geo:95,4")).toBeUndefined();
    expect(parseGeoUri("https://example.com")).toBeUndefined();
  });
});

describe("coordinatesInLink", () => {
  it("finds the spot in other apps' links", () => {
    expect(
      coordinatesInLink(
        "https://www.google.com/maps/place/K%C3%B6lner+Dom/@50.9412784,6.9582814,17z",
      ),
    ).toEqual([6.9582814, 50.9412784]);
    expect(
      coordinatesInLink(
        "https://www.google.com/maps/place/X/@50.1,6.1,17z/data=!3m1!4b1!4m6!3m5!3d50.9412784!4d6.9582814",
      ),
    ).toEqual([6.9582814, 50.9412784]);
    expect(coordinatesInLink("https://maps.google.com/?q=52.37,4.89")).toEqual([4.89, 52.37]);
    expect(coordinatesInLink("https://maps.apple.com/?ll=50.85,4.35&q=Grand-Place")).toEqual([
      4.35, 50.85,
    ]);
    expect(
      coordinatesInLink("https://www.openstreetmap.org/?mlat=49.61&mlon=6.13#map=17/49.61/6.13"),
    ).toEqual([6.13, 49.61]);
    expect(coordinatesInLink("https://www.openstreetmap.org/#map=15/51.2194/4.4025")).toEqual([
      4.4025, 51.2194,
    ]);
  });

  it("can't read short links", () => {
    expect(coordinatesInLink("https://maps.app.goo.gl/AbCdEf123")).toBeUndefined();
    expect(coordinatesInLink("not a link")).toBeUndefined();
  });
});

describe("parseShared", () => {
  it("takes a full plus code as the spot, and the line above as its name", () => {
    const shared = parseShared("", "Rijksmuseum\n9F469V5P+X3", "");
    expect(shared && "name" in shared ? shared.name : undefined).toBe("Rijksmuseum");
    const at = shared && "lngLat" in shared ? shared.lngLat : [0, 0];
    expect(at[1]).toBeCloseTo(52.36, 3);
    expect(at[0]).toBeCloseTo(4.8852, 3);
    const bare = parseShared("", "9F4MG9WG+", "");
    expect(bare && "lngLat" in bare && !("name" in bare)).toBe(true);
  });

  it("searches for a short plus code with the town it names", () => {
    expect(parseShared("", "Curry 36\nF9VQ+93 Berlin, Germany", "")).toEqual({
      query: "F9VQ+93 Berlin, Germany",
    });
  });

  it("uses the link's coordinates and the shared name", () => {
    expect(
      parseShared(
        "",
        "Kölner Dom\nDomkloster 4, 50667 Köln\nhttps://www.google.com/maps/@50.9413,6.9583,17z",
        "",
      ),
    ).toEqual({ lngLat: [6.9583, 50.9413], name: "Kölner Dom" });
  });

  it("searches for the name when the link is a short link", () => {
    expect(parseShared("", "Kölner Dom\nhttps://maps.app.goo.gl/AbCdEf123", "")).toEqual({
      query: "Kölner Dom",
    });
  });

  it("reads typed coordinates and geo links", () => {
    expect(parseShared("", "52.5163, 13.3777", "")).toEqual({ lngLat: [13.3777, 52.5163] });
    expect(parseShared("", "geo:49.61,6.13", "")).toEqual({ lngLat: [6.13, 49.61] });
    expect(parseShared("", "", "")).toBeUndefined();
  });

  it("puts a link it can't read in the search box", () => {
    expect(parseShared("", "", "https://maps.app.goo.gl/AbC")).toEqual({
      query: "https://maps.app.goo.gl/AbC",
    });
  });
});

describe("incomingFromSearch", () => {
  it("reads the protocol handler, the share target and ?q=", () => {
    expect(incomingFromSearch(`?geo=${encodeURIComponent("geo:52.37,4.89")}`)).toEqual({
      lngLat: [4.89, 52.37],
    });
    expect(incomingFromSearch("?share_title=&share_text=Dom%20K%C3%B6ln&share_url=")).toEqual({
      query: "Dom Köln",
    });
    expect(incomingFromSearch("?q=Apotheke")).toEqual({ query: "Apotheke" });
    expect(incomingFromSearch("?place=6.9,50.9")).toBeUndefined();
  });
});
