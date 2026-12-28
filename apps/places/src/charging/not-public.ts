/**
 * Sites for an operator's own staff, tenants and test devices that a feed doesn't mark as such: only
 * their names say so (docs/data-sources/charging.md#national-access-points).
 */

const NEVER =
  /\b(staff|henkilökun\p{L}+|henkilöst\p{L}+|yksityi\p{L}+|private|testi|test (laturi|charger|simulator|station))\b|\btest$/iu;
/** Test and demonstration devices, and dismantled ones; Ireland's "Test Centre" is for cars. */
const TEST =
  /(?<!\p{L})(test(?!\s*cent)(ing|umgebung|anlage|station|lade\p{L}*|\d+)?|demo(anlage|station)?|demontiert)(?!\p{L})/iu;
const NOT_OPEN = /nicht öffentlich|öffentlich nicht|réservée?s? exclusivement/iu;
/** For staff or tenants (German, French), unless the name says that others may use them too. */
const PRIVATE =
  /(?<!\p{L})(personnel|mitarbeit\p{L}*|(?<!(saint|st)[ -])privat|intern|mieter|nur für bewohner|salari[ée]s?|employ[ée]s|collaborateurs|locataires?|(parking|place|borne) priv[ée]e?)(?!\p{L})|[[(]priv[ée]e?[\])]/iu;
const OTHERS_TOO = /öffentl|public|visit|besuch|client/iu;

/** Whether a site's name says that it isn't for everyone. Pure, unit-tested. */
export const notPublic = (name: string): boolean =>
  NEVER.test(name) ||
  TEST.test(name) ||
  NOT_OPEN.test(name) ||
  (PRIVATE.test(name) && !OTHERS_TOO.test(name));
