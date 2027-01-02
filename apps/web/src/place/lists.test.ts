import { describe, expect, it } from "vitest";
import { parsePlaces } from "../importer/geojson.ts";
import { mergePlaces, toGeoJSON } from "../lib/exchange.ts";
import type { Place } from "../search/photon.ts";
import {
  groupByList,
  listFinder,
  listNamed,
  listsOf,
  splitEmoji,
  withOnList,
  withoutList,
  withoutPlace,
  withRenamedList,
  withUndone,
} from "./lists.ts";
import { MAX_SAVED, type SavedPlace, withResolved } from "./saved.ts";
import { decodeList, encodeList, shareablePlaces, withSavedCopy } from "./sharedList.ts";

const place = (id: string, more: Partial<SavedPlace> = {}): SavedPlace => ({
  id,
  name: id,
  lngLat: [6 + id.charCodeAt(0) / 1000, 50],
  ...more,
});
const a = place("a", { list: "🏖️ Holiday", moreLists: ["Food"] });
const b = place("b", { list: "Food" });
const c = place("c");
const saved = [a, b, c];
const byId = (places: SavedPlace[]) => places.map((p) => [p.id, ...listsOf(p)].join(" "));

describe("a list's name", () => {
  it("starts with its emoji, whatever sort of emoji", () => {
    for (const emoji of ["🏖️", "❤️", "⭐", "👨‍👩‍👧", "👍🏽", "🇩🇪", "🏴󠁧󠁢󠁳󠁣󠁴󠁿", "1️⃣", "↗️"])
      expect(splitEmoji(`${emoji} My list`)).toEqual({ emoji, text: "My list" });
    for (const name of ["Holiday", "2027", "→ Köln", "#1", "Ärzte 🏥"])
      expect(splitEmoji(name)).toEqual({ text: name });
    expect(splitEmoji("🍕")).toEqual({ emoji: "🍕", text: "" });
  });

  it("matches dotted İ with i but keeps dotless ı and other accents distinct", () => {
    expect(listNamed(["istanbul"], "İSTANBUL")).toBe("istanbul");
    expect(listNamed(["kir"], "kır")).toBe("kır");
    expect(listNamed(["Köln"], "Koln")).toBe("Koln");
  });

  it("is found by its words, unless the emoji says it is another one", () => {
    const names = ["🏖️ Holiday", "Food"];
    expect(listNamed(names, " holiday ")).toBe("🏖️ Holiday");
    expect(listNamed(names, "🍕 food")).toBe("Food");
    expect(listNamed(names, "🎿 Holiday")).toBe("🎿 Holiday");
    expect(listNamed(names, "Holidays  2027")).toBe("Holidays 2027");
    expect(listNamed(["🍕"], "🍕")).toBe("🍕");
    expect(listNamed(["🍕"], "🍷")).toBe("🍷");
    expect(listNamed(names, "  ")).toBeUndefined();
    const find = listFinder(names);
    expect(["Trip", "🎿 trip", "holiday", "🍷 Trip"].map(find)).toEqual([
      "Trip",
      "Trip",
      "🏖️ Holiday",
      "Trip",
    ]);
  });
});

describe("a place on several lists", () => {
  it("is in the group of each, and one on none in the first", () => {
    expect(groupByList(saved)).toEqual([
      { places: [c] },
      { list: "🏖️ Holiday", places: [a] },
      { list: "Food", places: [a, b] },
    ]);
  });

  it("goes on a list and off it, whichever was first", () => {
    let next = withOnList(saved, "c", "Food", true);
    next = withOnList(next, "c", "Köln", true);
    expect(next[2]).toEqual({ ...c, list: "Food", moreLists: ["Köln"] });
    next = withOnList(next, "c", "Food", false);
    expect(next[2]).toEqual({ ...c, list: "Köln" });
    expect(withOnList(next, "c", "Köln", false)).toEqual(saved);
  });

  it("is read when an older version, which knows only `list`, changed it", () => {
    expect(listsOf({ ...a, list: "Food" })).toEqual(["Food"]);
    const { list: _list, ...off } = a;
    expect(listsOf(off)).toEqual(["Food"]);
  });
});

