/**
 * One name per position in dir, including empty ones. The app, embeds and Android
 * split on "|" after URL decoding. Escape bars inside names before joining so even
 * older readers keep later stops aligned. Only marked links use these two escapes
 * because a name in an old link can literally contain "%7C".
 */
export function setTripNames(params: URLSearchParams, names: string[]): void {
  const needsEscape = names.some((name) => name.includes("|"));
  const values = needsEscape
    ? names.map((name) => name.replaceAll("%", "%25").replaceAll("|", "%7C"))
    : names;
  params.set("names", values.join("|"));
  if (needsEscape) params.set("nameEsc", "1");
}

export function tripNamesFrom(params: URLSearchParams, count: number): string[] {
  const raw = params.get("names") ?? "";
  let names = raw.split("|");
  if (params.get("nameEsc") !== "1") {
    if (names.length <= count) return names;
    // Older links joined trimmed names. Recover "A | B" only if that accounts
    // for every extra bar. Otherwise fall back to coordinates.
    names = raw.replaceAll("%", "%25").replaceAll(" | ", " %7C ").split("|");
  }
  if (names.length !== count) return [];
  return names.map((name) => name.replaceAll("%7C", "|").replaceAll("%25", "%"));
}
