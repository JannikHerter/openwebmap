import { useRef, useState } from "react";
import { FILE_TYPES, openFiles } from "../file/intake.ts";
import { t, tn } from "../lib/i18n.ts";
import { useMap } from "../map/MapView.tsx";
import { useAppState, useDispatch } from "../state.tsx";
import { Icon } from "../ui/Icon.tsx";
import { fitPlaces } from "../ui/layout.ts";
import { ListIcon } from "./ListIcon.tsx";
import {
  groupByList,
  listsOf,
  MAX_LIST_NAME,
  splitEmoji,
  withoutList,
  withRenamedList,
} from "./lists.ts";
import { PlaceRows } from "./PlaceList.tsx";
import { removePlace } from "./removePlace.ts";
import { ShareListDialog } from "./SharedList.tsx";
import { renameHidden, useHiddenLists } from "./savedOnMap.ts";
import { changeSaved, changeWithUndo, readSaved, useSaved } from "./savedStore.ts";
import "./savedPanel.css";

/** The saved places by list: all the lists, or the one that is open (`savedList`). */
export function SavedPanel() {
  const { savedList } = useAppState();
  return savedList === undefined ? <Lists /> : <List key={savedList} list={savedList} />;
}

/** A list's name without its emoji; "" is the places on no list. */
const titleOf = (list: string | undefined) =>
  list ? splitEmoji(list).text || list : t("notOnList");

function Lists() {
  const [saved] = useSaved();
  const dispatch = useDispatch();
  const [hidden, setHidden] = useHiddenLists();
  const groups = groupByList(saved);
  const picker = useRef<HTMLInputElement>(null);
  return (
    <section className="saved-panel" aria-label={t("savedPlaces")}>
      <h2>{t("savedPlaces")}</h2>
      {groups.length ? (
        <ul className="place-list">
          {groups.map(({ list, places }) => (
            <li key={list ?? ""}>
              <button
                type="button"
                className="list-item"
                onClick={() => dispatch({ type: "showSaved", list: list ?? "" })}
              >
                <ListIcon emoji={list && splitEmoji(list).emoji} />
                <span>
                  <span className="result-name">{titleOf(list)}</span>
                  <span className="result-address">{tn("sharedListPlaces", places.length)}</span>
                </span>
              </button>
              <button
                type="button"
                className="icon-button small list-eye"
                aria-pressed={!hidden.includes(list ?? "")}
                aria-label={t("listOnMapNamed", { name: titleOf(list) })}
                title={t("listOnMap")}
                onClick={() => setHidden(list ?? "", !hidden.includes(list ?? ""))}
              >
                <Icon name={hidden.includes(list ?? "") ? "eyeOff" : "eye"} size={18} />
              </button>
            </li>
          ))}
        </ul>
      ) : (
        <p className="status">{t("noSavedPlaces")}</p>
      )}
      <p className="hint">{t("savedHint")}</p>
      <div className="saved-actions">
        <button type="button" className="action" onClick={() => picker.current?.click()}>
          <Icon name="map" size={16} />
          <span>{t("openFile")}</span>
        </button>
        <input
          ref={picker}
          type="file"
          accept={FILE_TYPES}
          multiple
          hidden
          onChange={(e) => {
            openFiles([...(e.target.files ?? [])]);
            // the same file can be picked again
            e.target.value = "";
          }}
        />
      </div>
      <p className="hint">{t("fileHint")}</p>
    </section>
  );
}

