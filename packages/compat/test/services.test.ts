// @vitest-environment happy-dom
import { afterEach, beforeEach, describe, expect, it, vi } from "vitest";
import { maps } from "../src/namespace.ts";

// biome-ignore lint/suspicious/noExplicitAny: used as a page's own script would
const g = maps as any;

const cafe = {
  geometry: { coordinates: [13.4, 52.52] },
  properties: {
    osm_type: "N",
    osm_id: 7,
    osm_key: "amenity",
    osm_value: "cafe",
    type: "house",
    name: "Café Eins",
    street: "Weg",
    housenumber: "1",
    postcode: "10178",
    city: "Berlin",
    country: "Germany",
    countrycode: "DE",
    extra: { phone: "+49 30 1", website: "https://example.org" },
  },
};
const asked: URL[] = [];
let reply: () => Response;

beforeEach(() => {
  asked.length = 0;
  reply = () => Response.json({ features: [cafe] });
  vi.stubGlobal("fetch", async (url: URL) => {
    asked.push(new URL(url));
    return reply();
  });
});
afterEach(() => {
  vi.unstubAllGlobals();
  document.body.replaceChildren();
});

describe("Geocoder", () => {
  it("answers by callback and by promise", async () => {
    const callback = vi.fn();
    const { results } = await new g.Geocoder().geocode({ address: "Weg 1" }, callback);
    expect(results[0].formatted_address).toBe("Weg 1, 10178 Berlin, Germany");
    expect(callback).toHaveBeenCalledWith(results, "OK");
  });
  it("says so when a site has asked too much", async () => {
    reply = () => Response.json({ error: "site_limit" }, { status: 429 });
    const callback = vi.fn();
    await new g.Geocoder().geocode({ address: "Weg 1" }, callback).catch(() => {});
    expect(callback.mock.calls[0]?.[1]).toBe("OVER_QUERY_LIMIT");
  });
});

describe("what we don't know", () => {
  const status = (ask: (callback: (result: unknown, status: string) => void) => unknown) =>
    new Promise<string>((resolve) => {
      const answered = ask((_result, status) => resolve(status));
      if (answered instanceof Promise) answered.catch(() => {});
    });
  const places = () => new g.places.PlacesService(null);

  it("is refused, not answered with something else", async () => {
    const trip = { travelMode: "TRANSIT" };
    const [from, to] = [
      { lat: 1, lng: 1 },
      { lat: 2, lng: 2 },
    ];
    const near = { location: from, radius: 500 };
    for (const ask of [
      (done: never) =>
        new g.DistanceMatrixService().getDistanceMatrix(
          { origins: [from], destinations: [to], ...trip },
          done,
        ),
      (done: never) =>
        new g.DirectionsService().route({ origin: from, destination: to, ...trip }, done),
      (done: never) => places().nearbySearch({ ...near, type: "pharmacy", openNow: true }, done),
      (done: never) => places().textSearch({ query: "pizza", minPriceLevel: 1 }, done),
      (done: never) => places().textSearch({ query: "pizza", maxPriceLevel: 0 }, done),
      (done: never) => places().nearbySearch({ ...near, type: "casino" }, done),
      (done: never) => places().findPlaceFromPhoneNumber({ phoneNumber: "+49" }, done),
    ])
      expect(await status(ask as never)).toBe("REQUEST_DENIED");
    await expect(
      g.places.Place.searchByText({ textQuery: "pharmacy", fields: [], isOpenNow: true }),
    ).rejects.toMatchObject({ code: "REQUEST_DENIED" });
    await expect(
      new g.places.AutocompleteService().getPlacePredictions({ input: "x", types: ["casino"] }),
    ).rejects.toMatchObject({ code: "REQUEST_DENIED" });
    expect(asked).toEqual([]);
  });

  it("is refused, too, when this server doesn't offer it", async () => {
    reply = () => Response.json({ error: { code: "not_offered" } }, { status: 404 });
    expect(await status((done) => new g.Geocoder().geocode({ address: "x" }, done))).toBe(
      "REQUEST_DENIED",
    );
    const from = "Weg 1";
    expect(
      await status((done) =>
        new g.DirectionsService().route({ origin: from, destination: from }, done),
      ),
    ).toBe("REQUEST_DENIED");
  });

  it("stays unset", async () => {
    const found = await new Promise<object[]>((resolve) =>
      places().textSearch({ query: "x" }, resolve),
    );
    expect(found[0]).not.toHaveProperty("business_status");
    expect(found[0]).not.toHaveProperty("opening_hours");
  });

  it("but what a trip avoids goes to the router, for a matrix as for a route", async () => {
    reply = () => Response.json({ sources_to_targets: [[{ distance: 1, time: 60 }]] });
    const at = { lat: 1, lng: 1 };
    await new g.DistanceMatrixService().getDistanceMatrix({
      origins: [at],
      destinations: [at],
      travelMode: "DRIVING",
      avoidTolls: true,
    });
    const { costing_options } = JSON.parse(asked[0]?.searchParams.get("json") ?? "");
    expect(costing_options).toEqual({ auto: { use_tolls: 0 } });
  });
});

