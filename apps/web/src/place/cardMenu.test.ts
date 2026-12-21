import { expect, it } from "vitest";
import type { Place } from "../search/photon.ts";
import { cardMenu } from "./cardMenu.ts";

const berlin: Place = {
  id: "N437190321",
  name: "Piazza Rossa",
  lngLat: [13.409291, 52.5190043],
  category: "amenity=restaurant",
  osm: { type: "node", id: 437190321 },
  country: "de",
};

it("keeps the PDF sections specific to the venue and edition", () => {
  expect(cardMenu(berlin)?.pdfPages).toEqual({ Pasta: 3, Pizza: 4 });
  expect(cardMenu({ ...berlin, osm: { type: "way", id: 437190321 } })).toBeUndefined();
  expect(cardMenu({ ...berlin, name: "New tenant" })).toBeUndefined();
  expect(cardMenu({ ...berlin, tags: { "website:menu": "piazzarossa.de/new.pdf" } })).toEqual({
    url: "https://piazzarossa.de/new.pdf",
  });
});

it("uses the chain menu only for its own host and country when no branch menu is mapped", () => {
  const branch: Place = {
    id: "N5534476038",
    name: "L'Osteria",
    lngLat: [13.409, 52.524],
    category: "amenity=restaurant",
    country: "de",
    tags: {
      "contact:website": "https://losteria.net/de/restaurants/restaurant/berlin-memhardstrasse/",
    },
  };
  expect(cardMenu(branch)).toEqual({ url: "https://losteria.net/de/speisekarte/", chain: true });
  expect(cardMenu({ ...branch, country: "at" })).toBeUndefined();
  expect(
    cardMenu({ ...branch, tags: { website: "https://losteria.net.example.org/" } }),
  ).toBeUndefined();
  const tags = { ...branch.tags, "website:menu": "https://example.org/local" };
  expect(cardMenu({ ...branch, tags })).toEqual({ url: "https://example.org/local" });
});
