import { formatTime } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { useFollowedTrip } from "./followed.ts";

/*
 * What the first page has of a followed trip, so not much: what else belongs to one comes with
 * the directions (FollowTrip.tsx, Following.tsx).
 */

/** On the home screen: back to the trip that runs. */
export function ResumeTrip() {
  const [followed] = useFollowedTrip();
  const dispatch = useDispatch();
  const zoneAt = useZoneAt();
  if (!followed) return null;
  const { end, legs } = { ...followed.trip, ...followed };
  const last = legs.findLast((l) => l.kind === "transit");
  if (!last) return null;
  return (
    // (as the parked car: also on phones)
    <section className="place-list parked-car">
      <ul>
        <li>
          <button
            type="button"
            className="list-item"
            onClick={() => dispatch({ type: "followTrip", ...followed })}
          >
            <Icon name="transit" />
            <span>
              <span className="result-name">{t("followResume")}</span>
              <span className="result-address">
                {last.to.name} · {formatTime(end, zoneAt(last.to.lngLat))}
              </span>
            </span>
          </button>
        </li>
      </ul>
    </section>
  );
}
