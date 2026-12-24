/**
 * `find`, but ours: pages from before 2015 put a method of that name on every array, which does
 * something else (one gives back a list of positions).
 */
export function first<T>(list: Iterable<T>, test: (item: T) => unknown): T | undefined {
  for (const item of list) if (test(item)) return item;
  return undefined;
}
