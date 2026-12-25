import { useRef, useState } from "react";
import { t } from "../lib/i18n.ts";
import { readStored, useStored, writeStored } from "../lib/storage.ts";
import { queryFromState, snapshotOf, stateFromUrl } from "../lib/url.ts";
import { myLocationPlace } from "../search/PlaceInput.tsx";
import { activeTrack, useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { MAX_PIN_NAME, pinName, pinOf, renamedPin } from "./pins.ts";

const KEY = "pinned-routes";
const NONE: string[] = [];
const MODES = { auto: "car", bicycle: "bike", pedestrian: "walk", transit: "transit" } as const;

export const readPinned = (): string[] => readStored(KEY, NONE);

/** Changes the pins from what is stored now. False: the browser didn't store it, they are as before. */
export const changePinned = (change: (pins: string[]) => string[]): boolean =>
  writeStored(KEY, change(readPinned()));

/** Store only the trip query. A GPS start stays empty until the shortcut is opened. */
export function usePinned() {
  return useStored(KEY, NONE)[0];
}

const withoutTrip = (pins: string[], trip: string) => {
  const own = pinOf(pins, trip);
  return pins.filter((p) => p !== own);
};

export function Failed({ text }: { text: string }) {
  return (
    <p role="alert" className="fact error">
      {text}
    </p>
  );
}

const NAME_BUTTONS = {
  tile: "tile-button",
  link: "link-button",
  icon: "icon-button small",
} as const;

/** Names a pinned trip, in a dialog of its own: pinning stays one tap. */
function NamePin({ pin, as }: { pin: string; as: keyof typeof NAME_BUTTONS }) {
  return (
    <NameButton
      as={as}
      text={t("nameRoute")}
      name={pinName(pin)}
      otherwise={stateFromUrl(pin).waypoints.at(-1)?.name ?? ""}
      failure={t("routePinFailed")}
      onSave={(name) =>
        changePinned((pins) => {
          const own = pinOf(pins, pin);
          return pins.map((p) => (p === own ? renamedPin(p, name) : p));
        })
      }
    />
  );
}

/** Asks for the user's name of a pinned trip or a saved connection. */
export function NameButton({
  as,
  text,
  name,
  otherwise,
  failure,
  onSave,
}: {
  as: keyof typeof NAME_BUTTONS;
  text: string;
  name: string;
  /** What it is called without a name. */
  otherwise: string;
  failure: string;
  /** False: it couldn't be stored. */
  onSave: (name: string) => boolean;
}) {
  const dialog = useRef<HTMLDialogElement>(null);
  const input = useRef<HTMLInputElement>(null);
  const [failed, setFailed] = useState(false);
  const label = t("offlineRename", { name: name || otherwise });
  return (
    <>
      <button
        type="button"
        className={NAME_BUTTONS[as]}
        {...(as === "icon" ? { "aria-label": label, title: label } : {})}
        onClick={() => {
          if (!input.current) return;
          input.current.value = name;
          setFailed(false);
          dialog.current?.showModal();
          input.current.select();
        }}
      >
        {as === "icon" ? (
          <Icon name="edit" size={14} />
        ) : (
          <>
            <span className={as === "tile" ? "tile-icon" : undefined}>
              <Icon name="edit" size={18} />
            </span>
            <span>{text}</span>
          </>
        )}
      </button>
      <dialog ref={dialog} className="report-dialog" aria-label={label}>
        <form
          method="dialog"
          onSubmit={(event) => {
            if (!onSave(input.current?.value ?? "")) {
              event.preventDefault();
              setFailed(true);
            }
          }}
        >
          <label className="report-text">
            {t("listName")}
            <input
              ref={input}
              type="text"
              dir="auto"
              maxLength={MAX_PIN_NAME}
              autoComplete="off"
              placeholder={t("nameRouteHint")}
            />
          </label>
          <p className="dialog-note">{t("offlineNameHint", { name: otherwise })}</p>
          {failed ? <Failed text={failure} /> : null}
          <div className="report-actions">
            <button type="button" className="link-button" onClick={() => dialog.current?.close()}>
              {t("cancel")}
            </button>
            <button type="submit" className="action primary">
              {t("save")}
            </button>
          </div>
        </form>
      </dialog>
    </>
  );
}

export function PinRoute() {
  const state = useAppState();
  const pins = usePinned();
  const [failed, setFailed] = useState(false);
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
  const pin = pinOf(pins, query);
  return (
    <>
      <button
        type="button"
        className={transit ? "link-button" : `tile-button${pin ? " active" : ""}`}
        onClick={() =>
          setFailed(
            !changePinned((now) =>
              pin ? withoutTrip(now, query) : [query, ...withoutTrip(now, query)],
            ),
          )
        }
      >
        <span className={transit ? undefined : "tile-icon"}>
          <Icon name="star" size={18} filled={!!pin} />
        </span>
        {/* (beside "Save this connection": what makes the two different) */}
        <span>{t(pin ? "unpinRoute" : transit ? "pinRouteNow" : "pinRoute")}</span>
      </button>
      {pin ? <NamePin pin={pin} as={transit ? "link" : "tile"} /> : null}
      {failed ? <Failed text={t("routePinFailed")} /> : null}
    </>
  );
}

export function PinnedRoutes() {
  const dispatch = useDispatch();
  const { options } = useAppState();
  const pins = usePinned();
  const [failed, setFailed] = useState(false);
  if (!pins.length) return null;
  return (
    <section className="place-list pinned-routes">
      <h3>{t("pinnedRoutes")}</h3>
      <ul>
        {pins.map((pin) => {
          const trip = stateFromUrl(pin, options);
          const to = trip.waypoints.at(-1);
          if (trip.view !== "directions" || !to) return null;
          const mode = MODES[trip.mode];
          const start = trip.waypoints[0];
          const name = pinName(pin);
          const open = () => {
            dispatch({ type: "openPinnedRoute", snapshot: snapshotOf(trip) });
            if (!start) {
              myLocationPlace()
                .then((place) => dispatch({ type: "fillStart", place }))
                .catch(() => {}); // permission denied: the start is editable
            }
          };
          return (
            // (the same row under another name)
            <li key={renamedPin(pin, "")}>
              <button type="button" className="list-item" onClick={open}>
                <Icon name={mode} />
                <span className="list-item-text">
                  <bdi className="result-name">{name || to.name}</bdi>
                  <span className="result-address">
                    {t(mode)} · <bdi>{start?.name ?? t("myLocation")}</bdi>
                    {/* (the name says nothing about where it goes) */}
                    {name ? (
                      <>
                        {" – "}
                        <bdi>{to.name}</bdi>
                      </>
                    ) : null}
                  </span>
                </span>
              </button>
              <NamePin pin={pin} as="icon" />
              <button
                type="button"
                className="icon-button small"
                aria-label={t("removePlace", { name: name || to.name })}
                onClick={() => setFailed(!changePinned((now) => now.filter((p) => p !== pin)))}
              >
                <Icon name="close" size={14} />
              </button>
            </li>
          );
        })}
      </ul>
      {failed ? <Failed text={t("routePinFailed")} /> : null}
    </section>
  );
}
