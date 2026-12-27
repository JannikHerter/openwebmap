import { createPropertyExpression, latest } from "@maplibre/maplibre-gl-style-spec";
import { describe, expect, it } from "vitest";
import { nativeStyle, STYLES } from "../../../scripts/export-native-style.ts";
import { buildStyle } from "../style.ts";

type Props = Record<string, string>;
type Layers = { id: string; layout?: Record<string, unknown> }[];

const layersOf = (lang: string, localNames?: boolean): Layers =>
  buildStyle({
    dark: false,
    base: "map",
    terrain: false,
    terrain3d: false,
    origin: "https://owm.test",
    lang,
    ...(localNames === undefined ? {} : { localNames }),
  }).layers as Layers;

/** What a label says, and the size of each part. */
function label(layers: Layers, id: string, properties: Props, zoom: number) {
  const field = layers.find((l) => l.id === id)?.layout?.["text-field"];
  const parsed = createPropertyExpression(
    field,
    "text-field",
    latest.layout_symbol["text-field"] as never,
  ) as unknown as {
    result: string;
    value: { evaluate(g: object, f: object): { sections: { text: string; scale?: number }[] } };
  };
  expect(parsed.result).toBe("success");
  const { sections } = parsed.value.evaluate({ zoom }, { type: "Point", properties });
  return sections.map((s) => (s.scale ? [s.text, s.scale] : s.text));
}

const athens = { name: "Αθήνα", script: "Greek", "name:en": "Athens", "name:de": "Athen" };
const cologne = { name: "Köln", "name:en": "Cologne", "name:ar": "كولونيا" };
const both = (translated: string, local: string) => [translated, [`\n${local}`, 0.8]];

describe("the local name under the translated one", () => {
  const de = layersOf("de");

  it("towns have it from zoom 8, in our language or else in English", () => {
    expect(label(de, "places_locality", athens, 8)).toEqual(both("Athen", "Αθήνα"));
    expect(label(de, "places_locality", athens, 7)).toEqual(["Athen"]);
    const { "name:de": _, ...untranslated } = athens;
    expect(label(de, "places_locality", untranslated, 12)).toEqual(both("Athens", "Αθήνα"));
  });

  it("a name is never there twice, and Latin letters need no second one", () => {
    const local = { name: "Χαυτεία", script: "Greek" };
    expect(label(de, "places_locality", local, 14)).toEqual(["Χαυτεία"]);
    expect(label(layersOf("en"), "places_locality", cologne, 10)).toEqual(["Cologne"]);
  });

  it("stations have it, other places and nameless ones don't", () => {
    expect(label(de, "pois", { ...athens, kind: "station" }, 14)).toEqual(both("Athen", "Αθήνα"));
    expect(label(de, "pois", { ...athens, kind: "museum" }, 17)).toEqual(["Athen"]);
    expect(label(de, "pois", { ...athens, kind: "bus_stop" }, 17)).toEqual(["Athen"]);
    expect(label(layersOf("ar"), "pois", { kind: "station" }, 17)).toEqual([""]);
  });

  it("in Arabic, Latin names are the foreign ones", () => {
    const ar = layersOf("ar");
    expect(label(ar, "places_locality", cologne, 10)).toEqual(both("كولونيا", "Köln"));
    expect(label(ar, "places_locality", { name: "Hürth" }, 10)).toEqual(["Hürth"]);
  });

  it("can be switched off", () => {
    const off = layersOf("de", false);
    expect(label(off, "places_locality", athens, 12)).toEqual(["Athen"]);
    expect(label(off, "pois", { ...athens, kind: "station" }, 14)).toEqual(["Athen"]);
  });

  it("the Android app fills in the switch", () => {
    for (const [on, expected] of [
      ["true", both("Athen", "Αθήνα")],
      ["false", ["Athen"]],
    ] as const) {
      const style = nativeStyle(STYLES.satellite as never)
        .replaceAll("name:xx", "name:de")
        .replaceAll('"owm:local-names"', on);
      const { layers } = JSON.parse(style) as { layers: Layers };
      expect(label(layers, "places_locality", athens, 12)).toEqual(expected);
      expect(label(layers, "pois", { ...athens, kind: "station" }, 14)).toEqual(expected);
    }
  });
});
