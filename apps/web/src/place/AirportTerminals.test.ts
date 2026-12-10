import { describe, expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { airportCode, isAirport, terminalRadiusKm, terminalsOf } from "./AirportTerminals.tsx";

const at = (id: string, name: string, lon: number, lat: number): Place => ({
  id,
  name,
  lngLat: [lon, lat],
});

describe("airport cards", () => {
  const fra: Place = {
    ...at("W1", "Frankfurt Airport", 8.57, 50.04),
    category: "aeroway=aerodrome",
    bbox: [8.52, 50.02, 8.6, 50.06],
  };

  it("knows an airport also mapped on a place's area", () => {
    expect(isAirport(fra)).toBe(true);
    const lux = { ...at("W2", "Aéroport de Luxembourg", 6.21, 49.63), category: "place=locality" };
    expect(isAirport({ ...lux, tags: { aeroway: "aerodrome", iata: "LUX" } })).toBe(true);
    expect(isAirport(lux)).toBe(false);
  });

  it("names the IATA code, else the ICAO code", () => {
    expect(airportCode({ iata: "FRA", icao: "EDDF" })).toBe("FRA");
    expect(airportCode({ icao: "EDKB" })).toBe("EDKB");
    expect(airportCode({ iata: " ", wikidata: "Q1" })).toBeUndefined();
  });

  it("looks for terminals over the whole airport", () => {
    // centre to the farthest corner about 4.2 km; without an area 4 km
    expect(terminalRadiusKm(fra)).toBeGreaterThan(4);
    expect(terminalRadiusKm(fra)).toBeLessThan(4.5);
    expect(terminalRadiusKm({ ...fra, bbox: undefined })).toBe(4);
  });

  it("keeps the terminals inside the airport, once each, numbered ones first", () => {
    const found = [
      at("N7", "Flugsteig A", 8.57, 50.047),
      at("N1", "Terminal 2", 8.59, 50.05),
      at("N2", "Terminal 10", 8.58, 50.05),
      at("N8", "Terminal 1 Flugsteig B", 8.573, 50.049),
      at("N3", "Terminal 1", 8.56, 50.05),
      at("N4", "Terminal 1", 8.561, 50.051),
      at("N5", "Aeroclub Egelsbach", 8.64, 49.96),
      at("N6", "", 8.57, 50.04),
    ];
    expect(terminalsOf(fra, found).map((p) => p.id)).toEqual(["N3", "N1", "N2", "N7", "N8"]);
  });
});
