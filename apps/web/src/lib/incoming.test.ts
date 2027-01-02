import { describe, expect, it } from "vitest";
import {
  addressForShare,
  coordinatesInLink,
  incomingFromSearch,
  parseGeoUri,
  parseNavigationUri,
  parseShared,
} from "./incoming.ts";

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

describe("navigation links", () => {
  it("reads a named bike destination in a share URL even with a separate title", () => {
    const link = "google.navigation:mode=b&q=K%C3%B6lner+Dom";
    expect(
      addressForShare(`https://owm.test/?share_title=Trip&share_url=${encodeURIComponent(link)}`),
    ).toEqual({
      address: "/",
      own: false,
      navigation: { destination: "Kölner Dom", mode: "bicycle" },
    });
  });

  it("defaults to driving and requires a destination", () => {
    expect(parseNavigationUri("google.navigation:q=Bonn&mode=x")?.mode).toBe("auto");
    expect(parseNavigationUri("google.navigation:q=Bonn")?.mode).toBe("auto");
    expect(parseNavigationUri("google.navigation:mode=w")).toBeUndefined();
    expect(parseNavigationUri("geo:0,0?q=Bonn")).toBeUndefined();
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
      coordinatesInLink("https://maps.apple.com/place?q=Barcelona&ll=41.3826807%2C2.1770239"),
    ).toEqual([2.1770239, 41.3826807]);
    expect(
      coordinatesInLink("https://www.openstreetmap.org/?mlat=49.61&mlon=6.13#map=17/49.61/6.13"),
    ).toEqual([6.13, 49.61]);
    expect(coordinatesInLink("https://www.openstreetmap.org/#map=15/51.2194/4.4025")).toEqual([
      4.4025, 51.2194,
    ]);
  });

  it("opens an Apple Maps place at its explicit coordinate", () => {
    const pin =
      "https://maps.apple.com/place?coordinate=50.884838,11.619764&name=Markierter%20Standort&map=explore";
    expect(parseShared("", pin, "")).toEqual({ lngLat: [11.619764, 50.884838] });
    const place =
      "https://maps.apple.com/place?map=hybrid&coordinate=54.671992%2C-1.881722&name=Hamsterley%20Forest";
    expect(parseShared("Trail ride", "", place)).toEqual({
      lngLat: [-1.881722, 54.671992],
      name: "Trail ride",
    });
  });

  it("doesn't mistake a view or another site's coordinate for an Apple Maps pin", () => {
    for (const link of [
      "https://maps.apple.com/place?coordinate=91.0,4.0&center=50.0,4.0",
      "https://maps.apple.com/search?query=pizza&center=51.507984,-0.128015",
      "https://maps.apple.com/look-around?coordinate=51.507984,-0.128015",
      "https://example.org/place?coordinate=51.507984,-0.128015",
    ]) {
      expect(coordinatesInLink(link)).toBeUndefined();
    }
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
    expect(parseShared("", "Berlin\n52°30′N 13°15′E", "")).toEqual({ lngLat: [13.25, 52.5] });
    expect(parseShared("", "geo:49.61,6.13", "")).toEqual({ lngLat: [6.13, 49.61] });
    expect(parseShared("", "", "")).toBeUndefined();
  });

  it("keeps unreadable links out of search", () => {
    expect(parseShared("", "", "https://maps.app.goo.gl/AbC")).toEqual({
      trip: "unsupported",
    });
  });

  it("reads ordered stops before interpreting a coordinate destination as a single pin", () => {
    const url =
      "https://www.google.com/maps/dir/?api=1&waypoints=Zoo+Berlin%7C52.51%2C13.37&destination=52.52,13.41&travelmode=bicycling#private";
    expect(parseShared("", `Bike trip\n${url}`, "")).toMatchObject({
      trip: {
        mode: "bicycle",
        stops: [null, "Zoo Berlin", { lngLat: [13.37, 52.51] }, { lngLat: [13.41, 52.52] }],
      },
    });
  });

  it("rejects incomplete or unsupported trips instead of dropping a stop or searching a URL", () => {
    for (const fields of [
      "origin=Berlin",
      "destination=Berlin&waypoints=A%7C%7CB",
      "destination=52.52,13.41&waypoints=91,10",
      "destination=Berlin&waypoints=A&travelmode=transit",
      "destination=https%3A%2F%2Fexample.org",
      "destination=Berlin&travelmode=unknown",
    ]) {
      const link = `https://www.google.com/maps/dir/?api=1&${fields}`;
      expect(parseShared(link, link, "")).toEqual({ trip: "unsupported" });
    }
    // the browser's address of a trip: not a pin at the centre of its map
    const path = "https://www.google.de/maps/dir/Bonn/Berlin+Zoo/@52.51,13.37,14z/data=!3e2";
    expect(parseShared("", path, "")).toEqual({ trip: "unsupported" });
  });
});

