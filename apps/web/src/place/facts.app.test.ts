// @vitest-environment page
import type { PlaceFact, PlaceMediaResponse } from "@openwebmap/shared";
import { expect, test } from "vitest";
import { openApp, screen, waitFor } from "../test/app.tsx";

const place = (key: string, value: string, name: string, extra: Record<string, string>) => ({
  type: "FeatureCollection",
  features: [
    {
      geometry: { type: "Point", coordinates: [2.2945, 48.8583] },
      properties: { osm_type: "W", osm_id: 5013364, osm_key: key, osm_value: value, name, extra },
    },
  ],
});
const LINK = "/?place=2.2945,48.8583&osm=w5013364&name=";
const url = "https://www.wikidata.org/wiki/Q243";
const media = (items: PlaceFact[]) =>
  ({ photos: [], facts: { items, url } }) satisfies PlaceMediaResponse;

test("a sight's card shows how high, how old and by whom, in the user's units", async () => {
  const routes = {
    "/api/search/*": place("man_made", "tower", "Eiffel Tower", { wikidata: "Q243" }),
    "/api/places/v1/media": media([
      { id: "height", value: 330 },
      { id: "began", value: 13, precision: "century" },
      { id: "architect", text: "Stephen Sauvestre" },
      // of a newer service
      { id: "colour" as never, text: "brown" },
    ]),
  };
  const facts = async (stored: Record<string, string>) => {
    const { $, asked } = await openApp(`${LINK}Eiffel+Tower`, { stored, routes });
    await waitFor(() => expect($(".place-facts dd")).toBeTruthy());
    expect(asked("/api/places/v1/media").at(-1)?.searchParams.get("cat")).toBe("man_made=tower");
    return $(".place-facts dl")?.textContent;
  };
  expect(await facts({})).toBe("Height330 mDates from13th centuryArchitectStephen Sauvestre");
  expect(screen.getByRole<HTMLAnchorElement>("link", { name: "Wikidata" }).href).toBe(url);
  expect(await facts({ distanceUnits: "miles", language: "de" })).toBe(
    "Höhe1.083 ftEntstanden13. JahrhundertArchitekturStephen Sauvestre",
  );
});

test("a peak's elevation comes from OpenStreetMap, without Wikidata too", async () => {
  const { $ } = await openApp(`${LINK}Zugspitze`, {
    routes: {
      "/api/search/*": place("natural", "peak", "Zugspitze", { ele: "2962" }),
      // Wikidata's isn't shown, so its link isn't either
      "/api/places/v1/media": media([{ id: "elevation", value: 2950 }]),
    },
  });
  await waitFor(() =>
    expect($(".place-facts")?.textContent?.replace(/\s/g, " ")).toBe("Elevation2,962 m"),
  );
});
