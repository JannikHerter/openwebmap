import { useEffect, useState } from "react";
import { Failed, NameButton } from "../directions/PinnedRoutes.tsx";
import { formatDateTimeAt } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { queryFromState } from "../lib/url.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useAppState } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import {
  changeConnections,
  connectionKey,
  renamedConnection,
  type SavedConnection,
  useConnections,
} from "./connections.ts";
import { kept, keyOf, unkept } from "./keep.ts";
import { asFound, type Live } from "./LiveTrip.tsx";
import type { TransitItinerary } from "./motis.ts";

/** The saved one of a connection on the screen, if it is saved. */
export function useSavedConnection(found: TransitItinerary | undefined) {
  const all = useConnections();
  const { waypoints } = useAppState();
  // The key only knows the trains and start time. A trip with stops mustn't update
  // a saved trip on the same trains without those stops.
  if (!found || waypoints.length > 2) return undefined;
  const key = keyOf(found);
  return all.find((c) => connectionKey(c) === key);
}

/** What was known of an opened connection before: it is asked for again at once. */
export const knownBefore = (found: TransitItinerary, own: SavedConnection): Live => ({
  ...asFound(own.now ? unkept(own.now) : found, own.nowAt ?? own.foundAt),
  askedAt: 0,
});

/** Without a connection it is good to know how it stood, and when that was. */
export function useKeepLive(own: SavedConnection | undefined, live: Live | undefined) {
  useEffect(() => {
    if (!own || !live || live.failed || live.at <= (own.nowAt ?? own.foundAt)) return;
    const key = connectionKey(own);
    changeConnections((all) =>
      all.map((c) =>
        connectionKey(c) === key ? { ...c, now: kept(live.trip), nowAt: live.at } : c,
      ),
    );
  }, [own, live]);
}

/** Keeps exactly the connection that is open: its day and trains, not the way in general. */
export function SaveConnection() {
  const state = useAppState();
  const { waypoints, itineraries, selectedRoute, transitRequestedAt } = state;
  const found = itineraries[selectedRoute];
  const own = useSavedConnection(found);
  const zoneAt = useZoneAt();
  const [failed, setFailed] = useState(false);
  const first = found?.legs[0];
  if (!found?.legs.some((l) => l.run) || !first) return null;
  if (state.rentals || waypoints.some((w, i) => !w || (i > 0 && w.isMyLocation))) return null;
  if (waypoints.length > 2) return <p className="fact info">{t("connectionWithStops")}</p>;
  const key = keyOf(found);
  const change = (next: (all: SavedConnection[]) => SavedConnection[]) => changeConnections(next);
  const save = () => {
    const query = queryFromState({ ...state, transitTime: { arriveBy: false } });
    setFailed(
      !change((all) =>
        own
          ? all.filter((c) => connectionKey(c) !== key)
          : [...all, { query, found: kept(found), foundAt: transitRequestedAt }],
      ),
    );
  };
  return (
    <>
      <button type="button" className="link-button" onClick={save}>
        <Icon name="calendar" size={18} />
        <span>
          {own
            ? t("unsaveConnection")
            : `${t("saveConnection")} (${formatDateTimeAt(found.start, zoneAt(first.from.lngLat))})`}
        </span>
      </button>
      {own ? (
        <NameButton
          as="link"
          text={t("nameConnection")}
          name={own.name ?? ""}
          otherwise={waypoints.at(-1)?.name ?? ""}
          failure={t("connectionsFailed")}
          onSave={(name) =>
            change((all) =>
              all.map((c) => (connectionKey(c) === key ? renamedConnection(c, name) : c)),
            )
          }
        />
      ) : null}
      {failed ? <Failed text={t("connectionsFailed")} /> : null}
    </>
  );
}
