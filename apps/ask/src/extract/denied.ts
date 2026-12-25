/** Words between a "no" and what it denies that are denied themselves: "nicht nur vegan". */
const ITS_OWN =
  "nur|only|just|tierisch\\p{L}*|animal|alleen|seulement|scharf|spicy|pikant|pittig|epic|piquant|fleisch|meat|viande|vlees|chicken|zucker|sugar|added|gluten\\p{L}*|vegan\\p{L}*|vegetar\\p{L}*|zu(?!\\p{L})|too";
const NO =
  "nicht|nichts|not|niet|niets|cannot|\\p{L}+n['’]t|non|no|kein\\p{L}*|geen|pas|nie|never|leider|nor|un(?:geeignet|suitable)|ongeschikt";
/** "nicht X", "not suitable for X", "weder … noch X", "ohne X", "fast X" */
const before = (what: string) =>
  new RegExp(
    `(?<!\\p{L})(?:(?:weder|neither|ni)(?!\\p{L})(?:(?!(?<!\\p{L})(?:aber|but|maar|mais)(?!\\p{L}))[^.;()\\n]){0,60}|(?:${NO})(?:\\s+|-)(?:(?!${ITS_OWN})(?:\\p{L}[\\p{L}'’-]*|\\d+\\s?%)\\s+){0,4}|(?:ohne|without|sans|zonder)\\s+(?:(?:eine?|any|an?|une|een|options?)\\s+)?|(?:fast|beinahe|nahezu|teilweise|teils|zum teil|so gut wie|halb|half|almost|nearly|partly|partially|bijna|deels|presque)\\s+)(?:${what})\\p{L}*`,
    "giu",
  );
const ABLE =
  "m[öo]glich|verf[üu]gbar|erh[äa]ltlich|lieferbar|bestellbar|machbar|vorhanden|geeignet|possible|available|suitable|mogelijk|verkrijgbaar|leverbaar|geschikt|beschikbaar|angeboten|im angebot|offered|disponible|adapt[ée]";
/**
 * What holds for all diets joined by "und" or a slash. A comma joins nothing: "vegetarisch, vegan nicht möglich".
 * "X: nein", "X? Leider nein", "X (nicht möglich)", "X gibt es leider nicht". But "X nicht scharf" */
const behind = (what: string) =>
  new RegExp(
    `(?<!\\p{L})(?:${what})\\p{L}*(?:(?:\\s*[/&+]|\\s+(?:und|oder|and|or|et|ou|en|of)(?!\\p{L}))\\s*(?:vegan|vegetar|v[ée]g[ée]t|gluten)\\p{L}*)*[\\s:=?(–-]*(?:[✗✘✕✖❌❎☒🚫⛔👎🗙⊗⨯☓╳🙅⛝]|×(?!\\s*\\d)|(?:(?:leider|unfortunately|helaas|malheureusement|h[ée]las)[\\s,]+)?(?:nein|no|nee|non)(?![\\s-]*\\p{L})|(?:\\p{L}+\\s+){0,4}(?:nicht|not|niet|pas|non|nie|never)(?:(?![\\s-]*\\p{L}|\\s+\\d)|\\s+(?:mehr\\s+)?(?:${ABLE}))|(?:\\p{L}+\\s+){0,3}(?:un(?:geeignet|suitable|available)|ausverkauft|sold out|uitverkocht|[ée]puis[ée]))`,
    "giu",
  );

const MARKS = /[✓✔☑✅✗✘✕✖❌❎☒🚫⛔👎🗙⊗⨯☓╳🙅⛝]|(?<!\d\s?)×(?!\s*\d)/u;
/** All that a "no" in front is about: "❌ vegan", "❌ nicht vegan", "✗ rein vegan". */
const NO_MARK =
  /([✗✘✕✖❌❎☒🚫⛔👎🗙⊗⨯☓╳🙅⛝]|(?<!\d\s?)×(?!\s*\d))\s*\(?((?!\s[–—-]\s)[^✓✔☑✅✗✘✕✖❌❎☒🚫⛔👎🗙⊗⨯☓╳🙅⛝,;|()\n])*/gu;
/** A word that such a mark stands right behind: "vegan ✓", "vegetarisch: ✗". */
const MARKED =
  /(?<!\p{L})(vegan|vegetar|veggie|v[ée]g[ée]t|gluten|la[ck]to|scharf|spicy|hot|pikant|halal|bio|organic|hausgemacht|regional|\p{L}+frei|\p{L}+free)\p{L}*[\s:=?(–-]*[✓✔☑✅✗✘✕✖❌❎☒🚫⛔👎🗙⊗⨯☓╳🙅⛝×]/iu;
/** "✓ glutenfrei ✗ vegan" has its marks in front, "vegan ✓ scharf ✗" behind: the first one shows it. */
function marked(text: string): string {
  const mark = text.search(MARKS);
  const word = text.search(MARKED);
  if (mark < 0 || (word >= 0 && word < mark)) return text;
  return text.replace(NO_MARK, "; ").replace(/[✓✔☑✅]\s*/gu, "; ");
}
/** Takes out of a line what it says isn't so: "nicht vegan" must never prove "vegan". */
export function denying(what: string): (text: string) => string {
  const [no, never] = [before(what), behind(what)];
  return (text) => marked(text).replace(never, " ").replace(no, " ");
}
