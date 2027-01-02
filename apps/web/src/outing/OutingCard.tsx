import { useEffect, useRef, useState } from "react";
import type { Route, RouteOptions, StreetMode } from "../directions/valhalla.ts";
import { formatDuration, formatTimeAt } from "../lib/format.ts";
import type { LngLat } from "../lib/geo.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useMap } from "../map/MapView.tsx";
import { updateOverlay } from "../map/overlay.ts";
import { LABELS_START_LAYER } from "../map/style.ts";
import { useSaved } from "../place/savedStore.ts";
import { myLocationPlace } from "../search/PlaceInput.tsx";
import type { Place } from "../search/photon.ts";
import { type TransitTime, useDispatch } from "../state.tsx";
import { LegChips } from "../transit/TransitLabels.tsx";
import { Icon } from "../ui/Icon.tsx";
import {
  type ApproachMode,
  OutingError,
  type OutingLeg,
  type OutingPlan,
  type OutingSettings,
  planOuting,
} from "./outing.ts";

const APPROACH_LABEL = {
  transit: "outingByTransit",
  car: "outingByCar",
  parkride: "outingByParkRide",
} as const satisfies Record<ApproachMode, string>;

/** Where the Outing starts: the chosen place, else Home, else the current location. */
export function useOutingHome(outing: OutingSettings | undefined, canLocate = true) {
  const [saved] = useSaved();
  const chosen = outing && (outing.from ?? saved.find((p) => p.label === "home"));
  const locate = canLocate && !!outing && !chosen;
  const [here, setHere] = useState<Place | null>(); // null after a failed location request
  useEffect(() => {
    if (!locate) {
      setHere(undefined);
      return;
    }
    let live = true;
    myLocationPlace()
      .then((p) => live && setHere(p))
      .catch(() => live && setHere(null));
    return () => {
      live = false;
    };
  }, [locate]);
  const place = chosen ?? here;
  return { place, failed: place === null };
}

/**
 * One way between home and the Tour in the order it goes: there, the drive and the walk from
 * the car (or public transport); back, the walk or public transport to the car, then the drive.
 */
function LegLine({ leg, back }: { leg: OutingLeg; back?: boolean }) {
  const drive = leg.drive ? (
    <span key="drive" className="outing-part">
      <Icon name="car" size={14} /> {formatDuration(leg.drive.timeS)}
    </span>
  ) : null;
  const walk = leg.walk ? (
    <span key="walk" className="outing-part">
      <Icon name={leg.walk.costing === "bicycle" ? "bike" : "walk"} size={14} />{" "}
      {formatDuration(leg.walk.timeS)}
    </span>
  ) : null;
  const transit = leg.itinerary ? <LegChips key="transit" itinerary={leg.itinerary} /> : null;
  return (
    <span className="outing-leg-parts">
      {back ? [transit, walk, drive] : [drive, walk, transit]}
    </span>
  );
}

