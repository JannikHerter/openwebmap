import { env, text } from "../base/env.ts";
import { first } from "../base/first.ts";
import { MVCArray } from "../base/mvc.ts";
import { MapTypeControlStyle, ControlPosition as P } from "../constants.ts";
import type { MapImpl } from "./map.ts";

/** Where each position's elements stand: inset side(s) and how they follow one another. */
const PLACES: Record<number, { css: string; row: boolean; end?: boolean }> = {
  [P.TOP_LEFT]: { css: "top:0;left:0;align-items:flex-start", row: true },
  [P.TOP_CENTER]: {
    css: "top:0;left:50%;transform:translateX(-50%);align-items:flex-start",
    row: true,
  },
  [P.TOP_RIGHT]: { css: "top:0;right:0;align-items:flex-start", row: true, end: true },
  [P.LEFT_TOP]: { css: "top:56px;left:0;align-items:flex-start", row: false },
  [P.LEFT_CENTER]: {
    css: "top:50%;left:0;transform:translateY(-50%);align-items:flex-start",
    row: false,
  },
  [P.LEFT_BOTTOM]: { css: "bottom:56px;left:0;align-items:flex-start", row: false, end: true },
  [P.RIGHT_TOP]: { css: "top:56px;right:0;align-items:flex-end", row: false },
  [P.RIGHT_CENTER]: {
    css: "top:50%;right:0;transform:translateY(-50%);align-items:flex-end",
    row: false,
  },
  [P.RIGHT_BOTTOM]: { css: "bottom:16px;right:0;align-items:flex-end", row: false, end: true },
  [P.BOTTOM_LEFT]: { css: "bottom:16px;left:0;align-items:flex-end", row: true },
  [P.BOTTOM_CENTER]: {
    css: "bottom:16px;left:50%;transform:translateX(-50%);align-items:flex-end",
    row: true,
  },
  [P.BOTTOM_RIGHT]: { css: "bottom:16px;right:0;align-items:flex-end", row: true, end: true },
  [P.CENTER]: { css: "top:50%;left:50%;transform:translate(-50%,-50%)", row: false },
};
/** The writing-direction positions, as they are in a left-to-right page. */
const LOGICAL: Record<number, [number, number]> = {
  [P.BLOCK_START_INLINE_START]: [P.TOP_LEFT, P.TOP_RIGHT],
  [P.BLOCK_START_INLINE_CENTER]: [P.TOP_CENTER, P.TOP_CENTER],
  [P.BLOCK_START_INLINE_END]: [P.TOP_RIGHT, P.TOP_LEFT],
  [P.INLINE_START_BLOCK_START]: [P.LEFT_TOP, P.RIGHT_TOP],
  [P.INLINE_START_BLOCK_CENTER]: [P.LEFT_CENTER, P.RIGHT_CENTER],
  [P.INLINE_START_BLOCK_END]: [P.LEFT_BOTTOM, P.RIGHT_BOTTOM],
  [P.INLINE_END_BLOCK_START]: [P.RIGHT_TOP, P.LEFT_TOP],
  [P.INLINE_END_BLOCK_CENTER]: [P.RIGHT_CENTER, P.LEFT_CENTER],
  [P.INLINE_END_BLOCK_END]: [P.RIGHT_BOTTOM, P.LEFT_BOTTOM],
  [P.BLOCK_END_INLINE_START]: [P.BOTTOM_LEFT, P.BOTTOM_RIGHT],
  [P.BLOCK_END_INLINE_CENTER]: [P.BOTTOM_CENTER, P.BOTTOM_CENTER],
  [P.BLOCK_END_INLINE_END]: [P.BOTTOM_RIGHT, P.BOTTOM_LEFT],
};