describe("incomingFromSearch", () => {
  it("reads the protocol handler and ?q=", () => {
    expect(incomingFromSearch(`?geo=${encodeURIComponent("geo:52.37,4.89")}`)).toEqual({
      lngLat: [4.89, 52.37],
    });
    expect(incomingFromSearch("?q=Apotheke")).toEqual({ query: "Apotheke" });
    expect(incomingFromSearch("?place=6.9,50.9")).toBeUndefined();
  });
});

describe("addressForShare", () => {
  const app = "https://owm.test";
  const address = (href: string) => addressForShare(href)?.address;
  const share = (text: string, link = "") =>
    `share_title=&share_text=${encodeURIComponent(text)}&share_url=${encodeURIComponent(link)}`;

  it("leaves a start URL without a share alone", () => {
    expect(addressForShare(`${app}/?place=6.9,50.9#map=12/50.9/6.9`)).toBeUndefined();
    expect(addressForShare(`${app}/#k=secret`)).toBeUndefined();
  });

  it("passes the trip to the app without putting the link or names in the address", () => {
    const url =
      "https://www.google.com/maps/dir/?api=1&destination=Berlin&travelmode=transit#private";
    for (const payload of [`?${share(url)}`, `#${share("", url)}`]) {
      expect(addressForShare(`${app}/${payload}`)).toEqual({
        address: "/",
        own: false,
        trip: { mode: "transit", stops: [null, "Berlin"] },
      });
    }
  });

  it("makes a shared spot ?place= and shared words ?q=, from the fragment or the query", () => {
    const dom = "Kölner Dom\nhttps://www.google.com/maps/place/K/@50.9413,6.9583,17z";
    const place = "/?place=6.958300%2C50.941300&name=K%C3%B6lner+Dom";
    // the service worker moved the share into the fragment
    expect(addressForShare(`${app}/#${share(dom)}`)).toEqual({ address: place, own: false });
    // no service worker answered: still in the query
    expect(address(`${app}/?${share(dom)}`)).toBe(place);
    expect(address(`${app}/#${share("Kölner Dom\nhttps://maps.app.goo.gl/x")}`)).toBe(
      "/?q=K%C3%B6lner+Dom",
    );
    expect(address(`${app}/#${share("")}`)).toBe("/");
  });

  it("opens a shared link of this app as that link, its fragment kept out of the query", () => {
    const live = `${app}/?live=abc123#k=the-secret-key`;
    expect(addressForShare(`${app}/#${share(`Follow my location: ${live}`)}`)).toEqual({
      address: "/?live=abc123#k=the-secret-key",
      own: true,
    });
    expect(address(`${app}/#${share(`Follow me (${live}).`)}`)).toBe(
      "/?live=abc123#k=the-secret-key",
    );
    expect(address(`${app}/#${share("", `${app}/#import=places`)}`)).toBe("/#import=places");
    // another site's link, or a page of ours that isn't the app: an ordinary share
    expect(address(`${app}/#${share("Look https://other.test/?live=a#k=b")}`)).toBe("/?q=Look");
    expect(address(`${app}/#${share(`${app}/embed?place=6.9,50.9`)}`)).toBe("/");
  });
});