/** The Outing's timeline: Approach, Tour, Return, the last Return home and the whole day. */
function Timeline({
  plan,
  route,
  warnFerry,
  approach,
  home,
  homeName,
}: {
  home: LngLat;
  plan: OutingPlan;
  route: Route;
  warnFerry: boolean;
  approach: ApproachMode;
  homeName: string;
}) {
  const zoneAt = useZoneAt();
  // each time on the clock of its place
  const at = (place: LngLat) => (ms: number) => formatTimeAt(ms, zoneAt(place));
  const atHome = at(home);
  const atStart = at(route.shape[0] ?? home);
  const atEnd = at(route.shape.at(-1) ?? home);
  return (
    <ol className="outing-timeline">
      <li>
        <span className="outing-time">{atHome(plan.approach.start)}</span>
        <div>
          <strong>{t("outingApproach")}</strong>
          <span className="muted"> · {t("outingFromPlace", { place: homeName })}</span>
          <div>
            <LegLine leg={plan.approach} />
          </div>
          {plan.parking ? (
            <div className="muted">{t("outingParkAt", { name: plan.parking.name })}</div>
          ) : approach === "car" ? (
            <div className="muted">{t("outingParkNearStart")}</div>
          ) : null}
        </div>
      </li>
      <li>
        <span className="outing-time">{atStart(plan.tourStart)}</span>
        <div>
          {plan.tourDin ? (
            <>
              <strong>{t("outingTourDin", { duration: formatDuration(plan.tourS) })}</strong>
              <div>{t("outingHikingPace")}</div>
              <div className="muted">
                {t("outingNavigation", { duration: formatDuration(route.timeS) })}
              </div>
            </>
          ) : (
            <>
              <strong>{t("outingTour")}</strong>
              <div>{t("outingTourTime", { duration: formatDuration(plan.tourS) })}</div>
            </>
          )}
          {warnFerry ? <div>{t("outingFerry")}</div> : null}
          <div className="muted">{t("outingTourEnds", { time: atEnd(plan.tourEnd) })}</div>
        </div>
      </li>
      <li>
        <span className="outing-time">{plan.ret ? atEnd(plan.ret.start) : "–"}</span>
        <div>
          <strong>{t("outingReturn")}</strong>
          {plan.ret ? (
            <>
              <div>
                <LegLine leg={plan.ret} back />
              </div>
              <div className="muted">{t("outingHomeAt", { time: atHome(plan.ret.end) })}</div>
            </>
          ) : (
            <div>{t("outingNoReturn")}</div>
          )}
          {plan.lastReturn ? (
            <div className="muted">
              {t(approach === "car" || plan.parking ? "outingLastToCar" : "outingLastReturn", {
                time: atEnd(plan.lastReturn.start),
              })}
            </div>
          ) : null}
        </div>
      </li>
      {plan.late ? (
        <li className="outing-late">
          <Icon name="warning" size={16} />
          <span>{t("outingLate")}</span>
        </li>
      ) : null}
      {plan.ret ? (
        <li className="outing-total">
          <span>
            {t("outingTotal", {
              duration: formatDuration((plan.ret.end - plan.approach.start) / 1000),
            })}
          </span>
        </li>
      ) : null}
    </ol>
  );
}

/**
 * The Outing around the selected route (its Tour): how to get to its start and back home, by
 * public transport or by car, with the times of the day (ADR 0019).
 */
export function OutingCard({
  outing,
  home,
  route,
  mode,
  options,
  when,
}: {
  outing: OutingSettings;
  home: ReturnType<typeof useOutingHome>;
  route: Route;
  mode: StreetMode;
  options: RouteOptions;
  when: TransitTime;
}) {
  const dispatch = useDispatch();
  const [plan, setPlan] = useState<OutingPlan | undefined>();
  const [status, setStatus] = useState<"busy" | "done" | "noApproach" | "noReturn" | "failed">(
    "busy",
  );
  const homeAt = home.place?.lngLat;
  // the route object is replaced when its labels and alternatives arrive: the same Tour,
  // planned once (its ends, length and time say which it is)
  const tourKey = [route.shape[0], route.shape.at(-1), route.lengthM, route.timeS].join();
  const tour = useRef(route);
  tour.current = route;
  // biome-ignore lint/correctness/useExhaustiveDependencies: the Tour by its key (see tourKey)
  useEffect(() => {
    if (!homeAt) return;
    const controller = new AbortController();
    setPlan(undefined);
    setStatus("busy");
    planOuting(
      {
        home: homeAt,
        tour: tour.current,
        tourMode: mode,
        approach: outing.approach,
        time: when,
        options,
      },
      controller.signal,
    )
      .then((p) => {
        if (controller.signal.aborted) return;
        setPlan(p);
        setStatus("done");
      })
      .catch((err: unknown) => {
        if (controller.signal.aborted) return;
        setStatus(
          err instanceof OutingError
            ? err.part === "approach"
              ? "noApproach"
              : "noReturn"
            : "failed",
        );
      });
    return () => controller.abort();
  }, [homeAt?.[0], homeAt?.[1], tourKey, mode, outing.approach, when, options]);
  useOutingLines(plan);
  const set = (approach: ApproachMode) =>
    dispatch({ type: "setOuting", outing: { ...outing, approach } });
  const homeName = home.place?.isMyLocation ? t("outingYourLocation") : (home.place?.name ?? "");
  return (
    <section className="outing-card" aria-label={t("outing")}>
      <header>
        <h3>
          <Icon name="mountain" size={18} /> {t("outing")}
        </h3>
        <button
          type="button"
          className="icon-button"
          aria-label={t("outingEnd")}
          onClick={() => dispatch({ type: "setOuting" })}
        >
          <Icon name="close" size={18} />
        </button>
      </header>
      <fieldset className="outing-approach" aria-label={t("outingHow")}>
        {(["transit", "car", "parkride"] as const).map((a) => (
          <button
            key={a}
            type="button"
            aria-pressed={outing.approach === a}
            className={`chip-button${outing.approach === a ? " active" : ""}`}
            onClick={() => set(a)}
          >
            <Icon name={a === "transit" ? "transit" : "car"} size={16} />
            <span>{t(APPROACH_LABEL[a])}</span>
          </button>
        ))}
      </fieldset>
      {home.failed ? <p className="status error">{t("outingNoStart")}</p> : null}
      {status === "busy" && !home.failed ? <p className="status">{t("outingPlanning")}</p> : null}
      {status === "noApproach" ? <p className="status error">{t("outingNoApproach")}</p> : null}
      {status === "noReturn" ? <p className="status error">{t("outingNoReturn")}</p> : null}
      {status === "failed" ? <p className="status error">{t("outingFailed")}</p> : null}
      {plan && status === "done" && outing.approach === "parkride" && !plan.parking ? (
        <p className="muted">{t("outingParkRideNone")}</p>
      ) : null}
      {plan && status === "done" && mode === "bicycle" && outing.approach !== "car" ? (
        <p className="muted">{t("transitBikeNote")}</p>
      ) : null}
      {plan && homeAt && status === "done" ? (
        <Timeline
          home={homeAt}
          plan={plan}
          route={route}
          warnFerry={
            route.hasFerry && mode === "pedestrian" && !options.wheelchair && !!route.elevation
          }
          approach={outing.approach}
          homeName={homeName}
        />
      ) : null}
    </section>
  );
}

