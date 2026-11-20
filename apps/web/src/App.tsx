import { useEffect, useState } from "react";
import { DirectionsPanel } from "./directions/DirectionsPanel.tsx";
import { RouteController } from "./directions/RouteController.tsx";
import { RouteLayer } from "./directions/RouteLayer.tsx";
import { t } from "./lib/i18n.ts";
import { useStored } from "./lib/storage.ts";
import { urlFromState } from "./lib/url.ts";
import { MapInteractions } from "./map/MapInteractions.tsx";
import { MapView } from "./map/MapView.tsx";
import { Markers } from "./map/Markers.tsx";
import { Navigation } from "./nav/Navigation.tsx";
import { PlaceCard } from "./place/PlaceCard.tsx";
import { PlaceInput } from "./search/PlaceInput.tsx";
import type { Place } from "./search/photon.ts";
import { useAppState, useDispatch } from "./state.tsx";
import { TrafficLayer } from "./traffic/TrafficLayer.tsx";
import { TrafficPanel } from "./traffic/TrafficPanel.tsx";
import { CategoryPanel } from "./ui/CategoryPanel.tsx";
import { HomePanel } from "./ui/HomePanel.tsx";
import { Icon } from "./ui/Icon.tsx";
import { MapControls } from "./ui/MapControls.tsx";

function UrlSync() {
  const state = useAppState();
  useEffect(() => {
    const url = urlFromState(state);
    if (url !== `${window.location.pathname}${window.location.search}${window.location.hash}`) {
      window.history.replaceState(window.history.state, "", url);
    }
  }, [state]);
  return null;
}

function SearchBar() {
  const { view, place } = useAppState();
  const dispatch = useDispatch();
  const [recent, setRecent] = useStored<Place[]>("recent", []);
  const [saved] = useStored<Place[]>("saved", []);
  const value = view === "place" && place && !place.isPin ? place : null;

  return (
    <div className="search-bar">
      <PlaceInput
        value={value}
        placeholder={t("searchPlaceholder")}
        suggestions={[
          ...saved.slice(0, 3),
          ...recent.filter((r) => !saved.some((s) => s.id === r.id)).slice(0, 4),
        ]}
        leading={
          view === "home" ? (
            <span className="search-icon">
              <Icon name="search" />
            </span>
          ) : (
            <button
              type="button"
              className="icon-button"
              aria-label={t("back")}
              title={t("back")}
              onClick={() => dispatch({ type: "home" })}
            >
              <Icon name="back" />
            </button>
          )
        }
        trailing={
          <button
            type="button"
            className="icon-button accent"
            aria-label={t("directions")}
            title={t("directions")}
            onClick={() =>
              dispatch({
                type: "openDirections",
                ...(view === "place" && place ? { to: place } : {}),
              })
            }
          >
            <Icon name="directions" />
          </button>
        }
        onChange={(p) => {
          if (!p) return;
          setRecent([p, ...recent.filter((r) => r.id !== p.id)].slice(0, 20));
          dispatch({ type: "showPlace", place: p });
        }}
      />
    </div>
  );
}

function Panel() {
  const { view, place, category } = useAppState();
  const dispatch = useDispatch();
  const [expanded, setExpanded] = useState(true);

  // biome-ignore lint/correctness/useExhaustiveDependencies: re-expand the sheet when the content changes
  useEffect(() => setExpanded(true), [view, place]);

  if (view === "navigating") return null;

  if (view === "directions") {
    return (
      <aside className={`panel directions-panel${expanded ? "" : " collapsed"}`}>
        <header className="panel-header">
          <button
            type="button"
            className="icon-button"
            aria-label={t("back")}
            onClick={() => dispatch({ type: "home" })}
          >
            <Icon name="back" />
          </button>
          <h1>{t("directions")}</h1>
          <button
            type="button"
            className="sheet-toggle"
            aria-label={t("options")}
            onClick={() => setExpanded((e) => !e)}
          />
        </header>
        <div className="panel-body">
          <DirectionsPanel />
        </div>
      </aside>
    );
  }

  const body =
    view === "place" && place ? (
      <PlaceCard place={place} />
    ) : view === "category" && category ? (
      <CategoryPanel category={category} />
    ) : view === "traffic" ? (
      <TrafficPanel />
    ) : (
      <HomePanel />
    );

  return (
    <aside
      className={`panel${view === "home" ? " home-panel" : ""}${expanded ? "" : " collapsed"}`}
    >
      <SearchBar />
      <button
        type="button"
        className="sheet-handle"
        aria-label={expanded ? t("close") : t("options")}
        aria-expanded={expanded}
        onClick={() => setExpanded((e) => !e)}
      />
      <div className="panel-body">{body}</div>
    </aside>
  );
}

export function App() {
  const { view, trafficVisible } = useAppState();
  return (
    <div className={`app view-${view}`}>
      <MapView>
        <TrafficLayer visible={trafficVisible} />
        <RouteLayer />
        <Markers />
        <MapInteractions />
        <MapControls />
        {view === "navigating" ? <Navigation /> : null}
        {/* inside MapView so panels can use the map (search bias, nearby categories) */}
        <Panel />
        <RouteController />
        <UrlSync />
      </MapView>
    </div>
  );
}
