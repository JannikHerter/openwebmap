// The page naming the timetables' publishers (src/credits.ts).
import { mkdtempSync, rmSync, writeFileSync } from "node:fs";
import { tmpdir } from "node:os";
import { join } from "node:path";
import { expect, it } from "vitest";
import { type CreditedFeed, creditsPage, loadCredits } from "../src/credits.ts";
import { type AppDeps, createApp } from "../src/server.ts";

const FEEDS: CreditedFeed[] = [
  {
    country: "fr",
    credit: 'Ville <script>alert("x")</script>',
    url: "javascript:alert(1)",
    licence: "Licence Ouverte 2.0",
    licenceUrl: "https://www.etalab.gouv.fr/licence-ouverte-open-licence/",
    updated: "2026-12-20",
  },
  { country: "de", credit: "DELFI e.V.", url: "https://a.example/?a=1&b=2", licence: "CC BY 4.0" },
  { country: "de", credit: "DELFI e.V.", url: "https://a.example/?a=1&b=2", licence: "CC BY 4.0" },
  { country: "de", credit: "DELFI e.V.", licence: "CC BY-SA 4.0", realtime: true },
  { country: "eu", credit: "Flix", licence: "ODbL" },
];

it("names every publisher once, by country, with licence and date, and trusts no text", () => {
  const page = creditsPage(FEEDS, "de");
  expect([...page.matchAll(/<h2>(.*?)<\/h2>/g)].map((m) => m[1])).toEqual([
    "Deutschland",
    "Frankreich",
    "Grenzüberschreitend",
  ]);
  // the timetable, and the alerts under a licence of their own
  expect(page.match(/DELFI e\.V\./g)).toHaveLength(2);
  expect(page).toContain("<bdi>DELFI e.V.</bdi> (Verspätungen und Meldungen)</td><td>CC BY-SA 4.0");
  expect(page).toContain('href="https://a.example/?a=1&#38;b=2"');
  expect(page).toContain('<time datetime="2026-12-20">20.12.2026</time>');
  expect(page).not.toContain("<script>");
  expect(page).not.toContain("javascript:");
});

it("names who the stations' positions are from, and that we changed them", () => {
  const era = { country: "ro", credit: "ERA", licence: "CC BY 4.0", positions: true };
  for (const lang of ["en", "de", "nl", "fr", "tr", "ar"]) {
    expect(creditsPage([era], lang), lang).toMatch(
      /<bdi>ERA<\/bdi> \([^)]{20,}\)<\/td><td>CC BY 4\.0/,
    );
  }
  expect(creditsPage([era], "de")).toContain("(Lage der Bahnhöfe, teils von uns korrigiert)");
});

it("says how the timetable is made, and that ODbL databases stay under the ODbL", () => {
  const odbl = 'href="https://opendatacommons.org/licenses/odbl/1-0/"';
  for (const lang of ["en", "de", "nl", "fr", "tr", "ar"]) {
    expect(creditsPage(FEEDS, lang), lang).toContain(odbl);
    const without = creditsPage(FEEDS.slice(0, 3), lang);
    expect(without, lang).not.toContain(odbl);
    expect(without, lang).toContain("/docs/data-sources/transit-timetable.md");
  }
});

it("puts our own rights under CC BY-SA once a timetable under it is loaded, not for its alerts", () => {
  const bySa = 'href="https://creativecommons.org/licenses/by-sa/4.0/"';
  const slovenia = { country: "si", credit: "DUJPP", licence: "CC BY-SA 4.0" };
  for (const lang of ["en", "de", "nl", "fr", "tr", "ar"]) {
    expect(creditsPage(FEEDS, lang), lang).not.toContain(bySa);
    expect(creditsPage([...FEEDS, slovenia], lang), lang).toContain(bySa);
  }
});

it("credits a database under the Licence Mobilités in the licence's own words, both linked", () => {
  const paris = {
    country: "fr",
    credit: "Réseau de Paris",
    url: "https://a.example/paris",
    licence: "Licence Mobilités",
    licenceUrl: "https://cloud.fabmob.io/s/CJCEzKosfqqNBEx",
  };
  const sentence =
    '<p lang="fr">Contient des informations de <a href="https://a.example/paris" rel="noopener noreferrer">Réseau de Paris</a>, ' +
    'présentement mises à disposition aux conditions de la « <a href="https://cloud.fabmob.io/s/CJCEzKosfqqNBEx" rel="noopener noreferrer">Licence Mobilités</a> »</p>';
  expect(creditsPage([...FEEDS, paris, paris], "de").split(sentence)).toHaveLength(2);
  expect(creditsPage(FEEDS, "de")).not.toContain("Contient des informations");
});

