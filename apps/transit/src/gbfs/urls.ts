// Which URLs a feed may make us fetch. The feed list (gbfs.json URLs) is our configuration;
// the file URLs inside a gbfs.json and redirect targets come from the feed and are untrusted:
// without a check a feed could point us at 169.254.169.254, localhost or the Docker services
// next to us (valhalla:8002, motis:8080).
//
// A feed URL is allowed when it
// - is https (http only when the configured gbfs.json URL is http itself),
// - has no user name or password,
// - is on the configured host, or on a host under the same registrable domain, which is
//   approximated as the last two labels (three when the second-level label is one of the usual
//   ones below a country code, like co.uk); real feeds do this, e.g. di.esel.ac → esel.ac,
// - and, unless it is the configured host itself, is no IP literal, no single-label host and
//   no special-use name (localhost, .local, .internal, …).
//
// Not covered: a name on the feed's own domain that resolves to a private address (that
// would need a DNS lookup per request); the feed's operator controls that domain anyway.

import { isIP } from "node:net";

/** Second-level labels under a country-code TLD that are no registrable domain themselves. */
const SECOND_LEVEL = new Set([
  "ac",
  "co",
  "com",
  "edu",
  "gouv",
  "gov",
  "gv",
  "ltd",
  "ne",
  "net",
  "or",
  "org",
  "plc",
  "sch",
]);

/** Domains under which everybody can get a name: each name is a domain of its own. */
const SHARED_DOMAINS = new Set([
  "web.app", // Firebase, where Beryl's feeds are
  "opendatasoft.com", // a portal per customer: STAR in Rennes
]);

const SPECIAL_SUFFIXES = [".localhost", ".local", ".internal", ".home.arpa", ".arpa", ".lan"];

function hostOf(u: URL): string {
  // URL keeps IPv6 literals in brackets and may end a FQDN with a dot
  return u.hostname
    .replace(/^\[|\]$/g, "")
    .replace(/\.$/, "")
    .toLowerCase();
}

function isIpLiteral(host: string): boolean {
  return isIP(host) !== 0;
}

/** The registrable domain of a DNS name (approximation, see above); undefined for IPs etc. */
export function registrableDomain(host: string): string | undefined {
  if (isIpLiteral(host)) return undefined;
  const labels = host.split(".");
  if (labels.length < 2 || labels.some((l) => l === "")) return undefined;
  const tld = labels.at(-1) as string;
  const sld = labels.at(-2) as string;
  const shared = SHARED_DOMAINS.has(`${sld}.${tld}`) || (tld.length === 2 && SECOND_LEVEL.has(sld));
  const n = shared && labels.length >= 3 ? 3 : 2;
  return labels.slice(-n).join(".");
}

/** The domain of a feed's address, for people: "nextbike.net". */
export function feedDomain(feedUrl: string): string {
  const host = hostOf(new URL(feedUrl));
  return registrableDomain(host) ?? host;
}

function isSpecialName(host: string): boolean {
  if (host === "localhost" || !host.includes(".")) return true;
  return SPECIAL_SUFFIXES.some((s) => host.endsWith(s));
}

/**
 * Why `url` (a file URL from the feed's gbfs.json, or a redirect target) may not be fetched
 * for the feed configured as `feedUrl`; undefined when it may.
 */
export function feedUrlProblem(feedUrl: string, url: string): string | undefined {
  let base: URL;
  let u: URL;
  try {
    base = new URL(feedUrl);
    u = new URL(url);
  } catch {
    return "invalid URL";
  }
  if (u.protocol !== "https:" && !(u.protocol === "http:" && base.protocol === "http:")) {
    return `${u.protocol.replace(/:$/, "")} not allowed`;
  }
  if (u.username || u.password) return "credentials in URL";
  const host = hostOf(u);
  const baseHost = hostOf(base);
  if (host === baseHost) return undefined;
  if (isIpLiteral(host)) return "IP address not allowed";
  if (isSpecialName(host)) return "host not allowed";
  const domain = registrableDomain(baseHost);
  if (!domain || (host !== domain && !host.endsWith(`.${domain}`))) {
    return `host outside ${domain ?? baseHost}`;
  }
  return undefined;
}
