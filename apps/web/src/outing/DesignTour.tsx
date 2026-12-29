import { useEffect, useState } from "react";
import { formatDateTimeAt, formatDuration } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import type { Place } from "../search/photon.ts";
import { forNewTour, useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { type DesignApproach, designTour, type TourSuggestion } from "./design.ts";
import { useOutingHome } from "./OutingCard.tsx";

/** Goals a Tour can be designed to (OSM main tags): summits, huts, viewpoints. */
const GOALS = new Set([
  "natural=peak",
  "natural=volcano",
  "tourism=alpine_hut",
  "tourism=wilderness_hut",
  "tourism=viewpoint",
]);

export const isTourGoal = (category: string | undefined): boolean =>
  !!category && GOALS.has(category);

/**
 * "Hike up here" on a goal's card: up to three Tours to it, each a start and an end with the
 * time door to door (design.ts). Choosing one makes it the trip, with an Outing around it.
 */
export function DesignTour({ goal, onClose }: { goal: Place; onClose: () => void }) {
  const state = forNewTour(useAppState());
  const dispatch = useDispatch();
  const [approach, setApproach] = useState<DesignApproach>("transit");
  const home = useOutingHome({ approach: "transit" });
  const [status, setStatus] = useState<"busy" | "done" | "failed">("busy");
  const [suggestions, setSuggestions] = useState<TourSuggestion[]>([]);
  const [starts, setStarts] = useState(0);
  const homeAt = home.place?.lngLat;
  const zoneAt = useZoneAt();
  const { transitTime, options } = state;

  useEffect(() => {
    if (!homeAt) return;
    const controller = new AbortController();
    setStatus("busy");
    designTour(
      {
        goal,
        home: homeAt,
        approach,
        time: transitTime,
        // a Tour is a hike: the hiking level chosen for hikes counts, a wheelchair doesn't hike up
        options: { ...options, wheelchair: false },
      },
      controller.signal,
    )
      .then((found) => {
        // (a run cancelled for a new one: that one answers)
        if (controller.signal.aborted) return;
        setSuggestions(found.suggestions);
        setStarts(found.starts);
        setStatus("done");
      })
      .catch(() => {
        if (!controller.signal.aborted) setStatus("failed");
      });
    return () => controller.abort();
  }, [goal, homeAt?.[0], homeAt?.[1], approach, transitTime, options]);

  const choose = (s: TourSuggestion) =>
    dispatch({
      type: "planTour",
      waypoints: [s.start.place, goal, s.end.place],
      outing: { approach },
      leave: s.leave,
    });

  return (
    <section className="outing-card design-tour" aria-label={t("designTour")}>
      <header>
        <h3>
          <Icon name="mountain" size={18} /> {t("designTour")}
        </h3>
        <button type="button" className="icon-button" aria-label={t("close")} onClick={onClose}>
          <Icon name="close" size={18} />
        </button>
      </header>
      <fieldset className="outing-approach" aria-label={t("outingHow")}>
        {(["transit", "car"] as const).map((a) => (
          <button
            key={a}
            type="button"
            aria-pressed={approach === a}
            className={`chip-button${approach === a ? " active" : ""}`}
            onClick={() => setApproach(a)}
          >
            <Icon name={a === "transit" ? "transit" : "car"} size={16} />
            <span>{t(a === "transit" ? "outingByTransit" : "outingByCar")}</span>
          </button>
        ))}
      </fieldset>
      {home.failed ? <p className="status error">{t("outingNoStart")}</p> : null}
      {status === "busy" && !home.failed ? <p className="status">{t("designTourBusy")}</p> : null}
      {status === "failed" ? <p className="status error">{t("designTourFailed")}</p> : null}
      {status === "done" && !suggestions.length ? (
        <p className="status error">
          {t(
            starts
              ? "designTourNoConnection"
              : approach === "car"
                ? "designTourNoCarPark"
                : "designTourNoStop",
          )}
        </p>
      ) : null}
      {status === "done" && suggestions.length ? (
        <ol className="design-tour-list">
          {suggestions.map((s) => (
            <li key={`${s.start.place.id}|${s.end.place.id}`}>
              <button type="button" className="design-tour-option" onClick={() => choose(s)}>
                <strong>
                  {s.start.place.id === s.end.place.id
                    ? t("designTourThereAndBack", { place: s.start.place.name })
                    : t("designTourFromTo", { from: s.start.place.name, to: s.end.place.name })}
                </strong>
                <span className="muted">
                  {t("designTourTimes", {
                    hike: formatDuration(s.hikeS),
                    total: formatDuration(s.totalS),
                    leave: formatDateTimeAt(s.leave, homeAt && zoneAt(homeAt)),
                  })}
                </span>
              </button>
            </li>
          ))}
        </ol>
      ) : null}
    </section>
  );
}