describe("a place's id", () => {
  const id = "osm:N7@52.52000,13.40000";
  /** As a page that was loaded again: nothing is known from before. */
  const freshly = async () => {
    vi.resetModules();
    // biome-ignore lint/suspicious/noExplicitAny: used as a page's own script would
    return (await import("../src/namespace.ts")).maps as any;
  };
  const other = { ...cafe, properties: { ...cafe.properties, osm_id: 8, name: "Next door" } };

  it("finds the place again after a reload, wherever a site uses it", async () => {
    const maps = await freshly();
    reply = () => Response.json({ features: [other, cafe] });
    const { results } = await new maps.Geocoder().geocode({ placeId: id });
    expect(results).toHaveLength(1);
    expect(results[0].place_id).toBe(id);
    expect(asked[0]?.pathname).toBe("/v0/reverse");
    expect(asked[0]?.searchParams.get("lat")).toBe("52.52000");
    await new maps.Geocoder().geocode({ placeId: id, language: "fr" });
    expect(asked.map((url) => url.searchParams.get("lang"))).toEqual(["en", "fr"]);

    const { place } = await new (await freshly()).places.Place({ id }).fetchFields({
      fields: ["displayName"],
    });
    expect(place.displayName).toBe("Café Eins");
    const details = await new Promise<{ name: string }>((resolve) =>
      maps.places.PlacesService.prototype.getDetails.call(
        new maps.places.PlacesService(null),
        { placeId: id },
        resolve,
      ),
    );
    expect(details.name).toBe("Café Eins");
  });

  it("is of the town, where it was the town's", async () => {
    const { results } = await new g.Geocoder().geocode({ location: { lat: 52.52, lng: 13.4 } });
    const town = results.find((r: { types: string[] }) => r.types.includes("locality"));
    expect(town.place_id).toBe(`${id}:city`);
    const maps = await freshly();
    const again = await new maps.Geocoder().geocode({ placeId: town.place_id });
    expect(again.results[0].formatted_address).toBe(town.formatted_address);
    const { place } = await new maps.places.Place({ id: town.place_id }).fetchFields({
      fields: ["displayName", "websiteURI"],
    });
    expect([place.displayName, place.websiteURI]).toEqual(["Berlin", null]);
    // the postcode is called by its number, and isn't the café on openstreetmap.org
    const postcode = await new maps.places.Place({ id: `${id}:postcode` }).fetchFields({
      fields: ["displayName", "googleMapsURI"],
    });
    expect(postcode.place.displayName).toBe(cafe.properties.postcode);
    expect(postcode.place.googleMapsURI).not.toContain("node/7");
  });

  it("that isn't there any more isn't something else", async () => {
    const maps = await freshly();
    reply = () => Response.json({ features: [other] });
    await expect(new maps.Geocoder().geocode({ placeId: id })).rejects.toMatchObject({
      code: "ZERO_RESULTS",
    });
  });
});

