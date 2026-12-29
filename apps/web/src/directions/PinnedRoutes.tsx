import { useMemo, useState } from "react";
import { t } from "../lib/i18n.ts";
import { readStored, useStored, writeStored } from "../lib/storage.ts";
import { queryFromState, snapshotOf, stateFromUrl } from "../lib/url.ts";
import { myLocationPlace } from "../search/PlaceInput.tsx";
import { activeTrack, useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";

const KEY = "pinned-routes";
const MODES = { auto: "car", bicycle: "bike", pedestrian: "walk", transit: "transit" } as const;

/** Store only the trip query. A GPS start stays empty until the shortcut is opened. */
function usePins() {
  const [pins] = useStored<string[]>(KEY, []);
  const [failed, setFailed] = useState(false);
  const change = (query: string, pin: boolean) => {
    const others = readStored<string[]>(KEY, []).filter((p) => p !== query);
    writeStored(KEY, pin ? [query, ...others] : others);
    // The storage event updates both views on success. Don't show a pin if storage is blocked.
    setFailed(readStored<string[]>(KEY, []).includes(query) !== pin);
  };
  return { pins, change, failed };
}

/** A pin made before bars in names were escaped can reopen with a different query. */
function pinQuery(pin: string): string {
  const params = new URLSearchParams(pin);
  const names = params.get("names");
  const dir = params.get("dir");
  return names && dir && names.split("|").length > dir.split(";").length
    ? queryFromState(stateFromUrl(pin))
    : pin;
}

export function PinRoute() {
  const state = useAppState();
  const { pins, change, failed } = usePins();
  const queries = useMemo(() => pins.map(pinQuery), [pins]);
  const transit = state.mode === "transit";
  if (
    state.routeStatus !== "ready" ||
    (!transit && activeTrack(state)) ||
    state.waypoints.some((w, i) => !w || (i > 0 && w.isMyLocation))
  )
    return null;
  // A reusable trip always leaves now, even when pinned from a scheduled journey.
  // The stays belong to it, the times on the clock were for that day.
  const waypoints = state.waypoints.map(
    (w) => w && { ...w, visit: w.visit?.stayMin ? { stayMin: w.visit.stayMin } : undefined },
  );
  const query = queryFromState({ ...state, waypoints, transitTime: { arriveBy: false } });
  const stored = pins.includes(query) ? query : pins[queries.indexOf(query)];
  const pinned = stored !== undefined;
  return (
    <>
      <button
        type="button"
        className={transit ? "link-button" : `tile-button${pinned ? " active" : ""}`}
        onClick={() => change(stored ?? query, !pinned)}
      >
        <span className={transit ? undefined : "tile-icon"}>
          <Icon name="star" size={18} filled={pinned} />
        </span>
        <span>{t(pinned ? "unpinRoute" : "pinRoute")}</span>
      </button>
      {failed ? (
        <p role="alert" className="fact error">
          {t("routePinFailed")}
        </p>
      ) : null}
    </>
  );
}

export function PinnedRoutes() {
  const dispatch = useDispatch();
  const { options } = useAppState();
  const { pins, change, failed } = usePins();
  if (!pins.length) return null;
  return (
    <section className="place-list pinned-routes">
      <h3>{t("pinnedRoutes")}</h3>
      <ul>
        {pins.map((query) => {
          const trip = stateFromUrl(query, options);
          const to = trip.waypoints.at(-1);
          if (trip.view !== "directions" || !to) return null;
          const mode = MODES[trip.mode];
          const start = trip.waypoints[0];
          const open = () => {
            dispatch({ type: "openPinnedRoute", snapshot: snapshotOf(trip) });
            if (!start) {
              myLocationPlace()
                .then((place) => dispatch({ type: "fillStart", place }))
                .catch(() => {}); // permission denied: the start is editable
            }
          };
          return (
            <li key={query}>
              <button type="button" className="list-item" onClick={open}>
                <Icon name={mode} />
                <span className="list-item-text">
                  <bdi className="result-name">{to.name}</bdi>
                  <span className="result-address">
                    {t(mode)} · <bdi>{start?.name ?? t("myLocation")}</bdi>
                  </span>
                </span>
              </button>
              <button
                type="button"
                className="icon-button small"
                aria-label={t("removePlace", { name: to.name })}
                onClick={() => change(query, false)}
              >
                <Icon name="close" size={14} />
              </button>
            </li>
          );
        })}
      </ul>
      {failed ? (
        <p role="alert" className="error">
          {t("routePinFailed")}
        </p>
      ) : null}
    </section>
  );
}
