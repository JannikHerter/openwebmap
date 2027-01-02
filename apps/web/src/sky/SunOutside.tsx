import { useEffect, useMemo, useState } from "react";
import { sameDay } from "../lib/format.ts";
import { formatSpan } from "../lib/formatSpan.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import type { Place } from "../search/photon.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import {
  hasStreetOutside,
  type Stretch,
  stretchAt,
  stretchesIn,
  sunOutside,
  tileOf,
} from "./outside.ts";
import { covers, creditAt } from "./sky.ts";
import { useSky } from "./table.ts";

const STEP_MS = 5 * 60_000;
const nowInSteps = () => Math.floor(Date.now() / STEP_MS) * STEP_MS;

/**
 * "Sun outside if it's clear: about 10:30 – 14:30": when the sun reaches the pavement in front of
 * a place, today or, after sunset, tomorrow. Nothing where the server has no data or no street is
 * near: what isn't known isn't shown as shade.
 */
export function SunOutside({ place }: { place: Place }) {
  const wanted = hasStreetOutside(place);
  const sky = useSky(wanted);
  const table = wanted && typeof sky === "object" ? sky : undefined;
  const zoneAt = useZoneAt();
  const [found, setFound] = useState<{ stretch?: Stretch | undefined; at: string }>();
  const [now, setNow] = useState(nowInSteps);
  const [lon, lat] = place.lngLat;
  const at = `${lon},${lat}`;
  const tiles = table && covers(table, [lon, lat]) ? table.tiles : undefined;

  useEffect(() => {
    if (!tiles) return;
    const controller = new AbortController();
    stretchesIn(tiles, tileOf([lon, lat]), controller.signal)
      .then((all) => {
        if (controller.signal.aborted) return;
        setFound({ stretch: stretchAt(all, [lon, lat]), at: `${lon},${lat}` });
      })
      // a line less on the card: nothing to try again for
      .catch(() => {});
    return () => controller.abort();
  }, [tiles, lon, lat]);

  // a card left open: its "today" must not become yesterday
  useEffect(() => {
    if (!tiles) return;
    const update = () => setNow(nowInSteps());
    update();
    const timer = setInterval(update, 60_000);
    return () => clearInterval(timer);
  }, [tiles]);

  const stretch = found?.at === at ? found.stretch : undefined;
  const outside = useMemo(
    () => (table && stretch ? sunOutside(table, stretch, [lon, lat], now) : undefined),
    [table, stretch, lon, lat, now],
  );
  if (!tiles || !table || !outside) return null;
  const zone = zoneAt([lon, lat]);
  const today = sameDay([now, zone], [outside.day, zone]);
  const times = outside.sun.map(({ from, to }) => formatSpan([from, zone], [to, zone])).join(", ");
  return (
    <details className="air-quality sun-outside">
      <summary>
        <Icon name="sun" size={16} />
        <span>
          {times
            ? t(today ? "sunOutside" : "sunOutsideTomorrow", { times })
            : outside.trees
              ? t(today ? "sunOutsideThroughTrees" : "sunOutsideThroughTreesTomorrow")
              : t(today ? "sunOutsideNone" : "sunOutsideNoneTomorrow")}
        </span>
      </summary>
      <p className="muted">
        {times && outside.trees ? `${t("sunOutsideTrees")} ` : ""}
        {t("sunOutsideNote")} <LicensedText text={creditAt(table, [[lon, lat]])} />
      </p>
    </details>
  );
}
