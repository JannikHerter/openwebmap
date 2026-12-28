import { t } from "../lib/i18n.ts";
import { splitEmoji, withoutPlace } from "./lists.ts";
import type { SavedPlace } from "./saved.ts";
import { changeWithUndo, readSaved } from "./savedStore.ts";

/** Takes a place off a list (undefined: the places on none), with "Undo". Says what became of it. */
export function removePlace(place: SavedPlace, list?: string) {
  const change = (saved: SavedPlace[]) => withoutPlace(saved, place.id, list);
  const stays = change(readSaved()).some((p) => p.id === place.id);
  changeWithUndo(
    stays && list
      ? t("placeOffList", { name: place.name, list: splitEmoji(list).text || list })
      : t("placeRemoved", { name: place.name }),
    change,
  );
}
