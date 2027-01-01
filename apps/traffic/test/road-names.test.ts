import { describe, expect, it } from "vitest";
import { contradicts } from "../src/road-names.ts";
import { closureEdges, type NdwClosure } from "../src/sources/ndw-closures.ts";
import type { MatchedEdge, MatchResult } from "../src/valhalla.ts";

/** What the feeds say and what the matched road is called, both real (25 December 2026). */
describe("contradicts", () => {
  it.each([
    ["Rathausstraße, Markkleeberg", "Hohe Straße"],
    ["Müdisdorfer Straße, Brand-Erbisdorf", "Brandsteig"],
    ["Gemeindestraße Schandauer Straße, 01824 Königstein", "Alte Gohrischer Straße"],
    ["Mottelerstraße, Zwickau", "Marktsteig"],
    ["Beckerstraße, Dresden", "Traugoth-Schmiedgen-Straße"],
    ["Ratzeburg, Albsfelder Weg, Ertüchtigung der Bahnstrecke", "Alter Postweg"],
    ["Luisenstraße (Mitte)", "Margarete-Steffin-Straße"],
    // an initial alone is no name, a road's number no initial
    ["Rathausstraße, X, S 46", "Schulstraße"],
    ["Rathausstraße, S. Str.", "Schulstraße"],
    // short names with one letter's difference are two streets
    ["Bergstraße, Zwickau", "Burgstraße"],
    ["Ringstr.", "Ringweg"],
  ])("%s is not %s", (text, name) => expect(contradicts({ text }, [[name]])).toBe(true));

  it.each([
    ["Siehdichfuerer Strasse, Neustadt", "Siehdichfürer Straße"],
    ["Feld-/Wirtschaftsweg westliche Martin-Niemöller-Str.", "Verlängerte Martin-Niemöller-Straße"],
    ["div.Strassen (Moorchausee, Mittelweg, Denkmalsweg)", "Moorchaussee"],
    ["Wurzener Straße", "Wurzner Straße"],
    ["Dorfstr.", "Alte Dorfstraße"],
    ["E.-Thälmann-Str.", "Ernst-Thälmann-Straße"],
    ["Schildhornstraße/Joachim-Tiburtius-Brücke (Steglitz)", "Joachim-Tiburtius-Brücke"],
    ["Osterholz-Am Schloss", "Am Schloß"],
    ["Leipzigerstr.", "Leipziger Straße"],
    ["Bahnhof-Straße", "Bahnhofstraße"],
    ["Töpfer Weg", "Töpferweg"],
    ["Töpferweg", "Töpfer Weg"],
    ["div. Straßen, Zwickau", "Marktsteig"],
    ["diverse Gemeindestraßen", "Marktsteig"],
    ["Rathausstraße", "E 55"],
    ["S 46, Zwickau", "S 46"],
  ])("%s may be %s", (text, name) => expect(contradicts({ text }, [[name]])).toBe(false));

  it("goes by the number first", () => {
    const text = "Dresdner Straße";
    expect(contradicts({ number: "S245", text }, [["Ziegenberg", "S 245"]])).toBe(false);
    expect(contradicts({ number: "S245", text }, [["Dresdner Straße", "S 246"]])).toBe(true);
    expect(contradicts({ number: "S245", text }, [["Ziegenberg"]])).toBe(true);
    expect(contradicts({ number: "S245" }, [["Ziegenberg"]])).toBe(false);
    expect(contradicts({ number: "L30" }, [["B 1"], ["L 30n"]])).toBe(false);
    expect(contradicts({ number: "A7" }, [["E 45"]])).toBe(false);
  });

  it("takes the right class of road for the number that is missing", () => {
    const road = { letter: "S", text: "Staudnitzstraße, Parthenstein" };
    expect(contradicts(road, [["Dorfstraße", "S 45"], ["S 45"]])).toBe(false);
    expect(contradicts(road, [["Dorfstraße", "K 8363"]])).toBe(true);
  });

  it("lets one edge with the name speak for the line, and says nothing without names", () => {
    const text = "Jahnstraße";
    expect(contradicts({ text }, [["Ziegelweg"], [], ["Jahnstraße"]])).toBe(false);
    expect(contradicts({ text }, [[], []])).toBe(false);
    expect(contradicts({}, [["Ziegelweg"]])).toBe(false);
  });
});

describe("closureEdges with the road's name", () => {
  const line: NdwClosure["lines"][number] = [
    [13, 51],
    [13.002, 51],
  ];
  const closure = (road?: NdwClosure["road"]): NdwClosure => ({
    event: {
      id: "x:1",
      source: "saxony",
      kind: "closure",
      title: "",
      description: [],
      active: true,
      blocking: true,
      geometry: { type: "LineString", coordinates: line },
      updatedAt: "2026-12-25T00:00:00Z",
    },
    lines: [line],
    rampOnly: false,
    ...(road ? { road } : {}),
  });
  const matcher = (edge: Partial<MatchedEdge>) => {
    const asked: unknown[] = [];
    const match = async (req: { options?: unknown }): Promise<MatchResult> => {
      asked.push(req.options);
      const all = { id: 1, wayId: 1, lengthM: 140, speedKph: 50 };
      const edges = [{ ...all, beginShapeIndex: 0, endShapeIndex: 1, ...edge }];
      return { edges, shape: line, lengthM: 140 };
    };
    return { match, asked };
  };

  it("closes nothing on another road, and asks for names only where the feed has one", async () => {
    const other = matcher({ names: ["Ziegenberg"] });
    const event = closure({ text: "Dresdner Straße" });
    const { edges } = await closureEdges(event, other, { maxSnapM: 12 });
    expect([edges.size, event.event.closedRoads]).toEqual([0, undefined]);
    expect(other.asked).toEqual([{ names: true }, { names: true }]);

    const plain = matcher({});
    expect((await closureEdges(closure(), plain, { maxSnapM: 12 })).edges.size).toBeGreaterThan(0);
    expect(plain.asked).toEqual([undefined, undefined]);
  });

  it("doesn't go by the number of a slip road, which can be either road's", async () => {
    const ramp = matcher({ names: ["B 294"], use: "ramp" });
    expect((await closureEdges(closure({ number: "B3" }), ramp)).edges.size).toBeGreaterThan(0);
    expect((await closureEdges(closure({ number: "B294" }), ramp)).edges.size).toBeGreaterThan(0);
    const road = matcher({ names: ["B 294"], use: "road" });
    expect((await closureEdges(closure({ number: "B3" }), road)).edges.size).toBe(0);
  });
});
