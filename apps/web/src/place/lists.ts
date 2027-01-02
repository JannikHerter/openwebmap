import type { SavedPlace } from "./saved.ts";

/*
 * The user's own lists of saved places. A list is its name and nothing else: it exists as long as
 * a place carries the name, so there is no second record to keep in step with the places, and the
 * name is all that a file, a link or an older version of the app has to know about it. Its icon is
 * the emoji the name starts with ("🏖️ Holiday 2027").
 *
 * A place has its first list in `list` (all that the versions before December 2026 know) and any
 * further ones in `moreLists`. Read them with `listsOf`, write them with `withLists`. The Android
 * app's core/model/Lists.kt does the same.
 */

export const MAX_LIST_NAME = 60;
/** More lists than anyone puts a place on: a crafted file can't make one place huge. */
const MAX_LISTS = 50;

/** A name as it is kept: one space between words, no longer than `max`; empty for none. */
export const cleanName = (text: string, max = MAX_LIST_NAME): string =>
  text.replace(/\s+/g, " ").trim().slice(0, max).trim();

const PICTURE =
  "(?:[\\u{1F000}-\\u{1FAFF}\\u2600-\\u27BF\\u231A\\u231B\\u23E9-\\u23F3\\u2B1B\\u2B1C\\u2B50\\u2B55]|[\\u2190-\\u2BFF](?=\\uFE0F))";
const SHAPE = `${PICTURE}[\\uFE0F\\u{1F3FB}-\\u{1F3FF}]{0,2}[\\u{E0020}-\\u{E007F}]*`;
/** A flag, a keycap, or a picture with its skin tone, joined to others (a family). */
const EMOJI = new RegExp(
  `^(?:[\\u{1F1E6}-\\u{1F1FF}]{2}|[#*0-9]\\uFE0F?\\u20E3|${SHAPE}(?:\\u200D${SHAPE})*)`,
  "u",
);

/** The emoji a list's name (or a label) starts with, and the words after it. */
export function splitEmoji(name: string): { emoji?: string; text: string } {
  const emoji = EMOJI.exec(name)?.[0];
  return emoji ? { emoji, text: name.slice(emoji.length).trim() } : { text: name };
}

/** The lists a place is on; none: it is only among the saved places. */
export const listsOf = (p: Pick<SavedPlace, "list" | "moreLists">): string[] => [
  ...new Set([...(p.list ? [p.list] : []), ...(p.moreLists ?? [])]),
];

/** The place (or its imported fields) on exactly these lists. */
export function withLists<T extends Partial<SavedPlace>>(p: T, lists: string[]) {
  const { list: _list, moreLists: _more, ...rest } = p;
  const [list, ...moreLists] = [...new Set(lists)].slice(0, MAX_LISTS);
  return { ...rest, ...(list ? { list } : {}), ...(moreLists.length ? { moreLists } : {}) };
}

/** The user's list names, in the order they first appear. */
export function listNames(saved: SavedPlace[]): string[] {
  return [...new Set(saved.flatMap(listsOf))];
}

/** Saved places by list: those on no list first, then the named ones. A place can be in several. */
export function groupByList(saved: SavedPlace[]): Array<{ list?: string; places: SavedPlace[] }> {
  const groups = new Map<string | undefined, SavedPlace[]>([[undefined, []]]);
  for (const p of saved) {
    const lists = listsOf(p);
    for (const list of lists.length ? lists : [undefined]) {
      const places = groups.get(list);
      if (places) places.push(p);
      else groups.set(list, [p]);
    }
  }
  return [...groups].flatMap(([list, places]) =>
    places.length ? [{ ...(list ? { list } : {}), places }] : [],
  );
}

/** Outside Turkish, lowercasing İ leaves an extra dot above i. Keep all other accents. */
export const withoutExtraDot = (lower: string): string => lower.replaceAll("i\u0307", "i");

/**
 * The list a typed or imported name means: the one of `names` with the same words, whatever the
 * case ("holiday" is "🏖️ Holiday", but "🎿 Holiday" is another list), else a new one of that name.
 * Undefined for an empty name.
 */
export const listNamed = (names: string[], typed: string): string | undefined =>
  listFinder(names)(typed);

/** `listNamed` for the names of a whole file: each new one is known to the next. */
export function listFinder(names: string[]): (typed: string) => string | undefined {
  const known = new Set<string>();
  const byText = new Map<string, Array<{ emoji?: string; name: string }>>();
  const add = (name: string) => {
    if (known.has(name)) return;
    known.add(name);
    const { emoji, text } = splitEmoji(name);
    const key = withoutExtraDot(text.toLowerCase());
    const same = byText.get(key);
    if (same) same.push({ emoji, name });
    else byText.set(key, [{ emoji, name }]);
  };
  names.forEach(add);
  return (typed) => {
    const name = cleanName(typed);
    if (!name || known.has(name)) return name || undefined;
    const { emoji, text } = splitEmoji(name);
    const same = text
      ? byText
          .get(withoutExtraDot(text.toLowerCase()))
          ?.find((n) => !emoji || !n.emoji || emoji === n.emoji)
      : undefined;
    if (!same) add(name);
    return same?.name ?? name;
  };
}

