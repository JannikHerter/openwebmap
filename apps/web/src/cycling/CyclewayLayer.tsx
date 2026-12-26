import { useEffect, useMemo } from "react";
import { type MessageKey, t } from "../lib/i18n.ts";
import { useDark } from "../lib/theme.ts";
import { useMapLayers } from "../map/layers.ts";
import { useThemeLayers, useThemeState } from "../map/theme.ts";
import { type Describe, describeTheme } from "../map/themeTap.ts";
import { CYCLEWAYS, cyclewayLayers } from "./style.ts";

const KINDS: Record<string, MessageKey> = {
  track: "cycleTrack",
  street: "cycleStreet",
  shared: "cycleWalkers",
  lane: "cycleLane",
  advisory: "cycleAdvisory",
  bus: "cycleBus",
  none: "cycleNoneHere",
};

/** The popup's text for a line of the tiles (scripts/data/cycleways.ts has the properties). */
export const describe: Describe = (p) => {
  const facts = [
    p.own && t("cycleOwn"),
    p.farm && t("cycleFarm"),
    p.signs && t("cycleSigns"),
    p.both && t("cycleBothSides"),
    p.against && t("cycleAgainst"),
  ].filter(Boolean);
  return {
    name: t(KINDS[String(p.kind)] ?? "cycleTrack"),
    kind: facts.join(" · "),
    note: p.kind === "street" ? t("cycleGuests") : undefined,
  };
};

/**
 * Cycle tracks and lanes from our own tiles (docs/data-sources/cycleways.md), on the map of the
 * signed cycle routes. Their legend is in that map's card (map/MapLegends.tsx).
 */
export function CyclewayLayer() {
  const [{ base }] = useMapLayers();
  const theme = useDark();
  // over photos the light lines read best
  const dark = theme || base === "satellite";
  const [missing] = useThemeState(CYCLEWAYS);
  useEffect(() => describeTheme(CYCLEWAYS.source, describe), []);
  useThemeLayers(
    CYCLEWAYS,
    useMemo(() => cyclewayLayers(dark), [dark]),
    !missing,
  );
  return null;
}