it("shows the logo a publisher asks for, from our own server, while its timetable is loaded", () => {
  const cyprus = {
    country: "cy",
    credit: "CYNAP, Republic of Cyprus, Public Works Department",
    licence: "CC BY 4.0",
  };
  const logo = /<a class="logo"[^>]*><img src="\/cynap-logo\.png" alt="CYNAP"/g;
  expect(creditsPage(FEEDS, "en")).not.toMatch(logo);
  // (once for its seven files, and before the long lists)
  const page = creditsPage([...FEEDS, cyprus, cyprus], "en");
  expect(page.match(logo)).toHaveLength(1);
  expect(page.search(logo)).toBeLessThan(page.indexOf("<table>"));
});

it("speaks the language asked for, then the browser's", async () => {
  const app = createApp({ credits: FEEDS } as AppDeps);
  const ask = async (query: string, header = "") => {
    const res = await app.request(`/api/v1/credits${query}`, {
      headers: { "accept-language": header },
    });
    expect(res.headers.get("content-type")).toMatch(/^text\/html/);
    return (await res.text()).match(/<html[^>]*>/)?.[0];
  };
  expect(await ask("?lang=ar", "de")).toBe('<html lang="ar" dir="rtl">');
  expect(await ask("", "es-AR,nl;q=0.8,en;q=0.5")).toBe('<html lang="nl">');
  expect(await ask("?lang=xx")).toBe('<html lang="en">');
});

it("reads the running import's list, and names the build's publishers without one", () => {
  const dir = mkdtempSync(join(tmpdir(), "owm-credits-"));
  try {
    const file = join(dir, "feeds.json");
    const build = loadCredits(file).map((f) => `${f.credit}, ${f.licence}`);
    // also when they are too many for the line under a result, which then only links here
    expect(build).toContain("DELFI e.V., CC BY 4.0");
    expect(build).toContain("DELFI e.V., CC BY-SA 4.0"); // its alerts
    writeFileSync(file, JSON.stringify(FEEDS));
    expect(loadCredits(file)).toEqual(FEEDS);
  } finally {
    rmSync(dir, { recursive: true, force: true });
  }
});

it("shows the operators' notices with the timetables that require them", () => {
  const feeds = loadCredits("/missing");
  const imported = creditsPage([{ credit: "POLREGIO S.A. — English notice" }], "de");
  expect(imported).not.toContain("English notice");
  expect(imported).toContain("haftet nicht");
  for (const lang of ["en", "de", "nl", "fr", "tr", "ar"]) {
    const page = creditsPage(feeds, lang);
    expect(page).toContain("Sadrži informacije tijela javne vlasti u skladu s Otvorenom dozvolom");
    expect(page).toContain('href="https://www.dati.gov.it/iodl/2.0/"');
    expect(page).toMatch(/<p>[^<]*HŽ Passenger Transport Ltd\.[^<]*OpenWebMap[^<]*<\/p>/);
    expect(page).toMatch(/<p>[^<]*POLREGIO S\.A\.[^<]*GTFS[^<]*<\/p>/);
    expect(creditsPage(FEEDS, lang)).not.toMatch(/HŽ Passenger Transport|POLREGIO/);
  }
});

it("says what the Bus Open Data Service asks of apps that use it, in each language", () => {
  const bods = {
    credit: "Department for Transport, Bus Open Data Service",
    licence: "OGL-UK-3.0",
    country: "gb",
    updated: "2026-12-28",
  };
  const said = new Set<string | undefined>();
  for (const lang of ["en", "de", "nl", "fr", "tr", "ar"]) {
    // (the eleven regional files: once)
    const page = creditsPage([bods, { ...bods }], lang);
    const notices = page.match(/<p>[^<]*Bus Open Data Service[^<]*OpenWebMap[^<]*<\/p>/g) ?? [];
    expect(notices).toHaveLength(1);
    said.add(notices[0]);
    expect(page).toContain('datetime="2026-12-28"');
    expect(creditsPage(FEEDS, lang)).not.toContain("Bus Open Data Service");
  }
  expect(said.size).toBe(6);
  expect(creditsPage([bods], "en")).toContain("cannot warrant its accuracy or quality");
});

it("shows the latest served live file alongside the publisher, separately from the timetable day", () => {
  const listing = { id: "pl-city", credit: "Transit", updated: "2026-12-02" };
  const page = creditsPage(
    [listing, { id: listing.id, credit: listing.credit, realtime: true }],
    "en",
    [],
    [{ id: "pl-city-1", served: true, feedAgeS: 24, confirmedAgeS: 0 }],
  );
  expect(page).toContain('datetime="2026-12-02"');
  expect(page).toContain(" UTC</time>");
  expect(page).toContain("Adapted live data");
});