const ICONS = {
  plus: "M11 5h2v6h6v2h-6v6h-2v-6H5v-2h6z",
  minus: "M5 11h14v2H5z",
  full: "M4 4h6v2H6v4H4zm10 0h6v6h-2V6h-4zM4 14h2v4h4v2H4zm14 0h2v6h-6v-2h4z",
  camera: "M12 2l4 4h-8zM12 22l-4-4h8zM2 12l4-4v8zM22 12l-4 4V8zM12 9a3 3 0 1 1 0 6 3 3 0 0 1 0-6z",
  up: "M12 8l6 6-1.400 1.400L12 10.800l-4.600 4.600L6 14z",
  down: "M12 16l-6-6 1.400-1.400L12 13.200l4.600-4.600L18 10z",
  left: "M8 12l6-6 1.400 1.400L10.800 12l4.600 4.600L14 18z",
  right: "M16 12l-6 6-1.400-1.400L13.200 12 8.600 7.400 10 6z",
  close:
    "M19 6.400 17.600 5 12 10.600 6.400 5 5 6.400 10.600 12 5 17.600 6.400 19 12 13.400 17.600 19 19 17.600 13.400 12z",
};

export function icon(doc: Document, name: keyof typeof ICONS, size = 20): SVGElement {
  const ns = "http://www.w3.org/2000/svg";
  const svg = doc.createElementNS(ns, "svg");
  svg.setAttribute("viewBox", "0 0 24 24");
  svg.setAttribute("width", String(size));
  svg.setAttribute("height", String(size));
  svg.setAttribute("aria-hidden", "true");
  const path = doc.createElementNS(ns, "path");
  path.setAttribute("fill", "currentColor");
  path.setAttribute("d", ICONS[name]);
  svg.append(path);
  return svg;
}

type Options = Record<string, unknown>;

/** The map's buttons, the site's own controls and the credit line. */
export class Controls {
  /** `map.controls`: one list per position. */
  readonly lists: MVCArray<HTMLElement>[] = [];
  private readonly corners = new Map<number, HTMLElement>();
  private readonly own = new Map<string, HTMLElement>();
  /** The site's elements that stand on the map itself, by position. */
  private readonly loose = new Map<number, HTMLElement[]>();
  private readonly layer: HTMLElement;
  private readonly credit: HTMLElement;
  private readonly doc: Document;
  private readonly map: MapImpl;
  private scale: HTMLElement | undefined;

  constructor(map: MapImpl, root: HTMLElement) {
    this.map = map;
    this.doc = root.ownerDocument;
    this.layer = this.doc.createElement("div");
    this.layer.className = "owm-controls";
    root.append(this.layer);
    this.credit = this.doc.createElement("div");
    this.credit.className = "owm-credit gmnoprint";
    root.append(this.credit);
    this.setCredit();
    for (let position = 0; position <= 25; position++) {
      const list = new MVCArray<HTMLElement>();
      this.lists[position] = list;
      const refresh = () => this.fill(position);
      for (const name of ["insert_at", "remove_at", "set_at"]) list.addListener(name, refresh);
    }
  }

  /** The credits the data's licences ask for: no option turns them off. */
  private setCredit() {
    const relief = this.map.getMapTypeId() === "terrain";
    const link = (href: string, label: string) => {
      const a = this.doc.createElement("a");
      a.href = href;
      a.target = "_blank";
      a.rel = "noopener";
      a.textContent = label;
      return a;
    };
    this.credit.replaceChildren(
      link("https://openstreetmap.org/copyright", "© OpenStreetMap"),
      " · ",
      link("https://docs.overturemaps.org/attribution/", "Overture"),
      " · ",
      link("https://protomaps.com", "Protomaps"),
      " · ",
      link(`${env.origin}/legal-notice.html`, "OpenWebMap"),
      ...(relief ? [" · ", link("https://mapterhorn.com/attribution", "Mapterhorn")] : []),
    );
  }

  private place(position: number): number {
    const logical = LOGICAL[position];
    if (!logical) return PLACES[position] ? position : P.TOP_LEFT;
    const rtl = getComputedStyle(this.map.getDiv()).direction === "rtl";
    return logical[rtl ? 1 : 0];
  }

  private corner(position: number): HTMLElement {
    const at = this.place(position);
    let el = this.corners.get(at);
    if (!el) {
      const { css, row, end } = PLACES[at] as (typeof PLACES)[number];
      el = this.doc.createElement("div");
      el.className = "owm-corner";
      el.style.cssText = `${css};flex-direction:${row ? "row" : "column"}${end ? "-reverse" : ""}`;
      this.layer.append(el);
      this.corners.set(at, el);
    }
    return el;
  }