const SOURCE = "owm-outing";
const LINE_LAYERS = [SOURCE, `${SOURCE}-walk`] as const;
const EMPTY = { type: "FeatureCollection" as const, features: [] };

/** The Approach and the Return on the map: public transport in its lines' colours, car grey. */
function useOutingLines(plan: OutingPlan | undefined) {
  const map = useMap();
  useEffect(() => {
    if (!map) return;
    const lines: Array<{ kind: string; color: string; shape: LngLat[] }> = [];
    for (const leg of plan ? [plan.approach, plan.ret] : []) {
      if (!leg) continue;
      for (const l of leg.itinerary?.legs ?? [])
        if (l.shape.length >= 2)
          lines.push({
            kind: l.kind === "walk" ? "walk" : l.kind,
            // as in a plan (TransitLayer): a drive grey, a bike or scooter teal
            color:
              l.kind === "car"
                ? "#475569"
                : l.kind === "bike" || l.kind === "rental"
                  ? "#0d9488"
                  : (l.color ?? "#64748b"),
            shape: l.shape,
          });
      if (leg.drive) lines.push({ kind: "car", color: "#475569", shape: leg.drive.shape });
      if (leg.walk) lines.push({ kind: "walk", color: "#64748b", shape: leg.walk.shape });
    }
    if (!lines.length) return;
    const data = {
      type: "FeatureCollection" as const,
      features: lines.map((l) => ({
        type: "Feature" as const,
        properties: { kind: l.kind, color: l.color },
        geometry: { type: "LineString" as const, coordinates: l.shape },
      })),
    };
    const add = () => {
      if (map.getSource(SOURCE)) return updateOverlay(map, SOURCE, LINE_LAYERS, data);
      const before = map.getLayer(LABELS_START_LAYER) ? LABELS_START_LAYER : undefined;
      map.addSource(SOURCE, { type: "geojson", data });
      map.addLayer(
        {
          id: SOURCE,
          type: "line",
          source: SOURCE,
          metadata: { "owm:below-labels": true },
          filter: ["!=", ["get", "kind"], "walk"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": ["get", "color"],
            "line-width": ["interpolate", ["linear"], ["zoom"], 8, 3, 15, 6],
            "line-opacity": 0.8,
          },
        },
        before,
      );
      map.addLayer(
        {
          id: `${SOURCE}-walk`,
          type: "line",
          source: SOURCE,
          metadata: { "owm:below-labels": true },
          filter: ["==", ["get", "kind"], "walk"],
          layout: { "line-cap": "round", "line-join": "round" },
          paint: {
            "line-color": "#64748b",
            "line-width": ["interpolate", ["linear"], ["zoom"], 8, 2.5, 15, 5],
            "line-dasharray": [0.1, 1.8],
          },
        },
        before,
      );
    };
    add();
    map.on("style.load", add);
    return () => {
      map.off("style.load", add);
      updateOverlay(map, SOURCE, LINE_LAYERS, EMPTY);
    };
  }, [map, plan]);
}
