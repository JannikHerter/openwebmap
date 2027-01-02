import { describe, expect, it } from "vitest";
import { MAX_QR_LENGTH } from "../lib/transfer.ts";
import { MAX_SAVED, type SavedPlace } from "./saved.ts";
import {
  decodeList,
  encodeList,
  linkOfJson,
  readSharedList,
  shareablePlaces,
  withSavedCopy,
} from "./sharedList.ts";

const dom: SavedPlace = {
  id: "w4532022",
  name: "Kölner Dom",
  lngLat: [6.9581201, 50.9412784],
  osm: { type: "way", id: 4532022 },
  category: "amenity=place_of_worship",
  address: "Domkloster 4, 50667 Köln",
  list: "Köln",
  note: "Climb the tower\nbefore 10",
};
const pin: SavedPlace = { id: "pin:6.9,50.9", name: "Meeting point <3", lngLat: [6.9, 50.9] };
const home: SavedPlace = { id: "n7", name: "Home", lngLat: [6.95, 50.93], label: "home" };

const linkValue = (link: string) => link.split("#list=")[1] ?? "";

describe("shared lists", () => {
  it("round-trip through the link", async () => {
    const link = await linkOfJson(
      encodeList({
        name: "Köln",
        places: shareablePlaces([dom, { ...pin, approximate: true }], true),
      }),
      "https://owm.test",
    );
    expect(link.startsWith("https://owm.test/#list=")).toBe(true);
    const back = await readSharedList(linkValue(link));
    expect(back?.name).toBe("Köln");
    expect(back?.places).toEqual([
      {
        id: "W4532022",
        name: "Kölner Dom",
        lngLat: [6.95812, 50.94128],
        osm: { type: "way", id: 4532022 },
        category: "amenity=place_of_worship",
        address: "Domkloster 4, 50667 Köln",
        note: "Climb the tower\nbefore 10",
      },
      {
        id: "pin:6.900000,50.900000",
        name: "Meeting point <3",
        lngLat: [6.9, 50.9],
        approximate: true,
      },
    ]);
  });

  it("keep places from Overture Maps apart, with their source and id", () => {
    // two practices of one house: the same coordinates
    const practice = (id: string, name: string): SavedPlace => ({
      id: `overture:${id}`,
      name,
      lngLat: [7.0612, 50.8853],
      tags: { "overture:source": "Foursquare", "overture:id": id },
    });
    const json = encodeList({
      name: "Ärzte",
      places: [practice("a1", "Zahnarzt"), practice("b2", "Hausarzt")],
    });
    expect(decodeList(json)?.places).toEqual([
      practice("a1", "Zahnarzt"),
      practice("b2", "Hausarzt"),
    ]);
    // a source whose licence the build didn't check: a pin
    const made = JSON.stringify({
      v: 1,
      n: "x",
      p: [["X", 7, 50, "", "", "", "", "constructor/1"]],
    });
    expect(decodeList(made)?.places[0]).toEqual({
      id: "pin:7.000000,50.000000",
      name: "X",
      lngLat: [7, 50],
    });
    // home stays out, also saved again as the place there
    const atHome = { ...practice("c3", "Praxis im Haus"), lngLat: home.lngLat };
    expect(shareablePlaces([atHome], false, [home, atHome])).toEqual([]);
  });

  it("never share home or work, also not a copy of them saved under another id", () => {
    const homeAgain: SavedPlace = { ...home, id: "N7", label: undefined, list: "Köln" };
    expect(
      shareablePlaces([dom, homeAgain], false, [home, dom, homeAgain]).map((p) => p.name),
    ).toEqual(["Kölner Dom"]);
  });

  it("never share home or work, and notes only when asked", () => {
    expect(shareablePlaces([dom, home, pin], false)).toEqual([
      {
        id: dom.id,
        name: dom.name,
        lngLat: dom.lngLat,
        osm: dom.osm,
        category: dom.category,
        address: dom.address,
      },
      pin,
    ]);
    expect(shareablePlaces([dom], true)[0]?.note).toBe(dom.note);
  });

  it("stay short enough for a QR code with 50 places", async () => {
    const places = Array.from({ length: 50 }, (_, i) => ({
      id: `n${1_000_000_000 + i * 7919}`,
      name: `Brauhaus number ${i}`,
      lngLat: [6.9 + ((i * 37) % 100) / 1000, 50.9 + ((i * 53) % 60) / 1000] as [number, number],
      osm: { type: "node" as const, id: 1_000_000_000 + i * 7919 },
      category: "amenity=restaurant",
      address: `Venloer Straße ${i + 3}, 50672 Köln`,
    }));
    const link = await linkOfJson(encodeList({ name: "Brauhäuser", places }), "https://owm.test");
    expect(link.length).toBeLessThan(MAX_QR_LENGTH);
  });

  it("leave out empty fields at the end of a place", () => {
    expect(encodeList({ name: "x", places: [pin] })).toBe(
      '{"v":1,"n":"x","p":[["Meeting point <3",6.9,50.9]]}',
    );
  });

  it("reject broken, cut-off and crafted links", async () => {
    const link = await linkOfJson(
      encodeList({ name: "Köln", places: [dom, pin] }),
      "https://owm.test",
    );
    expect(await readSharedList(linkValue(link).slice(0, -6))).toBeUndefined();
    expect(await readSharedList("not base64!")).toBeUndefined();
    expect(await readSharedList("AAAAAAAAAAAAAAAA")).toBeUndefined();
    expect(decodeList('{"v":2,"n":"x","p":[["a",1,2]]}')).toBeUndefined();
    expect(decodeList('{"v":1,"n":"x","p":[]}')).toBeUndefined();
    expect(decodeList("[1,2]")).toBeUndefined();
  });

  it("read coordinates as the link's own 5 decimals, so ids and place keys agree", () => {
    const list = decodeList(
      '{"v":1,"n":"x","p":[["a",6.0000049,50],["b",6.0000051,50],["c",6.0000001,50]]}',
    );
    expect(list?.places.map((p) => p.id)).toEqual([
      "pin:6.000000,50.000000",
      "pin:6.000010,50.000000",
    ]);
  });

  it("take only valid places from a list made elsewhere", () => {
    const list = decodeList(
      JSON.stringify({
        v: 1,
        n: `  ${"a".repeat(100)}  `,
        p: [
          ["far away", 200, 10],
          ["no coordinates"],
          "not a row",
          ["", 7, 51, "x123", "<b>", "  Some   street  "],
          ["same", 7, 51],
          ["Dom", 6.958, 50.941, "w4532022", "amenity=place_of_worship"],
        ],
      }),
    );
    expect(list?.name).toHaveLength(60);
    expect(list?.places).toEqual([
      {
        id: "pin:7.000000,51.000000",
        name: "51.00000, 7.00000",
        lngLat: [7, 51],
        address: "Some street",
      },
      {
        id: "W4532022",
        name: "Dom",
        lngLat: [6.958, 50.941],
        osm: { type: "way", id: 4532022 },
        category: "amenity=place_of_worship",
      },
    ]);
  });

  it("save a copy into the user's list of that name, keeping places already saved", () => {
    const saved: SavedPlace[] = [{ ...dom, list: "Mine", note: "my note" }];
    const shared = { name: "Köln", places: [{ ...dom, note: "their note" }, pin] };
    const { saved: next, added, skipped } = withSavedCopy(saved, shared, "Shared list");
    expect(added).toBe(1);
    expect(skipped).toBe(0);
    // (saved already: only on that list too)
    expect(next).toEqual([
      { ...pin, list: "Köln" },
      { ...saved[0], moreLists: ["Köln"] },
    ]);
    expect(withSavedCopy([], { name: "", places: [pin] }, "Shared list").saved[0]?.list).toBe(
      "Shared list",
    );
  });

  it("know the places already saved, whatever form their ids have", async () => {
    // saved from search ("W…") and from a link ("w…"), a pin to 6 decimals
    const mine: SavedPlace[] = [
      { ...dom, id: "W4532022" },
      { ...dom, id: "n42", lngLat: [7, 51], osm: { type: "node", id: 42 } },
      { ...pin, id: "pin:6.900001,50.900002", lngLat: [6.900001, 50.900002] },
    ];
    const link = await linkOfJson(
      encodeList({ name: "Köln", places: shareablePlaces(mine, false) }),
      "https://owm.test",
    );
    const back = await readSharedList(linkValue(link));
    if (!back) throw new Error("no list");
    expect(withSavedCopy(mine, back, "x").added).toBe(0);
  });

  it("never drop the user's own places to make room for a copy", () => {
    const full = Array.from({ length: MAX_SAVED - 1 }, (_, i) => ({
      id: `n${i}`,
      name: `${i}`,
      lngLat: [7, 51] as [number, number],
    }));
    const { saved, added, skipped } = withSavedCopy(full, { name: "x", places: [dom, pin] }, "y");
    expect(saved).toHaveLength(MAX_SAVED);
    expect(added).toBe(1);
    expect(skipped).toBe(1);
  });
});
