import { describe, expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { addPhotoUrl } from "./addPhoto.ts";

const place = (category: string | undefined, osm?: Place["osm"]): Place => ({
  id: "x",
  name: "Apotheke am Neumarkt",
  lngLat: [6.9487454, 50.9369933],
  ...(category ? { category } : {}),
  ...(osm ? { osm } : {}),
});

describe("addPhotoUrl", () => {
  it("opens the object in the MapComplete theme that has a layer for it", () => {
    expect(addPhotoUrl(place("amenity=pharmacy", { type: "node", id: 2563467648 }))).toBe(
      "https://mapcomplete.org/healthcare?z=19&lat=50.936993&lon=6.948745#node/2563467648",
    );
    expect(addPhotoUrl(place("shop=bakery", { type: "way", id: 1 }))).toMatch(
      /\/shops\?.*#way\/1$/,
    );
    expect(addPhotoUrl(place("amenity=pub", { type: "node", id: 2 }))).toMatch(
      /\/cafes_and_pubs\?/,
    );
    expect(addPhotoUrl(place("amenity=fast_food", { type: "node", id: 3 }))).toMatch(/\/food\?/);
    expect(addPhotoUrl(place("tourism=hostel", { type: "node", id: 4 }))).toMatch(/\/hotels\?/);
    expect(addPhotoUrl(place("railway=station", { type: "node", id: 5 }))).toMatch(/\/stations\?/);
  });

  it("gives no link where no theme would open the object", () => {
    expect(addPhotoUrl(place("tourism=museum", { type: "node", id: 633480736 }))).toBeUndefined();
    expect(addPhotoUrl(place("shop=mall", { type: "way", id: 6 }))).toBeUndefined();
    expect(addPhotoUrl(place("amenity=pharmacy"))).toBeUndefined();
    expect(addPhotoUrl(place(undefined, { type: "node", id: 7 }))).toBeUndefined();
  });
});