describe("a place's types", () => {
  const near = { center: { lat: 52.52, lng: 13.4 }, radius: 500 };
  const places = (options: object) =>
    g.places.Place.searchNearby({ fields: ["types"], locationRestriction: near, ...options });
  it("are all it has, so that each of them finds it or leaves it out", async () => {
    const { places: all } = await places({});
    expect(all[0].types.slice(0, 2)).toEqual(["cafe", "food"]);
    for (const [excludedTypes, left] of [
      [["cafe"], 0],
      [["food"], 0],
      [["bar"], 1],
    ])
      expect((await places({ excludedTypes })).places).toHaveLength(left as number);
    expect((await places({ excludedPrimaryTypes: ["food"] })).places).toHaveLength(1);
    // what it is in the first place is one only
    const suggest = async (type: string) =>
      (
        await g.places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
          input: "Café",
          includedPrimaryTypes: [type],
        })
      ).suggestions.length;
    for (const [type, found] of [
      ["cafe", 1],
      ["food", 0],
    ] as const) {
      expect((await places({ includedPrimaryTypes: [type] })).places).toHaveLength(found);
      expect(await suggest(type)).toBe(found);
    }
    expect(await suggest("establishment")).toBe(1);
    const { predictions } = await new g.places.AutocompleteService().getPlacePredictions({
      input: "Café",
      types: ["cafe"],
    });
    expect(predictions).toHaveLength(1);
    const area = (type: string) => ({
      geometry: cafe.geometry,
      properties: { type, name: "Mitte", countrycode: "DE" },
    });
    reply = () => Response.json({ features: [area("district"), area("city")] });
    for (const type of ["locality", "sublocality"]) expect(await suggest(type)).toBe(1);
  });
});

describe("the language a site asks for", () => {
  it("goes along with every search, and names the country too", async () => {
    await g.places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
      input: "x",
      language: "fr",
    });
    const [found] = await new Promise<Array<{ formatted_address: string }>>((resolve) =>
      new g.places.PlacesService(null).findPlaceFromQuery({ query: "x", language: "fr" }, resolve),
    );
    expect(asked.map((url) => url.searchParams.get("lang"))).toEqual(["fr", "fr"]);
    expect(found?.formatted_address).toMatch(/Allemagne$/);
  });
  it("is still the one when a page asks for more about what it found", async () => {
    const request = { input: "x", textQuery: "x", language: "fr", region: "fr" };
    const asking = g.places.AutocompleteSuggestion.fetchAutocompleteSuggestions(request);
    request.language = "de"; // for its next question
    const { suggestions } = await asking;
    request.language = "fr";
    const chosen = suggestions[0].placePrediction.toPlace();
    const [found] = (await g.places.Place.searchByText({ ...request, fields: [] })).places;
    for (const place of [chosen, found]) {
      expect([place.requestedLanguage, place.requestedRegion]).toEqual(["fr", "fr"]);
      await place.fetchFields({ fields: ["formattedAddress"] });
      expect(place.formattedAddress).toMatch(/Allemagne$/);
    }
  });
});

describe("who has to be credited", () => {
  it("stands with the results where a site shows them without a map", async () => {
    const attribution = [
      { name: "© OpenStreetMap contributors", url: "https://www.openstreetmap.org/copyright" },
      { name: "Address registers", url: "https://api.example.org/legal-notice.html" },
    ];
    reply = () => Response.json({ features: [cafe], attribution });
    const box = document.createElement("div");
    document.body.append(box);
    const service = new g.places.PlacesService(box);
    const search = () =>
      new Promise<Array<{ html_attributions: string[] }>>((resolve) =>
        service.textSearch({ query: "x" }, resolve),
      );
    await search();
    const [found] = await search();
    expect(found?.html_attributions[1]).toBe(
      '<a href="https://api.example.org/legal-notice.html" target="_blank" rel="noopener">Address registers</a>',
    );
    expect(box.querySelectorAll("a")).toHaveLength(2);
    const { places } = await g.places.Place.searchByText({
      textQuery: "x",
      fields: ["attributions"],
    });
    expect(places[0].attributions[1].provider).toBe("Address registers");
  });
});

