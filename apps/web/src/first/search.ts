/** The start page's search box: finds places by name until the app's own is there (handover.ts). */
import type { PhotonFeature } from "../search/photon.ts";
import { railStationName } from "../search/railStation.ts";
import { stationsForListings } from "../search/stationListings.ts";
import type { Texts } from "./first.ts";

export interface FirstSearch {
  state(): {
    text: string;
    focused: boolean;
    entered: boolean;
    selection: [number, number];
    /** The button that was pressed: 0 settings, 1 saved places, 2 directions, as in the app's box. */
    pressed?: number;
  };
  /**
   * When somebody has left the box, or has nothing to choose there and doesn't type: a phone's
   * keyboard loses the key that comes as the box changes, and a tap would hit another list.
   */
  whenQuiet(run: () => void): void;
  remove(): void;
}

const DEBOUNCE_MS = 120;
/** Since the last key. On a phone 300 ms and more between two letters is normal. */
const QUIET_MS = 2000;

export function startSearch(
  texts: Texts,
  language: string,
  view: () => { center: [number, number]; zoom: number },
): FirstSearch {
  const form = document.getElementById("first-search") as HTMLFormElement;
  const input = form.querySelector("input") as HTMLInputElement;
  const list = document.getElementById("first-list") as HTMLElement;
  const buttons = [...form.querySelectorAll("button")];
  input.placeholder = texts.searchPlaceholder;
  input.ariaLabel = texts.searchPlaceholder;
  for (const [i, name] of [texts.settings, texts.savedPlaces, texts.directions].entries())
    (buttons[i] as HTMLElement).ariaLabel = name;

  let pressed: number | undefined;
  buttons.forEach((button, i) => {
    button.onclick = () => {
      pressed = i;
      for (const b of buttons) b.classList.toggle("waiting", b === button);
    };
  });

  /** What the newest request is for, and what the list. */
  let asked = "";
  let listed = "";
  /** Enter came before the results for what is typed. */
  let entered = false;
  let sent = 0;
  let shown = 0;
  let timer = 0;
  let typed = Number.NEGATIVE_INFINITY;
  const search = async () => {
    const q = input.value.trim();
    const id = ++sent;
    asked = q;
    // The single lookup can match only "railway station" in a different country.
    // Leave the city lookup and any Enter to the app.
    if (railStationName(q)) {
      shown = id;
      listed = "";
      show([]);
      return;
    }
    let found: PhotonFeature[] = [];
    if (q.length > 1) {
      const { center, zoom } = view();
      const params = new URLSearchParams({
        q,
        limit: "5",
        lang: language,
        lon: center[0].toFixed(1),
        lat: center[1].toFixed(1),
        zoom: String(Math.round(Math.min(16, zoom + 2))),
      });
      try {
        const answer = await fetch(`/api/search/api?${params}`);
        found = (await answer.json()).features ?? [];
      } catch {
        if (id !== sent) return; // a newer one is on its way
        // without a list the app's search takes over, and says what is wrong
        asked = listed = "";
        entered = false;
        show([]);
        return;
      }
    }
    // a late answer doesn't replace a newer one
    if (id < shown) return;
    shown = id;
    listed = q;
    const places = found.map((f) => ({
      feature: f,
      category: `${f.properties.osm_key}=${f.properties.osm_value}`,
      tags: f.properties.extra,
      lngLat: f.geometry.coordinates,
    }));
    show(stationsForListings(places).map((p) => row(p.feature)));
    if (entered && q === input.value.trim()) {
      entered = false; // also with nothing to choose
      choose();
    }
  };
  const show = (rows: HTMLElement[]) => {
    list.replaceChildren(...rows);
    input.ariaExpanded = String(rows.length > 0);
  };
  /** Somebody has chosen or left: an answer still on its way changes nothing any more. */
  const drop = () => {
    clearTimeout(timer);
    shown = ++sent;
    entered = false;
    asked = listed = "";
    show([]);
  };
  const choose = () => (list.firstElementChild as HTMLElement | null)?.click();
  const row = ({ properties: p, geometry }: PhotonFeature) => {
    const street = [p.street, p.housenumber].filter(Boolean).join(" ");
    const name = String(p.name ?? street);
    const town = [p.postcode, p.city].filter(Boolean).join(" ");
    const option = document.createElement("div");
    option.role = "option";
    option.textContent = name;
    const address = document.createElement("small");
    address.textContent = [street, town, p.country].filter((s) => s && s !== name).join(", ");
    option.append(address);
    // the list goes when the box loses the focus: not before the click
    option.onpointerdown = (e) => e.preventDefault();
    option.onclick = () => {
      // the address the app opens this place with (lib/url.ts); read when it starts
      const [lon, lat] = geometry.coordinates;
      const place = new URLSearchParams({ place: `${lon},${lat}`, name });
      if (p.osm_id) place.set("osm", `${String(p.osm_type).toLowerCase()}${p.osm_id}`);
      if (p.osm_key) place.set("cat", `${p.osm_key}=${p.osm_value}`);
      if (p.extent) place.set("extent", p.extent.join());
      const url = `/?${place}`;
      if (document.querySelector(".app")) {
        // it is there already, and opens the address as after the browser's Back
        history.pushState(null, "", url);
        dispatchEvent(new PopStateEvent("popstate"));
      } else history.replaceState(null, "", url);
      input.value = name;
      chosen = true;
      drop();
      // this box, or the app's after the handover
      (document.activeElement as HTMLElement | null)?.blur();
    };
    return option;
  };
  let chosen = false;
  input.oninput = () => {
    typed = performance.now();
    chosen = false;
    entered = false;
    clearTimeout(timer);
    timer = window.setTimeout(search, DEBOUNCE_MS);
  };
  // a tap on the map: the list goes, and comes back with the cursor
  input.onblur = drop;
  input.onfocus = () => {
    typed = performance.now();
    if (input.value && !chosen) search();
  };
  form.onsubmit = (e) => {
    e.preventDefault();
    const q = input.value.trim();
    if (listed === q) return choose();
    entered = true;
    if (asked === q) return;
    clearTimeout(timer);
    search();
  };

  return {
    state: () => ({
      text: chosen ? "" : input.value,
      focused: document.activeElement === input,
      entered,
      selection: [input.selectionStart ?? 0, input.selectionEnd ?? 0],
      ...(pressed === undefined ? {} : { pressed }),
    }),
    whenQuiet(run) {
      const busy = entered
        ? !railStationName(asked)
        : list.firstChild || performance.now() < typed + QUIET_MS;
      if (busy && document.activeElement === input) setTimeout(() => this.whenQuiet(run), 100);
      else run();
    },
    remove() {
      drop();
      form.remove();
    },
  };
}
