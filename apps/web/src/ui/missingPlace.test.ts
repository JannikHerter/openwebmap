import { describe, expect, it } from "vitest";
import {
  MISSING_KINDS,
  MISSING_MAX,
  type MissingKind,
  missingPlaceNoteText,
  missingPlaceProblem,
  parsePhone,
  parseWebsite,
} from "./missingPlace.ts";

const labels = {
  title: "Missing place",
  kind: "Kind",
  hours: "Opening hours",
  unknown: "Opening hours not known for",
  tags: "Suggested tags",
};
const kind = (id: string): MissingKind => {
  const found = MISSING_KINDS.find((k) => k.id === id);
  if (!found) throw new Error(id);
  return found;
};

describe("missingPlaceNoteText", () => {
  it("says what the user told and suggests the tags", () => {
    expect(
      missingPlaceNoteText(
        {
          name: " Physio  Müller ",
          kind: kind("physiotherapist"),
          hours: "Mo–Fr 8–18 Uhr",
          website: "physio-mueller.de",
          phone: "+49 221 123456",
          note: "2nd floor, entrance in the courtyard",
        },
        labels,
      ),
    ).toBe(
      [
        "Missing place: Physio Müller",
        "Kind: Physiotherapist",
        "Opening hours: Mo–Fr 8–18 Uhr",
        "2nd floor, entrance in the courtyard",
        "",
        "Suggested tags:",
        "name=Physio Müller",
        "healthcare=physiotherapist",
        "website=https://physio-mueller.de/",
        "phone=+49 221 123456",
      ].join("\n"),
    );
  });

  it("leaves out what wasn't given, and a kind without tags", () => {
    expect(
      missingPlaceNoteText(
        { name: "Repair café", kind: kind("other"), note: "Repair café" },
        labels,
      ),
    ).toBe("Missing place: Repair café\nRepair café\n\nSuggested tags:\nname=Repair café");
    expect(missingPlaceNoteText({ name: "Dr. Kaya", kind: kind("doctor") }, labels)).toBe(
      "Missing place: Dr. Kaya\nKind: Doctor's practice\n\nSuggested tags:\nname=Dr. Kaya\namenity=doctors\nhealthcare=doctor",
    );
  });

  it("suggests picked hours as a tag, beside what was typed about them", () => {
    expect(
      missingPlaceNoteText(
        {
          name: "Bäcker Peter",
          kind: kind("bakery"),
          hours: "closed in August",
          picked: { value: "Mo-Fr 08:00-18:00", unknown: "Sat, Sun" },
        },
        labels,
      ),
    ).toBe(
      [
        "Missing place: Bäcker Peter",
        "Kind: Bakery",
        "Opening hours: closed in August",
        "Opening hours not known for: Sat, Sun",
        "",
        "Suggested tags:",
        "name=Bäcker Peter",
        "shop=bakery",
        "opening_hours=Mo-Fr 08:00-18:00",
      ].join("\n"),
    );
  });

  it("keeps a typed line break out of the tags", () => {
    const text = missingPlaceNoteText({ name: "A\nshop=no", kind: kind("bakery") }, labels);
    expect(text).toContain("name=A shop=no\nshop=bakery");
  });

  it("fits the service's 1000 characters with every field full", () => {
    const text = missingPlaceNoteText(
      {
        name: "N".repeat(MISSING_MAX.name),
        kind: kind("physiotherapist"),
        hours: "H".repeat(MISSING_MAX.hours),
        website: `example.com/${"w".repeat(MISSING_MAX.website - 21)}`,
        phone: "1".repeat(MISSING_MAX.phone),
        note: "x".repeat(MISSING_MAX.note),
      },
      labels,
    );
    expect(text).toContain("website=https://example.com/");
    // the service adds "#OpenWebMap" itself and takes at most 1000
    expect(text.length).toBeLessThanOrEqual(1000);
  });
});

describe("missingPlaceProblem", () => {
  it("names what is missing or wrong", () => {
    expect(missingPlaceProblem({})).toBe("name");
    expect(missingPlaceProblem({ name: "Bäcker Peter" })).toBe("kind");
    expect(missingPlaceProblem({ name: "Bäcker Peter", kind: kind("bakery") })).toBeUndefined();
    expect(missingPlaceProblem({ name: "Something", kind: kind("other") })).toBe("note");
    expect(
      missingPlaceProblem({ name: "Bäcker Peter", kind: kind("bakery"), website: "nope" }),
    ).toBe("website");
    expect(missingPlaceProblem({ name: "Bäcker Peter", kind: kind("bakery"), phone: "call" })).toBe(
      "phone",
    );
  });
});

describe("parsePhone / parseWebsite", () => {
  it("takes numbers with the usual separators", () => {
    expect(parsePhone(" 0221 / 12 34-56 ")).toBe("0221 / 12 34-56");
    expect(parsePhone("+49 (221) 123456")).toBe("+49 (221) 123456");
    expect(parsePhone("1234")).toBeUndefined();
    expect(parsePhone("call me")).toBeUndefined();
  });

  it("takes web addresses, not words", () => {
    expect(parseWebsite("www.example.com")).toBe("https://www.example.com/");
    expect(parseWebsite("example")).toBeUndefined();
    expect(parseWebsite(`example.com/${"a".repeat(200)}`)).toBeUndefined();
    // an e-mail address or a login is no website, and never goes into a public note
    expect(parseWebsite("jane@example.com")).toBeUndefined();
    expect(parseWebsite("https://jane:secret@example.com/")).toBeUndefined();
    expect(parseWebsite("example.com/@team")).toBe("https://example.com/@team");
  });
});

describe("MISSING_KINDS", () => {
  it("has unique ids and ends with a kind without tags", () => {
    expect(new Set(MISSING_KINDS.map((k) => k.id)).size).toBe(MISSING_KINDS.length);
    expect(MISSING_KINDS.at(-1)?.tags).toEqual([]);
  });
});
