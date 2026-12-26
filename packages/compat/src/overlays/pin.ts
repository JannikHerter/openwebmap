/**
 * Pictures of points: our own pin, and the vector symbols of the API. Also stands in for the marker
 * pictures many sites load from Google's servers: they would tell Google about every visitor.
 */

import { first } from "../base/first.ts";

const NS = "http://www.w3.org/2000/svg";

/** OpenWebMap's green. */
export const PIN_COLOR = "#15803d";

export interface PinLook {
  color: string;
  border?: string;
  /** The dot, or `text` instead of it. */
  glyph?: string;
  text?: string;
  textColor?: string;
}

const attr = (v: string) =>
  v.replace(/&/g, "&amp;").replace(/"/g, "&quot;").replace(/</g, "&lt;").replace(/>/g, "&gt;");

/**
 * 26 × 38, the tip at the bottom centre: where sites expect a marker's place and its click. A disc
 * on a needle in our own colour, on purpose no drop shape and not red: that pin is Google's
 * (docs/research/2026-12-open-platform-law.md, section 3).
 */
export const PIN_SIZE = { width: 26, height: 38 };

export function pinSvg(look: PinLook): string {
  const border = look.border ?? "#fff";
  const inside = look.text
    ? `<text x="13" y="17.500" text-anchor="middle" font-family="Roboto,Arial,sans-serif" font-size="13" font-weight="500" fill="${attr(look.textColor ?? "#fff")}">${attr(look.text)}</text>`
    : `<circle cx="13" cy="13" r="4.500" fill="${attr(look.glyph ?? "#fff")}"/>`;
  return `<svg xmlns="${NS}" width="26" height="38" viewBox="0 0 26 38"><path d="M13 37 9 23.200a11 11 0 1 1 8 0z" fill="${attr(look.color)}" stroke="rgba(0,0,0,.4)" stroke-width="2" stroke-linejoin="round"/><path d="M13 36.500 9 23.200a11 11 0 1 1 8 0z" fill="${attr(look.color)}" stroke="${attr(border)}" stroke-width="1" stroke-linejoin="round"/>${inside}</svg>`;
}

export const svgUrl = (svg: string) => `data:image/svg+xml,${encodeURIComponent(svg)}`;

/** Colour names of the well-known marker pictures. */
const NAMED: Record<string, string> = {
  red: "#d6453d",
  blue: "#3f6fd8",
  green: "#2f9e4f",
  yellow: "#e8b923",
  purple: "#8a4fc9",
  orange: "#e8812b",
  pink: "#e667a4",
  ltblue: "#58b5e0",
  lightblue: "#58b5e0",
  black: "#333333",
  white: "#ffffff",
  grey: "#8a8a8a",
  gray: "#8a8a8a",
  brown: "#8b5e3c",
};

const GOOGLE_HOST =
  /^(?:https?:)?\/\/(?:[a-z0-9-]+\.)*(?:google\.[a-z.]+|gstatic\.com|googleapis\.com|googlecode\.com|googleusercontent\.com|ggpht\.com)\//i;

/**
 * A marker picture on one of Google's servers, as a pin of ours in the same colour and with the
 * same letter. Undefined: the picture is somewhere else, and shown as it is.
 */
export function standIn(url: string): PinLook | undefined {
  if (!GOOGLE_HOST.test(url)) return undefined;
  let query = "";
  let path = url;
  try {
    const u = new URL(url, "https://example.org");
    query = decodeURIComponent(u.search);
    path = decodeURIComponent(u.pathname);
  } catch {
    // not a proper address: judged by its text
  }
  // chart?chst=d_map_pin_letter&chld=A|FF0000|000000
  const chart = /chld=([^&]*)/.exec(query)?.[1];
  if (chart !== undefined) {
    const parts = chart.split("|");
    const colors = parts.filter((p) => /^[0-9a-f]{6}$/i.test(p));
    const letter = parts[0] && parts[0].length <= 2 && !colors.includes(parts[0]) ? parts[0] : "";
    return {
      color: colors[0] ? `#${colors[0]}` : PIN_COLOR,
      ...(letter && letter !== "%E2%80%A2" && letter !== "•"
        ? { text: letter, textColor: colors[1] ? `#${colors[1]}` : "#fff" }
        : {}),
    };
  }
  const file = path.split("/").pop() ?? "";
  // marker_greenA.png, markerB.png, green_MarkerC.png, red-dot.png, blue.png, icon_red.png
  const color = first(Object.keys(NAMED), (c) =>
    new RegExp(`(^|[^a-z])${c}([^a-z]|[A-Z]|$)`).test(file),
  );
  const letter = /[Mm]arker(?:_[a-z]+)?([A-Z])\.png$/.exec(file)?.[1];
  return {
    color: NAMED[color ?? "red"] ?? PIN_COLOR,
    ...(letter ? { text: letter } : {}),
  };
}

/** A cursor's picture on one of those servers is left out: what stands behind it is the browser's own. */
export const cursorOf = (cursor: string) =>
  cursor.replace(/url\(\s*["']?([^"')]*)["']?\s*\)[^,]*,?\s*/gi, (all, url: string) =>
    GOOGLE_HOST.test(url) ? "" : all,
  );

/** The API's built-in symbols, one unit wide paths around (0, 0). */
export function symbolPath(path: unknown): string {
  switch (path) {
    case 0:
      return "M-1 0a1 1 0 1 0 2 0a1 1 0 1 0-2 0z";
    case 1:
      return "M0 0-2 4 0 3 2 4z";
    case 2:
      return "M-2 4 0 0 2 4";
    case 3:
      return "M0 0-2-4 0-3 2-4z";
    case 4:
      return "M-2-4 0 0 2-4";
    default:
      return typeof path === "string" ? path : "";
  }
}
/** The open arrows are only lines. */
export const isOpenPath = (path: unknown) => path === 2 || path === 4;
