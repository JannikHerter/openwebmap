/**
 * `/.well-known/security.txt` (RFC 9116): where somebody who finds a security hole can report it
 * without making it public (SECURITY.md).
 *
 * The file has to say how long it is valid, less than a year. The build writes that date, so each
 * deploy renews it and nobody has to remember: it only runs out when the site hasn't been
 * deployed for half a year, and then it is right that nobody should rely on it.
 */
import type { Plugin } from "vite";

export const SECURITY_FILE = ".well-known/security.txt";
const VALID_DAYS = 180;

export function securityTxt(now: Date): string {
  // (whole days: two builds of the same day are the same)
  const day = Date.UTC(now.getUTCFullYear(), now.getUTCMonth(), now.getUTCDate() + VALID_DAYS);
  return `${[
    "Contact: https://github.com/JannikHerter/openwebmap/security/advisories/new",
    `Expires: ${new Date(day).toISOString().replace(".000Z", "Z")}`,
    "Preferred-Languages: en, de",
    // another server's copy names this one: the contact is for the software, not for that server
    "Canonical: https://openwebmap.org/.well-known/security.txt",
    "Policy: https://github.com/JannikHerter/openwebmap/blob/main/SECURITY.md",
  ].join("\n")}\n`;
}

export function securityContact(): Plugin {
  return {
    name: "owm-security-txt",
    apply: "build",
    generateBundle() {
      this.emitFile({ type: "asset", fileName: SECURITY_FILE, source: securityTxt(new Date()) });
    },
  };
}
