import { useMemo, useState } from "react";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { placeAccessibility } from "./accessibility.ts";
import type { Inside } from "./inside.ts";

const FIRST = 3;

export function PlaceAccessibility({ place, inside }: { place: Place; inside: Inside | null }) {
  const dispatch = useDispatch();
  const [all, setAll] = useState(false);
  const access = useMemo(() => placeAccessibility(place, inside?.places ?? []), [place, inside]);
  if (!access) return null;
  const { wheelchair, description, toilets, accessibleToiletsInside: facilities } = access;
  return (
    <section className="place-accessibility" aria-labelledby="accessibility-heading">
      <Icon name="wheelchair" />
      <div>
        <h3 id="accessibility-heading">{t("accessibility")}</h3>
        {wheelchair ? (
          <div>
            {t("wheelchair")}: {t(wheelchair)}
          </div>
        ) : null}
        {description ? <div dir="auto">{description}</div> : null}
        {toilets ? (
          <div>
            {t("toiletAccess")}: {t(toilets)}
          </div>
        ) : null}
        {(all ? facilities : facilities.slice(0, FIRST)).map((p) => (
          <button
            type="button"
            className="link-button"
            key={p.id}
            onClick={() => dispatch({ type: "showPlace", place: p })}
          >
            {t("accessibleToiletAt", { place: p.name })}
          </button>
        ))}
        {facilities.length > FIRST ? (
          <button
            type="button"
            className="link-button"
            aria-expanded={all}
            aria-describedby="accessibility-heading"
            onClick={() => setAll(!all)}
          >
            {all ? t("showFewer") : t("viewAllN", { n: facilities.length })}
          </button>
        ) : null}
      </div>
    </section>
  );
}