  private fill(position: number) {
    const corner = this.corner(position);
    const at = this.place(position);
    // our own buttons keep their place at the edge, the site's follow, by `index` like the API
    const site = this.lists
      .flatMap((list, p) => (this.place(p) === at && p > 0 ? list.getArray() : []))
      .filter((el) => el && typeof el === "object" && "nodeType" in el);
    const index = (el: HTMLElement) => Number((el as { index?: number }).index ?? 0);
    const sorted = [...site].sort((a, b) => index(a) - index(b));
    // the API places the site's controls itself: a `position` from the site's stylesheet, meant for
    // the time before, must not take one out of its corner
    // (one that insists on its sides with `!important` gets them, measured from the map's edges)
    for (const el of sorted) Object.assign(el.style, { position: "relative", inset: "auto" });
    const own = [...this.own.values()].filter((el) => Number(el.dataset.position) === at);
    const before = sorted.filter((el) => index(el) < 0);
    corner.replaceChildren(...before, ...own, ...sorted.filter((el) => index(el) >= 0));
    for (const el of this.loose.get(at) ?? []) {
      if (el.parentNode === this.layer && !sorted.includes(el)) el.remove();
    }
    this.loose.set(at, sorted);
    for (const el of sorted) {
      const { top, right, bottom, left } = getComputedStyle(el);
      if (![top, right, bottom, left].some((side) => Number.parseFloat(side))) continue;
      const { css } = PLACES[at] as (typeof PLACES)[number];
      this.layer.append(el);
      el.style.cssText += `;inset:auto;${css};position:absolute`;
    }
  }

  private show(name: string, on: boolean, position: number, make: () => HTMLElement) {
    const old = this.own.get(name);
    const at = this.place(position);
    if (!on) {
      if (!old) return;
      this.own.delete(name);
      this.fill(Number(old.dataset.position));
      return;
    }
    const el = old ?? make();
    const from = old && Number(old.dataset.position);
    if (from === at) return;
    el.dataset.position = String(at);
    this.own.set(name, el);
    if (from) this.fill(from);
    this.fill(at);
  }

  private button(label: string, content: Node | string, act: () => void): HTMLButtonElement {
    const b = this.doc.createElement("button");
    b.type = "button";
    b.title = label;
    b.setAttribute("aria-label", label);
    b.append(content);
    b.addEventListener("click", (e) => {
      e.stopPropagation();
      act();
    });
    return b;
  }

  private box(className: string, ...children: Node[]): HTMLElement {
    const el = this.doc.createElement("div");
    el.className = `${className} gmnoprint`;
    el.append(...children);
    return el;
  }

  update() {
    this.setCredit();
    const get = (key: string) => this.map.get(key) as unknown;
    const none = !!get("disableDefaultUI");
    const wanted = (key: string, normally: boolean) => {
      const v = get(key);
      return typeof v === "boolean" ? v : normally && !none;
    };
    const position = (key: string, normally: number) =>
      Number((get(`${key}Options`) as Options | undefined)?.position ?? normally) || normally;
    const { width, height } = this.map._view();
    const roomy = width >= 200 && height >= 200;

    this.show("zoom", wanted("zoomControl", roomy), position("zoomControl", P.RIGHT_BOTTOM), () =>
      this.box(
        "owm-ctl owm-zoom gm-bundled-control",
        this.button(text("zoomIn"), icon(this.doc, "plus"), () => this.map._zoomBy(1)),
        this.button(text("zoomOut"), icon(this.doc, "minus"), () => this.map._zoomBy(-1)),
      ),
    );
    this.show(
      "camera",
      wanted("cameraControl", false),
      position("cameraControl", P.RIGHT_BOTTOM),
      () => this.cameraBox(),
    );
    const canFull = !!this.doc.fullscreenEnabled;
    this.show(
      "fullscreen",
      canFull && wanted("fullscreenControl", roomy),
      position("fullscreenControl", P.TOP_RIGHT),
      () => {
        const b = this.button(text("fullscreen"), icon(this.doc, "full"), () => {
          const div = this.map.getDiv();
          if (this.doc.fullscreenElement) void this.doc.exitFullscreen();
          else void div.requestFullscreen?.();
        });
        b.classList.add("gm-fullscreen-control");
        return this.box("owm-ctl", b);
      },
    );
    this.show(
      "mapType",
      wanted("mapTypeControl", width >= 300 && height >= 200),
      position("mapTypeControl", P.TOP_LEFT),
      () => this.box("owm-ctl gm-style-mtc"),
    );
    this.fillMapTypes();
    this.updateScale(wanted("scaleControl", false));
  }