function List({ list }: { list: string }) {
  const map = useMap();
  const [saved] = useSaved();
  const [hidden, setHidden] = useHiddenLists();
  const onMap = !hidden.includes(list);
  const dispatch = useDispatch();
  const [task, setTask] = useState<"rename" | "delete" | "share">();
  const places = saved.filter((p) => (list ? listsOf(p).includes(list) : !listsOf(p).length));
  const title = titleOf(list);
  const toggle = (next: typeof task) => setTask(task === next ? undefined : next);

  const remove = (andPlaces: boolean) => {
    changeWithUndo(t("listDeleted", { name: title }), (now) => withoutList(now, list, andPlaces));
    // back to where the list was opened: the home screen or all the lists
    window.history.back();
  };

  return (
    <section className="saved-panel" aria-label={title}>
      <h2>
        <ListIcon emoji={splitEmoji(list).emoji} size={22} /> {title}
      </h2>
      <p className="muted">
        {places.length ? tn("sharedListPlaces", places.length) : t("listEmpty")}
      </p>
      {places.length ? (
        <div className="saved-actions">
          <button
            type="button"
            className={`chip-button${onMap ? " active" : ""}`}
            aria-pressed={onMap}
            onClick={() => setHidden(list, onMap)}
          >
            <Icon name={onMap ? "eye" : "eyeOff"} size={16} /> {t("listOnMap")}
          </button>
          <button
            type="button"
            className="chip-button"
            onClick={() => {
              setHidden(list, false);
              if (map) fitPlaces(map, places);
            }}
          >
            <Icon name="map" size={16} /> {t("listZoom")}
          </button>
          {list ? (
            <button
              type="button"
              className="chip-button"
              aria-expanded={task === "rename"}
              onClick={() => toggle("rename")}
            >
              <Icon name="edit" size={16} /> {t("renameList")}
            </button>
          ) : null}
          {/* home and work alone: nothing to share */}
          {places.some((p) => !p.label) ? (
            <button type="button" className="chip-button" onClick={() => setTask("share")}>
              <Icon name="share" size={16} /> {t("shareList")}
            </button>
          ) : null}
          {list ? (
            <button
              type="button"
              className="chip-button"
              aria-expanded={task === "delete"}
              onClick={() => toggle("delete")}
            >
              <Icon name="trash" size={16} /> {t("deleteList")}
            </button>
          ) : null}
        </div>
      ) : null}
      {task === "rename" ? (
        <RenameList
          list={list}
          onDone={(name) => {
            setTask(undefined);
            if (name !== list) dispatch({ type: "showSaved", list: name });
          }}
        />
      ) : null}
      {task === "delete" ? (
        <div className="saved-form">
          <button type="button" className="action" onClick={() => remove(false)}>
            {t("deleteListKeep")}
          </button>
          <button type="button" className="action danger" onClick={() => remove(true)}>
            {t("deleteListAll")}
          </button>
          <p className="hint">{t("deleteListHint")}</p>
        </div>
      ) : null}
      {task === "share" ? (
        <ShareListDialog
          {...(list ? { name: list } : {})}
          places={places}
          onClose={() => setTask(undefined)}
        />
      ) : null}
      <div className="place-list">
        <PlaceRows
          places={places}
          remember={`list:${list}`}
          onOpen={(place) => dispatch({ type: "showPlace", place, fromDirectory: true })}
          onRemove={(p) => removePlace(p, list || undefined)}
        />
      </div>
    </section>
  );
}

/** Offered as a list's icon; any other emoji can be typed. */
const ICONS = ["⭐", "❤️", "🍽️", "☕", "🍺", "🏖️", "⛰️", "🏛️", "🛏️", "🛍️", "🎉", "👪"];

function RenameList({ list, onDone }: { list: string; onDone: (name: string) => void }) {
  const [text, setText] = useState(() => splitEmoji(list).text);
  const [icon, setIcon] = useState(() => splitEmoji(list).emoji);
  // an emoji typed (or pasted) at the start of the name is the icon
  const typed = splitEmoji(text.trim());
  const name = typed.emoji || !icon ? text : `${icon} ${text}`;
  const chosen = typed.emoji ?? icon;
  const icons = chosen && !ICONS.includes(chosen) ? [chosen, ...ICONS] : ICONS;

  const save = () => {
    let result = { saved: readSaved(), name: list };
    const change = (now: typeof result.saved) => {
      result = withRenamedList(now, list, name);
      return result.saved;
    };
    const names = new Set(readSaved().flatMap(listsOf));
    change(readSaved());
    // the name of another list: the two become one, which only "Undo" can part again
    const merged = result.name !== list && names.has(result.name);
    if (merged)
      changeWithUndo(t("listsMerged", { from: titleOf(list), name: titleOf(result.name) }), change);
    else if (!changeSaved(change)) return;
    renameHidden(list, result.name, merged);
    onDone(result.name);
  };

  return (
    <form
      className="saved-form"
      onSubmit={(e) => {
        e.preventDefault();
        save();
      }}
    >
      <label className="saved-field">
        <span>{t("listName")}</span>
        <input
          type="text"
          value={text}
          maxLength={MAX_LIST_NAME}
          // biome-ignore lint/a11y/noAutofocus: "Rename" was just pressed, to type a name
          autoFocus
          onChange={(e) => setText(e.target.value)}
        />
      </label>
      <fieldset className="saved-icons" aria-label={t("listIcon")}>
        <button
          type="button"
          className={`chip-button${chosen ? "" : " active"}`}
          aria-pressed={!chosen}
          onClick={() => {
            setText(typed.emoji ? typed.text : text);
            setIcon(undefined);
          }}
        >
          {t("listNoIcon")}
        </button>
        {icons.map((emoji) => (
          <button
            key={emoji}
            type="button"
            className={`chip-button${chosen === emoji ? " active" : ""}`}
            aria-pressed={chosen === emoji}
            onClick={() => {
              setText(typed.emoji ? typed.text : text);
              setIcon(emoji);
            }}
          >
            {emoji}
          </button>
        ))}
      </fieldset>
      <p className="hint">{t("listIconHint")}</p>
      <div className="saved-actions">
        <button type="submit" className="action primary" disabled={!text.trim()}>
          {t("save")}
        </button>
        <button type="button" className="action" onClick={() => onDone(list)}>
          {t("cancel")}
        </button>
      </div>
    </form>
  );
}
