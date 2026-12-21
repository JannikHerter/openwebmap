import type { Place } from "../search/photon.ts";
import { menuUrl, servesFood, webUrl } from "./osmLabels.ts";

interface CardMenu {
  url: string;
  pdfPages?: Record<string, number>;
  chain?: boolean;
}

/** Verified links only. Keep the Android port (core/place/CardMenu.kt) and PDF index in sync. */
export function cardMenu(place: Place): CardMenu | undefined {
  const tags = place.tags ?? {};
  const mapped = menuUrl(tags);
  if (mapped) return { url: mapped };
  if (!servesFood(place.category)) return;

  // Rathausstraße 5, Berlin. A new tenant may take over the same node.
  if (place.osm?.type === "node" && place.osm.id === 437190321 && place.name === "Piazza Rossa") {
    return {
      url: "https://piazzarossa.de/wp-content/uploads/2026/03/Speisekarte-Piazza-Rossa-02.03.26.pdf",
      pdfPages: { Pasta: 3, Pizza: 4 },
    };
  }

  if (place.country !== "de") return;
  const website = webUrl(tags.website ?? tags["contact:website"]);
  if (!website) return;
  let host: string;
  try {
    host = new URL(website).hostname.replace(/^www\./, "");
  } catch {
    return;
  }
  if (host === "losteria.net" || host === "losteria.de")
    return { url: "https://losteria.net/de/speisekarte/", chain: true };
  if (host === "dominos.de") return { url: "https://www.dominos.de/speisekarte", chain: true };
}
