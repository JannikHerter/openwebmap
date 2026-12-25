import type * as maplibregl from "maplibre-gl";
import { useEffect, useMemo, useRef, useState, useSyncExternalStore } from "react";
import { t, tn } from "../lib/i18n.ts";
import { MAX_QR_LENGTH } from "../lib/transfer.ts";
import { gl } from "../map/gl.ts";
import { useMap } from "../map/MapView.tsx";
import { tripShown, useAppState, useDispatch } from "../state.tsx";
import { AddressText } from "../ui/AddressText.tsx";
import { categoryIcon } from "../ui/categories.ts";
import { Icon } from "../ui/Icon.tsx";
import { fitPadding } from "../ui/layout.ts";
import { QrCode } from "../ui/QrDialog.tsx";
import type { SavedPlace } from "./saved.ts";
import { readSaved, useSaved } from "./savedStore.ts";
import {
  encodeList,
  LIST_PARAM,
  LONG_LINK,
  linkOfJson,
  MAX_SHARED_PLACES,
  placeKey,
  readSharedList,
  type SharedList,
  shareablePlaces,
  withSavedCopy,
} from "./sharedList.ts";

/*
 * A list someone shared by link (`#list=…`, see sharedList.ts): shown on the home panel and
 * as dots on the map until it is closed. The value leaves the address bar at once (so links
 * copied from here and the tab's history entry don't carry it; the browser's global history
 * has seen it already) and is kept in sessionStorage, so a reload of the tab still shows it.
 */

const SESSION_KEY = "owm:shared-list";

type Opened =
  | { status: "loading" }
  // fromLink: just opened from a link, not restored on a reload (which keeps the map's view)
  | { status: "ready"; list: SharedList; fromLink: boolean }
  | { status: "invalid" };

let opened: Opened | undefined;
const listeners = new Set<() => void>();
function setOpened(next: Opened | undefined) {
  opened = next;
  for (const l of listeners) l();
}

function session(value?: string | null): string | undefined {
  try {
    if (value === null) sessionStorage.removeItem(SESSION_KEY);
    else if (value) sessionStorage.setItem(SESSION_KEY, value);
    return sessionStorage.getItem(SESSION_KEY) ?? undefined;
  } catch {
    return value ?? undefined;
  }
}

/** Takes `list=…` out of the address bar; its value, if there was one. */
function takeFromHash(): string | undefined {
  const hash = new URLSearchParams(window.location.hash.slice(1));
  const value = hash.get(LIST_PARAM);
  if (!value) return undefined;
  hash.delete(LIST_PARAM);
  const rest = hash.toString();
  window.history.replaceState(
    window.history.state,
    "",
    `${window.location.origin}${window.location.pathname}${window.location.search}${rest ? `#${rest}` : ""}`,
  );
  return value;
}

function open(value: string, fromLink: boolean) {
  session(value);
  setOpened({ status: "loading" });
  void readSharedList(value).then((list) =>
    setOpened(list ? { status: "ready", list, fromLink } : { status: "invalid" }),
  );
}

{
  const value = takeFromHash();
  const restored = value ? undefined : session();
  if (value) open(value, true);
  else if (restored) open(restored, false);
  // a list link opened in a tab that already shows the app only changes the hash
  window.addEventListener("hashchange", () => {
    const next = takeFromHash();
    if (next) open(next, true);
  });
}

/** The user's own saved place for one of the list's, if any: its card then shows it saved. */
const ownOr = (p: SavedPlace) => readSaved().find((s) => placeKey(s) === placeKey(p)) ?? p;

export function closeSharedList() {
  session(null);
  setOpened(undefined);
}

export function useSharedList(): Opened | undefined {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => opened,
  );
}

