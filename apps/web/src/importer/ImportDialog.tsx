import { type ReactNode, useEffect, useMemo, useRef, useState } from "react";
import { flushSync } from "react-dom";
import { mergePlaces } from "../lib/exchange.ts";
import { t, tn } from "../lib/i18n.ts";
import { listsOf, withLists } from "../place/lists.ts";
import { MAX_SAVED } from "../place/saved.ts";
import { changeSaved, useSaved } from "../place/savedStore.ts";
import { useDispatch } from "../state.tsx";
import { TrackDialog } from "../trip/TrackDialog.tsx";
import { type ImportItem, toSaved } from "./item.ts";
import { canLocate, locate } from "./locate.ts";
import { type Imported, readFiles } from "./readFiles.ts";
import "./importDialog.css";

/**
 * Reads the files the user picked and shows what is in them before anything is saved: the places
 * that are ready (list by list), those only roughly known, and those without a position. `onDone`
 * gets what became of it, to be said where the files were picked.
 */
export function ImportDialog({
  files,
  onDone,
}: {
  files: File[];
  onDone: (message?: string) => void;
}) {
  const dispatch = useDispatch();
  const [read, setRead] = useState<Imported>();
  const done = useRef(onDone);
  done.current = onDone;

  useEffect(() => {
    let cancelled = false;
    void readFiles(files.map((blob) => ({ name: blob.name, blob }))).then((found) => {
      if (cancelled) return;
      if (found.tracks?.length) {
        done.current();
        dispatch({ type: "previewGpx", tracks: found.tracks });
      } else if (found.items.length || found.tracks) setRead(found);
      else
        done.current(
          t(
            found.tooBig
              ? "importTooBig"
              : found.damaged
                ? "importDamaged"
                : found.shapes
                  ? "importShapes"
                  : "importNone",
          ),
        );
    });
    return () => {
      cancelled = true;
    };
  }, [files, dispatch]);

  if (read?.tracks)
    return <TrackDialog tracks={read.tracks} fromSettings onClose={() => onDone()} />;
  return read ? (
    <Review read={read} onDone={onDone} />
  ) : (
    <p className="status" role="status">
      {t("importReading")}
    </p>
  );
}

