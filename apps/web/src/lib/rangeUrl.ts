/** The URL of one byte range of an archive: a cache entry of its own (map/pmtiles.ts). */
export function rangeUrl(url: string, offset: number, length: number): string {
  const separator = url.includes("?") ? "&" : "?";
  return `${url}${separator}r=${offset}-${offset + length - 1}`;
}
