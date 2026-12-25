/** The start page's search box: finds places by name until the app's own is there (handover.ts). */
import type { Texts } from "./first.ts";

export interface FirstSearch {
  state(): {
    text: string;
    focused: boolean;
    selection: [number, number];
    /** The button that was pressed: 0 settings, 1 directions. */
    pressed?: number;
  };
  /** Not while somebody types: a phone's keyboard loses the key that comes as the box changes. */
  whenQuiet(run: () => void): void;
  removeBar(): void;
  remove(): void;
}

interface Found {
  geometry: { coordinates: [number, number] };
  properties: Record<string, string | number | undefined>;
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
  const bar = document.getElementById("first-bar") as HTMLElement;
  const buttons = [...form.querySelectorAll("button")];
  input.placeholder = texts.searchPlaceholder;
  input.ariaLabel = texts.searchPlaceholder;
  for (const [i, name] of [texts.settings, texts.directions].entries())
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
  let composing = false;
  const search = async () => {
    const q = input.value.trim();
    const id = ++sent;
    asked = q;
    let found: Found[] = [];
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
        asked = "";
        return; // the app's search says what is wrong
      }
    }
    // a late answer doesn't replace a newer one
    if (id < shown) return;
    shown = id;
    listed = q;
    show(found.map(row));
    if (entered && q === input.value.trim()) choose();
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
  const row = ({ properties: p, geometry }: Found) => {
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
  input.addEventListener("compositionstart", () => {
    composing = true;
  });
  input.addEventListener("compositionend", () => {
    composing = false;
  });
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
      selection: [input.selectionStart ?? 0, input.selectionEnd ?? 0],
      ...(pressed === undefined ? {} : { pressed }),
    }),
    whenQuiet(run) {
      const typing = composing || performance.now() < typed + QUIET_MS;
      if (typing && document.activeElement === input) setTimeout(() => this.whenQuiet(run), 100);
      else {
        // the cursor moves on to the app's box, the list stays until that has its own
        input.onblur = null;
        run();
      }
    },
    // its place stays: the list would move up over the app's box
    removeBar() {
      bar.style.visibility = "hidden";
    },
    remove() {
      drop();
      form.remove();
    },
  };
}
