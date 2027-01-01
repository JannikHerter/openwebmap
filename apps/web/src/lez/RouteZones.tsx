import type { LezProperties } from "@openwebmap/shared";
import { useEffect, useState } from "react";
import type { Vehicle } from "../directions/travelOptions.ts";
import type { Route } from "../directions/valhalla.ts";
import { locale, t } from "../lib/i18n.ts";
import { Icon } from "../ui/Icon.tsx";
import { loadZones, zonesOnRoute } from "./lez.ts";

function rule(z: LezProperties, route: Route): string {
  if (z.car && route.costing === "auto") {
    const { diesel, petrol, edited } = z.car;
    const date = new Date(edited).toLocaleDateString(locale, {
      dateStyle: "medium",
      timeZone: "UTC",
    });
    return t("lezCarRules", { diesel: `Euro ${diesel}`, petrol: `Euro ${petrol}`, date });
  }
  if (z.sticker === "green") return t("lezGreenSticker");
  if (z.kind === "zero_emission") return t("lezZeroEmission");
  return t("lezCheckVehicle");
}

/** "This route passes through Umweltzone Köln — green sticker required". */
export function RouteZones({ route, vehicle }: { route: Route; vehicle: Vehicle }) {
  const [zones, setZones] = useState<LezProperties[]>([]);
  const { shape, maneuvers } = route;
  useEffect(() => {
    let cancelled = false;
    setZones([]);
    loadZones().then((all) => {
      if (!cancelled) setZones(zonesOnRoute(shape, all, vehicle, undefined, maneuvers));
    });
    return () => {
      cancelled = true;
    };
  }, [shape, maneuvers, vehicle]);
  if (!zones.length) return null;
  return (
    <ul className="route-zones" aria-label={t("lowEmissionZones")}>
      {zones.slice(0, 4).map((z) => (
        <li key={z.name}>
          <Icon name="leaf" size={16} />
          <span>
            {t("lezOnRoute", { zone: z.name })} <span className="muted">· {rule(z, route)}</span>
            {z.url ? (
              <>
                {" "}
                <a href={z.url} target="_blank" rel="noopener noreferrer">
                  {t("lezInfo")}
                </a>
              </>
            ) : null}
          </span>
        </li>
      ))}
    </ul>
  );
}