  /** One button that opens the others: move the map and zoom, without dragging. */
  private cameraBox(): HTMLElement {
    const pan = (name: "up" | "down" | "left" | "right", x: number, y: number) =>
      this.button(text(name), icon(this.doc, name), () => {
        const { width, height } = this.map._view();
        this.map.panBy((x * width) / 4, (y * height) / 4);
      });
    const panel = this.box(
      "owm-ctl owm-camera",
      this.button(text("zoomIn"), icon(this.doc, "plus"), () => this.map._zoomBy(1)),
      pan("up", 0, -1),
      this.button(text("zoomOut"), icon(this.doc, "minus"), () => this.map._zoomBy(-1)),
      pan("left", -1, 0),
      pan("down", 0, 1),
      pan("right", 1, 0),
    );
    panel.hidden = true;
    const toggle = this.button(text("camera"), icon(this.doc, "camera"), () => {
      panel.hidden = !panel.hidden;
      toggle.setAttribute("aria-expanded", String(!panel.hidden));
    });
    toggle.setAttribute("aria-expanded", "false");
    return this.box("owm-camera-box", panel, this.box("owm-ctl", toggle));
  }

  private fillMapTypes() {
    const el = this.own.get("mapType");
    if (!el) return;
    const options = this.map.get("mapTypeControlOptions") as
      | { mapTypeIds?: string[] | null; style?: number | null }
      | undefined;
    const ids = (options?.mapTypeIds ?? ["roadmap", "terrain"]).filter(
      // no aerial images on other people's sites: their publishers haven't agreed to that
      (id) => id !== "satellite" && id !== "hybrid",
    );
    el.style.display = ids.length > 1 ? "" : "none";
    const current = this.map.getMapTypeId();
    const label = (id: string) => {
      const type = this.map.mapTypes.get(id) as { name?: string } | undefined;
      if (type?.name) return type.name;
      return id === "terrain" ? text("terrain") : text("map");
    };
    const buttons = ids.map((id) => {
      const b = this.button(label(id), label(id), () => this.map.setMapTypeId(id));
      b.setAttribute("aria-pressed", String(id === current));
      return b;
    });
    const menu = options?.style === MapTypeControlStyle.DROPDOWN_MENU;
    el.toggleAttribute("data-menu", menu);
    if (!menu) return el.replaceChildren(...buttons);
    // one button with the current type, which opens the others below it
    const now = label(String(current));
    const rest = this.box("", ...buttons);
    rest.hidden = true;
    const open = this.button(now, `${now} ▾`, () => {
      rest.hidden = !rest.hidden;
      open.setAttribute("aria-expanded", String(!rest.hidden));
    });
    open.setAttribute("aria-expanded", "false");
    el.replaceChildren(open, rest);
  }

  updateScale(on = !!this.scale) {
    if (!on) {
      this.scale?.remove();
      this.scale = undefined;
      return;
    }
    if (!this.scale) {
      this.scale = this.doc.createElement("div");
      this.scale.className = "owm-scale gmnoprint";
      this.layer.after(this.scale);
    }
    const { camera } = this.map._view();
    const metres = (156543.03392 * Math.cos((camera.lat * Math.PI) / 180)) / 2 ** camera.zoom;
    const max = metres * 90;
    const power = 10 ** Math.floor(Math.log10(max));
    const nice = (first([5, 2, 1], (n) => n * power <= max) ?? 1) * power;
    this.scale.style.width = `${Math.round(nice / metres)}px`;
    this.scale.textContent = nice >= 1000 ? `${nice / 1000} km` : `${nice} m`;
  }
}