/** The opened shared list on the home panel: its places, "Save a copy", close. */
export function SharedListSection() {
  const current = useSharedList();
  const [saved, setSaved] = useSaved();
  // (for the list it was said of: another one may be opened in this tab)
  const [message, setMessage] = useState<{ list: SharedList; text: string }>();
  const dispatch = useDispatch();
  if (!current || current.status === "loading") return null;
  const close = (
    <button
      type="button"
      className="icon-button small"
      aria-label={t("closeSharedList")}
      title={t("closeSharedList")}
      onClick={closeSharedList}
    >
      <Icon name="close" size={14} />
    </button>
  );
  if (current.status === "invalid")
    return (
      <section className="place-list shared-list" aria-label={t("sharedList")}>
        <div className="shared-list-header">
          <h3>{t("sharedList")}</h3>
          {close}
        </div>
        <p className="hint">{t("sharedListInvalid")}</p>
      </section>
    );
  const { list } = current;
  const keys = new Set(saved.map(placeKey));
  const isSaved = (p: SavedPlace) => keys.has(placeKey(p));
  const copied = withSavedCopy(saved, list, t("sharedList"));
  // (with places that don't fit, the button says so)
  const allSaved = copied.saved === saved && !copied.skipped;
  const n = list.places.length;
  return (
    <section className="place-list shared-list" aria-label={t("sharedList")}>
      <div className="shared-list-header">
        <h3>{t("sharedList")}</h3>
        {close}
      </div>
      <div className="shared-list-intro">
        {list.name ? <strong>{list.name}</strong> : null}
        <span className="muted">
          {tn("sharedListPlaces", n)} · {t("sharedListHint")}
        </span>
      </div>
      <ul>
        {list.places.map((p) => (
          <li key={placeKey(p)}>
            <button
              type="button"
              className="list-item"
              onClick={() => dispatch({ type: "showPlace", place: ownOr(p) })}
            >
              <Icon name={isSaved(p) ? "star" : categoryIcon(p.category)} />
              <span>
                <span className="result-name">{p.name}</span>
                {p.address ? (
                  <span className="result-address">
                    <AddressText text={p.address} />
                  </span>
                ) : null}
                {p.note ? <span className="shared-note">{p.note}</span> : null}
              </span>
            </button>
          </li>
        ))}
      </ul>
      <div className="shared-list-actions">
        <button
          type="button"
          className="action primary"
          disabled={allSaved}
          onClick={() => {
            // (from what is stored now: another tab may have saved something since)
            let copy: ReturnType<typeof withSavedCopy> | undefined;
            const kept = setSaved((prev) => {
              copy = withSavedCopy(prev, list, t("sharedList"));
              return copy.saved;
            });
            if (!copy || !kept) return setMessage(undefined);
            setMessage({
              list,
              text: copy.skipped
                ? t("sharedListFull", { n: copy.added, skipped: copy.skipped })
                : t("sharedListSaved", { name: copy.name, n: copy.added }),
            });
          }}
        >
          <Icon name="star" size={16} /> {t("sharedListSave")}
        </button>
      </div>
      {message?.list === list ? (
        <p className="status" role="status">
          {message.text}
        </p>
      ) : null}
    </section>
  );
}

/**
 * The opened list's places as dots on the map (a tap opens the place). The map shows the
 * whole list once when it is opened from a link. Hidden while planning or following a route.
 */
export function SharedListMarkers() {
  const map = useMap();
  const current = useSharedList();
  const state = useAppState();
  const dispatch = useDispatch();
  const list = current?.status === "ready" ? current.list : undefined;
  const fromLink = current?.status === "ready" && current.fromLink;
  const visible = Boolean(list) && !tripShown(state) && state.view !== "navigating";

  useEffect(() => {
    if (!map || !list || !visible) return;
    const markers: maplibregl.Marker[] = list.places.map((p) => {
      const el = document.createElement("button");
      el.type = "button";
      el.className = "marker shared-place";
      el.title = p.name;
      el.setAttribute("aria-label", p.name);
      el.addEventListener("click", (e) => {
        // not also a tap on the map below
        e.stopPropagation();
        dispatch({ type: "showPlace", place: ownOr(p) });
      });
      return new gl.Marker({ element: el }).setLngLat(p.lngLat).addTo(map);
    });
    return () => {
      for (const m of markers) m.remove();
    };
  }, [map, list, visible, dispatch]);

  const shown = useRef<SharedList | undefined>(undefined);
  useEffect(() => {
    if (!map || !list || !fromLink || shown.current === list) return;
    shown.current = list;
    const lons = list.places.map((p) => p.lngLat[0]);
    const lats = list.places.map((p) => p.lngLat[1]);
    const [w, e, s, n] = [
      Math.min(...lons),
      Math.max(...lons),
      Math.min(...lats),
      Math.max(...lats),
    ];
    // (also a single place: clear of the list's card, like a wider list)
    map.fitBounds(
      [
        [w, s],
        [e, n],
      ],
      {
        ...fitPadding(map, 60),
        maxZoom: Math.max(map.getZoom(), 15),
        duration: 0,
      },
    );
  }, [map, list, fromLink]);

  return null;
}

