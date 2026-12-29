import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { CATEGORIES } from "../../../apps/web/src/ui/categories.ts";
import { PLACE_KINDS } from "../../../packages/shared/src/place-kinds.ts";
import { KOTLIN_DATA, kotlinData, SEARCH_WORDS, searchWords } from "../place-kinds.ts";
import {
  ALSO_NAMES,
  ALSO_TAGGED,
  CATEGORY_KINDS,
  KINDS,
  ONE_PER_TOWN,
  RANKED,
  WORDS,
} from "../place-kinds-list.ts";

const { alsoNames, kinds } = PLACE_KINDS;
const ids = kinds.map((k) => k.id);

describe("the table of the kinds of place", () => {
  // else: node scripts/data/place-kinds.ts (see there)
  it("is the same for the apps and the search, and made from today's list", () => {
    const read = (path: string) =>
      readFileSync(join(import.meta.dirname, "../../..", path), "utf8");
    expect(read(KOTLIN_DATA)).toBe(kotlinData(PLACE_KINDS));
    expect(read(SEARCH_WORDS)).toBe(searchWords(PLACE_KINDS));
    expect(alsoNames).toEqual(ALSO_NAMES);
    expect(ids).toEqual([...Object.keys(CATEGORY_KINDS), ...KINDS.map((k) => k.id)]);
  });

  it("has words, marks and categories only for kinds and categories that exist", () => {
    const named = [WORDS, ALSO_TAGGED].flatMap(Object.keys);
    for (const id of [...named, ...RANKED, ...ONE_PER_TOWN]) expect(ids).toContain(id);
    const categories = CATEGORIES.map((c) => c.id as string);
    for (const { category } of kinds) if (category) expect(categories).toContain(category);
  });

  it("asks the search index for less than its limit of 16 tags", () => {
    for (const { tags = [] } of kinds) expect(tags.length).toBeLessThan(8);
  });

  it("names every kind in the languages the apps are complete in", () => {
    for (const lang of ["en", "de", "nl", "fr", "tr"])
      expect(kinds.filter((k) => !k.names[lang]).map((k) => k.id)).toEqual([]);
    for (const { names } of kinds)
      for (const words of Object.values(names))
        expect(words).toMatch(/^[^|\s\p{Ll}\p{Cf}][^\t"$]*$/u);
  });
});
