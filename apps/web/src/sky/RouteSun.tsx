import { useEffect, useMemo, useRef, useState } from "react";
import { savesData, slowConnection } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { LicensedText } from "../ui/LicensedText.tsx";
import type { Streets, SunAlong } from "./along.ts";
import { creditAt, inLeaf, type SkyTable } from "./sky.ts";
import { useSky } from "./table.ts";

const STEP_MS = 5 * 60_000;
const nowInSteps = () => Math.floor(Date.now() / STEP_MS) * STEP_MS;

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
  // by shape: a route whose labels arrive later, or that gets more alternatives, keeps its line
  const [found, setFound] = useState(new Map<Trip["shape"], SunAlong | undefined>());
  const [now, setNow] = useState(nowInSteps);
  const streets = useRef<{ of?: SkyTable; tiles: Streets }>({ tiles: new Map() });

  // a list left open: no sun after sunset
  useEffect(() => {
    if (!sky) return;
    const update = () => setNow(nowInSteps());
    update();
    const timer = setInterval(update, 60_000);
    return () => clearInterval(timer);
  }, [sky]);

  useEffect(() => {
    if (!sky) return;
    if (streets.current.of !== sky) streets.current = { of: sky, tiles: new Map() };
    const { tiles } = streets.current;
    let current = true;
    const ways = routes.map(({ shape, timeS, departAt }) => ({
      shape,
      timeS,
      start: departAt ?? now,
    }));
    import("./along.ts")
      .then(({ sunOf }) => sunOf(sky, ways, tiles))
      .then((sun) => {
        if (current) setFound(new Map(ways.map(({ shape }, i) => [shape, sun[i]])));
      })
      // a line less on the routes: nothing to try again for
      .catch(() => {});
    return () => {
      current = false;
    };
  }, [sky, routes, now]);

  const sun = routes.map(({ shape }) => (sky ? found.get(shape) : undefined));
  const credit = useMemo(() => {
    const shown = routes.flatMap(({ shape }) => (found.get(shape) ? shape : []));
    return sky && shown.length ? creditAt(sky, shown) : undefined;
  }, [sky, routes, found]);
  return { sun, credit };
}

/** To the nearest 10 %: a street's pavements and its middle differ by more. */
const tens = (share: number) => Math.round(share * 10) * 10;

/** "If it's clear: about 40 % in the sun, 20 % behind trees" (on foot and by bike it is for now) */
export function sunText({ sun, trees }: SunAlong): string {
  return tens(trees)
    ? t(inLeaf(Date.now()) ? "routeSunTreesLeaf" : "routeSunTrees", {
        sun: tens(sun),
        trees: tens(trees),
      })
    : t("routeSun", { sun: tens(sun) });
}

export function SunNote({ credit }: { credit: string }) {
  return (
    <p className="muted small">
      {t("routeSunNote")} <LicensedText text={credit} />
    </p>
  );
}