describe("a site's country", () => {
  const paris = (countrycode: string, osm_id: number, type = "city") => ({
    geometry: { coordinates: [osm_id, 48] },
    properties: { osm_type: "R", osm_id, type, name: "Paris", countrycode },
  });
  it("goes first among places of the same name, and only there", async () => {
    const first = async (region: string) =>
      (await new g.Geocoder().geocode({ address: "Paris", region })).results[0].place_id;
    reply = () =>
      Response.json({ features: [paris("FR", 1), paris("DE", 2, "house"), paris("DK", 3)] });
    expect(await first("dk")).toContain("osm:R3");
    expect(await first("de")).toContain("osm:R1");
  });
});

describe("a circle", () => {
  it("keeps out what is in its corners", async () => {
    const at = (lat: number, lng: number, osm_id: number) => ({
      geometry: { coordinates: [lng, lat] },
      properties: { ...cafe.properties, osm_id },
    });
    reply = () => Response.json({ features: [at(0.08, 0.08, 1), at(0.08, 0, 2)] });
    const { places } = await g.places.Place.searchByText({
      textQuery: "x",
      fields: [],
      locationRestriction: { center: { lat: 0, lng: 0 }, radius: 10_000 },
    });
    expect(places.map((p: { id: string }) => p.id.split("@")[0])).toEqual(["osm:N2"]);
    expect(asked[0]?.searchParams.get("bbox")).toBeTruthy();
  });
});

