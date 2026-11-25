/** OSM `level` values ("0", "-1;0", "1") → the single levels, lowest first. */
export function levelsOf(values: string[]): string[] {
  const all = new Set<string>();
  for (const v of values) for (const part of v.split(";")) if (part.trim()) all.add(part.trim());
  return [...all].sort((a, b) => Number(a) - Number(b) || a.localeCompare(b));
}
