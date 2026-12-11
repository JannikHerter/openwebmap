import { readFileSync } from "node:fs";
import { join } from "node:path";
import { describe, expect, it } from "vitest";
import { parseBfeData, parseBfeStatus, withStates } from "../src/charging/bfe.ts";

// hand-written in the structure of the SFOE's OICP files (the terms ask before commercial reuse)
const read = (name: string) => readFileSync(join(import.meta.dirname, "fixtures", name));

describe("Swiss charging points (BFE, OICP)", () => {
  const sites = parseBfeData(read("bfe-data.json"));

  it("groups charge points into sites and leaves out private ones and those without a position", () => {
    expect(sites.map((s) => s.location.id)).toEqual([
      "bfe:CH*EXA@8.53512,47.37524",
      "bfe:CH*EXB@6.14320,46.20440",
    ]);
    const [zurich, geneva] = sites;
    expect(zurich?.location).toMatchObject({
      lngLat: [8.535116, 47.375245],
      name: "Parkhaus Beispiel",
      operator: "Example Energie AG",
      address: "Beispielgasse 1, 8001 Zürich",
      source: "bfe",
      connectors: [
        { plug: "ccs", powerKw: 150, dc: true, total: 1 },
        { plug: "type2", powerKw: 22, dc: false, total: 2 },
      ],
    });
    // power from amperage and voltage when the file has none
    expect(geneva?.location.connectors).toEqual([
      { plug: "type2", powerKw: 3.7, dc: false, total: 1 },
    ]);
    expect(geneva?.location.name).toBe("Exemple");
  });

  it("counts free charge points; a group with only unknown states shows no count", () => {
    const states = parseBfeStatus(read("bfe-status.json"));
    expect(states.get("CH*EXA*E1002")).toBe("Occupied");
    const [zurich, geneva] = withStates(sites, states);
    expect(zurich?.connectors.map((c) => c.available)).toEqual([undefined, 1]);
    expect(geneva?.connectors.map((c) => c.available)).toEqual([0]);
    // the parsed sites stay without states (the next status poll starts from them)
    expect(sites[0]?.location.connectors[1]?.available).toBeUndefined();
  });
});
