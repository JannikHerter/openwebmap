import type { Place } from "../search/photon.ts";

type Estimate = [name: string, low: number, high: number, checked: string, revision: number];

/** Euros for one meal. Adapted from English Wikivoyage contributors (CC BY-SA 4.0).
 * Each revision links to the contributing article. Refresh with Android's MealPrice.kt
 * as described in docs/data-sources/places.md. */
export const mealPrices: Record<string, Estimate> = {
  "node/6710910567": ["China Star", 15, 25, "2025-05-30", 5461330],
  "node/370852067": ["Knödelwirtschaft Nord", 15, 20, "2025-06-16", 5450994],
  "way/249209514": ["Nees", 20, 30, "2026-04-13", 5461871],
  "node/429196023": ["Natusch", 20, 60, "2026-04-15", 5395859],
  "node/11975076598": ["Eatrenalin", 255, 445, "2026-06-30", 5406108],
  "node/2362862727": ["Captain's Finest", 30, 65, "2025-06-05", 5406108],
  "node/7232228596": ["Tante Giulia", 20, 30, "2026-08-28", 5403476],
  "node/1989890233": ["Palermo", 20, 30, "2025-05-13", 5436606],
  "node/409812366": ["Zum Kranz", 25, 45, "2026-04-02", 5353277],
  "node/3740186649": ["Brauhaus Lasser, Biergarten", 12, 40, "2026-04-02", 5353277],
  "way/370350941": ["Brauhaus LASSER, Biergarten", 12, 40, "2026-04-02", 5353277],
  "node/1783242596": ["Ristorante della Bona", 20, 50, "2026-04-25", 5430805],
  "node/1855614678": ["La Torre da Angelo / Turm 33", 20, 30, "2026-04-25", 5430805],
  "node/925348358": ["Maffenbeier", 20, 30, "2026-04-25", 5430805],
  "node/1633040444": ["Landgasthof Seehaus", 15, 30, "2026-04-04", 5414335],
  "node/300501024": ["Frisch's Arlinger Restaurant", 15, 35, "2026-04-04", 5414335],
  "node/3556986055": ["Sternbräu", 20, 30, "2026-09-11", 5431972],
  "node/477935381": ["Alte Zunft", 20, 30, "2026-04-01", 5352355],
  "node/2133006359": ["Stumm's Brauhaus", 20, 40, "2026-04-26", 5431289],
  "node/4161932394": ["Grüner Baum", 20, 40, "2026-04-26", 5431289],
};

/** Search by name may return the same restaurant as a hotel or brewery. The name
 * must still match so a new tenant doesn't inherit the previous estimate. */
export function mealPrice(place: Place, now = Date.now()) {
  if (!place.osm) return;
  const entry = mealPrices[`${place.osm.type}/${place.osm.id}`];
  if (!entry || entry[0] !== place.name) return;
  const [, low, high, checked, revision] = entry;
  // Local calendar days, including the second anniversary of the listing check.
  const day = new Date(`${checked}T00:00:00`);
  if (now < day.getTime()) return;
  day.setFullYear(day.getFullYear() + 2);
  day.setDate(day.getDate() + 1);
  if (now >= day.getTime()) return;
  return {
    low,
    high,
    year: checked.slice(0, 4),
    url: `https://en.wikivoyage.org/wiki/Special:PermanentLink/${revision}#Eat`,
  };
}