describe("what anybody can write on the map", () => {
  it("can't become a script on a site's page", async () => {
    const properties = {
      ...cafe.properties,
      name: `<img src=x onerror="alert(1)"> O'Hara &#39; &quot) H&M`,
      city: "<script>",
      extra: { website: "javascript:alert(1)" },
    };
    reply = () => Response.json({ features: [{ ...cafe, properties }] });
    const place = await new Promise<Record<string, string>>((resolve) =>
      new g.places.PlacesService(null).textSearch({ query: "x" }, (found: never[]) =>
        resolve(found[0] as never),
      ),
    );
    expect(place.name).toBe("‹img src=x onerror=”alert(1)”› O’Hara ＆#39; ＆quot) H&M");
    expect(JSON.stringify([place.formatted_address, place.vicinity])).not.toMatch(/[<>']/);
    expect(place).not.toHaveProperty("website");
  });
});

describe("a text field with suggestions", () => {
  it("says once what was chosen, and Enter after that only sends the form", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    try {
      const chosen = vi.fn();
      const input = document.createElement("input");
      document.body.append(input);
      const complete = new g.places.Autocomplete(input);
      complete.addListener("place_changed", chosen);
      input.focus();
      input.value = "caf";
      input.dispatchEvent(new Event("input"));
      await vi.runAllTimersAsync();
      document.querySelector<HTMLElement>(".pac-item")?.click();
      const enter = () => input.dispatchEvent(new KeyboardEvent("keydown", { key: "Enter" }));
      enter();
      expect(chosen).toHaveBeenCalledTimes(1);
      expect(complete.getPlace().name).toBe("Café Eins");
      input.value = "elsewhere";
      enter();
      expect(complete.getPlace()).toEqual({ name: "elsewhere" });
      // the next page of the site: the list goes with its field
      input.remove();
      const next = document.createElement("input");
      document.body.append(next);
      new g.places.Autocomplete(next);
      expect(document.querySelectorAll(".pac-container")).toHaveLength(1);
    } finally {
      vi.useRealTimers();
    }
  });
});

describe("routes", () => {
  const leg = (from: number, to: number) => ({
    shape: g.geometry.encoding.encodePath([]) as string,
    summary: { length: to - from, time: 60 },
    maneuvers: [],
  });
  it("end at the destination when they pass a point, and are fitted", async () => {
    reply = () => Response.json({ trip: { legs: [leg(0, 3)] } });
    const result = await new g.DirectionsService().route({
      origin: { lat: 1, lng: 1 },
      destination: { lat: 3, lng: 3 },
      waypoints: [{ location: { lat: 2, lng: 2 }, stopover: false }],
      travelMode: "DRIVING",
    });
    expect(result.routes[0].legs[0].end_address).toBe("3,3");
    const div = document.createElement("div");
    document.body.append(div);
    const map = new g.Map(div, { center: { lat: 52, lng: 13 }, zoom: 5 });
    const fit = vi.spyOn(map, "fitBounds");
    const renderer = new g.DirectionsRenderer({ suppressMarkers: true });
    renderer.setMap(map);
    renderer.setDirections(result);
    await vi.waitFor(() => expect(fit).toHaveBeenCalledTimes(1));
  });
});

describe("the places classes since 2025", () => {
  it("suggest, and tell the asked fields of the place without a second question", async () => {
    const { suggestions } = await g.places.AutocompleteSuggestion.fetchAutocompleteSuggestions({
      input: "caf",
      includedRegionCodes: ["de"],
      origin: { lat: 52.52, lng: 13.41 },
    });
    const { placePrediction } = suggestions[0];
    expect(String(placePrediction.text)).toContain("Café Eins");
    expect(placePrediction.mainText.matches[0]).toMatchObject({ startOffset: 0, endOffset: 3 });
    expect(placePrediction.distanceMeters).toBeGreaterThan(600);
    const { place } = await placePrediction
      .toPlace()
      .fetchFields({ fields: ["displayName", "location", "rating"] });
    expect(place.displayName).toBe("Café Eins");
    expect(place.location.lat()).toBe(52.52);
    expect(place.rating).toBeNull();
    expect(place.websiteURI).toBeUndefined();
    expect(asked).toHaveLength(1);
  });
  it("search by text and around a point", async () => {
    const { places } = await g.places.Place.searchByText({
      textQuery: "cafe",
      fields: ["websiteURI"],
      locationBias: { lat: 52.5, lng: 13.4 },
    });
    expect(places[0].websiteURI).toBe("https://example.org");
    const near = await g.places.Place.searchNearby({
      fields: ["displayName"],
      includedTypes: ["cafe"],
      locationRestriction: { center: { lat: 52.52, lng: 13.4 }, radius: 500 },
    });
    expect(near.places[0].displayName).toBe("Café Eins");
    expect(asked[1]?.pathname).toBe("/v0/reverse");
    expect(asked[1]?.searchParams.get("osm_tag")).toBe("amenity:cafe");
  });
  it("fail with a code", async () => {
    reply = () => Response.json({}, { status: 429 });
    await expect(g.places.Place.searchByText({ textQuery: "x", fields: [] })).rejects.toMatchObject(
      { code: "OVER_QUERY_LIMIT" },
    );
    await expect(
      new g.places.Place({ id: "ChIJ-from-elsewhere" }).fetchFields({ fields: ["location"] }),
    ).rejects.toMatchObject({ code: "NOT_FOUND" });
  });
  it("have a text field as an element of the page", async () => {
    vi.useFakeTimers({ toFake: ["setTimeout", "clearTimeout"] });
    const element = new g.places.PlaceAutocompleteElement({ includedRegionCodes: ["de"] });
    document.body.append(element);
    const field = element.shadowRoot.querySelector("input");
    const select = vi.fn();
    const first = vi.fn();
    element.addEventListener("gmp-select", select);
    element.addEventListener("gmp-placeselect", first);
    field.focus();
    field.value = "caf";
    field.dispatchEvent(new Event("input"));
    await vi.runAllTimersAsync();
    vi.useRealTimers();
    const items = document.querySelectorAll<HTMLElement>(".pac-item");
    expect(items).toHaveLength(1);
    items[0]?.click();
    expect(element.value).toContain("Café Eins");
    expect(select.mock.calls[0]?.[0].placePrediction.placeId).toBe("osm:N7@52.52000,13.40000");
    expect(first.mock.calls[0]?.[0].place.id).toBe("osm:N7@52.52000,13.40000");
  });
});
