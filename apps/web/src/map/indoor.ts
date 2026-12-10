/** OSM `level` values ("0", "-1;0", "1") → the single levels, lowest first. */
export function levelsOf(values: string[]): string[] {
  const all = new Set<string>();
  for (const v of values) for (const part of v.split(";")) if (part.trim()) all.add(part.trim());
  return [...all].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
}

type LevelListener = (level: string) => void;
const levelListeners = new Set<LevelListener>();

/** Shows this level in the indoor layer's floor picker ("At this place" → floor plan). */
export function requestIndoorLevel(level: string): void {
  for (const listener of levelListeners) listener(level);
}

export function onIndoorLevelRequest(listener: LevelListener): () => void {
  levelListeners.add(listener);
  return () => levelListeners.delete(listener);
}
