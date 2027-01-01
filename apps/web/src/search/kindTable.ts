import type { KindTable } from "@openwebmap/shared/place-kinds";
import type { KindId, ListedId } from "../state.tsx";
import { normalize } from "./intent.ts";
import type { PlaceKind, PlaceKinds } from "./placeKinds.ts";

// The table and what makes it ready for the search: loaded with the first search (placeKinds.ts),
// so that none of it is in the app's first load.
export { PLACE_KINDS } from "@openwebmap/shared/place-kinds";

/** Shorter words count in the app's own language only: "bed", "sko", "eis". */
const MIN_LETTERS = 4;

/** The table as the search needs it, with the words and names of the app's language first. */
export function placeKinds(table: KindTable, lang: string): PlaceKinds {
  const alsoNames = new Set(table.alsoNames.map(normalize));
  const phrases = new Map<string, ListedId>();
  let own = phrases;
  const languages = [lang, ...Object.keys(table.kinds[0]?.names ?? {}).filter((l) => l !== lang)];
  for (const l of languages) {
    for (const { id, category, names } of table.kinds)
      for (const word of names[l]?.split("|") ?? []) {
        const phrase = normalize(word);
        const foreign = l !== lang && (phrase.length < MIN_LETTERS || alsoNames.has(phrase));
        if (!foreign && !phrases.has(phrase)) phrases.set(phrase, (category ?? id) as ListedId);
      }
    if (l === lang) own = new Map(phrases);
  }
  const kinds = new Map(
    table.kinds
      .filter((k) => !k.category)
      .map(({ id, tags, ranked, names }): [string, PlaceKind] => [
        id,
        {
          id: id as KindId,
          name: (names[lang] ?? names.en ?? id).split("|")[0] as string,
          osmTags: tags ?? [id.replace("=", ":")],
          ranked: !!ranked,
        },
      ]),
  );
  const maxWords = Math.max(...[...phrases.keys()].map((p) => p.split(" ").length));
  const onePerTown = new Set(
    table.kinds.filter((k) => k.onePerTown).map((k) => (k.category ?? k.id) as ListedId),
  );
  return { words: { language: lang, phrases, own, alsoNames, onePerTown, maxWords }, kinds };
}
