import { REGION_TIME_ZONE } from "@openwebmap/shared/week";
import type { FeatureCollection } from "geojson";
import type { GeoJSONSource } from "maplibre-gl";
import { useEffect, useMemo, useState } from "react";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { formatDuration } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useMap } from "../map/MapView.tsx";
import { LABELS_START_LAYER } from "../map/style.ts";
import { forNewTour, useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { fitPadding } from "../ui/layout.ts";
import { hikingDay } from "./design.ts";
import {
  fetchHikes,
  HikesError,
  STAGE_LENGTHS,
  type Stage,
  stageLine,
  stageTrip,
  TRAVEL_TIMES,
} from "./hikes.ts";
import { useOutingHome } from "./OutingCard.tsx";

const SOURCE = "owm-hikes";
const EMPTY: FeatureCollection = { type: "FeatureCollection", features: [] };

/** The Stages on the map, the one pointed at in front; removed when the view is left. */
function useStagesLayer(stages: Stage[], active: number | undefined) {
  const map = useMap();
  useEffect(() => {
    if (!map) return;
    if (!map.getSource(SOURCE)) {
      const before = map.getLayer(LABELS_START_LAYER) ? LABELS_START_LAYER : undefined;
      map.addSource(SOURCE, { type: "geojson", data: EMPTY });
      map.addLayer(
        {
          id: "owm-hikes-line",
          type: "line",
          source: SOURCE,
          metadata: { "owm:below-labels": true },
          layout: { "line-cap": "round", "line-join": "round", "line-sort-key": ["get", "front"] },
          paint: {
            "line-color": ["case", ["==", ["get", "front"], 1], "#b91c1c", "#ea580c"],
            "line-width": ["case", ["==", ["get", "front"], 1], 6, 4],
            "line-opacity": 0.85,
          },
        },
        before,
      );
    }
    return () => {
      if (map.getLayer("owm-hikes-line")) map.removeLayer("owm-hikes-line");
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
  }, [map]);

  const lines = useMemo(() => stages.map(stageLine), [stages]);
  useEffect(() => {
    if (!map) return;
    const features = lines.map((coordinates, i) => ({
      type: "Feature" as const,
      properties: { front: i === active ? 1 : 0 },
      geometry: { type: "LineString" as const, coordinates },
    }));
    (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features,
    });
  }, [map, lines, active]);

  // the Stages in view when they arrive
  useEffect(() => {
    const all = lines.flat();
    if (!map || !all.length) return;
    const lons = all.map((p) => p[0]);
    const lats = all.map((p) => p[1]);
    map.fitBounds([Math.min(...lons), Math.min(...lats), Math.max(...lons), Math.max(...lats)], {
      ...fitPadding(map),
      duration: 600,
      maxZoom: 14,
    });
  }, [map, lines]);
}

/**
 * Hikes by public transport: Stages of waymarked routes a trip from home reaches, or of one
 * route picked on the map (GLOSSARY.md: Stage; #179).
 */
export function HikesPanel() {
  const { formatDistance } = useDistances();
  const { hikes, transitTime } = forNewTour(useAppState());
  const dispatch = useDispatch();
  const route = hikes?.route;
  const home = useOutingHome({ approach: "transit" });
  const homeAt = home.place?.lngLat;
  const [length, setLength] = useState(1);
  const [travel, setTravel] = useState(1);
  const [stages, setStages] = useState<Stage[]>([]);
  const [status, setStatus] = useState<"busy" | "done" | "failed" | "unavailable" | "unknown">(
    "busy",
  );
  const [active, setActive] = useState<number | undefined>();
  useStagesLayer(stages, active);
  // the day of the hike: the time chosen for trips, else this morning or the next
  const at = route ? hikes?.at : homeAt;
  const [opened] = useState(() => ({ at: Date.now(), time: transitTime.time }));
  const zoneAt = useZoneAt();
  const time = opened.time ?? hikingDay(opened.at, at ? zoneAt(at) : REGION_TIME_ZONE);
  const range = STAGE_LENGTHS[length] ?? STAGE_LENGTHS[1];
  useEffect(() => {
    if (!at) return;
    const controller = new AbortController();
    setStatus("busy");
    setStages([]);
    fetchHikes(
      route
        ? { route: route.id, at, minS: range.min, maxS: range.max }
        : {
            home: at,
            time,
            travelS: TRAVEL_TIMES[travel]?.max,
            minTravelS: TRAVEL_TIMES[travel]?.min,
            minS: range.min,
            maxS: range.max,
          },
      controller.signal,
    )
      .then((found) => {
        if (controller.signal.aborted) return;
        setStages(found);
        setStatus("done");
      })
      .catch((e: unknown) => {
        if (!controller.signal.aborted)
          setStatus(
            !(e instanceof HikesError)
              ? "failed"
              : e.unknownRoute
                ? "unknown"
                : e.unavailable
                  ? "unavailable"
                  : "failed",
          );
      });
    return () => controller.abort();
  }, [route, at?.[0], at?.[1], range, travel, time]);

  const choose = (stage: Stage) =>
    dispatch({
      type: "planTour",
      ...stageTrip(stage),
      outing: { approach: "transit" },
      leave: time,
    });

  return (
    <section className="hikes" aria-label={t("hikesTitle")}>
      <h2>{route ? t("hikesOfRoute", { route: route.name }) : t("hikesTitle")}</h2>
      <fieldset className="outing-approach" aria-label={t("hikesLength")}>
        {STAGE_LENGTHS.map((r, i) => (
          <button
            key={r.min}
            type="button"
            aria-pressed={length === i}
            className={`chip-button${length === i ? " active" : ""}`}
            onClick={() => setLength(i)}
          >
            {t("hikesHours", { min: r.min / 3600, max: r.max / 3600 })}
          </button>
        ))}
      </fieldset>
      {route ? null : (
        <fieldset className="outing-approach" aria-label={t("hikesTravel")}>
          {TRAVEL_TIMES.map((s, i) => (
            <button
              key={s.max}
              type="button"
              aria-pressed={travel === i}
              className={`chip-button${travel === i ? " active" : ""}`}
              onClick={() => setTravel(i)}
            >
              <Icon name="transit" size={16} />{" "}
              {s.min
                ? t("hikesHours", { min: s.min / 3600, max: s.max / 3600 })
                : t("hikesTravelUpTo", { time: formatDuration(s.max) })}
            </button>
          ))}
        </fieldset>
      )}
      {!route && home.failed ? <p className="status error">{t("outingNoStart")}</p> : null}
      {status === "busy" && (route || !home.failed) ? (
        <p className="status">{t("hikesBusy")}</p>
      ) : null}
      {status === "failed" ? <p className="status error">{t("hikesFailed")}</p> : null}
      {status === "unavailable" ? <p className="status error">{t("hikesUnavailable")}</p> : null}
      {status === "unknown" ? <p className="status">{t("hikesRouteUnknown")}</p> : null}
      {status === "done" && !stages.length ? <p className="status">{t("hikesNone")}</p> : null}
      {stages.length ? <p className="hint">{t("hikesTrailOnly")}</p> : null}
      {stages.length ? (
        <ol className="design-tour-list">
          {stages.map((s, i) => (
            <li key={`${s.route.id}|${s.from.stopId}|${s.to.stopId}`}>
              <button
                type="button"
                className="design-tour-option"
                onClick={() => choose(s)}
                onPointerEnter={() => setActive(i)}
                onPointerLeave={() => setActive(undefined)}
                onFocus={() => setActive(i)}
                onBlur={() => setActive(undefined)}
              >
                <strong>
                  {route ? t("hikesFromTo", { from: s.from.name, to: s.to.name }) : s.route.name}
                </strong>
                {route ? null : (
                  <span>{t("hikesFromTo", { from: s.from.name, to: s.to.name })}</span>
                )}
                <span className="muted">
                  {s.ascentM !== undefined && s.descentM !== undefined
                    ? t("hikesStage", {
                        hike: formatDuration(s.hikeS),
                        length: formatDistance(s.lengthM),
                        up: Math.round(s.ascentM),
                        down: Math.round(s.descentM),
                      })
                    : // no heights: not "↑ 0 m", and the time is the one on the flat
                      t("hikesStageFlat", {
                        hike: formatDuration(s.hikeS),
                        length: formatDistance(s.lengthM),
                      })}
                  {s.from.travelS !== undefined
                    ? ` · ${t("hikesThere", { time: formatDuration(s.from.travelS) })}`
                    : ""}
                </span>
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
