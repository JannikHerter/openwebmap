import { useState } from "react";
import { Failed, NameButton } from "../directions/PinnedRoutes.tsx";
import { formatSpan } from "../lib/format.ts";
import { t } from "../lib/i18n.ts";
import { snapshotOf, stateFromUrl } from "../lib/url.ts";
import { useZoneAt } from "../lib/zone.ts";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import {
  changeConnections,
  connectionKey,
  inOrder,
  isOver,
  latest,
  renamedConnection,
  type SavedConnection,
  useConnections,
} from "./connections.ts";
import type { MotisPlace } from "./motis.ts";

/** Exactly these trains, each with its day: beside the pinned routes, which always leave now. */
export function SavedConnections() {
  const all = useConnections();
  const { options } = useAppState();
  const dispatch = useDispatch();
  const zoneAt = useZoneAt();
  const [failed, setFailed] = useState(false);
  if (!all.length) return null;
  const now = Date.now();
  const change = (own: SavedConnection, to?: SavedConnection) =>
    changeConnections((list) =>
      list.flatMap((c) => (connectionKey(c) !== connectionKey(own) ? [c] : to ? [to] : [])),
    );
  return (
    <section className="place-list pinned-routes">
      <h3>{t("savedConnections")}</h3>
      <ul>
        {inOrder(all, now).map((c) => {
          const trip = stateFromUrl(c.query, options);
          const { legs, startTime, endTime } = latest(c);
          const [first, last] = [legs[0], legs.at(-1)];
          const to = trip.waypoints.at(-1);
          if (!first || !last || !to) return null;
          const fails = legs.some((l) => "gone" in l)
            ? "connectionGone"
            : legs.some((l) => l.cancelled)
              ? "cancelled"
              : undefined;
          const start = trip.waypoints[0];
          const clock = (time: string, { lon, lat }: MotisPlace): [number, string] => [
            Date.parse(time),
            zoneAt([lon, lat]),
          ];
          const open = async () => {
            const { unkept } = await import("./keep.ts");
            const found = unkept(c.found);
            // (it left from where the user was then, wherever that is now)
            const from = found.legs[0]?.from.lngLat;
            const there = start ?? (from && { id: "start", name: t("start"), lngLat: from });
            const waypoints = [there ?? null, ...trip.waypoints.slice(1)];
            dispatch({
              type: "openConnection",
              snapshot: {
                ...snapshotOf({ ...trip, waypoints }),
                transitTime: { arriveBy: false, time: found.start },
              },
              found,
              foundAt: c.foundAt,
            });
          };
          return (
            <li key={connectionKey(c)}>
              <button type="button" className="list-item" onClick={open}>
                <Icon name="calendar" />
                <span className="list-item-text">
                  <bdi className="result-name">{c.name || to.name}</bdi>
                  <span className="result-address">
                    {formatSpan(clock(startTime, first.from), clock(endTime, last.to), "–", true)}
                    {isOver(c, now) ? ` · ${t("connectionPast")}` : null}
                    {fails ? <span className="delay"> · {t(fails)}</span> : null}
                    <br />
                    <bdi>{start?.name ?? t("start")}</bdi>
                    {c.name ? (
                      <>
                        {" – "}
                        <bdi>{to.name}</bdi>
                      </>
                    ) : null}
                    {legs.map((l) => (l.tripId ? ` · ${l.displayName ?? ""}` : null))}
                  </span>
                </span>
              </button>
              <NameButton
                as="icon"
                text={t("nameConnection")}
                name={c.name ?? ""}
                otherwise={to.name}
                failure={t("connectionsFailed")}
                onSave={(name) => change(c, renamedConnection(c, name))}
              />
              <button
                type="button"
                className="icon-button small"
                aria-label={t("removePlace", { name: c.name || to.name })}
                onClick={() => setFailed(!change(c))}
              >
                <Icon name="close" size={14} />
              </button>
            </li>
          );
        })}
      </ul>
      {failed ? <Failed text={t("connectionsFailed")} /> : null}
    </section>
  );
}