function Review({ read, onDone }: { read: Imported; onDone: (message?: string) => void }) {
  const [saved] = useSaved();
  const [items, setItems] = useState(read.items);
  /** The lists not to import, and the rough places to import all the same. */
  const [leftOut, setLeftOut] = useState<ReadonlySet<string>>(new Set());
  const [wanted, setWanted] = useState<ReadonlySet<number>>(new Set());
  const dialog = useRef<HTMLDialogElement>(null);
  /** What `onDone` gets once the dialog has closed (and the focus is back where it was). */
  const outcome = useRef<string>(undefined);
  useEffect(() => {
    if (!dialog.current?.open) dialog.current?.showModal();
  }, []);

  const { ready, lists, rough, missing } = useMemo(() => {
    // The first list still sets the merge order when copies have different notes or space runs out.
    const byFirstList = new Map<string, ImportItem[]>();
    const lists = new Map<string, ImportItem[]>();
    const rough: Array<{ item: ImportItem; index: number }> = [];
    const missing: ImportItem[] = [];
    for (const [index, item] of items.entries()) {
      if (item.found || (item.lngLat && !item.approximate)) {
        const names = reviewLists(item);
        addToList(byFirstList, names[0] ?? "", item);
        for (const name of names) addToList(lists, name, item);
      } else if (item.lngLat) rough.push({ item, index });
      else missing.push(item);
    }
    return { ready: [...byFirstList.values()].flat(), lists: [...lists], rough, missing };
  }, [items]);

  const places = useMemo(() => {
    // (the card of such a place must not look as if it were exact)
    const near = rough.flatMap(({ item, index }) =>
      wanted.has(index)
        ? [{ ...item, extra: { address: t("importRoughAddress"), ...item.extra } }]
        : [],
    );
    return toSaved(chosenItems([...ready, ...near], leftOut), saved);
  }, [ready, rough, leftOut, wanted, saved]);
  const preview = useMemo(() => mergePlaces(saved, places), [saved, places]);
  const { skipped } = preview;
  const count = preview.added + preview.updated;

  const save = () => {
    let merged = preview;
    const kept = changeSaved((now) => {
      merged = mergePlaces(now, places);
      return merged.saved;
    });
    const n = merged.added + merged.updated;
    if (kept)
      outcome.current = merged.skipped
        ? t("importFull", { n, skipped: merged.skipped, max: MAX_SAVED })
        : n
          ? tn("importedN", n)
          : t("importNone");
    dialog.current?.close();
  };

  return (
    <dialog
      ref={dialog}
      className="qr-dialog import-dialog"
      aria-label={t("importPlaces")}
      onClose={() => onDone(outcome.current)}
    >
      <h2>{t("importPlaces")}</h2>
      {/* (what is missing comes first: the lists below can be long) */}
      {read.tooBig ? <p>{t("importTooBig")}</p> : null}
      {read.damaged ? <p>{t("importDamaged")}</p> : null}
      <Lookup items={items} setItems={setItems} />
      {ready.length ? (
        <section>
          <h3>{tn("importReady", ready.length)}</h3>
          {lists.map(([list, of]) => (
            <div key={list} className="import-list">
              <Tick
                checked={!leftOut.has(list)}
                onChange={() => setLeftOut(toggled(leftOut, list))}
              >
                {list || t("notOnList")}
              </Tick>
              <ListDetails items={of} />
            </div>
          ))}
        </section>
      ) : null}
      {rough.length ? (
        <section>
          <h3>{tn("importRough", rough.length)}</h3>
          <p className="hint">{t("importRoughHint")}</p>
          <Tick
            checked={rough.every(({ index }) => wanted.has(index))}
            onChange={(on) => setWanted(new Set(on ? rough.map(({ index }) => index) : []))}
          >
            {t("importAll")}
          </Tick>
          <PlaceDetails items={rough}>
            {(rows) =>
              rows.map(({ item, index }) => (
                <Tick
                  key={index}
                  checked={wanted.has(index)}
                  onChange={() => setWanted(toggled(wanted, index))}
                >
                  {item.name}
                </Tick>
              ))
            }
          </PlaceDetails>
        </section>
      ) : null}
      {missing.length ? (
        <section>
          <h3>{tn("importMissing", missing.length)}</h3>
          <p className="hint">{t("importMissingHint")}</p>
          <ListDetails items={missing} />
        </section>
      ) : null}
      {read.shapes ? <p className="hint">{t("importShapes")}</p> : null}
      <div className="import-actions">
        {skipped ? <p>{t("transferFull", { skipped, max: MAX_SAVED })}</p> : null}
        {places.length > 0 && count === 0 && skipped === 0 ? (
          <p>{t("importAlreadySaved")}</p>
        ) : null}
        <button type="button" className="action primary" disabled={count === 0} onClick={save}>
          {tn("importSave", count)}
        </button>
        <button type="button" className="action" onClick={() => dialog.current?.close()}>
          {t("cancel")}
        </button>
      </div>
    </dialog>
  );
}

/** A row appears in every list it belongs to, or in the group for no list (""). */
function reviewLists(item: ImportItem): string[] {
  const lists = listsOf(item.extra);
  return lists.length ? lists : [""];
}

/** A ready row needs a checked list. Rough places passed here were ticked individually. */
function chosenItems(items: ImportItem[], leftOut: ReadonlySet<string>): ImportItem[] {
  if (!leftOut.size) return items;
  return items.flatMap((item) => {
    const lists = reviewLists(item);
    const kept = lists.filter((list) => !leftOut.has(list));
    if (!kept.length && !item.approximate) return [];
    if (kept.length === lists.length) return [item];
    return [{ ...item, extra: withLists(item.extra, kept) }];
  });
}

function addToList(lists: Map<string, ImportItem[]>, name: string, item: ImportItem) {
  const list = lists.get(name);
  if (list) list.push(item);
  else lists.set(name, [item]);
}

/** As in PlaceRows, show the first 50 places, then 200 more at a time. */
const PAGE = 50;

