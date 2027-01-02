import type { ImagerySourcesResponse } from "@openwebmap/shared";
import { licenseParts } from "@openwebmap/shared/licenses";
import type { Map as MapLibreMap } from "maplibre-gl";
import { withTimeout } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import {
  GROUND_FROM,
  GROUND_LAYER,
  IMAGERY_FROM,
  IMAGERY_SOURCE,
  imageryPublishers,
} from "../map/style.ts";

/**
 * The credits under the printed picture of a route. On paper nobody can click a link, so its
 * address is written out: OpenStreetMap asks for that in print, CC BY for its licence's address.
 */

/** How long the printout waits for the publishers of the aerial photos. */
const PUBLISHERS_MS = 3000;

/** What MapLibre's own credit says right now: it follows the sources the drawn zoom uses. */
export function mapCredit(map: MapLibreMap): Node[] {
  const credit = map.getContainer().querySelector(".maplibregl-ctrl-attrib-inner");
  return credit?.textContent ? [...credit.cloneNode(true).childNodes] : [];
}

/**
 * The credit lines of the aerial photos in the map's present view: none without photos,
 * undefined if they can't be had. `tilted` as in places' sourcesInView: the view mixes zooms.
 */
export async function photoCredits(
  map: MapLibreMap,
  tilted: boolean,
): Promise<string[] | undefined> {
  const ground = !!map.getLayer(GROUND_LAYER);
  if (!map.getSource(IMAGERY_SOURCE) || map.getZoom() < (ground ? GROUND_FROM : IMAGERY_FROM))
    return [];
  try {
    const res = await fetch(imageryPublishers(map, ground, tilted), {
      signal: withTimeout(undefined, PUBLISHERS_MS),
    });
    if (!res.ok) return undefined;
    return ((await res.json()) as ImagerySourcesResponse).sources.map((s) => s.attribution);
  } catch {
    return undefined;
  }
}

/** The caption: the map's credit, then the photos'. Each address is written out once. */
export function creditCaption(ofMap: Node[], photos: string[]): HTMLElement {
  const caption = document.createElement("figcaption");
  caption.append(...ofMap);
  if (photos.length) {
    const line = document.createElement("div");
    line.append(`${t("imageryCredit")}: `);
    photos.forEach((attribution, i) => {
      if (i) line.append(" · ");
      for (const part of licenseParts(attribution)) {
        if (typeof part === "string") line.append(part);
        else
          line.append(
            Object.assign(document.createElement("a"), { href: part.url, textContent: part.text }),
          );
      }
    });
    caption.append(line);
  }
  const written = new Set<string>();
  for (const link of caption.querySelectorAll("a")) {
    if (written.has(link.href)) continue;
    written.add(link.href);
    // of its own direction: an address stays readable in an Arabic line
    const address = document.createElement("bdi");
    address.textContent = `[${link.href.replace(/^https?:\/\//, "")}]`;
    link.after(" ", address);
  }
  return caption;
}
