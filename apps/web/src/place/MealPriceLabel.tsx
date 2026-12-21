import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { LicensedText } from "../ui/LicensedText.tsx";
import { mealPrice } from "./mealPrice.ts";

/** Keep result rows a single tap target. The card links to the revision and licence. */
export function MealPriceLabel({ place, card }: { place: Place; card?: boolean }) {
  const price = mealPrice(place);
  if (!price) return null;
  const label = t("mealForOne", { range: `${price.low}–${price.high}` });
  const source = <bdi>Wikivoyage {price.year}</bdi>;
  return card ? (
    <p className="meal-price">
      {label}
      <small>
        <a href={price.url} target="_blank" rel="noopener noreferrer">
          {source}
        </a>{" "}
        · <LicensedText text="CC BY-SA 4.0" />
      </small>
    </p>
  ) : (
    <span className="meal-price">
      {label} <small>· {source}</small>
    </span>
  );
}
