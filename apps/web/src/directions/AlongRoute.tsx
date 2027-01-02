import type { GeoJSONSource, MapLayerMouseEvent } from "maplibre-gl";
import { useEffect, useState } from "react";
import { chargingSourcesLine } from "../charging/ChargingInfo.tsx";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { type Failure, failureOf } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import { facilityLine } from "../place/facilities.ts";
import { extraParams, parseQuery } from "../search/intent.ts";
import type { AlongQuery } from "../search/photon.ts";
import { type PlaceKinds, usePlaceKinds } from "../search/placeKinds.ts";
import { type CategoryId, type ListedId, useAppState, useDispatch } from "../state.tsx";
import { ScrollRow } from "../ui/CategoryChips.tsx";
import { CATEGORIES } from "../ui/categories.ts";
import { Icon } from "../ui/Icon.tsx";
import { LicensedText } from "../ui/LicensedText.tsx";
import {
  type AlongAnswer,
  type AlongPlace,
  MAX_WAYPOINTS,
  searchAlongRoute,
  withStop,
} from "./alongRoute.ts";
import { findDetours } from "./detours.ts";
import type { Route, StreetMode } from "./valhalla.ts";

const SOURCE = "owm-along";

const BY_MODE: Record<StreetMode, CategoryId[]> = {
  auto: [
    ...(["fuel", "charging", "restaurant", "cafe", "parking", "toilets"] as const),
    ...(["supermarket", "hotel", "pharmacy", "atm", "sights"] as const),
  ],
  bicycle: ["cafe", "restaurant", "supermarket", "toilets", "hotel", "pharmacy", "sights"],
  pedestrian: ["cafe", "restaurant", "supermarket", "toilets", "pharmacy", "hotel", "sights"],
};

const tagsOf = (id: ListedId) => CATEGORIES.find((c) => c.id === id)?.osmTags ?? [];

/** "Tankstelle" and "pizza" are kinds of place, anything else a chain or a name. */
function alongQuery(text: string, table: PlaceKinds | null): AlongQuery {
  const { intent, searchText } = parseQuery(text, table?.words);
  if (!intent) return { name: searchText };
  if (intent.location) return { name: text.trim() };
  const osmTags = intent.categories.flatMap((id) => table?.kinds.get(id)?.osmTags ?? tagsOf(id));
  return { osmTags, extra: extraParams(intent) };
}

function useAlongLayer(places: AlongPlace[] | undefined) {
  const map = useMap();
  const dispatch = useDispatch();
  const visible = !!places?.length;
  useEffect(() => {
    if (!map || !visible) return;
    if (!map.getSource(SOURCE)) {
      map.addSource(SOURCE, { type: "geojson", data: { type: "FeatureCollection", features: [] } });
      map.addLayer({
        id: "owm-along-dots",
        type: "circle",
        source: SOURCE,
        paint: {
          "circle-radius": 7,
          "circle-color": "#7c3aed",
          "circle-stroke-color": "#fff",
          "circle-stroke-width": 2,
        },
      });
      map.addLayer({
        id: "owm-along-labels",
        type: "symbol",
        source: SOURCE,
        minzoom: 10,
        layout: {
          "text-field": ["get", "name"],
          "text-font": ["Noto Sans Medium"],
          "text-size": 12,
          "text-offset": [0, 1.1],
          "text-anchor": "top",
          "text-max-width": 9,
          "text-optional": true,
        },
        paint: { "text-color": "#5b21b6", "text-halo-color": "#fff", "text-halo-width": 1.5 },
      });
    }
    return () => {
      for (const id of ["owm-along-labels", "owm-along-dots"])
        if (map.getLayer(id)) map.removeLayer(id);
      if (map.getSource(SOURCE)) map.removeSource(SOURCE);
    };
  }, [map, visible]);

  useEffect(() => {
    if (!map || !places?.length) return;
    (map.getSource(SOURCE) as GeoJSONSource | undefined)?.setData({
      type: "FeatureCollection",
      features: places.map((p) => ({
        type: "Feature",
        geometry: { type: "Point", coordinates: p.lngLat },
        properties: { id: p.id, name: p.name },
      })),
    });
    const onClick = (e: MapLayerMouseEvent) => {
      const place = places.find((p) => p.id === e.features?.[0]?.properties?.id);
      if (place) dispatch({ type: "showPlace", place });
    };
    map.on("click", "owm-along-dots", onClick);
    return () => {
      map.off("click", "owm-along-dots", onClick);
    };
  }, [map, places, dispatch]);
}

