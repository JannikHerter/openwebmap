/**
 * Parts of the app add to the basemap POI layer's filter (the indoor floor, the quiet
 * map while a list or a found place is open). The style sets the filter anew when the map's look changes, so each part adds
 * itself again on `styledata`. A part is marked (a constant true at its end), so it is found
 * and replaced where it is, also inside another part's, and taken out again without
 * touching the rest: putting back a filter saved before would undo what the style or another
 * part changed since.
 */
type Filter = unknown;

const tag = (mark: string) => ["to-boolean", `owm:${mark}`];

/** `["all", before, part, tag]`: the filter before is the one inside. */
function isPart(filter: Filter, mark: string): filter is unknown[] {
  return (
    Array.isArray(filter) &&
    filter.length === 4 &&
    filter[0] === "all" &&
    JSON.stringify(filter[3]) === JSON.stringify(tag(mark))
  );
}

function replace(filter: Filter, mark: string, part: Filter | undefined): [Filter, boolean] {
  if (isPart(filter, mark)) {
    const [inner] = replace(filter[1], mark, undefined);
    return [part === undefined ? inner : ["all", inner ?? true, part, tag(mark)], true];
  }
  if (!Array.isArray(filter)) return [filter, false];
  let found = false;
  const next = filter.map((f) => {
    const [g, here] = replace(f, mark, part);
    found ||= here;
    return g;
  });
  return [next, found];
}

/**
 * The filter with `part` as the part marked `mark`: where that part was, else around the
 * filter; without it (`undefined`) the filter as if it had never been added. Applying the
 * same part again gives the same filter, so parts that add themselves on `styledata` don't
 * take turns wrapping each other.
 */
export function withPart(filter: Filter, mark: string, part: Filter | undefined): Filter {
  const [next, found] = replace(filter, mark, part);
  if (found || part === undefined) return next;
  return ["all", next ?? true, part, tag(mark)];
}