/** A closed group needs only its count. The selection always covers the whole group. */
function PlaceDetails<T>({ items, children }: { items: T[]; children: (rows: T[]) => ReactNode }) {
  const [limit, setLimit] = useState(0);
  return (
    <details onToggle={(event) => setLimit(event.currentTarget.open ? PAGE : 0)}>
      <summary>{tn("sharedListPlaces", items.length)}</summary>
      {limit ? children(items.slice(0, limit)) : null}
      {limit && limit < items.length ? (
        <button
          type="button"
          className="link-button"
          onClick={(event) => {
            // Keep the keyboard at the first new place when the button moves or disappears.
            const group = event.currentTarget.closest("details");
            flushSync(() => setLimit(limit + 4 * PAGE));
            const next = group?.querySelectorAll<HTMLElement>("li, input")[limit];
            next?.focus({ preventScroll: true });
          }}
        >
          {t("showMorePlaces", { n: items.length - limit })}
        </button>
      ) : null}
    </details>
  );
}

function ListDetails({ items }: { items: ImportItem[] }) {
  return (
    <PlaceDetails items={items}>
      {(rows) => (
        <ul>
          {rows.map((item, i) => (
            // biome-ignore lint/suspicious/noArrayIndexKey: a file can have one twice
            <Row key={i} item={item} />
          ))}
        </ul>
      )}
    </PlaceDetails>
  );
}

function toggled<T>(set: ReadonlySet<T>, value: T): ReadonlySet<T> {
  const next = new Set(set);
  if (!next.delete(value)) next.add(value);
  return next;
}

function Tick({
  checked,
  onChange,
  children,
}: {
  checked: boolean;
  onChange: (on: boolean) => void;
  children: ReactNode;
}) {
  return (
    <label className="settings-option">
      <input type="checkbox" checked={checked} onChange={(e) => onChange(e.target.checked)} />
      <span dir="auto">{children}</span>
    </label>
  );
}

function Row({ item }: { item: ImportItem }) {
  const address = item.found ? item.found.address : item.extra.address;
  return (
    <li tabIndex={-1}>
      <span dir="auto">{item.found?.name ?? item.name}</span>
      {address ? (
        <span className="muted" dir="auto">
          {address}
        </span>
      ) : null}
    </li>
  );
}

/** Asks before names and addresses go to our search, for the places the file has no position for. */
function Lookup({
  items,
  setItems,
}: {
  items: ImportItem[];
  setItems: (change: (now: ImportItem[]) => ImportItem[]) => void;
}) {
  const [state, setState] = useState<{ done: number; of: number } | "failed" | "done">();
  const running = useRef<AbortController>(undefined);
  useEffect(() => () => running.current?.abort(), []);
  const open = items.filter(canLocate).length;

  const start = async () => {
    const controller = new AbortController();
    running.current = controller;
    let done = 0;
    let news = new Map<number, ImportItem>();
    const show = () => {
      const found = news;
      news = new Map();
      setItems((now) => now.map((item, i) => found.get(i) ?? item));
    };
    setState({ done, of: open });
    try {
      await locate(
        items,
        (index, found) => {
          if (controller.signal.aborted) return;
          news.set(index, found);
          // (thousands of rows are not drawn anew for every answer)
          if (news.size >= 20) show();
          setState({ done: ++done, of: open });
        },
        controller.signal,
      );
      setState("done");
    } catch {
      setState(controller.signal.aborted ? undefined : "failed");
      // (what is still being asked must not start the progress anew)
      controller.abort();
    }
    show();
  };

  if (typeof state === "object")
    return (
      <div className="import-lookup">
        <p>{t("importLookingUp", { done: state.done, n: state.of })}</p>
        <progress value={state.done} max={state.of} aria-label={t("importLookup")} />
        <button type="button" className="action" onClick={() => running.current?.abort()}>
          {t("importLookupStop")}
        </button>
      </div>
    );
  if (!open || state === "done") return null;
  return (
    <div className="import-lookup">
      <p>{tn("importLookupHint", open)}</p>
      {state === "failed" ? <p role="alert">{t("importLookupFailed")}</p> : null}
      <button type="button" className="action primary" onClick={() => void start()}>
        {t("importLookup")}
      </button>
    </div>
  );
}