describe("renaming and deleting a list", () => {
  it("renames it in every place, also only its emoji", () => {
    expect(withRenamedList(saved, "Food", "🍽️ Food")).toEqual({
      name: "🍽️ Food",
      saved: [{ ...a, moreLists: ["🍽️ Food"] }, { ...b, list: "🍽️ Food" }, c],
    });
    expect(withRenamedList(saved, "Food", " ").saved).toBe(saved);
  });

  it("makes one list of two when it gets the other's name", () => {
    const { name, saved: next } = withRenamedList(saved, "Food", "holiday");
    expect(name).toBe("🏖️ Holiday");
    expect(byId(next)).toEqual(["a 🏖️ Holiday", "b 🏖️ Holiday", "c"]);
    expect(withUndone(next, saved, next)).toEqual(saved);
  });

  it("respects later additions and removals when undoing a merge", () => {
    const merged = withRenamedList(saved, "Food", "holiday").saved;
    const added = withOnList(withOnList(merged, "a", "Köln", true), "b", "Köln", true);
    expect(byId(withUndone(added, saved, merged))).toEqual([
      "a 🏖️ Holiday Food Köln",
      "b Food Köln",
      "c",
    ]);
    const off = withOnList(added, "a", "🏖️ Holiday", false);
    expect(byId(withUndone(off, saved, merged))).toEqual(["a Köln Food", "b Food Köln", "c"]);
  });

  it("deletes it with or without the places that are nowhere else", () => {
    const home = place("h", { list: "Food", label: "home" });
    const mum = place("m", { list: "Food", ownLabel: "Mum" });
    const all = [...saved, home, mum];
    expect(byId(withoutList(all, "Food", false))).toEqual(["a 🏖️ Holiday", "b", "c", "h", "m"]);
    expect(byId(withoutList(all, "Food", true))).toEqual(["a 🏖️ Holiday", "c", "h", "m"]);
  });

  it("takes one place off a list, and forgets it when it was on no other", () => {
    expect(byId(withoutPlace(saved, "a", "Food"))).toEqual(["a 🏖️ Holiday", "b Food", "c"]);
    expect(byId(withoutPlace(saved, "b", "Food"))).toEqual(["a 🏖️ Holiday Food", "c"]);
    expect(byId(withoutPlace(saved, "c"))).toEqual(["a 🏖️ Holiday Food", "b Food"]);
  });

  it("takes it back, and only that", () => {
    const withHome = [a, { ...b, label: "home" as const }, c];
    const after = withHome.filter((p) => p !== withHome[1]);
    // since then: a new place, a note, and another home
    const d = place("d", { label: "home" });
    const noted = { ...a, note: "since" };
    expect(withUndone([d, noted, c], withHome, after)).toEqual([d, b, noted, c]);
    // the place itself was saved again meanwhile: what it has now stays, the rest comes back
    const old = { ...b, moreLists: ["Köln"], note: "old", ownLabel: "Mum" };
    const plain = place("b");
    expect(withUndone([plain, a, c], [a, old, c], [a, c])).toEqual([old, a, c]);
    const again = { ...plain, list: "New", label: "work" as const, note: "new" };
    expect(withUndone([again, a, c], [a, old, c], [a, c])).toEqual([again, a, c]);
  });
});

