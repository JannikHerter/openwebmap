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
    expect(asked[1]?.pathname).toBe("/v1/reverse");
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
    expect(select.mock.calls[0]?.[0].placePrediction.placeId).toBe("osm:N7");
    expect(first.mock.calls[0]?.[0].place.id).toBe("osm:N7");
  });
});
