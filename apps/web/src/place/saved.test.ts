import { describe, expect, it } from "vitest";
import { parsePlaces } from "../importer/geojson.ts";
import { mergePlaces, toGeoJSON } from "../lib/exchange.ts";
import type { Place } from "../search/photon.ts";
import { withUndone } from "./lists.ts";
import {
  MAX_SAVED,
  namesOnePlace,
  resolveTapped,
  type SavedPlace,
  sameName,
  savedTapped,
  withLabel,
  withNote,
  withOwnLabel,
  withResolved,
  withSaved,
} from "./saved.ts";

const dom: Place = { id: "w1", name: "Kölner Dom", lngLat: [6.958, 50.941] };
const office: Place = { id: "n2", name: "Office", lngLat: [6.9, 50.9] };

describe("a saved OSM place", () => {
  const link: SavedPlace = { ...dom, osm: { type: "way", id: 1 }, note: "Meet here" };
  const search = { ...link, id: "W1", note: "Other note" };
  const pin = { ...dom, id: "pin:6.958,50.941" };

  it("keeps its stored id on save and when a pin resolves to it", () => {
    const saved = [link];
    expect(withSaved(saved, search)).toBe(saved);
    expect(withResolved([link, { ...pin, list: "Trip" }], pin.id, search)).toEqual([
      { ...link, list: "Trip" },
    ]);
    expect(withResolved(saved, link.id, search)).toBe(saved);
  });

  it("keeps old duplicates separately editable", () => {
    expect(withOwnLabel([link, search], search, "Tower")).toEqual([
      link,
      { ...search, ownLabel: "Tower" },
    ]);
    expect(withUndone([link], [link, search], [link])).toEqual([link, search]);
  });

  it("stays distinct from a pin or a node with the same number at the same spot", () => {
    const node: Place = { ...dom, id: "N1", osm: { type: "node", id: 1 } };
    expect(withSaved([link], node)).toEqual([node, link]);
    expect(withSaved([link], pin)).toEqual([pin, link]);
    const kiosk = { ...pin, id: "poi:Kiosk", name: "Kiosk" };
    expect(withSaved([pin], kiosk)).toEqual([kiosk, pin]);
  });
});

describe("withLabel", () => {
  it("saves the place, keeps one home and takes the label back on a second tap", () => {
    let saved = withLabel([], dom, "home") ?? [];
    expect(saved).toEqual([{ ...dom, label: "home" }]);
    saved = withLabel(saved, office, "home") ?? [];
    expect(saved.find((p) => p.id === "w1")?.label).toBeUndefined();
    expect(saved.find((p) => p.id === "n2")?.label).toBe("home");
    saved = withLabel(saved, office, "home") ?? [];
    expect(saved.some((p) => p.label)).toBe(false);
    expect(saved).toHaveLength(2);
  });
});

describe("withNote and withOwnLabel", () => {
  it("trims a note, and empty text removes it", () => {
    const saved = withNote([dom, office], "w1", "  Tower closes at 5  ");
    expect(saved).toEqual([{ ...dom, note: "Tower closes at 5" }, office]);
    expect(withNote(saved, "w1", " ")).toEqual([dom, office]);
    expect(withNote(saved, "w1", "Tower closes at 5")).toBe(saved);
  });

  it("gives a place one label: home, work or the user's own", () => {
    let saved = withOwnLabel([], office, " 🏋️  Gym ") ?? [];
    expect(saved).toEqual([{ ...office, ownLabel: "🏋️ Gym" }]);
    saved = withLabel(saved, office, "work") ?? [];
    expect(saved).toEqual([{ ...office, label: "work" }]);
    saved = withOwnLabel(saved, office, "Gym") ?? [];
    expect(saved).toEqual([{ ...office, ownLabel: "Gym" }]);
    expect(withOwnLabel(saved, office, "")).toEqual([office]);
    // nothing typed for a place that isn't saved: not saved for it
    expect(withOwnLabel([], office, " ")).toEqual([]);
  });
});

describe("export and import", () => {
  it("keeps notes, lists and labels, and never a second home", () => {
    const mine: SavedPlace[] = [{ ...dom, note: "Tower", list: "Trip", label: "home" }];
    const back = parsePlaces(toGeoJSON(mine));
    expect(back[0]).toMatchObject({ note: "Tower", list: "Trip", label: "home" });
    const merged = mergePlaces([{ ...office, label: "home" }], back).saved;
    expect(merged.filter((p) => p.label === "home")).toHaveLength(1);
    expect(merged[1]?.label).toBeUndefined();
  });
});

