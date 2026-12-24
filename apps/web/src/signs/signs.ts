import {
  type SignAnswer,
  type SignCheck,
  type SignChecks,
  type StreetPicture,
  signId,
} from "@openwebmap/shared";
import type { FeatureCollection, Point } from "geojson";
import { distanceM, type LngLat } from "../lib/geo.ts";
import { withTimeout } from "../lib/http.ts";
import { SIGNS_URL } from "./available.ts";

/** What this person said, by `signId`. Stays on the device. */
export type Answers = Partial<Record<string, SignAnswer>>;
export const ANSWERS_KEY = "sign-answers";

export async function loadSignChecks(signal?: AbortSignal): Promise<SignCheck[]> {
  const res = await fetch(SIGNS_URL, { signal: withTimeout(signal) });
  if (!res.ok) throw new Error(`speed signs: HTTP ${res.status}`);
  return res.status === 204 ? [] : ((await res.json()) as SignChecks).signs;
}

/** open: nobody has said yet whether the sign is right. */
export type SignState = "open" | "right" | "gone";

/** One's own answer counts before the list's. */
export function signState(sign: SignCheck, answers: Answers): SignState {
  const answer = answers[signId(sign)] ?? (sign.confirmed ? "right" : undefined);
  if (!answer) return "open";
  return answer === "right" ? "right" : "gone";
}

export function nearestOpen(
  signs: SignCheck[],
  answers: Answers,
  from: LngLat,
  skipped: ReadonlySet<string> = new Set(),
): SignCheck | undefined {
  let best: SignCheck | undefined;
  let bestM = Number.POSITIVE_INFINITY;
  for (const sign of signs) {
    if (signState(sign, answers) !== "open" || skipped.has(signId(sign))) continue;
    const m = distanceM(sign.lngLat, from);
    if (m >= bestM) continue;
    best = sign;
    bestM = m;
  }
  return best;
}

export function signFeatures(
  signs: SignCheck[],
  answers: Answers,
  current?: SignCheck,
): FeatureCollection<Point> {
  return {
    type: "FeatureCollection",
    features: signs.flatMap((sign) => {
      const state = signState(sign, answers);
      if (state === "gone" && sign !== current) return [];
      return {
        type: "Feature" as const,
        geometry: { type: "Point" as const, coordinates: sign.lngLat },
        properties: {
          id: signId(sign),
          right: state === "right",
          current: sign === current,
          limit: String(sign.sign),
        },
      };
    }),
  };
}

export interface CropPart {
  src: string;
  /** In parts of the crop's width: where this image goes, and how large it is. */
  left: number;
  top: number;
  width: number;
  height: number;
}

/** The crop's width, in heights of the sign; and what of it is above the sign. */
const SIDE = 2.6;
const ABOVE = 0.2;

/**
 * The sign cut out of its photo, with the post below it (a panel there changes what the sign
 * means): the images that cover the square, and where. A 360° picture comes in its sharp tiles,
 * of which one to four are needed, a flat one whole.
 */
export function signCrop(
  {
    box: [left, top, right, bottom],
    size: [width, height],
  }: Pick<NonNullable<SignCheck["photo"]>, "box" | "size">,
  picture: Pick<StreetPicture, "url" | "tiles" | "collection" | "id">,
): CropPart[] {
  const sign = Math.max(bottom - top, right - left);
  const side = SIDE * sign;
  let x = (left + right) / 2 - side / 2;
  const y = Math.max(0, Math.min(top - ABOVE * sign, height - side));
  // a sign at the edge of a flat photo; a 360° one goes on at its other edge
  if (!picture.tiles) x = Math.max(0, Math.min(x, width - side));
  const { cols, rows } = picture.tiles ?? { cols: 1, rows: 1 };
  const w = width / cols;
  const h = height / rows;
  const parts: CropPart[] = [];
  for (let row = Math.max(0, Math.floor(y / h)); row < rows && row * h < y + side; row++) {
    for (let col = Math.floor(x / w); col * w < x + side; col++) {
      if (!picture.tiles && col !== 0) continue;
      const src = picture.tiles
        ? `/api/places/v1/street/${picture.collection}/${picture.id}/tiles/${((col % cols) + cols) % cols}/${row}`
        : picture.url;
      parts.push({
        src,
        left: (col * w - x) / side,
        top: (row * h - y) / side,
        width: w / side,
        height: h / side,
      });
    }
  }
  return parts;
}
