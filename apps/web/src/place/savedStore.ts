import { useSyncExternalStore } from "react";
import { readStored, useStored, writeStored } from "../lib/storage.ts";
import { listNames, withUndone } from "./lists.ts";
import type { SavedPlace } from "./saved.ts";

/*
 * The saved places in this browser: one JSON array in localStorage (`owm:saved`). Not IndexedDB:
 * for thousands of places it is no faster, and here a write says at once whether it worked, all
 * tabs read the same, and every older version of the app reads it too (MAX_SAVED fits).
 * Change them only through `changeSaved`: it tells the user when a place could not be kept.
 */

const NONE: SavedPlace[] = [];

export const readSaved = (): SavedPlace[] => readStored("saved", NONE);

const HIDDEN = "hidden-lists";
const NO_HIDDEN: string[] = [];

/**
 * The lists that are switched off on the map, by name ("": the places on no list), kept on this
 * device. Not a part of the places: another device, or whoever gets a list, sees it.
 */
export function useHiddenLists(): [string[], typeof setListHidden] {
  const [hidden] = useStored(HIDDEN, NO_HIDDEN);
  return [hidden, setListHidden];
}

function setListHidden(list: string, hide: boolean) {
  const others = readStored(HIDDEN, NO_HIDDEN).filter((l) => l !== list);
  writeStored(HIDDEN, hide ? [...others, list] : others);
}

/**
 * A renamed list stays as it was, on or off. One that became part of another is as that one is
 * (Undo remembers its own switch).
 */
export function renameHidden(from: string, to: string, merged: boolean) {
  if (merged || from === to) return;
  setListHidden(to, readStored(HIDDEN, NO_HIDDEN).includes(from));
  setListHidden(from, false);
}

/** Forget missing lists now, keeping their switches only for Undo. */
export function tidyHidden(): string[] {
  const hidden = readStored(HIDDEN, NO_HIDDEN);
  if (!hidden.length) return [];
  const names = new Set(["", ...listNames(readSaved())]);
  const kept = hidden.filter((l) => names.has(l));
  if (kept.length === hidden.length) return [];
  writeStored(HIDDEN, kept);
  return hidden.filter((l) => !names.has(l));
}

/** What `SavedNotice` says: no room, not stored, or that this browser may delete the places. */
export type SavedNoticeKind = "full" | "failed" | "expires";
/** … or what was just deleted, which can be taken back. */
export interface Undoable {
  text: string;
  undo: () => void;
}
type Notice = SavedNoticeKind | Undoable;

let notice: Notice | undefined;
const listeners = new Set<() => void>();

function setNotice(next: Notice | undefined) {
  notice = next;
  for (const l of listeners) l();
}

export const closeSavedNotice = () => setNotice(undefined);

export function useSavedNotice(): Notice | undefined {
  return useSyncExternalStore(
    (l) => {
      listeners.add(l);
      return () => listeners.delete(l);
    },
    () => notice,
  );
}

/**
 * Changes the saved places, from what is stored now (another tab may have changed them).
 * `change` gives undefined when there is no room. False when nothing was changed because of
 * that or because the browser didn't store it: the user is told, the places are as before.
 */
export function changeSaved(change: (saved: SavedPlace[]) => SavedPlace[] | undefined): boolean {
  const before = readSaved();
  const next = change(before);
  if (next === before) return true;
  if (!next || !writeStored("saved", next)) {
    setNotice(next ? "failed" : "full");
    return false;
  }
  // (an "Undo" stays: it takes back only its own change, whatever came after)
  if (notice === "full" || notice === "failed") closeSavedNotice();
  if (next.length > before.length) protect(next.length);
  return true;
}

/** A change that takes something away: done at once, and `text` says so next to an "Undo". */
export function changeWithUndo(text: string, change: (saved: SavedPlace[]) => SavedPlace[]) {
  const before = readSaved();
  if (!changeSaved(change)) return;
  const after = readSaved();
  if (after === before) return;
  const removed = tidyHidden();
  const undo = () => {
    closeSavedNotice();
    const now = readSaved();
    if (!changeSaved((saved) => withUndone(saved, before, after)) || !removed.length) return;
    // A name already reused in the meantime keeps its new switch.
    const existing = new Set(listNames(now));
    const restored = new Set(listNames(readSaved()));
    const hide = removed.filter((name) => !existing.has(name) && restored.has(name));
    if (hide.length) writeStored(HIDDEN, [...readStored(HIDDEN, NO_HIDDEN), ...hide]);
  };
  setNotice({ text, undo });
}

export function useSaved(): [SavedPlace[], typeof changeSaved] {
  const [saved] = useStored("saved", NONE);
  return [saved, changeSaved];
}

/** So many places are worth a warning that they can be lost. */
const WORTH_A_WARNING = 3;

/**
 * Asks the browser to keep the places when its disk gets full, and warns where it deletes them
 * anyway. Both the first time, and again only with ten times as many places: Firefox shows a
 * question, and the warning is one too.
 */
function protect(count: number) {
  const due = (key: string) => {
    if (count < readStored(key, 0) * 10) return false;
    writeStored(key, count);
    return true;
  };
  if (navigator.storage?.persist && due("persist-asked"))
    void navigator.storage.persist().catch(() => false);
  if (count >= WORTH_A_WARNING && deletesUnvisited() && due("expiry-warned")) setNotice("expires");
}

/**
 * WebKit (Safari, and the browsers of iPhones) deletes what a site stored after 7 days of
 * browsing without a tap on it, except for an app on the home screen
 * (https://webkit.org/tracking-prevention/). Whether persistent storage is spared isn't
 * documented. Only WebKit has gesture events.
 */
function deletesUnvisited(): boolean {
  const installed =
    window.matchMedia("(display-mode: standalone)").matches ||
    (navigator as { standalone?: boolean }).standalone === true;
  return "GestureEvent" in window && !installed;
}