/** Puts a saved place on a list, or takes it off. */
export function withOnList(
  saved: SavedPlace[],
  id: string,
  list: string,
  on: boolean,
): SavedPlace[] {
  return saved.map((p) => {
    if (p.id !== id) return p;
    const others = listsOf(p).filter((l) => l !== list);
    return withLists(p, on ? [...others, list] : others);
  });
}

/**
 * Takes a place off a list (undefined: the places on none). On no other list and without a label
 * it isn't saved any more.
 */
export function withoutPlace(saved: SavedPlace[], id: string, list?: string): SavedPlace[] {
  return saved.flatMap((p) => (p.id === id ? offList(p, list, true) : [p]));
}

function offList(p: SavedPlace, list: string | undefined, andPlace: boolean): SavedPlace[] {
  const lists = listsOf(p).filter((l) => l !== list);
  if (andPlace && !lists.length && (list === undefined || !(p.label || p.ownLabel))) return [];
  return [withLists(p, lists)];
}

/**
 * Renames a list (its emoji is part of the name). The name of another list: the two become one.
 * `name` is what the list is called afterwards.
 */
export function withRenamedList(
  saved: SavedPlace[],
  from: string,
  to: string,
): { saved: SavedPlace[]; name: string } {
  const others = listNames(saved).filter((n) => n !== from);
  const name = listNamed(others, to);
  if (!name || name === from) return { saved, name: from };
  return {
    name,
    saved: saved.map((p) => {
      const lists = listsOf(p);
      return lists.includes(from)
        ? withLists(
            p,
            lists.map((l) => (l === from ? name : l)),
          )
        : p;
    }),
  };
}

/**
 * Deletes a list. Its places stay saved, or go with it (`andPlaces`), except those that are on
 * another list or have a label.
 */
export function withoutList(saved: SavedPlace[], list: string, andPlaces: boolean): SavedPlace[] {
  return saved.flatMap((p) => (listsOf(p).includes(list) ? offList(p, list, andPlaces) : [p]));
}

/** A deletion or merge takes one name off a place that stays saved. Only a merge can add one. */
function undoLists(now: string[], before: string[], after: string[]): string[] {
  const added = after.find((name) => !before.includes(name));
  const lists = now.filter((name) => name !== added);
  const removed = before.find((name) => !after.includes(name));
  if (!removed || lists.includes(removed) || lists.length >= MAX_LISTS) return lists;

  // A merge can move a list the place was already on. Restore the order too if all that
  // happened since was adding more lists. Otherwise keep any renames and removals in place.
  if (after.every((name, i) => now[i] === name)) return [...before, ...now.slice(after.length)];
  lists.splice(before.indexOf(removed), 0, removed);
  return lists;
}

/**
 * Takes back what a change made of the places (`before` → `after`), and only that: what was saved
 * or changed since (`now`) stays. A removed place goes back where it was. A place that stayed
 * saved gets back just the list it lost. One saved again gets back what it lacks now. A Home or
 * Work given to another place meanwhile stays there.
 */
export function withUndone(
  now: SavedPlace[],
  before: SavedPlace[],
  after: SavedPlace[],
): SavedPlace[] {
  const kept = new Map(after.map((p) => [p.id, p]));
  const next = new Map(now.map((p) => [p.id, p]));
  // Saved again from a link instead of search ("w1" for "W1"). Only a new id can be
  // a re-save: if both spellings existed before, Undo must bring back the missing one.
  const was = new Set(before.map((p) => p.id));
  const osmKey = ({ type, id }: NonNullable<SavedPlace["osm"]>) => `${type}/${id}`;
  const added = new Map<string, SavedPlace>();
  for (const p of now) {
    if (p.osm && !was.has(p.id)) added.set(osmKey(p.osm), p);
  }
  const labels = new Set(now.flatMap((p) => p.label ?? []));
  const removed: Array<{ at: number; place: SavedPlace }> = [];
  for (const [at, p] of before.entries()) {
    const changed = kept.get(p.id);
    const current = next.get(p.id) ?? (!changed && p.osm ? added.get(osmKey(p.osm)) : undefined);
    if (changed) {
      if (current && changed !== p) {
        const lists = undoLists(listsOf(current), listsOf(p), listsOf(changed));
        next.set(p.id, withLists(current, lists));
      }
      continue;
    }
    const { label, ...rest } = p;
    const old = label && labels.has(label) ? rest : p;
    if (!current) removed.push({ at, place: old });
    else {
      if (current.id !== p.id && p.osm) added.delete(osmKey(p.osm));
      const { label: _label, ownLabel: _own, ...unlabelled }: SavedPlace = old;
      const lists = listsOf(current);
      const both = { ...(current.label || current.ownLabel ? unlabelled : old), ...current };
      next.set(current.id, withLists(both, lists.length ? lists : listsOf(p)));
    }
  }
  const places = [...next.values()];
  for (const { at, place } of removed) places.splice(Math.min(at, places.length), 0, place);
  return places;
}
