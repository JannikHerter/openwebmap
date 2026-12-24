import { useEffect, useState } from "react";
import { bboxOf } from "../lib/geo.ts";
import { savesData, slowConnection } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { LicensedText } from "../ui/LicensedText.tsx";
import type { SunAlong } from "./along.ts";
import { covers } from "./sky.ts";
import { useSky } from "./table.ts";

interface Trip {
  id: string;
  shape: [number, number][];
  timeS: number;
  departAt?: number | undefined;
}

/**
 * How much of each route on foot or by bike is in the sun, for the routes the server has the data
 * for. Empty while it isn't known, at night, and for the other ways to travel. A short way through
 * a city loads ~0.5 MB of tiles: not on a slow connection.
 */
export function useRouteSun(routes: Trip[], wanted: boolean) {
  const on = wanted && routes.length > 0 && !savesData() && !slowConnection();
  const answer = useSky(on);
  const sky = on && typeof answer === "object" ? answer : undefined;
  const [found, setFound] = useState<{ routes: Trip[]; sun: (SunAlong | undefined)[] }>();

  useEffect(() => {
    if (!sky) return;
    const covered = routes.every(({ shape }) => {
      const [west, south, east, north] = bboxOf(shape);
      return covers(sky, [west, south]) && covers(sky, [east, north]);
    });
    if (!covered) return;
    const controller = new AbortController();
    const ways = routes.map(({ shape, timeS, departAt }) => ({
      shape,
      timeS,
      start: departAt ?? Date.now(),
    }));
    import("./along.ts")
      .then(({ sunOf }) => sunOf(sky, ways, controller.signal))
      .then((sun) => {
        if (!controller.signal.aborted) setFound({ routes, sun });
      })
      // a line less on the routes: nothing to try again for
      .catch(() => {});
    return () => controller.abort();
  }, [sky, routes]);

  const sun = sky && found?.routes === routes ? found.sun : [];
  return { sun, credit: sun.some(Boolean) ? sky?.credit : undefined };
}

/** To the nearest 10 %: a street's pavements and its middle differ by more. */
const tens = (share: number) => Math.round(share * 10) * 10;

/** "If it's clear: about 40 % in the sun, 20 % behind trees" */
export function sunText({ sun, trees }: SunAlong): string {
  return tens(trees)
    ? t("routeSunTrees", { sun: tens(sun), trees: tens(trees) })
    : t("routeSun", { sun: tens(sun) });
}

export function SunNote({ credit }: { credit: string }) {
  return (
    <p className="muted small">
      {t("routeSunNote")} <LicensedText text={credit} />
    </p>
  );
}