describe("a full list", () => {
  const places = (prefix: string, n: number): SavedPlace[] =>
    Array.from({ length: n }, (_, i) => ({
      id: `${prefix}${i}`,
      name: `${prefix}${i}`,
      lngLat: [6, 50],
    }));

  it("takes no new place, and never drops one for it", () => {
    const room = places("own", MAX_SAVED - 1);
    const full = withSaved(room, dom);
    expect(full).toEqual([dom, ...room]);
    expect(withSaved(full ?? [], office)).toBeUndefined();
    expect(withLabel(full ?? [], office, "home")).toBeUndefined();
    // a place on it can still become home
    expect(withLabel(full ?? [], dom, "home")).toEqual([{ ...dom, label: "home" }, ...room]);
  });

  it("imports only what fits", () => {
    const own = places("own", MAX_SAVED - 10);
    const { saved, added, skipped } = mergePlaces(own, [
      ...places("imp", 200),
      own[0] as SavedPlace,
    ]);
    expect(saved).toEqual([...own, ...places("imp", 10)]);
    expect([added, skipped]).toEqual([10, 190]);
  });
});

describe("a label tapped on the map", () => {
  const tapped = (name: string, kind?: string): Place => ({
    id: `poi:${name}`,
    name,
    lngLat: [6.9405, 50.9366],
    ...(kind ? { category: `amenity=${kind}` } : {}),
  });
  const stop: Place = {
    id: "n1",
    name: "Rudolfplatz",
    lngLat: [6.9406, 50.93655],
    category: "railway=tram_stop",
  };
  const square: Place = {
    id: "w2",
    name: "Rudolfplatz",
    lngLat: [6.9404, 50.9367],
    category: "place=square",
  };
  const cafe: Place = {
    id: "n3",
    name: "Café Reichard",
    lngLat: [6.9407, 50.9366],
    category: "amenity=cafe",
  };
  const far: Place = {
    id: "n4",
    name: "Rudolfplatz",
    lngLat: [6.96, 50.95],
    category: "railway=tram_stop",
  };

  it("is the place of the index that names it, close by and of its sort", () => {
    expect(sameName("Kölner Dom", "kölner  dom")).toBe(true);
    expect(namesOnePlace("Tram Rudolfplatz", "Rudolfplatz")).toBe(true);
    expect(namesOnePlace("Café Reichard", "Dom/Hbf")).toBe(false);
    expect(namesOnePlace("Lidl", "Li")).toBe(false);
    expect(resolveTapped("Tram Rudolfplatz", tapped("Tram Rudolfplatz"), [cafe, stop])).toBe(stop);
    // a station: not the square of its name, ranked first
    expect(resolveTapped("Rudolfplatz", tapped("Rudolfplatz", "tram_stop"), [square, stop])).toBe(
      stop,
    );
    // a café whose name holds the stop's: not the stop
    expect(
      resolveTapped("Café am Rudolfplatz", tapped("Café am Rudolfplatz", "cafe"), [stop]),
    ).toBeUndefined();
    // too far, or nothing that names it: none
    expect(resolveTapped("Rudolfplatz", tapped("Rudolfplatz"), [far])).toBeUndefined();
    expect(resolveTapped("Kölner Dom", tapped("Kölner Dom"), [cafe])).toBeUndefined();
    // the same name is the place, whatever sort each side gives it (a castle that is a museum)
    const castle: Place = {
      id: "w7",
      name: "Burg Satzvey",
      lngLat: [6.9406, 50.9366],
      category: "historic=castle",
    };
    expect(resolveTapped("Burg Satzvey", tapped("Burg Satzvey", "museum"), [castle])).toBe(castle);
    // two branches of one name, the other one saved 100 m away: not that one
    const branch: Place = {
      id: "n10",
      name: "Café Reichard",
      lngLat: [6.9405 + 100 / 70_000, 50.9366],
    };
    expect(savedTapped("Café Reichard", tapped("Café Reichard", "cafe"), [branch])).toBeUndefined();
    // … nor is it the index's answer of only that branch (the card, and a bookmark, stay)
    expect(
      resolveTapped("Café Reichard", tapped("Café Reichard", "cafe"), [branch]),
    ).toBeUndefined();
    const near: Place = { id: "n11", name: "Café Reichard", lngLat: [6.9405, 50.93662] };
    expect(savedTapped("Café Reichard", tapped("Café Reichard", "cafe"), [near])).toBe(near);
    // the index lists a branch 100 m away before the one at the tap: the nearer one
    const atTap: Place = {
      id: "n13",
      name: "Café Reichard",
      lngLat: [6.94052, 50.9366],
      category: "amenity=cafe",
    };
    expect(resolveTapped("Café Reichard", tapped("Café Reichard", "cafe"), [branch, atTap])).toBe(
      atTap,
    );
    // a large place: its saved point 80 m from its label is still it
    const savedPark: Place = {
      id: "w20",
      name: "Volksgarten",
      lngLat: [6.9405 + 80 / 70_000, 50.9366],
      category: "leisure=park",
    };
    expect(savedTapped("Volksgarten", tapped("Volksgarten", "park"), [savedPark])).toBe(savedPark);
    // … and so is the index's answer of it; a café of a name 40 m away is not the tapped one
    expect(resolveTapped("Volksgarten", tapped("Volksgarten", "park"), [savedPark])).toBe(
      savedPark,
    );
    const cafe40: Place = {
      id: "n28",
      name: "Café Reichard",
      lngLat: [6.9405 + 40 / 70_000, 50.9366],
      category: "amenity=cafe",
    };
    expect(
      resolveTapped("Café Reichard", tapped("Café Reichard", "cafe"), [cafe40]),
    ).toBeUndefined();
    // the stop of one direction saved, the other one tapped across the street (18 m)
    const northbound: Place = {
      id: "n25",
      name: "Neumarkt",
      lngLat: [6.9405, 50.9366 + 18 / 110_540],
      category: "highway=bus_stop",
    };
    expect(savedTapped("Neumarkt", tapped("Neumarkt", "bus_stop"), [northbound])).toBeUndefined();
    // … nor the index's answer of only that stop
    expect(resolveTapped("Neumarkt", tapped("Neumarkt", "bus_stop"), [northbound])).toBeUndefined();
    // a bus station (often an area) saved 25 m from its label: still it
    const zob: Place = {
      id: "w26",
      name: "ZOB",
      lngLat: [6.9405, 50.9366 + 25 / 110_540],
      category: "amenity=bus_station",
    };
    expect(savedTapped("ZOB", tapped("ZOB", "bus_station"), [zob])).toBe(zob);
    expect(resolveTapped("ZOB", tapped("ZOB", "bus_station"), [zob])).toBe(zob);
    // … and a ferry terminal saved 50 m from it (offline: no answer of the index)
    const ferry: Place = {
      id: "w27",
      name: "Fähre Mülheim",
      lngLat: [6.9405, 50.9366 + 50 / 110_540],
      category: "amenity=ferry_terminal",
    };
    expect(savedTapped("Fähre Mülheim", tapped("Fähre Mülheim", "ferry_terminal"), [ferry])).toBe(
      ferry,
    );
    const atStop = { ...northbound, lngLat: [6.9405, 50.9366 + 4 / 110_540] as [number, number] };
    expect(savedTapped("Neumarkt", tapped("Neumarkt", "bus_stop"), [atStop])).toBe(atStop);
    // a station and its bus stop of one name, both saved: the one of the tapped sort
    const hbf: Place = {
      id: "n21",
      name: "Köln Hbf",
      lngLat: [6.9406, 50.9366],
      category: "railway=station",
    };
    const hbfBus: Place = {
      id: "n22",
      name: "Köln Hbf",
      lngLat: [6.9404, 50.9366],
      category: "highway=bus_stop",
    };
    expect(savedTapped("Köln Hbf", tapped("Köln Hbf", "bus_stop"), [hbf, hbfBus])).toBe(hbfBus);
    // only one of the two saved: the other tapped is not it
    expect(savedTapped("Köln Hbf", tapped("Köln Hbf", "bus_stop"), [hbf])).toBeUndefined();
    expect(savedTapped("Köln Hbf", tapped("Köln Hbf", "station"), [hbf])).toBe(hbf);
    // the index's answer: a tapped bus stop is not the rail station of its name
    expect(resolveTapped("Köln Hbf", tapped("Köln Hbf", "bus_stop"), [hbf])).toBeUndefined();
    // public_transport=station is any station (a bus station too): not surely rail
    const busStation: Place = { ...hbfBus, id: "n24", category: "public_transport=station" };
    expect(savedTapped("Köln Hbf", tapped("Köln Hbf", "bus_station"), [busStation])).toBe(
      busStation,
    );
    // a bus stop saved with its platform tag (as many are): still the bus stop tapped
    const platform: Place = { ...hbfBus, id: "n23", category: "public_transport=platform" };
    expect(savedTapped("Köln Hbf", tapped("Köln Hbf", "bus_stop"), [platform])).toBe(platform);
    // a park is no café named after it
    const volksgartenCafe: Place = {
      id: "n5",
      name: "Volksgarten Café",
      lngLat: [6.9406, 50.9366],
      category: "amenity=cafe",
    };
    expect(
      resolveTapped("Volksgarten", tapped("Volksgarten", "park"), [volksgartenCafe]),
    ).toBeUndefined();
  });

  it("saved before it was known, its bookmark goes where its card goes", () => {
    const provisional: SavedPlace = {
      ...tapped("Tram Rudolfplatz"),
      label: "work",
      note: "Meet here",
    };
    // not saved yet under the index's place: the entry becomes it, with what was added
    expect(withResolved([provisional], provisional.id, stop)).toEqual([
      { ...stop, label: "work", note: "Meet here" },
    ]);
    // saved already, as home: one entry, still home, and the note joins it
    const home: SavedPlace = { ...stop, label: "home" };
    expect(withResolved([provisional, home], provisional.id, stop)).toEqual([
      { ...stop, label: "home", note: "Meet here" },
    ]);
    // nothing under the provisional id: as it was
    const plain = [home];
    expect(withResolved(plain, provisional.id, stop)).toBe(plain);
  });
});
