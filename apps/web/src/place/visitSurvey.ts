import type { Place } from "../search/photon.ts";

/** The two zoos reported the same mean in their exit survey (docs/data-sources/places.md).
 * Mirrored by Android's core/place/VisitSurvey.kt. */
export function visitSurvey(place: Place) {
  if (place.category !== "tourism=zoo") return;
  const id = place.tags?.wikidata;
  if (id !== "Q154828" && id !== "Q702771") return;
  return {
    averageMinutes: 220,
    year: 2024,
    source: id === "Q154828" ? "Zoo Berlin" : "Tierpark Berlin",
    url: "https://www.zoo-berlin.de/fileadmin/zoo-berlin/downloads/Investor_Relations/Geschaeftsberichte/ZOO-TIERPARK-Jahresbericht2024.pdf#page=68",
  };
}