describe("lists on their way to other devices", () => {
  it("travel in a file, whose first list older versions read as the only one", () => {
    const file = toGeoJSON([a, place("m", { ownLabel: "👵 Granny" })]);
    const { features } = JSON.parse(file);
    expect(features[0].properties).toMatchObject({ list: "🏖️ Holiday", moreLists: ["Food"] });
    const [first, second] = parsePlaces(file);
    expect(first).toMatchObject({ list: "🏖️ Holiday", moreLists: ["Food"] });
    expect(second).toMatchObject({ ownLabel: "👵 Granny" });
  });

  it("are read from files made before, and from broken ones", () => {
    const read = (properties: object) =>
      parsePlaces(
        JSON.stringify({
          type: "Feature",
          geometry: { type: "Point", coordinates: [6, 50] },
          properties: { name: "x", ...properties },
        }),
      )[0];
    expect(read({ list: "Trip  2027", note: "n", label: "home" })).toMatchObject({
      list: "Trip 2027",
      note: "n",
      label: "home",
    });
    const odd = read({ list: 5, moreLists: ["Food", 7, "", "Food"], ownLabel: ["x"] });
    expect(odd && listsOf(odd)).toEqual(["Food"]);
    expect(odd).not.toHaveProperty("moreLists");
    expect(odd).not.toHaveProperty("ownLabel");
  });

  it("are imported whole: also places that are saved already go on them", () => {
    const imported = [
      place("b", { list: "holiday", note: "theirs" }),
      place("d", { list: "holiday" }),
      place("d", { list: "New", note: "of the second copy", label: "work" }),
      place("e", { list: "new" }),
    ];
    const merged = mergePlaces(saved, imported);
    expect(merged).toMatchObject({ added: 2, updated: 1, skipped: 0 });
    expect(byId(merged.saved)).toEqual([
      "a 🏖️ Holiday Food",
      "b Food 🏖️ Holiday",
      "c",
      "d 🏖️ Holiday New",
      "e New",
    ]);
    expect(merged.saved[1]?.note).toBeUndefined();
    expect(merged.saved[3]).toMatchObject({ note: "of the second copy", label: "work" });
    // a second time there is nothing to do
    expect(mergePlaces(merged.saved, imported).saved).toBe(merged.saved);
    // a full list takes no new place, but those it has go on the lists
    const full = [...saved, ...Array.from({ length: MAX_SAVED - 3 }, (_, i) => place(`x${i}`))];
    expect(mergePlaces(full, imported)).toMatchObject({ added: 0, updated: 1, skipped: 2 });
  });

  it("are shared without the user's own words for a place or its other lists", () => {
    const mum = place("m", { list: "Food", moreLists: ["Family"], ownLabel: "Mum", note: "n" });
    const [shared] = shareablePlaces([mum], false);
    expect(shared).toEqual({ id: "m", name: "m", lngLat: mum.lngLat });
    expect(encodeList({ name: "🍽️ Food", places: shareablePlaces([mum], true) })).not.toMatch(
      /Mum|Family/,
    );
  });

  it("are copied whole from a link, onto the list of that name", () => {
    const link = '{"v":1,"n":"food","p":[["c",6.099,50],["New",6.5,50.5]]}';
    const list = decodeList(link);
    if (!list) throw new Error("not read");
    const copy = withSavedCopy(saved, list, "Shared list");
    expect(copy).toMatchObject({ added: 1, skipped: 0, name: "Food" });
    expect(copy.saved.map((p) => [p.name, ...listsOf(p)])).toEqual([
      ["New", "Food"],
      ["a", "🏖️ Holiday", "Food"],
      ["b", "Food"],
      ["c", "Food"],
    ]);
    expect(withSavedCopy(copy.saved, list, "Shared list").saved).toBe(copy.saved);
  });
});

it("a place saved as a label of the map keeps its lists when the search names it", () => {
  const found: Place = { id: "N1", name: "Café", lngLat: [6, 50] };
  const tapped = place("poi:Café", { list: "Food", moreLists: ["Köln"], ownLabel: "Ours" });
  expect(withResolved([tapped], tapped.id, found)).toEqual([
    { ...found, list: "Food", moreLists: ["Köln"], ownLabel: "Ours" },
  ]);
  // saved under both: one place on the lists of both, with one label
  const own: SavedPlace = { ...found, list: "Köln", label: "work" };
  expect(withResolved([tapped, own], tapped.id, found)).toEqual([{ ...own, moreLists: ["Food"] }]);
});