/** "Share list": the list as a link (and QR code when short enough), with or without notes. */
export function ShareListDialog({
  name,
  places,
  onClose,
}: {
  /** Undefined for the general list. */
  name?: string;
  places: SavedPlace[];
  onClose: () => void;
}) {
  const ref = useRef<HTMLDialogElement>(null);
  const [withNotes, setWithNotes] = useState(false);
  const [link, setLink] = useState<string>();
  const [copied, setCopied] = useState(false);
  const [saved] = useSaved();
  const shared = useMemo(
    () => shareablePlaces(places, withNotes, saved),
    [places, withNotes, saved],
  );
  const hasNotes = places.some((p) => p.note && !p.label);
  const title = t("shareListNamed", { name: name ?? t("savedPlaces") });

  useEffect(() => {
    const dialog = ref.current;
    if (dialog && !dialog.open) dialog.showModal();
  }, []);

  // (by content: the places come new with every render of the card or panel behind)
  const tooMany = shared.length > MAX_SHARED_PLACES;
  const json = shared.length && !tooMany ? encodeList({ name: name ?? "", places: shared }) : "";
  useEffect(() => {
    let cancelled = false;
    setLink(undefined);
    if (json)
      void linkOfJson(json).then((l) => {
        if (!cancelled) setLink(l);
      });
    return () => {
      cancelled = true;
    };
  }, [json]);

  async function send() {
    if (!link) return;
    if (navigator.share) {
      try {
        await navigator.share({ title: name ?? t("savedPlaces"), url: link });
        return;
      } catch {
        // cancelled — fall back to copying
      }
    }
    copy();
  }

  function copy() {
    if (!link) return;
    navigator.clipboard
      ?.writeText(link)
      .then(() => {
        setCopied(true);
        setTimeout(() => setCopied(false), 2000);
      })
      .catch(() => window.prompt(t("copyThisLink"), link));
  }

  return (
    <dialog
      ref={ref}
      className="qr-dialog share-list-dialog"
      data-url={link}
      aria-label={title}
      onClose={onClose}
      onClick={(e) => {
        // click on the backdrop closes
        if (e.target === ref.current) ref.current?.close();
      }}
      onKeyDown={() => {}}
    >
      <h2>{title}</h2>
      {link && link.length <= MAX_QR_LENGTH ? <QrCode text={link} /> : null}
      <p className="dialog-note">
        {t("shareListHint")}
        {shared.length < places.length ? ` ${t("shareListNoHome")}` : null}
      </p>
      {hasNotes ? (
        <label className="check-row">
          <input
            type="checkbox"
            checked={withNotes}
            onChange={(e) => setWithNotes(e.target.checked)}
          />
          {t("shareListNotes")}
        </label>
      ) : null}
      {tooMany ? (
        <p className="dialog-note warning">
          {t("shareListTooMany", { n: shared.length, max: MAX_SHARED_PLACES })}
        </p>
      ) : null}
      {link && link.length > LONG_LINK ? (
        <p className="dialog-note warning">{t("shareListLong")}</p>
      ) : null}
      <div className="settings-actions">
        <button
          type="button"
          className="action primary"
          disabled={!link}
          onClick={() => void send()}
        >
          <Icon name="share" size={16} /> {t("share")}
        </button>
        <button type="button" className="action" disabled={!link} onClick={copy}>
          <Icon name="copy" size={16} /> {copied ? t("linkCopied") : t("copyLink")}
        </button>
        <button type="button" className="action" onClick={() => ref.current?.close()}>
          {t("close")}
        </button>
      </div>
    </dialog>
  );
}