function controllerOf() {
  const controller = new AbortController();
  return { signal: controller.signal, abort: () => controller.abort() };
}

/** "Fuel / charging / food along the route", a chain or a name. Each result can be a stop. */
export function AlongRoute({ route }: { route: Route }) {
  const { formatDistance } = useDistances();
  const { mode, waypoints, options, selectedRoute } = useAppState();
  const dispatch = useDispatch();
  const [text, setText] = useState("");
  /** A chip, or what was typed and sent. */
  const [asked, setAsked] = useState<{ category: CategoryId } | { text: string } | undefined>();
  const [answer, setAnswer] = useState<AlongAnswer | "loading" | Failure>("loading");
  const [detours, setDetours] = useState<ReadonlyMap<string, number | null>>(new Map());
  const category = asked && "category" in asked ? asked.category : undefined;
  const table = usePlaceKinds(!!text);
  // A chip neither waits for the dictionary nor repeats its search when it arrives.
  const kinds = category ? null : table;
  const found = asked && typeof answer === "object" ? answer : undefined;
  const chargers = found?.charging;
  const credits = new Set(found?.places.flatMap((p) => p.facility?.credit ?? []));
  useAlongLayer(found?.places);

  // Keep the search when a faster route arrives. Only a new mode changes the categories.
  // biome-ignore lint/correctness/useExhaustiveDependencies: reset on mode change
  useEffect(() => {
    setAsked(undefined);
    setText("");
  }, [mode]);

  const { shape, maneuvers } = route;
  const live = route.departAt === undefined;
  useEffect(() => {
    if (!asked) return;
    setAnswer("loading");
    setDetours(new Map());
    if (kinds === undefined) return;
    const { signal, abort } = controllerOf();
    const query =
      "category" in asked ? { osmTags: tagsOf(asked.category) } : alongQuery(asked.text, kinds);
    searchAlongRoute(shape, query, signal).then(
      (result) => {
        if (signal.aborted) return;
        setAnswer(result);
        if (mode === "transit") return;
        const tell = (id: string, seconds: number | null) =>
          setDetours((known) => new Map(known).set(id, seconds));
        void findDetours(
          { shape, maneuvers, alternative: selectedRoute !== 0 },
          result.places,
          { mode, options, live },
          tell,
          signal,
        );
      },
      (err: unknown) => {
        if (!signal.aborted) setAnswer(failureOf(err));
      },
    );
    return abort;
  }, [asked, shape, maneuvers, mode, options, live, selectedRoute, kinds]);

  const full = waypoints.length >= MAX_WAYPOINTS;
  const addStop = (p: AlongPlace) => {
    const { alongM, offRouteM: _o, ...place } = p;
    dispatch({
      type: "setWaypoints",
      waypoints: withStop(waypoints, place, route.shape, alongM),
    });
  };

  /** What the stop costs. How far off the route it is only says little: an exit can be far away. */
  const offRoute = (p: AlongPlace) => {
    const seconds = detours.get(p.id);
    if (typeof seconds === "number")
      return ` · ${t("minutesShort", { n: `+${Math.round(seconds / 60)}` })}`;
    if (p.offRouteM <= 150 || (seconds === undefined && mode !== "transit")) return "";
    return ` · ${t("offRoute", { dist: formatDistance(p.offRouteM) })}`;
  };

  return (
    <section className="along-route" aria-label={t("alongRoute")}>
      <h3>{t("alongRoute")}</h3>
      <ScrollRow className="along-chips">
        {BY_MODE[mode === "transit" ? "pedestrian" : mode].map((id) => {
          const def = CATEGORIES.find((c) => c.id === id);
          if (!def) return null;
          return (
            <button
              key={id}
              type="button"
              className={`chip-button${category === id ? " active" : ""}`}
              aria-pressed={category === id}
              onClick={() => {
                setText("");
                setAsked(category === id ? undefined : { category: id });
              }}
            >
              <Icon name={def.icon} size={16} /> {t(def.label)}
            </button>
          );
        })}
      </ScrollRow>
      <form
        className="along-search"
        onSubmit={(event) => {
          event.preventDefault();
          setAsked(text.trim() ? { text: text.trim() } : undefined);
        }}
      >
        <input
          type="search"
          enterKeyHint="search"
          aria-label={t("alongName")}
          placeholder={t("alongName")}
          value={text}
          onChange={(e) => {
            setText(e.target.value);
            // what is listed is no longer what the box says
            setAsked(undefined);
          }}
        />
        <button
          type="submit"
          className="icon-button"
          aria-label={t("searchAlongDrive")}
          title={t("searchAlongDrive")}
          disabled={!text.trim()}
        >
          <Icon name="search" size={18} />
        </button>
      </form>
      <div aria-live="polite">
        {asked && answer === "loading" ? <p className="status">{t("searchingAlong")}</p> : null}
        {asked && answer === "error" ? <p className="status error">{t("searchError")}</p> : null}
        {asked && answer === "too-many" ? (
          <p className="status error">{t("tooManyRequests")}</p>
        ) : null}
        {found?.complete && !found.places.length ? (
          <p className="muted">{t("nothingAlong")}</p>
        ) : null}
        {found && !found.complete ? (
          <p className="muted">
            {t("alongPartial")}{" "}
            {asked && !found.places.length ? (
              <button type="button" className="link-button" onClick={() => setAsked({ ...asked })}>
                {t("tryAgain")}
              </button>
            ) : null}
          </p>
        ) : null}
        {found?.complete && found.total > found.places.length && found.places.length ? (
          <p className="muted">
            {t("alongSome", { shown: found.places.length, total: found.total })}
          </p>
        ) : null}
      </div>
      {found?.places.length ? (
        <ul className="along-list">
          {found.places.map((p) => (
            <li key={p.id}>
              <button
                type="button"
                className="list-item"
                onClick={() => dispatch({ type: "showPlace", place: p })}
              >
                <span>
                  <span className="result-name">{p.name}</span>
                  <span className="result-address">
                    {t("alongAt", { dist: formatDistance(p.alongM) })}
                    {offRoute(p)}
                  </span>
                  {p.facility ? (
                    <span className="result-address">
                      {[
                        p.facility.location !== p.name && p.facility.location,
                        facilityLine(p.facility),
                      ]
                        .filter(Boolean)
                        .join(" · ")}
                    </span>
                  ) : null}
                </span>
              </button>
              <button
                type="button"
                className="icon-button small"
                disabled={full}
                title={full ? t("maxStops") : t("addAsStop")}
                aria-label={`${t("addAsStop")}: ${p.name}`}
                onClick={() => addStop(p)}
              >
                <Icon name="plus" size={16} />
              </button>
            </li>
          ))}
        </ul>
      ) : null}
      {credits.size ? (
        <p className="muted small">
          <LicensedText text={[...credits].join(" · ")} />
        </p>
      ) : null}
      {chargers?.length ? (
        <p className="muted small charging-source">
          <LicensedText
            text={[
              chargingSourcesLine(chargers.map((loc) => loc.source)),
              ...new Set(chargers.flatMap((loc) => loc.publisher ?? [])),
            ].join("; ")}
          />
        </p>
      ) : null}
    </section>
  );
}
