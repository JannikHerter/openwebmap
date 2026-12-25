import { useEffect, useMemo } from "react";
import { language, t } from "../lib/i18n.ts";
import { useDark } from "../lib/theme.ts";
import { labelText } from "../map/basemap/layers.ts";
import { useMapLayers } from "../map/layers.ts";
import { useThemeLayers, useThemeState } from "../map/theme.ts";
import { type Describe, describeTheme } from "../map/themeTap.ts";
import { kindLabel } from "../place/osmLabels.ts";
import { TRAILS, trailLayers } from "./style.ts";

/** The popup's text for a path or place of the tiles (scripts/data/trails.ts has the properties). */
export const describe: Describe = (p) => {
  const facts = (...list: unknown[]) => list.filter(Boolean).join(" · ");
  if (p.kind) {
    const kind = p.spring ? t("trailSpring") : (kindLabel(`amenity=${p.kind}`) ?? "");
    const name = p.name ? String(p.name) : kind;
    return { name, kind: facts(p.name && kind, p.seasonal && t("trailSeasonal")) };
  }
  const n = Number(p.grade);
  const grade = n && `T${n} · ${t(`sac${n as 1 | 2 | 3 | 4 | 5 | 6}`)}`;
  const ferrata = p.ferrata && t("trailFerrata");
  return {
    name: String(p.name ?? (ferrata || grade)),
    kind: facts(
      p.name && ferrata,
      p.scale,
      ferrata && grade,
      p.ropes && t("trailRopes"),
      p.faint && t("trailFaint"),
      p.closed && t("trailClosed"),
    ),
    note: ferrata || p.ropes || n > 2 ? t("trailExposed") : undefined,
  };
};

/**
 * How hard paths are, huts, shelters and drinking water from our own tiles
 * (docs/data-sources/trails.md), on the map of the signed hiking routes. Their legend is in that
 * map's card (map/MapLegends.tsx).
 */
export function TrailLayer() {
  const [{ base }] = useMapLayers();
  const theme = useDark();
  // over photos the light lines read best
  const dark = theme || base === "satellite";
  const [missing] = useThemeState(TRAILS);
  useEffect(() => describeTheme(TRAILS.source, describe), []);
  useThemeLayers(
    TRAILS,
    useMemo(() => trailLayers(dark, labelText(language)), [dark]),
    !missing,
  );
  return null;
}
