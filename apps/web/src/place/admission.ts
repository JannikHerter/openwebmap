import type { Place } from "../search/photon.ts";
import { webUrl } from "./attributes.ts";

// Keep in sync with Android's core/place/Admission.kt. Elsewhere a fee can be for
// parking, a bed, a toilet, etc.
const ATTRACTION = /^tourism=(zoo|aquarium|museum|gallery|theme_park|attraction)$/;
const PRICE = /^[1-9][0-9]{0,3}(?:\.[0-9]{1,2})? (?:EUR|CHF)$/;

type FeeLabel = "admissionFree" | "admissionPaid" | "admissionVariable";

function feeLabel(tags: Record<string, string>): FeeLabel | undefined {
  if ("fee:conditional" in tags || "charge:conditional" in tags) return "admissionVariable";
  if (tags.fee === "yes") return "admissionPaid";
  if (tags.fee === "no" && !("charge" in tags)) return "admissionFree";
  return undefined;
}

/** Mapped tickets, else the venue's own website, where its prices are. Mappers add both, so the
 * text names the site and never calls it official. */
function link(tags: Record<string, string>, label: FeeLabel | undefined) {
  const tickets = webUrl(tags["website:booking"]) ?? webUrl(tags["reservation:website"]);
  const url =
    tickets ??
    (label && label !== "admissionFree"
      ? (webUrl(tags.website) ?? webUrl(tags["contact:website"]))
      : undefined);
  if (!url) return;
  const site = url.replace(/^https?:\/\/(www\.)?/i, "").replace(/[/?#].*$/, "");
  return { label: tickets ? ("ticketsAt" as const) : ("checkPrices" as const), url, site };
}

export function admission({ osm, tags, category }: Place) {
  if (!osm || !tags || !ATTRACTION.test(category ?? "")) return;
  const label = feeLabel(tags);
  const to = link(tags, label);
  if (!label && !to) return;
  // Never strip a unit, range or concession, or quote the base price without its conditions.
  const charge =
    label === "admissionPaid" && tags.charge && PRICE.test(tags.charge) ? tags.charge : undefined;
  return { label, charge, link: to };
}
