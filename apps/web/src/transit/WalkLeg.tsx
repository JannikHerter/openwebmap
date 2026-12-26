import { useEffect, useRef, useState } from "react";
import { ManeuverList } from "../directions/ManeuverList.tsx";
import type { Route } from "../directions/valhalla.ts";
import { useDistances } from "../lib/DistanceSettings.tsx";
import { formatDuration } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { reveal } from "../ui/layout.ts";
import type { TransitItinerary, TransitLeg } from "./motis.ts";
import { trackLabel } from "./TransitPanel.tsx";
import { fetchSteps, hasWay, knownSteps, mappedWay, walkOptions } from "./walk.ts";
import "./walkLeg.css";

/** Shorter than this, it isn't worth saying that the map ends before the stop. */
const REST_M = 30;

/** The way on foot between two legs of a connection (`trip`, its leg `index`). */
export function WalkLeg({ trip, index }: { trip: TransitItinerary; index: number }) {
  const { formatDistance } = useDistances();
  const { showLeg } = useAppState();
  const dispatch = useDispatch();
  const row = useRef<HTMLLIElement>(null);
  // back from walking it: where one was in the connection
  useEffect(() => {
    if (showLeg !== index) return;
    reveal(row.current);
    row.current?.querySelector("summary")?.focus({ preventScroll: true });
    dispatch({ type: "legShown" });
  }, [showLeg, index, dispatch]);
  const leg = trip.legs[index];
  if (!leg) return null;
  const [before, after] = [trip.legs[index - 1], trip.legs[index + 1]];
  const [from, to] = [before?.to.track, after?.from.track];
  // a trip to an airport ends at one of its terminals, which the service names
  // (MOTIS' names of a trip's ends are "START" and "END")
  const terminal =
    !after && !leg.to.stopId && !["", "START", "END"].includes(leg.to.name) ? leg.to.name : null;
  return (
    <li className="leg walk-leg" ref={row}>
      <Icon name={leg.kind === "bike" ? "bike" : leg.kind === "car" ? "car" : "walk"} size={18} />
      <div>
        {leg.kind === "car"
          ? t("driveTo", { duration: formatDuration(leg.durationS), place: leg.to.name })
          : t("walkFor", { duration: formatDuration(leg.durationS) })}
        {leg.distanceM ? <span className="muted"> · {formatDistance(leg.distanceM)}</span> : null}
        {from && to && from !== to ? (
          <div>
            {t("platformChange", {
              from: trackLabel(from, before?.vehicle),
              to: trackLabel(to, after?.vehicle),
            })}
          </div>
        ) : null}
        {leg.nearbyExit ? (
          <span className="station-exit">
            {t("nearbyStationExit")} · <bdi>{leg.nearbyExit}</bdi>
          </span>
        ) : null}
        {terminal ? (
          <span className="station-exit">
            <bdi>{terminal}</bdi>
          </span>
        ) : null}
        {leg.steps ? <span className="leg-alert">{t("walkHasSteps")}</span> : null}
        {leg.stepsUnchecked ? <span className="leg-alert">{t("walkStepsUnchecked")}</span> : null}
        {hasWay(leg) ? <WalkSteps leg={leg} index={index} /> : null}
      </div>
    </li>
  );
}

function WalkSteps({ leg, index }: { leg: TransitLeg; index: number }) {
  const [open, setOpen] = useState(false);
  return (
    <details className="leg-stops walk-steps" onToggle={(e) => setOpen(e.currentTarget.open)}>
      <summary>{t("walkSteps")}</summary>
      {open ? <Steps leg={leg} index={index} /> : null}
    </details>
  );
}

const NO_LEGS: [] = [];

function Steps({ leg, index }: { leg: TransitLeg; index: number }) {
  const { formatDistance } = useDistances();
  const { options, rentals, waypoints } = useAppState();
  const dispatch = useDispatch();
  const [found, setFound] = useState<{ route: Route | undefined } | "failed" | undefined>(() =>
    knownSteps(leg, options),
  );
  // (as it was opened: a delay gives the same walk other times)
  const asked = useRef({ leg, options });
  useEffect(() => {
    if (found) return;
    const controller = new AbortController();
    fetchSteps(asked.current.leg, asked.current.options, controller.signal).then(
      (route) => !controller.signal.aborted && setFound({ route }),
      () => !controller.signal.aborted && setFound("failed"),
    );
    return () => controller.abort();
  }, [found]);
  if (!found) return <p role="status">{t("loading")}</p>;
  if (found === "failed")
    return (
      <p role="status">
        {t("walkStepsFailed")}{" "}
        <button type="button" className="link-button" onClick={() => setFound(undefined)}>
          {t("tryAgain")}
        </button>
      </p>
    );
  const { route } = found;
  if (!route) return <p role="status">{t("walkNoSteps")}</p>;
  const { restM } = mappedWay(leg);
  const simulated = new URLSearchParams(window.location.search).has("simulate");
  const fromHere = simulated || (index === 0 && waypoints[0]?.isMyLocation);
  return (
    <>
      {/* (a preview of shared vehicles has no connection to come back to) */}
      {rentals ? null : (
        <>
          <button
            type="button"
            className="action"
            onClick={() =>
              dispatch({ type: "startWalk", leg: index, route, options: walkOptions(options) })
            }
          >
            <Icon name="navigation" size={18} /> {t("walkNavigate")}
          </button>
          {fromHere ? null : (
            <p>
              {t("startsFromHere", {
                from: (index === 0 && waypoints[0]?.name) || leg.from.name,
              })}
            </p>
          )}
        </>
      )}
      <ManeuverList maneuvers={route.maneuvers} shape={route.shape} legs={NO_LEGS} />
      {restM > REST_M ? <p>{t("walkUnmapped", { distance: formatDistance(restM) })}</p> : null}
    </>
  );
}
