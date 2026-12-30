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
