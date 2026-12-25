import { describe, expect, it } from "vitest";
import { parseMenuLink, reportNoteText } from "./reportNote.ts";

describe("parseMenuLink", () => {
  it("takes http(s) addresses and bare domains", () => {
    expect(parseMenuLink(" https://curry36.de/speisekarte ")).toBe(
      "https://curry36.de/speisekarte",
    );
    expect(parseMenuLink("example.com/karte.pdf")).toBe("https://example.com/karte.pdf");
    // the same text as the Android app sends (OkHttp's HttpUrl)
    expect(parseMenuLink("example.com")).toBe("https://example.com/");
    expect(parseMenuLink("https://bäckerei-müller.de/karte")).toBe(
      "https://xn--bckerei-mller-bfb28a.de/karte",
    );
  });

  it("refuses what isn't a web address", () => {
    expect(parseMenuLink("")).toBeUndefined();
    expect(parseMenuLink("speisekarte")).toBeUndefined();
    expect(parseMenuLink("javascript:alert(1)")).toBeUndefined();
    expect(parseMenuLink("ftp://example.com/menu")).toBeUndefined();
    expect(parseMenuLink("see the board outside")).toBeUndefined();
    // too long is refused, not cut off
    expect(parseMenuLink(`https://example.com/${"a".repeat(600)}`)).toBeUndefined();
    // short as typed, too long once the umlauts are encoded
    expect(parseMenuLink(`example.com/${"ä".repeat(200)}`)).toBeUndefined();
  });
});

describe("reportNoteText", () => {
  it("prefixes a problem with the place's name", () => {
    expect(
      reportNoteText({ lngLat: [13.4, 52.5], name: "Curry 36" }, " Closed in 2026 ", "-"),
    ).toBe("Curry 36: Closed in 2026");
    expect(reportNoteText({ lngLat: [13.4, 52.5] }, "The path continues", "-")).toBe(
      "The path continues",
    );
  });

  it("says a place from Overture Maps isn't in OSM", () => {
    expect(
      reportNoteText(
        { lngLat: [7.05, 50.88], name: "Praxis Mehring", overture: "08f1fa0b4a1c2d3e" },
        "Moved away in 2025",
        "-",
      ),
    ).toBe(
      "Praxis Mehring: Moved away in 2025\n(Overture Maps place, not in OSM: 08f1fa0b4a1c2d3e)",
    );
    // a map label whose place search didn't find: no id
    expect(reportNoteText({ lngLat: [7.05, 50.88], overture: "" }, "Closed", "-")).toBe(
      "Closed\n(Overture Maps place, not in OSM)",
    );
  });

  it("shortens a long name so that the note fits the server's 1000 characters", () => {
    const overture = "1b7f0a4e-5c3d-4f21-9a8b-6c2d1e0f3a47";
    const text = "x".repeat(900);
    const note = reportNoteText(
      { lngLat: [7.05, 50.88], name: "N".repeat(120), overture },
      text,
      "-",
    );
    expect(note).toHaveLength(1000);
    expect(note).toMatch(/^N+…: x{900}\n\(Overture Maps place, not in OSM: 1b7f0a4e-/);
    // no room left for a name at all (an id as long as a link may give): none
    const longId = "a".repeat(64);
    expect(reportNoteText({ lngLat: [7.05, 50.88], name: "N", overture: longId }, text, "-")).toBe(
      `${text}\n(Overture Maps place, not in OSM: ${longId})`,
    );
  });

  it("gives picked hours as a tag, with the old value to compare", () => {
    const labels = {
      hours: "Opening hours",
      before: "Opening hours on the map so far",
      unknown: "Opening hours not known for",
      tags: "Suggested tags",
    };
    const report = {
      lngLat: [13.39, 52.49] as [number, number],
      name: "Curry 36",
      osm: { type: "node" as const, id: 30022140 },
    };
    const hours = {
      value: "Mo-Fr 08:00-18:00; Sa 09:00-13:00",
      before: "Mo-Fr 08:00-17:00",
      unknown: "Sun",
      labels,
    };
    expect(reportNoteText(report, "They open on Saturdays now", "-", hours)).toBe(
      [
        "Curry 36: They open on Saturdays now",
        "Opening hours on the map so far: Mo-Fr 08:00-17:00",
        "Opening hours not known for: Sun",
        "https://www.openstreetmap.org/node/30022140",
        "",
        "Suggested tags:",
        "opening_hours=Mo-Fr 08:00-18:00; Sa 09:00-13:00",
      ].join("\n"),
    );
    // not a word, nothing known before, a place that isn't in OSM
    expect(
      reportNoteText({ lngLat: [13.39, 52.49], name: "Curry 36", overture: "08f1" }, " ", "-", {
        value: "24/7",
        before: "",
        unknown: "",
        labels,
      }),
    ).toBe(
      "Curry 36: Opening hours\n\nSuggested tags:\nopening_hours=24/7\n(Overture Maps place, not in OSM: 08f1)",
    );
    // hours only described in words: the old value is there to compare
    expect(
      reportNoteText({ lngLat: [13.39, 52.49] }, "Closed on Mondays in winter", "-", {
        value: "",
        before: "Apr-Oct Mo-Su 10:00-18:00",
        unknown: "",
        labels,
      }),
    ).toBe(
      "Closed on Mondays in winter\nOpening hours on the map so far: Apr-Oct Mo-Su 10:00-18:00",
    );
  });

  it("names the tag and the object for a menu link", () => {
    expect(
      reportNoteText(
        {
          lngLat: [13.39, 52.49],
          name: "Curry 36",
          osm: { type: "node", id: 30022140 },
          kind: "menu",
        },
        "curry36.de/speisekarte",
        "Link zur Speisekarte",
      ),
    ).toBe(
      "Curry 36: Link zur Speisekarte: https://curry36.de/speisekarte\n" +
        "(website:menu=* https://www.openstreetmap.org/node/30022140)",
    );
    expect(
      reportNoteText(
        { lngLat: [13.39, 52.49], kind: "menu" },
        "https://a.de/m",
        "link to the menu",
      ),
    ).toBe("link to the menu: https://a.de/m\n(website:menu=*)");
  });
});
