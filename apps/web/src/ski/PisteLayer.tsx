import { useEffect, useMemo } from "react";
import { formatDuration } from "../lib/format.ts";
import { type MessageKey, t } from "../lib/i18n.ts";
import { useDark } from "../lib/theme.ts";
import { useDrawnState, useWholeZoom } from "../map/layerState.ts";
import { useMapLayers } from "../map/layers.ts";
import { useMap } from "../map/MapView.tsx";
import { useThemeLayers, useThemeState } from "../map/theme.ts";
import { type Describe, describeTheme } from "../map/themeTap.ts";
import { useAppState } from "../state.tsx";
import { LayerLegend } from "../ui/LayerLegend.tsx";
import { LegendKey } from "../ui/LegendKey.tsx";
import { liftLayers, PISTE_LEGEND, PISTES, pisteLayers } from "./style.ts";

const KINDS: Record<string, MessageKey> = {
  downhill: "pisteDownhill",
  nordic: "pisteNordic",
  sled: "pisteSled",
  hike: "pisteHike",
  offpiste: "pisteOffpiste",
  skitour: "pisteSkitour",
  connection: "pisteConnection",
  park: "pistePark",
  play: "pistePlay",
  cable_car: "liftCableCar",
  gondola: "liftGondola",
  mixed_lift: "liftMixed",
  chair_lift: "liftChair",
  funicular: "liftFunicular",
  drag_lift: "liftDrag",
  magic_carpet: "liftCarpet",
};
const LEVELS = ["pisteNovice", "pisteEasy", "pisteIntermediate", "pisteAdvanced"] as const;
const STYLES: Record<string, MessageKey> = {
  classic: "pisteClassic",
  skating: "pisteSkating",
  both: "pisteBothStyles",
};

/** The popup's text for a piste or lift of the tiles (scripts/data/pistes.ts has the properties). */
export const describe: Describe = (p) => {
  const kind = t(KINDS[String(p.kind)] ?? "pisteDownhill");
  const lift = /lift|car|gondola|funicular/.test(String(p.kind));
  const unsecured = p.kind === "offpiste" || p.kind === "skitour";
  const level = p.novice ? "pisteNovice" : LEVELS[Number(p.level) - 1];
  const graded = p.kind === "downhill" || p.kind === "nordic";
  const facts = [
    kind,
    // (a tour's difficulty is measured otherwise)
    unsecured ? undefined : level ? t(level) : graded ? t("pisteUnknown") : undefined,
    p.ungroomed && t("pisteUngroomed"),
    p.style && t(STYLES[String(p.style)] ?? "pisteClassic"),
    p.lit && t("pisteLit"),
    p.seats && t("liftSeats", { n: Number(p.seats) }),
    p.minutes && formatDuration(Number(p.minutes) * 60),
    p.winter && t("liftWinter"),
  ].filter(Boolean);
  return {
    name: [p.ref, p.name].filter(Boolean).join(" ") || kind,
    kind: facts.slice(p.ref || p.name ? 0 : 1).join(" · "),
    note: t(lift ? "liftNote" : unsecured ? "pisteUnsecured" : "pisteNote"),
  };
};

/**
 * Ski pistes and lifts from our own tiles (docs/data-sources/pistes.md), and on the hiking map the
 * lifts that carry people on foot. Where they are is all it knows, and the card says so: not what
 * is open, groomed or safe.
 */
export function PisteLayer() {
  const map = useMap();
  const [{ pistes, base }] = useMapLayers();
  const { view } = useAppState();
  const theme = useDark();
  const satellite = base === "satellite";
  // over photos the light lines and texts read best
  const dark = theme || satellite;
  const [missing, askAgain] = useThemeState(PISTES);
  useEffect(() => describeTheme(PISTES.source, describe), []);
  const layers = useMemo(
    () => [...(pistes ? pisteLayers(dark) : []), ...liftLayers(dark)],
    [pistes, dark],
  );
  useThemeLayers(PISTES, layers, !missing);

  const [drawn, retry] = useDrawnState(map, PISTE_LEGEND, !missing && pistes);
  const zoom = useWholeZoom(map);
  if (!pistes || view === "navigating") return null;
  return (
    <LayerLegend
      id="pistes"
      icon="ski"
      title={t("layerPistes")}
      state={missing ?? drawn}
      onRetry={missing ? askAgain : retry}
      className={satellite && !theme ? "on-photos" : ""}
      note={<p className="air-note">{t("pisteNote")}</p>}
    >
      <LegendKey
        items={PISTE_LEGEND.key(satellite ? "satellite" : dark ? "dark" : "light")}
        zoom={zoom}
      />
    </LayerLegend>
  );
}
