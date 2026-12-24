import { useEffect, useMemo, useState } from "react";
import { formatSpan, sameDay } from "../lib/format.ts";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import { type Stretch, stretchAt, stretchesIn, sunOutside, tileOf } from "./outside.ts";
import { useSky } from "./table.ts";

/** A town or a park has no one street outside. */
const LARGEST_M = 300;

/**
 * "Sun outside if it's clear: about 10:30 – 14:30": when the sun reaches the pavement in front of a place, today or,
 * after sunset, tomorrow. Nothing where the server has no data or no street is near: what isn't
 * known isn't shown as shade.
 */
export function SunOutside({
  lngLat,
  bbox,
}: {
  lngLat: LngLat;
  bbox?: [number, number, number, number] | undefined;
}) {
  const sky = useSky(true);
  const table = typeof sky === "object" ? sky : undefined;
  const zoneAt = useZoneAt();
  const [found, setFound] = useState<{ stretch?: Stretch | undefined; at: string }>();
  const [lon, lat] = lngLat;
  const at = `${lon},${lat}`;
  const large = !!bbox && distanceM([bbox[0], bbox[1]], [bbox[2], bbox[3]]) > LARGEST_M;
  const tiles =
    table &&
    !large &&
    lon >= table.bounds[0] &&
    lat >= table.bounds[1] &&
    lon <= table.bounds[2] &&
    lat <= table.bounds[3]
      ? table.tiles
      : undefined;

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

  const stretch = found?.at === at ? found.stretch : undefined;
  const outside = useMemo(
    () => (table && stretch ? sunOutside(table, stretch, [lon, lat], Date.now()) : undefined),
    [table, stretch, lon, lat],
  );
  if (!tiles || !table || !outside) return null;
  const zone = zoneAt([lon, lat]);
  const today = sameDay([Date.now(), zone], [outside.day, zone]);
  const times = outside.sun.map(({ from, to }) => formatSpan([from, zone], [to, zone])).join(", ");
  return (
    <details className="air-quality sun-outside">
      <summary>
        <Icon name="sun" size={16} />
        <span>
          {times
            ? t(today ? "sunOutside" : "sunOutsideTomorrow", { times })
            : t(today ? "sunOutsideNone" : "sunOutsideNoneTomorrow")}
        </span>
      </summary>
      <p className="muted">
        {outside.trees ? `${t("sunOutsideTrees")} ` : ""}
        {t("sunOutsideNote")} <LicensedText text={table.credit} />
      </p>
    </details>
  );
}
