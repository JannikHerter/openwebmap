import { useEffect, useRef, useState } from "react";
import { namedStopsAhead } from "../directions/alongRoute.ts";
import { MAX_WAYPOINTS, maxStops } from "../directions/order.ts";
import { fetchLiveRoute, type Route } from "../directions/valhalla.ts";
import { staysS } from "../directions/visits.ts";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { distanceM, type LngLat, type Snap } from "../lib/geo.ts";
import { failureOf } from "../lib/http.ts";
import { t } from "../lib/i18n.ts";
import type { Place } from "../search/photon.ts";
import { useAppState } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { STOP_REACHED_M, tripFrom } from "./progress.ts";

interface Preview {
  place: Place;
  distance: number;
  waypoints: Array<Place | null>;
  reached: number;
  remainingS: number;
  route?: Route | null;
}

/** Mounted only while stopped on this route. Guidance continues under the native dialog. */
export function DriveSearch({
  shape,
  stops,
  progress,
  getReached,
  onAdd,
}: {
  shape: LngLat[];
  stops: Array<number | undefined>;
  progress: { snap: Snap; remainingS: number };
  getReached: () => number;
  onAdd: (waypoints: Array<Place | null>, route: Route) => void;
}) {
  const { waypoints, options } = useAppState();
  const { formatDistance } = useDistances();
  const dialog = useRef<HTMLDialogElement>(null);
  const pending = useRef<AbortController | null>(null);
  const [query, setQuery] = useState("");
  const [results, setResults] = useState<Preview[]>([]);
  const [status, setStatus] = useState<
    "searchingAlong" | "nothingAlong" | "searchError" | "tooManyRequests" | "maxStops"
  >();
  useEffect(() => () => pending.current?.abort(), []);

  function clear() {
    pending.current?.abort();
    setStatus(undefined);
    setResults([]);
  }

  async function submit() {
    clear();
    if (!query.trim()) return;
    const reached = getReached();
    const { snap, remainingS } = progress;
    const here = {
      id: "my-location",
      name: t("myLocation"),
      lngLat: snap.point,
      isMyLocation: true,
    };
    const rest = tripFrom(here, waypoints, reached);
    if (rest.length >= MAX_WAYPOINTS) return setStatus("maxStops");
    pending.current = new AbortController();
    const { signal } = pending.current;
    setStatus("searchingAlong");
    try {
      const hits = await namedStopsAhead(query.trim(), shape, snap, waypoints, signal);
      if (signal.aborted) return;
      const plans = hits.map(({ alongM, offRouteM: _, ...place }) => {
        // Use the route's actual leg ends, even when it passes a later stop twice.
        const later = stops.slice(reached).findIndex((m) => m !== undefined && m > alongM);
        const via = rest.slice();
        via.splice(later < 0 ? rest.length - 1 : later + 1, 0, place);
        return { place, distance: alongM - snap.alongM, waypoints: via, reached, remainingS };
      });
      setResults(plans);
      setStatus(plans.length ? undefined : "nothingAlong");
      for (const plan of plans) {
        const points = plan.waypoints.flatMap((w) => (w ? [w.lngLat] : []));
        // (with the stays, as the route it is compared with)
        const waitsS = staysS(plan.waypoints.map((w) => w?.visit));
        void fetchLiveRoute(points, "auto", options, signal, { arriveBy: false, waitsS })
          .catch(() => null)
          .then((route) => {
            if (!signal.aborted)
              setResults((rows) => rows.map((row) => (row === plan ? { ...plan, route } : row)));
          });
      }
    } catch (err) {
      if (!signal.aborted)
        setStatus(failureOf(err) === "too-many" ? "tooManyRequests" : "searchError");
    }
  }

  function add(plan: Preview) {
    const start = plan.waypoints[0];
    if (!start || !plan.route) return;
    if (
      plan.reached !== getReached() ||
      distanceM(start.lngLat, progress.snap.point) > STOP_REACHED_M
    ) {
      void submit();
      return;
    }
    dialog.current?.close();
    onAdd(plan.waypoints, plan.route);
  }

  return (
    <>
      <button
        type="button"
        className="icon-button accent"
        title={t("searchAlongDrive")}
        aria-label={t("searchAlongDrive")}
        aria-haspopup="dialog"
        onClick={() => {
          dialog.current?.showModal();
          dialog.current?.querySelector("input")?.focus();
        }}
      >
        <Icon name="search" />
      </button>
      <dialog
        ref={dialog}
        className="drive-search"
        aria-labelledby="drive-search-title"
        onClose={() => {
          clear();
          setQuery("");
        }}
      >
        <header>
          <h2 id="drive-search-title">{t("searchAlongDrive")}</h2>
          <button type="button" className="link-button" onClick={() => dialog.current?.close()}>
            {t("cancel")}
          </button>
        </header>
        <form
          onSubmit={(event) => {
            event.preventDefault();
            event.currentTarget.querySelector("input")?.blur();
            void submit();
          }}
        >
          <input
            type="search"
            aria-label={t("searchPlaceholder")}
            placeholder={t("searchPlaceholder")}
            value={query}
            onChange={(e) => {
              clear();
              setQuery(e.target.value);
            }}
          />
          <button
            type="submit"
            className="action primary"
            aria-label={t("searchAlongDrive")}
            disabled={!query.trim()}
          >
            <Icon name="search" />
          </button>
        </form>
        <div aria-live="polite">
          {status ? <p>{status === "maxStops" ? maxStops() : t(status)}</p> : null}
          {results.map((plan) => {
            const { place, route } = plan;
            const minutes = route ? Math.round((route.timeS - plan.remainingS) / 60) : 0;
            return (
              <article key={place.id}>
                <strong dir="auto">{place.name}</strong>
                {place.address ? (
                  <div dir="auto" className="muted">
                    {place.address}
                  </div>
                ) : null}
                <div>{t("alongAt", { dist: formatDistance(plan.distance) })}</div>
                {route?.timeRestricted || route?.passesClosure ? (
                  <p className="dialog-note warning">
                    {t(route.timeRestricted ? "routeTimeRestricted" : "routePassesClosure")}
                  </p>
                ) : null}
                {route ? (
                  <footer>
                    <bdi>{t("minutesShort", { n: minutes >= 0 ? `+${minutes}` : minutes })}</bdi>
                    <button className="action primary" type="button" onClick={() => add(plan)}>
                      {t("addStop")}
                    </button>
                  </footer>
                ) : (
                  <div className="muted">{t(route === null ? "noRoute" : "routing")}</div>
                )}
              </article>
            );
          })}
        </div>
      </dialog>
    </>
  );
}
